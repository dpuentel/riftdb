use tauri::State;

use crate::commands::storage::SaveConnectionPayload;
use crate::error::RiftResult;
use crate::models::ServerInfo;
use crate::net;
use crate::state::AppState;

#[tauri::command(rename_all = "snake_case")]
pub async fn test_connection(
    state: State<'_, AppState>,
    connection_id: String,
) -> RiftResult<ServerInfo> {
    let profile = state.store.get_connection(&connection_id)?;
    let bundle = match profile.secret_ref.as_deref() {
        Some(secret_ref) => state.secrets.get(secret_ref)?,
        None => None,
    };
    if state.connections.has_factory(profile.engine) {
        let driver = state
            .connections
            .get_or_connect(&profile, bundle.as_ref(), None)
            .await?;
        return driver.test_connection().await;
    }
    net::probe_connection(&profile, bundle.as_ref()).await
}

#[tauri::command(rename_all = "snake_case")]
pub async fn test_connection_draft(
    state: State<'_, AppState>,
    payload: SaveConnectionPayload,
) -> RiftResult<ServerInfo> {
    let (profile, incoming) = payload.into_bundle_and_profile();
    let mut merged = match profile.secret_ref.as_deref() {
        Some(secret_ref) => state.secrets.get(secret_ref)?.unwrap_or_default(),
        None => Default::default(),
    };
    if !incoming.is_empty() {
        merged.merge_from(incoming);
    }
    if state.connections.has_factory(profile.engine) {
        let driver = state
            .connections
            .get_or_connect(&profile, Some(&merged), Some("__draft_probe__"))
            .await?;
        let res = driver.test_connection().await;
        let _ = state.connections.release_tab_session("__draft_probe__").await;
        return res;
    }
    net::probe_connection(&profile, Some(&merged)).await
}
