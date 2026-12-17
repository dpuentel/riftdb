pub mod ddl;
pub mod types;

use std::collections::{BTreeMap, HashMap};
use std::pin::pin;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::Instant;

use async_trait::async_trait;
use bytes::Bytes;
use deadpool_postgres::{Config, ManagerConfig, Pool, RecyclingMethod, Runtime};
use futures_util::SinkExt;
use secrecy::ExposeSecret;
use sqlparser::dialect::PostgreSqlDialect;
use sqlparser::parser::Parser;
use tokio_postgres::{CancelToken, NoTls, SimpleQueryMessage};
use tokio_postgres_rustls::MakeRustlsConnect;

use crate::drivers::{DriverFactory, EngineDriver, ExecutionContext};
use crate::error::{RiftError, RiftResult};
use crate::models::{
    ColumnMeta, ConnectionProfile, EngineKind, ExplainPlanResponse, ExplainRequest, ForeignKeyMeta,
    IndexMeta, QueryExecutionRequest, QueryExecutionResponse, QueryResult, SchemaNode,
    SchemaNodeKind, ServerInfo, StagingOperation, TablePageRequest, TableStructure, TlsMode,
};
use crate::net::ssh::{open_ssh_tunnel, SshTunnelGuard};
use crate::net::tls::build_tls_client_config;
use crate::secrets::{sanitize_with_bundle, SecretBundle};

pub struct PostgresDriver {
    profile: ConnectionProfile,
    pool: Pool,
    tls_config: Option<Arc<rustls::ClientConfig>>,
    _ssh_tunnel: Option<SshTunnelGuard>,
    secrets: Option<SecretBundle>,
}

impl PostgresDriver {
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
        let tls_config = build_tls_client_config(&profile.tls, secrets.as_ref())?;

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

        let mut cfg = Config::new();
        cfg.host = Some(effective_host);
        cfg.port = Some(effective_port);
        cfg.dbname = profile.database_name.clone();
        cfg.user = profile.username.clone();
        cfg.password = secrets
            .as_ref()
            .and_then(|s| s.db_password.as_ref())
            .map(|p| p.expose_secret().to_string());
        cfg.application_name = Some("RiftDB".to_string());
        cfg.manager = Some(ManagerConfig {
            recycling_method: RecyclingMethod::Fast,
        });

        let pool = if let Some(ref rustls_cfg) = tls_config {
            let tls = MakeRustlsConnect::new((**rustls_cfg).clone());
            cfg.create_pool(Some(Runtime::Tokio1), tls)
        } else {
            cfg.create_pool(Some(Runtime::Tokio1), NoTls)
        }
        .map_err(|e| {
            RiftError::ConnectionFailed(sanitize_pg_err(
                &e.to_string(),
                secrets.as_ref(),
            ))
        })?;

        Ok(Self {
            profile,
            pool,
            tls_config,
            _ssh_tunnel: ssh_tunnel,
            secrets,
        })
    }

    fn sanitize(&self, msg: &str) -> String {
        sanitize_pg_err(msg, self.secrets.as_ref())
    }

    fn register_cancel(
        &self,
        ctx: &ExecutionContext,
        token: CancelToken,
    ) -> crate::drivers::QueryCancellationGuard {
        let tls_cfg = self.tls_config.clone();
        let secrets = self.secrets.clone();
        ctx.cancellation.register(
            ctx.query_id.clone(),
            Box::new(move || {
                Box::pin(async move {
                    let res = if let Some(cfg) = tls_cfg {
                        let tls = MakeRustlsConnect::new((*cfg).clone());
                        token.cancel_query(tls).await
                    } else {
                        token.cancel_query(NoTls).await
                    };
                    res.map_err(|e| {
                        RiftError::QueryExecution(sanitize_pg_err(
                            &format!("PostgreSQL cancel failed: {e}"),
                            secrets.as_ref(),
                        ))
                    })
                })
            }),
        )
    }

    async fn get_client(&self) -> RiftResult<deadpool_postgres::Client> {
        self.pool.get().await.map_err(|e| {
            RiftError::ConnectionFailed(self.sanitize(&format!(
                "Failed acquiring PostgreSQL connection: {e}"
            )))
        })
    }
}

fn sanitize_pg_err(raw: &str, secrets: Option<&SecretBundle>) -> String {
    match secrets {
        Some(bundle) => sanitize_with_bundle(raw, bundle),
        None => crate::error::sanitize_error_text(raw, &[]),
    }
}

#[async_trait]
impl EngineDriver for PostgresDriver {
    fn engine(&self) -> EngineKind {
        EngineKind::Postgres
    }

    async fn test_connection(&self) -> RiftResult<ServerInfo> {
        let started = Instant::now();
        let client = self.get_client().await?;
        let row = client
            .query_one("SELECT version()", &[])
            .await
            .map_err(|e| RiftError::ConnectionFailed(self.sanitize(&e.to_string())))?;
        let version: String = row.get(0);
        Ok(ServerInfo {
            engine: EngineKind::Postgres,
            server_version: version,
            latency_ms: started.elapsed().as_millis() as u64,
            tls_active: self.profile.tls.mode != TlsMode::Disable,
            ssh_tunnel_active: self.profile.ssh.enabled,
        })
    }

    async fn list_databases(&self) -> RiftResult<Vec<SchemaNode>> {
        let client = self.get_client().await?;
        let rows = client
            .query(
                "SELECT datname, pg_size_pretty(pg_database_size(datname))
                 FROM pg_database
                 WHERE datistemplate = false
                 ORDER BY datname ASC",
                &[],
            )
            .await
            .map_err(|e| RiftError::QueryExecution(self.sanitize(&e.to_string())))?;

        Ok(rows
            .into_iter()
            .map(|r| {
                let name: String = r.get(0);
                let size: Option<String> = r.try_get(1).ok();
                SchemaNode {
                    id: format!("db:{name}"),
                    name,
                    kind: SchemaNodeKind::Database,
                    detail: size,
                    has_children: true,
                    metadata: None,
                }
            })
            .collect())
    }

    async fn list_schema_nodes(&self, parent_id: Option<&str>) -> RiftResult<Vec<SchemaNode>> {
        let client = self.get_client().await?;

        match parent_id {
            None => {
                let rows = client
                    .query(
                        "SELECT nspname
                         FROM pg_namespace
                         WHERE nspname NOT LIKE 'pg_toast%'
                           AND nspname NOT LIKE 'pg_temp%'
                           AND nspname NOT IN ('pg_catalog', 'information_schema')
                         ORDER BY (nspname = 'public') DESC, nspname ASC",
                        &[],
                    )
                    .await
                    .map_err(|e| RiftError::QueryExecution(self.sanitize(&e.to_string())))?;

                Ok(rows
                    .into_iter()
                    .map(|r| {
                        let name: String = r.get(0);
                        SchemaNode {
                            id: format!("schema:{name}"),
                            name,
                            kind: SchemaNodeKind::Schema,
                            detail: None,
                            has_children: true,
                            metadata: None,
                        }
                    })
                    .collect())
            }
            Some(pid) if pid.starts_with("schema:") => {
                let schema = pid.trim_start_matches("schema:");
                let rows = client
                    .query(
                        "SELECT c.relname, c.relkind::text, GREATEST(c.reltuples::bigint, 0)
                         FROM pg_class c
                         JOIN pg_namespace n ON n.oid = c.relnamespace
                         WHERE n.nspname = $1
                           AND c.relkind IN ('r', 'p', 'v', 'm')
                         ORDER BY c.relkind ASC, c.relname ASC",
                        &[&schema],
                    )
                    .await
                    .map_err(|e| RiftError::QueryExecution(self.sanitize(&e.to_string())))?;

                Ok(rows
                    .into_iter()
                    .map(|r| {
                        let name: String = r.get(0);
                        let relkind: String = r.get(1);
                        let est_rows: i64 = r.get(2);
                        let (kind, prefix) = match relkind.as_str() {
                            "v" => (SchemaNodeKind::View, "view"),
                            "m" => (SchemaNodeKind::MaterializedView, "materialized_view"),
                            _ => (SchemaNodeKind::Table, "table"),
                        };
                        SchemaNode {
                            id: format!("{prefix}:{schema}.{name}"),
                            name,
                            kind,
                            detail: Some(format!("~{est_rows} rows")),
                            has_children: true,
                            metadata: None,
                        }
                    })
                    .collect())
            }
            Some(pid) => {
                let (schema, table) = ddl::parse_pg_table_id(pid)?;
                let cols = fetch_pg_columns(&client, &schema, &table)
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
                            id: format!("col:{schema}.{table}.{}", col.name),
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
        let (schema, table) = ddl::parse_pg_table_id(object_id)?;
        let client = self.get_client().await?;

        let columns = fetch_pg_columns(&client, &schema, &table)
            .await
            .map_err(|e| RiftError::QueryExecution(self.sanitize(&e.to_string())))?;
        if columns.is_empty() {
            return Err(RiftError::NotFound(format!(
                "Table or view '{schema}.{table}' not found."
            )));
        }

        let indexes = fetch_pg_indexes(&client, &schema, &table)
            .await
            .map_err(|e| RiftError::QueryExecution(self.sanitize(&e.to_string())))?;
        let foreign_keys = fetch_pg_foreign_keys(&client, &schema, &table)
            .await
            .map_err(|e| RiftError::QueryExecution(self.sanitize(&e.to_string())))?;

        let row_count_estimate: Option<u64> = client
            .query_opt(
                "SELECT GREATEST(c.reltuples::bigint, 0)
                 FROM pg_class c
                 JOIN pg_namespace n ON n.oid = c.relnamespace
                 WHERE n.nspname = $1 AND c.relname = $2",
                &[&schema, &table],
            )
            .await
            .ok()
            .flatten()
            .and_then(|r| r.try_get::<_, i64>(0).ok())
            .map(|n| n.max(0) as u64);

        let ddl_text = ddl::build_postgres_ddl(&schema, &table, &columns, &indexes, &foreign_keys);

        Ok(TableStructure {
            object_id: object_id.to_string(),
            name: table,
            schema: Some(schema),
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
        let schema = schema_name
            .map(str::trim)
            .map(|s| s.strip_prefix("schema:").unwrap_or(s))
            .filter(|s| !s.is_empty())
            .unwrap_or("public")
            .to_string();

        let client = self.get_client().await?;

        let table_rows = client
            .query(
                "SELECT c.relname, GREATEST(c.reltuples::bigint, 0)
                 FROM pg_class c
                 JOIN pg_namespace n ON n.oid = c.relnamespace
                 WHERE n.nspname = $1
                   AND c.relkind IN ('r', 'p')
                 ORDER BY c.relname ASC",
                &[&schema],
            )
            .await
            .map_err(|e| RiftError::QueryExecution(self.sanitize(&e.to_string())))?;

        let mut tables_map: BTreeMap<String, TableStructure> = BTreeMap::new();
        for row in table_rows {
            let name: String = row.get(0);
            let est_rows: i64 = row.get(1);
            tables_map.insert(
                name.clone(),
                TableStructure {
                    object_id: format!("table:{schema}.{name}"),
                    name,
                    schema: Some(schema.clone()),
                    columns: Vec::new(),
                    indexes: Vec::new(),
                    foreign_keys: Vec::new(),
                    ddl: None,
                    row_count_estimate: Some(est_rows.max(0) as u64),
                },
            );
        }

        if !tables_map.is_empty() {
            let col_rows = client
                .query(
                    "SELECT
                        c.relname,
                        a.attname,
                        format_type(a.atttypid, a.atttypmod),
                        NOT a.attnotnull,
                        pg_get_expr(d.adbin, d.adrelid),
                        EXISTS (
                            SELECT 1 FROM pg_index i
                            WHERE i.indrelid = c.oid
                              AND i.indisprimary
                              AND a.attnum = ANY(i.indkey)
                        ) AS is_pk,
                        EXISTS (
                            SELECT 1 FROM pg_constraint fk
                            WHERE fk.conrelid = c.oid
                              AND fk.contype = 'f'
                              AND a.attnum = ANY(fk.conkey)
                        ) AS is_fk
                     FROM pg_attribute a
                     JOIN pg_class c ON c.oid = a.attrelid
                     JOIN pg_namespace n ON n.oid = c.relnamespace
                     LEFT JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
                     WHERE n.nspname = $1
                       AND c.relkind IN ('r', 'p')
                       AND a.attnum > 0
                       AND NOT a.attisdropped
                     ORDER BY c.relname ASC, a.attnum ASC",
                    &[&schema],
                )
                .await
                .map_err(|e| RiftError::QueryExecution(self.sanitize(&e.to_string())))?;

            for r in col_rows {
                let table_name: String = r.get(0);
                if let Some(tbl) = tables_map.get_mut(&table_name) {
                    tbl.columns.push(ColumnMeta {
                        name: r.get(1),
                        data_type: r.get(2),
                        nullable: r.get(3),
                        default_value: r.get(4),
                        is_primary_key: r.get(5),
                        is_foreign_key: r.get(6),
                    });
                }
            }

            let idx_rows = client
                .query(
                    "SELECT
                        c.relname,
                        ic.relname AS index_name,
                        ix.indisunique,
                        ix.indisprimary,
                        am.amname,
                        ARRAY(
                            SELECT a.attname
                            FROM unnest(ix.indkey) WITH ORDINALITY AS k(attnum, ord)
                            JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum = k.attnum
                            ORDER BY k.ord
                        ) AS columns
                     FROM pg_index ix
                     JOIN pg_class c ON c.oid = ix.indrelid
                     JOIN pg_namespace n ON n.oid = c.relnamespace
                     JOIN pg_class ic ON ic.oid = ix.indexrelid
                     JOIN pg_am am ON am.oid = ic.relam
                     WHERE n.nspname = $1
                       AND c.relkind IN ('r', 'p')
                     ORDER BY c.relname ASC, ix.indisprimary DESC, ic.relname ASC",
                    &[&schema],
                )
                .await
                .map_err(|e| RiftError::QueryExecution(self.sanitize(&e.to_string())))?;

            for r in idx_rows {
                let table_name: String = r.get(0);
                if let Some(tbl) = tables_map.get_mut(&table_name) {
                    tbl.indexes.push(IndexMeta {
                        name: r.get(1),
                        unique: r.get(2),
                        is_primary: r.get(3),
                        method: r.get(4),
                        columns: r.get(5),
                    });
                }
            }

            let fk_rows = client
                .query(
                    "SELECT
                        c.relname,
                        con.conname,
                        rn.nspname || '.' || rc.relname AS ref_table,
                        con.confdeltype::text,
                        con.confupdtype::text,
                        ARRAY(
                            SELECT a.attname
                            FROM unnest(con.conkey) WITH ORDINALITY AS k(attnum, ord)
                            JOIN pg_attribute a ON a.attrelid = con.conrelid AND a.attnum = k.attnum
                            ORDER BY k.ord
                        ) AS cols,
                        ARRAY(
                            SELECT a.attname
                            FROM unnest(con.confkey) WITH ORDINALITY AS k(attnum, ord)
                            JOIN pg_attribute a ON a.attrelid = con.confrelid AND a.attnum = k.attnum
                            ORDER BY k.ord
                        ) AS ref_cols
                     FROM pg_constraint con
                     JOIN pg_class c ON c.oid = con.conrelid
                     JOIN pg_namespace n ON n.oid = c.relnamespace
                     JOIN pg_class rc ON rc.oid = con.confrelid
                     JOIN pg_namespace rn ON rn.oid = rc.relnamespace
                     WHERE con.contype = 'f'
                       AND n.nspname = $1
                       AND c.relkind IN ('r', 'p')
                     ORDER BY c.relname ASC, con.conname ASC",
                    &[&schema],
                )
                .await
                .map_err(|e| RiftError::QueryExecution(self.sanitize(&e.to_string())))?;

            let map_fk_action = |code: &str| -> Option<String> {
                match code {
                    "r" => Some("RESTRICT".to_string()),
                    "c" => Some("CASCADE".to_string()),
                    "n" => Some("SET NULL".to_string()),
                    "d" => Some("SET DEFAULT".to_string()),
                    _ => None,
                }
            };

            let mut seen_fks: HashMap<(String, String), ()> = HashMap::new();
            for r in fk_rows {
                let table_name: String = r.get(0);
                let fk_name: String = r.get(1);
                if seen_fks
                    .insert((table_name.clone(), fk_name.clone()), ())
                    .is_some()
                {
                    continue;
                }
                if let Some(tbl) = tables_map.get_mut(&table_name) {
                    let del: String = r.get(3);
                    let upd: String = r.get(4);
                    tbl.foreign_keys.push(ForeignKeyMeta {
                        name: fk_name,
                        referenced_table: r.get(2),
                        on_delete: map_fk_action(&del),
                        on_update: map_fk_action(&upd),
                        columns: r.get(5),
                        referenced_columns: r.get(6),
                    });
                }
            }
        }

        let mut tables: Vec<TableStructure> = tables_map.into_values().collect();
        for tbl in &mut tables {
            tbl.ddl = Some(ddl::build_postgres_ddl(
                &schema,
                &tbl.name,
                &tbl.columns,
                &tbl.indexes,
                &tbl.foreign_keys,
            ));
        }

        let relationships = crate::schema_tools::build_er_relationships(&schema, &tables);
        Ok(crate::schema_tools::SchemaGraph {
            engine: EngineKind::Postgres,
            schema_name: schema,
            tables,
            relationships,
        })
    }

    async fn execute_query(
        &self,
        ctx: ExecutionContext,
        request: &QueryExecutionRequest,
    ) -> RiftResult<QueryExecutionResponse> {
        let client = self.get_client().await?;
        let _cancel_guard = self.register_cancel(&ctx, client.cancel_token());
        let max_rows = ctx.max_rows.max(1);

        let split_stmts = Parser::parse_sql(&PostgreSqlDialect {}, &request.query)
            .ok()
            .filter(|s| !s.is_empty())
            .map(|stmts| stmts.into_iter().map(|s| s.to_string()).collect::<Vec<_>>());

        let results = if let Some(statements) = split_stmts {
            let mut out = Vec::with_capacity(statements.len());
            for (idx, stmt_sql) in statements.iter().enumerate() {
                let started = Instant::now();
                let res = execute_pg_single_statement(&client, stmt_sql, idx, max_rows)
                    .await
                    .map_err(|e| RiftError::QueryExecution(self.sanitize(&e.to_string())))?;
                let mut res = res;
                res.duration_ms = started.elapsed().as_millis() as u64;
                out.push(res);
            }
            out
        } else {
            let started = Instant::now();
            execute_pg_simple_batch(&client, &request.query, max_rows, started)
                .await
                .map_err(|e| RiftError::QueryExecution(self.sanitize(&e.to_string())))?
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
            crate::explain::extract_single_explain_sql(EngineKind::Postgres, &request.query)?;
        let explain_sql = if request.analyze {
            format!("EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) {single_sql}")
        } else {
            format!("EXPLAIN (FORMAT JSON) {single_sql}")
        };

        let mut client = self.get_client().await?;
        let _cancel_guard = self.register_cancel(&ctx, client.cancel_token());

        let (messages, rolled_back) = if request.analyze && request.rollback_dry_run {
            let tx = client
                .transaction()
                .await
                .map_err(|e| RiftError::QueryExecution(self.sanitize(&e.to_string())))?;
            let msgs = tx
                .simple_query(&explain_sql)
                .await
                .map_err(|e| RiftError::QueryExecution(self.sanitize(&e.to_string())))?;
            tx.rollback()
                .await
                .map_err(|e| RiftError::QueryExecution(self.sanitize(&e.to_string())))?;
            (msgs, true)
        } else {
            let msgs = client
                .simple_query(&explain_sql)
                .await
                .map_err(|e| RiftError::QueryExecution(self.sanitize(&e.to_string())))?;
            (msgs, false)
        };

        let mut json_chunks = Vec::new();
        for msg in messages {
            if let SimpleQueryMessage::Row(row) = msg {
                if let Some(chunk) = row.get(0) {
                    json_chunks.push(chunk.to_string());
                }
            }
        }
        let raw_json = json_chunks.join("\n");
        crate::explain::postgres::parse_postgres_explain(
            &raw_json,
            request.analyze,
            rolled_back,
            ctx.query_id,
        )
    }

    async fn fetch_table_page(
        &self,
        ctx: ExecutionContext,
        request: &TablePageRequest,
    ) -> RiftResult<QueryResult> {
        let (schema, table) = ddl::parse_pg_table_id(&request.object_id)?;
        let client = self.get_client().await?;
        let _cancel_guard = self.register_cancel(&ctx, client.cancel_token());

        let page_size = request.page_size.clamp(1, 10_000);
        let sql = ddl::build_pg_page_sql(
            &schema,
            &table,
            request.sort_column.as_deref(),
            request.sort_direction,
            request.page,
            page_size,
        );

        let started = Instant::now();
        let stmt = client
            .prepare(&sql)
            .await
            .map_err(|e| RiftError::QueryExecution(self.sanitize(&e.to_string())))?;
        let mut pg_rows = client
            .query(&stmt, &[])
            .await
            .map_err(|e| RiftError::QueryExecution(self.sanitize(&e.to_string())))?;

        let truncated = pg_rows.len() > page_size;
        if truncated {
            pg_rows.truncate(page_size);
        }

        let columns = stmt
            .columns()
            .iter()
            .map(|c| ColumnMeta {
                name: c.name().to_string(),
                data_type: c.type_().name().to_string(),
                nullable: true,
                is_primary_key: false,
                is_foreign_key: false,
                default_value: None,
            })
            .collect();

        let rows = pg_rows.iter().map(types::pg_binary_row_to_cells).collect();

        Ok(QueryResult {
            statement_index: 0,
            columns,
            rows,
            affected_rows: None,
            duration_ms: started.elapsed().as_millis() as u64,
            truncated,
            notices: Vec::new(),
        })
    }

    async fn apply_staged_ops(&self, ops: &[StagingOperation]) -> RiftResult<u64> {
        let mut client = self.get_client().await?;
        let tx = client.transaction().await.map_err(|e| {
            RiftError::QueryExecution(self.sanitize(&format!(
                "Failed starting PostgreSQL transaction: {e}"
            )))
        })?;

        struct PgTxExecutor<'a> {
            tx: Option<deadpool_postgres::Transaction<'a>>,
            secrets: Option<SecretBundle>,
        }

        enum PgParam {
            Bool(bool),
            Int64(i64),
            Float64(f64),
            Text(String),
        }

        fn cell_to_pg_param(cell: &crate::models::CellValue) -> RiftResult<PgParam> {
            match cell {
                crate::models::CellValue::Bool(b) => Ok(PgParam::Bool(*b)),
                crate::models::CellValue::Int64(s) => match s.parse::<i64>() {
                    Ok(v) => Ok(PgParam::Int64(v)),
                    Err(_) => Ok(PgParam::Text(s.clone())),
                },
                crate::models::CellValue::Float64(f) => Ok(PgParam::Float64(*f)),
                crate::models::CellValue::Decimal(s)
                | crate::models::CellValue::String(s)
                | crate::models::CellValue::Temporal(s)
                | crate::models::CellValue::Uuid(s)
                | crate::models::CellValue::Json(s)
                | crate::models::CellValue::ObjectId(s) => Ok(PgParam::Text(s.clone())),
                _ => Err(RiftError::Validation(
                    "Unsupported parameter value in PostgreSQL staged operation.".to_string(),
                )),
            }
        }

        #[async_trait]
        impl crate::staging::sql::SqlTxExecutor for PgTxExecutor<'_> {
            async fn begin(&mut self) -> RiftResult<()> {
                Ok(())
            }

            async fn execute(
                &mut self,
                stmt: &crate::staging::sql::CompiledSqlStatement,
            ) -> RiftResult<u64> {
                let tx = self.tx.as_ref().ok_or_else(|| {
                    RiftError::Internal("PostgreSQL transaction already finalized".to_string())
                })?;
                let boxed: Vec<PgParam> = stmt
                    .params
                    .iter()
                    .map(cell_to_pg_param)
                    .collect::<RiftResult<Vec<_>>>()?;
                let refs: Vec<&(dyn tokio_postgres::types::ToSql + Sync)> = boxed
                    .iter()
                    .map(|p| match p {
                        PgParam::Bool(b) => b as &(dyn tokio_postgres::types::ToSql + Sync),
                        PgParam::Int64(i) => i as &(dyn tokio_postgres::types::ToSql + Sync),
                        PgParam::Float64(f) => f as &(dyn tokio_postgres::types::ToSql + Sync),
                        PgParam::Text(s) => s as &(dyn tokio_postgres::types::ToSql + Sync),
                    })
                    .collect();

                tx.execute(&stmt.sql, &refs).await.map_err(|e| {
                    RiftError::QueryExecution(sanitize_pg_err(&e.to_string(), self.secrets.as_ref()))
                })
            }

            async fn commit(&mut self) -> RiftResult<()> {
                let tx = self.tx.take().ok_or_else(|| {
                    RiftError::Internal("PostgreSQL transaction already finalized".to_string())
                })?;
                tx.commit().await.map_err(|e| {
                    RiftError::QueryExecution(sanitize_pg_err(
                        &format!("PostgreSQL COMMIT failed: {e}"),
                        self.secrets.as_ref(),
                    ))
                })
            }

            async fn rollback(&mut self) -> RiftResult<()> {
                if let Some(tx) = self.tx.take() {
                    tx.rollback().await.map_err(|e| {
                        RiftError::QueryExecution(sanitize_pg_err(
                            &format!("PostgreSQL ROLLBACK failed: {e}"),
                            self.secrets.as_ref(),
                        ))
                    })?;
                }
                Ok(())
            }
        }

        let mut executor = PgTxExecutor {
            tx: Some(tx),
            secrets: self.secrets.clone(),
        };
        crate::staging::sql::execute_staged_batch(&mut executor, EngineKind::Postgres, ops).await
    }

    async fn execute_bulk_import(
        &self,
        request: &crate::import::ImportRequest,
        import_id: &str,
        cancel_flag: Arc<AtomicBool>,
        on_progress: Box<dyn Fn(u64, u64, u64, u64, u64) + Send + Sync>,
    ) -> RiftResult<crate::import::ImportSummary> {
        use crate::import::{
            encode_pg_copy_csv_row, open_sql_stream, record_line_error, ImportErrorPolicy,
            ImportFormat, ImportLineError, ImportRecordStream, ImportStreamItem, ImportSummary,
            MappedImportRow, DEFAULT_BATCH_SIZE,
        };

        let started = Instant::now();
        let batch_size = request.batch_size.unwrap_or(DEFAULT_BATCH_SIZE).clamp(1, 10_000);
        let mut client = self.get_client().await?;
        let tx = client.transaction().await.map_err(|e| {
            RiftError::QueryExecution(self.sanitize(&format!(
                "Failed starting PostgreSQL import transaction: {e}"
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
                    tx.batch_execute("SAVEPOINT rift_imp_sql").await.map_err(|e| {
                        RiftError::QueryExecution(self.sanitize(&e.to_string()))
                    })?;
                }
                match tx.batch_execute(&stmt.sql).await {
                    Ok(()) => {
                        if request.error_policy == ImportErrorPolicy::SkipFailed {
                            let _ = tx.batch_execute("RELEASE SAVEPOINT rift_imp_sql").await;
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
                        let _ = tx
                            .batch_execute("ROLLBACK TO SAVEPOINT rift_imp_sql")
                            .await;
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
                RiftError::QueryExecution(self.sanitize(&format!("PostgreSQL COMMIT failed: {e}")))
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

        let (schema, table) = ddl::parse_pg_table_id(&request.target_object)?;
        let mut stream = ImportRecordStream::open(request)?;
        let total_bytes = stream.total_bytes;
        let col_list = stream
            .target_columns()
            .iter()
            .map(|c| ddl::quote_pg_ident(c))
            .collect::<Vec<_>>()
            .join(", ");
        let copy_sql = format!(
            "COPY {}.{} ({}) FROM STDIN WITH (FORMAT csv)",
            ddl::quote_pg_ident(&schema),
            ddl::quote_pg_ident(&table),
            col_list
        );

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

            if request.error_policy == ImportErrorPolicy::SkipFailed {
                tx.batch_execute("SAVEPOINT rift_imp_b").await.map_err(|e| {
                    RiftError::QueryExecution(self.sanitize(&e.to_string()))
                })?;
            }

            let batch_res: Result<u64, tokio_postgres::Error> = async {
                let mut sink = pin!(tx.copy_in(&copy_sql).await?);
                let mut chunk = String::new();
                for row in &batch {
                    chunk.push_str(&encode_pg_copy_csv_row(&row.values));
                    if chunk.len() >= 64 * 1024 {
                        sink.send(Bytes::from(std::mem::take(&mut chunk))).await?;
                    }
                }
                if !chunk.is_empty() {
                    sink.send(Bytes::from(chunk)).await?;
                }
                sink.finish().await
            }
            .await;

            match batch_res {
                Ok(inserted) => {
                    if request.error_policy == ImportErrorPolicy::SkipFailed {
                        let _ = tx.batch_execute("RELEASE SAVEPOINT rift_imp_b").await;
                    }
                    rows_inserted += inserted;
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

                    let _ = tx.batch_execute("ROLLBACK TO SAVEPOINT rift_imp_b").await;
                    for row in &batch {
                        if cancel_flag.load(Ordering::Relaxed) {
                            drop(tx);
                            return Err(RiftError::QueryCancelled(
                                "Bulk import cancelled by user.".to_string(),
                            ));
                        }
                        tx.batch_execute("SAVEPOINT rift_imp_r").await.map_err(|e| {
                            RiftError::QueryExecution(self.sanitize(&e.to_string()))
                        })?;
                        let row_csv = encode_pg_copy_csv_row(&row.values);
                        let single_res: Result<u64, tokio_postgres::Error> = async {
                            let mut sink = pin!(tx.copy_in(&copy_sql).await?);
                            sink.send(Bytes::from(row_csv)).await?;
                            sink.finish().await
                        }
                        .await;
                        match single_res {
                            Ok(n) => {
                                let _ = tx.batch_execute("RELEASE SAVEPOINT rift_imp_r").await;
                                rows_inserted += n;
                            }
                            Err(row_err) => {
                                let _ = tx.batch_execute("ROLLBACK TO SAVEPOINT rift_imp_r").await;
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
            RiftError::QueryExecution(self.sanitize(&format!("PostgreSQL COMMIT failed: {e}")))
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
        use crate::monitor::{
            compute_cache_hit_ratio, MonitorActivityEntry, MonitorConnectionsSummary,
            MonitorDatabaseMetric, MonitorHealthStatus, MonitorLockEntry, MonitorMemoryMetrics,
            MonitorReplicationInfo, MonitorSnapshot, MonitorThroughputMetrics,
        };
        use crate::models::utc_now_rfc3339;

        let started = Instant::now();
        let client = self.get_client().await?;

        let meta_row = client
            .query_one(
                "SELECT version(),
                        EXTRACT(EPOCH FROM (now() - pg_postmaster_start_time()))::bigint,
                        pg_is_in_recovery(),
                        current_setting('max_connections')",
                &[],
            )
            .await
            .map_err(|e| RiftError::QueryExecution(self.sanitize(&e.to_string())))?;

        let server_version: String = meta_row.get(0);
        let uptime_seconds = meta_row
            .try_get::<_, i64>(1)
            .ok()
            .and_then(|v| u64::try_from(v).ok());
        let is_replica = meta_row.try_get::<_, bool>(2).unwrap_or(false);
        let max_connections = meta_row
            .try_get::<_, String>(3)
            .ok()
            .and_then(|s| s.trim().parse::<u64>().ok());
        let latency_ms = started.elapsed().as_millis() as u64;

        let mut warnings = Vec::new();

        // Connection counts summary
        let conn_counts = client
            .query_one(
                "SELECT COUNT(*)::bigint,
                        COUNT(*) FILTER (WHERE state = 'active')::bigint,
                        COUNT(*) FILTER (WHERE state LIKE 'idle%')::bigint,
                        COUNT(*) FILTER (WHERE wait_event IS NOT NULL AND state = 'active')::bigint
                 FROM pg_stat_activity",
                &[],
            )
            .await;

        let connections = match conn_counts {
            Ok(row) => {
                let total = row
                    .try_get::<_, i64>(0)
                    .ok()
                    .and_then(|v| u64::try_from(v).ok())
                    .unwrap_or(0);
                let active = row
                    .try_get::<_, i64>(1)
                    .ok()
                    .and_then(|v| u64::try_from(v).ok())
                    .unwrap_or(0);
                let idle = row
                    .try_get::<_, i64>(2)
                    .ok()
                    .and_then(|v| u64::try_from(v).ok());
                let waiting = row
                    .try_get::<_, i64>(3)
                    .ok()
                    .and_then(|v| u64::try_from(v).ok());
                MonitorConnectionsSummary {
                    active,
                    total,
                    max: max_connections,
                    idle,
                    waiting,
                }
            }
            Err(e) => {
                warnings.push(format!(
                    "Could not inspect pg_stat_activity summary: {}",
                    self.sanitize(&e.to_string())
                ));
                MonitorConnectionsSummary {
                    max: max_connections,
                    ..Default::default()
                }
            }
        };

        // Per-database stats + sizes
        let mut size_by_db: HashMap<String, Option<u64>> = HashMap::new();
        match client
            .query(
                "SELECT datname,
                        CASE WHEN has_database_privilege(datname, 'CONNECT')
                             THEN pg_database_size(datname)::bigint
                             ELSE NULL
                        END
                 FROM pg_database
                 ORDER BY datname ASC",
                &[],
            )
            .await
        {
            Ok(rows) => {
                for row in rows {
                    let name: String = row.get(0);
                    let size = row
                        .try_get::<_, Option<i64>>(1)
                        .ok()
                        .flatten()
                        .and_then(|v| u64::try_from(v).ok());
                    size_by_db.insert(name, size);
                }
            }
            Err(e) => {
                warnings.push(format!(
                    "Could not query pg_database sizes: {}",
                    self.sanitize(&e.to_string())
                ));
            }
        }

        let mut databases = Vec::new();
        let mut available_databases: Vec<String> = size_by_db.keys().cloned().collect();
        let mut total_commits: u64 = 0;
        let mut total_rollbacks: u64 = 0;
        let mut total_blks_hit: u64 = 0;
        let mut total_blks_read: u64 = 0;
        let mut total_deadlocks: u64 = 0;

        match client
            .query(
                "SELECT datname,
                        COALESCE(xact_commit, 0)::bigint,
                        COALESCE(xact_rollback, 0)::bigint,
                        COALESCE(blks_hit, 0)::bigint,
                        COALESCE(blks_read, 0)::bigint,
                        COALESCE(deadlocks, 0)::bigint,
                        COALESCE(numbackends, 0)::bigint
                 FROM pg_stat_database
                 WHERE datname IS NOT NULL
                 ORDER BY datname ASC",
                &[],
            )
            .await
        {
            Ok(rows) => {
                for row in rows {
                    let name: String = row.get(0);
                    let commits = u64::try_from(row.try_get::<_, i64>(1).unwrap_or(0)).unwrap_or(0);
                    let rollbacks =
                        u64::try_from(row.try_get::<_, i64>(2).unwrap_or(0)).unwrap_or(0);
                    let hits = u64::try_from(row.try_get::<_, i64>(3).unwrap_or(0)).unwrap_or(0);
                    let reads = u64::try_from(row.try_get::<_, i64>(4).unwrap_or(0)).unwrap_or(0);
                    let deadlocks =
                        u64::try_from(row.try_get::<_, i64>(5).unwrap_or(0)).unwrap_or(0);
                    let backends =
                        u64::try_from(row.try_get::<_, i64>(6).unwrap_or(0)).ok();

                    total_commits = total_commits.saturating_add(commits);
                    total_rollbacks = total_rollbacks.saturating_add(rollbacks);
                    total_blks_hit = total_blks_hit.saturating_add(hits);
                    total_blks_read = total_blks_read.saturating_add(reads);
                    total_deadlocks = total_deadlocks.saturating_add(deadlocks);

                    if !available_databases.contains(&name) {
                        available_databases.push(name.clone());
                    }

                    let hit_str = compute_cache_hit_ratio(hits, reads)
                        .map(|r| format!("hit {r:.1}%"))
                        .unwrap_or_else(|| "hit n/a".to_string());

                    databases.push(MonitorDatabaseMetric {
                        size_bytes: size_by_db.get(&name).copied().flatten(),
                        active_connections: backends,
                        object_count: None,
                        extra: Some(format!(
                            "{commits} commits · {rollbacks} rollbacks · {hit_str}"
                        )),
                        name,
                    });
                }
            }
            Err(e) => {
                warnings.push(format!(
                    "Could not query pg_stat_database: {}",
                    self.sanitize(&e.to_string())
                ));
            }
        }

        // Active & idle sessions
        let activities = match client
            .query(
                "SELECT pid::text,
                        usename,
                        datname,
                        host(client_addr),
                        COALESCE(state, 'active'),
                        (EXTRACT(EPOCH FROM (now() - COALESCE(query_start, state_change, backend_start))) * 1000)::bigint,
                        wait_event,
                        LEFT(COALESCE(query, ''), 2000)
                 FROM pg_stat_activity
                 WHERE pid <> pg_backend_pid()
                 ORDER BY (state = 'active') DESC,
                          EXTRACT(EPOCH FROM (now() - COALESCE(query_start, state_change, backend_start))) DESC NULLS LAST
                 LIMIT 200",
                &[],
            )
            .await
        {
            Ok(rows) => rows
                .into_iter()
                .map(|row| {
                    let id: String = row.get(0);
                    let user: Option<String> = row.try_get(1).ok();
                    let database: Option<String> = row.try_get(2).ok();
                    let client_addr: Option<String> = row.try_get(3).ok();
                    let state: String = row.get(4);
                    let duration_ms = row
                        .try_get::<_, Option<i64>>(5)
                        .ok()
                        .flatten()
                        .and_then(|v| u64::try_from(v).ok());
                    let wait_event: Option<String> = row.try_get(6).ok();
                    let command: String = row.get(7);
                    MonitorActivityEntry {
                        id,
                        user,
                        database,
                        client_addr,
                        state,
                        duration_ms,
                        wait_event,
                        command,
                        cancellable: true,
                        terminable: true,
                    }
                })
                .collect(),
            Err(e) => {
                warnings.push(format!(
                    "Could not query pg_stat_activity: {}",
                    self.sanitize(&e.to_string())
                ));
                Vec::new()
            }
        };

        // Waiting locks
        let locks = match client
            .query(
                "SELECT l.pid::text,
                        NULLIF(array_to_string(pg_blocking_pids(l.pid), ', '), ''),
                        d.datname,
                        COALESCE(c.relname, l.locktype),
                        l.mode,
                        (EXTRACT(EPOCH FROM (now() - COALESCE(a.query_start, a.state_change))) * 1000)::bigint
                 FROM pg_locks l
                 LEFT JOIN pg_database d ON d.oid = l.database
                 LEFT JOIN pg_class c ON c.oid = l.relation
                 LEFT JOIN pg_stat_activity a ON a.pid = l.pid
                 WHERE NOT l.granted
                 ORDER BY 6 DESC NULLS LAST
                 LIMIT 50",
                &[],
            )
            .await
        {
            Ok(rows) => rows
                .into_iter()
                .map(|row| MonitorLockEntry {
                    blocked_pid: row.get(0),
                    blocking_pid: row.try_get(1).ok(),
                    database: row.try_get(2).ok(),
                    relation: row.try_get(3).ok(),
                    mode: row.get(4),
                    wait_duration_ms: row
                        .try_get::<_, Option<i64>>(5)
                        .ok()
                        .flatten()
                        .and_then(|v| u64::try_from(v).ok()),
                })
                .collect(),
            Err(e) => {
                warnings.push(format!(
                    "Could not inspect pg_locks: {}",
                    self.sanitize(&e.to_string())
                ));
                Vec::new()
            }
        };

        // Replication info
        let replication = if is_replica {
            Some(MonitorReplicationInfo {
                role: "replica".to_string(),
                replica_count: None,
                lag_seconds: None,
                details: Some("Server is in recovery (standby)".to_string()),
            })
        } else {
            match client
                .query_one(
                    "SELECT COUNT(*)::bigint,
                            MAX(EXTRACT(EPOCH FROM replay_lag))::double precision
                     FROM pg_stat_replication",
                    &[],
                )
                .await
            {
                Ok(row) => {
                    let count = u64::try_from(row.try_get::<_, i64>(0).unwrap_or(0)).ok();
                    let lag = row.try_get::<_, Option<f64>>(1).ok().flatten();
                    Some(MonitorReplicationInfo {
                        role: "primary".to_string(),
                        replica_count: count,
                        lag_seconds: lag,
                        details: count.map(|c| {
                            if c == 0 {
                                "Standalone primary (0 replicas)".to_string()
                            } else {
                                format!("{c} connected replica(s)")
                            }
                        }),
                    })
                }
                Err(_) => Some(MonitorReplicationInfo {
                    role: "primary".to_string(),
                    replica_count: None,
                    lag_seconds: None,
                    details: None,
                }),
            }
        };

        let cache_hit_ratio = compute_cache_hit_ratio(total_blks_hit, total_blks_read);
        let high_conn_usage = max_connections
            .is_some_and(|max| max > 0 && (connections.total as f64 / max as f64) > 0.9);
        let status = if high_conn_usage
            || !locks.is_empty()
            || cache_hit_ratio.is_some_and(|r| r < 80.0)
        {
            MonitorHealthStatus::Degraded
        } else {
            MonitorHealthStatus::Online
        };

        Ok(MonitorSnapshot {
            connection_id: connection_id.to_string(),
            engine: EngineKind::Postgres,
            collected_at: utc_now_rfc3339(),
            status,
            latency_ms,
            server_version,
            uptime_seconds,
            tls_active: self.profile.tls.mode != TlsMode::Disable,
            ssh_tunnel_active: self.profile.ssh.enabled,
            connections,
            memory: MonitorMemoryMetrics {
                used_bytes: None,
                max_bytes: None,
                rss_bytes: None,
                cache_hit_ratio,
                fragmentation_ratio: None,
                evicted_keys: None,
                label: Some("Shared Buffers Hit Ratio".to_string()),
            },
            throughput: MonitorThroughputMetrics {
                total_commands_or_queries: Some(total_commits.saturating_add(total_rollbacks)),
                instantaneous_ops_per_sec: None,
                commits: Some(total_commits),
                rollbacks: Some(total_rollbacks),
                slow_queries: None,
                deadlocks: Some(total_deadlocks),
                bytes_in: None,
                bytes_out: None,
            },
            replication,
            available_databases,
            excluded_databases: Vec::new(),
            databases,
            activities,
            locks,
            warnings,
        })
    }

    async fn terminate_activity(
        &self,
        activity_id: &str,
        mode: crate::monitor::MonitorTerminateMode,
    ) -> RiftResult<crate::monitor::MonitorTerminateResponse> {
        let pid = activity_id
            .trim()
            .parse::<i32>()
            .map_err(|_| RiftError::Validation(format!("Invalid PostgreSQL PID '{activity_id}'.")))?;
        let client = self.get_client().await?;
        let sql = match mode {
            crate::monitor::MonitorTerminateMode::Cancel => "SELECT pg_cancel_backend($1)",
            crate::monitor::MonitorTerminateMode::Terminate => "SELECT pg_terminate_backend($1)",
        };
        let row = client
            .query_one(sql, &[&pid])
            .await
            .map_err(|e| RiftError::QueryExecution(self.sanitize(&e.to_string())))?;
        let succeeded: bool = row.try_get(0).unwrap_or(false);
        let action_word = match mode {
            crate::monitor::MonitorTerminateMode::Cancel => "cancel",
            crate::monitor::MonitorTerminateMode::Terminate => "terminate",
        };
        Ok(crate::monitor::MonitorTerminateResponse {
            connection_id: self.profile.id.clone(),
            activity_id: pid.to_string(),
            mode,
            succeeded,
            message: if succeeded {
                format!("Sent {action_word} signal to PostgreSQL PID {pid}.")
            } else {
                format!("PostgreSQL could not {action_word} PID {pid} (already exited or insufficient privileges).")
            },
        })
    }

    async fn close(&self) -> RiftResult<()> {
        self.pool.close();
        Ok(())
    }
}

async fn execute_pg_single_statement(
    client: &deadpool_postgres::Client,
    stmt_sql: &str,
    statement_index: usize,
    max_rows: usize,
) -> Result<QueryResult, tokio_postgres::Error> {
    if let Ok(prepared) = client.prepare(stmt_sql).await {
        if !prepared.columns().is_empty() {
            let pg_rows = client.query(&prepared, &[]).await?;
            let total = pg_rows.len();
            let truncated = total > max_rows;
            let rows = pg_rows
                .iter()
                .take(max_rows)
                .map(types::pg_binary_row_to_cells)
                .collect();
            let columns = prepared
                .columns()
                .iter()
                .map(|c| ColumnMeta {
                    name: c.name().to_string(),
                    data_type: c.type_().name().to_string(),
                    nullable: true,
                    is_primary_key: false,
                    is_foreign_key: false,
                    default_value: None,
                })
                .collect();
            return Ok(QueryResult {
                statement_index,
                columns,
                rows,
                affected_rows: None,
                duration_ms: 0,
                truncated,
                notices: Vec::new(),
            });
        }
        let affected = client.execute(&prepared, &[]).await?;
        return Ok(QueryResult {
            statement_index,
            columns: Vec::new(),
            rows: Vec::new(),
            affected_rows: Some(affected),
            duration_ms: 0,
            truncated: false,
            notices: Vec::new(),
        });
    }

    let mut batch = execute_pg_simple_batch(client, stmt_sql, max_rows, Instant::now()).await?;
    let mut first = batch.pop().unwrap_or(QueryResult {
        statement_index,
        columns: Vec::new(),
        rows: Vec::new(),
        affected_rows: Some(0),
        duration_ms: 0,
        truncated: false,
        notices: Vec::new(),
    });
    first.statement_index = statement_index;
    Ok(first)
}

async fn execute_pg_simple_batch(
    client: &deadpool_postgres::Client,
    query: &str,
    max_rows: usize,
    started: Instant,
) -> Result<Vec<QueryResult>, tokio_postgres::Error> {
    let messages = client.simple_query(query).await?;
    let mut results = Vec::new();
    let mut current_cols: Vec<ColumnMeta> = Vec::new();
    let mut current_rows: Vec<Vec<crate::models::CellValue>> = Vec::new();
    let mut truncated = false;

    for msg in messages {
        match msg {
            SimpleQueryMessage::RowDescription(cols) => {
                current_cols = cols
                    .iter()
                    .map(|c| ColumnMeta {
                        name: c.name().to_string(),
                        data_type: "text".to_string(),
                        nullable: true,
                        is_primary_key: false,
                        is_foreign_key: false,
                        default_value: None,
                    })
                    .collect();
                current_rows.clear();
                truncated = false;
            }
            SimpleQueryMessage::Row(row) => {
                if current_cols.is_empty() {
                    current_cols = row
                        .columns()
                        .iter()
                        .map(|c| ColumnMeta {
                            name: c.name().to_string(),
                            data_type: "text".to_string(),
                            nullable: true,
                            is_primary_key: false,
                            is_foreign_key: false,
                            default_value: None,
                        })
                        .collect();
                }
                if current_rows.len() < max_rows {
                    let cells = (0..row.len())
                        .map(|i| {
                            types::pg_text_to_cell_value(
                                &tokio_postgres::types::Type::TEXT,
                                row.get(i),
                            )
                        })
                        .collect();
                    current_rows.push(cells);
                } else {
                    truncated = true;
                }
            }
            SimpleQueryMessage::CommandComplete(affected) => {
                results.push(QueryResult {
                    statement_index: results.len(),
                    columns: std::mem::take(&mut current_cols),
                    rows: std::mem::take(&mut current_rows),
                    affected_rows: Some(affected),
                    duration_ms: started.elapsed().as_millis() as u64,
                    truncated,
                    notices: Vec::new(),
                });
                truncated = false;
            }
            _ => {}
        }
    }

    if !current_cols.is_empty() || !current_rows.is_empty() {
        results.push(QueryResult {
            statement_index: results.len(),
            columns: current_cols,
            rows: current_rows,
            affected_rows: None,
            duration_ms: started.elapsed().as_millis() as u64,
            truncated,
            notices: Vec::new(),
        });
    }

    Ok(results)
}

async fn fetch_pg_columns(
    client: &deadpool_postgres::Client,
    schema: &str,
    table: &str,
) -> Result<Vec<ColumnMeta>, tokio_postgres::Error> {
    let rows = client
        .query(
            "SELECT
                a.attname,
                format_type(a.atttypid, a.atttypmod),
                NOT a.attnotnull,
                pg_get_expr(d.adbin, d.adrelid),
                EXISTS (
                    SELECT 1 FROM pg_index i
                    WHERE i.indrelid = c.oid
                      AND i.indisprimary
                      AND a.attnum = ANY(i.indkey)
                ) AS is_pk,
                EXISTS (
                    SELECT 1 FROM pg_constraint fk
                    WHERE fk.conrelid = c.oid
                      AND fk.contype = 'f'
                      AND a.attnum = ANY(fk.conkey)
                ) AS is_fk
             FROM pg_attribute a
             JOIN pg_class c ON c.oid = a.attrelid
             JOIN pg_namespace n ON n.oid = c.relnamespace
             LEFT JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
             WHERE n.nspname = $1
               AND c.relname = $2
               AND a.attnum > 0
               AND NOT a.attisdropped
             ORDER BY a.attnum ASC",
            &[&schema, &table],
        )
        .await?;

    Ok(rows
        .into_iter()
        .map(|r| ColumnMeta {
            name: r.get(0),
            data_type: r.get(1),
            nullable: r.get(2),
            default_value: r.get(3),
            is_primary_key: r.get(4),
            is_foreign_key: r.get(5),
        })
        .collect())
}

async fn fetch_pg_indexes(
    client: &deadpool_postgres::Client,
    schema: &str,
    table: &str,
) -> Result<Vec<IndexMeta>, tokio_postgres::Error> {
    let rows = client
        .query(
            "SELECT
                ic.relname AS index_name,
                ix.indisunique,
                ix.indisprimary,
                am.amname,
                ARRAY(
                    SELECT a.attname
                    FROM unnest(ix.indkey) WITH ORDINALITY AS k(attnum, ord)
                    JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum = k.attnum
                    ORDER BY k.ord
                ) AS columns
             FROM pg_index ix
             JOIN pg_class c ON c.oid = ix.indrelid
             JOIN pg_namespace n ON n.oid = c.relnamespace
             JOIN pg_class ic ON ic.oid = ix.indexrelid
             JOIN pg_am am ON am.oid = ic.relam
             WHERE n.nspname = $1 AND c.relname = $2
             ORDER BY ix.indisprimary DESC, ic.relname ASC",
            &[&schema, &table],
        )
        .await?;

    Ok(rows
        .into_iter()
        .map(|r| IndexMeta {
            name: r.get(0),
            unique: r.get(1),
            is_primary: r.get(2),
            method: r.get(3),
            columns: r.get(4),
        })
        .collect())
}

async fn fetch_pg_foreign_keys(
    client: &deadpool_postgres::Client,
    schema: &str,
    table: &str,
) -> Result<Vec<ForeignKeyMeta>, tokio_postgres::Error> {
    let rows = client
        .query(
            "SELECT
                con.conname,
                rn.nspname || '.' || rc.relname AS ref_table,
                con.confdeltype::text,
                con.confupdtype::text,
                ARRAY(
                    SELECT a.attname
                    FROM unnest(con.conkey) WITH ORDINALITY AS k(attnum, ord)
                    JOIN pg_attribute a ON a.attrelid = con.conrelid AND a.attnum = k.attnum
                    ORDER BY k.ord
                ) AS cols,
                ARRAY(
                    SELECT a.attname
                    FROM unnest(con.confkey) WITH ORDINALITY AS k(attnum, ord)
                    JOIN pg_attribute a ON a.attrelid = con.confrelid AND a.attnum = k.attnum
                    ORDER BY k.ord
                ) AS ref_cols
             FROM pg_constraint con
             JOIN pg_class c ON c.oid = con.conrelid
             JOIN pg_namespace n ON n.oid = c.relnamespace
             JOIN pg_class rc ON rc.oid = con.confrelid
             JOIN pg_namespace rn ON rn.oid = rc.relnamespace
             WHERE con.contype = 'f' AND n.nspname = $1 AND c.relname = $2
             ORDER BY con.conname ASC",
            &[&schema, &table],
        )
        .await?;

    let map_fk_action = |code: &str| -> Option<String> {
        match code {
            "a" => None,
            "r" => Some("RESTRICT".to_string()),
            "c" => Some("CASCADE".to_string()),
            "n" => Some("SET NULL".to_string()),
            "d" => Some("SET DEFAULT".to_string()),
            _ => None,
        }
    };

    let mut out = Vec::with_capacity(rows.len());
    let mut seen: HashMap<String, usize> = HashMap::new();
    for r in rows {
        let name: String = r.get(0);
        if seen.contains_key(&name) {
            continue;
        }
        seen.insert(name.clone(), out.len());
        let del_code: String = r.get(2);
        let upd_code: String = r.get(3);
        out.push(ForeignKeyMeta {
            name,
            referenced_table: r.get(1),
            on_delete: map_fk_action(&del_code),
            on_update: map_fk_action(&upd_code),
            columns: r.get(4),
            referenced_columns: r.get(5),
        });
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::models::{CellValue, EnvironmentTag, SortDirection, SshConfig, TlsConfig};
    use tokio_postgres::types::Type;

    #[test]
    fn quote_pg_ident_and_parse_table_id_handle_edge_cases() {
        assert_eq!(ddl::quote_pg_ident("users"), "\"users\"");
        assert_eq!(ddl::quote_pg_ident("My\"Table"), "\"My\"\"Table\"");
        assert_eq!(
            ddl::quote_pg_ident("bad; DROP TABLE x;--"),
            "\"bad; DROP TABLE x;--\""
        );

        assert_eq!(
            ddl::parse_pg_table_id("table:analytics.daily_events").expect("parse"),
            ("analytics".to_string(), "daily_events".to_string())
        );
        assert_eq!(
            ddl::parse_pg_table_id("users").expect("default public"),
            ("public".to_string(), "users".to_string())
        );
        assert!(ddl::parse_pg_table_id("").is_err());
        assert!(ddl::parse_pg_table_id("public.").is_err());
    }

    #[test]
    fn decode_pg_numeric_binary_is_exact_and_lossless() {
        // 0.00
        let zero = [0u8, 0, 0, 0, 0, 0, 0, 2];
        assert_eq!(types::decode_pg_numeric_binary(&zero).expect("zero"), "0.00");

        // 12345678901234567890.000000123456 (weight=4, dscale=12, digits=[1234, 5678, 9012, 3456, 7890, 0, 12, 3456])
        let mut buf = Vec::new();
        buf.extend_from_slice(&8u16.to_be_bytes()); // ndigits
        buf.extend_from_slice(&4i16.to_be_bytes()); // weight
        buf.extend_from_slice(&0x0000u16.to_be_bytes()); // positive
        buf.extend_from_slice(&12u16.to_be_bytes()); // dscale
        for d in [1234u16, 5678, 9012, 3456, 7890, 0, 12, 3456] {
            buf.extend_from_slice(&d.to_be_bytes());
        }
        assert_eq!(
            types::decode_pg_numeric_binary(&buf).expect("big decimal"),
            "12345678901234567890.000000123456"
        );

        // -0.00000042 (weight=-2 -> 1 leading zero group, dscale=8, digit=42)
        let mut neg_frac = Vec::new();
        neg_frac.extend_from_slice(&1u16.to_be_bytes());
        neg_frac.extend_from_slice(&(-2i16).to_be_bytes());
        neg_frac.extend_from_slice(&0x4000u16.to_be_bytes());
        neg_frac.extend_from_slice(&8u16.to_be_bytes());
        neg_frac.extend_from_slice(&42u16.to_be_bytes());
        assert_eq!(
            types::decode_pg_numeric_binary(&neg_frac).expect("neg frac"),
            "-0.00000042"
        );

        // -0.0042 properly has weight=-1, dscale=4, digit=42 -> 0.0042 -> -0.0042
        let mut neg_frac2 = Vec::new();
        neg_frac2.extend_from_slice(&1u16.to_be_bytes());
        neg_frac2.extend_from_slice(&(-1i16).to_be_bytes());
        neg_frac2.extend_from_slice(&0x4000u16.to_be_bytes());
        neg_frac2.extend_from_slice(&4u16.to_be_bytes());
        neg_frac2.extend_from_slice(&42u16.to_be_bytes());
        assert_eq!(
            types::decode_pg_numeric_binary(&neg_frac2).expect("neg frac2"),
            "-0.0042"
        );

        let nan = [0u8, 0, 0, 0, 0xC0, 0x00, 0, 0];
        assert_eq!(types::decode_pg_numeric_binary(&nan).expect("nan"), "NaN");

        assert!(types::decode_pg_numeric_binary(&[1, 2, 3]).is_err());
    }

    #[test]
    fn pg_text_to_cell_value_maps_types_without_precision_loss() {
        assert_eq!(
            types::pg_text_to_cell_value(&Type::INT8, Some("9007199254740993")),
            CellValue::Int64("9007199254740993".to_string())
        );
        assert_eq!(
            types::pg_text_to_cell_value(&Type::NUMERIC, Some("12345678901234567890.000000123456")),
            CellValue::Decimal("12345678901234567890.000000123456".to_string())
        );
        assert_eq!(
            types::pg_text_to_cell_value(&Type::BOOL, Some("t")),
            CellValue::Bool(true)
        );
        assert_eq!(
            types::pg_text_to_cell_value(&Type::UUID, Some("550e8400-e29b-41d4-a716-446655440000")),
            CellValue::Uuid("550e8400-e29b-41d4-a716-446655440000".to_string())
        );
        assert_eq!(
            types::pg_text_to_cell_value(&Type::JSONB, Some("{\"a\":1}")),
            CellValue::Json("{\"a\":1}".to_string())
        );
        assert_eq!(
            types::pg_text_to_cell_value(&Type::BYTEA, Some("\\xdeadbeef01")),
            CellValue::Bytes {
                preview: "0xdeadbeef01".to_string(),
                byte_len: 5
            }
        );
        assert_eq!(
            types::pg_text_to_cell_value(&Type::TEXT, None),
            CellValue::Null
        );
    }

    #[test]
    fn ddl_and_pagination_sql_builders_are_safe_and_complete() {
        let page_sql = ddl::build_pg_page_sql(
            "public",
            "Order Items",
            Some("created_at"),
            Some(SortDirection::Desc),
            2,
            500,
        );
        assert_eq!(
            page_sql,
            "SELECT * FROM \"public\".\"Order Items\" ORDER BY \"created_at\" DESC LIMIT 501 OFFSET 1000"
        );

        let ddl = ddl::build_postgres_ddl(
            "public",
            "orders",
            &[
                ColumnMeta {
                    name: "id".to_string(),
                    data_type: "bigint".to_string(),
                    nullable: false,
                    is_primary_key: true,
                    is_foreign_key: false,
                    default_value: None,
                },
                ColumnMeta {
                    name: "user_id".to_string(),
                    data_type: "bigint".to_string(),
                    nullable: false,
                    is_primary_key: false,
                    is_foreign_key: true,
                    default_value: None,
                },
            ],
            &[
                IndexMeta {
                    name: "orders_pkey".to_string(),
                    columns: vec!["id".to_string()],
                    unique: true,
                    is_primary: true,
                    method: Some("btree".to_string()),
                },
                IndexMeta {
                    name: "idx_orders_user_id".to_string(),
                    columns: vec!["user_id".to_string()],
                    unique: false,
                    is_primary: false,
                    method: Some("btree".to_string()),
                },
            ],
            &[ForeignKeyMeta {
                name: "fk_orders_user".to_string(),
                columns: vec!["user_id".to_string()],
                referenced_table: "public.users".to_string(),
                referenced_columns: vec!["id".to_string()],
                on_delete: Some("CASCADE".to_string()),
                on_update: None,
            }],
        );

        assert!(ddl.contains("CREATE TABLE \"public\".\"orders\""));
        assert!(ddl.contains("PRIMARY KEY (\"id\")"));
        assert!(ddl.contains("CONSTRAINT \"fk_orders_user\" FOREIGN KEY (\"user_id\") REFERENCES \"public\".\"users\" (\"id\") ON DELETE CASCADE"));
        assert!(ddl.contains("CREATE INDEX \"idx_orders_user_id\" ON \"public\".\"orders\" (\"user_id\");"));
        assert!(!ddl.contains("CREATE UNIQUE INDEX \"orders_pkey\""));
    }

    #[tokio::test]
    #[ignore = "Requires docker-compose.dev.yml postgres running and RIFTDB_INTEGRATION=1"]
    async fn postgres_integration_smoke() {
        if std::env::var("RIFTDB_INTEGRATION").ok().as_deref() != Some("1") {
            return;
        }
        let profile = ConnectionProfile {
            id: "int-pg".to_string(),
            workspace_id: "ws-int".to_string(),
            folder_id: None,
            name: "int-pg".to_string(),
            engine: EngineKind::Postgres,
            environment: EnvironmentTag::Local,
            host: "127.0.0.1".to_string(),
            port: 15432,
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
            db_password: Some(secrecy::SecretString::from("riftdb_dev_password")),
            ..Default::default()
        };
        let driver = PostgresDriver::connect(profile, Some(secrets))
            .await
            .expect("connect to integration postgres");
        let info = driver.test_connection().await.expect("test connection");
        assert!(info.server_version.contains("PostgreSQL"));
    }
}
