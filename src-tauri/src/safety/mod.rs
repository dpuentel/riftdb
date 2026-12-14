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
        EngineKind::Mongo => classify_mongo_baseline(query),
        EngineKind::Redis => classify_redis_baseline(query),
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

fn classify_mongo_baseline(query: &str) -> (SafetyClassification, Vec<String>, Option<String>) {
    let trimmed = query.trim();
    if trimmed.is_empty() {
        return (SafetyClassification::ReadOnly, Vec::new(), None);
    }
    let lower = trimmed.to_ascii_lowercase();
    if lower.contains(".dropdatabase(")
        || lower.contains(".drop(")
        || (lower.contains(".deletemany(") && lower.contains("{}"))
    {
        return (
            SafetyClassification::Destructive,
            vec![trimmed.to_string()],
            Some("Destructive MongoDB command detected (drop / deleteMany).".to_string()),
        );
    }
    if lower.contains(".insertone(")
        || lower.contains(".insertmany(")
        || lower.contains(".updateone(")
        || lower.contains(".updatemany(")
        || lower.contains(".replaceone(")
        || lower.contains(".deleteone(")
        || lower.contains(".deletemany(")
    {
        return (SafetyClassification::Write, vec![trimmed.to_string()], None);
    }
    (SafetyClassification::ReadOnly, Vec::new(), None)
}

fn classify_redis_baseline(query: &str) -> (SafetyClassification, Vec<String>, Option<String>) {
    let trimmed = query.trim();
    if trimmed.is_empty() {
        return (SafetyClassification::ReadOnly, Vec::new(), None);
    }
    let cmd = trimmed
        .split_whitespace()
        .next()
        .unwrap_or("")
        .to_ascii_uppercase();
    match cmd.as_str() {
        "PING" | "ECHO" | "GET" | "MGET" | "EXISTS" | "TTL" | "PTTL" | "TYPE" | "SCAN"
        | "HGET" | "HGETALL" | "HMGET" | "HSCAN" | "HLEN" | "LRANGE" | "LLEN" | "LINDEX"
        | "SMEMBERS" | "SISMEMBER" | "SCARD" | "SSCAN" | "ZRANGE" | "ZRANGEBYSCORE" | "ZSCORE"
        | "ZCARD" | "ZSCAN" | "XRANGE" | "XLEN" | "INFO" | "DBSIZE" | "SELECT" => {
            (SafetyClassification::ReadOnly, Vec::new(), None)
        }
        "FLUSHDB" | "FLUSHALL" | "SWAPDB" | "SHUTDOWN" => (
            SafetyClassification::Destructive,
            vec![trimmed.to_string()],
            Some(format!("Destructive Redis command '{cmd}' detected.")),
        ),
        _ => (SafetyClassification::Write, vec![trimmed.to_string()], None),
    }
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
}
