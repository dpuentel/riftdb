use std::collections::{BTreeSet, HashMap, HashSet};

use serde::{Deserialize, Serialize};

use crate::error::{RiftError, RiftResult};
use crate::models::{utc_now_rfc3339, ConnectionProfile, EngineKind, EnvironmentTag};
use crate::safety::sql::compute_statement_hash;

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum MonitorHealthStatus {
    Online,
    Degraded,
    Offline,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "snake_case")]
pub struct MonitorSnapshotRequest {
    pub connection_id: String,
    #[serde(default)]
    pub excluded_databases: Vec<String>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
pub struct MonitorConnectionsSummary {
    pub active: u64,
    pub total: u64,
    pub max: Option<u64>,
    pub idle: Option<u64>,
    pub waiting: Option<u64>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
pub struct MonitorMemoryMetrics {
    pub used_bytes: Option<u64>,
    pub max_bytes: Option<u64>,
    pub rss_bytes: Option<u64>,
    pub cache_hit_ratio: Option<f64>,
    pub fragmentation_ratio: Option<f64>,
    pub evicted_keys: Option<u64>,
    pub label: Option<String>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
pub struct MonitorThroughputMetrics {
    pub total_commands_or_queries: Option<u64>,
    pub instantaneous_ops_per_sec: Option<f64>,
    pub commits: Option<u64>,
    pub rollbacks: Option<u64>,
    pub slow_queries: Option<u64>,
    pub deadlocks: Option<u64>,
    pub bytes_in: Option<u64>,
    pub bytes_out: Option<u64>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct MonitorReplicationInfo {
    pub role: String,
    pub replica_count: Option<u64>,
    pub lag_seconds: Option<f64>,
    pub details: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct MonitorDatabaseMetric {
    pub name: String,
    pub size_bytes: Option<u64>,
    pub active_connections: Option<u64>,
    pub object_count: Option<u64>,
    pub extra: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct MonitorActivityEntry {
    pub id: String,
    pub user: Option<String>,
    pub database: Option<String>,
    pub client_addr: Option<String>,
    pub state: String,
    pub duration_ms: Option<u64>,
    pub wait_event: Option<String>,
    pub command: String,
    pub cancellable: bool,
    pub terminable: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct MonitorLockEntry {
    pub blocked_pid: String,
    pub blocking_pid: Option<String>,
    pub database: Option<String>,
    pub relation: Option<String>,
    pub mode: String,
    pub wait_duration_ms: Option<u64>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct MonitorSnapshot {
    pub connection_id: String,
    pub engine: EngineKind,
    pub collected_at: String,
    pub status: MonitorHealthStatus,
    pub latency_ms: u64,
    pub server_version: String,
    pub uptime_seconds: Option<u64>,
    pub tls_active: bool,
    pub ssh_tunnel_active: bool,
    pub connections: MonitorConnectionsSummary,
    pub memory: MonitorMemoryMetrics,
    pub throughput: MonitorThroughputMetrics,
    pub replication: Option<MonitorReplicationInfo>,
    pub available_databases: Vec<String>,
    pub excluded_databases: Vec<String>,
    pub databases: Vec<MonitorDatabaseMetric>,
    pub activities: Vec<MonitorActivityEntry>,
    pub locks: Vec<MonitorLockEntry>,
    pub warnings: Vec<String>,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum MonitorTerminateMode {
    Cancel,
    Terminate,
}

impl MonitorTerminateMode {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Cancel => "cancel",
            Self::Terminate => "terminate",
        }
    }
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "snake_case")]
pub struct MonitorTerminateRequest {
    pub connection_id: String,
    pub activity_id: String,
    pub mode: MonitorTerminateMode,
    pub confirmed_destructive_hash: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct MonitorTerminateResponse {
    pub connection_id: String,
    pub activity_id: String,
    pub mode: MonitorTerminateMode,
    pub succeeded: bool,
    pub message: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct ConnectionHealthProbe {
    pub connection_id: String,
    pub engine: EngineKind,
    pub status: MonitorHealthStatus,
    pub latency_ms: Option<u64>,
    pub server_version: Option<String>,
    pub error: Option<String>,
    pub checked_at: String,
}

pub fn normalize_excluded_set(excluded: &[String]) -> HashSet<String> {
    excluded
        .iter()
        .map(|s| s.trim().to_ascii_lowercase())
        .filter(|s| !s.is_empty())
        .collect()
}

pub fn filter_monitor_snapshot(snapshot: &mut MonitorSnapshot, excluded_databases: &[String]) {
    let mut all_dbs: BTreeSet<String> = snapshot
        .available_databases
        .iter()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .collect();
    for db in &snapshot.databases {
        let trimmed = db.name.trim();
        if !trimmed.is_empty() {
            all_dbs.insert(trimmed.to_string());
        }
    }
    snapshot.available_databases = all_dbs.into_iter().collect();

    let mut clean_excluded: BTreeSet<String> = BTreeSet::new();
    for raw in excluded_databases {
        let trimmed = raw.trim();
        if !trimmed.is_empty() {
            clean_excluded.insert(trimmed.to_string());
        }
    }
    snapshot.excluded_databases = clean_excluded.into_iter().collect();

    let excluded_set = normalize_excluded_set(excluded_databases);
    if excluded_set.is_empty() {
        return;
    }

    snapshot
        .databases
        .retain(|db| !excluded_set.contains(&db.name.trim().to_ascii_lowercase()));

    snapshot.activities.retain(|act| match &act.database {
        Some(db) if !db.trim().is_empty() => {
            !excluded_set.contains(&db.trim().to_ascii_lowercase())
        }
        _ => true,
    });

    snapshot.locks.retain(|lock| match &lock.database {
        Some(db) if !db.trim().is_empty() => {
            !excluded_set.contains(&db.trim().to_ascii_lowercase())
        }
        _ => true,
    });
}

pub fn compute_cache_hit_ratio(hits: u64, misses: u64) -> Option<f64> {
    let total = hits.saturating_add(misses);
    if total == 0 {
        return None;
    }
    let ratio = (hits as f64 / total as f64) * 100.0;
    Some((ratio * 100.0).round() / 100.0)
}

pub fn parse_redis_info_sections(raw: &str) -> HashMap<String, String> {
    let mut map = HashMap::new();
    for line in raw.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() || trimmed.starts_with('#') {
            continue;
        }
        if let Some((k, v)) = trimmed.split_once(':') {
            map.insert(k.trim().to_string(), v.trim().to_string());
        }
    }
    map
}

fn parse_info_u64(map: &HashMap<String, String>, key: &str) -> Option<u64> {
    map.get(key).and_then(|v| v.parse::<u64>().ok())
}

fn parse_info_f64(map: &HashMap<String, String>, key: &str) -> Option<f64> {
    map.get(key).and_then(|v| v.parse::<f64>().ok())
}

fn parse_keyspace_db_entry(name: &str, raw_val: &str) -> Option<MonitorDatabaseMetric> {
    let mut keys: Option<u64> = None;
    let mut expires: Option<u64> = None;
    let mut avg_ttl: Option<u64> = None;

    for part in raw_val.split(',') {
        if let Some((k, v)) = part.trim().split_once('=') {
            match k {
                "keys" => keys = v.parse::<u64>().ok(),
                "expires" => expires = v.parse::<u64>().ok(),
                "avg_ttl" => avg_ttl = v.parse::<u64>().ok(),
                _ => {}
            }
        }
    }

    let extra = match (expires, avg_ttl) {
        (Some(exp), Some(ttl)) => Some(format!("{exp} expires · avg TTL {ttl}ms")),
        (Some(exp), None) => Some(format!("{exp} expires")),
        _ => None,
    };

    Some(MonitorDatabaseMetric {
        name: name.to_string(),
        size_bytes: None,
        active_connections: None,
        object_count: keys,
        extra,
    })
}

pub fn build_redis_monitor_from_info(
    connection_id: &str,
    raw_info: &str,
    latency_ms: u64,
    tls_active: bool,
    ssh_tunnel_active: bool,
    default_db: u8,
) -> MonitorSnapshot {
    let info = parse_redis_info_sections(raw_info);
    let version = info
        .get("redis_version")
        .map(|v| format!("Redis {v}"))
        .unwrap_or_else(|| "Redis".to_string());
    let uptime_seconds = parse_info_u64(&info, "uptime_in_seconds");

    let connected_clients = parse_info_u64(&info, "connected_clients").unwrap_or(0);
    let blocked_clients = parse_info_u64(&info, "blocked_clients").unwrap_or(0);
    let maxclients = parse_info_u64(&info, "maxclients");

    let used_memory = parse_info_u64(&info, "used_memory");
    let max_memory = parse_info_u64(&info, "maxmemory").filter(|&m| m > 0);
    let rss_memory = parse_info_u64(&info, "used_memory_rss");
    let frag_ratio = parse_info_f64(&info, "mem_fragmentation_ratio");
    let hits = parse_info_u64(&info, "keyspace_hits").unwrap_or(0);
    let misses = parse_info_u64(&info, "keyspace_misses").unwrap_or(0);
    let evicted = parse_info_u64(&info, "evicted_keys");
    let maxmemory_policy = info.get("maxmemory_policy").cloned();

    let total_cmds = parse_info_u64(&info, "total_commands_processed");
    let inst_ops = parse_info_f64(&info, "instantaneous_ops_per_sec");
    let bytes_in = parse_info_u64(&info, "total_net_input_bytes");
    let bytes_out = parse_info_u64(&info, "total_net_output_bytes");
    let expired = parse_info_u64(&info, "expired_keys");

    let role = info
        .get("role")
        .cloned()
        .unwrap_or_else(|| "master".to_string());
    let connected_slaves = parse_info_u64(&info, "connected_slaves");
    let aof_enabled = parse_info_u64(&info, "aof_enabled").unwrap_or(0) == 1;
    let rdb_changes = parse_info_u64(&info, "rdb_changes_since_last_save").unwrap_or(0);
    let repl_details = Some(format!(
        "AOF: {} · RDB unsaved changes: {rdb_changes}",
        if aof_enabled { "on" } else { "off" }
    ));

    let mut keyspace_dbs: Vec<(u8, MonitorDatabaseMetric)> = Vec::new();
    for (k, v) in &info {
        if let Some(idx_str) = k.strip_prefix("db") {
            if let Ok(idx) = idx_str.parse::<u8>() {
                if let Some(metric) = parse_keyspace_db_entry(k, v) {
                    keyspace_dbs.push((idx, metric));
                }
            }
        }
    }
    keyspace_dbs.sort_by_key(|(idx, _)| *idx);

    let mut databases: Vec<MonitorDatabaseMetric> =
        keyspace_dbs.into_iter().map(|(_, m)| m).collect();
    let default_name = format!("db{default_db}");
    if !databases.iter().any(|d| d.name == default_name) {
        databases.push(MonitorDatabaseMetric {
            name: default_name,
            size_bytes: None,
            active_connections: None,
            object_count: Some(0),
            extra: Some("0 keys".to_string()),
        });
    }

    let available_databases: Vec<String> = databases.iter().map(|d| d.name.clone()).collect();
    let status = if let Some(max) = maxclients {
        if max > 0 && (connected_clients as f64 / max as f64) > 0.9 {
            MonitorHealthStatus::Degraded
        } else {
            MonitorHealthStatus::Online
        }
    } else {
        MonitorHealthStatus::Online
    };

    let mut label_parts = Vec::new();
    if let Some(policy) = maxmemory_policy {
        label_parts.push(format!("policy: {policy}"));
    }
    if let Some(exp) = expired {
        label_parts.push(format!("expired: {exp}"));
    }

    MonitorSnapshot {
        connection_id: connection_id.to_string(),
        engine: EngineKind::Redis,
        collected_at: utc_now_rfc3339(),
        status,
        latency_ms,
        server_version: version,
        uptime_seconds,
        tls_active,
        ssh_tunnel_active,
        connections: MonitorConnectionsSummary {
            active: connected_clients,
            total: connected_clients,
            max: maxclients,
            idle: None,
            waiting: Some(blocked_clients),
        },
        memory: MonitorMemoryMetrics {
            used_bytes: used_memory,
            max_bytes: max_memory,
            rss_bytes: rss_memory,
            cache_hit_ratio: compute_cache_hit_ratio(hits, misses),
            fragmentation_ratio: frag_ratio,
            evicted_keys: evicted,
            label: if label_parts.is_empty() {
                None
            } else {
                Some(label_parts.join(" · "))
            },
        },
        throughput: MonitorThroughputMetrics {
            total_commands_or_queries: total_cmds,
            instantaneous_ops_per_sec: inst_ops,
            commits: None,
            rollbacks: None,
            slow_queries: None,
            deadlocks: None,
            bytes_in,
            bytes_out,
        },
        replication: Some(MonitorReplicationInfo {
            role,
            replica_count: connected_slaves,
            lag_seconds: None,
            details: repl_details,
        }),
        available_databases,
        excluded_databases: Vec::new(),
        databases,
        activities: Vec::new(),
        locks: Vec::new(),
        warnings: Vec::new(),
    }
}

pub fn parse_redis_client_list(raw: &str) -> Vec<MonitorActivityEntry> {
    let mut entries = Vec::new();
    for line in raw.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        let mut kv = HashMap::new();
        for token in trimmed.split_whitespace() {
            if let Some((k, v)) = token.split_once('=') {
                kv.insert(k, v);
            }
        }
        let Some(id) = kv.get("id").copied() else {
            continue;
        };
        let db = kv.get("db").map(|d| format!("db{d}"));
        let addr = kv.get("addr").map(|s| (*s).to_string());
        let user = kv
            .get("user")
            .filter(|&&u| !u.is_empty() && u != "default")
            .map(|s| (*s).to_string())
            .or_else(|| kv.get("name").filter(|&&n| !n.is_empty()).map(|s| (*s).to_string()));
        let idle_secs = kv.get("idle").and_then(|s| s.parse::<u64>().ok());
        let cmd = kv.get("cmd").copied().unwrap_or("idle").to_string();
        let flags = kv.get("flags").copied().unwrap_or("N");
        let state = if idle_secs == Some(0) {
            format!("active ({flags})")
        } else {
            format!("idle ({flags})")
        };

        entries.push(MonitorActivityEntry {
            id: id.to_string(),
            user,
            database: db,
            client_addr: addr,
            state,
            duration_ms: idle_secs.map(|s| s.saturating_mul(1000)),
            wait_event: None,
            command: format!("CLIENT {cmd}"),
            cancellable: false,
            terminable: true,
        });
    }
    entries
}

pub fn enforce_monitor_terminate_safety(
    profile: &ConnectionProfile,
    activity_id: &str,
    mode: MonitorTerminateMode,
    confirmed_hash: Option<&str>,
) -> RiftResult<()> {
    if profile.read_only {
        return Err(RiftError::ReadOnlyViolation(format!(
            "Connection '{}' is Read-Only; cancelling or terminating sessions is blocked.",
            profile.name
        )));
    }

    let trimmed_id = activity_id.trim();
    if trimmed_id.is_empty() {
        return Err(RiftError::Validation(
            "Activity ID cannot be empty.".to_string(),
        ));
    }

    match profile.engine {
        EngineKind::Postgres | EngineKind::Mongo => {
            if trimmed_id.parse::<i64>().is_err() {
                return Err(RiftError::Validation(format!(
                    "Invalid numeric activity ID '{trimmed_id}'."
                )));
            }
        }
        EngineKind::Mysql | EngineKind::Mariadb | EngineKind::Redis => {
            if trimmed_id.parse::<u64>().is_err() {
                return Err(RiftError::Validation(format!(
                    "Invalid numeric activity ID '{trimmed_id}'."
                )));
            }
        }
    }

    if matches!(
        profile.environment,
        EnvironmentTag::Staging | EnvironmentTag::Prod
    ) {
        let fingerprint = format!("monitor:{}:{}:{trimmed_id}", profile.id, mode.as_str());
        let expected_hash = compute_statement_hash(&fingerprint);
        if confirmed_hash != Some(expected_hash.as_str()) {
            return Err(RiftError::DestructiveConfirmationRequired {
                statement_hash: expected_hash,
                reason: format!(
                    "Terminating/cancelling activity '{trimmed_id}' on {} connection '{}' requires confirmation.",
                    format!("{:?}", profile.environment).to_uppercase(),
                    profile.name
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

    fn sample_profile(env: EnvironmentTag, read_only: bool) -> ConnectionProfile {
        ConnectionProfile {
            id: "conn-mon-1".to_string(),
            workspace_id: "ws-1".to_string(),
            folder_id: None,
            sort_order: 0,
            name: "primary-db".to_string(),
            engine: EngineKind::Postgres,
            environment: env,
            host: "127.0.0.1".to_string(),
            port: 5432,
            database_name: Some("app".to_string()),
            username: Some("admin".to_string()),
            read_only,
            tls: TlsConfig::default(),
            ssh: SshConfig::default(),
            secret_ref: None,
            options: serde_json::json!({}),
            created_at: "2026-12-17T08:00:00Z".to_string(),
            updated_at: "2026-12-17T08:00:00Z".to_string(),
        }
    }

    #[test]
    fn filters_excluded_databases_activities_and_locks_preserving_available_list() {
        let mut snapshot = MonitorSnapshot {
            connection_id: "conn-1".to_string(),
            engine: EngineKind::Postgres,
            collected_at: utc_now_rfc3339(),
            status: MonitorHealthStatus::Online,
            latency_ms: 4,
            server_version: "PostgreSQL 17.2".to_string(),
            uptime_seconds: Some(3600),
            tls_active: false,
            ssh_tunnel_active: false,
            connections: MonitorConnectionsSummary::default(),
            memory: MonitorMemoryMetrics::default(),
            throughput: MonitorThroughputMetrics::default(),
            replication: None,
            available_databases: vec![
                "app_prod".to_string(),
                "postgres".to_string(),
                "template0".to_string(),
            ],
            excluded_databases: vec![],
            databases: vec![
                MonitorDatabaseMetric {
                    name: "app_prod".to_string(),
                    size_bytes: Some(1024),
                    active_connections: Some(4),
                    object_count: Some(20),
                    extra: None,
                },
                MonitorDatabaseMetric {
                    name: "postgres".to_string(),
                    size_bytes: Some(512),
                    active_connections: Some(1),
                    object_count: Some(2),
                    extra: None,
                },
            ],
            activities: vec![
                MonitorActivityEntry {
                    id: "101".to_string(),
                    user: Some("app".to_string()),
                    database: Some("app_prod".to_string()),
                    client_addr: None,
                    state: "active".to_string(),
                    duration_ms: Some(120),
                    wait_event: None,
                    command: "SELECT 1".to_string(),
                    cancellable: true,
                    terminable: true,
                },
                MonitorActivityEntry {
                    id: "102".to_string(),
                    user: Some("postgres".to_string()),
                    database: Some("POSTGRES".to_string()),
                    client_addr: None,
                    state: "idle".to_string(),
                    duration_ms: Some(10),
                    wait_event: None,
                    command: "SELECT version()".to_string(),
                    cancellable: true,
                    terminable: true,
                },
                MonitorActivityEntry {
                    id: "103".to_string(),
                    user: Some("replicator".to_string()),
                    database: None,
                    client_addr: None,
                    state: "active".to_string(),
                    duration_ms: None,
                    wait_event: None,
                    command: "walsender".to_string(),
                    cancellable: false,
                    terminable: false,
                },
            ],
            locks: vec![
                MonitorLockEntry {
                    blocked_pid: "201".to_string(),
                    blocking_pid: Some("101".to_string()),
                    database: Some("app_prod".to_string()),
                    relation: Some("orders".to_string()),
                    mode: "RowExclusiveLock".to_string(),
                    wait_duration_ms: Some(500),
                },
                MonitorLockEntry {
                    blocked_pid: "202".to_string(),
                    blocking_pid: Some("102".to_string()),
                    database: Some("postgres".to_string()),
                    relation: Some("pg_class".to_string()),
                    mode: "AccessShareLock".to_string(),
                    wait_duration_ms: Some(50),
                },
            ],
            warnings: vec![],
        };

        filter_monitor_snapshot(
            &mut snapshot,
            &["postgres".to_string(), "template0".to_string()],
        );

        assert_eq!(
            snapshot.available_databases,
            vec!["app_prod", "postgres", "template0"]
        );
        assert_eq!(snapshot.excluded_databases, vec!["postgres", "template0"]);
        assert_eq!(snapshot.databases.len(), 1);
        assert_eq!(snapshot.databases[0].name, "app_prod");
        assert_eq!(snapshot.activities.len(), 2);
        assert!(snapshot.activities.iter().any(|a| a.id == "101"));
        assert!(snapshot.activities.iter().any(|a| a.id == "103"));
        assert_eq!(snapshot.locks.len(), 1);
        assert_eq!(snapshot.locks[0].blocked_pid, "201");
    }

    #[test]
    fn parses_redis_info_and_client_list_accurately() {
        let info = "\
# Server
redis_version:7.4.1
uptime_in_seconds:86400
# Clients
connected_clients:14
blocked_clients:2
maxclients:10000
# Memory
used_memory:4194304
used_memory_rss:8388608
maxmemory:67108864
mem_fragmentation_ratio:2.0
maxmemory_policy:allkeys-lru
# Stats
total_commands_processed:125000
instantaneous_ops_per_sec:342.5
keyspace_hits:950
keyspace_misses:50
evicted_keys:3
expired_keys:19
total_net_input_bytes:900000
total_net_output_bytes:1200000
# Replication
role:master
connected_slaves:1
# Persistence
aof_enabled:1
rdb_changes_since_last_save:4
# Keyspace
db0:keys=120,expires=12,avg_ttl=45000
db2:keys=5,expires=0,avg_ttl=0
";

        let snap = build_redis_monitor_from_info("conn-redis", info, 3, true, false, 0);
        assert_eq!(snap.server_version, "Redis 7.4.1");
        assert_eq!(snap.uptime_seconds, Some(86400));
        assert_eq!(snap.connections.active, 14);
        assert_eq!(snap.connections.waiting, Some(2));
        assert_eq!(snap.memory.used_bytes, Some(4_194_304));
        assert_eq!(snap.memory.max_bytes, Some(67_108_864));
        assert_eq!(snap.memory.cache_hit_ratio, Some(95.0));
        assert_eq!(snap.throughput.instantaneous_ops_per_sec, Some(342.5));
        assert_eq!(snap.available_databases, vec!["db0", "db2"]);
        assert_eq!(snap.databases[0].object_count, Some(120));

        let clients = parse_redis_client_list(
            "id=17 addr=127.0.0.1:50123 fd=9 name=worker-1 db=2 idle=0 flags=N cmd=brpop\n\
             id=18 addr=127.0.0.1:50124 fd=10 name= user=analytics db=0 idle=12 flags=N cmd=get\n",
        );
        assert_eq!(clients.len(), 2);
        assert_eq!(clients[0].id, "17");
        assert_eq!(clients[0].database.as_deref(), Some("db2"));
        assert_eq!(clients[0].user.as_deref(), Some("worker-1"));
        assert!(clients[0].terminable);
        assert_eq!(clients[1].user.as_deref(), Some("analytics"));
        assert_eq!(clients[1].duration_ms, Some(12_000));
    }

    #[test]
    fn terminate_safety_blocks_readonly_validates_id_and_guards_prod() {
        let ro_profile = sample_profile(EnvironmentTag::Dev, true);
        let ro_err =
            enforce_monitor_terminate_safety(&ro_profile, "42", MonitorTerminateMode::Cancel, None)
                .unwrap_err();
        assert!(matches!(ro_err, RiftError::ReadOnlyViolation(_)));

        let dev_profile = sample_profile(EnvironmentTag::Dev, false);
        assert!(enforce_monitor_terminate_safety(
            &dev_profile,
            "42; DROP TABLE users",
            MonitorTerminateMode::Terminate,
            None,
        )
        .is_err());
        assert!(enforce_monitor_terminate_safety(
            &dev_profile,
            "42",
            MonitorTerminateMode::Cancel,
            None,
        )
        .is_ok());

        let prod_profile = sample_profile(EnvironmentTag::Prod, false);
        let err = enforce_monitor_terminate_safety(
            &prod_profile,
            "99",
            MonitorTerminateMode::Terminate,
            None,
        )
        .unwrap_err();
        let hash = match err {
            RiftError::DestructiveConfirmationRequired { statement_hash, .. } => statement_hash,
            other => panic!("unexpected error: {other:?}"),
        };
        assert!(enforce_monitor_terminate_safety(
            &prod_profile,
            "99",
            MonitorTerminateMode::Terminate,
            Some(&hash),
        )
        .is_ok());
    }
}
