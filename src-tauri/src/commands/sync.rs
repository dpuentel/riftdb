use std::path::Path;

use tauri::State;

use crate::error::{RiftError, RiftResult};
use crate::state::AppState;
use crate::sync::git_cli::{commit_all, inspect_repo, init_repo, pull_ff, push, GitRepoStatus, GitSyncCliResult};
use crate::sync::merge::{GitSyncConflictResolution, GitSyncEntityKind};
use crate::sync::{GitSyncInitialStrategy, GitSyncPullResult, GitSyncReport, GitSyncStatus};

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
    state.git_sync.status(&state.store, &workspace_id)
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
    state.git_sync.unbind(&state.store, &workspace_id)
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
    init_repo(&dir)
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
    let status = state.git_sync.status(&state.store, &workspace_id)?;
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
    push(&dir)
}
