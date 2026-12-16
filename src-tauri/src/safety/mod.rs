pub mod mongo;
pub mod redis;
pub mod sql;

use crate::error::{RiftError, RiftResult};
use crate::models::{
    ConnectionProfile, EngineKind, EnvironmentTag, SafetyAssessment, SafetyClassification,
};

pub fn assess_query(
    engine: EngineKind,
    environment: EnvironmentTag,
    query: &str,
) -> SafetyAssessment {
    let (classification, matched_statements, reason) = match engine {
        EngineKind::Postgres | EngineKind::Mysql | EngineKind::Mariadb => {
            sql::classify_sql(engine, query)
        }
        EngineKind::Mongo => mongo::classify_mongo(query),
        EngineKind::Redis => redis::classify_redis(query),
    };

    let requires_confirmation = classification == SafetyClassification::Destructive
        && matches!(environment, EnvironmentTag::Staging | EnvironmentTag::Prod);
    let statement_hash = if classification == SafetyClassification::Destructive {
        Some(sql::compute_statement_hash(query))
    } else {
        None
    };

    SafetyAssessment {
        classification,
        requires_confirmation,
        statement_hash,
        reason,
        matched_statements,
    }
}

pub fn enforce_safety(
    profile: &ConnectionProfile,
    query: &str,
    confirmed_destructive_hash: Option<&str>,
) -> RiftResult<SafetyAssessment> {
    let assessment = assess_query(profile.engine, profile.environment, query);

    if profile.read_only && assessment.classification != SafetyClassification::ReadOnly {
        return Err(RiftError::ReadOnlyViolation(format!(
            "Connection '{}' is configured as Read-Only; mutating statements are blocked.",
            profile.name
        )));
    }

    if assessment.requires_confirmation {
        let expected_hash = assessment.statement_hash.clone().unwrap_or_default();
        if confirmed_destructive_hash != Some(expected_hash.as_str()) {
            return Err(RiftError::DestructiveConfirmationRequired {
                statement_hash: expected_hash,
                reason: assessment.reason.clone().unwrap_or_else(|| {
                    format!(
                        "Destructive operation requires confirmation on {} connection '{}'.",
                        format!("{:?}", profile.environment).to_uppercase(),
                        profile.name
                    )
                }),
            });
        }
    }

    Ok(assessment)
}

pub fn enforce_explain_safety(
    profile: &ConnectionProfile,
    query: &str,
    analyze: bool,
    confirmed_destructive_hash: Option<&str>,
) -> RiftResult<SafetyAssessment> {
    if profile.engine == EngineKind::Redis {
        return Err(RiftError::Unsupported(
            "Visual EXPLAIN plans are supported for PostgreSQL, MySQL, MariaDB, and MongoDB."
                .to_string(),
        ));
    }

    let trimmed = query.trim();
    if trimmed.is_empty() {
        return Err(RiftError::Validation(
            "Enter a query before requesting an EXPLAIN plan.".to_string(),
        ));
    }

    let effective_query = match profile.engine {
        EngineKind::Postgres | EngineKind::Mysql | EngineKind::Mariadb => {
            let (inner, _) = sql::strip_leading_explain(trimmed);
            if inner.is_empty() {
                trimmed
            } else {
                inner
            }
        }
        EngineKind::Mongo | EngineKind::Redis => trimmed,
    };

    let assessment = assess_query(profile.engine, profile.environment, effective_query);

    if !analyze {
        return Ok(assessment);
    }

    if profile.read_only && assessment.classification != SafetyClassification::ReadOnly {
        return Err(RiftError::ReadOnlyViolation(format!(
            "Connection '{}' is configured as Read-Only; EXPLAIN ANALYZE on mutating statements is blocked.",
            profile.name
        )));
    }

    if assessment.requires_confirmation {
        let expected_hash = assessment.statement_hash.clone().unwrap_or_default();
        if confirmed_destructive_hash != Some(expected_hash.as_str()) {
            return Err(RiftError::DestructiveConfirmationRequired {
                statement_hash: expected_hash,
                reason: assessment.reason.clone().unwrap_or_else(|| {
                    format!(
                        "EXPLAIN ANALYZE on a destructive operation requires confirmation on {} connection '{}'.",
                        format!("{:?}", profile.environment).to_uppercase(),
                        profile.name
                    )
                }),
            });
        }
    }

    Ok(assessment)
}

pub fn enforce_import_safety(
    profile: &ConnectionProfile,
    target_label: &str,
    format_str: &str,
    confirmed_destructive_hash: Option<&str>,
) -> RiftResult<()> {
    if profile.engine == EngineKind::Redis {
        return Err(RiftError::Unsupported(
            "Bulk data import is supported for PostgreSQL, MySQL, MariaDB, and MongoDB."
                .to_string(),
        ));
    }

    if profile.engine == EngineKind::Mongo && format_str.eq_ignore_ascii_case("sql") {
        return Err(RiftError::Unsupported(
            "SQL dump import is not supported for MongoDB connections.".to_string(),
        ));
    }

    if profile.read_only {
        return Err(RiftError::ReadOnlyViolation(format!(
            "Connection '{}' is configured as Read-Only; bulk import is blocked.",
            profile.name
        )));
    }

    let requires_prod_guard = profile.environment == EnvironmentTag::Prod
        || (profile.environment == EnvironmentTag::Staging
            && format_str.eq_ignore_ascii_case("sql"));

    if requires_prod_guard {
        let fingerprint = format!(
            "bulk-import:{}:{}:{}",
            profile.id,
            format_str.trim().to_ascii_lowercase(),
            target_label.trim()
        );
        let expected_hash = sql::compute_statement_hash(&fingerprint);
        if confirmed_destructive_hash != Some(expected_hash.as_str()) {
            return Err(RiftError::DestructiveConfirmationRequired {
                statement_hash: expected_hash,
                reason: format!(
                    "Bulk {} import into {} on {} connection '{}' requires explicit confirmation.",
                    format_str.to_uppercase(),
                    if target_label.trim().is_empty() {
                        "database"
                    } else {
                        target_label.trim()
                    },
                    format!("{:?}", profile.environment).to_uppercase(),
                    profile.name
                ),
            });
        }
    }

    Ok(())
}

/// Validates engine compatibility, Read-Only locks, and Staging/Prod confirmation hashes before dump restore.
pub fn enforce_restore_safety(
    profile: &ConnectionProfile,
    file_label: &str,
    has_destructive_statements: bool,
    confirmed_destructive_hash: Option<&str>,
) -> RiftResult<()> {
    if !matches!(
        profile.engine,
        EngineKind::Postgres | EngineKind::Mysql | EngineKind::Mariadb | EngineKind::Mongo
    ) {
        return Err(RiftError::Unsupported(format!(
            "Dump restore is supported for PostgreSQL, MySQL, MariaDB, and MongoDB (got {:?}).",
            profile.engine
        )));
    }

    if profile.read_only {
        return Err(RiftError::ReadOnlyViolation(format!(
            "Connection '{}' is configured as Read-Only; dump restore is blocked.",
            profile.name
        )));
    }

    let requires_confirmation = matches!(
        profile.environment,
        EnvironmentTag::Prod | EnvironmentTag::Staging
    );
    if requires_confirmation {
        let fingerprint = format!(
            "restore-dump:{}:{}:{}",
            profile.id,
            file_label.trim(),
            has_destructive_statements
        );
        let expected_hash = sql::compute_statement_hash(&fingerprint);
        if confirmed_destructive_hash != Some(expected_hash.as_str()) {
            return Err(RiftError::DestructiveConfirmationRequired {
                statement_hash: expected_hash,
                reason: format!(
                    "Restoring dump '{}' onto {} connection '{}'{} requires explicit confirmation.",
                    file_label.trim(),
                    format!("{:?}", profile.environment).to_uppercase(),
                    profile.name,
                    if has_destructive_statements {
                        " (contains DROP/TRUNCATE/DELETE statements)"
                    } else {
                        ""
                    }
                ),
            });
        }
    }

    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::models::{SshConfig, TlsConfig};

    fn test_profile(
        engine: EngineKind,
        environment: EnvironmentTag,
        read_only: bool,
    ) -> ConnectionProfile {
        ConnectionProfile {
            id: "c-test".to_string(),
            workspace_id: "ws-1".to_string(),
            folder_id: None,
            name: "test-conn".to_string(),
            engine,
            environment,
            host: "127.0.0.1".to_string(),
            port: engine.default_port(),
            database_name: None,
            username: None,
            tls: TlsConfig::default(),
            ssh: SshConfig::default(),
            read_only,
            secret_ref: None,
            options: serde_json::json!({}),
            sort_order: 0,
            created_at: String::new(),
            updated_at: String::new(),
        }
    }

    #[test]
    fn sql_classifier_handles_comments_literals_ctes_and_multi_statements() {
        let cases = [
            ("SELECT 1;", SafetyClassification::ReadOnly),
            (
                "-- DROP TABLE users;\n/* TRUNCATE orders; */\nSELECT 'DROP TABLE x' AS label;",
                SafetyClassification::ReadOnly,
            ),
            (
                "WITH active AS (SELECT id FROM users WHERE active = true) SELECT * FROM active;",
                SafetyClassification::ReadOnly,
            ),
            (
                "INSERT INTO users (name) VALUES ('Alice');",
                SafetyClassification::Write,
            ),
            (
                "UPDATE users SET active = false WHERE id = 42;",
                SafetyClassification::Write,
            ),
            (
                "DELETE FROM users WHERE id = 42;",
                SafetyClassification::Write,
            ),
            (
                "UPDATE users SET active = false;",
                SafetyClassification::Destructive,
            ),
            (
                "DELETE FROM users;",
                SafetyClassification::Destructive,
            ),
            (
                "DROP TABLE users;",
                SafetyClassification::Destructive,
            ),
            (
                "TRUNCATE TABLE audit_logs;",
                SafetyClassification::Destructive,
            ),
            (
                "SELECT 1; DROP TABLE users;",
                SafetyClassification::Destructive,
            ),
        ];

        for engine in [EngineKind::Postgres, EngineKind::Mysql, EngineKind::Mariadb] {
            for (sql, expected) in cases {
                let assessment = assess_query(engine, EnvironmentTag::Prod, sql);
                assert_eq!(
                    assessment.classification, expected,
                    "engine={engine:?} sql={sql}"
                );
            }
        }
    }

    #[test]
    fn enforce_safety_blocks_read_only_writes_and_requires_confirmation_on_staging_prod() {
        let ro_pg = test_profile(EngineKind::Postgres, EnvironmentTag::Local, true);
        assert!(enforce_safety(&ro_pg, "SELECT 1;", None).is_ok());
        assert!(matches!(
            enforce_safety(&ro_pg, "INSERT INTO t VALUES (1);", None),
            Err(RiftError::ReadOnlyViolation(_))
        ));
        assert!(matches!(
            enforce_safety(&ro_pg, "DROP TABLE t;", None),
            Err(RiftError::ReadOnlyViolation(_))
        ));

        let dev_pg = test_profile(EngineKind::Postgres, EnvironmentTag::Dev, false);
        assert!(enforce_safety(&dev_pg, "DROP TABLE t;", None).is_ok());

        let prod_pg = test_profile(EngineKind::Postgres, EnvironmentTag::Prod, false);
        let err = enforce_safety(&prod_pg, "DROP TABLE t;", None).unwrap_err();
        let hash = match err {
            RiftError::DestructiveConfirmationRequired { statement_hash, .. } => statement_hash,
            other => panic!("expected DestructiveConfirmationRequired, got {other:?}"),
        };

        // Wrong hash stays blocked
        assert!(matches!(
            enforce_safety(&prod_pg, "DROP TABLE t;", Some("sha256:wrong")),
            Err(RiftError::DestructiveConfirmationRequired { .. })
        ));
        // Exact hash passes
        assert!(enforce_safety(&prod_pg, "DROP TABLE t;", Some(&hash)).is_ok());
    }

    #[test]
    fn explain_safety_enforces_read_only_and_destructive_guards_on_analyze() {
        let redis_conn = test_profile(EngineKind::Redis, EnvironmentTag::Local, false);
        assert!(matches!(
            enforce_explain_safety(&redis_conn, "GET foo", false, None),
            Err(RiftError::Unsupported(_))
        ));

        let ro_pg = test_profile(EngineKind::Postgres, EnvironmentTag::Prod, true);
        // Non-analyze EXPLAIN on write is allowed (planner only)
        assert!(enforce_explain_safety(&ro_pg, "DELETE FROM users WHERE id = 1;", false, None).is_ok());
        // EXPLAIN ANALYZE on read is allowed
        assert!(enforce_explain_safety(&ro_pg, "SELECT * FROM users;", true, None).is_ok());
        // EXPLAIN ANALYZE on write is blocked even if query already had EXPLAIN prefix
        assert!(matches!(
            enforce_explain_safety(&ro_pg, "DELETE FROM users WHERE id = 1;", true, None),
            Err(RiftError::ReadOnlyViolation(_))
        ));
        assert!(matches!(
            enforce_explain_safety(
                &ro_pg,
                "EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) UPDATE users SET active = false;",
                true,
                None
            ),
            Err(RiftError::ReadOnlyViolation(_))
        ));

        // Direct sql classifier handles EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) fallback
        let (cls, _, _) =
            sql::classify_sql(EngineKind::Postgres, "EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) DELETE FROM users;");
        assert_eq!(cls, SafetyClassification::Destructive);

        let prod_pg = test_profile(EngineKind::Postgres, EnvironmentTag::Prod, false);
        let challenge =
            enforce_explain_safety(&prod_pg, "DELETE FROM users;", true, None).unwrap_err();
        let hash = match challenge {
            RiftError::DestructiveConfirmationRequired { statement_hash, .. } => statement_hash,
            other => panic!("unexpected error: {other:?}"),
        };
        assert!(enforce_explain_safety(&prod_pg, "DELETE FROM users;", true, Some(&hash)).is_ok());
    }

    #[test]
    fn import_safety_enforces_engine_readonly_and_prod_guards() {
        let redis_conn = test_profile(EngineKind::Redis, EnvironmentTag::Local, false);
        assert!(matches!(
            enforce_import_safety(&redis_conn, "keys", "csv", None),
            Err(RiftError::Unsupported(_))
        ));

        let mongo_conn = test_profile(EngineKind::Mongo, EnvironmentTag::Dev, false);
        assert!(matches!(
            enforce_import_safety(&mongo_conn, "users", "sql", None),
            Err(RiftError::Unsupported(_))
        ));
        assert!(enforce_import_safety(&mongo_conn, "users", "ndjson", None).is_ok());

        let ro_pg = test_profile(EngineKind::Postgres, EnvironmentTag::Dev, true);
        assert!(matches!(
            enforce_import_safety(&ro_pg, "public.users", "csv", None),
            Err(RiftError::ReadOnlyViolation(_))
        ));

        let prod_pg = test_profile(EngineKind::Postgres, EnvironmentTag::Prod, false);
        let challenge = enforce_import_safety(&prod_pg, "public.users", "csv", None).unwrap_err();
        let hash = match challenge {
            RiftError::DestructiveConfirmationRequired { statement_hash, .. } => statement_hash,
            other => panic!("unexpected error: {other:?}"),
        };
        assert!(enforce_import_safety(&prod_pg, "public.users", "csv", Some(&hash)).is_ok());
    }

    #[test]
    fn restore_safety_blocks_readonly_and_guards_staging_and_prod() {
        let redis = test_profile(EngineKind::Redis, EnvironmentTag::Dev, false);
        assert!(matches!(
            enforce_restore_safety(&redis, "backup.sql", true, None),
            Err(RiftError::Unsupported(_))
        ));

        let ro = test_profile(EngineKind::Postgres, EnvironmentTag::Prod, true);
        assert!(matches!(
            enforce_restore_safety(&ro, "backup.sql", true, None),
            Err(RiftError::ReadOnlyViolation(_))
        ));

        let staging = test_profile(EngineKind::Mysql, EnvironmentTag::Staging, false);
        let err = enforce_restore_safety(&staging, "backup.sql", true, None).unwrap_err();
        let hash = match err {
            RiftError::DestructiveConfirmationRequired { statement_hash, .. } => statement_hash,
            other => panic!("Expected confirmation challenge, got {other:?}"),
        };
        assert!(enforce_restore_safety(&staging, "backup.sql", true, Some(&hash)).is_ok());
    }
}
