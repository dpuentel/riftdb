use crate::drivers::redis::parser::parse_redis_commands;
use crate::models::SafetyClassification;

pub fn classify_redis_command_tokens(
    tokens: &[String],
) -> (SafetyClassification, Option<String>) {
    let Some(first) = tokens.first() else {
        return (SafetyClassification::ReadOnly, None);
    };
    let cmd = first.to_ascii_uppercase();
    let sub = tokens.get(1).map(|s| s.to_ascii_uppercase());

    match (cmd.as_str(), sub.as_deref()) {
        // Explicit subcommands that are read-only
        ("CONFIG", Some("GET"))
        | ("CLIENT", Some("LIST" | "INFO" | "GETNAME" | "ID"))
        | ("MEMORY", Some("USAGE" | "STATS" | "DOCTOR" | "MALLOC-SIZE"))
        | ("OBJECT", Some("ENCODING" | "IDLETIME" | "REFCOUNT" | "FREQ"))
        | ("SLOWLOG", Some("GET" | "LEN"))
        | ("ACL", Some("LIST" | "WHOAMI" | "USERS" | "GETUSER" | "CAT" | "LOG"))
        | ("XINFO", _)
        | ("CLUSTER", Some("INFO" | "NODES" | "SLOTS" | "SHARDS"))
        | ("COMMAND", Some("INFO" | "COUNT" | "LIST" | "DOCS"))
        | ("SCRIPT", Some("EXISTS"))
        | ("FUNCTION", Some("LIST" | "STATS" | "DUMP")) => {
            (SafetyClassification::ReadOnly, None)
        }

        // Destructive whole-command or subcommand operations
        ("FLUSHDB" | "FLUSHALL" | "SWAPDB" | "SHUTDOWN" | "FAILOVER" | "REPLICAOF" | "SLAVEOF", _) => {
            (
                SafetyClassification::Destructive,
                Some(format!("Destructive Redis command '{cmd}' affects database or cluster state.")),
            )
        }
        ("KEYS", _) => (
            SafetyClassification::Destructive,
            Some("KEYS blocks the Redis server and can cause outages; use bounded SCAN instead.".to_string()),
        ),
        ("DEBUG", _) => (
            SafetyClassification::Destructive,
            Some("DEBUG commands can block or alter the Redis server.".to_string()),
        ),
        ("CONFIG", Some("SET" | "RESETSTAT" | "REWRITE"))
        | ("SCRIPT", Some("FLUSH"))
        | ("FUNCTION", Some("FLUSH" | "DELETE" | "RESTORE"))
        | ("ACL", Some("DELUSER" | "SETUSER" | "LOAD"))
        | ("MODULE", Some("UNLOAD" | "LOAD"))
        | ("CLUSTER", Some("RESET" | "FAILOVER" | "FLUSHSLOTS")) => {
            let sub_name = sub.unwrap_or_default();
            (
                SafetyClassification::Destructive,
                Some(format!("Destructive Redis administration command '{cmd} {sub_name}'.")),
            )
        }

        // Standard Read-Only commands
        (
            "PING" | "ECHO" | "GET" | "MGET" | "GETRANGE" | "STRLEN" | "EXISTS" | "TTL" | "PTTL"
            | "EXPIRETIME" | "PEXPIRETIME" | "TYPE" | "SCAN" | "HGET" | "HGETALL" | "HMGET"
            | "HKEYS" | "HVALS" | "HSCAN" | "HLEN" | "HEXISTS" | "HSTRLEN" | "LRANGE" | "LLEN"
            | "LINDEX" | "LPOS" | "SMEMBERS" | "SISMEMBER" | "SMISMEMBER" | "SCARD" | "SSCAN"
            | "SRANDMEMBER" | "ZRANGE" | "ZREVRANGE" | "ZRANGEBYSCORE" | "ZREVRANGEBYSCORE"
            | "ZSCORE" | "ZMSCORE" | "ZRANK" | "ZREVRANK" | "ZCARD" | "ZCOUNT" | "ZSCAN"
            | "XRANGE" | "XREVRANGE" | "XLEN" | "INFO" | "DBSIZE" | "SELECT" | "TIME"
            | "LASTSAVE" | "ROLE" | "BITCOUNT" | "BITPOS" | "GETBIT" | "PFCOUNT" | "GEOPOS"
            | "GEODIST" | "GEORADIUS_RO" | "GEOSEARCH" | "DUMP",
            _,
        ) => (SafetyClassification::ReadOnly, None),

        _ => (SafetyClassification::Write, None),
    }
}

pub fn classify_redis(query: &str) -> (SafetyClassification, Vec<String>, Option<String>) {
    let trimmed = query.trim();
    if trimmed.is_empty() {
        return (SafetyClassification::ReadOnly, Vec::new(), None);
    }

    let Ok(commands) = parse_redis_commands(trimmed) else {
        return (
            SafetyClassification::Write,
            vec![trimmed.to_string()],
            Some("Malformed Redis command syntax; treated as mutating for safety.".to_string()),
        );
    };

    if commands.is_empty() {
        return (SafetyClassification::ReadOnly, Vec::new(), None);
    }

    let mut highest = SafetyClassification::ReadOnly;
    let mut matched = Vec::new();
    let mut reasons = Vec::new();

    for tokens in commands {
        let (class, reason) = classify_redis_command_tokens(&tokens);
        let cmd_text = tokens.join(" ");
        match class {
            SafetyClassification::Destructive => {
                highest = SafetyClassification::Destructive;
                matched.push(cmd_text);
                if let Some(r) = reason {
                    reasons.push(r);
                }
            }
            SafetyClassification::Write => {
                if highest != SafetyClassification::Destructive {
                    highest = SafetyClassification::Write;
                }
                matched.push(cmd_text);
            }
            SafetyClassification::ReadOnly => {}
        }
    }

    let combined_reason = if reasons.is_empty() {
        None
    } else {
        Some(reasons.join(" "))
    };
    (highest, matched, combined_reason)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::error::RiftError;
    use crate::models::{ConnectionProfile, EngineKind, EnvironmentTag, SshConfig, TlsConfig};
    use crate::safety::{assess_query, enforce_safety};

    fn redis_profile(env: EnvironmentTag, read_only: bool) -> ConnectionProfile {
        ConnectionProfile {
            id: "redis-test".to_string(),
            workspace_id: "ws-1".to_string(),
            folder_id: None,
            name: "Redis Test".to_string(),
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
    fn classifies_readonly_write_and_destructive_redis_commands() {
        let ro_cases = [
            "PING",
            "GET \"user:1001\"",
            "HGETALL user:1001:profile",
            "SCAN 0 MATCH \"user:*\" COUNT 100",
            "ZRANGE leaderboard 0 50 WITHSCORES",
            "CONFIG GET maxmemory",
            "MEMORY USAGE user:1001",
        ];
        for q in ro_cases {
            let a = assess_query(EngineKind::Redis, EnvironmentTag::Prod, q);
            assert_eq!(a.classification, SafetyClassification::ReadOnly, "query={q}");
        }

        let write_cases = [
            "SET foo bar EX 60",
            "HSET \"user:1\" \"name\" \"Alice\"",
            "ZADD leaderboard 42 \"alice\"",
            "EXPIRE session:1 3600",
            "DEL session:1",
        ];
        for q in write_cases {
            let a = assess_query(EngineKind::Redis, EnvironmentTag::Prod, q);
            assert_eq!(a.classification, SafetyClassification::Write, "query={q}");
        }

        let destructive_cases = [
            "FLUSHDB",
            "FLUSHALL",
            "SWAPDB 0 1",
            "CONFIG SET maxmemory 100mb",
            "SCRIPT FLUSH",
            "KEYS *",
            "GET a\nFLUSHDB",
        ];
        for q in destructive_cases {
            let a = assess_query(EngineKind::Redis, EnvironmentTag::Prod, q);
            assert_eq!(
                a.classification,
                SafetyClassification::Destructive,
                "query={q}"
            );
            assert!(a.requires_confirmation);
        }
    }

    #[test]
    fn enforces_read_only_and_staging_prod_destructive_confirmations() {
        let ro = redis_profile(EnvironmentTag::Prod, true);
        assert!(enforce_safety(&ro, "GET user:1\nHSCAN user:1 0", None).is_ok());
        assert!(matches!(
            enforce_safety(&ro, "SET foo bar", None),
            Err(RiftError::ReadOnlyViolation(_))
        ));
        assert!(matches!(
            enforce_safety(&ro, "FLUSHDB", None),
            Err(RiftError::ReadOnlyViolation(_))
        ));

        let prod = redis_profile(EnvironmentTag::Prod, false);
        let challenge = enforce_safety(&prod, "FLUSHALL", None).unwrap_err();
        let hash = match challenge {
            RiftError::DestructiveConfirmationRequired { statement_hash, .. } => statement_hash,
            other => panic!("unexpected: {other:?}"),
        };
        assert!(enforce_safety(&prod, "FLUSHALL", Some(&hash)).is_ok());
    }
}
