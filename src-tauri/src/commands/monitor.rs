use std::time::Duration;

use futures_util::future::join_all;
use tauri::State;
use tokio::sync::Semaphore;

use crate::error::RiftResult;
use crate::models::utc_now_rfc3339;
use crate::monitor::{
    ConnectionHealthProbe, MonitorHealthStatus, MonitorSnapshot, MonitorSnapshotRequest,
    MonitorTerminateRequest, MonitorTerminateResponse,
};
use crate::state::AppState;

const PROBE_TIMEOUT: Duration = Duration::from_secs(6);
const MAX_CONCURRENT_PROBES: usize = 6;

#[tauri::command(rename_all = "snake_case")]
pub async fn collect_monitor_snapshot(
    state: State<'_, AppState>,
    request: MonitorSnapshotRequest,
) -> RiftResult<MonitorSnapshot> {
    let profile = state.store.get_connection(&request.connection_id)?;
    let bundle = match profile.secret_ref.as_deref() {
        Some(secret_ref) => state.secrets.get(secret_ref)?,
        None => None,
    };

    state
        .connections
        .collect_monitor_snapshot(&profile, bundle.as_ref(), &request.excluded_databases)
        .await
}

#[tauri::command(rename_all = "snake_case")]
pub async fn terminate_monitor_activity(
    state: State<'_, AppState>,
    request: MonitorTerminateRequest,
) -> RiftResult<MonitorTerminateResponse> {
    let profile = state.store.get_connection(&request.connection_id)?;
    let bundle = match profile.secret_ref.as_deref() {
        Some(secret_ref) => state.secrets.get(secret_ref)?,
        None => None,
    };

    state
        .connections
        .terminate_activity(&profile, bundle.as_ref(), &request)
        .await
}

#[tauri::command(rename_all = "snake_case")]
pub async fn probe_connections_health(
    state: State<'_, AppState>,
    connection_ids: Vec<String>,
) -> RiftResult<Vec<ConnectionHealthProbe>> {
    let mut targets = Vec::with_capacity(connection_ids.len());
    for conn_id in connection_ids {
        let Ok(profile) = state.store.get_connection(&conn_id) else {
            continue;
        };
        let bundle = match profile.secret_ref.as_deref() {
            Some(secret_ref) => state.secrets.get(secret_ref)?,
            None => None,
        };
        targets.push((profile, bundle));
    }

    let semaphore = Semaphore::new(MAX_CONCURRENT_PROBES);
    let connections = &state.connections;
    let futures = targets.into_iter().map(|(profile, bundle)| {
        let sem = &semaphore;
        async move {
            let _permit = sem.acquire().await.ok();
            let res = tokio::time::timeout(PROBE_TIMEOUT, async {
                let driver = connections
                    .get_or_connect(&profile, bundle.as_ref(), None)
                    .await?;
                match driver.test_connection().await {
                    Ok(info) => Ok(info),
                    Err(err) if crate::drivers::is_transport_closed_error(&err) => {
                        let _ = connections.disconnect(&profile.id).await;
                        let fresh = connections
                            .get_or_connect(&profile, bundle.as_ref(), None)
                            .await?;
                        fresh.test_connection().await
                    }
                    Err(err) => Err(err),
                }
            })
            .await;

            match res {
                Ok(Ok(info)) => ConnectionHealthProbe {
                    connection_id: profile.id,
                    engine: profile.engine,
                    status: MonitorHealthStatus::Online,
                    latency_ms: Some(info.latency_ms),
                    server_version: Some(info.server_version),
                    error: None,
                    checked_at: utc_now_rfc3339(),
                },
                Ok(Err(err)) => ConnectionHealthProbe {
                    connection_id: profile.id,
                    engine: profile.engine,
                    status: MonitorHealthStatus::Offline,
                    latency_ms: None,
                    server_version: None,
                    error: Some(err.to_string()),
                    checked_at: utc_now_rfc3339(),
                },
                Err(_) => ConnectionHealthProbe {
                    connection_id: profile.id,
                    engine: profile.engine,
                    status: MonitorHealthStatus::Offline,
                    latency_ms: None,
                    server_version: None,
                    error: Some("Health probe timed out after 6s.".to_string()),
                    checked_at: utc_now_rfc3339(),
                },
            }
        }
    });

    Ok(join_all(futures).await)
}
