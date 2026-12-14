use crate::drivers::redis::parser::format_redis_arg_for_preview;
use crate::error::{RiftError, RiftResult};
use crate::models::{SafetyClassification, StagingOperation};
use crate::safety::redis::classify_redis_command_tokens;

pub fn preview_redis_batch(ops: &[StagingOperation]) -> RiftResult<Vec<String>> {
    if ops.is_empty() {
        return Err(RiftError::Validation(
            "No staged operations to preview.".to_string(),
        ));
    }

    let mut lines = Vec::with_capacity(ops.len());
    for op in ops {
        match op {
            StagingOperation::RedisCommand { command, args, db } => {
                let cmd_upper = command.trim().to_ascii_uppercase();
                if cmd_upper.is_empty() {
                    return Err(RiftError::Validation(
                        "Redis staged command cannot be empty.".to_string(),
                    ));
                }
                let formatted_args: Vec<String> = args
                    .iter()
                    .map(|a| format_redis_arg_for_preview(a))
                    .collect();
                let base = if formatted_args.is_empty() {
                    cmd_upper
                } else {
                    format!("{cmd_upper} {}", formatted_args.join(" "))
                };
                if let Some(db_num) = db {
                    lines.push(format!("SELECT {db_num} && {base}"));
                } else {
                    lines.push(base);
                }
            }
            _ => {
                return Err(RiftError::Unsupported(
                    "Non-Redis staging operation passed to Redis preview.".to_string(),
                ));
            }
        }
    }
    Ok(lines)
}

pub fn redis_op_requires_confirmation(op: &StagingOperation) -> bool {
    let StagingOperation::RedisCommand { command, args, .. } = op else {
        return false;
    };
    let mut tokens = Vec::with_capacity(1 + args.len());
    tokens.push(command.trim().to_string());
    tokens.extend(args.iter().cloned());
    let cmd_upper = tokens[0].to_ascii_uppercase();
    if matches!(cmd_upper.as_str(), "DEL" | "UNLINK") {
        return true;
    }
    let (class, _) = classify_redis_command_tokens(&tokens);
    class == SafetyClassification::Destructive
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::error::RiftError;
    use crate::models::{ConnectionProfile, EngineKind, EnvironmentTag, SshConfig, TlsConfig};
    use crate::staging::enforce_staging_safety;

    fn redis_conn(env: EnvironmentTag, read_only: bool) -> ConnectionProfile {
        ConnectionProfile {
            id: "r-1".to_string(),
            workspace_id: "w-1".to_string(),
            folder_id: None,
            name: "Prod Redis".to_string(),
            engine: EngineKind::Redis,
            environment: env,
            host: "127.0.0.1".to_string(),
            port: 6379,
            database_name: Some("0".to_string()),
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
    fn previews_redis_commands_and_enforces_prod_del_confirmation() {
        let ops = vec![
            StagingOperation::RedisCommand {
                command: "hset".to_string(),
                args: vec!["user:1001".to_string(), "role".to_string(), "admin user".to_string()],
                db: Some(0),
            },
            StagingOperation::RedisCommand {
                command: "del".to_string(),
                args: vec!["session:stale".to_string()],
                db: None,
            },
        ];

        let preview = preview_redis_batch(&ops).expect("preview redis");
        assert_eq!(preview[0], r#"SELECT 0 && HSET user:1001 role "admin user""#);
        assert_eq!(preview[1], "DEL session:stale");

        let prod = redis_conn(EnvironmentTag::Prod, false);
        let challenge = enforce_staging_safety(&prod, &ops, None).unwrap_err();
        let hash = match challenge {
            RiftError::DestructiveConfirmationRequired { statement_hash, .. } => statement_hash,
            other => panic!("unexpected: {other:?}"),
        };
        assert!(enforce_staging_safety(&prod, &ops, Some(&hash)).is_ok());

        let ro = redis_conn(EnvironmentTag::Local, true);
        assert!(matches!(
            enforce_staging_safety(&ro, &ops, None),
            Err(RiftError::ReadOnlyViolation(_))
        ));
    }
}
