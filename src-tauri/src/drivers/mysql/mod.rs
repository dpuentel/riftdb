pub mod ddl;
pub mod types;

use std::collections::{BTreeMap, HashMap, HashSet};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};

use async_trait::async_trait;
use mysql_async::prelude::Queryable;
use mysql_async::{
    ClientIdentity, Conn, OptsBuilder, Pool, PoolConstraints, PoolOpts, SslOpts,
};
use secrecy::ExposeSecret;
use sqlparser::dialect::MySqlDialect;
use sqlparser::parser::Parser;

use crate::drivers::{DriverFactory, EngineDriver, ExecutionContext, QueryCancellationGuard};
use crate::error::{sanitize_error_text, RiftError, RiftResult};
use crate::models::{
    ColumnMeta, ConnectionProfile, EngineKind, ExplainPlanResponse, ExplainRequest, ForeignKeyMeta,
    IndexMeta, QueryExecutionRequest, QueryExecutionResponse, QueryResult, SchemaNode,
    SchemaNodeKind, ServerInfo, StagingOperation, TablePageRequest, TableStructure, TlsConfig,
    TlsMode,
};
use crate::net::ssh::{open_ssh_tunnel, SshTunnelGuard};
use crate::net::tls::{parse_pem_certs_from_bytes, parse_private_key_from_bytes};
use crate::secrets::{sanitize_with_bundle, SecretBundle};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum MysqlDialect {
    MySql8,
    MariaDb,
}

impl MysqlDialect {
    pub fn from_engine(engine: EngineKind) -> RiftResult<Self> {
        match engine {
            EngineKind::Mysql => Ok(Self::MySql8),
            EngineKind::Mariadb => Ok(Self::MariaDb),
            other => Err(RiftError::Unsupported(format!(
                "MysqlDriver does not handle engine {other:?}."
            ))),
        }
    }

    pub fn engine(self) -> EngineKind {
        match self {
            Self::MySql8 => EngineKind::Mysql,
            Self::MariaDb => EngineKind::Mariadb,
        }
    }

    pub fn label(self) -> &'static str {
        match self {
            Self::MySql8 => "MySQL",
            Self::MariaDb => "MariaDB",
        }
    }

    /// Normalizes MySQL vs MariaDB metadata types (e.g., MariaDB implements `JSON` as `LONGTEXT` + `json_valid(...)`).
    pub fn normalize_column_type(
        self,
        data_type: &str,
        column_type: &str,
        has_json_check: bool,
    ) -> String {
        if self == Self::MariaDb && has_json_check && data_type.eq_ignore_ascii_case("longtext") {
            return "json".to_string();
        }
        let trimmed = column_type.trim();
        if !trimmed.is_empty() {
            trimmed.to_string()
        } else {
            data_type.to_string()
        }
    }
}

pub struct MysqlDriver {
    profile: ConnectionProfile,
    dialect: MysqlDialect,
    pool: Pool,
    _ssh_tunnel: Option<SshTunnelGuard>,
    secrets: Option<SecretBundle>,
}

impl MysqlDriver {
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
        let dialect = MysqlDialect::from_engine(profile.engine)?;
        let ssl_opts = build_mysql_ssl_opts(&profile.tls, secrets.as_ref())?;

        let (effective_host, effective_port, ssh_tunnel) = if profile.ssh.enabled {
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

        let constraints = PoolConstraints::new(0, 16)
            .ok_or_else(|| RiftError::Internal("Invalid MySQL pool constraints".to_string()))?;
        let pool_opts = PoolOpts::new()
            .with_constraints(constraints)
            .with_reset_connection(false)
            .with_inactive_connection_ttl(Duration::from_secs(20))
            .with_abs_conn_ttl(Some(Duration::from_secs(300)));

        let mut builder = OptsBuilder::default()
            .ip_or_hostname(effective_host)
            .tcp_port(effective_port)
            .user(profile.username.clone())
            .pass(
                secrets
                    .as_ref()
                    .and_then(|s| s.db_password.as_ref())
                    .map(|p| p.expose_secret().to_string()),
            )
            .db_name(
                profile
                    .database_name
                    .as_deref()
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(ToString::to_string),
            )
            .prefer_socket(false)
            .tcp_keepalive(Some(30_000_u32))
            .pool_opts(pool_opts);

        if let Some(ssl) = ssl_opts {
            builder = builder.ssl_opts(ssl);
        }

        let pool = Pool::new(builder);

        Ok(Self {
            profile,
            dialect,
            pool,
            _ssh_tunnel: ssh_tunnel,
            secrets,
        })
    }

    fn sanitize(&self, msg: &str) -> String {
        sanitize_mysql_err(msg, self.secrets.as_ref())
    }

    async fn get_conn(&self) -> RiftResult<Conn> {
        let mut conn = self.pool.get_conn().await.map_err(|e| {
            RiftError::ConnectionFailed(self.sanitize(&format!(
                "Failed acquiring {} connection: {e}",
                self.dialect.label()
            )))
        })?;
        if conn.ping().await.is_err() {
            drop(conn);
            conn = self.pool.get_conn().await.map_err(|e| {
                RiftError::ConnectionFailed(self.sanitize(&format!(
                    "Failed acquiring {} connection: {e}",
                    self.dialect.label()
                )))
            })?;
        }
        Ok(conn)
    }

    fn register_cancel(&self, ctx: &ExecutionContext, conn_id: u32) -> QueryCancellationGuard {
        let pool = self.pool.clone();
        let secrets = self.secrets.clone();
        let label = self.dialect.label();
        ctx.cancellation.register(
            ctx.query_id.clone(),
            Box::new(move || {
                Box::pin(async move {
                    let mut ctrl = pool.get_conn().await.map_err(|e| {
                        RiftError::QueryExecution(sanitize_mysql_err(
                            &format!("{label} cancel connection failed: {e}"),
                            secrets.as_ref(),
                        ))
                    })?;
                    ctrl.query_drop(format!("KILL QUERY {conn_id}"))
                        .await
                        .map_err(|e| {
                            RiftError::QueryExecution(sanitize_mysql_err(
                                &format!("{label} KILL QUERY {conn_id} failed: {e}"),
                                secrets.as_ref(),
                            ))
                        })
                })
            }),
        )
    }
}

pub fn build_mysql_ssl_opts(
    tls: &TlsConfig,
    secrets: Option<&SecretBundle>,
) -> RiftResult<Option<SslOpts>> {
    if tls.mode == TlsMode::Disable {
        return Ok(None);
    }

    let mut ssl_opts = SslOpts::default();

    if let Some(ca_path) = tls
        .ca_cert_path
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        let ca_bytes = std::fs::read(ca_path).map_err(|e| {
            RiftError::Validation(format!("Failed reading CA certificate '{ca_path}': {e}"))
        })?;
        parse_pem_certs_from_bytes(&ca_bytes)?;
        ssl_opts = ssl_opts.with_root_certs(vec![ca_bytes.into()]);
    }

    if let Some(cert_path) = tls
        .client_cert_path
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        let cert_bytes = std::fs::read(cert_path).map_err(|e| {
            RiftError::Validation(format!(
                "Failed reading client certificate '{cert_path}': {e}"
            ))
        })?;
        parse_pem_certs_from_bytes(&cert_bytes)?;

        let key_pem = secrets
            .and_then(|s| s.tls_client_key.as_ref())
            .ok_or_else(|| {
                RiftError::Validation(
                    "mTLS client certificate requires a TLS client private key.".to_string(),
                )
            })?;
        let key_bytes = key_pem.expose_secret().as_bytes().to_vec();
        parse_private_key_from_bytes(&key_bytes)?;

        ssl_opts = ssl_opts.with_client_identity(Some(ClientIdentity::new(
            cert_bytes.into(),
            key_bytes.into(),
        )));
    }

    ssl_opts = match tls.mode {
        TlsMode::Disable => return Ok(None),
        TlsMode::Prefer | TlsMode::Require => ssl_opts
            .with_danger_accept_invalid_certs(true)
            .with_danger_skip_domain_validation(true),
        TlsMode::VerifyCa => ssl_opts.with_danger_skip_domain_validation(true),
        TlsMode::VerifyFull => ssl_opts,
    };

    Ok(Some(ssl_opts))
}

fn sanitize_mysql_err(raw: &str, secrets: Option<&SecretBundle>) -> String {
    match secrets {
        Some(bundle) => sanitize_with_bundle(raw, bundle),
        None => sanitize_error_text(raw, &[]),
    }
}

#[async_trait]
impl EngineDriver for MysqlDriver {
    fn engine(&self) -> EngineKind {
        self.dialect.engine()
    }

    async fn test_connection(&self) -> RiftResult<ServerInfo> {
        let started = Instant::now();
        let mut conn = self.get_conn().await?;
        let version: Option<String> = conn
            .query_first("SELECT VERSION()")
            .await
            .map_err(|e| RiftError::ConnectionFailed(self.sanitize(&e.to_string())))?;

        Ok(ServerInfo {
            engine: self.dialect.engine(),
            server_version: version.unwrap_or_else(|| format!("{} (unknown)", self.dialect.label())),
            latency_ms: started.elapsed().as_millis() as u64,
            tls_active: self.profile.tls.mode != TlsMode::Disable,
            ssh_tunnel_active: self.profile.ssh.enabled,
        })
    }

    async fn list_databases(&self) -> RiftResult<Vec<SchemaNode>> {
        let mut conn = self.get_conn().await?;
        let rows: Vec<String> = conn
            .query(
                "SELECT SCHEMA_NAME
                 FROM information_schema.SCHEMATA
                 WHERE SCHEMA_NAME NOT IN ('information_schema', 'performance_schema', 'mysql', 'sys')
                 ORDER BY SCHEMA_NAME ASC",
            )
            .await
            .map_err(|e| RiftError::QueryExecution(self.sanitize(&e.to_string())))?;

        Ok(rows
            .into_iter()
            .map(|name| SchemaNode {
                id: format!("db:{name}"),
                name,
                kind: SchemaNodeKind::Database,
                detail: None,
                has_children: true,
                metadata: None,
            })
            .collect())
    }

    async fn list_schema_nodes(&self, parent_id: Option<&str>) -> RiftResult<Vec<SchemaNode>> {
        let mut conn = self.get_conn().await?;

        match parent_id {
            None => {
                let default_db = self
                    .profile
                    .database_name
                    .as_deref()
                    .map(str::trim)
                    .unwrap_or("");
                let escaped_default_db = escape_mysql_string_literal(default_db);
                let sql = format!(
                    "SELECT SCHEMA_NAME
                     FROM information_schema.SCHEMATA
                     WHERE SCHEMA_NAME NOT IN ('information_schema', 'performance_schema', 'mysql', 'sys')
                     ORDER BY (SCHEMA_NAME = '{escaped_default_db}') DESC, SCHEMA_NAME ASC"
                );
                let rows: Vec<String> = conn
                    .query(sql)
                    .await
                    .map_err(|e| RiftError::QueryExecution(self.sanitize(&e.to_string())))?;

                Ok(rows
                    .into_iter()
                    .map(|name| SchemaNode {
                        id: format!("db:{name}"),
                        name,
                        kind: SchemaNodeKind::Database,
                        detail: None,
                        has_children: true,
                        metadata: None,
                    })
                    .collect())
            }
            Some(pid) if pid.starts_with("db:") || pid.starts_with("schema:") => {
                let db = pid
                    .strip_prefix("db:")
                    .or_else(|| pid.strip_prefix("schema:"))
                    .unwrap_or(pid)
                    .trim();
                let escaped_db = escape_mysql_string_literal(db);

                let tables_sql = format!(
                    "SELECT TABLE_NAME, TABLE_TYPE, TABLE_ROWS
                     FROM information_schema.TABLES
                     WHERE TABLE_SCHEMA = '{escaped_db}'
                     ORDER BY TABLE_TYPE ASC, TABLE_NAME ASC"
                );
                let table_rows: Vec<(String, String, Option<u64>)> = conn
                    .query(tables_sql)
                    .await
                    .map_err(|e| RiftError::QueryExecution(self.sanitize(&e.to_string())))?;

                let mut nodes: Vec<SchemaNode> = table_rows
                    .into_iter()
                    .map(|(name, table_type, est_rows)| {
                        let is_view = table_type.eq_ignore_ascii_case("VIEW");
                        let (kind, prefix) = if is_view {
                            (SchemaNodeKind::View, "view")
                        } else {
                            (SchemaNodeKind::Table, "table")
                        };
                        SchemaNode {
                            id: format!("{prefix}:{db}.{name}"),
                            name,
                            kind,
                            detail: est_rows.map(|n| format!("~{n} rows")),
                            has_children: true,
                            metadata: None,
                        }
                    })
                    .collect();

                let routines_sql = format!(
                    "SELECT ROUTINE_NAME, ROUTINE_TYPE
                     FROM information_schema.ROUTINES
                     WHERE ROUTINE_SCHEMA = '{escaped_db}'
                     ORDER BY ROUTINE_NAME ASC"
                );
                let routine_rows: Vec<(String, String)> =
                    conn.query(routines_sql).await.unwrap_or_default();

                for (name, rtype) in routine_rows {
                    nodes.push(SchemaNode {
                        id: format!("routine:{db}.{name}"),
                        name,
                        kind: SchemaNodeKind::Function,
                        detail: Some(rtype.to_ascii_lowercase()),
                        has_children: false,
                        metadata: None,
                    });
                }

                Ok(nodes)
            }
            Some(pid) => {
                let (db, table) =
                    ddl::parse_mysql_table_id(pid, self.profile.database_name.as_deref())?;
                let cols = fetch_mysql_columns(&mut conn, &db, &table, self.dialect)
                    .await
                    .map_err(|e| RiftError::QueryExecution(self.sanitize(&e.to_string())))?;

                Ok(cols
                    .into_iter()
                    .map(|col| {
                        let mut detail = col.data_type;
                        if col.is_primary_key {
                            detail.push_str(" · PK");
                        } else if !col.nullable {
                            detail.push_str(" · NOT NULL");
                        }
                        SchemaNode {
                            id: format!("col:{db}.{table}.{}", col.name),
                            name: col.name,
                            kind: SchemaNodeKind::Column,
                            detail: Some(detail),
                            has_children: false,
                            metadata: None,
                        }
                    })
                    .collect())
            }
        }
    }

    async fn describe_object(&self, object_id: &str) -> RiftResult<TableStructure> {
        let (db, table) =
            ddl::parse_mysql_table_id(object_id, self.profile.database_name.as_deref())?;
        let mut conn = self.get_conn().await?;

        let columns = fetch_mysql_columns(&mut conn, &db, &table, self.dialect)
            .await
            .map_err(|e| RiftError::QueryExecution(self.sanitize(&e.to_string())))?;

        if columns.is_empty() {
            return Err(RiftError::NotFound(format!(
                "Table or view '{db}.{table}' not found."
            )));
        }

        let indexes = fetch_mysql_indexes(&mut conn, &db, &table)
            .await
            .map_err(|e| RiftError::QueryExecution(self.sanitize(&e.to_string())))?;

        let foreign_keys = fetch_mysql_foreign_keys(&mut conn, &db, &table)
            .await
            .map_err(|e| RiftError::QueryExecution(self.sanitize(&e.to_string())))?;

        let row_count_sql = format!(
            "SELECT TABLE_ROWS
             FROM information_schema.TABLES
             WHERE TABLE_SCHEMA = '{}' AND TABLE_NAME = '{}'",
            escape_mysql_string_literal(&db),
            escape_mysql_string_literal(&table),
        );
        let row_count_estimate: Option<u64> = conn.query_first(row_count_sql).await.ok().flatten();

        let ddl_text = fetch_show_create_table(&mut conn, &db, &table)
            .await
            .unwrap_or_else(|| {
                ddl::build_mysql_ddl(&db, &table, &columns, &indexes, &foreign_keys)
            });

        Ok(TableStructure {
            object_id: object_id.to_string(),
            name: table,
            schema: Some(db),
            columns,
            indexes,
            foreign_keys,
            ddl: Some(ddl_text),
            row_count_estimate,
        })
    }

    async fn introspect_schema_graph(
        &self,
        schema_name: Option<&str>,
    ) -> RiftResult<crate::schema_tools::SchemaGraph> {
        let resolved_db = schema_name
            .map(str::trim)
            .map(|s| s.strip_prefix("db:").or_else(|| s.strip_prefix("schema:")).unwrap_or(s))
            .filter(|s| !s.is_empty())
            .or_else(|| {
                self.profile
                    .database_name
                    .as_deref()
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
            })
            .ok_or_else(|| {
                RiftError::Validation(
                    "MySQL/MariaDB schema introspection requires a database/schema name."
                        .to_string(),
                )
            })?
            .to_string();

        let mut conn = self.get_conn().await?;
        let escaped_db = escape_mysql_string_literal(&resolved_db);

        let tables_sql = format!(
            "SELECT TABLE_NAME, TABLE_ROWS
             FROM information_schema.TABLES
             WHERE TABLE_SCHEMA = '{escaped_db}'
               AND TABLE_TYPE = 'BASE TABLE'
             ORDER BY TABLE_NAME ASC"
        );
        let table_rows: Vec<(String, Option<u64>)> = conn
            .query(tables_sql)
            .await
            .map_err(|e| RiftError::QueryExecution(self.sanitize(&e.to_string())))?;

        let mut tables_map: BTreeMap<String, TableStructure> = BTreeMap::new();
        for (name, est_rows) in table_rows {
            tables_map.insert(
                name.clone(),
                TableStructure {
                    object_id: format!("table:{resolved_db}.{name}"),
                    name,
                    schema: Some(resolved_db.clone()),
                    columns: Vec::new(),
                    indexes: Vec::new(),
                    foreign_keys: Vec::new(),
                    ddl: None,
                    row_count_estimate: est_rows,
                },
            );
        }

        if !tables_map.is_empty() {
            let fk_cols_sql = format!(
                "SELECT TABLE_NAME, COLUMN_NAME
                 FROM information_schema.KEY_COLUMN_USAGE
                 WHERE TABLE_SCHEMA = '{escaped_db}'
                   AND REFERENCED_TABLE_NAME IS NOT NULL"
            );
            let fk_cols: HashSet<(String, String)> = conn
                .query::<(String, String), _>(fk_cols_sql)
                .await
                .unwrap_or_default()
                .into_iter()
                .collect();

            let json_cols: HashSet<(String, String)> = if self.dialect == MysqlDialect::MariaDb {
                let sql = format!(
                    "SELECT TABLE_NAME, CONSTRAINT_NAME
                     FROM information_schema.CHECK_CONSTRAINTS
                     WHERE CONSTRAINT_SCHEMA = '{escaped_db}'
                       AND LOWER(CHECK_CLAUSE) LIKE '%json_valid%'"
                );
                conn.query::<(String, String), _>(sql)
                    .await
                    .unwrap_or_default()
                    .into_iter()
                    .collect()
            } else {
                HashSet::new()
            };

            type BatchColRow = (
                String,
                String,
                String,
                String,
                String,
                String,
                Option<String>,
                String,
            );
            let cols_sql = format!(
                "SELECT
                    TABLE_NAME,
                    COLUMN_NAME,
                    DATA_TYPE,
                    COLUMN_TYPE,
                    IS_NULLABLE,
                    COLUMN_KEY,
                    COLUMN_DEFAULT,
                    EXTRA
                 FROM information_schema.COLUMNS
                 WHERE TABLE_SCHEMA = '{escaped_db}'
                 ORDER BY TABLE_NAME ASC, ORDINAL_POSITION ASC"
            );
            let col_rows: Vec<BatchColRow> = conn
                .query(cols_sql)
                .await
                .map_err(|e| RiftError::QueryExecution(self.sanitize(&e.to_string())))?;

            for (
                table_name,
                name,
                data_type,
                column_type,
                is_nullable,
                column_key,
                column_default,
                extra,
            ) in col_rows
            {
                if let Some(tbl) = tables_map.get_mut(&table_name) {
                    let has_json = json_cols.contains(&(table_name.clone(), name.clone()));
                    let normalized_type =
                        self.dialect
                            .normalize_column_type(&data_type, &column_type, has_json);
                    let default_value = column_default.or_else(|| {
                        if extra.to_ascii_lowercase().contains("auto_increment") {
                            Some("AUTO_INCREMENT".to_string())
                        } else {
                            None
                        }
                    });
                    tbl.columns.push(ColumnMeta {
                        is_foreign_key: fk_cols.contains(&(table_name, name.clone())),
                        name,
                        data_type: normalized_type,
                        nullable: is_nullable.eq_ignore_ascii_case("YES"),
                        is_primary_key: column_key.eq_ignore_ascii_case("PRI"),
                        default_value,
                    });
                }
            }

            type StatRow = (String, String, i64, u64, Option<String>, Option<String>);
            let stats_sql = format!(
                "SELECT
                    TABLE_NAME,
                    INDEX_NAME,
                    NON_UNIQUE,
                    SEQ_IN_INDEX,
                    COLUMN_NAME,
                    INDEX_TYPE
                 FROM information_schema.STATISTICS
                 WHERE TABLE_SCHEMA = '{escaped_db}'
                 ORDER BY TABLE_NAME ASC, INDEX_NAME ASC, SEQ_IN_INDEX ASC"
            );
            let stat_rows: Vec<StatRow> = conn
                .query(stats_sql)
                .await
                .map_err(|e| RiftError::QueryExecution(self.sanitize(&e.to_string())))?;

            struct IdxAcc {
                unique: bool,
                is_primary: bool,
                method: Option<String>,
                cols: Vec<(u64, String)>,
            }
            let mut grouped_idx: BTreeMap<(String, String), IdxAcc> = BTreeMap::new();
            for (table_name, idx_name, non_unique, seq, col_name, idx_type) in stat_rows {
                if !tables_map.contains_key(&table_name) || idx_name.is_empty() {
                    continue;
                }
                let entry = grouped_idx
                    .entry((table_name, idx_name.clone()))
                    .or_insert_with(|| IdxAcc {
                        unique: non_unique == 0,
                        is_primary: idx_name.eq_ignore_ascii_case("PRIMARY"),
                        method: idx_type.map(|t| t.to_ascii_lowercase()),
                        cols: Vec::new(),
                    });
                if let Some(c) = col_name {
                    entry.cols.push((seq, c));
                }
            }
            for ((table_name, idx_name), mut acc) in grouped_idx {
                if let Some(tbl) = tables_map.get_mut(&table_name) {
                    acc.cols.sort_by_key(|(s, _)| *s);
                    tbl.indexes.push(IndexMeta {
                        name: idx_name,
                        columns: acc.cols.into_iter().map(|(_, c)| c).collect(),
                        unique: acc.unique,
                        is_primary: acc.is_primary,
                        method: acc.method,
                    });
                }
            }
            for tbl in tables_map.values_mut() {
                tbl.indexes
                    .sort_by(|a, b| b.is_primary.cmp(&a.is_primary).then(a.name.cmp(&b.name)));
            }

            type FkRow = (String, String, String, String, String, String, String);
            let fks_sql = format!(
                "SELECT
                    kcu.TABLE_NAME,
                    kcu.CONSTRAINT_NAME,
                    kcu.COLUMN_NAME,
                    CONCAT(kcu.REFERENCED_TABLE_SCHEMA, '.', kcu.REFERENCED_TABLE_NAME) AS ref_table,
                    kcu.REFERENCED_COLUMN_NAME,
                    COALESCE(rc.DELETE_RULE, 'RESTRICT'),
                    COALESCE(rc.UPDATE_RULE, 'RESTRICT')
                 FROM information_schema.KEY_COLUMN_USAGE kcu
                 LEFT JOIN information_schema.REFERENTIAL_CONSTRAINTS rc
                   ON rc.CONSTRAINT_SCHEMA = kcu.CONSTRAINT_SCHEMA
                  AND rc.CONSTRAINT_NAME = kcu.CONSTRAINT_NAME
                  AND rc.TABLE_NAME = kcu.TABLE_NAME
                 WHERE kcu.TABLE_SCHEMA = '{escaped_db}'
                   AND kcu.REFERENCED_TABLE_NAME IS NOT NULL
                 ORDER BY kcu.TABLE_NAME ASC, kcu.CONSTRAINT_NAME ASC, kcu.ORDINAL_POSITION ASC"
            );
            let fk_rows: Vec<FkRow> = conn
                .query(fks_sql)
                .await
                .map_err(|e| RiftError::QueryExecution(self.sanitize(&e.to_string())))?;

            let map_rule = |rule: &str| -> Option<String> {
                match rule.trim().to_ascii_uppercase().as_str() {
                    "" | "NO ACTION" => None,
                    other => Some(other.to_string()),
                }
            };
            let mut fk_pos: HashMap<(String, String), usize> = HashMap::new();
            for (table_name, name, col, ref_table, ref_col, del_rule, upd_rule) in fk_rows {
                let Some(tbl) = tables_map.get_mut(&table_name) else {
                    continue;
                };
                if let Some(&idx) = fk_pos.get(&(table_name.clone(), name.clone())) {
                    tbl.foreign_keys[idx].columns.push(col);
                    tbl.foreign_keys[idx].referenced_columns.push(ref_col);
                } else {
                    fk_pos.insert((table_name, name.clone()), tbl.foreign_keys.len());
                    tbl.foreign_keys.push(ForeignKeyMeta {
                        name,
                        columns: vec![col],
                        referenced_table: ref_table,
                        referenced_columns: vec![ref_col],
                        on_delete: map_rule(&del_rule),
                        on_update: map_rule(&upd_rule),
                    });
                }
            }
        }

        let mut tables: Vec<TableStructure> = tables_map.into_values().collect();
        for tbl in &mut tables {
            tbl.ddl = Some(ddl::build_mysql_ddl(
                &resolved_db,
                &tbl.name,
                &tbl.columns,
                &tbl.indexes,
                &tbl.foreign_keys,
            ));
        }

        let relationships = crate::schema_tools::build_er_relationships(&resolved_db, &tables);
        Ok(crate::schema_tools::SchemaGraph {
            engine: self.dialect.engine(),
            schema_name: resolved_db,
            tables,
            relationships,
        })
    }

    async fn execute_query(
        &self,
        ctx: ExecutionContext,
        request: &QueryExecutionRequest,
    ) -> RiftResult<QueryExecutionResponse> {
        let mut conn = self.get_conn().await?;
        let conn_id = conn.id();
        let _cancel_guard = self.register_cancel(&ctx, conn_id);
        let max_rows = ctx.max_rows.max(1);

        if let Some(db) = request
            .database
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            conn.query_drop(format!("USE {}", ddl::quote_mysql_ident(db)))
                .await
                .map_err(|e| RiftError::QueryExecution(self.sanitize(&e.to_string())))?;
        }

        let split_stmts = Parser::parse_sql(&MySqlDialect {}, &request.query)
            .ok()
            .filter(|s| !s.is_empty())
            .map(|stmts| stmts.into_iter().map(|s| s.to_string()).collect::<Vec<_>>());

        let results = if let Some(statements) = split_stmts {
            let mut out = Vec::with_capacity(statements.len());
            for (idx, stmt_sql) in statements.iter().enumerate() {
                let mut res =
                    execute_mysql_statement(&mut conn, stmt_sql, idx, max_rows, self.dialect)
                        .await
                        .map_err(|e| RiftError::QueryExecution(self.sanitize(&e.to_string())))?;
                res.statement_index = idx;
                out.push(res);
            }
            out
        } else {
            vec![
                execute_mysql_statement(&mut conn, &request.query, 0, max_rows, self.dialect)
                    .await
                    .map_err(|e| RiftError::QueryExecution(self.sanitize(&e.to_string())))?,
            ]
        };

        Ok(QueryExecutionResponse {
            query_id: ctx.query_id,
            results,
            safety: None,
        })
    }

    async fn explain_query(
        &self,
        ctx: ExecutionContext,
        request: &ExplainRequest,
    ) -> RiftResult<ExplainPlanResponse> {
        let single_sql =
            crate::explain::extract_single_explain_sql(self.dialect.engine(), &request.query)?;
        let mut conn = self.get_conn().await?;
        let conn_id = conn.id();
        let _cancel_guard = self.register_cancel(&ctx, conn_id);

        let mut warnings = Vec::new();
        let (explain_sql, effective_analyzed) = match (self.dialect, request.analyze) {
            (MysqlDialect::MariaDb, true) => (format!("ANALYZE FORMAT=JSON {single_sql}"), true),
            (MysqlDialect::MySql8, true) => {
                warnings.push(
                    "MySQL 8 EXPLAIN ANALYZE outputs TREE text rather than JSON; showing planner cost plan (EXPLAIN FORMAT=JSON) instead.".to_string(),
                );
                (format!("EXPLAIN FORMAT=JSON {single_sql}"), false)
            }
            (_, false) => (format!("EXPLAIN FORMAT=JSON {single_sql}"), false),
        };

        let (raw_json_opt, rolled_back): (Option<String>, bool) =
            if effective_analyzed && request.rollback_dry_run {
                let mut tx = conn
                    .start_transaction(mysql_async::TxOpts::default())
                    .await
                    .map_err(|e| RiftError::QueryExecution(self.sanitize(&e.to_string())))?;
                let row: Option<String> = tx
                    .query_first(&explain_sql)
                    .await
                    .map_err(|e| RiftError::QueryExecution(self.sanitize(&e.to_string())))?;
                tx.rollback()
                    .await
                    .map_err(|e| RiftError::QueryExecution(self.sanitize(&e.to_string())))?;
                (row, true)
            } else {
                let row: Option<String> = conn
                    .query_first(&explain_sql)
                    .await
                    .map_err(|e| RiftError::QueryExecution(self.sanitize(&e.to_string())))?;
                (row, false)
            };

        let raw_json = raw_json_opt.ok_or_else(|| {
            RiftError::QueryExecution(format!(
                "{} EXPLAIN returned an empty result.",
                self.dialect.label()
            ))
        })?;

        crate::explain::mysql::parse_mysql_explain(
            self.dialect.engine(),
            &raw_json,
            effective_analyzed,
            rolled_back,
            ctx.query_id,
            warnings,
        )
    }

    async fn fetch_table_page(
        &self,
        ctx: ExecutionContext,
        request: &TablePageRequest,
    ) -> RiftResult<QueryResult> {
        let (db, table) = ddl::parse_mysql_table_id(
            &request.object_id,
            self.profile.database_name.as_deref(),
        )?;
        let mut conn = self.get_conn().await?;
        let conn_id = conn.id();
        let _cancel_guard = self.register_cancel(&ctx, conn_id);

        let page_size = request.page_size.clamp(1, 10_000);
        let sql = ddl::build_mysql_page_sql(
            &db,
            &table,
            request.sort_column.as_deref(),
            request.sort_direction,
            request.page,
            page_size,
        );

        let mut res = execute_mysql_statement(&mut conn, &sql, 0, page_size, self.dialect)
            .await
            .map_err(|e| RiftError::QueryExecution(self.sanitize(&e.to_string())))?;

        if res.rows.len() > page_size {
            res.rows.truncate(page_size);
            res.truncated = true;
        }
        Ok(res)
    }

    async fn apply_staged_ops(&self, ops: &[StagingOperation]) -> RiftResult<u64> {
        let mut conn = self.get_conn().await?;
        let tx = conn
            .start_transaction(mysql_async::TxOpts::default())
            .await
            .map_err(|e| {
                RiftError::QueryExecution(self.sanitize(&format!(
                    "Failed starting {} transaction: {e}",
                    self.dialect.label()
                )))
            })?;

        struct MysqlTxExecutor<'a> {
            tx: Option<mysql_async::Transaction<'a>>,
            secrets: Option<SecretBundle>,
            label: &'static str,
        }

        fn cell_to_mysql_value(
            cell: &crate::models::CellValue,
        ) -> RiftResult<mysql_async::Value> {
            match cell {
                crate::models::CellValue::Null => Ok(mysql_async::Value::NULL),
                crate::models::CellValue::Bool(b) => {
                    Ok(mysql_async::Value::Int(i64::from(*b)))
                }
                crate::models::CellValue::Int64(s) => {
                    if let Ok(i) = s.parse::<i64>() {
                        Ok(mysql_async::Value::Int(i))
                    } else if let Ok(u) = s.parse::<u64>() {
                        Ok(mysql_async::Value::UInt(u))
                    } else {
                        Ok(mysql_async::Value::Bytes(s.as_bytes().to_vec()))
                    }
                }
                crate::models::CellValue::Float64(f) => Ok(mysql_async::Value::Double(*f)),
                crate::models::CellValue::Decimal(s)
                | crate::models::CellValue::String(s)
                | crate::models::CellValue::Temporal(s)
                | crate::models::CellValue::Uuid(s)
                | crate::models::CellValue::Json(s)
                | crate::models::CellValue::ObjectId(s) => {
                    Ok(mysql_async::Value::Bytes(s.as_bytes().to_vec()))
                }
                _ => Err(RiftError::Validation(
                    "Unsupported parameter value in MySQL/MariaDB staged operation.".to_string(),
                )),
            }
        }

        #[async_trait]
        impl crate::staging::sql::SqlTxExecutor for MysqlTxExecutor<'_> {
            async fn begin(&mut self) -> RiftResult<()> {
                Ok(())
            }

            async fn execute(
                &mut self,
                stmt: &crate::staging::sql::CompiledSqlStatement,
            ) -> RiftResult<u64> {
                let tx = self.tx.as_mut().ok_or_else(|| {
                    RiftError::Internal("MySQL transaction already finalized".to_string())
                })?;
                let params = stmt
                    .params
                    .iter()
                    .map(cell_to_mysql_value)
                    .collect::<RiftResult<Vec<_>>>()?;

                tx.exec_drop(&stmt.sql, mysql_async::Params::Positional(params))
                    .await
                    .map_err(|e| {
                        RiftError::QueryExecution(sanitize_mysql_err(
                            &e.to_string(),
                            self.secrets.as_ref(),
                        ))
                    })?;

                Ok(tx.affected_rows())
            }

            async fn commit(&mut self) -> RiftResult<()> {
                let tx = self.tx.take().ok_or_else(|| {
                    RiftError::Internal("MySQL transaction already finalized".to_string())
                })?;
                tx.commit().await.map_err(|e| {
                    RiftError::QueryExecution(sanitize_mysql_err(
                        &format!("{} COMMIT failed: {e}", self.label),
                        self.secrets.as_ref(),
                    ))
                })
            }

            async fn rollback(&mut self) -> RiftResult<()> {
                if let Some(tx) = self.tx.take() {
                    tx.rollback().await.map_err(|e| {
                        RiftError::QueryExecution(sanitize_mysql_err(
                            &format!("{} ROLLBACK failed: {e}", self.label),
                            self.secrets.as_ref(),
                        ))
                    })?;
                }
                Ok(())
            }
        }

        let mut executor = MysqlTxExecutor {
            tx: Some(tx),
            secrets: self.secrets.clone(),
            label: self.dialect.label(),
        };
        crate::staging::sql::execute_staged_batch(&mut executor, self.dialect.engine(), ops).await
    }

    async fn execute_bulk_import(
        &self,
        request: &crate::import::ImportRequest,
        import_id: &str,
        cancel_flag: Arc<AtomicBool>,
        on_progress: Box<dyn Fn(u64, u64, u64, u64, u64) + Send + Sync>,
    ) -> RiftResult<crate::import::ImportSummary> {
        use crate::import::{
            open_sql_stream, record_line_error, ImportErrorPolicy, ImportFormat, ImportLineError,
            ImportRecordStream, ImportStreamItem, ImportSummary, MappedImportRow,
            DEFAULT_BATCH_SIZE,
        };
        use crate::models::CellValue;

        fn to_mysql_param(cell: &CellValue) -> mysql_async::Value {
            match cell {
                CellValue::Null => mysql_async::Value::NULL,
                CellValue::Bool(b) => mysql_async::Value::Int(i64::from(*b)),
                CellValue::Int64(s) => {
                    if let Ok(i) = s.parse::<i64>() {
                        mysql_async::Value::Int(i)
                    } else if let Ok(u) = s.parse::<u64>() {
                        mysql_async::Value::UInt(u)
                    } else {
                        mysql_async::Value::Bytes(s.as_bytes().to_vec())
                    }
                }
                CellValue::Float64(f) => mysql_async::Value::Double(*f),
                CellValue::Decimal(s)
                | CellValue::String(s)
                | CellValue::Temporal(s)
                | CellValue::Uuid(s)
                | CellValue::Json(s)
                | CellValue::ObjectId(s) => mysql_async::Value::Bytes(s.as_bytes().to_vec()),
                CellValue::Bytes { preview, .. } => {
                    mysql_async::Value::Bytes(preview.as_bytes().to_vec())
                }
                CellValue::Array(items) => {
                    let encoded = serde_json::to_string(items).unwrap_or_else(|_| "[]".to_string());
                    mysql_async::Value::Bytes(encoded.into_bytes())
                }
            }
        }

        let started = Instant::now();
        let mut conn = self.get_conn().await?;
        let mut tx = conn
            .start_transaction(mysql_async::TxOpts::default())
            .await
            .map_err(|e| {
                RiftError::QueryExecution(self.sanitize(&format!(
                    "Failed starting {} import transaction: {e}",
                    self.dialect.label()
                )))
            })?;

        let mut rows_processed = 0_u64;
        let mut rows_inserted = 0_u64;
        let mut rows_skipped = 0_u64;
        let mut errors: Vec<ImportLineError> = Vec::new();
        let mut truncated_errors = 0_usize;

        if request.format == ImportFormat::Sql {
            let (total_bytes, mut sql_reader) = open_sql_stream(&request.file_path)?;
            while let Some(stmt) = sql_reader.next_statement()? {
                if cancel_flag.load(Ordering::Relaxed) {
                    drop(tx);
                    return Err(RiftError::QueryCancelled(
                        "Bulk import cancelled by user.".to_string(),
                    ));
                }
                rows_processed += 1;
                if request.error_policy == ImportErrorPolicy::SkipFailed {
                    tx.query_drop("SAVEPOINT rift_imp_sql")
                        .await
                        .map_err(|e| RiftError::QueryExecution(self.sanitize(&e.to_string())))?;
                }
                match tx.query_drop(&stmt.sql).await {
                    Ok(()) => {
                        if request.error_policy == ImportErrorPolicy::SkipFailed {
                            let _ = tx.query_drop("RELEASE SAVEPOINT rift_imp_sql").await;
                        }
                        rows_inserted += 1;
                    }
                    Err(err) => {
                        let msg = self.sanitize(&err.to_string());
                        if request.error_policy == ImportErrorPolicy::StopRollback {
                            drop(tx);
                            return Err(RiftError::QueryExecution(format!(
                                "Line {}: {msg}",
                                stmt.line_number
                            )));
                        }
                        let _ = tx.query_drop("ROLLBACK TO SAVEPOINT rift_imp_sql").await;
                        rows_skipped += 1;
                        record_line_error(
                            &mut errors,
                            &mut truncated_errors,
                            stmt.line_number,
                            msg,
                        );
                    }
                }
                on_progress(
                    rows_processed,
                    rows_inserted,
                    rows_skipped,
                    stmt.bytes_read,
                    total_bytes,
                );
            }

            tx.commit().await.map_err(|e| {
                RiftError::QueryExecution(self.sanitize(&format!(
                    "{} COMMIT failed: {e}",
                    self.dialect.label()
                )))
            })?;

            return Ok(ImportSummary {
                import_id: import_id.to_string(),
                rows_processed,
                rows_inserted,
                rows_skipped,
                duration_ms: started.elapsed().as_millis() as u64,
                rolled_back: false,
                errors,
                truncated_errors,
            });
        }

        let (db_name, table_name) =
            ddl::parse_mysql_table_id(&request.target_object, self.profile.database_name.as_deref())?;
        let mut stream = ImportRecordStream::open(request)?;
        let total_bytes = stream.total_bytes;
        let cols: Vec<String> = stream
            .target_columns()
            .iter()
            .map(|c| ddl::quote_mysql_ident(c))
            .collect();
        let col_count = cols.len().max(1);
        let max_batch_for_placeholders = (60_000 / col_count).max(1);
        let batch_size = request
            .batch_size
            .unwrap_or(DEFAULT_BATCH_SIZE)
            .clamp(1, max_batch_for_placeholders);

        let table_ident = format!(
            "{}.{}",
            ddl::quote_mysql_ident(&db_name),
            ddl::quote_mysql_ident(&table_name)
        );
        let col_list = cols.join(", ");
        let row_placeholder = format!("({})", vec!["?"; col_count].join(", "));
        let single_insert_sql =
            format!("INSERT INTO {table_ident} ({col_list}) VALUES {row_placeholder}");

        let mut batch: Vec<MappedImportRow> = Vec::with_capacity(batch_size);
        let mut last_bytes_read = 0_u64;

        loop {
            while batch.len() < batch_size {
                if cancel_flag.load(Ordering::Relaxed) {
                    drop(tx);
                    return Err(RiftError::QueryCancelled(
                        "Bulk import cancelled by user.".to_string(),
                    ));
                }
                let Some(item) = stream.next_item() else {
                    break;
                };
                match item {
                    ImportStreamItem::ParseError {
                        line_number,
                        message,
                        bytes_read,
                    } => {
                        last_bytes_read = bytes_read;
                        rows_processed += 1;
                        let sanitized = self.sanitize(&message);
                        if request.error_policy == ImportErrorPolicy::StopRollback {
                            drop(tx);
                            return Err(RiftError::Validation(format!(
                                "Line {line_number}: {sanitized}"
                            )));
                        }
                        rows_skipped += 1;
                        record_line_error(&mut errors, &mut truncated_errors, line_number, sanitized);
                    }
                    ImportStreamItem::Row(row) => {
                        last_bytes_read = row.bytes_read;
                        rows_processed += 1;
                        batch.push(row);
                    }
                }
            }

            if batch.is_empty() {
                break;
            }

            let values_clause = vec![row_placeholder.as_str(); batch.len()].join(", ");
            let batch_sql = format!("INSERT INTO {table_ident} ({col_list}) VALUES {values_clause}");
            let mut params: Vec<mysql_async::Value> = Vec::with_capacity(batch.len() * col_count);
            for row in &batch {
                for cell in &row.values {
                    params.push(to_mysql_param(cell));
                }
            }

            if request.error_policy == ImportErrorPolicy::SkipFailed {
                tx.query_drop("SAVEPOINT rift_imp_b")
                    .await
                    .map_err(|e| RiftError::QueryExecution(self.sanitize(&e.to_string())))?;
            }

            match tx
                .exec_drop(&batch_sql, mysql_async::Params::Positional(params))
                .await
            {
                Ok(()) => {
                    if request.error_policy == ImportErrorPolicy::SkipFailed {
                        let _ = tx.query_drop("RELEASE SAVEPOINT rift_imp_b").await;
                    }
                    rows_inserted += batch.len() as u64;
                }
                Err(err) => {
                    let msg = self.sanitize(&err.to_string());
                    if request.error_policy == ImportErrorPolicy::StopRollback {
                        drop(tx);
                        let line_hint = batch.first().map(|r| r.line_number).unwrap_or(1);
                        return Err(RiftError::QueryExecution(format!(
                            "Line {line_hint}: {msg}"
                        )));
                    }

                    let _ = tx.query_drop("ROLLBACK TO SAVEPOINT rift_imp_b").await;
                    for row in &batch {
                        if cancel_flag.load(Ordering::Relaxed) {
                            drop(tx);
                            return Err(RiftError::QueryCancelled(
                                "Bulk import cancelled by user.".to_string(),
                            ));
                        }
                        tx.query_drop("SAVEPOINT rift_imp_r")
                            .await
                            .map_err(|e| RiftError::QueryExecution(self.sanitize(&e.to_string())))?;
                        let row_params: Vec<mysql_async::Value> =
                            row.values.iter().map(to_mysql_param).collect();
                        match tx
                            .exec_drop(&single_insert_sql, mysql_async::Params::Positional(row_params))
                            .await
                        {
                            Ok(()) => {
                                let _ = tx.query_drop("RELEASE SAVEPOINT rift_imp_r").await;
                                rows_inserted += 1;
                            }
                            Err(row_err) => {
                                let _ = tx.query_drop("ROLLBACK TO SAVEPOINT rift_imp_r").await;
                                rows_skipped += 1;
                                record_line_error(
                                    &mut errors,
                                    &mut truncated_errors,
                                    row.line_number,
                                    self.sanitize(&row_err.to_string()),
                                );
                            }
                        }
                    }
                }
            }

            batch.clear();
            on_progress(
                rows_processed,
                rows_inserted,
                rows_skipped,
                last_bytes_read,
                total_bytes,
            );
        }

        tx.commit().await.map_err(|e| {
            RiftError::QueryExecution(self.sanitize(&format!(
                "{} COMMIT failed: {e}",
                self.dialect.label()
            )))
        })?;

        Ok(ImportSummary {
            import_id: import_id.to_string(),
            rows_processed,
            rows_inserted,
            rows_skipped,
            duration_ms: started.elapsed().as_millis() as u64,
            rolled_back: false,
            errors,
            truncated_errors,
        })
    }

    async fn collect_monitor_snapshot(
        &self,
        connection_id: &str,
    ) -> RiftResult<crate::monitor::MonitorSnapshot> {
        use crate::models::utc_now_rfc3339;
        use crate::monitor::{
            compute_cache_hit_ratio, MonitorConnectionsSummary, MonitorDatabaseMetric,
            MonitorHealthStatus, MonitorMemoryMetrics, MonitorReplicationInfo, MonitorSnapshot,
            MonitorThroughputMetrics,
        };

        let started = Instant::now();
        let mut conn = self.get_conn().await?;

        let version: Option<String> = conn
            .query_first("SELECT VERSION()")
            .await
            .map_err(|e| RiftError::QueryExecution(self.sanitize(&e.to_string())))?;
        let server_version =
            version.unwrap_or_else(|| format!("{} (unknown)", self.dialect.label()));
        let latency_ms = started.elapsed().as_millis() as u64;

        let mut warnings = Vec::new();
        let mut status_map: HashMap<String, String> = HashMap::new();
        match conn.query::<(String, String), _>("SHOW GLOBAL STATUS").await {
            Ok(rows) => {
                for (k, v) in rows {
                    status_map.insert(k.to_ascii_lowercase(), v);
                }
            }
            Err(e) => {
                warnings.push(format!(
                    "Could not inspect SHOW GLOBAL STATUS: {}",
                    self.sanitize(&e.to_string())
                ));
            }
        }

        let mut vars_map: HashMap<String, String> = HashMap::new();
        match conn
            .query::<(String, String), _>("SHOW GLOBAL VARIABLES")
            .await
        {
            Ok(rows) => {
                for (k, v) in rows {
                    vars_map.insert(k.to_ascii_lowercase(), v);
                }
            }
            Err(e) => {
                warnings.push(format!(
                    "Could not inspect SHOW GLOBAL VARIABLES: {}",
                    self.sanitize(&e.to_string())
                ));
            }
        }

        let parse_u64 = |m: &HashMap<String, String>, key: &str| -> Option<u64> {
            m.get(key).and_then(|v| v.trim().parse::<u64>().ok())
        };

        let uptime_seconds = parse_u64(&status_map, "uptime");
        let threads_connected = parse_u64(&status_map, "threads_connected").unwrap_or(0);
        let threads_running = parse_u64(&status_map, "threads_running").unwrap_or(0);
        let max_connections = parse_u64(&vars_map, "max_connections");
        let idle = threads_connected.saturating_sub(threads_running);

        let queries = parse_u64(&status_map, "queries").or_else(|| parse_u64(&status_map, "questions"));
        let slow_queries = parse_u64(&status_map, "slow_queries");
        let bytes_in = parse_u64(&status_map, "bytes_received");
        let bytes_out = parse_u64(&status_map, "bytes_sent");
        let row_lock_waits = parse_u64(&status_map, "innodb_row_lock_waits");

        let read_requests = parse_u64(&status_map, "innodb_buffer_pool_read_requests").unwrap_or(0);
        let disk_reads = parse_u64(&status_map, "innodb_buffer_pool_reads").unwrap_or(0);
        let cache_hit_ratio = compute_cache_hit_ratio(
            read_requests.saturating_sub(disk_reads),
            disk_reads,
        );

        let page_size = parse_u64(&status_map, "innodb_page_size").unwrap_or(16_384);
        let pages_data = parse_u64(&status_map, "innodb_buffer_pool_pages_data");
        let used_bytes = pages_data.map(|p| p.saturating_mul(page_size));
        let max_bytes = parse_u64(&vars_map, "innodb_buffer_pool_size");

        // Databases + information_schema sizes
        let db_names: Vec<String> = match conn.query("SHOW DATABASES").await {
            Ok(rows) => rows,
            Err(e) => {
                warnings.push(format!(
                    "Could not list databases: {}",
                    self.sanitize(&e.to_string())
                ));
                Vec::new()
            }
        };

        let mut table_stats: HashMap<String, (u64, u64)> = HashMap::new();
        match conn
            .query::<(String, u64, u64), _>(
                "SELECT TABLE_SCHEMA,
                        CAST(COALESCE(SUM(DATA_LENGTH + INDEX_LENGTH), 0) AS UNSIGNED),
                        COUNT(*)
                 FROM information_schema.TABLES
                 GROUP BY TABLE_SCHEMA",
            )
            .await
        {
            Ok(rows) => {
                for (schema, size, count) in rows {
                    table_stats.insert(schema, (size, count));
                }
            }
            Err(e) => {
                warnings.push(format!(
                    "Could not query information_schema.TABLES sizes: {}",
                    self.sanitize(&e.to_string())
                ));
            }
        }

        let mut databases = Vec::new();
        for name in &db_names {
            let (size_bytes, object_count) = table_stats
                .get(name)
                .map(|&(s, c)| (Some(s), Some(c)))
                .unwrap_or((Some(0), Some(0)));
            databases.push(MonitorDatabaseMetric {
                name: name.clone(),
                size_bytes,
                active_connections: None,
                object_count,
                extra: None,
            });
        }
        for (schema, (size, count)) in &table_stats {
            if !db_names.contains(schema) {
                databases.push(MonitorDatabaseMetric {
                    name: schema.clone(),
                    size_bytes: Some(*size),
                    active_connections: None,
                    object_count: Some(*count),
                    extra: None,
                });
            }
        }

        let available_databases: Vec<String> = databases.iter().map(|d| d.name.clone()).collect();

        // Processlist
        let activities = match conn.query::<mysql_async::Row, _>("SHOW FULL PROCESSLIST").await {
            Ok(rows) => {
                let mut list = Vec::new();
                for row in rows {
                    if let Some(entry) = parse_mysql_processlist_row(&row) {
                        list.push(entry);
                    }
                }
                list
            }
            Err(e) => {
                warnings.push(format!(
                    "Could not query SHOW FULL PROCESSLIST: {}",
                    self.sanitize(&e.to_string())
                ));
                Vec::new()
            }
        };

        // Replication status
        let replication_row: Option<mysql_async::Row> = match self.dialect {
            MysqlDialect::MySql8 => match conn.query_first("SHOW REPLICA STATUS").await {
                Ok(r) => r,
                Err(_) => conn.query_first("SHOW SLAVE STATUS").await.ok().flatten(),
            },
            MysqlDialect::MariaDb => conn.query_first("SHOW SLAVE STATUS").await.ok().flatten(),
        };
        let replication = replication_row.map(|row| {
            let lag = read_mysql_row_str(&row, &["seconds_behind_source", "seconds_behind_master"])
                .and_then(|s| s.parse::<f64>().ok());
            let io_running =
                read_mysql_row_str(&row, &["replica_io_running", "slave_io_running"])
                    .unwrap_or_else(|| "Unknown".to_string());
            let sql_running =
                read_mysql_row_str(&row, &["replica_sql_running", "slave_sql_running"])
                    .unwrap_or_else(|| "Unknown".to_string());
            MonitorReplicationInfo {
                role: "replica".to_string(),
                replica_count: None,
                lag_seconds: lag,
                details: Some(format!("IO: {io_running} · SQL: {sql_running}")),
            }
        });

        let status = if let Some(max) = max_connections {
            if max > 0 && (threads_connected as f64 / max as f64) > 0.9 {
                MonitorHealthStatus::Degraded
            } else {
                MonitorHealthStatus::Online
            }
        } else {
            MonitorHealthStatus::Online
        };

        Ok(MonitorSnapshot {
            connection_id: connection_id.to_string(),
            engine: self.dialect.engine(),
            collected_at: utc_now_rfc3339(),
            status,
            latency_ms,
            server_version,
            uptime_seconds,
            tls_active: self.profile.tls.mode != TlsMode::Disable,
            ssh_tunnel_active: self.profile.ssh.enabled,
            connections: MonitorConnectionsSummary {
                active: threads_running,
                total: threads_connected,
                max: max_connections,
                idle: Some(idle),
                waiting: None,
            },
            memory: MonitorMemoryMetrics {
                used_bytes,
                max_bytes,
                rss_bytes: None,
                cache_hit_ratio,
                fragmentation_ratio: None,
                evicted_keys: None,
                label: Some("InnoDB Buffer Pool".to_string()),
            },
            throughput: MonitorThroughputMetrics {
                total_commands_or_queries: queries,
                instantaneous_ops_per_sec: None,
                commits: parse_u64(&status_map, "com_commit"),
                rollbacks: parse_u64(&status_map, "com_rollback"),
                slow_queries,
                deadlocks: row_lock_waits,
                bytes_in,
                bytes_out,
            },
            replication,
            available_databases,
            excluded_databases: Vec::new(),
            databases,
            activities,
            locks: Vec::new(),
            warnings,
        })
    }

    async fn terminate_activity(
        &self,
        activity_id: &str,
        mode: crate::monitor::MonitorTerminateMode,
    ) -> RiftResult<crate::monitor::MonitorTerminateResponse> {
        let thread_id = activity_id
            .trim()
            .parse::<u64>()
            .map_err(|_| RiftError::Validation(format!("Invalid thread ID '{activity_id}'.")))?;
        let mut conn = self.get_conn().await?;
        let sql = match mode {
            crate::monitor::MonitorTerminateMode::Cancel => format!("KILL QUERY {thread_id}"),
            crate::monitor::MonitorTerminateMode::Terminate => {
                format!("KILL CONNECTION {thread_id}")
            }
        };
        conn.query_drop(sql)
            .await
            .map_err(|e| RiftError::QueryExecution(self.sanitize(&e.to_string())))?;

        let action_word = match mode {
            crate::monitor::MonitorTerminateMode::Cancel => "cancelled query on",
            crate::monitor::MonitorTerminateMode::Terminate => "terminated connection",
        };
        Ok(crate::monitor::MonitorTerminateResponse {
            connection_id: self.profile.id.clone(),
            activity_id: thread_id.to_string(),
            mode,
            succeeded: true,
            message: format!("Successfully {action_word} {} thread {thread_id}.", self.dialect.label()),
        })
    }

    async fn close(&self) -> RiftResult<()> {
        self.pool
            .clone()
            .disconnect()
            .await
            .map_err(|e| RiftError::ConnectionFailed(self.sanitize(&e.to_string())))
    }
}

async fn execute_mysql_statement(
    conn: &mut Conn,
    sql: &str,
    statement_index: usize,
    max_rows: usize,
    dialect: MysqlDialect,
) -> Result<QueryResult, mysql_async::Error> {
    let started = Instant::now();
    let mut query_res = conn.query_iter(sql).await?;

    let columns_arc = query_res.columns();
    let has_columns = columns_arc.as_ref().is_some_and(|c| !c.is_empty());

    if !has_columns {
        let affected = query_res.affected_rows();
        query_res.drop_result().await?;
        return Ok(QueryResult {
            statement_index,
            columns: Vec::new(),
            rows: Vec::new(),
            affected_rows: Some(affected),
            duration_ms: started.elapsed().as_millis() as u64,
            truncated: false,
            notices: Vec::new(),
        });
    }

    let raw_cols = columns_arc.unwrap_or_else(|| Arc::from([]));
    let col_infos: Vec<types::MysqlColumnInfo> =
        raw_cols.iter().map(types::MysqlColumnInfo::from).collect();
    let columns: Vec<ColumnMeta> = raw_cols.iter().map(types::mysql_column_to_meta).collect();

    let mut rows = Vec::new();
    let mut truncated = false;

    while let Some(row) = query_res.next().await? {
        if rows.len() < max_rows {
            rows.push(types::mysql_row_to_cells(&row, &col_infos, dialect));
        } else {
            truncated = true;
        }
    }
    query_res.drop_result().await?;

    Ok(QueryResult {
        statement_index,
        columns,
        rows,
        affected_rows: None,
        duration_ms: started.elapsed().as_millis() as u64,
        truncated,
        notices: Vec::new(),
    })
}

async fn fetch_mysql_columns(
    conn: &mut Conn,
    db: &str,
    table: &str,
    dialect: MysqlDialect,
) -> Result<Vec<ColumnMeta>, mysql_async::Error> {
    let escaped_db = escape_mysql_string_literal(db);
    let escaped_table = escape_mysql_string_literal(table);

    let json_cols: HashSet<String> = if dialect == MysqlDialect::MariaDb {
        let sql = format!(
            "SELECT CONSTRAINT_NAME
             FROM information_schema.CHECK_CONSTRAINTS
             WHERE CONSTRAINT_SCHEMA = '{escaped_db}' AND TABLE_NAME = '{escaped_table}'
               AND LOWER(CHECK_CLAUSE) LIKE '%json_valid%'"
        );
        conn.query::<(String,), _>(sql)
            .await
            .unwrap_or_default()
            .into_iter()
            .map(|(c,)| c)
            .collect()
    } else {
        HashSet::new()
    };

    let fk_sql = format!(
        "SELECT COLUMN_NAME
         FROM information_schema.KEY_COLUMN_USAGE
         WHERE TABLE_SCHEMA = '{escaped_db}' AND TABLE_NAME = '{escaped_table}'
           AND REFERENCED_TABLE_NAME IS NOT NULL"
    );
    let fk_cols: HashSet<String> = conn
        .query::<(String,), _>(fk_sql)
        .await
        .unwrap_or_default()
        .into_iter()
        .map(|(c,)| c)
        .collect();

    type MysqlColumnRow = (String, String, String, String, String, Option<String>, String);
    let cols_sql = format!(
        "SELECT
            COLUMN_NAME,
            DATA_TYPE,
            COLUMN_TYPE,
            IS_NULLABLE,
            COLUMN_KEY,
            COLUMN_DEFAULT,
            EXTRA
         FROM information_schema.COLUMNS
         WHERE TABLE_SCHEMA = '{escaped_db}' AND TABLE_NAME = '{escaped_table}'
         ORDER BY ORDINAL_POSITION ASC"
    );
    let rows: Vec<MysqlColumnRow> = conn.query(cols_sql).await?;

    Ok(rows
        .into_iter()
        .map(
            |(name, data_type, column_type, is_nullable, column_key, column_default, extra)| {
                let has_json_check = json_cols.contains(&name);
                let normalized_type =
                    dialect.normalize_column_type(&data_type, &column_type, has_json_check);
                let default_value = column_default.or_else(|| {
                    if extra.to_ascii_lowercase().contains("auto_increment") {
                        Some("AUTO_INCREMENT".to_string())
                    } else {
                        None
                    }
                });

                ColumnMeta {
                    is_foreign_key: fk_cols.contains(&name),
                    name,
                    data_type: normalized_type,
                    nullable: is_nullable.eq_ignore_ascii_case("YES"),
                    is_primary_key: column_key.eq_ignore_ascii_case("PRI"),
                    default_value,
                }
            },
        )
        .collect())
}

async fn fetch_mysql_indexes(
    conn: &mut Conn,
    db: &str,
    table: &str,
) -> Result<Vec<IndexMeta>, mysql_async::Error> {
    let sql = format!(
        "SHOW INDEX FROM {}.{}",
        ddl::quote_mysql_ident(db),
        ddl::quote_mysql_ident(table)
    );
    let rows: Vec<mysql_async::Row> = conn.query(sql).await?;

    struct Acc {
        unique: bool,
        is_primary: bool,
        method: Option<String>,
        cols: Vec<(u64, String)>,
    }

    let mut grouped: BTreeMap<String, Acc> = BTreeMap::new();
    for row in rows {
        let non_unique: i64 = row.get("Non_unique").unwrap_or(1);
        let key_name: String = row.get("Key_name").unwrap_or_default();
        if key_name.is_empty() {
            continue;
        }
        let seq: u64 = row.get("Seq_in_index").unwrap_or(1);
        let col_name: Option<String> = row.get("Column_name").unwrap_or(None);
        let index_type: Option<String> = row.get("Index_type").unwrap_or(None);

        let entry = grouped.entry(key_name.clone()).or_insert_with(|| Acc {
            unique: non_unique == 0,
            is_primary: key_name.eq_ignore_ascii_case("PRIMARY"),
            method: index_type.map(|t| t.to_ascii_lowercase()),
            cols: Vec::new(),
        });
        if let Some(c) = col_name {
            entry.cols.push((seq, c));
        }
    }

    let mut out: Vec<IndexMeta> = grouped
        .into_iter()
        .map(|(name, mut acc)| {
            acc.cols.sort_by_key(|(seq, _)| *seq);
            IndexMeta {
                name,
                columns: acc.cols.into_iter().map(|(_, c)| c).collect(),
                unique: acc.unique,
                is_primary: acc.is_primary,
                method: acc.method,
            }
        })
        .collect();
    out.sort_by(|a, b| b.is_primary.cmp(&a.is_primary).then(a.name.cmp(&b.name)));
    Ok(out)
}

async fn fetch_mysql_foreign_keys(
    conn: &mut Conn,
    db: &str,
    table: &str,
) -> Result<Vec<ForeignKeyMeta>, mysql_async::Error> {
    let escaped_db = escape_mysql_string_literal(db);
    let escaped_table = escape_mysql_string_literal(table);
    let sql = format!(
        "SELECT
            kcu.CONSTRAINT_NAME,
            kcu.COLUMN_NAME,
            CONCAT(kcu.REFERENCED_TABLE_SCHEMA, '.', kcu.REFERENCED_TABLE_NAME) AS ref_table,
            kcu.REFERENCED_COLUMN_NAME,
            COALESCE(rc.DELETE_RULE, 'RESTRICT'),
            COALESCE(rc.UPDATE_RULE, 'RESTRICT')
         FROM information_schema.KEY_COLUMN_USAGE kcu
         LEFT JOIN information_schema.REFERENTIAL_CONSTRAINTS rc
           ON rc.CONSTRAINT_SCHEMA = kcu.CONSTRAINT_SCHEMA
          AND rc.CONSTRAINT_NAME = kcu.CONSTRAINT_NAME
          AND rc.TABLE_NAME = kcu.TABLE_NAME
         WHERE kcu.TABLE_SCHEMA = '{escaped_db}'
           AND kcu.TABLE_NAME = '{escaped_table}'
           AND kcu.REFERENCED_TABLE_NAME IS NOT NULL
         ORDER BY kcu.CONSTRAINT_NAME ASC, kcu.ORDINAL_POSITION ASC"
    );
    let rows: Vec<(String, String, String, String, String, String)> = conn.query(sql).await?;

    let map_rule = |rule: &str| -> Option<String> {
        match rule.trim().to_ascii_uppercase().as_str() {
            "" | "NO ACTION" => None,
            other => Some(other.to_string()),
        }
    };

    let mut out: Vec<ForeignKeyMeta> = Vec::new();
    let mut index_by_name: HashMap<String, usize> = HashMap::new();
    for (name, col, ref_table, ref_col, del_rule, upd_rule) in rows {
        if let Some(&idx) = index_by_name.get(&name) {
            out[idx].columns.push(col);
            out[idx].referenced_columns.push(ref_col);
        } else {
            index_by_name.insert(name.clone(), out.len());
            out.push(ForeignKeyMeta {
                name,
                columns: vec![col],
                referenced_table: ref_table,
                referenced_columns: vec![ref_col],
                on_delete: map_rule(&del_rule),
                on_update: map_rule(&upd_rule),
            });
        }
    }
    Ok(out)
}

async fn fetch_show_create_table(conn: &mut Conn, db: &str, table: &str) -> Option<String> {
    let sql = format!(
        "SHOW CREATE TABLE {}.{}",
        ddl::quote_mysql_ident(db),
        ddl::quote_mysql_ident(table)
    );
    let row: Option<mysql_async::Row> = conn.query_first(sql).await.ok().flatten();
    row.and_then(|r| r.get::<String, usize>(1))
}

/// Escapes a value for safe interpolation inside single-quoted MySQL text-protocol literals.
pub(crate) fn escape_mysql_string_literal(value: &str) -> String {
    let mut out = String::with_capacity(value.len());
    for ch in value.chars() {
        match ch {
            '\\' => out.push_str("\\\\"),
            '\'' => out.push_str("''"),
            '\0' => out.push_str("\\0"),
            c => out.push(c),
        }
    }
    out
}

fn mysql_val_to_string(val: mysql_async::Value) -> Option<String> {
    match val {
        mysql_async::Value::NULL => None,
        mysql_async::Value::Bytes(b) => Some(String::from_utf8_lossy(&b).into_owned()),
        mysql_async::Value::Int(i) => Some(i.to_string()),
        mysql_async::Value::UInt(u) => Some(u.to_string()),
        mysql_async::Value::Float(f) => Some(f.to_string()),
        mysql_async::Value::Double(d) => Some(d.to_string()),
        _ => None,
    }
}

fn read_mysql_row_str(row: &mysql_async::Row, candidate_names: &[&str]) -> Option<String> {
    for (idx, col) in row.columns_ref().iter().enumerate() {
        let name = col.name_str();
        if candidate_names
            .iter()
            .any(|cand| name.eq_ignore_ascii_case(cand))
        {
            if let Some(val) = row.get::<mysql_async::Value, usize>(idx) {
                return mysql_val_to_string(val);
            }
        }
    }
    None
}

fn parse_mysql_processlist_row(row: &mysql_async::Row) -> Option<crate::monitor::MonitorActivityEntry> {
    let id = read_mysql_row_str(row, &["id"])?;
    let user = read_mysql_row_str(row, &["user"]);
    let client_addr = read_mysql_row_str(row, &["host"]);
    let database = read_mysql_row_str(row, &["db"]);
    let cmd_type = read_mysql_row_str(row, &["command"]).unwrap_or_default();
    let time_secs = read_mysql_row_str(row, &["time"]).and_then(|s| s.parse::<u64>().ok());
    let state_raw = read_mysql_row_str(row, &["state"]).unwrap_or_default();
    let info = read_mysql_row_str(row, &["info"]).unwrap_or_default();

    let state = if !state_raw.is_empty() {
        state_raw
    } else if !cmd_type.is_empty() {
        cmd_type.clone()
    } else {
        "active".to_string()
    };

    let command_text = if !info.trim().is_empty() {
        let clipped: String = info.chars().take(2000).collect();
        clipped
    } else if !cmd_type.is_empty() {
        cmd_type
    } else {
        "Sleep".to_string()
    };

    Some(crate::monitor::MonitorActivityEntry {
        id,
        user,
        database,
        client_addr,
        state,
        duration_ms: time_secs.map(|s| s.saturating_mul(1000)),
        wait_event: None,
        command: command_text,
        cancellable: true,
        terminable: true,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::drivers::ConnectionManager;
    use crate::models::{CellValue, EnvironmentTag, SortDirection, SshConfig};
    use mysql_async::consts::{ColumnFlags, ColumnType};
    use mysql_async::Value;
    use types::{mysql_column_type_name, mysql_value_to_cell, MysqlColumnInfo};

    fn info(col_type: ColumnType, flags: ColumnFlags, column_length: u32, character_set: u16) -> MysqlColumnInfo {
        MysqlColumnInfo {
            col_type,
            flags,
            column_length,
            character_set,
            is_json_alias: false,
        }
    }

    #[test]
    fn quote_mysql_ident_and_parse_table_id_handle_edge_cases() {
        assert_eq!(ddl::quote_mysql_ident("users"), "`users`");
        assert_eq!(ddl::quote_mysql_ident("my`table"), "`my``table`");
        assert_eq!(
            ddl::quote_mysql_ident("bad`; DROP TABLE x;--"),
            "`bad``; DROP TABLE x;--`"
        );

        assert_eq!(
            ddl::parse_mysql_table_id("table:app.users", None).expect("qualified table"),
            ("app".to_string(), "users".to_string())
        );
        assert_eq!(
            ddl::parse_mysql_table_id("view:analytics.active_users", None).expect("qualified view"),
            ("analytics".to_string(), "active_users".to_string())
        );
        assert_eq!(
            ddl::parse_mysql_table_id("orders", Some("shop")).expect("default db"),
            ("shop".to_string(), "orders".to_string())
        );
        assert!(ddl::parse_mysql_table_id("orders", None).is_err());
        assert!(ddl::parse_mysql_table_id("", Some("shop")).is_err());
        assert!(ddl::parse_mysql_table_id("shop.", Some("shop")).is_err());
    }

    #[test]
    fn mysql_page_sql_builder_quotes_identifiers_and_clamps_limits() {
        let asc = ddl::build_mysql_page_sql(
            "app`db",
            "orders",
            Some("created_at`; DROP TABLE users;--"),
            Some(SortDirection::Desc),
            2,
            50_000,
        );
        assert_eq!(
            asc,
            "SELECT * FROM `app``db`.`orders` ORDER BY `created_at``; DROP TABLE users;--` DESC LIMIT 10001 OFFSET 20000"
        );

        let default_no_sort = ddl::build_mysql_page_sql("shop", "items", None, None, 0, 0);
        assert_eq!(
            default_no_sort,
            "SELECT * FROM `shop`.`items` LIMIT 2 OFFSET 0"
        );
    }

    #[test]
    fn mysql_value_mapping_preserves_lossless_bigint_unsigned_decimal_and_types() {
        let tiny_bool = info(ColumnType::MYSQL_TYPE_TINY, ColumnFlags::empty(), 1, 63);
        let tiny_int = info(ColumnType::MYSQL_TYPE_TINY, ColumnFlags::empty(), 4, 63);
        assert_eq!(
            mysql_value_to_cell(&Value::NULL, &tiny_bool, MysqlDialect::MySql8),
            CellValue::Null
        );
        assert_eq!(
            mysql_value_to_cell(&Value::Int(1), &tiny_bool, MysqlDialect::MySql8),
            CellValue::Bool(true)
        );
        assert_eq!(
            mysql_value_to_cell(&Value::Bytes(b"0".to_vec()), &tiny_bool, MysqlDialect::MySql8),
            CellValue::Bool(false)
        );
        assert_eq!(
            mysql_value_to_cell(&Value::Bytes(b"1".to_vec()), &tiny_int, MysqlDialect::MySql8),
            CellValue::Int64("1".to_string())
        );

        let u64_info = info(ColumnType::MYSQL_TYPE_LONGLONG, ColumnFlags::UNSIGNED_FLAG, 20, 63);
        assert_eq!(
            mysql_value_to_cell(&Value::UInt(u64::MAX), &u64_info, MysqlDialect::MySql8),
            CellValue::Int64("18446744073709551615".to_string())
        );
        assert_eq!(
            mysql_value_to_cell(
                &Value::Bytes(b"18446744073709551615".to_vec()),
                &u64_info,
                MysqlDialect::MySql8
            ),
            CellValue::Int64("18446744073709551615".to_string())
        );

        let i64_info = info(ColumnType::MYSQL_TYPE_LONGLONG, ColumnFlags::empty(), 20, 63);
        assert_eq!(
            mysql_value_to_cell(
                &Value::Int(9_007_199_254_740_993),
                &i64_info,
                MysqlDialect::MySql8
            ),
            CellValue::Int64("9007199254740993".to_string())
        );

        let dec_info = info(ColumnType::MYSQL_TYPE_NEWDECIMAL, ColumnFlags::empty(), 38, 63);
        assert_eq!(
            mysql_value_to_cell(
                &Value::Bytes(b"12345678901234567890.000000123456".to_vec()),
                &dec_info,
                MysqlDialect::MySql8
            ),
            CellValue::Decimal("12345678901234567890.000000123456".to_string())
        );

        let mysql_json = info(ColumnType::MYSQL_TYPE_JSON, ColumnFlags::empty(), 4294967295, 45);
        assert_eq!(
            mysql_value_to_cell(
                &Value::Bytes(br#"{"k":1}"#.to_vec()),
                &mysql_json,
                MysqlDialect::MySql8
            ),
            CellValue::Json(r#"{"k":1}"#.to_string())
        );

        let mut mariadb_json = info(ColumnType::MYSQL_TYPE_LONG_BLOB, ColumnFlags::empty(), 4294967295, 45);
        mariadb_json.is_json_alias = true;
        assert_eq!(
            mysql_value_to_cell(
                &Value::Bytes(br#"{"ok":true}"#.to_vec()),
                &mariadb_json,
                MysqlDialect::MariaDb
            ),
            CellValue::Json(r#"{"ok":true}"#.to_string())
        );

        let utf8_text = info(ColumnType::MYSQL_TYPE_BLOB, ColumnFlags::empty(), 65535, 255);
        assert_eq!(
            mysql_value_to_cell(
                &Value::Bytes(b"hello text".to_vec()),
                &utf8_text,
                MysqlDialect::MySql8
            ),
            CellValue::String("hello text".to_string())
        );

        let raw_blob = info(ColumnType::MYSQL_TYPE_BLOB, ColumnFlags::BINARY_FLAG, 65535, 63);
        assert_eq!(
            mysql_value_to_cell(
                &Value::Bytes(vec![0xde, 0xad, 0xbe, 0xef]),
                &raw_blob,
                MysqlDialect::MySql8
            ),
            CellValue::Bytes {
                preview: "0xdeadbeef".to_string(),
                byte_len: 4
            }
        );

        let dt_info = info(ColumnType::MYSQL_TYPE_DATETIME, ColumnFlags::empty(), 26, 63);
        assert_eq!(
            mysql_value_to_cell(
                &Value::Date(2026, 12, 14, 19, 30, 5, 123_456),
                &dt_info,
                MysqlDialect::MySql8
            ),
            CellValue::Temporal("2026-12-14 19:30:05.123456".to_string())
        );

        let d_info = info(ColumnType::MYSQL_TYPE_DATE, ColumnFlags::empty(), 10, 63);
        assert_eq!(
            mysql_value_to_cell(
                &Value::Date(2026, 12, 14, 0, 0, 0, 0),
                &d_info,
                MysqlDialect::MySql8
            ),
            CellValue::Temporal("2026-12-14".to_string())
        );

        let t_info = info(ColumnType::MYSQL_TYPE_TIME, ColumnFlags::empty(), 10, 63);
        assert_eq!(
            mysql_value_to_cell(
                &Value::Time(true, 1, 2, 3, 4, 0),
                &t_info,
                MysqlDialect::MySql8
            ),
            CellValue::Temporal("-26:03:04".to_string())
        );

        let bit_info = info(ColumnType::MYSQL_TYPE_BIT, ColumnFlags::UNSIGNED_FLAG, 4, 63);
        assert_eq!(
            mysql_value_to_cell(
                &Value::Bytes(vec![0x05]),
                &bit_info,
                MysqlDialect::MySql8
            ),
            CellValue::String("b'101'".to_string())
        );

        let enum_info = info(ColumnType::MYSQL_TYPE_STRING, ColumnFlags::ENUM_FLAG, 16, 45);
        assert_eq!(
            mysql_value_to_cell(
                &Value::Bytes(b"active".to_vec()),
                &enum_info,
                MysqlDialect::MySql8
            ),
            CellValue::String("active".to_string())
        );
        assert_eq!(mysql_column_type_name(&u64_info), "bigint unsigned");
        assert_eq!(mysql_column_type_name(&enum_info), "enum");
    }

    #[test]
    fn mysql_dialect_differences_and_connection_manager_registration() {
        assert_eq!(
            MysqlDialect::MariaDb.normalize_column_type("longtext", "longtext", true),
            "json"
        );
        assert_eq!(
            MysqlDialect::MySql8.normalize_column_type("longtext", "longtext", true),
            "longtext"
        );
        assert_eq!(
            MysqlDialect::from_engine(EngineKind::Mysql).expect("mysql dialect"),
            MysqlDialect::MySql8
        );
        assert_eq!(
            MysqlDialect::from_engine(EngineKind::Mariadb).expect("mariadb dialect"),
            MysqlDialect::MariaDb
        );
        assert!(MysqlDialect::from_engine(EngineKind::Postgres).is_err());

        let manager = ConnectionManager::with_default_drivers();
        assert!(manager.has_factory(EngineKind::Postgres));
        assert!(manager.has_factory(EngineKind::Mysql));
        assert!(manager.has_factory(EngineKind::Mariadb));
    }

    #[test]
    fn mysql_ssl_opts_rejects_missing_mtls_key_and_handles_modes() {
        for mode in [
            TlsMode::Disable,
            TlsMode::Prefer,
            TlsMode::Require,
            TlsMode::VerifyCa,
            TlsMode::VerifyFull,
        ] {
            let tls = TlsConfig {
                mode,
                ca_cert_path: None,
                client_cert_path: None,
                has_client_key: false,
            };
            let built = build_mysql_ssl_opts(&tls, None).expect("tls mode should build");
            assert_eq!(built.is_some(), mode != TlsMode::Disable);
        }

        let err = build_mysql_ssl_opts(
            &TlsConfig {
                mode: TlsMode::Require,
                ca_cert_path: None,
                client_cert_path: Some("nonexistent-client.pem".to_string()),
                has_client_key: false,
            },
            None,
        )
        .unwrap_err();
        assert!(matches!(err, RiftError::Validation(_)));
    }

    #[test]
    fn mysql_ddl_fallback_builder_formats_create_table_with_backticks() {
        let cols = vec![
            ColumnMeta {
                name: "id".to_string(),
                data_type: "bigint unsigned".to_string(),
                nullable: false,
                is_primary_key: true,
                is_foreign_key: false,
                default_value: Some("AUTO_INCREMENT".to_string()),
            },
            ColumnMeta {
                name: "org_id".to_string(),
                data_type: "bigint".to_string(),
                nullable: false,
                is_primary_key: false,
                is_foreign_key: true,
                default_value: None,
            },
        ];
        let indexes = vec![IndexMeta {
            name: "idx_org".to_string(),
            columns: vec!["org_id".to_string()],
            unique: false,
            is_primary: false,
            method: Some("btree".to_string()),
        }];
        let fks = vec![ForeignKeyMeta {
            name: "fk_org".to_string(),
            columns: vec!["org_id".to_string()],
            referenced_table: "app.orgs".to_string(),
            referenced_columns: vec!["id".to_string()],
            on_delete: Some("CASCADE".to_string()),
            on_update: None,
        }];
        let ddl_sql = ddl::build_mysql_ddl("app", "users", &cols, &indexes, &fks);
        assert!(ddl_sql.contains("CREATE TABLE `app`.`users`"));
        assert!(ddl_sql.contains("`id` bigint unsigned NOT NULL AUTO_INCREMENT"));
        assert!(ddl_sql.contains("PRIMARY KEY (`id`)"));
        assert!(ddl_sql.contains("KEY `idx_org` (`org_id`)"));
        assert!(ddl_sql.contains(
            "CONSTRAINT `fk_org` FOREIGN KEY (`org_id`) REFERENCES `app`.`orgs` (`id`) ON DELETE CASCADE"
        ));
    }

    #[test]
    fn mysql_string_literal_escaping_handles_quotes_backslashes_and_nulls() {
        assert_eq!(escape_mysql_string_literal("app_db"), "app_db");
        assert_eq!(
            escape_mysql_string_literal("o'reilly\\test\0x"),
            "o''reilly\\\\test\\0x"
        );
    }

    async fn run_mysql_integration_smoke(engine: EngineKind, port: u16) {
        if std::env::var("RIFTDB_INTEGRATION").ok().as_deref() != Some("1") {
            return;
        }
        let profile = ConnectionProfile {
            id: format!("it-{engine:?}"),
            workspace_id: "ws-it".to_string(),
            folder_id: None,
            name: format!("it-{engine:?}"),
            engine,
            environment: EnvironmentTag::Local,
            host: "127.0.0.1".to_string(),
            port,
            database_name: Some("riftdb_test".to_string()),
            username: Some("riftdb".to_string()),
            tls: TlsConfig::default(),
            ssh: SshConfig::default(),
            read_only: false,
            secret_ref: None,
            options: serde_json::json!({}),
            sort_order: 0,
            created_at: String::new(),
            updated_at: String::new(),
        };
        let secrets = SecretBundle {
            db_password: Some(secrecy::SecretString::from("riftdb_dev_password".to_string())),
            ..Default::default()
        };
        let driver = MysqlDriver::connect(profile, Some(secrets))
            .await
            .expect("connect");
        let info = driver.test_connection().await.expect("test_connection");
        assert_eq!(info.engine, engine);
        let dbs = driver.list_databases().await.expect("list_databases");
        assert!(dbs.iter().any(|d| d.name == "riftdb_test"));
        let _nodes = driver
            .list_schema_nodes(Some("db:riftdb_test"))
            .await
            .expect("list_schema_nodes");
        let resp = driver
            .execute_query(
                ExecutionContext {
                    query_id: "it-q1".to_string(),
                    max_rows: 100,
                    tab_id: None,
                    cancellation: crate::drivers::CancellationRegistry::new(),
                },
                &QueryExecutionRequest {
                    connection_id: "it".to_string(),
                    database: None,
                    query: "SELECT 1 AS num, CAST(18446744073709551615 AS UNSIGNED) AS big_u"
                        .to_string(),
                    max_rows: Some(100),
                    query_id: Some("it-q1".to_string()),
                    confirmed_destructive_hash: None,
                },
            )
            .await
            .expect("execute_query");
        assert_eq!(
            resp.results[0].rows[0][1],
            CellValue::Int64("18446744073709551615".to_string())
        );
        driver.close().await.expect("close");
    }

    #[tokio::test]
    #[ignore]
    async fn mysql_integration_smoke() {
        run_mysql_integration_smoke(EngineKind::Mysql, 13306).await;
    }

    #[tokio::test]
    #[ignore]
    async fn mariadb_integration_smoke() {
        run_mysql_integration_smoke(EngineKind::Mariadb, 13307).await;
    }
}
