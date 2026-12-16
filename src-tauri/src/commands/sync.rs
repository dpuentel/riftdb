use std::path::Path;

use tauri::State;

use crate::error::{RiftError, RiftResult};
use crate::state::AppState;
use crate::sync::format::FolderInspection;
use crate::sync::git_cli::{
    commit_all, init_repo, inspect_repo, pull_ff, push, GitRepoStatus, GitSyncCliResult,
};
use crate::sync::merge::{GitSyncConflictResolution, GitSyncEntityKind};
use crate::sync::{
    GitSyncActionResult, GitSyncInitialStrategy, GitSyncManager, GitSyncMigrationMode,
    GitSyncPullResult, GitSyncReport, GitSyncStatus,
};

fn bound_sync_dir(state: &AppState, workspace_id: &str) -> RiftResult<std::path::PathBuf> {
    let binding = state
        .store
        .get_git_sync_binding(workspace_id)?
        .ok_or_else(|| {
            RiftError::NotFound(format!(
                "Workspace '{workspace_id}' is not bound to a Git Sync folder."
            ))
        })?;
    Ok(std::path::PathBuf::from(binding.sync_dir))
}

#[tauri::command(rename_all = "snake_case")]
pub fn get_git_sync_status(
    state: State<'_, AppState>,
    workspace_id: String,
) -> RiftResult<GitSyncStatus> {
    state
        .git_sync
        .status_with_secrets(&state.store, &state.secrets, &workspace_id)
}

#[tauri::command(rename_all = "snake_case")]
pub fn inspect_git_sync_folder(folder_path: String) -> RiftResult<FolderInspection> {
    GitSyncManager::inspect_folder(&folder_path)
}

#[allow(clippy::too_many_arguments)]
#[tauri::command(rename_all = "snake_case")]
pub fn configure_git_sync(
    state: State<'_, AppState>,
    workspace_id: String,
    folder_path: String,
    remote_url: Option<String>,
    branch: Option<String>,
    migration_mode: GitSyncMigrationMode,
    init_git: bool,
    auto_sync: bool,
    username: Option<String>,
    password: Option<String>,
) -> RiftResult<GitSyncActionResult> {
    state.git_sync.configure_and_enable(
        &state.store,
        &state.secrets,
        &workspace_id,
        folder_path,
        remote_url,
        branch,
        migration_mode,
        init_git,
        auto_sync,
        username,
        password,
    )
}

#[tauri::command(rename_all = "snake_case")]
pub fn disable_git_sync(
    state: State<'_, AppState>,
    workspace_id: String,
) -> RiftResult<GitSyncStatus> {
    state
        .git_sync
        .disable(&state.store, &state.secrets, &workspace_id)
}

#[tauri::command(rename_all = "snake_case")]
pub fn save_git_credentials(
    state: State<'_, AppState>,
    workspace_id: String,
    username: Option<String>,
    password: Option<String>,
    clear: bool,
) -> RiftResult<GitSyncStatus> {
    state.git_sync.save_git_credentials(
        &state.store,
        &state.secrets,
        &workspace_id,
        username,
        password,
        clear,
    )
}

#[allow(clippy::too_many_arguments)]
#[tauri::command(rename_all = "snake_case")]
pub fn update_git_sync_options(
    state: State<'_, AppState>,
    workspace_id: String,
    auto_sync: bool,
    auto_push: bool,
    auto_push_delay_secs: u64,
    auto_fetch: bool,
    auto_fetch_interval_mins: u64,
    fetch_snooze_mins: u64,
) -> RiftResult<GitSyncStatus> {
    state.git_sync.update_automation_options(
        &state.store,
        &state.secrets,
        &workspace_id,
        auto_sync,
        auto_push,
        auto_push_delay_secs,
        auto_fetch,
        auto_fetch_interval_mins,
        fetch_snooze_mins,
    )
}

#[tauri::command(rename_all = "snake_case")]
pub fn sync_git_workspace_direction(
    state: State<'_, AppState>,
    workspace_id: String,
    direction: String,
) -> RiftResult<GitSyncActionResult> {
    state
        .git_sync
        .sync_direction(&state.store, &state.secrets, &workspace_id, &direction)
}

#[tauri::command(rename_all = "snake_case")]
pub fn git_init_workspace(
    state: State<'_, AppState>,
    workspace_id: String,
    folder_path: Option<String>,
    remote_url: Option<String>,
    branch: Option<String>,
) -> RiftResult<GitSyncActionResult> {
    state.git_sync.git_init_workspace(
        &state.store,
        &state.secrets,
        &workspace_id,
        folder_path,
        remote_url,
        branch,
    )
}

#[tauri::command(rename_all = "snake_case")]
pub fn git_fetch_workspace(
    state: State<'_, AppState>,
    workspace_id: String,
) -> RiftResult<GitSyncActionResult> {
    state
        .git_sync
        .git_fetch_workspace(&state.store, &state.secrets, &workspace_id)
}

#[tauri::command(rename_all = "snake_case")]
pub fn git_pull_workspace(
    state: State<'_, AppState>,
    workspace_id: String,
    rebase: Option<bool>,
) -> RiftResult<GitSyncActionResult> {
    state.git_sync.git_pull_workspace(
        &state.store,
        &state.secrets,
        &workspace_id,
        rebase.unwrap_or(false),
    )
}

#[tauri::command(rename_all = "snake_case")]
pub fn git_commit_push_workspace(
    state: State<'_, AppState>,
    workspace_id: String,
    message: String,
    push: bool,
) -> RiftResult<GitSyncActionResult> {
    state.git_sync.git_commit_push_workspace(
        &state.store,
        &state.secrets,
        &workspace_id,
        message,
        push,
    )
}

#[tauri::command(rename_all = "snake_case")]
pub fn bind_workspace_git_sync(
    state: State<'_, AppState>,
    workspace_id: String,
    sync_dir: String,
    auto_sync: bool,
    strategy: GitSyncInitialStrategy,
) -> RiftResult<GitSyncReport> {
    state.git_sync.bind(
        &state.store,
        &state.secrets,
        &workspace_id,
        Path::new(sync_dir.trim()),
        auto_sync,
        strategy,
    )
}

#[tauri::command(rename_all = "snake_case")]
pub fn unbind_workspace_git_sync(
    state: State<'_, AppState>,
    workspace_id: String,
) -> RiftResult<()> {
    state
        .git_sync
        .unbind(&state.store, &state.secrets, &workspace_id)
}

#[tauri::command(rename_all = "snake_case")]
pub fn set_git_sync_auto(
    state: State<'_, AppState>,
    workspace_id: String,
    auto_sync: bool,
) -> RiftResult<GitSyncStatus> {
    state
        .git_sync
        .set_auto_sync(&state.store, &workspace_id, auto_sync)
}

#[tauri::command(rename_all = "snake_case")]
pub fn sync_workspace_now(
    state: State<'_, AppState>,
    workspace_id: String,
) -> RiftResult<GitSyncReport> {
    state.git_sync.sync_workspace(&state.store, &workspace_id)
}

#[tauri::command(rename_all = "snake_case")]
pub fn resolve_git_sync_conflict(
    state: State<'_, AppState>,
    workspace_id: String,
    entity_kind: GitSyncEntityKind,
    entity_id: String,
    resolution: GitSyncConflictResolution,
) -> RiftResult<GitSyncReport> {
    state.git_sync.resolve_conflict(
        &state.store,
        &workspace_id,
        entity_kind,
        &entity_id,
        resolution,
    )
}

#[tauri::command(rename_all = "snake_case")]
pub fn git_sync_repo_status(
    state: State<'_, AppState>,
    workspace_id: String,
) -> RiftResult<GitRepoStatus> {
    let dir = bound_sync_dir(&state, &workspace_id)?;
    Ok(inspect_repo(&dir))
}

#[tauri::command(rename_all = "snake_case")]
pub fn git_sync_init_repo(
    state: State<'_, AppState>,
    workspace_id: String,
) -> RiftResult<GitRepoStatus> {
    let dir = bound_sync_dir(&state, &workspace_id)?;
    init_repo(&dir, None, None)
}

#[tauri::command(rename_all = "snake_case")]
pub fn git_sync_commit(
    state: State<'_, AppState>,
    workspace_id: String,
    message: String,
) -> RiftResult<GitSyncCliResult> {
    let dir = bound_sync_dir(&state, &workspace_id)?;
    commit_all(&dir, &message)
}

#[tauri::command(rename_all = "snake_case")]
pub fn git_sync_pull(
    state: State<'_, AppState>,
    workspace_id: String,
) -> RiftResult<GitSyncPullResult> {
    let dir = bound_sync_dir(&state, &workspace_id)?;
    let cli = pull_ff(&dir)?;
    let report = state.git_sync.sync_workspace(&state.store, &workspace_id)?;
    let status = state
        .git_sync
        .status_with_secrets(&state.store, &state.secrets, &workspace_id)?;
    Ok(GitSyncPullResult {
        cli,
        report,
        status,
    })
}

#[tauri::command(rename_all = "snake_case")]
pub fn git_sync_push(
    state: State<'_, AppState>,
    workspace_id: String,
) -> RiftResult<GitSyncCliResult> {
    let dir = bound_sync_dir(&state, &workspace_id)?;
    push(&dir, None)
}
