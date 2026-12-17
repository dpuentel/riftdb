pub mod parser;
pub mod prefix;
pub mod types;

use std::sync::Arc;
use std::time::Instant;

use async_trait::async_trait;
use redis::aio::MultiplexedConnection;
use redis::{
    ClientTlsConfig, ConnectionAddr, ConnectionInfo, ProtocolVersion, RedisConnectionInfo,
    TlsCertificates,
};
use secrecy::ExposeSecret;
use tokio::sync::{oneshot, Mutex};

use crate::drivers::{DriverFactory, EngineDriver, ExecutionContext};
use crate::error::{sanitize_error_text, RiftError, RiftResult};
use crate::models::{
    CellValue, ColumnMeta, ConnectionProfile, EngineKind, QueryExecutionRequest,
    QueryExecutionResponse, QueryResult, RedisHashEntry, RedisKeyInspection, RedisKeyType,
    RedisKeyValue, RedisScanRequest, RedisScanResponse, RedisScannedKey, RedisStreamEntry,
    RedisZSetEntry, SchemaNode, SchemaNodeKind, ServerInfo, StagingOperation, TablePageRequest,
    TableStructure, TlsMode,
};
use crate::net::ssh::{open_ssh_tunnel, SshTunnelGuard};
use crate::secrets::{sanitize_with_bundle, SecretBundle};

use parser::parse_redis_commands;
use prefix::group_keys_at_prefix;
use types::{
    decode_redis_bytes, format_type_and_ttl_detail, parse_info_keyspace_counts,
    parse_redis_object_id, resp_bytes_to_string, resp_value_to_query_result, resp_value_to_string,
};

const DEFAULT_BROWSE_LIMIT: usize = 500;
const DEFAULT_INSPECT_MAX_ITEMS: usize = 500;

struct RedisConnState {
    conn: MultiplexedConnection,
    current_db: u8,
}

pub struct RedisDriver {
    state: Mutex<RedisConnState>,
    default_db: u8,
    tls_active: bool,
    ssh_tunnel_active: bool,
    secrets: Option<SecretBundle>,
    _ssh_tunnel: Option<SshTunnelGuard>,
}

impl RedisDriver {
    pub fn factory() -> DriverFactory {
        Arc::new(|profile, secrets| {
            Box::pin(async move {
                let driver = Self::connect(profile, secrets).await?;
                Ok(Arc::new(driver) as Arc<dyn EngineDriver>)
            })
        })
    }

    pub async fn connect(
        profile: ConnectionProfile,
        secrets: Option<SecretBundle>,
    ) -> RiftResult<Self> {
        #[allow(deprecated)]
        let _ = rustls::crypto::ring::default_provider().install_default();

        let (target_host, target_port, ssh_tunnel) = if profile.ssh.enabled {
            let guard = open_ssh_tunnel(
                &profile.ssh,
                &profile.host,
                profile.port,
                secrets.as_ref(),
                true,
            )
            .await?;
            let local_port = guard.local_port();
            ("127.0.0.1".to_string(), local_port, Some(guard))
        } else {
            (profile.host.clone(), profile.port, None)
        };

        let trimmed_host = target_host.trim().to_string();
        if trimmed_host.is_empty() {
            return Err(RiftError::Validation(
                "Redis host cannot be empty.".to_string(),
            ));
        }

        let default_db = parse_db_index(profile.database_name.as_deref()).unwrap_or(0);
        let tls_certs = load_tls_certificates(&profile, secrets.as_ref())?;

        let (conn, tls_active) = match profile.tls.mode {
            TlsMode::Disable => {
                let client =
                    build_redis_client(&profile, secrets.as_ref(), &trimmed_host, target_port, default_db, false, false, None)?;
                let conn = client
                    .get_multiplexed_async_connection()
                    .await
                    .map_err(|e| map_connect_err(&e.to_string(), secrets.as_ref()))?;
                (conn, false)
            }
            TlsMode::Prefer => {
                let tls_attempt = build_redis_client(
                    &profile,
                    secrets.as_ref(),
                    &trimmed_host,
                    target_port,
                    default_db,
                    true,
                    true,
                    tls_certs.clone(),
                )?;
                match tls_attempt.get_multiplexed_async_connection().await {
                    Ok(conn) => (conn, true),
                    Err(_) => {
                        let plain = build_redis_client(
                            &profile,
                            secrets.as_ref(),
                            &trimmed_host,
                            target_port,
                            default_db,
                            false,
                            false,
                            None,
                        )?;
                        let conn = plain
                            .get_multiplexed_async_connection()
                            .await
                            .map_err(|e| map_connect_err(&e.to_string(), secrets.as_ref()))?;
                        (conn, false)
                    }
                }
            }
            TlsMode::Require => {
                let client = build_redis_client(
                    &profile,
                    secrets.as_ref(),
                    &trimmed_host,
                    target_port,
                    default_db,
                    true,
                    true,
                    tls_certs,
                )?;
                let conn = client
                    .get_multiplexed_async_connection()
                    .await
                    .map_err(|e| map_connect_err(&e.to_string(), secrets.as_ref()))?;
                (conn, true)
            }
            TlsMode::VerifyCa | TlsMode::VerifyFull => {
                let client = build_redis_client(
                    &profile,
                    secrets.as_ref(),
                    &trimmed_host,
                    target_port,
                    default_db,
                    true,
                    false,
                    tls_certs,
                )?;
                let conn = client
                    .get_multiplexed_async_connection()
                    .await
                    .map_err(|e| map_connect_err(&e.to_string(), secrets.as_ref()))?;
                (conn, true)
            }
        };

        Ok(Self {
            state: Mutex::new(RedisConnState {
                conn,
                current_db: default_db,
            }),
            default_db,
            tls_active,
            ssh_tunnel_active: ssh_tunnel.is_some(),
            secrets,
            _ssh_tunnel: ssh_tunnel,
        })
    }

    fn sanitize(&self, raw: &str) -> String {
        sanitize_redis_err(raw, self.secrets.as_ref())
    }

    async fn ensure_db(state: &mut RedisConnState, target_db: u8) -> Result<(), redis::RedisError> {
        if state.current_db != target_db {
            let _: () = redis::cmd("SELECT")
                .arg(target_db)
                .query_async(&mut state.conn)
                .await?;
            state.current_db = target_db;
        }
        Ok(())
    }
}

#[async_trait]
impl EngineDriver for RedisDriver {
    fn engine(&self) -> EngineKind {
        EngineKind::Redis
    }

    async fn test_connection(&self) -> RiftResult<ServerInfo> {
        let started = Instant::now();
        let mut guard = self.state.lock().await;
        let pong: String = redis::cmd("PING")
            .query_async(&mut guard.conn)
            .await
            .map_err(|e| map_connect_err(&e.to_string(), self.secrets.as_ref()))?;
        if !pong.eq_ignore_ascii_case("PONG") {
            return Err(RiftError::ConnectionFailed(format!(
                "Unexpected Redis PING reply: {pong}"
            )));
        }

        let info_server: String = redis::cmd("INFO")
            .arg("server")
            .query_async(&mut guard.conn)
            .await
            .unwrap_or_default();
        let version = info_server
            .lines()
            .find_map(|line| line.trim().strip_prefix("redis_version:"))
            .map(|v| format!("Redis {v}"))
            .unwrap_or_else(|| "Redis".to_string());

        Ok(ServerInfo {
            engine: EngineKind::Redis,
            server_version: version,
            latency_ms: started.elapsed().as_millis() as u64,
            tls_active: self.tls_active,
            ssh_tunnel_active: self.ssh_tunnel_active,
        })
    }

    async fn list_databases(&self) -> RiftResult<Vec<SchemaNode>> {
        let mut guard = self.state.lock().await;
        let info_keyspace: String = redis::cmd("INFO")
            .arg("keyspace")
            .query_async(&mut guard.conn)
            .await
            .map_err(|e| RiftError::QueryExecution(self.sanitize(&e.to_string())))?;
        let counts = parse_info_keyspace_counts(&info_keyspace);

        Ok((0u8..16)
            .map(|db| {
                let count = counts.get(&db).copied().unwrap_or(0);
                SchemaNode {
                    id: format!("db:{db}"),
                    name: format!("db{db}"),
                    kind: SchemaNodeKind::Database,
                    detail: if count > 0 {
                        Some(format!("{count} keys"))
                    } else {
                        None
                    },
                    has_children: true,
                    metadata: Some(serde_json::json!({ "db": db, "keys": count })),
                }
            })
            .collect())
    }

    async fn list_schema_nodes(&self, parent_id: Option<&str>) -> RiftResult<Vec<SchemaNode>> {
        let (db, parent_prefix) = match parent_id {
            None => return self.list_databases().await,
            Some(pid) if pid.starts_with("db:") => {
                let db = pid
                    .trim_start_matches("db:")
                    .trim_start_matches("db")
                    .parse::<u8>()
                    .unwrap_or(self.default_db);
                (db, String::new())
            }
            Some(pid) if pid.starts_with("prefix:") => {
                let rest = pid.trim_start_matches("prefix:");
                if let Some((db_str, prefix)) = rest.split_once(':') {
                    (
                        db_str.parse::<u8>().unwrap_or(self.default_db),
                        prefix.to_string(),
                    )
                } else {
                    (self.default_db, String::new())
                }
            }
            Some(_) => return Ok(Vec::new()),
        };

        let pattern = if parent_prefix.is_empty() {
            "*".to_string()
        } else {
            format!("{parent_prefix}:*")
        };

        let mut scanned_keys = Vec::new();
        let mut cursor = 0u64;
        let mut iterations = 0usize;

        {
            let mut guard = self.state.lock().await;
            Self::ensure_db(&mut guard, db)
                .await
                .map_err(|e| RiftError::QueryExecution(self.sanitize(&e.to_string())))?;

            loop {
                let (next_cursor, batch): (u64, Vec<Vec<u8>>) = redis::cmd("SCAN")
                    .arg(cursor)
                    .arg("MATCH")
                    .arg(&pattern)
                    .arg("COUNT")
                    .arg(150)
                    .query_async(&mut guard.conn)
                    .await
                    .map_err(|e| RiftError::QueryExecution(self.sanitize(&e.to_string())))?;

                for raw in batch {
                    scanned_keys.push(resp_bytes_to_string(&raw));
                }

                cursor = next_cursor;
                iterations += 1;
                if cursor == 0 || scanned_keys.len() >= DEFAULT_BROWSE_LIMIT || iterations >= 8 {
                    break;
                }
            }
        }

        let entries = group_keys_at_prefix(&scanned_keys, &parent_prefix, ":");
        let mut nodes = Vec::with_capacity(entries.len());
        for entry in entries {
            if entry.is_leaf {
                nodes.push(SchemaNode {
                    id: format!("key:{db}:{}", entry.full_prefix),
                    name: entry.name,
                    kind: SchemaNodeKind::Key,
                    detail: None,
                    has_children: false,
                    metadata: Some(serde_json::json!({
                        "db": db,
                        "key": entry.full_prefix,
                    })),
                });
            } else {
                nodes.push(SchemaNode {
                    id: format!("prefix:{db}:{}", entry.full_prefix),
                    name: entry.name,
                    kind: SchemaNodeKind::KeyPrefix,
                    detail: Some(format!("{} keys", entry.key_count)),
                    has_children: true,
                    metadata: Some(serde_json::json!({
                        "db": db,
                        "prefix": entry.full_prefix,
                        "key_count": entry.key_count,
                    })),
                });
            }
        }

        Ok(nodes)
    }

    async fn redis_scan_keys(&self, request: &RedisScanRequest) -> RiftResult<RedisScanResponse> {
        let pattern = request
            .pattern
            .as_deref()
            .map(str::trim)
            .filter(|p| !p.is_empty())
            .unwrap_or("*");
        let target_count = request.count.unwrap_or(100).clamp(10, 1000) as usize;

        let mut guard = self.state.lock().await;
        Self::ensure_db(&mut guard, request.db)
            .await
            .map_err(|e| RiftError::QueryExecution(self.sanitize(&e.to_string())))?;

        let mut cursor = request.cursor;
        let mut collected_keys: Vec<String> = Vec::new();
        let mut iterations = 0usize;

        loop {
            let (next_cursor, batch): (u64, Vec<Vec<u8>>) = redis::cmd("SCAN")
                .arg(cursor)
                .arg("MATCH")
                .arg(pattern)
                .arg("COUNT")
                .arg(target_count.min(250))
                .query_async(&mut guard.conn)
                .await
                .map_err(|e| RiftError::QueryExecution(self.sanitize(&e.to_string())))?;

            for raw in batch {
                let s = resp_bytes_to_string(&raw);
                if !collected_keys.contains(&s) {
                    collected_keys.push(s);
                }
            }

            cursor = next_cursor;
            iterations += 1;
            if cursor == 0 || collected_keys.len() >= target_count || iterations >= 6 {
                break;
            }
        }

        let mut keys = Vec::with_capacity(collected_keys.len());
        if !collected_keys.is_empty() {
            let mut pipe = redis::pipe();
            for key in &collected_keys {
                pipe.cmd("TYPE").arg(key);
                pipe.cmd("PTTL").arg(key);
            }
            let replies: Vec<redis::Value> = pipe
                .query_async(&mut guard.conn)
                .await
                .map_err(|e| RiftError::QueryExecution(self.sanitize(&e.to_string())))?;

            for (idx, key) in collected_keys.into_iter().enumerate() {
                let type_val = replies.get(idx * 2).map(resp_value_to_string).unwrap_or_default();
                let ttl_ms = match replies.get(idx * 2 + 1) {
                    Some(redis::Value::Int(ms)) => *ms,
                    _ => -1,
                };
                keys.push(RedisScannedKey {
                    key,
                    key_type: RedisKeyType::from_type_str(&type_val),
                    ttl_ms,
                });
            }
        }

        Ok(RedisScanResponse {
            db: request.db,
            cursor,
            finished: cursor == 0,
            keys,
        })
    }

    async fn redis_inspect_key(
        &self,
        db: u8,
        key: &str,
        max_items: usize,
    ) -> RiftResult<RedisKeyInspection> {
        let limit = max_items.clamp(10, 5000);
        let mut guard = self.state.lock().await;
        Self::ensure_db(&mut guard, db)
            .await
            .map_err(|e| RiftError::QueryExecution(self.sanitize(&e.to_string())))?;

        let mut meta_pipe = redis::pipe();
        meta_pipe.cmd("TYPE").arg(key);
        meta_pipe.cmd("PTTL").arg(key);
        meta_pipe.cmd("OBJECT").arg("ENCODING").arg(key);

        let meta_vals: Vec<redis::Value> = meta_pipe
            .query_async(&mut guard.conn)
            .await
            .map_err(|e| RiftError::QueryExecution(self.sanitize(&e.to_string())))?;

        let type_str = meta_vals.first().map(resp_value_to_string).unwrap_or_default();
        let key_type = RedisKeyType::from_type_str(&type_str);
        let ttl_ms = match meta_vals.get(1) {
            Some(redis::Value::Int(ms)) => *ms,
            _ => -1,
        };
        let encoding = match meta_vals.get(2) {
            Some(redis::Value::Nil) | Some(redis::Value::ServerError(_)) | None => None,
            Some(other) => Some(resp_value_to_string(other)),
        };

        let memory_bytes: Option<u64> = redis::cmd("MEMORY")
            .arg("USAGE")
            .arg(key)
            .query_async(&mut guard.conn)
            .await
            .ok()
            .flatten();

        let value = match key_type {
            RedisKeyType::String => {
                let raw: Option<Vec<u8>> = redis::cmd("GET")
                    .arg(key)
                    .query_async(&mut guard.conn)
                    .await
                    .map_err(|e| RiftError::QueryExecution(self.sanitize(&e.to_string())))?;
                match raw {
                    Some(bytes) => {
                        let (text, hex_preview, byte_len, is_utf8) = decode_redis_bytes(&bytes);
                        RedisKeyValue::String {
                            text,
                            hex_preview,
                            byte_len,
                            is_utf8,
                        }
                    }
                    None => RedisKeyValue::Empty,
                }
            }
            RedisKeyType::Hash => {
                let total_len: u64 = redis::cmd("HLEN")
                    .arg(key)
                    .query_async(&mut guard.conn)
                    .await
                    .unwrap_or(0);
                let mut entries = Vec::new();
                let mut cursor = 0u64;
                loop {
                    let reply: redis::Value = redis::cmd("HSCAN")
                        .arg(key)
                        .arg(cursor)
                        .arg("COUNT")
                        .arg(limit.min(500))
                        .query_async(&mut guard.conn)
                        .await
                        .map_err(|e| RiftError::QueryExecution(self.sanitize(&e.to_string())))?;
                    let (next_cursor, raw_items) = unpack_scan_reply(&reply);
                    for pair in raw_items.chunks(2) {
                        if pair.len() == 2 && entries.len() < limit {
                            entries.push(RedisHashEntry {
                                field: resp_value_to_string(&pair[0]),
                                value: resp_value_to_string(&pair[1]),
                            });
                        }
                    }
                    cursor = next_cursor;
                    if cursor == 0 || entries.len() >= limit {
                        break;
                    }
                }
                let truncated = total_len > entries.len() as u64 || cursor != 0;
                RedisKeyValue::Hash {
                    entries,
                    total_len,
                    truncated,
                }
            }
            RedisKeyType::List => {
                let total_len: u64 = redis::cmd("LLEN")
                    .arg(key)
                    .query_async(&mut guard.conn)
                    .await
                    .unwrap_or(0);
                let raw_items: Vec<Vec<u8>> = redis::cmd("LRANGE")
                    .arg(key)
                    .arg(0)
                    .arg((limit - 1) as isize)
                    .query_async(&mut guard.conn)
                    .await
                    .map_err(|e| RiftError::QueryExecution(self.sanitize(&e.to_string())))?;
                let items: Vec<String> = raw_items
                    .iter()
                    .map(|b| resp_bytes_to_string(b))
                    .collect();
                let truncated = total_len > items.len() as u64;
                RedisKeyValue::List {
                    items,
                    total_len,
                    truncated,
                }
            }
            RedisKeyType::Set => {
                let total_len: u64 = redis::cmd("SCARD")
                    .arg(key)
                    .query_async(&mut guard.conn)
                    .await
                    .unwrap_or(0);
                let mut members = Vec::new();
                let mut cursor = 0u64;
                loop {
                    let reply: redis::Value = redis::cmd("SSCAN")
                        .arg(key)
                        .arg(cursor)
                        .arg("COUNT")
                        .arg(limit.min(500))
                        .query_async(&mut guard.conn)
                        .await
                        .map_err(|e| RiftError::QueryExecution(self.sanitize(&e.to_string())))?;
                    let (next_cursor, raw_items) = unpack_scan_reply(&reply);
                    for item in raw_items {
                        if members.len() < limit {
                            members.push(resp_value_to_string(&item));
                        }
                    }
                    cursor = next_cursor;
                    if cursor == 0 || members.len() >= limit {
                        break;
                    }
                }
                let truncated = total_len > members.len() as u64 || cursor != 0;
                RedisKeyValue::Set {
                    members,
                    total_len,
                    truncated,
                }
            }
            RedisKeyType::Zset => {
                let total_len: u64 = redis::cmd("ZCARD")
                    .arg(key)
                    .query_async(&mut guard.conn)
                    .await
                    .unwrap_or(0);
                let raw_items: Vec<Vec<u8>> = redis::cmd("ZRANGE")
                    .arg(key)
                    .arg(0)
                    .arg((limit - 1) as isize)
                    .arg("WITHSCORES")
                    .query_async(&mut guard.conn)
                    .await
                    .map_err(|e| RiftError::QueryExecution(self.sanitize(&e.to_string())))?;
                let mut entries = Vec::with_capacity(raw_items.len() / 2);
                for pair in raw_items.chunks(2) {
                    if pair.len() == 2 {
                        let member = resp_bytes_to_string(&pair[0]);
                        let score = std::str::from_utf8(&pair[1])
                            .ok()
                            .and_then(|s| s.parse::<f64>().ok())
                            .unwrap_or(0.0);
                        entries.push(RedisZSetEntry { member, score });
                    }
                }
                let truncated = total_len > entries.len() as u64;
                RedisKeyValue::Zset {
                    entries,
                    total_len,
                    truncated,
                }
            }
            RedisKeyType::Stream => {
                let total_len: u64 = redis::cmd("XLEN")
                    .arg(key)
                    .query_async(&mut guard.conn)
                    .await
                    .unwrap_or(0);
                let reply: redis::Value = redis::cmd("XRANGE")
                    .arg(key)
                    .arg("-")
                    .arg("+")
                    .arg("COUNT")
                    .arg(limit)
                    .query_async(&mut guard.conn)
                    .await
                    .map_err(|e| RiftError::QueryExecution(self.sanitize(&e.to_string())))?;
                let entries = parse_stream_entries(&reply);
                let truncated = total_len > entries.len() as u64;
                RedisKeyValue::Stream {
                    entries,
                    total_len,
                    truncated,
                }
            }
            RedisKeyType::None | RedisKeyType::Unknown => RedisKeyValue::Empty,
        };

        Ok(RedisKeyInspection {
            db,
            key: key.to_string(),
            key_type,
            ttl_ms,
            memory_bytes,
            encoding,
            value,
        })
    }

    async fn describe_object(&self, object_id: &str) -> RiftResult<TableStructure> {
        let (db, key) = parse_redis_object_id(object_id, self.default_db);
        let inspection = self
            .redis_inspect_key(db, &key, DEFAULT_INSPECT_MAX_ITEMS)
            .await?;
        let ttl_label = if inspection.ttl_ms < 0 {
            "No expiry".to_string()
        } else {
            format!("{}ms", inspection.ttl_ms)
        };
        let mem_label = inspection
            .memory_bytes
            .map(|b| format!("{b} bytes"))
            .unwrap_or_else(|| "unavailable".to_string());
        let ddl = format!(
            "-- Redis Key Metadata\n-- DB: db{}\n-- Key: {}\n-- Type: {}\n-- TTL: {}\n-- Encoding: {}\n-- Memory: {}\n",
            inspection.db,
            inspection.key,
            format_type_and_ttl_detail(inspection.key_type, inspection.ttl_ms),
            ttl_label,
            inspection.encoding.as_deref().unwrap_or("unknown"),
            mem_label,
        );

        let columns = match &inspection.value {
            RedisKeyValue::String { .. } => vec![ColumnMeta {
                name: "value".to_string(),
                data_type: "string".to_string(),
                nullable: true,
                is_primary_key: false,
                is_foreign_key: false,
                default_value: None,
            }],
            RedisKeyValue::Hash { .. } => vec![
                ColumnMeta {
                    name: "field".to_string(),
                    data_type: "string".to_string(),
                    nullable: false,
                    is_primary_key: true,
                    is_foreign_key: false,
                    default_value: None,
                },
                ColumnMeta {
                    name: "value".to_string(),
                    data_type: "string".to_string(),
                    nullable: true,
                    is_primary_key: false,
                    is_foreign_key: false,
                    default_value: None,
                },
            ],
            RedisKeyValue::Zset { .. } => vec![
                ColumnMeta {
                    name: "member".to_string(),
                    data_type: "string".to_string(),
                    nullable: false,
                    is_primary_key: true,
                    is_foreign_key: false,
                    default_value: None,
                },
                ColumnMeta {
                    name: "score".to_string(),
                    data_type: "float64".to_string(),
                    nullable: false,
                    is_primary_key: false,
                    is_foreign_key: false,
                    default_value: None,
                },
            ],
            RedisKeyValue::List { .. } | RedisKeyValue::Set { .. } => vec![ColumnMeta {
                name: "value".to_string(),
                data_type: inspection.key_type.label().to_string(),
                nullable: false,
                is_primary_key: false,
                is_foreign_key: false,
                default_value: None,
            }],
            RedisKeyValue::Stream { .. } => vec![
                ColumnMeta {
                    name: "id".to_string(),
                    data_type: "stream_id".to_string(),
                    nullable: false,
                    is_primary_key: true,
                    is_foreign_key: false,
                    default_value: None,
                },
                ColumnMeta {
                    name: "fields".to_string(),
                    data_type: "json".to_string(),
                    nullable: false,
                    is_primary_key: false,
                    is_foreign_key: false,
                    default_value: None,
                },
            ],
            RedisKeyValue::Empty => Vec::new(),
        };

        Ok(TableStructure {
            object_id: format!("key:{db}:{key}"),
            name: key,
            schema: Some(format!("db{db}")),
            columns,
            indexes: Vec::new(),
            foreign_keys: Vec::new(),
            ddl: Some(ddl),
            row_count_estimate: match inspection.value {
                RedisKeyValue::Hash { total_len, .. }
                | RedisKeyValue::List { total_len, .. }
                | RedisKeyValue::Set { total_len, .. }
                | RedisKeyValue::Zset { total_len, .. }
                | RedisKeyValue::Stream { total_len, .. } => Some(total_len),
                RedisKeyValue::String { .. } => Some(1),
                RedisKeyValue::Empty => Some(0),
            },
        })
    }

    async fn execute_query(
        &self,
        ctx: ExecutionContext,
        request: &QueryExecutionRequest,
    ) -> RiftResult<QueryExecutionResponse> {
        let commands = parse_redis_commands(&request.query)?;
        if commands.is_empty() {
            return Ok(QueryExecutionResponse {
                query_id: ctx.query_id,
                results: Vec::new(),
                safety: None,
            });
        }

        let (cancel_tx, mut cancel_rx) = oneshot::channel::<()>();
        let cancel_sender = Arc::new(Mutex::new(Some(cancel_tx)));
        let _guard = ctx.cancellation.register(
            ctx.query_id.clone(),
            Box::new(move || {
                let sender = Arc::clone(&cancel_sender);
                Box::pin(async move {
                    if let Some(tx) = sender.lock().await.take() {
                        let _ = tx.send(());
                    }
                    Ok(())
                })
            }),
        );

        let target_db = parse_db_index(request.database.as_deref()).unwrap_or(self.default_db);
        let mut results = Vec::with_capacity(commands.len());

        let mut guard = self.state.lock().await;
        Self::ensure_db(&mut guard, target_db)
            .await
            .map_err(|e| RiftError::QueryExecution(self.sanitize(&e.to_string())))?;

        for (stmt_idx, tokens) in commands.into_iter().enumerate() {
            let cmd_name = tokens[0].to_ascii_uppercase();
            let mut cmd = redis::cmd(&cmd_name);
            for arg in &tokens[1..] {
                cmd.arg(arg);
            }

            let started = Instant::now();
            let exec_future = cmd.query_async::<redis::Value>(&mut guard.conn);
            let value = tokio::select! {
                _ = &mut cancel_rx => {
                    return Err(RiftError::QueryCancelled(format!("Redis command '{cmd_name}' cancelled.")));
                }
                res = exec_future => {
                    res.map_err(|e| RiftError::QueryExecution(self.sanitize(&e.to_string())))?
                }
            };

            if cmd_name == "SELECT" {
                if let Some(next_db) = tokens.get(1).and_then(|s| s.parse::<u8>().ok()) {
                    guard.current_db = next_db;
                }
            }

            let duration_ms = started.elapsed().as_millis() as u64;
            results.push(resp_value_to_query_result(
                stmt_idx,
                &value,
                duration_ms,
                ctx.max_rows,
            ));
        }

        Ok(QueryExecutionResponse {
            query_id: ctx.query_id,
            results,
            safety: None,
        })
    }

    async fn fetch_table_page(
        &self,
        _ctx: ExecutionContext,
        request: &TablePageRequest,
    ) -> RiftResult<QueryResult> {
        let started = Instant::now();
        let (db, key) = parse_redis_object_id(&request.object_id, self.default_db);
        let inspection = self
            .redis_inspect_key(db, &key, request.page_size.clamp(10, 5000))
            .await?;
        let duration_ms = started.elapsed().as_millis() as u64;

        let result = match inspection.value {
            RedisKeyValue::String { text, .. } => QueryResult {
                statement_index: 0,
                columns: vec![col("key", "string"), col("value", "string")],
                rows: vec![vec![CellValue::String(key), CellValue::String(text)]],
                affected_rows: None,
                duration_ms,
                truncated: false,
                notices: Vec::new(),
            },
            RedisKeyValue::Hash {
                entries, truncated, ..
            } => QueryResult {
                statement_index: 0,
                columns: vec![col("field", "string"), col("value", "string")],
                rows: entries
                    .into_iter()
                    .map(|e| vec![CellValue::String(e.field), CellValue::String(e.value)])
                    .collect(),
                affected_rows: None,
                duration_ms,
                truncated,
                notices: Vec::new(),
            },
            RedisKeyValue::List {
                items, truncated, ..
            } => QueryResult {
                statement_index: 0,
                columns: vec![col("index", "int64"), col("value", "string")],
                rows: items
                    .into_iter()
                    .enumerate()
                    .map(|(i, v)| vec![CellValue::from_i64(i as i64), CellValue::String(v)])
                    .collect(),
                affected_rows: None,
                duration_ms,
                truncated,
                notices: Vec::new(),
            },
            RedisKeyValue::Set {
                members, truncated, ..
            } => QueryResult {
                statement_index: 0,
                columns: vec![col("member", "string")],
                rows: members
                    .into_iter()
                    .map(|m| vec![CellValue::String(m)])
                    .collect(),
                affected_rows: None,
                duration_ms,
                truncated,
                notices: Vec::new(),
            },
            RedisKeyValue::Zset {
                entries, truncated, ..
            } => QueryResult {
                statement_index: 0,
                columns: vec![col("member", "string"), col("score", "float64")],
                rows: entries
                    .into_iter()
                    .map(|e| vec![CellValue::String(e.member), CellValue::Float64(e.score)])
                    .collect(),
                affected_rows: None,
                duration_ms,
                truncated,
                notices: Vec::new(),
            },
            RedisKeyValue::Stream {
                entries, truncated, ..
            } => QueryResult {
                statement_index: 0,
                columns: vec![col("id", "stream_id"), col("fields", "json")],
                rows: entries
                    .into_iter()
                    .map(|e| {
                        let mut obj = serde_json::Map::new();
                        for f in e.fields {
                            obj.insert(f.field, serde_json::Value::String(f.value));
                        }
                        vec![
                            CellValue::String(e.id),
                            CellValue::Json(serde_json::Value::Object(obj).to_string()),
                        ]
                    })
                    .collect(),
                affected_rows: None,
                duration_ms,
                truncated,
                notices: Vec::new(),
            },
            RedisKeyValue::Empty => QueryResult {
                statement_index: 0,
                columns: Vec::new(),
                rows: Vec::new(),
                affected_rows: None,
                duration_ms,
                truncated: false,
                notices: Vec::new(),
            },
        };
        Ok(result)
    }

    async fn apply_staged_ops(&self, ops: &[StagingOperation]) -> RiftResult<u64> {
        let mut guard = self.state.lock().await;
        let mut applied = 0u64;

        for op in ops {
            match op {
                StagingOperation::RedisCommand { command, args, db } => {
                    let target_db = db.unwrap_or(self.default_db);
                    Self::ensure_db(&mut guard, target_db)
                        .await
                        .map_err(|e| RiftError::QueryExecution(self.sanitize(&e.to_string())))?;

                    let trimmed = command.trim().to_ascii_uppercase();
                    if trimmed.is_empty() {
                        return Err(RiftError::Validation(
                            "Redis staged command cannot be empty.".to_string(),
                        ));
                    }

                    let mut cmd = redis::cmd(&trimmed);
                    for arg in args {
                        cmd.arg(arg);
                    }
                    let _: redis::Value = cmd
                        .query_async(&mut guard.conn)
                        .await
                        .map_err(|e| RiftError::QueryExecution(self.sanitize(&e.to_string())))?;
                    applied += 1;
                }
                _ => {
                    return Err(RiftError::Unsupported(
                        "Non-Redis staging operation passed to Redis driver.".to_string(),
                    ));
                }
            }
        }

        Ok(applied)
    }

    async fn collect_monitor_snapshot(
        &self,
        connection_id: &str,
    ) -> RiftResult<crate::monitor::MonitorSnapshot> {
        use crate::monitor::{
            build_redis_monitor_from_info, parse_redis_client_list, MonitorActivityEntry,
        };

        let started = Instant::now();
        let mut guard = self.state.lock().await;

        let raw_info: String = redis::cmd("INFO")
            .arg("ALL")
            .query_async(&mut guard.conn)
            .await
            .map_err(|e| RiftError::QueryExecution(self.sanitize(&e.to_string())))?;
        let latency_ms = started.elapsed().as_millis() as u64;

        let mut snapshot = build_redis_monitor_from_info(
            connection_id,
            &raw_info,
            latency_ms,
            self.tls_active,
            self.ssh_tunnel_active,
            self.default_db,
        );

        let mut activities = Vec::new();
        match redis::cmd("CLIENT")
            .arg("LIST")
            .query_async::<String>(&mut guard.conn)
            .await
        {
            Ok(client_raw) => {
                activities.extend(parse_redis_client_list(&client_raw));
            }
            Err(e) => {
                snapshot.warnings.push(format!(
                    "Could not read CLIENT LIST: {}",
                    self.sanitize(&e.to_string())
                ));
            }
        }

        match redis::cmd("SLOWLOG")
            .arg("GET")
            .arg(25)
            .query_async::<redis::Value>(&mut guard.conn)
            .await
        {
            Ok(redis::Value::Array(items)) => {
                for item in items {
                    if let redis::Value::Array(fields) = item {
                        if fields.len() >= 4 {
                            let slow_id = resp_value_to_string(&fields[0]);
                            let duration_us = match fields[2] {
                                redis::Value::Int(us) => u64::try_from(us).ok(),
                                _ => None,
                            };
                            let cmd_text = match &fields[3] {
                                redis::Value::Array(args) => args
                                    .iter()
                                    .map(resp_value_to_string)
                                    .collect::<Vec<_>>()
                                    .join(" "),
                                other => resp_value_to_string(other),
                            };
                            let addr = fields.get(4).map(resp_value_to_string);
                            let client_name = fields
                                .get(5)
                                .map(resp_value_to_string)
                                .filter(|s| !s.is_empty() && s != "(nil)");
                            activities.push(MonitorActivityEntry {
                                id: format!("slowlog-{slow_id}"),
                                user: client_name,
                                database: None,
                                client_addr: addr,
                                state: "slowlog".to_string(),
                                duration_ms: duration_us.map(|us| us / 1000),
                                wait_event: duration_us.map(|us| format!("{us} µs")),
                                command: cmd_text,
                                cancellable: false,
                                terminable: false,
                            });
                        }
                    }
                }
            }
            Ok(_) => {}
            Err(e) => {
                snapshot.warnings.push(format!(
                    "Could not read SLOWLOG: {}",
                    self.sanitize(&e.to_string())
                ));
            }
        }

        snapshot.activities = activities;
        Ok(snapshot)
    }

    async fn terminate_activity(
        &self,
        activity_id: &str,
        mode: crate::monitor::MonitorTerminateMode,
    ) -> RiftResult<crate::monitor::MonitorTerminateResponse> {
        let client_id = activity_id
            .trim()
            .parse::<u64>()
            .map_err(|_| RiftError::Validation(format!("Invalid Redis client ID '{activity_id}'.")))?;
        let mut guard = self.state.lock().await;
        let killed: usize = redis::cmd("CLIENT")
            .arg("KILL")
            .arg("ID")
            .arg(client_id)
            .query_async(&mut guard.conn)
            .await
            .map_err(|e| RiftError::QueryExecution(self.sanitize(&e.to_string())))?;

        let succeeded = killed > 0;
        Ok(crate::monitor::MonitorTerminateResponse {
            connection_id: format!("db{}", self.default_db),
            activity_id: client_id.to_string(),
            mode,
            succeeded,
            message: if succeeded {
                format!("Closed Redis client connection ID {client_id}.")
            } else {
                format!("Redis client ID {client_id} was not found (already disconnected).")
            },
        })
    }

    async fn close(&self) -> RiftResult<()> {
        Ok(())
    }
}

fn col(name: &str, data_type: &str) -> ColumnMeta {
    ColumnMeta {
        name: name.to_string(),
        data_type: data_type.to_string(),
        nullable: false,
        is_primary_key: false,
        is_foreign_key: false,
        default_value: None,
    }
}

fn unpack_scan_reply(reply: &redis::Value) -> (u64, Vec<redis::Value>) {
    if let redis::Value::Array(parts) = reply {
        if parts.len() >= 2 {
            let cursor = match &parts[0] {
                redis::Value::BulkString(b) => std::str::from_utf8(b)
                    .ok()
                    .and_then(|s| s.parse::<u64>().ok())
                    .unwrap_or(0),
                redis::Value::Int(i) if *i >= 0 => *i as u64,
                _ => 0,
            };
            let items = match &parts[1] {
                redis::Value::Array(items) => items.clone(),
                _ => Vec::new(),
            };
            return (cursor, items);
        }
    }
    (0, Vec::new())
}

fn parse_stream_entries(reply: &redis::Value) -> Vec<RedisStreamEntry> {
    let mut entries = Vec::new();
    let redis::Value::Array(rows) = reply else {
        return entries;
    };
    for row in rows {
        let redis::Value::Array(parts) = row else {
            continue;
        };
        if parts.len() < 2 {
            continue;
        }
        let id = resp_value_to_string(&parts[0]);
        let mut fields = Vec::new();
        if let redis::Value::Array(kv) = &parts[1] {
            for pair in kv.chunks(2) {
                if pair.len() == 2 {
                    fields.push(RedisHashEntry {
                        field: resp_value_to_string(&pair[0]),
                        value: resp_value_to_string(&pair[1]),
                    });
                }
            }
        }
        entries.push(RedisStreamEntry { id, fields });
    }
    entries
}

fn parse_db_index(raw: Option<&str>) -> Option<u8> {
    let s = raw?.trim();
    if s.is_empty() {
        return None;
    }
    let normalized = s.strip_prefix("db").or_else(|| s.strip_prefix("DB")).unwrap_or(s);
    normalized.parse::<u8>().ok().filter(|n| *n < 16)
}

fn load_tls_certificates(
    profile: &ConnectionProfile,
    secrets: Option<&SecretBundle>,
) -> RiftResult<Option<TlsCertificates>> {
    if profile.tls.mode == TlsMode::Disable {
        return Ok(None);
    }

    let root_cert = match profile.tls.ca_cert_path.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        Some(path) => Some(std::fs::read(path).map_err(|e| {
            RiftError::Validation(format!("Failed reading Redis CA certificate: {e}"))
        })?),
        None => None,
    };

    let client_tls = match (
        profile.tls.client_cert_path.as_deref().map(str::trim).filter(|s| !s.is_empty()),
        secrets.and_then(|s| s.tls_client_key.as_ref()),
    ) {
        (Some(cert_path), Some(key_secret)) => {
            let client_cert = std::fs::read(cert_path).map_err(|e| {
                RiftError::Validation(format!("Failed reading Redis client certificate: {e}"))
            })?;
            Some(ClientTlsConfig {
                client_cert,
                client_key: key_secret.expose_secret().as_bytes().to_vec(),
            })
        }
        (Some(_), None) => {
            return Err(RiftError::Validation(
                "mTLS client certificate requires a TLS client private key.".to_string(),
            ));
        }
        _ => None,
    };

    if root_cert.is_none() && client_tls.is_none() {
        Ok(None)
    } else {
        Ok(Some(TlsCertificates {
            client_tls,
            root_cert,
        }))
    }
}

#[allow(clippy::too_many_arguments)]
fn build_redis_client(
    profile: &ConnectionProfile,
    secrets: Option<&SecretBundle>,
    host: &str,
    port: u16,
    db: u8,
    use_tls: bool,
    insecure: bool,
    tls_certs: Option<TlsCertificates>,
) -> RiftResult<redis::Client> {
    let username = profile
        .username
        .as_deref()
        .map(str::trim)
        .filter(|u| !u.is_empty())
        .map(ToString::to_string);
    let password = secrets
        .and_then(|s| s.db_password.as_ref())
        .map(|p| p.expose_secret().to_string());

    let conn_info = ConnectionInfo {
        addr: if use_tls {
            ConnectionAddr::TcpTls {
                host: host.to_string(),
                port,
                insecure,
                tls_params: None,
            }
        } else {
            ConnectionAddr::Tcp(host.to_string(), port)
        },
        redis: RedisConnectionInfo {
            db: db as i64,
            username,
            password,
            protocol: ProtocolVersion::RESP2,
        },
    };

    match (use_tls, tls_certs) {
        (true, Some(certs)) => redis::Client::build_with_tls(conn_info, certs)
            .map_err(|e| map_connect_err(&e.to_string(), secrets)),
        _ => redis::Client::open(conn_info).map_err(|e| map_connect_err(&e.to_string(), secrets)),
    }
}

fn sanitize_redis_err(raw: &str, secrets: Option<&SecretBundle>) -> String {
    match secrets {
        Some(bundle) => sanitize_with_bundle(raw, bundle),
        None => sanitize_error_text(raw, &[]),
    }
}

fn map_connect_err(raw: &str, secrets: Option<&SecretBundle>) -> RiftError {
    let cleaned = sanitize_redis_err(raw, secrets);
    let lower = cleaned.to_ascii_lowercase();
    if lower.contains("wrongpass")
        || lower.contains("invalid password")
        || lower.contains("noauth")
        || lower.contains("authentication")
    {
        RiftError::AuthenticationFailed(cleaned)
    } else {
        RiftError::ConnectionFailed(cleaned)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::models::{EnvironmentTag, SshConfig, TlsConfig};

    fn integration_profile() -> ConnectionProfile {
        ConnectionProfile {
            id: "it-redis".to_string(),
            workspace_id: "ws-it".to_string(),
            folder_id: None,
            name: "Integration Redis".to_string(),
            engine: EngineKind::Redis,
            environment: EnvironmentTag::Local,
            host: "127.0.0.1".to_string(),
            port: 16379,
            database_name: Some("0".to_string()),
            username: None,
            tls: TlsConfig::default(),
            ssh: SshConfig::default(),
            read_only: false,
            secret_ref: None,
            options: serde_json::json!({}),
            sort_order: 0,
            created_at: String::new(),
            updated_at: String::new(),
        }
    }

    #[test]
    fn parses_db_indexes() {
        assert_eq!(parse_db_index(None), None);
        assert_eq!(parse_db_index(Some("0")), Some(0));
        assert_eq!(parse_db_index(Some("db3")), Some(3));
        assert_eq!(parse_db_index(Some("DB15")), Some(15));
        assert_eq!(parse_db_index(Some("db16")), None);
    }

    #[tokio::test]
    #[ignore = "Requires docker-compose.dev.yml Redis container and RIFTDB_INTEGRATION=1"]
    async fn redis_integration_smoke() {
        if std::env::var("RIFTDB_INTEGRATION").as_deref() != Ok("1") {
            return;
        }
        let bundle = SecretBundle {
            db_password: Some(secrecy::SecretString::from("riftdb_dev_password".to_string())),
            ..Default::default()
        };
        let driver = RedisDriver::connect(integration_profile(), Some(bundle))
            .await
            .expect("connect redis");
        let info = driver.test_connection().await.expect("ping redis");
        assert_eq!(info.engine, EngineKind::Redis);
    }
}
