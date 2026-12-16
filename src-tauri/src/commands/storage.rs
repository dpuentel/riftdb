use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};

use secrecy::SecretString;
use serde::Deserialize;
use tauri::State;

use crate::error::{RiftError, RiftResult};
use crate::models::{
    ConnectionFolder, ConnectionProfile, QueryHistoryEntry, SavedQuery, StorageInfo, Workspace,
};
use crate::secrets::SecretBundle;
use crate::state::AppState;
use crate::storage::portability::{WorkspaceImportMode, WorkspaceImportSummary};

#[derive(Deserialize)]
pub struct SaveConnectionPayload {
    pub profile: ConnectionProfile,
    #[serde(default)]
    pub password: Option<SecretString>,
    #[serde(default)]
    pub ssh_password: Option<SecretString>,
    #[serde(default)]
    pub ssh_passphrase: Option<SecretString>,
    #[serde(default)]
    pub ssh_private_key: Option<SecretString>,
    #[serde(default)]
    pub tls_client_key: Option<SecretString>,
}

impl SaveConnectionPayload {
    pub fn into_bundle_and_profile(self) -> (ConnectionProfile, SecretBundle) {
        let bundle = SecretBundle {
            db_password: self.password,
            ssh_password: self.ssh_password,
            ssh_passphrase: self.ssh_passphrase,
            ssh_private_key: self.ssh_private_key,
            tls_client_key: self.tls_client_key,
            git_https_token: None,
        };
        (self.profile, bundle)
    }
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
    let ws = state.store.rename_workspace(&workspace_id, &name)?;
    state.git_sync.notify_local_change(&state.store, &ws.id);
    Ok(ws)
}

#[tauri::command(rename_all = "snake_case")]
pub fn delete_workspace(state: State<'_, AppState>, workspace_id: String) -> RiftResult<()> {
    let git_secret_ref = state
        .store
        .get_git_sync_binding(&workspace_id)
        .ok()
        .flatten()
        .and_then(|b| b.git_secret_ref);
    state.store.delete_workspace(&workspace_id)?;
    if let Some(secret_ref) = git_secret_ref {
        let _ = state.secrets.delete(&secret_ref);
    }
    state.git_sync.clear_workspace_cache(&workspace_id);
    Ok(())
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
    let saved = state.store.save_folder(&folder)?;
    state
        .git_sync
        .notify_local_change(&state.store, &saved.workspace_id);
    Ok(saved)
}

#[tauri::command(rename_all = "snake_case")]
pub fn delete_folder(state: State<'_, AppState>, folder_id: String) -> RiftResult<()> {
    let ws_id = state.store.get_workspace_id_for_folder(&folder_id)?;
    state.store.delete_folder(&folder_id)?;
    if let Some(workspace_id) = ws_id {
        state
            .git_sync
            .notify_local_change(&state.store, &workspace_id);
    }
    Ok(())
}

#[tauri::command(rename_all = "snake_case")]
pub fn list_connections(
    state: State<'_, AppState>,
    workspace_id: String,
) -> RiftResult<Vec<ConnectionProfile>> {
    state.store.list_connections(&workspace_id)
}

#[tauri::command(rename_all = "snake_case")]
pub async fn save_connection(
    state: State<'_, AppState>,
    payload: SaveConnectionPayload,
) -> RiftResult<ConnectionProfile> {
    let (profile, incoming) = payload.into_bundle_and_profile();
    let saved = state.save_connection_with_secrets(profile, incoming)?;
    let _ = state.connections.disconnect(&saved.id).await;
    state
        .git_sync
        .notify_local_change(&state.store, &saved.workspace_id);
    Ok(saved)
}

#[tauri::command(rename_all = "snake_case")]
pub async fn delete_connection(
    state: State<'_, AppState>,
    connection_id: String,
) -> RiftResult<()> {
    let ws_id = state
        .store
        .get_workspace_id_for_connection(&connection_id)?;
    let _ = state.connections.disconnect(&connection_id).await;
    state.delete_connection_with_secrets(&connection_id)?;
    if let Some(workspace_id) = ws_id {
        state
            .git_sync
            .notify_local_change(&state.store, &workspace_id);
    }
    Ok(())
}

#[tauri::command(rename_all = "snake_case")]
pub fn reorder_connections(
    state: State<'_, AppState>,
    workspace_id: String,
    ordered_ids: Vec<String>,
) -> RiftResult<()> {
    state.store.reorder_connections(&workspace_id, &ordered_ids)?;
    state
        .git_sync
        .notify_local_change(&state.store, &workspace_id);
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
    let saved = state.store.save_query(&query)?;
    state
        .git_sync
        .notify_local_change(&state.store, &saved.workspace_id);
    Ok(saved)
}

#[tauri::command(rename_all = "snake_case")]
pub fn delete_saved_query(state: State<'_, AppState>, query_id: String) -> RiftResult<()> {
    let ws_id = state.store.get_workspace_id_for_saved_query(&query_id)?;
    state.store.delete_saved_query(&query_id)?;
    if let Some(workspace_id) = ws_id {
        state
            .git_sync
            .notify_local_change(&state.store, &workspace_id);
    }
    Ok(())
}

#[tauri::command(rename_all = "snake_case")]
pub fn reorder_saved_queries(
    state: State<'_, AppState>,
    workspace_id: String,
    ordered_ids: Vec<String>,
) -> RiftResult<()> {
    state
        .store
        .reorder_saved_queries(&workspace_id, &ordered_ids)?;
    state
        .git_sync
        .notify_local_change(&state.store, &workspace_id);
    Ok(())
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
pub fn delete_query_history_entry(state: State<'_, AppState>, entry_id: String) -> RiftResult<()> {
    state.store.delete_query_history_entry(&entry_id)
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

#[tauri::command(rename_all = "snake_case")]
pub fn export_workspace_bundle(
    state: State<'_, AppState>,
    workspace_id: String,
    output_path: Option<String>,
) -> RiftResult<String> {
    let json = state.store.export_workspace_json(&workspace_id)?;
    if let Some(path_str) = output_path.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        let out_path = Path::new(path_str);
        if let Some(parent) = out_path.parent() {
            if !parent.as_os_str().is_empty() {
                fs::create_dir_all(parent).map_err(|e| {
                    RiftError::Storage(format!("Failed creating workspace export directory: {e}"))
                })?;
            }
        }
        fs::write(out_path, json.as_bytes()).map_err(|e| {
            RiftError::Storage(format!("Failed writing workspace bundle file: {e}"))
        })?;
    }
    Ok(json)
}

#[tauri::command(rename_all = "snake_case")]
pub fn import_workspace_bundle(
    state: State<'_, AppState>,
    json_content: Option<String>,
    input_path: Option<String>,
    mode: WorkspaceImportMode,
) -> RiftResult<WorkspaceImportSummary> {
    let raw_json = if let Some(path_str) =
        input_path.as_deref().map(str::trim).filter(|s| !s.is_empty())
    {
        fs::read_to_string(path_str).map_err(|e| {
            RiftError::Storage(format!("Failed reading workspace bundle file: {e}"))
        })?
    } else if let Some(content) = json_content.filter(|s| !s.trim().is_empty()) {
        content
    } else {
        return Err(RiftError::Validation(
            "Provide workspace JSON content or an input file path.".to_string(),
        ));
    };

    state.store.import_workspace_json(&raw_json, mode)
}

#[tauri::command]
pub fn get_storage_info_cmd(state: State<'_, AppState>) -> RiftResult<StorageInfo> {
    Ok(state.store.storage_info())
}

#[tauri::command]
pub async fn set_data_directory_cmd(
    state: State<'_, AppState>,
    new_dir: Option<String>,
    migrate_existing: bool,
) -> RiftResult<StorageInfo> {
    let parsed = match new_dir {
        Some(raw) => {
            let trimmed = raw.trim();
            if trimmed.is_empty() {
                return Err(RiftError::Validation(
                    "Data directory path cannot be empty.".to_string(),
                ));
            }
            Some(PathBuf::from(trimmed))
        }
        None => None,
    };
    let _ = state.connections.disconnect_all().await;
    let info = state.store.set_data_directory(parsed, migrate_existing)?;
    state
        .secrets
        .relocate_vault(Path::new(&info.current_data_dir), migrate_existing)?;
    Ok(info)
}
