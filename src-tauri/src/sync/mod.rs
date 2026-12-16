pub mod format;
pub mod git_cli;
pub mod merge;
pub mod watcher;

use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use serde::{Deserialize, Serialize};

use crate::error::{RiftError, RiftResult};
use crate::models::utc_now_rfc3339;
use crate::storage::{GitSyncBindingRow, SqliteStore};

use format::{
    compute_folder_fingerprint, read_snapshot_from_dir, snapshot_from_store, write_snapshot_to_dir,
    WorkspaceSyncSnapshot,
};
use git_cli::GitSyncCliResult;
use merge::{
    apply_conflict_resolution, merge_snapshots, GitSyncConflict, GitSyncConflictResolution,
    GitSyncEntityKind,
};

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq, Default)]
#[serde(rename_all = "snake_case")]
pub enum GitSyncInitialStrategy {
    #[default]
    Merge,
    PullDisk,
    PushLocal,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct GitSyncStatus {
    pub workspace_id: String,
    pub bound: bool,
    pub sync_dir: Option<String>,
    pub auto_sync: bool,
    pub last_synced_at: Option<String>,
    pub conflicts: Vec<GitSyncConflict>,
    pub last_error: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct GitSyncReport {
    pub workspace_id: String,
    pub pulled_count: usize,
    pub pushed_count: usize,
    pub conflicts: Vec<GitSyncConflict>,
    pub synced_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct GitSyncEvent {
    pub workspace_id: String,
    pub report: GitSyncReport,
    pub status: GitSyncStatus,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct GitSyncPullResult {
    pub cli: GitSyncCliResult,
    pub report: GitSyncReport,
    pub status: GitSyncStatus,
}

#[derive(Default)]
pub struct GitSyncManager {
    sync_lock: Mutex<()>,
    conflicts_by_workspace: Mutex<HashMap<String, Vec<GitSyncConflict>>>,
    last_error_by_workspace: Mutex<HashMap<String, String>>,
}

fn ensure_writable_sync_dir(dir: &Path) -> RiftResult<PathBuf> {
    if dir.as_os_str().is_empty() {
        return Err(RiftError::Validation(
            "Sync folder path cannot be empty.".to_string(),
        ));
    }
    fs::create_dir_all(dir).map_err(|e| {
        RiftError::Storage(format!(
            "Failed creating sync folder '{}': {e}",
            dir.display()
        ))
    })?;
    let probe = dir.join(".riftdb-sync-probe");
    fs::write(&probe, b"ok").map_err(|e| {
        RiftError::Storage(format!(
            "Sync folder '{}' is not writable: {e}",
            dir.display()
        ))
    })?;
    let _ = fs::remove_file(&probe);
    Ok(fs::canonicalize(dir).unwrap_or_else(|_| dir.to_path_buf()))
}

fn parse_base_snapshot(raw: &str) -> WorkspaceSyncSnapshot {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed == "{}" {
        return WorkspaceSyncSnapshot::default();
    }
    serde_json::from_str(trimmed).unwrap_or_default()
}

fn serialize_base_snapshot(snapshot: &WorkspaceSyncSnapshot) -> RiftResult<String> {
    serde_json::to_string(snapshot)
        .map_err(|e| RiftError::Storage(format!("Failed serializing base snapshot: {e}")))
}

impl GitSyncManager {
    pub fn new() -> Self {
        Self::default()
    }

    fn set_conflicts(&self, workspace_id: &str, conflicts: Vec<GitSyncConflict>) {
        if let Ok(mut map) = self.conflicts_by_workspace.lock() {
            if conflicts.is_empty() {
                map.remove(workspace_id);
            } else {
                map.insert(workspace_id.to_string(), conflicts);
            }
        }
    }

    fn set_error(&self, workspace_id: &str, err: Option<String>) {
        if let Ok(mut map) = self.last_error_by_workspace.lock() {
            match err {
                Some(msg) => {
                    map.insert(workspace_id.to_string(), msg);
                }
                None => {
                    map.remove(workspace_id);
                }
            }
        }
    }

    pub fn clear_workspace_cache(&self, workspace_id: &str) {
        self.set_conflicts(workspace_id, Vec::new());
        self.set_error(workspace_id, None);
    }

    pub fn status(&self, store: &SqliteStore, workspace_id: &str) -> RiftResult<GitSyncStatus> {
        let binding = store.get_git_sync_binding(workspace_id)?;
        let conflicts = self
            .conflicts_by_workspace
            .lock()
            .ok()
            .and_then(|m| m.get(workspace_id).cloned())
            .unwrap_or_default();
        let last_error = self
            .last_error_by_workspace
            .lock()
            .ok()
            .and_then(|m| m.get(workspace_id).cloned());

        Ok(match binding {
            Some(row) => GitSyncStatus {
                workspace_id: workspace_id.to_string(),
                bound: true,
                sync_dir: Some(row.sync_dir),
                auto_sync: row.auto_sync,
                last_synced_at: row.last_synced_at,
                conflicts,
                last_error,
            },
            None => GitSyncStatus {
                workspace_id: workspace_id.to_string(),
                bound: false,
                sync_dir: None,
                auto_sync: false,
                last_synced_at: None,
                conflicts: Vec::new(),
                last_error: None,
            },
        })
    }

    pub fn bind(
        &self,
        store: &SqliteStore,
        workspace_id: &str,
        sync_dir: &Path,
        auto_sync: bool,
        strategy: GitSyncInitialStrategy,
    ) -> RiftResult<GitSyncReport> {
        let _guard = self
            .sync_lock
            .lock()
            .map_err(|_| RiftError::Internal("Git sync lock poisoned".to_string()))?;

        // Ensure target workspace exists
        let _ = store.get_workspace(workspace_id)?;

        let canonical_dir = ensure_writable_sync_dir(sync_dir)?;
        let dir_str = canonical_dir.to_string_lossy().to_string();

        for existing in store.list_git_sync_bindings()? {
            if existing.workspace_id != workspace_id {
                let existing_canon = fs::canonicalize(&existing.sync_dir)
                    .unwrap_or_else(|_| PathBuf::from(&existing.sync_dir));
                if existing_canon == canonical_dir {
                    return Err(RiftError::Validation(format!(
                        "Folder '{}' is already bound to another workspace.",
                        canonical_dir.display()
                    )));
                }
            }
        }

        let local = snapshot_from_store(store, workspace_id)?;
        let disk_opt = read_snapshot_from_dir(&canonical_dir)?;
        let now = utc_now_rfc3339();

        let (next_local, next_remote, next_base, conflicts, pulled_count, pushed_count) =
            match disk_opt {
                None => {
                    let pushed = 1 + local.folders.len() + local.connections.len() + local.saved_queries.len();
                    (local.clone(), local.clone(), local.clone(), Vec::new(), 0, pushed)
                }
                Some(disk) => match strategy {
                    GitSyncInitialStrategy::PullDisk => {
                        let pulled = 1 + disk.folders.len() + disk.connections.len() + disk.saved_queries.len();
                        (disk.clone(), disk.clone(), disk, Vec::new(), pulled, 0)
                    }
                    GitSyncInitialStrategy::PushLocal => {
                        let pushed = 1 + local.folders.len() + local.connections.len() + local.saved_queries.len();
                        (local.clone(), local.clone(), local.clone(), Vec::new(), 0, pushed)
                    }
                    GitSyncInitialStrategy::Merge => {
                        let empty_base = WorkspaceSyncSnapshot {
                            workspace_name: local.workspace_name.clone(),
                            ..Default::default()
                        };
                        let outcome = merge_snapshots(&empty_base, &local, &disk);
                        (
                            outcome.target_local,
                            outcome.target_remote,
                            outcome.next_base,
                            outcome.conflicts,
                            outcome.pulled_count,
                            outcome.pushed_count,
                        )
                    }
                },
            };

        if next_local != local {
            store.apply_sync_snapshot_to_workspace(workspace_id, &next_local)?;
        }
        write_snapshot_to_dir(&canonical_dir, workspace_id, &next_remote)?;
        let fp = compute_folder_fingerprint(&canonical_dir)?;

        store.upsert_git_sync_binding(&GitSyncBindingRow {
            workspace_id: workspace_id.to_string(),
            sync_dir: dir_str,
            auto_sync,
            last_synced_at: Some(now.clone()),
            last_disk_fingerprint: Some(fp),
            base_snapshot_json: serialize_base_snapshot(&next_base)?,
            updated_at: now.clone(),
        })?;

        self.set_conflicts(workspace_id, conflicts.clone());
        self.set_error(workspace_id, None);

        Ok(GitSyncReport {
            workspace_id: workspace_id.to_string(),
            pulled_count,
            pushed_count,
            conflicts,
            synced_at: now,
        })
    }

    pub fn unbind(&self, store: &SqliteStore, workspace_id: &str) -> RiftResult<()> {
        let _guard = self
            .sync_lock
            .lock()
            .map_err(|_| RiftError::Internal("Git sync lock poisoned".to_string()))?;
        store.delete_git_sync_binding(workspace_id)?;
        self.clear_workspace_cache(workspace_id);
        Ok(())
    }

    pub fn set_auto_sync(
        &self,
        store: &SqliteStore,
        workspace_id: &str,
        auto_sync: bool,
    ) -> RiftResult<GitSyncStatus> {
        let _guard = self
            .sync_lock
            .lock()
            .map_err(|_| RiftError::Internal("Git sync lock poisoned".to_string()))?;
        let mut binding = store.get_git_sync_binding(workspace_id)?.ok_or_else(|| {
            RiftError::NotFound(format!(
                "Workspace '{workspace_id}' is not bound to a Git Sync folder."
            ))
        })?;
        binding.auto_sync = auto_sync;
        binding.updated_at = utc_now_rfc3339();
        store.upsert_git_sync_binding(&binding)?;
        self.status(store, workspace_id)
    }

    pub fn sync_workspace(
        &self,
        store: &SqliteStore,
        workspace_id: &str,
    ) -> RiftResult<GitSyncReport> {
        let _guard = self
            .sync_lock
            .lock()
            .map_err(|_| RiftError::Internal("Git sync lock poisoned".to_string()))?;
        self.sync_workspace_locked(store, workspace_id)
    }

    fn sync_workspace_locked(
        &self,
        store: &SqliteStore,
        workspace_id: &str,
    ) -> RiftResult<GitSyncReport> {
        let mut binding = store.get_git_sync_binding(workspace_id)?.ok_or_else(|| {
            RiftError::NotFound(format!(
                "Workspace '{workspace_id}' is not bound to a Git Sync folder."
            ))
        })?;
        let sync_dir = PathBuf::from(&binding.sync_dir);
        if !sync_dir.exists() {
            let msg = format!(
                "Sync folder '{}' does not exist.",
                sync_dir.display()
            );
            self.set_error(workspace_id, Some(msg.clone()));
            return Err(RiftError::Storage(msg));
        }

        let res: RiftResult<GitSyncReport> = (|| {
            let base = parse_base_snapshot(&binding.base_snapshot_json);
            let local = snapshot_from_store(store, workspace_id)?;
            let remote = read_snapshot_from_dir(&sync_dir)?.unwrap_or_default();

            let outcome = merge_snapshots(&base, &local, &remote);
            let now = utc_now_rfc3339();

            if outcome.target_local != local {
                store.apply_sync_snapshot_to_workspace(workspace_id, &outcome.target_local)?;
            }
            if outcome.target_remote != remote || !sync_dir.join("workspace.json").exists() {
                write_snapshot_to_dir(&sync_dir, workspace_id, &outcome.target_remote)?;
            }

            let fp = compute_folder_fingerprint(&sync_dir)?;
            binding.last_synced_at = Some(now.clone());
            binding.last_disk_fingerprint = Some(fp);
            binding.base_snapshot_json = serialize_base_snapshot(&outcome.next_base)?;
            binding.updated_at = now.clone();
            store.upsert_git_sync_binding(&binding)?;

            self.set_conflicts(workspace_id, outcome.conflicts.clone());
            self.set_error(workspace_id, None);

            Ok(GitSyncReport {
                workspace_id: workspace_id.to_string(),
                pulled_count: outcome.pulled_count,
                pushed_count: outcome.pushed_count,
                conflicts: outcome.conflicts,
                synced_at: now,
            })
        })();

        if let Err(ref err) = res {
            self.set_error(workspace_id, Some(err.to_string()));
        }
        res
    }

    pub fn resolve_conflict(
        &self,
        store: &SqliteStore,
        workspace_id: &str,
        entity_kind: GitSyncEntityKind,
        entity_id: &str,
        resolution: GitSyncConflictResolution,
    ) -> RiftResult<GitSyncReport> {
        let _guard = self
            .sync_lock
            .lock()
            .map_err(|_| RiftError::Internal("Git sync lock poisoned".to_string()))?;

        let mut binding = store.get_git_sync_binding(workspace_id)?.ok_or_else(|| {
            RiftError::NotFound(format!(
                "Workspace '{workspace_id}' is not bound to a Git Sync folder."
            ))
        })?;
        let sync_dir = PathBuf::from(&binding.sync_dir);
        let base = parse_base_snapshot(&binding.base_snapshot_json);
        let local = snapshot_from_store(store, workspace_id)?;
        let remote = read_snapshot_from_dir(&sync_dir)?.unwrap_or_default();

        let (next_base, next_local, next_remote) = apply_conflict_resolution(
            &base,
            &local,
            &remote,
            entity_kind,
            entity_id,
            resolution,
        )?;

        if next_local != local {
            store.apply_sync_snapshot_to_workspace(workspace_id, &next_local)?;
        }
        if next_remote != remote {
            write_snapshot_to_dir(&sync_dir, workspace_id, &next_remote)?;
        }

        binding.base_snapshot_json = serialize_base_snapshot(&next_base)?;
        binding.updated_at = utc_now_rfc3339();
        store.upsert_git_sync_binding(&binding)?;

        self.sync_workspace_locked(store, workspace_id)
    }

    pub fn notify_local_change(&self, store: &SqliteStore, workspace_id: &str) {
        let Ok(Some(binding)) = store.get_git_sync_binding(workspace_id) else {
            return;
        };
        if !binding.auto_sync {
            return;
        }
        if let Err(err) = self.sync_workspace(store, workspace_id) {
            tracing::debug!(
                workspace_id = %workspace_id,
                error = %err,
                "Auto-sync after local change failed"
            );
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::models::{
        ConnectionFolder, ConnectionProfile, EngineKind, EnvironmentTag, SavedQuery, SshConfig,
        TlsConfig,
    };

    fn sample_conn(id: &str, ws_id: &str, name: &str, host: &str) -> ConnectionProfile {
        ConnectionProfile {
            id: id.to_string(),
            workspace_id: ws_id.to_string(),
            folder_id: None,
            name: name.to_string(),
            engine: EngineKind::Postgres,
            environment: EnvironmentTag::Prod,
            host: host.to_string(),
            port: 5432,
            database_name: Some("core".to_string()),
            username: Some("analyst".to_string()),
            tls: TlsConfig {
                has_client_key: true,
                ..Default::default()
            },
            ssh: SshConfig::default(),
            read_only: true,
            secret_ref: Some("secret-uuid-keep-me".to_string()),
            options: serde_json::json!({ "sslmode": "require" }),
            sort_order: 0,
            created_at: String::new(),
            updated_at: String::new(),
        }
    }

    #[test]
    fn bidirectional_sync_preserves_secrets_and_resolves_conflicts_across_temp_dirs() {
        let store = SqliteStore::open_in_memory().expect("open sqlite");
        let ws = store.list_workspaces().expect("ws").remove(0);

        store
            .save_folder(&ConnectionFolder {
                id: "fld-core".to_string(),
                workspace_id: ws.id.clone(),
                parent_id: None,
                name: "Core".to_string(),
                sort_order: 0,
            })
            .expect("folder");

        store
            .save_connection(&sample_conn("c-1", &ws.id, "Prod DB", "db.v1.internal"))
            .expect("conn");

        store
            .save_query(&SavedQuery {
                id: "q-1".to_string(),
                workspace_id: ws.id.clone(),
                connection_id: Some("c-1".to_string()),
                folder_name: Some("Ops".to_string()),
                title: "Health Check".to_string(),
                engine: EngineKind::Postgres,
                body: "SELECT 1;".to_string(),
                sort_order: 0,
                created_at: String::new(),
                updated_at: String::new(),
            })
            .expect("query");

        let sync_dir = std::env::temp_dir().join(format!("riftdb-gitsync-{}", uuid::Uuid::new_v4()));
        let manager = GitSyncManager::new();

        let bind_report = manager
            .bind(
                &store,
                &ws.id,
                &sync_dir,
                true,
                GitSyncInitialStrategy::Merge,
            )
            .expect("bind");
        assert!(bind_report.conflicts.is_empty());
        assert!(sync_dir.join("workspace.json").is_file());
        assert!(sync_dir.join("connections/prod-db__c-1.json").is_file());
        assert!(sync_dir.join("queries/health-check__q-1.sql").is_file());

        // External edit (simulating `git pull`): modify query body & connection host on disk
        fs::write(
            sync_dir.join("queries/health-check__q-1.sql"),
            "SELECT now();\n",
        )
        .expect("external query edit");

        let conn_disk_path = sync_dir.join("connections/prod-db__c-1.json");
        let mut conn_val: serde_json::Value =
            serde_json::from_str(&fs::read_to_string(&conn_disk_path).unwrap()).unwrap();
        conn_val["host"] = serde_json::json!("db.v2.internal");
        fs::write(
            &conn_disk_path,
            serde_json::to_string_pretty(&conn_val).unwrap(),
        )
        .unwrap();

        let pull_report = manager.sync_workspace(&store, &ws.id).expect("sync pull");
        assert_eq!(pull_report.pulled_count, 2);
        assert!(pull_report.conflicts.is_empty());

        // Verify SQLite updated AND secret_ref + has_client_key were preserved!
        let updated_conn = store.get_connection("c-1").expect("get c-1");
        assert_eq!(updated_conn.host, "db.v2.internal");
        assert_eq!(
            updated_conn.secret_ref.as_deref(),
            Some("secret-uuid-keep-me")
        );
        assert!(updated_conn.tls.has_client_key);

        let queries = store.list_saved_queries(&ws.id).expect("queries");
        assert_eq!(queries[0].body, "SELECT now();");

        // Now create a conflict: edit q-1 locally AND externally on disk
        let mut local_q = queries[0].clone();
        local_q.body = "SELECT 'local';".to_string();
        store.save_query(&local_q).expect("local query edit");
        fs::write(
            sync_dir.join("queries/health-check__q-1.sql"),
            "SELECT 'remote';\n",
        )
        .expect("remote query edit");

        let conflict_report = manager.sync_workspace(&store, &ws.id).expect("sync conflict");
        assert_eq!(conflict_report.conflicts.len(), 1);
        assert_eq!(conflict_report.conflicts[0].entity_id, "q-1");

        // Resolve conflict keeping remote
        let resolved = manager
            .resolve_conflict(
                &store,
                &ws.id,
                GitSyncEntityKind::SavedQuery,
                "q-1",
                GitSyncConflictResolution::TakeRemote,
            )
            .expect("resolve conflict");
        assert!(resolved.conflicts.is_empty());
        assert_eq!(
            store.list_saved_queries(&ws.id).unwrap()[0].body,
            "SELECT 'remote';"
        );

        let _ = fs::remove_dir_all(&sync_dir);
    }
}
