pub mod format;
pub mod git_cli;
pub mod merge;
pub mod watcher;

use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{Duration, Instant};

use secrecy::{ExposeSecret, SecretString};
use serde::{Deserialize, Serialize};

use crate::error::{RiftError, RiftResult};
use crate::models::utc_now_rfc3339;
use crate::secrets::SecretManager;
use crate::storage::{GitSyncBindingRow, SqliteStore};

use format::{
    compute_folder_fingerprint, ensure_gitignore, has_workspace_files, inspect_folder,
    read_snapshot_from_dir, snapshot_from_store, write_snapshot_to_dir, FolderInspection,
    WorkspaceSyncSnapshot,
};
use git_cli::{GitCredentials, GitRemoteUpdateInfo, GitRepoStatus, GitSyncCliResult, PullStrategy};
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

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq, Default)]
#[serde(rename_all = "kebab-case")]
pub enum GitSyncMigrationMode {
    #[default]
    MigrateToFolder,
    ImportFromFolder,
    CloneRepo,
    Merge,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct GitSyncStatus {
    pub workspace_id: String,
    pub enabled: bool,
    pub bound: bool,
    pub sync_dir: Option<String>,
    pub remote_url: Option<String>,
    pub branch: Option<String>,
    pub auto_sync: bool,
    pub auto_push: bool,
    pub auto_push_delay_secs: u64,
    pub auto_fetch: bool,
    pub auto_fetch_interval_mins: u64,
    pub fetch_snooze_mins: u64,
    pub is_pushing: bool,
    pub auth_username: Option<String>,
    pub has_credentials: bool,
    pub last_synced_at: Option<String>,
    pub last_fetched_at: Option<String>,
    pub conflicts: Vec<GitSyncConflict>,
    pub last_error: Option<String>,
    pub last_fetch_error: Option<String>,
    pub remote_update: Option<GitRemoteUpdateInfo>,
    pub git: GitRepoStatus,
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
pub struct GitSyncActionResult {
    pub status: GitSyncStatus,
    pub message: String,
    pub workspace_reloaded: bool,
    pub report: Option<GitSyncReport>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct GitSyncEvent {
    pub workspace_id: String,
    pub report: GitSyncReport,
    pub status: GitSyncStatus,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct GitRemoteUpdateEvent {
    pub workspace_id: String,
    pub info: GitRemoteUpdateInfo,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct GitSyncPullResult {
    pub cli: GitSyncCliResult,
    pub report: GitSyncReport,
    pub status: GitSyncStatus,
}

#[derive(Debug, Clone)]
pub struct AutoPushPollOutcome {
    pub workspace_id: String,
    pub status: GitSyncStatus,
    pub remote_update: Option<GitRemoteUpdateInfo>,
    pub pushed_message: Option<String>,
    pub error_message: Option<String>,
}

#[derive(Debug, Clone)]
pub struct AutoFetchPollOutcome {
    pub workspace_id: String,
    pub status: GitSyncStatus,
    pub remote_update: Option<GitRemoteUpdateInfo>,
    pub should_notify: bool,
}

#[derive(Debug)]
struct WorkspaceRuntimeState {
    conflicts: Vec<GitSyncConflict>,
    last_error: Option<String>,
    last_error_fingerprint: Option<String>,
    last_fetched_at: Option<String>,
    last_fetch_error: Option<String>,
    remote_update: Option<GitRemoteUpdateInfo>,
    pending_auto_push_since: Option<Instant>,
    auto_push_blocked_fingerprint: Option<String>,
    mutation_seq: u64,
    is_pushing: bool,
    is_fetching: bool,
    last_fetch_instant: Option<Instant>,
    startup_instant: Instant,
}

impl Default for WorkspaceRuntimeState {
    fn default() -> Self {
        Self {
            conflicts: Vec::new(),
            last_error: None,
            last_error_fingerprint: None,
            last_fetched_at: None,
            last_fetch_error: None,
            remote_update: None,
            pending_auto_push_since: None,
            auto_push_blocked_fingerprint: None,
            mutation_seq: 0,
            is_pushing: false,
            is_fetching: false,
            last_fetch_instant: None,
            startup_instant: Instant::now(),
        }
    }
}

pub struct GitSyncManager {
    sync_lock: Mutex<()>,
    runtime_by_workspace: Mutex<HashMap<String, WorkspaceRuntimeState>>,
}

impl Default for GitSyncManager {
    fn default() -> Self {
        Self::new()
    }
}

fn clean_opt(value: Option<String>) -> Option<String> {
    value
        .map(|v| v.trim().to_string())
        .filter(|v| !v.is_empty())
}

fn ensure_writable_sync_dir(dir: &Path) -> RiftResult<PathBuf> {
    if dir.as_os_str().is_empty() {
        return Err(RiftError::Validation(
            "Workspace folder path is required.".to_string(),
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

fn default_binding_row(workspace_id: &str, sync_dir: String) -> GitSyncBindingRow {
    GitSyncBindingRow {
        workspace_id: workspace_id.to_string(),
        sync_dir,
        enabled: true,
        remote_url: None,
        branch: None,
        auto_sync: true,
        auto_push: false,
        auto_push_delay_secs: 15,
        auto_fetch: false,
        auto_fetch_interval_mins: 5,
        fetch_snooze_mins: 30,
        git_auth_username: None,
        git_secret_ref: None,
        last_synced_at: None,
        last_disk_fingerprint: None,
        base_snapshot_json: "{}".to_string(),
        updated_at: utc_now_rfc3339(),
    }
}

fn load_binding_credentials(
    binding: &GitSyncBindingRow,
    secrets: Option<&SecretManager>,
) -> Option<GitCredentials> {
    let secret_mgr = secrets?;
    let secret_ref = binding.git_secret_ref.as_deref()?;
    let bundle = secret_mgr.get(secret_ref).ok().flatten()?;
    let token = bundle.git_https_token?;
    if token.expose_secret().is_empty() {
        return None;
    }
    Some(GitCredentials {
        username: binding.git_auth_username.clone().unwrap_or_default(),
        password: token,
    })
}

fn has_stored_credentials(binding: &GitSyncBindingRow, secrets: Option<&SecretManager>) -> bool {
    let Some(secret_ref) = binding.git_secret_ref.as_deref() else {
        return false;
    };
    match secrets {
        Some(mgr) => match mgr.get(secret_ref) {
            Ok(Some(bundle)) => bundle
                .git_https_token
                .is_some_and(|t| !t.expose_secret().is_empty()),
            Ok(None) => false,
            Err(_) => true,
        },
        None => true,
    }
}

fn store_git_token(
    secrets: &SecretManager,
    existing_ref: Option<&str>,
    password: SecretString,
) -> RiftResult<String> {
    let secret_ref = existing_ref
        .filter(|s| !s.trim().is_empty())
        .map(ToOwned::to_owned)
        .unwrap_or_else(|| uuid::Uuid::new_v4().to_string());
    let mut bundle = secrets.get(&secret_ref)?.unwrap_or_default();
    bundle.git_https_token = Some(password);
    secrets.set(&secret_ref, &bundle)?;
    Ok(secret_ref)
}

impl GitSyncManager {
    pub fn new() -> Self {
        Self {
            sync_lock: Mutex::new(()),
            runtime_by_workspace: Mutex::new(HashMap::new()),
        }
    }

    fn with_runtime<R>(&self, workspace_id: &str, f: impl FnOnce(&mut WorkspaceRuntimeState) -> R) -> R {
        let mut map = self
            .runtime_by_workspace
            .lock()
            .expect("git sync runtime mutex poisoned");
        let entry = map.entry(workspace_id.to_string()).or_default();
        f(entry)
    }

    fn set_conflicts(&self, workspace_id: &str, conflicts: Vec<GitSyncConflict>) {
        self.with_runtime(workspace_id, |rt| {
            rt.conflicts = conflicts;
        });
    }

    fn set_error(&self, workspace_id: &str, err: Option<String>) {
        self.with_runtime(workspace_id, |rt| {
            rt.last_error = err;
        });
    }

    pub fn clear_workspace_cache(&self, workspace_id: &str) {
        if let Ok(mut map) = self.runtime_by_workspace.lock() {
            map.remove(workspace_id);
        }
    }

    pub fn inspect_folder(folder_path: &str) -> RiftResult<FolderInspection> {
        let trimmed = folder_path.trim();
        if trimmed.is_empty() {
            return Err(RiftError::Validation(
                "Folder path cannot be empty.".to_string(),
            ));
        }
        Ok(inspect_folder(Path::new(trimmed)))
    }

    fn build_status_from_binding(
        &self,
        workspace_id: &str,
        binding: Option<&GitSyncBindingRow>,
        secrets: Option<&SecretManager>,
    ) -> GitSyncStatus {
        let (
            conflicts,
            last_error,
            last_fetched_at,
            last_fetch_error,
            remote_update,
            is_pushing,
        ) = self.with_runtime(workspace_id, |rt| {
            (
                rt.conflicts.clone(),
                rt.last_error.clone(),
                rt.last_fetched_at.clone(),
                rt.last_fetch_error.clone(),
                rt.remote_update.clone(),
                rt.is_pushing,
            )
        });

        match binding {
            Some(row) => {
                let git = if !row.sync_dir.trim().is_empty() {
                    git_cli::inspect_repo(Path::new(&row.sync_dir))
                } else {
                    GitRepoStatus {
                        git_available: git_cli::git_version().is_some(),
                        git_version: git_cli::git_version(),
                        ..GitRepoStatus::default()
                    }
                };
                GitSyncStatus {
                    workspace_id: workspace_id.to_string(),
                    enabled: row.enabled,
                    bound: row.enabled,
                    sync_dir: Some(row.sync_dir.clone()),
                    remote_url: row.remote_url.clone().or_else(|| git.remote_url.clone()),
                    branch: row.branch.clone().or_else(|| git.branch.clone()),
                    auto_sync: row.auto_sync,
                    auto_push: row.auto_push,
                    auto_push_delay_secs: row.auto_push_delay_secs,
                    auto_fetch: row.auto_fetch,
                    auto_fetch_interval_mins: row.auto_fetch_interval_mins,
                    fetch_snooze_mins: row.fetch_snooze_mins,
                    is_pushing,
                    auth_username: row.git_auth_username.clone(),
                    has_credentials: has_stored_credentials(row, secrets),
                    last_synced_at: row.last_synced_at.clone(),
                    last_fetched_at,
                    conflicts,
                    last_error,
                    last_fetch_error,
                    remote_update,
                    git,
                }
            }
            None => GitSyncStatus {
                workspace_id: workspace_id.to_string(),
                enabled: false,
                bound: false,
                sync_dir: None,
                remote_url: None,
                branch: None,
                auto_sync: false,
                auto_push: false,
                auto_push_delay_secs: 15,
                auto_fetch: false,
                auto_fetch_interval_mins: 5,
                fetch_snooze_mins: 30,
                is_pushing: false,
                auth_username: None,
                has_credentials: false,
                last_synced_at: None,
                last_fetched_at: None,
                conflicts: Vec::new(),
                last_error: None,
                last_fetch_error: None,
                remote_update: None,
                git: GitRepoStatus {
                    git_available: git_cli::git_version().is_some(),
                    git_version: git_cli::git_version(),
                    ..GitRepoStatus::default()
                },
            },
        }
    }

    pub fn status(&self, store: &SqliteStore, workspace_id: &str) -> RiftResult<GitSyncStatus> {
        let binding = store.get_git_sync_binding(workspace_id)?;
        Ok(self.build_status_from_binding(workspace_id, binding.as_ref(), None))
    }

    pub fn status_with_secrets(
        &self,
        store: &SqliteStore,
        secrets: &SecretManager,
        workspace_id: &str,
    ) -> RiftResult<GitSyncStatus> {
        let binding = store.get_git_sync_binding(workspace_id)?;
        Ok(self.build_status_from_binding(workspace_id, binding.as_ref(), Some(secrets)))
    }

    #[allow(clippy::too_many_arguments)]
    pub fn configure_and_enable(
        &self,
        store: &SqliteStore,
        secrets: &SecretManager,
        workspace_id: &str,
        folder_path: String,
        remote_url: Option<String>,
        branch: Option<String>,
        migration_mode: GitSyncMigrationMode,
        init_git: bool,
        auto_sync: bool,
        username: Option<String>,
        password: Option<String>,
    ) -> RiftResult<GitSyncActionResult> {
        let _guard = self
            .sync_lock
            .lock()
            .map_err(|_| RiftError::Internal("Git sync lock poisoned".to_string()))?;

        let _ = store.get_workspace(workspace_id)?;

        let trimmed_folder = folder_path.trim().to_string();
        if trimmed_folder.is_empty() {
            return Err(RiftError::Validation(
                "Workspace folder path is required.".to_string(),
            ));
        }

        let target_dir = PathBuf::from(&trimmed_folder);
        let clean_remote = clean_opt(remote_url);
        let clean_branch = clean_opt(branch);
        let clean_user = clean_opt(username);
        let clean_pass = password.filter(|p| !p.is_empty()).map(SecretString::from);

        let existing_binding = store.get_git_sync_binding(workspace_id)?;
        let mut next_secret_ref = existing_binding
            .as_ref()
            .and_then(|b| b.git_secret_ref.clone());
        let next_username = clean_user.or_else(|| {
            existing_binding
                .as_ref()
                .and_then(|b| b.git_auth_username.clone())
        });

        if let Some(pw) = clean_pass {
            let ref_id = store_git_token(secrets, next_secret_ref.as_deref(), pw)?;
            next_secret_ref = Some(ref_id);
        }

        let effective_creds: Option<GitCredentials> =
            next_secret_ref.as_deref().and_then(|r| {
                let bundle = secrets.get(r).ok().flatten()?;
                let token = bundle.git_https_token?;
                if token.expose_secret().is_empty() {
                    None
                } else {
                    Some(GitCredentials {
                        username: next_username.clone().unwrap_or_default(),
                        password: token,
                    })
                }
            });

        // Pre-validate workspace uniqueness once canonical dir is available
        let mut canonical_dir: Option<PathBuf> = None;
        if migration_mode != GitSyncMigrationMode::CloneRepo {
            let canon = if migration_mode == GitSyncMigrationMode::ImportFromFolder {
                if !target_dir.exists() {
                    return Err(RiftError::Validation(format!(
                        "Folder '{}' does not exist.",
                        target_dir.display()
                    )));
                }
                fs::canonicalize(&target_dir).unwrap_or_else(|_| target_dir.clone())
            } else {
                ensure_writable_sync_dir(&target_dir)?
            };
            self.assert_folder_not_bound_elsewhere(store, workspace_id, &canon)?;
            canonical_dir = Some(canon);
        } else if target_dir.exists() {
            let canon = fs::canonicalize(&target_dir).unwrap_or_else(|_| target_dir.clone());
            self.assert_folder_not_bound_elsewhere(store, workspace_id, &canon)?;
        }

        let local = snapshot_from_store(store, workspace_id)?;
        let now = utc_now_rfc3339();
        let mut workspace_reloaded = false;
        let mut conflicts = Vec::new();
        let mut pulled_count = 0usize;
        let mut pushed_count = 0usize;
        let next_base: WorkspaceSyncSnapshot;
        let message: String;

        match migration_mode {
            GitSyncMigrationMode::CloneRepo => {
                let url = clean_remote.as_deref().ok_or_else(|| {
                    RiftError::Validation(
                        "A Git repository URL is required to clone.".to_string(),
                    )
                })?;
                git_cli::clone_repo(
                    url,
                    &target_dir,
                    clean_branch.as_deref(),
                    effective_creds.as_ref(),
                )?;
                let canon = fs::canonicalize(&target_dir).unwrap_or_else(|_| target_dir.clone());
                self.assert_folder_not_bound_elsewhere(store, workspace_id, &canon)?;
                canonical_dir = Some(canon.clone());

                if has_workspace_files(&canon) {
                    let disk = read_snapshot_from_dir(&canon)?.unwrap_or_default();
                    pulled_count =
                        1 + disk.folders.len() + disk.connections.len() + disk.saved_queries.len();
                    if disk != local {
                        store.apply_sync_snapshot_to_workspace(workspace_id, &disk)?;
                        workspace_reloaded = true;
                    }
                    next_base = disk;
                    message = format!(
                        "Cloned repository and imported workspace from '{}'.",
                        canon.display()
                    );
                } else {
                    pushed_count =
                        1 + local.folders.len() + local.connections.len() + local.saved_queries.len();
                    write_snapshot_to_dir(&canon, workspace_id, &local)?;
                    next_base = local.clone();
                    message = format!(
                        "Cloned empty repository and migrated SQLite workspace to '{}'.",
                        canon.display()
                    );
                }
            }
            GitSyncMigrationMode::MigrateToFolder => {
                let canon = canonical_dir.clone().unwrap_or_else(|| target_dir.clone());
                if init_git || clean_remote.is_some() {
                    git_cli::init_repo(
                        &canon,
                        clean_remote.as_deref(),
                        clean_branch.as_deref(),
                    )?;
                }
                pushed_count =
                    1 + local.folders.len() + local.connections.len() + local.saved_queries.len();
                write_snapshot_to_dir(&canon, workspace_id, &local)?;
                next_base = local.clone();
                message = format!(
                    "Migrated SQLite workspace to '{}' and enabled Git sync.",
                    canon.display()
                );
            }
            GitSyncMigrationMode::ImportFromFolder => {
                let canon = canonical_dir.clone().unwrap_or_else(|| target_dir.clone());
                let disk = read_snapshot_from_dir(&canon)?.ok_or_else(|| {
                    RiftError::Validation(format!(
                        "No RiftDB workspace.json found in '{}'.",
                        canon.display()
                    ))
                })?;
                if init_git {
                    git_cli::init_repo(
                        &canon,
                        clean_remote.as_deref(),
                        clean_branch.as_deref(),
                    )?;
                } else if let Some(url) = clean_remote.as_deref() {
                    let repo = git_cli::inspect_repo(&canon);
                    if repo.is_git_repo {
                        git_cli::configure_origin_remote(&canon, url)?;
                    }
                }
                ensure_gitignore(&canon)?;
                pulled_count =
                    1 + disk.folders.len() + disk.connections.len() + disk.saved_queries.len();
                if disk != local {
                    store.apply_sync_snapshot_to_workspace(workspace_id, &disk)?;
                    workspace_reloaded = true;
                }
                next_base = disk;
                message = format!(
                    "Imported workspace from '{}' and enabled Git sync.",
                    canon.display()
                );
            }
            GitSyncMigrationMode::Merge => {
                let canon = canonical_dir.clone().unwrap_or_else(|| target_dir.clone());
                if init_git || clean_remote.is_some() {
                    git_cli::init_repo(
                        &canon,
                        clean_remote.as_deref(),
                        clean_branch.as_deref(),
                    )?;
                }
                let disk_opt = read_snapshot_from_dir(&canon)?;
                match disk_opt {
                    None => {
                        pushed_count = 1
                            + local.folders.len()
                            + local.connections.len()
                            + local.saved_queries.len();
                        write_snapshot_to_dir(&canon, workspace_id, &local)?;
                        next_base = local.clone();
                    }
                    Some(disk) => {
                        let empty_base = WorkspaceSyncSnapshot {
                            workspace_name: local.workspace_name.clone(),
                            ..Default::default()
                        };
                        let outcome = merge_snapshots(&empty_base, &local, &disk);
                        if outcome.target_local != local {
                            store.apply_sync_snapshot_to_workspace(
                                workspace_id,
                                &outcome.target_local,
                            )?;
                            workspace_reloaded = true;
                        }
                        if outcome.target_remote != disk || !has_workspace_files(&canon) {
                            write_snapshot_to_dir(&canon, workspace_id, &outcome.target_remote)?;
                        }
                        conflicts = outcome.conflicts;
                        pulled_count = outcome.pulled_count;
                        pushed_count = outcome.pushed_count;
                        next_base = outcome.next_base;
                    }
                }
                message = format!(
                    "Merged and enabled Git sync for '{}'.",
                    canon.display()
                );
            }
        }

        let final_dir = canonical_dir.unwrap_or(target_dir);
        let dir_str = final_dir.to_string_lossy().to_string();
        let repo = git_cli::inspect_repo(&final_dir);
        let fp = compute_folder_fingerprint(&final_dir)?;

        let mut row = existing_binding.unwrap_or_else(|| default_binding_row(workspace_id, dir_str.clone()));
        row.sync_dir = dir_str;
        row.enabled = true;
        row.remote_url = clean_remote.or(repo.remote_url).or(row.remote_url);
        row.branch = clean_branch.or(repo.branch).or(row.branch);
        row.auto_sync = auto_sync;
        row.git_auth_username = next_username;
        row.git_secret_ref = next_secret_ref;
        row.last_synced_at = Some(now.clone());
        row.last_disk_fingerprint = Some(fp);
        row.base_snapshot_json = serialize_base_snapshot(&next_base)?;
        row.updated_at = now.clone();
        store.upsert_git_sync_binding(&row)?;

        self.with_runtime(workspace_id, |rt| {
            rt.conflicts = conflicts.clone();
            rt.last_error = None;
            rt.last_error_fingerprint = None;
            rt.remote_update = None;
            rt.pending_auto_push_since = None;
            rt.auto_push_blocked_fingerprint = None;
        });

        let report = GitSyncReport {
            workspace_id: workspace_id.to_string(),
            pulled_count,
            pushed_count,
            conflicts,
            synced_at: now,
        };
        let status = self.build_status_from_binding(workspace_id, Some(&row), Some(secrets));

        Ok(GitSyncActionResult {
            status,
            message,
            workspace_reloaded,
            report: Some(report),
        })
    }

    fn assert_folder_not_bound_elsewhere(
        &self,
        store: &SqliteStore,
        workspace_id: &str,
        canonical_dir: &Path,
    ) -> RiftResult<()> {
        for existing in store.list_git_sync_bindings()? {
            if existing.workspace_id != workspace_id && existing.enabled {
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
        Ok(())
    }

    pub fn bind(
        &self,
        store: &SqliteStore,
        secrets: &SecretManager,
        workspace_id: &str,
        sync_dir: &Path,
        auto_sync: bool,
        strategy: GitSyncInitialStrategy,
    ) -> RiftResult<GitSyncReport> {
        let mode = match strategy {
            GitSyncInitialStrategy::Merge => GitSyncMigrationMode::Merge,
            GitSyncInitialStrategy::PullDisk => GitSyncMigrationMode::ImportFromFolder,
            GitSyncInitialStrategy::PushLocal => GitSyncMigrationMode::MigrateToFolder,
        };
        let res = self.configure_and_enable(
            store,
            secrets,
            workspace_id,
            sync_dir.to_string_lossy().to_string(),
            None,
            None,
            mode,
            false,
            auto_sync,
            None,
            None,
        )?;
        Ok(res.report.unwrap_or(GitSyncReport {
            workspace_id: workspace_id.to_string(),
            pulled_count: 0,
            pushed_count: 0,
            conflicts: Vec::new(),
            synced_at: utc_now_rfc3339(),
        }))
    }

    pub fn unbind(
        &self,
        store: &SqliteStore,
        secrets: &SecretManager,
        workspace_id: &str,
    ) -> RiftResult<()> {
        let _guard = self
            .sync_lock
            .lock()
            .map_err(|_| RiftError::Internal("Git sync lock poisoned".to_string()))?;
        if let Some(binding) = store.get_git_sync_binding(workspace_id)? {
            if let Some(secret_ref) = binding.git_secret_ref {
                let _ = secrets.delete(&secret_ref);
            }
        }
        store.delete_git_sync_binding(workspace_id)?;
        self.clear_workspace_cache(workspace_id);
        Ok(())
    }

    pub fn disable(
        &self,
        store: &SqliteStore,
        secrets: &SecretManager,
        workspace_id: &str,
    ) -> RiftResult<GitSyncStatus> {
        let _guard = self
            .sync_lock
            .lock()
            .map_err(|_| RiftError::Internal("Git sync lock poisoned".to_string()))?;
        if let Some(mut binding) = store.get_git_sync_binding(workspace_id)? {
            binding.enabled = false;
            binding.updated_at = utc_now_rfc3339();
            store.upsert_git_sync_binding(&binding)?;
        }
        self.with_runtime(workspace_id, |rt| {
            rt.last_error = None;
            rt.last_error_fingerprint = None;
            rt.pending_auto_push_since = None;
            rt.auto_push_blocked_fingerprint = None;
            rt.remote_update = None;
            rt.conflicts.clear();
        });
        self.status_with_secrets(store, secrets, workspace_id)
    }

    pub fn save_git_credentials(
        &self,
        store: &SqliteStore,
        secrets: &SecretManager,
        workspace_id: &str,
        username: Option<String>,
        password: Option<String>,
        clear: bool,
    ) -> RiftResult<GitSyncStatus> {
        let _guard = self
            .sync_lock
            .lock()
            .map_err(|_| RiftError::Internal("Git sync lock poisoned".to_string()))?;

        let _ = store.get_workspace(workspace_id)?;
        let existing = store.get_git_sync_binding(workspace_id)?;

        if clear {
            if let Some(mut row) = existing {
                if let Some(secret_ref) = row.git_secret_ref.take() {
                    let _ = secrets.delete(&secret_ref);
                }
                row.git_auth_username = None;
                row.updated_at = utc_now_rfc3339();
                store.upsert_git_sync_binding(&row)?;
            }
            return self.status_with_secrets(store, secrets, workspace_id);
        }

        let clean_user = clean_opt(username);
        let clean_pass = password.filter(|p| !p.is_empty()).map(SecretString::from);

        let mut row = existing.unwrap_or_else(|| {
            let mut r = default_binding_row(workspace_id, String::new());
            r.enabled = false;
            r
        });

        let has_existing_token = has_stored_credentials(&row, Some(secrets));
        if clean_pass.is_none() && !has_existing_token {
            return Err(RiftError::Validation(
                "Enter a Personal Access Token or Password to save HTTPS credentials.".to_string(),
            ));
        }

        if let Some(pw) = clean_pass {
            let ref_id = store_git_token(secrets, row.git_secret_ref.as_deref(), pw)?;
            row.git_secret_ref = Some(ref_id);
        }
        if let Some(u) = clean_user {
            row.git_auth_username = Some(u);
        } else if clear {
            row.git_auth_username = None;
        }
        row.updated_at = utc_now_rfc3339();
        store.upsert_git_sync_binding(&row)?;

        Ok(self.build_status_from_binding(workspace_id, Some(&row), Some(secrets)))
    }

    #[allow(clippy::too_many_arguments)]
    pub fn update_automation_options(
        &self,
        store: &SqliteStore,
        secrets: &SecretManager,
        workspace_id: &str,
        auto_sync: bool,
        auto_push: bool,
        auto_push_delay_secs: u64,
        auto_fetch: bool,
        auto_fetch_interval_mins: u64,
        fetch_snooze_mins: u64,
    ) -> RiftResult<GitSyncStatus> {
        let _guard = self
            .sync_lock
            .lock()
            .map_err(|_| RiftError::Internal("Git sync lock poisoned".to_string()))?;

        let _ = store.get_workspace(workspace_id)?;
        let mut row = store
            .get_git_sync_binding(workspace_id)?
            .unwrap_or_else(|| {
                let mut r = default_binding_row(workspace_id, String::new());
                r.enabled = false;
                r
            });

        let fetch_just_enabled = auto_fetch && !row.auto_fetch;
        row.auto_sync = auto_sync;
        row.auto_push = auto_push;
        row.auto_push_delay_secs = auto_push_delay_secs.clamp(5, 300);
        row.auto_fetch = auto_fetch;
        row.auto_fetch_interval_mins = auto_fetch_interval_mins.clamp(1, 240);
        row.fetch_snooze_mins = fetch_snooze_mins.clamp(5, 240);
        row.updated_at = utc_now_rfc3339();
        store.upsert_git_sync_binding(&row)?;

        self.with_runtime(workspace_id, |rt| {
            if !auto_push || !auto_sync {
                rt.pending_auto_push_since = None;
                rt.auto_push_blocked_fingerprint = None;
            }
            if fetch_just_enabled {
                rt.last_fetch_instant = None;
            }
        });

        Ok(self.build_status_from_binding(workspace_id, Some(&row), Some(secrets)))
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

    pub fn sync_direction(
        &self,
        store: &SqliteStore,
        secrets: &SecretManager,
        workspace_id: &str,
        direction: &str,
    ) -> RiftResult<GitSyncActionResult> {
        let _guard = self
            .sync_lock
            .lock()
            .map_err(|_| RiftError::Internal("Git sync lock poisoned".to_string()))?;

        match direction.trim().to_ascii_lowercase().as_str() {
            "to-disk" | "push" | "export" => {
                let mut binding = store.get_git_sync_binding(workspace_id)?.ok_or_else(|| {
                    RiftError::Validation("No Git sync workspace folder configured.".to_string())
                })?;
                if binding.sync_dir.trim().is_empty() {
                    return Err(RiftError::Validation(
                        "No Git sync workspace folder configured.".to_string(),
                    ));
                }
                let root = PathBuf::from(&binding.sync_dir);
                let local = snapshot_from_store(store, workspace_id)?;
                write_snapshot_to_dir(&root, workspace_id, &local)?;
                let fp = compute_folder_fingerprint(&root)?;
                let now = utc_now_rfc3339();
                let pushed_count =
                    1 + local.folders.len() + local.connections.len() + local.saved_queries.len();
                binding.last_synced_at = Some(now.clone());
                binding.last_disk_fingerprint = Some(fp);
                binding.base_snapshot_json = serialize_base_snapshot(&local)?;
                binding.updated_at = now.clone();
                store.upsert_git_sync_binding(&binding)?;

                self.with_runtime(workspace_id, |rt| {
                    rt.conflicts.clear();
                    rt.last_error = None;
                    rt.last_error_fingerprint = None;
                });

                let status =
                    self.build_status_from_binding(workspace_id, Some(&binding), Some(secrets));
                Ok(GitSyncActionResult {
                    status,
                    message: format!("Exported workspace files to '{}'.", root.display()),
                    workspace_reloaded: false,
                    report: Some(GitSyncReport {
                        workspace_id: workspace_id.to_string(),
                        pulled_count: 0,
                        pushed_count,
                        conflicts: Vec::new(),
                        synced_at: now,
                    }),
                })
            }
            "from-disk" | "pull" | "import" => {
                let mut binding = store.get_git_sync_binding(workspace_id)?.ok_or_else(|| {
                    RiftError::Validation("No Git sync workspace folder configured.".to_string())
                })?;
                if binding.sync_dir.trim().is_empty() {
                    return Err(RiftError::Validation(
                        "No Git sync workspace folder configured.".to_string(),
                    ));
                }
                let root = PathBuf::from(&binding.sync_dir);
                let disk = read_snapshot_from_dir(&root)?.ok_or_else(|| {
                    RiftError::Validation(format!(
                        "No RiftDB workspace.json found in '{}'.",
                        root.display()
                    ))
                })?;
                let local = snapshot_from_store(store, workspace_id)?;
                let reloaded = disk != local;
                if reloaded {
                    store.apply_sync_snapshot_to_workspace(workspace_id, &disk)?;
                }
                let fp = compute_folder_fingerprint(&root)?;
                let now = utc_now_rfc3339();
                let pulled_count =
                    1 + disk.folders.len() + disk.connections.len() + disk.saved_queries.len();
                binding.last_synced_at = Some(now.clone());
                binding.last_disk_fingerprint = Some(fp);
                binding.base_snapshot_json = serialize_base_snapshot(&disk)?;
                binding.updated_at = now.clone();
                store.upsert_git_sync_binding(&binding)?;

                self.with_runtime(workspace_id, |rt| {
                    rt.conflicts.clear();
                    rt.last_error = None;
                    rt.last_error_fingerprint = None;
                });

                let status =
                    self.build_status_from_binding(workspace_id, Some(&binding), Some(secrets));
                Ok(GitSyncActionResult {
                    status,
                    message: format!("Reloaded workspace files from '{}'.", root.display()),
                    workspace_reloaded: reloaded,
                    report: Some(GitSyncReport {
                        workspace_id: workspace_id.to_string(),
                        pulled_count,
                        pushed_count: 0,
                        conflicts: Vec::new(),
                        synced_at: now,
                    }),
                })
            }
            "merge" => {
                let report = self.sync_workspace_locked(store, workspace_id)?;
                let reloaded = report.pulled_count > 0;
                let status = self.status_with_secrets(store, secrets, workspace_id)?;
                Ok(GitSyncActionResult {
                    status,
                    message: if report.conflicts.is_empty() {
                        format!(
                            "Merged workspace (pulled {}, pushed {}).",
                            report.pulled_count, report.pushed_count
                        )
                    } else {
                        format!("{} conflict(s) require resolution.", report.conflicts.len())
                    },
                    workspace_reloaded: reloaded,
                    report: Some(report),
                })
            }
            other => Err(RiftError::Validation(format!(
                "Unsupported sync direction '{other}'. Expected 'to-disk', 'from-disk', or 'merge'."
            ))),
        }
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
            let msg = format!("Sync folder '{}' does not exist.", sync_dir.display());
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
            if outcome.target_remote != remote || !has_workspace_files(&sync_dir) {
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
            self.with_runtime(workspace_id, |rt| {
                rt.last_error_fingerprint = None;
            });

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

    pub fn git_init_workspace(
        &self,
        store: &SqliteStore,
        secrets: &SecretManager,
        workspace_id: &str,
        folder_path: Option<String>,
        remote_url: Option<String>,
        branch: Option<String>,
    ) -> RiftResult<GitSyncActionResult> {
        let _guard = self
            .sync_lock
            .lock()
            .map_err(|_| RiftError::Internal("Git sync lock poisoned".to_string()))?;

        let existing = store.get_git_sync_binding(workspace_id)?;
        let resolved_folder = clean_opt(folder_path)
            .or_else(|| {
                existing
                    .as_ref()
                    .map(|b| b.sync_dir.clone())
                    .filter(|s| !s.trim().is_empty())
            })
            .ok_or_else(|| {
                AppErrorValidation("Select a workspace folder before initializing Git.")
            })?;

        let clean_remote = clean_opt(remote_url)
            .or_else(|| existing.as_ref().and_then(|b| b.remote_url.clone()));
        let clean_branch =
            clean_opt(branch).or_else(|| existing.as_ref().and_then(|b| b.branch.clone()));

        let root = PathBuf::from(&resolved_folder);
        let repo = git_cli::init_repo(&root, clean_remote.as_deref(), clean_branch.as_deref())?;

        let mut row = existing.unwrap_or_else(|| {
            let mut r = default_binding_row(workspace_id, resolved_folder.clone());
            r.enabled = false;
            r
        });

        if row.enabled && !has_workspace_files(&root) {
            let local = snapshot_from_store(store, workspace_id)?;
            write_snapshot_to_dir(&root, workspace_id, &local)?;
            row.last_disk_fingerprint = Some(compute_folder_fingerprint(&root)?);
        }

        row.sync_dir = resolved_folder;
        row.remote_url = clean_remote.or(repo.remote_url);
        row.branch = clean_branch.or(repo.branch);
        row.updated_at = utc_now_rfc3339();
        store.upsert_git_sync_binding(&row)?;

        self.set_error(workspace_id, None);
        let status = self.build_status_from_binding(workspace_id, Some(&row), Some(secrets));
        Ok(GitSyncActionResult {
            status,
            message: format!("Initialized Git repository in '{}'.", root.display()),
            workspace_reloaded: false,
            report: None,
        })
    }

    pub fn git_fetch_workspace(
        &self,
        store: &SqliteStore,
        secrets: &SecretManager,
        workspace_id: &str,
    ) -> RiftResult<GitSyncActionResult> {
        let binding = store.get_git_sync_binding(workspace_id)?.ok_or_else(|| {
            RiftError::Validation("No Git sync workspace folder configured.".to_string())
        })?;
        if binding.sync_dir.trim().is_empty() {
            return Err(RiftError::Validation(
                "No Git sync workspace folder configured.".to_string(),
            ));
        }
        let root = PathBuf::from(&binding.sync_dir);
        let creds = load_binding_credentials(&binding, Some(secrets));

        let fetch_res = git_cli::fetch_repo(&root, creds.as_ref());
        self.with_runtime(workspace_id, |rt| {
            rt.last_fetch_instant = Some(Instant::now());
        });

        match fetch_res {
            Ok(info_opt) => {
                let now = utc_now_rfc3339();
                self.with_runtime(workspace_id, |rt| {
                    rt.last_fetched_at = Some(now);
                    rt.last_fetch_error = None;
                    rt.remote_update = info_opt.clone();
                });
                let message = match &info_opt {
                    Some(info) => format!(
                        "Found {} new commit{} on origin/{}.",
                        info.behind,
                        if info.behind == 1 { "" } else { "s" },
                        info.branch
                    ),
                    None => "Up to date with origin.".to_string(),
                };
                let status = self.status_with_secrets(store, secrets, workspace_id)?;
                Ok(GitSyncActionResult {
                    status,
                    message,
                    workspace_reloaded: false,
                    report: None,
                })
            }
            Err(err) => {
                let err_msg = err.to_string();
                self.with_runtime(workspace_id, |rt| {
                    rt.last_fetch_error = Some(err_msg);
                });
                Err(err)
            }
        }
    }

    pub fn git_pull_workspace(
        &self,
        store: &SqliteStore,
        secrets: &SecretManager,
        workspace_id: &str,
        rebase: bool,
    ) -> RiftResult<GitSyncActionResult> {
        let _guard = self
            .sync_lock
            .lock()
            .map_err(|_| RiftError::Internal("Git sync lock poisoned".to_string()))?;

        let mut binding = store.get_git_sync_binding(workspace_id)?.ok_or_else(|| {
            RiftError::Validation("No Git sync workspace folder configured.".to_string())
        })?;
        if binding.sync_dir.trim().is_empty() {
            return Err(RiftError::Validation(
                "No Git sync workspace folder configured.".to_string(),
            ));
        }

        let root = PathBuf::from(&binding.sync_dir);
        let creds = load_binding_credentials(&binding, Some(secrets));
        let strategy = if rebase {
            PullStrategy::RebaseAutostash
        } else {
            PullStrategy::FastForwardOnly
        };
        let pull_cli = git_cli::pull_repo(&root, creds.as_ref(), strategy)?;

        let mut reloaded = false;
        let mut report_opt = None;
        if has_workspace_files(&root) {
            let report = self.sync_workspace_locked(store, workspace_id)?;
            reloaded = report.pulled_count > 0;
            report_opt = Some(report);
            // Reload binding updated by sync_workspace_locked
            binding = store.get_git_sync_binding(workspace_id)?.unwrap_or(binding);
        }

        let repo = git_cli::inspect_repo(&root);
        let fp = compute_folder_fingerprint(&root)?;
        let now = utc_now_rfc3339();
        binding.last_synced_at = Some(now.clone());
        binding.last_disk_fingerprint = Some(fp);
        binding.branch = repo.branch.or(binding.branch);
        binding.remote_url = repo.remote_url.or(binding.remote_url);
        binding.updated_at = now.clone();
        store.upsert_git_sync_binding(&binding)?;

        self.with_runtime(workspace_id, |rt| {
            rt.last_fetched_at = Some(now);
            rt.last_error = None;
            rt.last_fetch_error = None;
            rt.remote_update = None;
            rt.auto_push_blocked_fingerprint = None;
        });

        let status = self.build_status_from_binding(workspace_id, Some(&binding), Some(secrets));
        Ok(GitSyncActionResult {
            status,
            message: pull_cli.summary,
            workspace_reloaded: reloaded,
            report: report_opt,
        })
    }

    pub fn git_commit_push_workspace(
        &self,
        store: &SqliteStore,
        secrets: &SecretManager,
        workspace_id: &str,
        message: String,
        push: bool,
    ) -> RiftResult<GitSyncActionResult> {
        let _guard = self
            .sync_lock
            .lock()
            .map_err(|_| RiftError::Internal("Git sync lock poisoned".to_string()))?;

        let mut binding = store.get_git_sync_binding(workspace_id)?.ok_or_else(|| {
            RiftError::Validation("No Git sync workspace folder configured.".to_string())
        })?;
        if binding.sync_dir.trim().is_empty() {
            return Err(RiftError::Validation(
                "No Git sync workspace folder configured.".to_string(),
            ));
        }

        let root = PathBuf::from(&binding.sync_dir);
        if binding.enabled {
            let local = snapshot_from_store(store, workspace_id)?;
            write_snapshot_to_dir(&root, workspace_id, &local)?;
            let fp = compute_folder_fingerprint(&root)?;
            let now = utc_now_rfc3339();
            binding.last_disk_fingerprint = Some(fp);
            binding.last_synced_at = Some(now.clone());
            binding.base_snapshot_json = serialize_base_snapshot(&local)?;
            binding.updated_at = now;
            store.upsert_git_sync_binding(&binding)?;
        }

        let creds = load_binding_credentials(&binding, Some(secrets));
        let cli = git_cli::commit_and_push(&root, &message, push, creds.as_ref())?;

        self.with_runtime(workspace_id, |rt| {
            rt.last_error = None;
            rt.pending_auto_push_since = None;
            rt.auto_push_blocked_fingerprint = None;
            if push {
                let repo = git_cli::inspect_repo(&root);
                if repo.behind == 0 {
                    rt.remote_update = None;
                }
            }
        });

        let status = self.build_status_from_binding(workspace_id, Some(&binding), Some(secrets));
        Ok(GitSyncActionResult {
            status,
            message: cli.summary,
            workspace_reloaded: false,
            report: None,
        })
    }

    pub fn notify_local_change(&self, store: &SqliteStore, workspace_id: &str) {
        let Ok(Some(binding)) = store.get_git_sync_binding(workspace_id) else {
            return;
        };
        if !binding.enabled || !binding.auto_sync {
            return;
        }
        match self.sync_workspace(store, workspace_id) {
            Ok(_) => {
                self.with_runtime(workspace_id, |rt| {
                    rt.mutation_seq = rt.mutation_seq.wrapping_add(1);
                    if binding.auto_push {
                        rt.pending_auto_push_since = Some(Instant::now());
                        rt.auto_push_blocked_fingerprint = None;
                    }
                });
            }
            Err(err) => {
                tracing::debug!(
                    workspace_id = %workspace_id,
                    error = %err,
                    "Auto-sync after local change failed"
                );
            }
        }
    }

    pub fn poll_auto_push(
        &self,
        store: &SqliteStore,
        secrets: &SecretManager,
        workspace_id: &str,
        on_push_start: impl FnOnce(GitSyncStatus),
    ) -> Option<AutoPushPollOutcome> {
        let binding = store.get_git_sync_binding(workspace_id).ok().flatten()?;
        if !binding.enabled || !binding.auto_sync || !binding.auto_push {
            return None;
        }
        if binding.sync_dir.trim().is_empty() {
            return None;
        }
        let root = PathBuf::from(&binding.sync_dir);

        let seq_opt: Option<u64> = self.with_runtime(workspace_id, |rt| {
            if rt.is_pushing {
                return None;
            }
            let since = rt.pending_auto_push_since?;
            let delay = Duration::from_secs(binding.auto_push_delay_secs.max(5));
            if since.elapsed() < delay {
                return None;
            }
            if let Ok(fp_now) = compute_folder_fingerprint(&root) {
                if rt.auto_push_blocked_fingerprint.as_deref() == Some(fp_now.as_str()) {
                    rt.pending_auto_push_since = None;
                    return None;
                }
            }
            let repo = git_cli::inspect_repo(&root);
            if !repo.is_git_repo || (repo.remote_url.is_none() && !repo.has_remote) {
                rt.pending_auto_push_since = None;
                return None;
            }
            rt.is_pushing = true;
            Some(rt.mutation_seq)
        });

        let seq = seq_opt?;
        on_push_start(self.build_status_from_binding(workspace_id, Some(&binding), Some(secrets)));

        let fp_after_write = {
            let _guard = self.sync_lock.lock().ok();
            let write_res = (|| -> RiftResult<String> {
                let local = snapshot_from_store(store, workspace_id)?;
                write_snapshot_to_dir(&root, workspace_id, &local)?;
                let fp = compute_folder_fingerprint(&root)?;
                if let Ok(Some(mut latest)) = store.get_git_sync_binding(workspace_id) {
                    latest.last_disk_fingerprint = Some(fp.clone());
                    latest.base_snapshot_json = serialize_base_snapshot(&local)?;
                    latest.updated_at = utc_now_rfc3339();
                    let _ = store.upsert_git_sync_binding(&latest);
                }
                Ok(fp)
            })();
            match write_res {
                Ok(fp) => Some(fp),
                Err(err) => {
                    let msg = err.to_string();
                    self.with_runtime(workspace_id, |rt| {
                        rt.is_pushing = false;
                        rt.last_error = Some(msg.clone());
                        if rt.mutation_seq == seq {
                            rt.pending_auto_push_since = None;
                        }
                    });
                    let status =
                        self.build_status_from_binding(workspace_id, Some(&binding), Some(secrets));
                    return Some(AutoPushPollOutcome {
                        workspace_id: workspace_id.to_string(),
                        status,
                        remote_update: None,
                        pushed_message: None,
                        error_message: Some(msg),
                    });
                }
            }
        };

        let creds = load_binding_credentials(&binding, Some(secrets));
        let push_res = git_cli::commit_and_push(
            &root,
            "chore(riftdb): auto-sync workspace",
            true,
            creds.as_ref(),
        );

        let fetched_remote = match &push_res {
            Err(err) if git_cli::is_non_fast_forward_error(err) => {
                git_cli::fetch_repo(&root, creds.as_ref()).ok().flatten()
            }
            _ => None,
        };

        let outcome_meta = match &push_res {
            Ok(cli) => {
                let now = utc_now_rfc3339();
                if let Ok(Some(mut latest)) = store.get_git_sync_binding(workspace_id) {
                    latest.last_synced_at = Some(now.clone());
                    if let Some(ref fp) = fp_after_write {
                        latest.last_disk_fingerprint = Some(fp.clone());
                    }
                    latest.updated_at = now;
                    let _ = store.upsert_git_sync_binding(&latest);
                }
                self.with_runtime(workspace_id, |rt| {
                    rt.is_pushing = false;
                    rt.last_error = None;
                    rt.auto_push_blocked_fingerprint = None;
                    if rt.mutation_seq == seq {
                        rt.pending_auto_push_since = None;
                    }
                });
                let pushed_note = if cli.summary.contains("Pushed to origin") {
                    Some(cli.summary.clone())
                } else {
                    None
                };
                (None, pushed_note, None)
            }
            Err(err) => {
                let err_str = err.to_string();
                let now = utc_now_rfc3339();
                self.with_runtime(workspace_id, |rt| {
                    rt.is_pushing = false;
                    rt.last_error = Some(err_str.clone());
                    rt.auto_push_blocked_fingerprint = fp_after_write.clone();
                    if rt.mutation_seq == seq {
                        rt.pending_auto_push_since = None;
                    }
                    if let Some(ref info) = fetched_remote {
                        rt.remote_update = Some(info.clone());
                        rt.last_fetched_at = Some(now);
                        rt.last_fetch_error = None;
                    }
                });
                (fetched_remote, None, Some(err_str))
            }
        };

        let status = self
            .status_with_secrets(store, secrets, workspace_id)
            .unwrap_or_else(|_| {
                self.build_status_from_binding(workspace_id, Some(&binding), Some(secrets))
            });

        Some(AutoPushPollOutcome {
            workspace_id: workspace_id.to_string(),
            status,
            remote_update: outcome_meta.0,
            pushed_message: outcome_meta.1,
            error_message: outcome_meta.2,
        })
    }

    pub fn poll_auto_fetch(
        &self,
        store: &SqliteStore,
        secrets: &SecretManager,
        workspace_id: &str,
    ) -> Option<AutoFetchPollOutcome> {
        let binding = store.get_git_sync_binding(workspace_id).ok().flatten()?;
        if !binding.enabled || !binding.auto_fetch {
            return None;
        }
        if binding.sync_dir.trim().is_empty() {
            return None;
        }
        let root = PathBuf::from(&binding.sync_dir);

        let check_meta: Option<(Option<String>, bool)> = self.with_runtime(workspace_id, |rt| {
            if rt.is_fetching {
                return None;
            }
            let due = match rt.last_fetch_instant {
                None => rt.startup_instant.elapsed() >= Duration::from_secs(5),
                Some(last) => {
                    let interval = Duration::from_secs(binding.auto_fetch_interval_mins.max(1) * 60);
                    last.elapsed() >= interval
                }
            };
            if !due {
                return None;
            }
            let repo = git_cli::inspect_repo(&root);
            if !repo.is_git_repo || (repo.remote_url.is_none() && !repo.has_remote) {
                rt.last_fetch_instant = Some(Instant::now());
                return None;
            }
            rt.is_fetching = true;
            let prev_head = rt.remote_update.as_ref().map(|u| u.remote_head.clone());
            let prev_had_err = rt.last_fetch_error.is_some();
            Some((prev_head, prev_had_err))
        });

        let (prev_head, prev_had_err) = check_meta?;
        let creds = load_binding_credentials(&binding, Some(secrets));
        let fetch_res = git_cli::fetch_repo(&root, creds.as_ref());

        match fetch_res {
            Ok(info_opt) => {
                let new_head = info_opt.as_ref().map(|u| u.remote_head.clone());
                let should_notify = info_opt.is_some() && new_head != prev_head;
                let now = utc_now_rfc3339();
                self.with_runtime(workspace_id, |rt| {
                    rt.is_fetching = false;
                    rt.last_fetch_instant = Some(Instant::now());
                    rt.last_fetched_at = Some(now);
                    rt.last_fetch_error = None;
                    rt.remote_update = info_opt.clone();
                });
                if should_notify || new_head != prev_head || prev_had_err {
                    let status = self
                        .status_with_secrets(store, secrets, workspace_id)
                        .unwrap_or_else(|_| {
                            self.build_status_from_binding(
                                workspace_id,
                                Some(&binding),
                                Some(secrets),
                            )
                        });
                    Some(AutoFetchPollOutcome {
                        workspace_id: workspace_id.to_string(),
                        status,
                        remote_update: info_opt,
                        should_notify,
                    })
                } else {
                    None
                }
            }
            Err(err) => {
                let err_msg = err.to_string();
                let cached_update = self.with_runtime(workspace_id, |rt| {
                    rt.is_fetching = false;
                    rt.last_fetch_instant = Some(Instant::now());
                    rt.last_fetch_error = Some(err_msg);
                    rt.remote_update.clone()
                });
                let status = self
                    .status_with_secrets(store, secrets, workspace_id)
                    .unwrap_or_else(|_| {
                        self.build_status_from_binding(workspace_id, Some(&binding), Some(secrets))
                    });
                Some(AutoFetchPollOutcome {
                    workspace_id: workspace_id.to_string(),
                    status,
                    remote_update: cached_update,
                    should_notify: false,
                })
            }
        }
    }
}

#[allow(non_snake_case)]
fn AppErrorValidation(msg: &str) -> RiftError {
    RiftError::Validation(msg.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::models::{
        ConnectionFolder, ConnectionProfile, EngineKind, EnvironmentTag, SavedQuery, SshConfig,
        TlsConfig,
    };
    use crate::secrets::InMemorySecretStore;

    fn test_secrets() -> SecretManager {
        SecretManager::with_store(
            Box::new(InMemorySecretStore::new()),
            PathBuf::from("unused-gitsync-vault.enc"),
        )
    }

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
        let secrets = test_secrets();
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
                target_table: None,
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
                &secrets,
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

        let updated_conn = store.get_connection("c-1").expect("get c-1");
        assert_eq!(updated_conn.host, "db.v2.internal");
        assert_eq!(
            updated_conn.secret_ref.as_deref(),
            Some("secret-uuid-keep-me")
        );
        assert!(updated_conn.tls.has_client_key);

        let queries = store.list_saved_queries(&ws.id).expect("queries");
        assert_eq!(queries[0].body, "SELECT now();");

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

    #[test]
    fn configure_credentials_automation_and_auto_push_fetch_work_without_plaintext_secrets() {
        let store = SqliteStore::open_in_memory().expect("open sqlite");
        let secrets = test_secrets();
        let ws = store.list_workspaces().expect("ws").remove(0);

        store
            .save_connection(&sample_conn("c-1", &ws.id, "Stage DB", "stage.internal"))
            .expect("conn");

        let base = std::env::temp_dir().join(format!("riftdb-parity-{}", uuid::Uuid::new_v4()));
        let bare = base.join("origin.git");
        let dir_a = base.join("ws-a");
        let dir_b = base.join("ws-b");
        fs::create_dir_all(&bare).expect("bare");
        std::process::Command::new("git")
            .args(["init", "--bare"])
            .current_dir(&bare)
            .output()
            .expect("bare init");

        let manager = GitSyncManager::new();

        // Inspect empty/nonexistent folder
        let insp = GitSyncManager::inspect_folder(&dir_a.to_string_lossy()).expect("inspect");
        assert!(!insp.exists);
        assert!(insp.is_empty);

        // MigrateToFolder with init_git + credentials -> token stored ONLY in SecretManager
        let res = manager
            .configure_and_enable(
                &store,
                &secrets,
                &ws.id,
                dir_a.to_string_lossy().to_string(),
                Some(bare.to_string_lossy().to_string()),
                Some("main".to_string()),
                GitSyncMigrationMode::MigrateToFolder,
                true,
                true,
                Some("alice".to_string()),
                Some("pat_secret_abc".to_string()),
            )
            .expect("configure MigrateToFolder");
        assert!(res.status.enabled);
        assert!(res.status.has_credentials);
        assert_eq!(res.status.auth_username.as_deref(), Some("alice"));

        let binding = store.get_git_sync_binding(&ws.id).unwrap().unwrap();
        let sec_ref = binding.git_secret_ref.clone().expect("git_secret_ref");
        let bundle = secrets.get(&sec_ref).unwrap().unwrap();
        assert_eq!(
            bundle.git_https_token.unwrap().expose_secret(),
            "pat_secret_abc"
        );
        // Ensure zero plaintext credentials files in sync folder
        assert!(!dir_a.join("git-sync-credentials.json").exists());

        // Set git identity and push initial commit
        let _ = std::process::Command::new("git")
            .args(["config", "user.name", "Tester"])
            .current_dir(&dir_a)
            .output();
        let _ = std::process::Command::new("git")
            .args(["config", "user.email", "tester@riftdb.local"])
            .current_dir(&dir_a)
            .output();
        let pushed = manager
            .git_commit_push_workspace(&store, &secrets, &ws.id, "chore: initial".to_string(), true)
            .expect("initial commit & push");
        assert!(pushed.message.contains("Pushed to origin."));

        // Automation options update & clamping
        let opts = manager
            .update_automation_options(&store, &secrets, &ws.id, true, true, 2, true, 1, 2)
            .expect("update automation");
        assert!(opts.auto_push);
        assert_eq!(opts.auto_push_delay_secs, 5); // clamped >= 5
        assert!(opts.auto_fetch);
        assert_eq!(opts.auto_fetch_interval_mins, 1);
        assert_eq!(opts.fetch_snooze_mins, 5); // clamped >= 5

        // CloneRepo into a second workspace
        let ws2 = store.create_workspace("Clone WS").expect("ws2");
        let cloned = manager
            .configure_and_enable(
                &store,
                &secrets,
                &ws2.id,
                dir_b.to_string_lossy().to_string(),
                Some(bare.to_string_lossy().to_string()),
                Some("main".to_string()),
                GitSyncMigrationMode::CloneRepo,
                false,
                true,
                None,
                None,
            )
            .expect("clone into ws2");
        assert!(cloned.workspace_reloaded);
        assert_eq!(store.list_connections(&ws2.id).unwrap().len(), 1);

        // Make local mutation in ws1 and simulate elapsed quiet delay for poll_auto_push
        store
            .save_query(&SavedQuery {
                id: "q-auto".to_string(),
                workspace_id: ws.id.clone(),
                connection_id: Some("c-1".to_string()),
                folder_name: None,
                target_table: None,
                title: "Auto Push Query".to_string(),
                engine: EngineKind::Postgres,
                body: "SELECT 42;".to_string(),
                sort_order: 0,
                created_at: String::new(),
                updated_at: String::new(),
            })
            .expect("save q-auto");
        manager.notify_local_change(&store, &ws.id);
        manager.with_runtime(&ws.id, |rt| {
            rt.pending_auto_push_since = Some(Instant::now() - Duration::from_secs(20));
        });
        let mut saw_push_start = false;
        let auto_push_out = manager
            .poll_auto_push(&store, &secrets, &ws.id, |s| {
                saw_push_start = s.is_pushing;
            })
            .expect("auto push outcome");
        assert!(saw_push_start);
        assert!(auto_push_out.error_message.is_none());
        assert!(auto_push_out
            .pushed_message
            .as_deref()
            .unwrap_or("")
            .contains("Pushed to origin."));

        // Auto-fetch in ws2 discovers incoming commit from ws1
        let _ = manager
            .update_automation_options(&store, &secrets, &ws2.id, true, false, 15, true, 1, 30)
            .expect("enable auto_fetch ws2");
        manager.with_runtime(&ws2.id, |rt| {
            rt.startup_instant = Instant::now() - Duration::from_secs(10);
        });
        let fetch_out = manager
            .poll_auto_fetch(&store, &secrets, &ws2.id)
            .expect("auto fetch outcome");
        assert!(fetch_out.should_notify);
        let remote_info = fetch_out.remote_update.expect("remote update info");
        assert_eq!(remote_info.behind, 1);
        assert_eq!(
            remote_info.commits[0].message,
            "chore(riftdb): auto-sync workspace"
        );

        // Disable preserves config
        let disabled = manager
            .disable(&store, &secrets, &ws.id)
            .expect("disable");
        assert!(!disabled.enabled);
        assert!(disabled.has_credentials);

        // Clear credentials removes from SecretManager
        let cleared = manager
            .save_git_credentials(&store, &secrets, &ws.id, None, None, true)
            .expect("clear creds");
        assert!(!cleared.has_credentials);
        assert!(secrets.get(&sec_ref).unwrap().is_none());

        let _ = fs::remove_dir_all(&base);
    }
}
