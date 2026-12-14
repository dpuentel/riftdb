use std::collections::HashMap;

use serde::Deserialize;
use tauri::State;

use crate::error::RiftResult;
use crate::models::{
    ConnectionFolder, ConnectionProfile, QueryHistoryEntry, SavedQuery, Workspace,
};
use crate::state::AppState;

#[derive(Debug, Deserialize)]
pub struct SaveConnectionPayload {
    pub profile: ConnectionProfile,
}

#[tauri::command(rename_all = "snake_case")]
pub fn list_workspaces(state: State<'_, AppState>) -> RiftResult<Vec<Workspace>> {
    state.store.list_workspaces()
}

#[tauri::command(rename_all = "snake_case")]
pub fn create_workspace(state: State<'_, AppState>, name: String) -> RiftResult<Workspace> {
    state.store.create_workspace(&name)
}

#[tauri::command(rename_all = "snake_case")]
pub fn rename_workspace(
    state: State<'_, AppState>,
    workspace_id: String,
    name: String,
) -> RiftResult<Workspace> {
    state.store.rename_workspace(&workspace_id, &name)
}

#[tauri::command(rename_all = "snake_case")]
pub fn delete_workspace(state: State<'_, AppState>, workspace_id: String) -> RiftResult<()> {
    state.store.delete_workspace(&workspace_id)
}

#[tauri::command(rename_all = "snake_case")]
pub fn list_folders(
    state: State<'_, AppState>,
    workspace_id: String,
) -> RiftResult<Vec<ConnectionFolder>> {
    state.store.list_folders(&workspace_id)
}

#[tauri::command(rename_all = "snake_case")]
pub fn save_folder(
    state: State<'_, AppState>,
    folder: ConnectionFolder,
) -> RiftResult<ConnectionFolder> {
    state.store.save_folder(&folder)
}

#[tauri::command(rename_all = "snake_case")]
pub fn delete_folder(state: State<'_, AppState>, folder_id: String) -> RiftResult<()> {
    state.store.delete_folder(&folder_id)
}

#[tauri::command(rename_all = "snake_case")]
pub fn list_connections(
    state: State<'_, AppState>,
    workspace_id: String,
) -> RiftResult<Vec<ConnectionProfile>> {
    state.store.list_connections(&workspace_id)
}

#[tauri::command(rename_all = "snake_case")]
pub fn save_connection(
    state: State<'_, AppState>,
    payload: SaveConnectionPayload,
) -> RiftResult<ConnectionProfile> {
    state.store.save_connection(&payload.profile)
}

#[tauri::command(rename_all = "snake_case")]
pub fn delete_connection(state: State<'_, AppState>, connection_id: String) -> RiftResult<()> {
    let _secret_ref = state.store.delete_connection(&connection_id)?;
    Ok(())
}

#[tauri::command(rename_all = "snake_case")]
pub fn list_saved_queries(
    state: State<'_, AppState>,
    workspace_id: String,
) -> RiftResult<Vec<SavedQuery>> {
    state.store.list_saved_queries(&workspace_id)
}

#[tauri::command(rename_all = "snake_case")]
pub fn save_query(state: State<'_, AppState>, query: SavedQuery) -> RiftResult<SavedQuery> {
    state.store.save_query(&query)
}

#[tauri::command(rename_all = "snake_case")]
pub fn delete_saved_query(state: State<'_, AppState>, query_id: String) -> RiftResult<()> {
    state.store.delete_saved_query(&query_id)
}

#[tauri::command(rename_all = "snake_case")]
pub fn list_query_history(
    state: State<'_, AppState>,
    workspace_id: String,
    search: Option<String>,
    limit: Option<usize>,
    offset: Option<usize>,
) -> RiftResult<Vec<QueryHistoryEntry>> {
    state.store.list_query_history(
        &workspace_id,
        search.as_deref(),
        limit.unwrap_or(100),
        offset.unwrap_or(0),
    )
}

#[tauri::command(rename_all = "snake_case")]
pub fn clear_query_history(state: State<'_, AppState>, workspace_id: String) -> RiftResult<()> {
    state.store.clear_query_history(&workspace_id)
}

#[tauri::command(rename_all = "snake_case")]
pub fn get_preferences(state: State<'_, AppState>) -> RiftResult<HashMap<String, serde_json::Value>> {
    state.store.list_preferences()
}

#[tauri::command(rename_all = "snake_case")]
pub fn set_preference(
    state: State<'_, AppState>,
    key: String,
    value: serde_json::Value,
) -> RiftResult<()> {
    state.store.set_preference(&key, &value)
}
