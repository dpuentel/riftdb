pub mod cancellation;
pub mod mongo;
pub mod mysql;
pub mod postgres;
pub mod redis;

use std::collections::HashMap;
use std::future::Future;
use std::pin::Pin;
use std::sync::{Arc, RwLock as StdRwLock};

use async_trait::async_trait;
use tokio::sync::RwLock;

use crate::error::{RiftError, RiftResult};
use crate::models::{
    ConnectionProfile, EngineKind, ExplainPlanResponse, ExplainRequest, QueryExecutionRequest,
    QueryExecutionResponse, QueryResult, RedisKeyInspection, RedisScanRequest, RedisScanResponse,
    SchemaNode, ServerInfo, StagingOperation, TablePageRequest, TableStructure,
};
use crate::safety;
use crate::secrets::SecretBundle;

pub use cancellation::{AsyncCancelFn, CancellationRegistry, QueryCancellationGuard};

pub fn is_transport_closed_error(err: &RiftError) -> bool {
    let msg = err.to_string().to_ascii_lowercase();
    [
        "connection closed",
        "broken pipe",
        "unexpected eof",
        "connection reset",
        "channel closed",
        "input/output error",
    ]
    .iter()
    .any(|needle| msg.contains(needle))
}

#[derive(Clone)]
pub struct ExecutionContext {
    pub query_id: String,
    pub max_rows: usize,
    pub tab_id: Option<String>,
    pub cancellation: Arc<CancellationRegistry>,
}

#[async_trait]
pub trait EngineDriver: Send + Sync {
    fn engine(&self) -> EngineKind;
    async fn test_connection(&self) -> RiftResult<ServerInfo>;
    async fn list_databases(&self) -> RiftResult<Vec<SchemaNode>>;
    async fn list_schema_nodes(&self, parent_id: Option<&str>) -> RiftResult<Vec<SchemaNode>>;
    async fn describe_object(&self, object_id: &str) -> RiftResult<TableStructure>;
    async fn introspect_schema_graph(
        &self,
        _schema_name: Option<&str>,
    ) -> RiftResult<crate::schema_tools::SchemaGraph> {
        Err(RiftError::Unsupported(format!(
            "Schema introspection graph is not supported on {:?}.",
            self.engine()
        )))
    }
    async fn execute_query(
        &self,
        ctx: ExecutionContext,
        request: &QueryExecutionRequest,
    ) -> RiftResult<QueryExecutionResponse>;
    async fn explain_query(
        &self,
        _ctx: ExecutionContext,
        _request: &ExplainRequest,
    ) -> RiftResult<ExplainPlanResponse> {
        Err(RiftError::Unsupported(format!(
            "Visual EXPLAIN is not supported on {:?}.",
            self.engine()
        )))
    }
    async fn fetch_table_page(
        &self,
        ctx: ExecutionContext,
        request: &TablePageRequest,
    ) -> RiftResult<QueryResult>;
    async fn apply_staged_ops(&self, ops: &[StagingOperation]) -> RiftResult<u64>;
    async fn execute_bulk_import(
        &self,
        _request: &crate::import::ImportRequest,
        _import_id: &str,
        _cancel_flag: std::sync::Arc<std::sync::atomic::AtomicBool>,
        _on_progress: Box<dyn Fn(u64, u64, u64, u64, u64) + Send + Sync>,
    ) -> RiftResult<crate::import::ImportSummary> {
        Err(RiftError::Unsupported(format!(
            "Bulk data import is not supported on {:?}.",
            self.engine()
        )))
    }
    async fn redis_scan_keys(&self, _request: &RedisScanRequest) -> RiftResult<RedisScanResponse> {
        Err(RiftError::Unsupported(format!(
            "Redis SCAN is not supported on {:?}.",
            self.engine()
        )))
    }
    async fn redis_inspect_key(
        &self,
        _db: u8,
        _key: &str,
        _max_items: usize,
    ) -> RiftResult<RedisKeyInspection> {
        Err(RiftError::Unsupported(format!(
            "Redis key inspection is not supported on {:?}.",
            self.engine()
        )))
    }
    async fn collect_monitor_snapshot(
        &self,
        _connection_id: &str,
    ) -> RiftResult<crate::monitor::MonitorSnapshot> {
        Err(RiftError::Unsupported(format!(
            "Database monitoring is not supported on {:?}.",
            self.engine()
        )))
    }
    async fn terminate_activity(
        &self,
        _activity_id: &str,
        _mode: crate::monitor::MonitorTerminateMode,
    ) -> RiftResult<crate::monitor::MonitorTerminateResponse> {
        Err(RiftError::Unsupported(format!(
            "Session cancellation/termination is not supported on {:?}.",
            self.engine()
        )))
    }
    async fn close(&self) -> RiftResult<()>;
}

pub type DriverFactory = Arc<
    dyn Fn(
            ConnectionProfile,
            Option<SecretBundle>,
        ) -> Pin<Box<dyn Future<Output = RiftResult<Arc<dyn EngineDriver>>> + Send>>
        + Send
        + Sync,
>;

pub struct ConnectionManager {
    pools: RwLock<HashMap<String, Arc<dyn EngineDriver>>>,
    tab_sessions: RwLock<HashMap<(String, String), Arc<dyn EngineDriver>>>,
    cancellation: Arc<CancellationRegistry>,
    factories: StdRwLock<HashMap<EngineKind, DriverFactory>>,
}

impl Default for ConnectionManager {
    fn default() -> Self {
        Self::new()
    }
}

impl ConnectionManager {
    pub fn new() -> Self {
        Self {
            pools: RwLock::new(HashMap::new()),
            tab_sessions: RwLock::new(HashMap::new()),
            cancellation: CancellationRegistry::new(),
            factories: StdRwLock::new(HashMap::new()),
        }
    }

    pub fn with_default_drivers() -> Self {
        let manager = Self::new();
        manager.register_factory(EngineKind::Postgres, postgres::PostgresDriver::factory());
        manager.register_factory(EngineKind::Mysql, mysql::MysqlDriver::factory());
        manager.register_factory(EngineKind::Mariadb, mysql::MysqlDriver::factory());
        manager.register_factory(EngineKind::Mongo, mongo::MongoDriver::factory());
        manager.register_factory(EngineKind::Redis, redis::RedisDriver::factory());
        manager
    }

    pub fn register_factory(&self, engine: EngineKind, factory: DriverFactory) {
        if let Ok(mut guard) = self.factories.write() {
            guard.insert(engine, factory);
        }
    }

    pub fn has_factory(&self, engine: EngineKind) -> bool {
        self.factories
            .read()
            .map(|g| g.contains_key(&engine))
            .unwrap_or(false)
    }

    pub fn cancellation_registry(&self) -> Arc<CancellationRegistry> {
        Arc::clone(&self.cancellation)
    }

    pub async fn get_or_connect(
        &self,
        profile: &ConnectionProfile,
        secrets: Option<&SecretBundle>,
        tab_id: Option<&str>,
    ) -> RiftResult<Arc<dyn EngineDriver>> {
        if let Some(tid) = tab_id {
            let key = (profile.id.clone(), tid.to_string());
            if let Some(driver) = self.tab_sessions.read().await.get(&key).cloned() {
                return Ok(driver);
            }
            let driver = self.create_driver(profile, secrets).await?;
            self.tab_sessions
                .write()
                .await
                .insert(key, Arc::clone(&driver));
            return Ok(driver);
        }

        if let Some(driver) = self.pools.read().await.get(&profile.id).cloned() {
            return Ok(driver);
        }
        let driver = self.create_driver(profile, secrets).await?;
        self.pools
            .write()
            .await
            .insert(profile.id.clone(), Arc::clone(&driver));
        Ok(driver)
    }

    async fn create_driver(
        &self,
        profile: &ConnectionProfile,
        secrets: Option<&SecretBundle>,
    ) -> RiftResult<Arc<dyn EngineDriver>> {
        let factory = self
            .factories
            .read()
            .map_err(|_| RiftError::Internal("Driver factory lock poisoned".to_string()))?
            .get(&profile.engine)
            .cloned()
            .ok_or_else(|| {
                RiftError::Unsupported(format!(
                    "Engine driver for {:?} is not yet registered.",
                    profile.engine
                ))
            })?;
        factory(profile.clone(), secrets.cloned()).await
    }

    pub async fn disconnect(&self, connection_id: &str) -> RiftResult<()> {
        let pooled = self.pools.write().await.remove(connection_id);
        if let Some(driver) = pooled {
            driver.close().await?;
        }

        let mut sessions = self.tab_sessions.write().await;
        let keys: Vec<(String, String)> = sessions
            .keys()
            .filter(|(cid, _)| cid == connection_id)
            .cloned()
            .collect();
        for key in keys {
            if let Some(driver) = sessions.remove(&key) {
                let _ = driver.close().await;
            }
        }
        Ok(())
    }

    pub async fn disconnect_all(&self) -> RiftResult<()> {
        let pool_drivers: Vec<Arc<dyn EngineDriver>> = {
            let mut pools = self.pools.write().await;
            pools.drain().map(|(_, d)| d).collect()
        };
        for driver in pool_drivers {
            let _ = driver.close().await;
        }
        let session_drivers: Vec<Arc<dyn EngineDriver>> = {
            let mut sessions = self.tab_sessions.write().await;
            sessions.drain().map(|(_, d)| d).collect()
        };
        for driver in session_drivers {
            let _ = driver.close().await;
        }
        Ok(())
    }

    pub async fn release_tab_session(&self, tab_id: &str) -> RiftResult<()> {
        let mut sessions = self.tab_sessions.write().await;
        let keys: Vec<(String, String)> = sessions
            .keys()
            .filter(|(_, tid)| tid == tab_id)
            .cloned()
            .collect();
        for key in keys {
            if let Some(driver) = sessions.remove(&key) {
                let _ = driver.close().await;
            }
        }
        Ok(())
    }

    pub async fn execute_guarded_query(
        &self,
        profile: &ConnectionProfile,
        secrets: Option<&SecretBundle>,
        request: &QueryExecutionRequest,
        tab_id: Option<&str>,
    ) -> RiftResult<QueryExecutionResponse> {
        let assessment = safety::enforce_safety(
            profile,
            &request.query,
            request.confirmed_destructive_hash.as_deref(),
        )?;

        let driver = self.get_or_connect(profile, secrets, tab_id).await?;
        let query_id = request
            .query_id
            .clone()
            .filter(|q| !q.trim().is_empty())
            .unwrap_or_else(|| uuid::Uuid::new_v4().to_string());
        let ctx = ExecutionContext {
            query_id: query_id.clone(),
            max_rows: request.max_rows.unwrap_or(10_000),
            tab_id: tab_id.map(ToString::to_string),
            cancellation: Arc::clone(&self.cancellation),
        };

        let mut response = driver.execute_query(ctx, request).await?;
        response.safety = Some(assessment);
        Ok(response)
    }

    pub async fn explain_guarded_query(
        &self,
        profile: &ConnectionProfile,
        secrets: Option<&SecretBundle>,
        request: &ExplainRequest,
        tab_id: Option<&str>,
    ) -> RiftResult<ExplainPlanResponse> {
        let assessment = safety::enforce_explain_safety(
            profile,
            &request.query,
            request.analyze,
            request.confirmed_destructive_hash.as_deref(),
        )?;

        let driver = self.get_or_connect(profile, secrets, tab_id).await?;
        let query_id = request
            .query_id
            .clone()
            .filter(|q| !q.trim().is_empty())
            .unwrap_or_else(|| uuid::Uuid::new_v4().to_string());
        let ctx = ExecutionContext {
            query_id,
            max_rows: 1000,
            tab_id: tab_id.map(ToString::to_string),
            cancellation: Arc::clone(&self.cancellation),
        };

        let mut response = driver.explain_query(ctx, request).await?;
        response.safety = Some(assessment);
        Ok(response)
    }

    pub async fn cancel_query(&self, query_id: &str) -> RiftResult<bool> {
        self.cancellation.cancel(query_id).await
    }

    pub async fn introspect_schema_graph(
        &self,
        profile: &ConnectionProfile,
        secrets: Option<&SecretBundle>,
        schema_name: Option<&str>,
    ) -> RiftResult<crate::schema_tools::SchemaGraph> {
        if !matches!(
            profile.engine,
            EngineKind::Postgres | EngineKind::Mysql | EngineKind::Mariadb
        ) {
            return Err(RiftError::Unsupported(format!(
                "Schema Diff & ER diagrams are only supported for SQL connections (got {:?}).",
                profile.engine
            )));
        }

        let driver = self.get_or_connect(profile, secrets, None).await?;
        match driver.introspect_schema_graph(schema_name).await {
            Ok(graph) => Ok(graph),
            Err(err) if is_transport_closed_error(&err) => {
                let _ = self.disconnect(&profile.id).await;
                let fresh = self.get_or_connect(profile, secrets, None).await?;
                fresh.introspect_schema_graph(schema_name).await
            }
            Err(err) => Err(err),
        }
    }

    pub async fn collect_monitor_snapshot(
        &self,
        profile: &ConnectionProfile,
        secrets: Option<&SecretBundle>,
        excluded_databases: &[String],
    ) -> RiftResult<crate::monitor::MonitorSnapshot> {
        let driver = self.get_or_connect(profile, secrets, None).await?;
        let mut snapshot = match driver.collect_monitor_snapshot(&profile.id).await {
            Ok(snap) => snap,
            Err(err) if is_transport_closed_error(&err) => {
                let _ = self.disconnect(&profile.id).await;
                let fresh = self.get_or_connect(profile, secrets, None).await?;
                fresh.collect_monitor_snapshot(&profile.id).await?
            }
            Err(err) => return Err(err),
        };
        crate::monitor::filter_monitor_snapshot(&mut snapshot, excluded_databases);
        Ok(snapshot)
    }

    pub async fn terminate_activity(
        &self,
        profile: &ConnectionProfile,
        secrets: Option<&SecretBundle>,
        request: &crate::monitor::MonitorTerminateRequest,
    ) -> RiftResult<crate::monitor::MonitorTerminateResponse> {
        crate::monitor::enforce_monitor_terminate_safety(
            profile,
            &request.activity_id,
            request.mode,
            request.confirmed_destructive_hash.as_deref(),
        )?;
        let driver = self.get_or_connect(profile, secrets, None).await?;
        driver
            .terminate_activity(request.activity_id.trim(), request.mode)
            .await
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::models::{CellValue, ColumnMeta, EnvironmentTag, SshConfig, TlsConfig};
    use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};

    struct MockDriver {
        engine: EngineKind,
        exec_calls: Arc<AtomicUsize>,
        cancelled_flag: Arc<AtomicBool>,
    }

    #[async_trait]
    impl EngineDriver for MockDriver {
        fn engine(&self) -> EngineKind {
            self.engine
        }

        async fn test_connection(&self) -> RiftResult<ServerInfo> {
            Ok(ServerInfo {
                engine: self.engine,
                server_version: "Mock 1.0".to_string(),
                latency_ms: 1,
                tls_active: false,
                ssh_tunnel_active: false,
            })
        }

        async fn list_databases(&self) -> RiftResult<Vec<SchemaNode>> {
            Ok(Vec::new())
        }

        async fn list_schema_nodes(&self, _parent_id: Option<&str>) -> RiftResult<Vec<SchemaNode>> {
            Ok(Vec::new())
        }

        async fn describe_object(&self, object_id: &str) -> RiftResult<TableStructure> {
            Ok(TableStructure {
                object_id: object_id.to_string(),
                name: object_id.to_string(),
                schema: None,
                columns: Vec::new(),
                indexes: Vec::new(),
                foreign_keys: Vec::new(),
                ddl: None,
                row_count_estimate: None,
            })
        }

        async fn execute_query(
            &self,
            ctx: ExecutionContext,
            _request: &QueryExecutionRequest,
        ) -> RiftResult<QueryExecutionResponse> {
            self.exec_calls.fetch_add(1, Ordering::SeqCst);
            let flag = Arc::clone(&self.cancelled_flag);
            let _guard = ctx.cancellation.register(
                ctx.query_id.clone(),
                Box::new(move || {
                    Box::pin(async move {
                        flag.store(true, Ordering::SeqCst);
                        Ok(())
                    })
                }),
            );
            Ok(QueryExecutionResponse {
                query_id: ctx.query_id,
                results: vec![QueryResult {
                    statement_index: 0,
                    columns: vec![ColumnMeta {
                        name: "ok".to_string(),
                        data_type: "int4".to_string(),
                        nullable: false,
                        is_primary_key: false,
                        is_foreign_key: false,
                        default_value: None,
                    }],
                    rows: vec![vec![CellValue::from_i64(1)]],
                    affected_rows: None,
                    duration_ms: 1,
                    truncated: false,
                    notices: Vec::new(),
                }],
                safety: None,
            })
        }

        async fn fetch_table_page(
            &self,
            _ctx: ExecutionContext,
            _request: &TablePageRequest,
        ) -> RiftResult<QueryResult> {
            unreachable!()
        }

        async fn apply_staged_ops(&self, _ops: &[StagingOperation]) -> RiftResult<u64> {
            Ok(0)
        }

        async fn close(&self) -> RiftResult<()> {
            Ok(())
        }
    }

    fn mock_profile(environment: EnvironmentTag, read_only: bool) -> ConnectionProfile {
        ConnectionProfile {
            id: "mock-conn".to_string(),
            workspace_id: "ws-1".to_string(),
            folder_id: None,
            name: "mock-pg".to_string(),
            engine: EngineKind::Postgres,
            environment,
            host: "127.0.0.1".to_string(),
            port: 5432,
            database_name: Some("app".to_string()),
            username: Some("postgres".to_string()),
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

    #[tokio::test]
    async fn connection_manager_enforces_safety_before_dispatching_to_driver() {
        let manager = ConnectionManager::new();
        let exec_calls = Arc::new(AtomicUsize::new(0));
        let cancelled_flag = Arc::new(AtomicBool::new(false));

        let calls_ref = Arc::clone(&exec_calls);
        let flag_ref = Arc::clone(&cancelled_flag);
        manager.register_factory(
            EngineKind::Postgres,
            Arc::new(move |_, _| {
                let calls = Arc::clone(&calls_ref);
                let flag = Arc::clone(&flag_ref);
                Box::pin(async move {
                    Ok(Arc::new(MockDriver {
                        engine: EngineKind::Postgres,
                        exec_calls: calls,
                        cancelled_flag: flag,
                    }) as Arc<dyn EngineDriver>)
                })
            }),
        );

        let ro = mock_profile(EnvironmentTag::Prod, true);
        let ro_err = manager
            .execute_guarded_query(
                &ro,
                None,
                &QueryExecutionRequest {
                    connection_id: ro.id.clone(),
                    database: None,
                    query: "DELETE FROM users WHERE id = 1;".to_string(),
                    max_rows: None,
                    query_id: None,
                    confirmed_destructive_hash: None,
                },
                None,
            )
            .await
            .unwrap_err();
        assert!(matches!(ro_err, RiftError::ReadOnlyViolation(_)));
        assert_eq!(exec_calls.load(Ordering::SeqCst), 0);

        let prod = mock_profile(EnvironmentTag::Prod, false);
        let challenge = manager
            .execute_guarded_query(
                &prod,
                None,
                &QueryExecutionRequest {
                    connection_id: prod.id.clone(),
                    database: None,
                    query: "DROP TABLE temp_cache;".to_string(),
                    max_rows: None,
                    query_id: None,
                    confirmed_destructive_hash: None,
                },
                None,
            )
            .await
            .unwrap_err();

        let hash = match challenge {
            RiftError::DestructiveConfirmationRequired { statement_hash, .. } => statement_hash,
            other => panic!("unexpected error: {other:?}"),
        };
        assert_eq!(exec_calls.load(Ordering::SeqCst), 0);

        let ok = manager
            .execute_guarded_query(
                &prod,
                None,
                &QueryExecutionRequest {
                    connection_id: prod.id.clone(),
                    database: None,
                    query: "DROP TABLE temp_cache;".to_string(),
                    max_rows: None,
                    query_id: None,
                    confirmed_destructive_hash: Some(hash),
                },
                Some("tab-1"),
            )
            .await
            .expect("confirmed destructive passes");
        assert_eq!(exec_calls.load(Ordering::SeqCst), 1);
        assert_eq!(ok.results.len(), 1);
    }

    #[tokio::test]
    async fn cancellation_registry_triggers_and_auto_cleans_up_without_deadlock() {
        let registry = CancellationRegistry::new();
        let triggered = Arc::new(AtomicBool::new(false));
        let flag = Arc::clone(&triggered);

        let guard = registry.register(
            "q-123".to_string(),
            Box::new(move || {
                Box::pin(async move {
                    flag.store(true, Ordering::SeqCst);
                    Ok(())
                })
            }),
        );
        assert_eq!(registry.active_count(), 1);
        assert!(registry.cancel("q-123").await.expect("cancel"));
        assert!(triggered.load(Ordering::SeqCst));
        assert_eq!(registry.active_count(), 0);
        drop(guard);

        // Guard drops auto-unregister if not explicitly cancelled
        {
            let _scoped = registry.register(
                "q-scoped".to_string(),
                Box::new(|| Box::pin(async { Ok(()) })),
            );
            assert_eq!(registry.active_count(), 1);
        }
        assert_eq!(registry.active_count(), 0);
        assert!(!registry.cancel("q-scoped").await.expect("already cleaned"));
    }

    #[test]
    fn detects_transport_closed_errors_accurately() {
        assert!(is_transport_closed_error(&RiftError::QueryExecution(
            "Input/output error: Input/output error: connection closed".to_string()
        )));
        assert!(is_transport_closed_error(&RiftError::ConnectionFailed(
            "Broken pipe during handshake".to_string()
        )));
        assert!(!is_transport_closed_error(&RiftError::AuthenticationFailed(
            "Access denied for user 'root'".to_string()
        )));
        assert!(!is_transport_closed_error(&RiftError::QueryExecution(
            "You have an error in your SQL syntax".to_string()
        )));
    }
}
