use tauri::State;

use crate::drivers::is_transport_closed_error;
use crate::error::RiftResult;
use crate::models::{
    utc_now_rfc3339, ExplainPlanResponse, ExplainRequest, QueryExecutionRequest,
    QueryExecutionResponse, QueryHistoryEntry, QueryHistoryStatus, QueryResult, RedisKeyInspection,
    RedisScanRequest, RedisScanResponse, SchemaNode, StagingOperation, TablePageRequest,
    TableStructure,
};
use crate::secrets::sanitize_with_bundle;
use crate::state::AppState;

#[tauri::command(rename_all = "snake_case")]
pub async fn execute_query(
    state: State<'_, AppState>,
    request: QueryExecutionRequest,
    tab_id: Option<String>,
) -> RiftResult<QueryExecutionResponse> {
    let profile = state.store.get_connection(&request.connection_id)?;
    let bundle = match profile.secret_ref.as_deref() {
        Some(secret_ref) => state.secrets.get(secret_ref)?,
        None => None,
    };

    let outcome = state
        .connections
        .execute_guarded_query(&profile, bundle.as_ref(), &request, tab_id.as_deref())
        .await;

    match outcome {
        Ok(resp) => {
            let duration_ms: u64 = resp.results.iter().map(|r| r.duration_ms).sum();
            let row_count: u64 = resp.results.iter().map(|r| r.rows.len() as u64).sum();
            let _ = state.store.record_query_history(
                &QueryHistoryEntry {
                    id: uuid::Uuid::new_v4().to_string(),
                    workspace_id: profile.workspace_id,
                    connection_id: Some(profile.id),
                    engine: profile.engine,
                    database_name: request.database.clone().or(profile.database_name),
                    body: request.query.clone(),
                    duration_ms,
                    row_count: Some(row_count),
                    status: QueryHistoryStatus::Success,
                    error_summary: None,
                    executed_at: utc_now_rfc3339(),
                },
                500,
            );
            Ok(resp)
        }
        Err(err) => {
            let raw_msg = err.to_string();
            let clean_msg = match bundle.as_ref() {
                Some(b) => sanitize_with_bundle(&raw_msg, b),
                None => crate::error::sanitize_error_text(&raw_msg, &[]),
            };
            let _ = state.store.record_query_history(
                &QueryHistoryEntry {
                    id: uuid::Uuid::new_v4().to_string(),
                    workspace_id: profile.workspace_id,
                    connection_id: Some(profile.id),
                    engine: profile.engine,
                    database_name: request.database.clone().or(profile.database_name),
                    body: request.query.clone(),
                    duration_ms: 0,
                    row_count: None,
                    status: match err {
                        crate::error::RiftError::QueryCancelled(_) => QueryHistoryStatus::Cancelled,
                        _ => QueryHistoryStatus::Error,
                    },
                    error_summary: Some(clean_msg),
                    executed_at: utc_now_rfc3339(),
                },
                500,
            );
            Err(err)
        }
    }
}

#[tauri::command(rename_all = "snake_case")]
pub async fn explain_query(
    state: State<'_, AppState>,
    request: ExplainRequest,
    tab_id: Option<String>,
) -> RiftResult<ExplainPlanResponse> {
    let profile = state.store.get_connection(&request.connection_id)?;
    let bundle = match profile.secret_ref.as_deref() {
        Some(secret_ref) => state.secrets.get(secret_ref)?,
        None => None,
    };

    match state
        .connections
        .explain_guarded_query(&profile, bundle.as_ref(), &request, tab_id.as_deref())
        .await
    {
        Ok(resp) => Ok(resp),
        Err(err) if !request.analyze && is_transport_closed_error(&err) => {
            let _ = state.connections.disconnect(&request.connection_id).await;
            state
                .connections
                .explain_guarded_query(&profile, bundle.as_ref(), &request, tab_id.as_deref())
                .await
        }
        Err(err) => Err(err),
    }
}

#[tauri::command(rename_all = "snake_case")]
pub async fn cancel_query(state: State<'_, AppState>, query_id: String) -> RiftResult<bool> {
    state.connections.cancel_query(&query_id).await
}

#[tauri::command(rename_all = "snake_case")]
pub async fn list_schema_nodes(
    state: State<'_, AppState>,
    connection_id: String,
    parent_id: Option<String>,
) -> RiftResult<Vec<SchemaNode>> {
    let profile = state.store.get_connection(&connection_id)?;
    let bundle = match profile.secret_ref.as_deref() {
        Some(secret_ref) => state.secrets.get(secret_ref)?,
        None => None,
    };
    let driver = state
        .connections
        .get_or_connect(&profile, bundle.as_ref(), None)
        .await?;
    match driver.list_schema_nodes(parent_id.as_deref()).await {
        Ok(nodes) => Ok(nodes),
        Err(err) if is_transport_closed_error(&err) => {
            let _ = state.connections.disconnect(&connection_id).await;
            let fresh = state
                .connections
                .get_or_connect(&profile, bundle.as_ref(), None)
                .await?;
            fresh.list_schema_nodes(parent_id.as_deref()).await
        }
        Err(err) => Err(err),
    }
}

#[tauri::command(rename_all = "snake_case")]
pub async fn describe_object(
    state: State<'_, AppState>,
    connection_id: String,
    object_id: String,
) -> RiftResult<TableStructure> {
    let profile = state.store.get_connection(&connection_id)?;
    let bundle = match profile.secret_ref.as_deref() {
        Some(secret_ref) => state.secrets.get(secret_ref)?,
        None => None,
    };
    let driver = state
        .connections
        .get_or_connect(&profile, bundle.as_ref(), None)
        .await?;
    match driver.describe_object(&object_id).await {
        Ok(structure) => Ok(structure),
        Err(err) if is_transport_closed_error(&err) => {
            let _ = state.connections.disconnect(&connection_id).await;
            let fresh = state
                .connections
                .get_or_connect(&profile, bundle.as_ref(), None)
                .await?;
            fresh.describe_object(&object_id).await
        }
        Err(err) => Err(err),
    }
}

#[tauri::command(rename_all = "snake_case")]
pub async fn fetch_table_page(
    state: State<'_, AppState>,
    request: TablePageRequest,
    tab_id: Option<String>,
) -> RiftResult<QueryResult> {
    let profile = state.store.get_connection(&request.connection_id)?;
    let bundle = match profile.secret_ref.as_deref() {
        Some(secret_ref) => state.secrets.get(secret_ref)?,
        None => None,
    };
    let driver = state
        .connections
        .get_or_connect(&profile, bundle.as_ref(), tab_id.as_deref())
        .await?;
    let ctx = crate::drivers::ExecutionContext {
        query_id: uuid::Uuid::new_v4().to_string(),
        max_rows: request.page_size.clamp(1, 10_000),
        tab_id: tab_id.clone(),
        cancellation: state.connections.cancellation_registry(),
    };
    match driver.fetch_table_page(ctx, &request).await {
        Ok(result) => Ok(result),
        Err(err) if is_transport_closed_error(&err) => {
            let _ = state.connections.disconnect(&request.connection_id).await;
            let fresh = state
                .connections
                .get_or_connect(&profile, bundle.as_ref(), tab_id.as_deref())
                .await?;
            let retry_ctx = crate::drivers::ExecutionContext {
                query_id: uuid::Uuid::new_v4().to_string(),
                max_rows: request.page_size.clamp(1, 10_000),
                tab_id,
                cancellation: state.connections.cancellation_registry(),
            };
            fresh.fetch_table_page(retry_ctx, &request).await
        }
        Err(err) => Err(err),
    }
}

#[tauri::command(rename_all = "snake_case")]
pub async fn disconnect_connection(
    state: State<'_, AppState>,
    connection_id: String,
) -> RiftResult<()> {
    state.connections.disconnect(&connection_id).await
}

#[tauri::command(rename_all = "snake_case")]
pub async fn preview_staged_changes(
    state: State<'_, AppState>,
    connection_id: String,
    operations: Vec<StagingOperation>,
) -> RiftResult<Vec<String>> {
    let profile = state.store.get_connection(&connection_id)?;
    crate::staging::preview_staged_batch(profile.engine, &operations)
}

#[tauri::command(rename_all = "snake_case")]
pub async fn apply_staged_changes(
    state: State<'_, AppState>,
    connection_id: String,
    operations: Vec<StagingOperation>,
    confirmed_destructive_hash: Option<String>,
    tab_id: Option<String>,
) -> RiftResult<u64> {
    let profile = state.store.get_connection(&connection_id)?;
    let preview = crate::staging::enforce_staging_safety(
        &profile,
        &operations,
        confirmed_destructive_hash.as_deref(),
    )?;

    let bundle = match profile.secret_ref.as_deref() {
        Some(secret_ref) => state.secrets.get(secret_ref)?,
        None => None,
    };

    let driver = state
        .connections
        .get_or_connect(&profile, bundle.as_ref(), tab_id.as_deref())
        .await?;

    let started = std::time::Instant::now();
    let outcome = driver.apply_staged_ops(&operations).await;

    let body = match profile.engine {
        crate::models::EngineKind::Mongo | crate::models::EngineKind::Redis => preview.join("\n"),
        _ => format!("BEGIN;\n{}\nCOMMIT;", preview.join("\n")),
    };
    let duration_ms = started.elapsed().as_millis() as u64;

    match outcome {
        Ok(affected) => {
            let _ = state.store.record_query_history(
                &QueryHistoryEntry {
                    id: uuid::Uuid::new_v4().to_string(),
                    workspace_id: profile.workspace_id,
                    connection_id: Some(profile.id),
                    engine: profile.engine,
                    database_name: profile.database_name,
                    body,
                    duration_ms,
                    row_count: Some(affected),
                    status: QueryHistoryStatus::Success,
                    error_summary: None,
                    executed_at: utc_now_rfc3339(),
                },
                500,
            );
            Ok(affected)
        }
        Err(err) => {
            let raw_msg = err.to_string();
            let clean_msg = match bundle.as_ref() {
                Some(b) => sanitize_with_bundle(&raw_msg, b),
                None => crate::error::sanitize_error_text(&raw_msg, &[]),
            };
            let _ = state.store.record_query_history(
                &QueryHistoryEntry {
                    id: uuid::Uuid::new_v4().to_string(),
                    workspace_id: profile.workspace_id,
                    connection_id: Some(profile.id),
                    engine: profile.engine,
                    database_name: profile.database_name,
                    body,
                    duration_ms,
                    row_count: None,
                    status: QueryHistoryStatus::Error,
                    error_summary: Some(clean_msg),
                    executed_at: utc_now_rfc3339(),
                },
                500,
            );
            Err(err)
        }
    }
}

#[tauri::command(rename_all = "snake_case")]
pub async fn redis_scan_keys(
    state: State<'_, AppState>,
    request: RedisScanRequest,
) -> RiftResult<RedisScanResponse> {
    let profile = state.store.get_connection(&request.connection_id)?;
    let bundle = match profile.secret_ref.as_deref() {
        Some(secret_ref) => state.secrets.get(secret_ref)?,
        None => None,
    };
    let driver = state
        .connections
        .get_or_connect(&profile, bundle.as_ref(), None)
        .await?;
    driver.redis_scan_keys(&request).await
}

#[tauri::command(rename_all = "snake_case")]
pub async fn redis_inspect_key(
    state: State<'_, AppState>,
    connection_id: String,
    db: u8,
    key: String,
    max_items: Option<usize>,
) -> RiftResult<RedisKeyInspection> {
    let profile = state.store.get_connection(&connection_id)?;
    let bundle = match profile.secret_ref.as_deref() {
        Some(secret_ref) => state.secrets.get(secret_ref)?,
        None => None,
    };
    let driver = state
        .connections
        .get_or_connect(&profile, bundle.as_ref(), None)
        .await?;
    driver
        .redis_inspect_key(db, &key, max_items.unwrap_or(500))
        .await
}
