use std::time::Duration;

use tauri::{Emitter, Manager};

use crate::state::AppState;

use super::format::compute_folder_fingerprint;
use super::GitSyncEvent;

pub const GIT_SYNC_CHANGED_EVENT: &str = "riftdb://git-sync-changed";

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
                if !binding.auto_sync {
                    continue;
                }
                let sync_path = std::path::Path::new(&binding.sync_dir);
                if !sync_path.is_dir() {
                    continue;
                }
                let Ok(current_fp) = compute_folder_fingerprint(sync_path) else {
                    continue;
                };
                if binding.last_disk_fingerprint.as_deref() == Some(current_fp.as_str()) {
                    continue;
                }

                match state
                    .git_sync
                    .sync_workspace(&state.store, &binding.workspace_id)
                {
                    Ok(report) => {
                        if report.pulled_count > 0 || !report.conflicts.is_empty() {
                            if let Ok(status) =
                                state.git_sync.status(&state.store, &binding.workspace_id)
                            {
                                let _ = app_handle.emit(
                                    GIT_SYNC_CHANGED_EVENT,
                                    GitSyncEvent {
                                        workspace_id: binding.workspace_id.clone(),
                                        report,
                                        status,
                                    },
                                );
                            }
                        }
                    }
                    Err(err) => {
                        tracing::debug!(
                            workspace_id = %binding.workspace_id,
                            error = %err,
                            "Git sync watcher cycle failed"
                        );
                    }
                }
            }
        }
    });
}
