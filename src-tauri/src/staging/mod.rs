pub mod mongo;
pub mod sql;

use crate::error::{RiftError, RiftResult};
use crate::models::{ConnectionProfile, EngineKind, EnvironmentTag, StagingOperation};

pub fn preview_staged_batch(engine: EngineKind, ops: &[StagingOperation]) -> RiftResult<Vec<String>> {
    match engine {
        EngineKind::Postgres | EngineKind::Mysql | EngineKind::Mariadb => {
            sql::preview_sql_batch(engine, ops)
        }
        EngineKind::Mongo => mongo::preview_mongo_batch(ops),
        EngineKind::Redis => Err(RiftError::Unsupported(format!(
            "Staging preview for {engine:?} is not yet supported."
        ))),
    }
}

/// Validates read-only restrictions and `Staging`/`Prod` destructive confirmations
/// for staged operations before touching any driver.
pub fn enforce_staging_safety(
    profile: &ConnectionProfile,
    ops: &[StagingOperation],
    confirmed_destructive_hash: Option<&str>,
) -> RiftResult<Vec<String>> {
    if ops.is_empty() {
        return Err(RiftError::Validation(
            "No staged operations to apply.".to_string(),
        ));
    }

    if profile.read_only {
        return Err(RiftError::ReadOnlyViolation(format!(
            "Connection '{}' is configured as Read-Only; staged writes are blocked.",
            profile.name
        )));
    }

    let preview = preview_staged_batch(profile.engine, ops)?;

    let has_delete = ops.iter().any(|op| {
        matches!(
            op,
            StagingOperation::SqlDelete { .. } | StagingOperation::MongoDelete { .. }
        )
    });

    if has_delete && matches!(profile.environment, EnvironmentTag::Staging | EnvironmentTag::Prod)
    {
        let joined = preview.join("\n");
        let hash = crate::safety::sql::compute_statement_hash(&joined);
        if confirmed_destructive_hash != Some(hash.as_str()) {
            return Err(RiftError::DestructiveConfirmationRequired {
                statement_hash: hash,
                reason: format!(
                    "Staged DELETE operation(s) require explicit confirmation on {} connection '{}'.",
                    format!("{:?}", profile.environment).to_uppercase(),
                    profile.name
                ),
            });
        }
    }

    Ok(preview)
}

pub fn ensure_sql_engine(engine: EngineKind) -> RiftResult<()> {
    match engine {
        EngineKind::Postgres | EngineKind::Mysql | EngineKind::Mariadb => Ok(()),
        other => Err(RiftError::Unsupported(format!(
            "SQL staging does not support engine {other:?}."
        ))),
    }
}
