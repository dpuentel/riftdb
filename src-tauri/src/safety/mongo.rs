use crate::drivers::mongo::parser::{parse_mql, ParsedMqlCommand};
use crate::models::SafetyClassification;

const READ_ONLY_COMMANDS: &[&str] = &[
    "ping",
    "buildinfo",
    "serverstatus",
    "listcollections",
    "listdatabases",
    "collstats",
    "dbstats",
    "explain",
    "connectionstatus",
    "hello",
    "ismaster",
    "whatsmyuri",
    "hostinfo",
];

const DESTRUCTIVE_COMMANDS: &[&str] = &["drop", "dropdatabase", "dropindexes", "dropuser"];

pub fn classify_mongo(query: &str) -> (SafetyClassification, Vec<String>, Option<String>) {
    let trimmed = query.trim();
    if trimmed.is_empty() {
        return (SafetyClassification::ReadOnly, Vec::new(), None);
    }

    match parse_mql(trimmed) {
        Ok(cmd) => match cmd {
            ParsedMqlCommand::Find { .. }
            | ParsedMqlCommand::FindOne { .. }
            | ParsedMqlCommand::CountDocuments { .. }
            | ParsedMqlCommand::EstimatedDocumentCount { .. }
            | ParsedMqlCommand::Distinct { .. }
            | ParsedMqlCommand::GetIndexes { .. }
            | ParsedMqlCommand::GetCollectionNames
            | ParsedMqlCommand::DbStats => (SafetyClassification::ReadOnly, Vec::new(), None),

            ParsedMqlCommand::Aggregate { ref pipeline, .. } => {
                let mutates = pipeline
                    .iter()
                    .any(|stage| stage.contains_key("$out") || stage.contains_key("$merge"));
                if mutates {
                    (
                        SafetyClassification::Write,
                        vec![trimmed.to_string()],
                        None,
                    )
                } else {
                    (SafetyClassification::ReadOnly, Vec::new(), None)
                }
            }

            ParsedMqlCommand::InsertOne { .. }
            | ParsedMqlCommand::InsertMany { .. }
            | ParsedMqlCommand::UpdateOne { .. }
            | ParsedMqlCommand::ReplaceOne { .. }
            | ParsedMqlCommand::DeleteOne { .. } => (
                SafetyClassification::Write,
                vec![trimmed.to_string()],
                None,
            ),

            ParsedMqlCommand::UpdateMany { ref filter, .. } => {
                if filter.is_empty() {
                    (
                        SafetyClassification::Destructive,
                        vec![trimmed.to_string()],
                        Some(
                            "updateMany({}) affects all documents in the collection.".to_string(),
                        ),
                    )
                } else {
                    (
                        SafetyClassification::Write,
                        vec![trimmed.to_string()],
                        None,
                    )
                }
            }

            ParsedMqlCommand::DeleteMany { ref filter, .. } => {
                if filter.is_empty() {
                    (
                        SafetyClassification::Destructive,
                        vec![trimmed.to_string()],
                        Some(
                            "deleteMany({}) deletes all documents in the collection.".to_string(),
                        ),
                    )
                } else {
                    (
                        SafetyClassification::Write,
                        vec![trimmed.to_string()],
                        None,
                    )
                }
            }

            ParsedMqlCommand::DropCollection { ref collection } => (
                SafetyClassification::Destructive,
                vec![trimmed.to_string()],
                Some(format!(
                    "Destructive drop() on collection '{collection}' detected."
                )),
            ),

            ParsedMqlCommand::DropDatabase => (
                SafetyClassification::Destructive,
                vec![trimmed.to_string()],
                Some("Destructive dropDatabase() command detected.".to_string()),
            ),

            ParsedMqlCommand::RunCommand { ref command, .. } => {
                let first_key = command
                    .keys()
                    .next()
                    .map(|k| k.to_ascii_lowercase())
                    .unwrap_or_default();
                if DESTRUCTIVE_COMMANDS.contains(&first_key.as_str()) {
                    (
                        SafetyClassification::Destructive,
                        vec![trimmed.to_string()],
                        Some(format!(
                            "Destructive MongoDB admin command '{first_key}' detected."
                        )),
                    )
                } else if READ_ONLY_COMMANDS.contains(&first_key.as_str()) {
                    (SafetyClassification::ReadOnly, Vec::new(), None)
                } else {
                    (
                        SafetyClassification::Write,
                        vec![trimmed.to_string()],
                        None,
                    )
                }
            }
        },
        Err(_) => classify_mongo_fallback(trimmed),
    }
}

fn classify_mongo_fallback(trimmed: &str) -> (SafetyClassification, Vec<String>, Option<String>) {
    let lower = trimmed.to_ascii_lowercase();
    if lower.contains(".dropdatabase(")
        || lower.contains(".drop(")
        || (lower.contains(".deletemany(") && lower.contains("{}"))
        || (lower.contains(".updatemany(") && lower.contains("{}"))
    {
        return (
            SafetyClassification::Destructive,
            vec![trimmed.to_string()],
            Some("Destructive MongoDB command detected (drop / bulk empty filter).".to_string()),
        );
    }
    if lower.contains(".insertone(")
        || lower.contains(".insertmany(")
        || lower.contains(".updateone(")
        || lower.contains(".updatemany(")
        || lower.contains(".replaceone(")
        || lower.contains(".deleteone(")
        || lower.contains(".deletemany(")
        || lower.contains(".runcommand(")
        || lower.contains(".admincommand(")
    {
        return (
            SafetyClassification::Write,
            vec![trimmed.to_string()],
            None,
        );
    }
    (SafetyClassification::ReadOnly, Vec::new(), None)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::error::RiftError;
    use crate::models::{ConnectionProfile, EngineKind, EnvironmentTag, SshConfig, TlsConfig};
    use crate::safety::{assess_query, enforce_safety};

    fn mongo_profile(environment: EnvironmentTag, read_only: bool) -> ConnectionProfile {
        ConnectionProfile {
            id: "conn-mg".to_string(),
            workspace_id: "ws-1".to_string(),
            folder_id: None,
            name: "mongo-test".to_string(),
            engine: EngineKind::Mongo,
            environment,
            host: "127.0.0.1".to_string(),
            port: 27017,
            database_name: Some("app".to_string()),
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
    fn classifies_mql_ast_operations_accurately() {
        assert_eq!(
            assess_query(EngineKind::Mongo, EnvironmentTag::Prod, "db.users.find({ active: true }).limit(10)").classification,
            SafetyClassification::ReadOnly
        );
        assert_eq!(
            assess_query(EngineKind::Mongo, EnvironmentTag::Prod, "db.users.aggregate([{ $match: { ok: true } }, { $count: 'n' }])").classification,
            SafetyClassification::ReadOnly
        );
        assert_eq!(
            assess_query(EngineKind::Mongo, EnvironmentTag::Prod, "db.users.aggregate([{ $match: { ok: true } }, { $out: 'archive' }])").classification,
            SafetyClassification::Write
        );
        assert_eq!(
            assess_query(EngineKind::Mongo, EnvironmentTag::Prod, "db.users.deleteMany({ status: 'expired' })").classification,
            SafetyClassification::Write
        );
        assert_eq!(
            assess_query(EngineKind::Mongo, EnvironmentTag::Prod, "db.users.deleteMany({})").classification,
            SafetyClassification::Destructive
        );
        assert_eq!(
            assess_query(EngineKind::Mongo, EnvironmentTag::Prod, "db.users.updateMany({}, { $set: { archived: true } })").classification,
            SafetyClassification::Destructive
        );
        assert_eq!(
            assess_query(EngineKind::Mongo, EnvironmentTag::Prod, "db.users.drop()").classification,
            SafetyClassification::Destructive
        );
        assert_eq!(
            assess_query(EngineKind::Mongo, EnvironmentTag::Prod, "db.dropDatabase()").classification,
            SafetyClassification::Destructive
        );
    }

    #[test]
    fn enforces_read_only_and_staging_prod_confirmation_for_mongo() {
        let ro = mongo_profile(EnvironmentTag::Prod, true);
        assert!(enforce_safety(&ro, "db.orders.find({ total: { $gt: 0 } })", None).is_ok());
        assert!(enforce_safety(&ro, "db.orders.countDocuments({})", None).is_ok());
        assert!(enforce_safety(&ro, "db.orders.distinct('status')", None).is_ok());
        assert!(enforce_safety(&ro, "db.orders.getIndexes()", None).is_ok());

        for mutating in [
            "db.orders.insertOne({ a: 1 })",
            "db.orders.insertMany([{ a: 1 }])",
            "db.orders.updateOne({ _id: 1 }, { $set: { a: 2 } })",
            "db.orders.updateMany({ status: 'old' }, { $set: { a: 2 } })",
            "db.orders.deleteOne({ _id: 1 })",
            "db.orders.deleteMany({ status: 'old' })",
            "db.orders.drop()",
            "db.dropDatabase()",
        ] {
            let err = enforce_safety(&ro, mutating, None).unwrap_err();
            assert!(
                matches!(err, RiftError::ReadOnlyViolation(_)),
                "expected ReadOnlyViolation for '{mutating}', got {err:?}"
            );
        }

        for env in [EnvironmentTag::Staging, EnvironmentTag::Prod] {
            let profile = mongo_profile(env, false);
            for destructive in ["db.orders.deleteMany({})", "db.orders.drop()", "db.dropDatabase()"] {
                let err = enforce_safety(&profile, destructive, None).unwrap_err();
                let hash = match err {
                    RiftError::DestructiveConfirmationRequired { statement_hash, .. } => {
                        statement_hash
                    }
                    other => panic!("expected DestructiveConfirmationRequired for {destructive}, got {other:?}"),
                };
                assert!(enforce_safety(&profile, destructive, Some(&hash)).is_ok());
            }
        }
    }
}
