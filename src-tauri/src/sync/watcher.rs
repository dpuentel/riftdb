use std::time::Duration;

use tauri::{Emitter, Manager};

use crate::state::AppState;

use super::format::{compute_folder_fingerprint, has_workspace_files};
use super::{GitRemoteUpdateEvent, GitSyncEvent};

pub const GIT_SYNC_CHANGED_EVENT: &str = "riftdb://git-sync-changed";
pub const GIT_SYNC_STATUS_EVENT: &str = "riftdb://git-sync-status";
pub const GIT_REMOTE_UPDATES_EVENT: &str = "riftdb://git-remote-updates";

pub fn spawn_git_sync_watcher(app_handle: tauri::AppHandle) {
    tauri::async_runtime::spawn(async move {
        let mut interval = tokio::time::interval(Duration::from_secs(2));
        // Skip immediate tick right at boot
        interval.tick().await;

        loop {
            interval.tick().await;
            let state = app_handle.state::<AppState>();
            let Ok(bindings) = state.store.list_git_sync_bindings() else {
                continue;
            };

            for binding in bindings {
                if !binding.enabled {
                    continue;
                }

                let workspace_id = binding.workspace_id.clone();

                // 1. Poll external disk changes (when auto_sync is enabled)
                if binding.auto_sync {
                    let sync_path = std::path::Path::new(&binding.sync_dir);
                    if sync_path.is_dir() && has_workspace_files(sync_path) {
                        if let Ok(current_fp) = compute_folder_fingerprint(sync_path) {
                            if binding.last_disk_fingerprint.as_deref() != Some(current_fp.as_str()) {
                                match state.git_sync.sync_workspace(&state.store, &workspace_id) {
                                    Ok(report) => {
                                        if report.pulled_count > 0 || !report.conflicts.is_empty() {
                                            if let Ok(status) = state.git_sync.status_with_secrets(
                                                &state.store,
                                                &state.secrets,
                                                &workspace_id,
                                            ) {
                                                let _ = app_handle.emit(
                                                    GIT_SYNC_CHANGED_EVENT,
                                                    GitSyncEvent {
                                                        workspace_id: workspace_id.clone(),
                                                        report,
                                                        status,
                                                    },
                                                );
                                            }
                                        }
                                    }
                                    Err(err) => {
                                        tracing::debug!(
                                            workspace_id = %workspace_id,
                                            error = %err,
                                            "Git sync watcher cycle failed"
                                        );
                                    }
                                }
                            }
                        }
                    }
                }

                // 2. Poll debounced auto-commit & push
                if let Some(push_outcome) = state.git_sync.poll_auto_push(
                    &state.store,
                    &state.secrets,
                    &workspace_id,
                    |pushing_status| {
                        let _ = app_handle.emit(GIT_SYNC_STATUS_EVENT, &pushing_status);
                    },
                ) {
                    let _ = app_handle.emit(GIT_SYNC_STATUS_EVENT, &push_outcome.status);
                    if let Some(info) = push_outcome.remote_update {
                        let _ = app_handle.emit(
                            GIT_REMOTE_UPDATES_EVENT,
                            GitRemoteUpdateEvent {
                                workspace_id: workspace_id.clone(),
                                info,
                            },
                        );
                    }
                }

                // 3. Poll periodic auto-fetch for incoming remote updates
                if let Some(fetch_outcome) = state.git_sync.poll_auto_fetch(
                    &state.store,
                    &state.secrets,
                    &workspace_id,
                ) {
                    let _ = app_handle.emit(GIT_SYNC_STATUS_EVENT, &fetch_outcome.status);
                    if fetch_outcome.should_notify {
                        if let Some(info) = fetch_outcome.remote_update {
                            let _ = app_handle.emit(
                                GIT_REMOTE_UPDATES_EVENT,
                                GitRemoteUpdateEvent {
                                    workspace_id: workspace_id.clone(),
                                    info,
                                },
                            );
                        }
                    }
                }
            }
        }
    });
}
