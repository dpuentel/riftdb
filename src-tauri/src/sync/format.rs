use std::collections::{BTreeMap, HashSet};
use std::fs;
use std::path::Path;

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

use super::git_cli::{inspect_repo, GitRepoStatus};
use crate::error::{RiftError, RiftResult};
use crate::models::{ConnectionProfile, EngineKind, EnvironmentTag};
use crate::storage::portability::{sanitize_options_value, ExportedSshConfig, ExportedTlsConfig};
use crate::storage::SqliteStore;

pub const GIT_SYNC_SCHEMA_VERSION: &str = "riftdb.gitsync.v1";

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct SyncFolder {
    pub id: String,
    pub parent_id: Option<String>,
    pub name: String,
    pub sort_order: i32,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct SyncConnection {
    pub id: String,
    pub folder_id: Option<String>,
    pub name: String,
    pub engine: EngineKind,
    pub environment: EnvironmentTag,
    pub host: String,
    pub port: u16,
    pub database_name: Option<String>,
    pub username: Option<String>,
    pub tls: ExportedTlsConfig,
    pub ssh: ExportedSshConfig,
    pub read_only: bool,
    pub options: serde_json::Value,
    pub sort_order: i32,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct SyncSavedQuery {
    pub id: String,
    pub connection_id: Option<String>,
    pub folder_name: Option<String>,
    #[serde(default)]
    pub target_table: Option<String>,
    pub title: String,
    pub engine: EngineKind,
    pub body: String,
    #[serde(default)]
    pub sort_order: i32,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Default)]
pub struct WorkspaceSyncSnapshot {
    pub workspace_name: String,
    #[serde(default)]
    pub folders: BTreeMap<String, SyncFolder>,
    #[serde(default)]
    pub connections: BTreeMap<String, SyncConnection>,
    #[serde(default)]
    pub saved_queries: BTreeMap<String, SyncSavedQuery>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct WorkspaceManifestFile {
    schema_version: String,
    workspace_id: String,
    name: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct FoldersManifestFile {
    schema_version: String,
    folders: Vec<SyncFolder>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct ConnectionManifestFile {
    schema_version: String,
    #[serde(flatten)]
    connection: SyncConnection,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct SavedQueryMetaFile {
    schema_version: String,
    id: String,
    connection_id: Option<String>,
    folder_name: Option<String>,
    #[serde(default)]
    target_table: Option<String>,
    title: String,
    engine: EngineKind,
    #[serde(default)]
    sort_order: i32,
}

pub fn canonicalize_json(value: &serde_json::Value) -> serde_json::Value {
    match value {
        serde_json::Value::Object(map) => {
            let mut sorted: BTreeMap<String, serde_json::Value> = BTreeMap::new();
            for (k, v) in map {
                sorted.insert(k.clone(), canonicalize_json(v));
            }
            let mut out = serde_json::Map::new();
            for (k, v) in sorted {
                out.insert(k, v);
            }
            serde_json::Value::Object(out)
        }
        serde_json::Value::Array(items) => {
            serde_json::Value::Array(items.iter().map(canonicalize_json).collect())
        }
        other => other.clone(),
    }
}

pub fn normalize_query_body(body: &str) -> String {
    let lf = body.replace("\r\n", "\n");
    lf.trim_end_matches('\n').to_string()
}

pub fn query_extension(engine: EngineKind) -> &'static str {
    match engine {
        EngineKind::Postgres | EngineKind::Mysql | EngineKind::Mariadb => "sql",
        EngineKind::Mongo => "mql",
        EngineKind::Redis => "redis",
    }
}

fn engine_from_extension(ext: &str) -> Option<EngineKind> {
    match ext.to_ascii_lowercase().as_str() {
        "sql" => Some(EngineKind::Postgres),
        "mql" => Some(EngineKind::Mongo),
        "redis" => Some(EngineKind::Redis),
        _ => None,
    }
}

pub fn slugify_filename(name: &str) -> String {
    let mut slug = String::new();
    let mut last_dash = false;
    for ch in name.chars() {
        let lower = ch.to_ascii_lowercase();
        if lower.is_ascii_alphanumeric() {
            slug.push(lower);
            last_dash = false;
        } else if !last_dash && !slug.is_empty() {
            slug.push('-');
            last_dash = true;
        }
        if slug.len() >= 40 {
            break;
        }
    }
    let trimmed = slug.trim_matches('-').to_string();
    if trimmed.is_empty() {
        "item".to_string()
    } else {
        trimmed
    }
}

pub fn safe_id_fragment(id: &str) -> String {
    let frag: String = id
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || *c == '-' || *c == '_')
        .take(64)
        .collect();
    if frag.is_empty() {
        "id".to_string()
    } else {
        frag
    }
}

fn to_sync_connection(profile: &ConnectionProfile) -> SyncConnection {
    SyncConnection {
        id: profile.id.clone(),
        folder_id: profile.folder_id.clone(),
        name: profile.name.trim().to_string(),
        engine: profile.engine,
        environment: profile.environment,
        host: profile.host.clone(),
        port: profile.port,
        database_name: profile.database_name.clone(),
        username: profile.username.clone(),
        tls: ExportedTlsConfig {
            mode: profile.tls.mode,
            ca_cert_path: profile.tls.ca_cert_path.clone(),
            client_cert_path: profile.tls.client_cert_path.clone(),
        },
        ssh: ExportedSshConfig {
            enabled: profile.ssh.enabled,
            host: profile.ssh.host.clone(),
            port: profile.ssh.port,
            username: profile.ssh.username.clone(),
            auth_method: profile.ssh.auth_method,
            private_key_path: profile.ssh.private_key_path.clone(),
            known_host_fingerprint: profile.ssh.known_host_fingerprint.clone(),
        },
        read_only: profile.read_only,
        options: canonicalize_json(&sanitize_options_value(&profile.options)),
        sort_order: profile.sort_order,
    }
}

pub fn snapshot_from_store(
    store: &SqliteStore,
    workspace_id: &str,
) -> RiftResult<WorkspaceSyncSnapshot> {
    let ws = store.get_workspace(workspace_id)?;

    let mut folders = BTreeMap::new();
    for f in store.list_folders(workspace_id)? {
        folders.insert(
            f.id.clone(),
            SyncFolder {
                id: f.id,
                parent_id: f.parent_id,
                name: f.name.trim().to_string(),
                sort_order: f.sort_order,
            },
        );
    }

    let mut connections = BTreeMap::new();
    for c in store.list_connections(workspace_id)? {
        let sync_conn = to_sync_connection(&c);
        connections.insert(sync_conn.id.clone(), sync_conn);
    }

    let mut saved_queries = BTreeMap::new();
    for sq in store.list_saved_queries(workspace_id)? {
        saved_queries.insert(
            sq.id.clone(),
            SyncSavedQuery {
                id: sq.id,
                connection_id: sq.connection_id,
                folder_name: sq.folder_name,
                target_table: sq.target_table,
                title: sq.title.trim().to_string(),
                engine: sq.engine,
                body: normalize_query_body(&sq.body),
                sort_order: sq.sort_order,
            },
        );
    }

    Ok(WorkspaceSyncSnapshot {
        workspace_name: ws.name.trim().to_string(),
        folders,
        connections,
        saved_queries,
    })
}

fn write_if_changed(path: &Path, bytes: &[u8]) -> RiftResult<()> {
    if let Ok(existing) = fs::read(path) {
        if existing == bytes {
            return Ok(());
        }
    }
    fs::write(path, bytes).map_err(|e| {
        RiftError::Storage(format!(
            "Failed writing sync file '{}': {e}",
            path.display()
        ))
    })
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct FolderInspection {
    pub exists: bool,
    pub is_empty: bool,
    pub has_riftdb_workspace: bool,
    pub folder_count: usize,
    pub connection_count: usize,
    pub saved_query_count: usize,
    pub git: GitRepoStatus,
}

const GITIGNORE_HEADER: &str =
    "# RiftDB Git Sync — never commit local credentials or runtime files";
const GITIGNORE_ENTRIES: &[&str] = &[
    "*.sqlite*",
    "*.db",
    "*.db-wal",
    "*.db-shm",
    "vault.enc",
    ".riftdb-sync-probe",
    ".DS_Store",
    "Thumbs.db",
];

pub fn ensure_gitignore(sync_dir: &Path) -> RiftResult<()> {
    fs::create_dir_all(sync_dir)
        .map_err(|e| RiftError::Storage(format!("Failed creating sync dir: {e}")))?;
    let path = sync_dir.join(".gitignore");
    let existing = fs::read_to_string(&path).unwrap_or_default();
    let existing_lines: HashSet<String> = existing
        .lines()
        .map(|l| l.trim().to_string())
        .filter(|l| !l.is_empty())
        .collect();

    let mut missing: Vec<&str> = Vec::new();
    for entry in GITIGNORE_ENTRIES {
        if !existing_lines.contains(*entry) {
            missing.push(entry);
        }
    }

    if !path.exists() {
        let mut content = format!("{GITIGNORE_HEADER}\n");
        for entry in GITIGNORE_ENTRIES {
            content.push_str(entry);
            content.push('\n');
        }
        fs::write(&path, content)
            .map_err(|e| RiftError::Storage(format!("Failed writing .gitignore: {e}")))?;
    } else if !missing.is_empty() {
        let mut updated = existing;
        if !updated.ends_with('\n') && !updated.is_empty() {
            updated.push('\n');
        }
        if !existing_lines.contains(GITIGNORE_HEADER) {
            updated.push_str(GITIGNORE_HEADER);
            updated.push('\n');
        }
        for entry in missing {
            updated.push_str(entry);
            updated.push('\n');
        }
        fs::write(&path, updated)
            .map_err(|e| RiftError::Storage(format!("Failed updating .gitignore: {e}")))?;
    }
    Ok(())
}

pub fn has_workspace_files(sync_dir: &Path) -> bool {
    sync_dir.join("workspace.json").is_file()
}

pub fn inspect_folder(dir: &Path) -> FolderInspection {
    let exists = dir.exists() && dir.is_dir();
    let is_empty = if !exists {
        true
    } else {
        fs::read_dir(dir)
            .ok()
            .and_then(|mut rd| rd.next())
            .is_none()
    };
    let has_riftdb_workspace = exists && has_workspace_files(dir);
    let snapshot_counts = if has_riftdb_workspace {
        read_snapshot_from_dir(dir)
            .ok()
            .flatten()
            .map(|s| (s.folders.len(), s.connections.len(), s.saved_queries.len()))
            .unwrap_or((0, 0, 0))
    } else {
        (0, 0, 0)
    };
    let git = inspect_repo(dir);

    FolderInspection {
        exists,
        is_empty,
        has_riftdb_workspace,
        folder_count: snapshot_counts.0,
        connection_count: snapshot_counts.1,
        saved_query_count: snapshot_counts.2,
        git,
    }
}

fn serialize_pretty_lf<T: Serialize>(value: &T) -> RiftResult<Vec<u8>> {
    let mut s = serde_json::to_string_pretty(value)
        .map_err(|e| RiftError::Storage(format!("Failed serializing sync JSON: {e}")))?;
    s.push('\n');
    Ok(s.into_bytes())
}

pub fn write_snapshot_to_dir(
    sync_dir: &Path,
    workspace_id: &str,
    snapshot: &WorkspaceSyncSnapshot,
) -> RiftResult<()> {
    let conns_dir = sync_dir.join("connections");
    let queries_dir = sync_dir.join("queries");
    fs::create_dir_all(&conns_dir).map_err(|e| {
        RiftError::Storage(format!("Failed creating connections sync dir: {e}"))
    })?;
    fs::create_dir_all(&queries_dir)
        .map_err(|e| RiftError::Storage(format!("Failed creating queries sync dir: {e}")))?;

    ensure_gitignore(sync_dir)?;

    let ws_manifest = WorkspaceManifestFile {
        schema_version: GIT_SYNC_SCHEMA_VERSION.to_string(),
        workspace_id: workspace_id.to_string(),
        name: snapshot.workspace_name.clone(),
    };
    write_if_changed(&sync_dir.join("workspace.json"), &serialize_pretty_lf(&ws_manifest)?)?;

    let mut sorted_folders: Vec<SyncFolder> = snapshot.folders.values().cloned().collect();
    sorted_folders.sort_by(|a, b| {
        a.sort_order
            .cmp(&b.sort_order)
            .then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase()))
            .then_with(|| a.id.cmp(&b.id))
    });
    let folders_manifest = FoldersManifestFile {
        schema_version: GIT_SYNC_SCHEMA_VERSION.to_string(),
        folders: sorted_folders,
    };
    write_if_changed(
        &sync_dir.join("folders.json"),
        &serialize_pretty_lf(&folders_manifest)?,
    )?;

    let mut expected_conn_files: HashSet<String> = HashSet::new();
    for conn in snapshot.connections.values() {
        let filename = format!(
            "{}__{}.json",
            slugify_filename(&conn.name),
            safe_id_fragment(&conn.id)
        );
        expected_conn_files.insert(filename.clone());
        let mut sanitized = conn.clone();
        sanitized.options = canonicalize_json(&sanitize_options_value(&conn.options));
        let manifest = ConnectionManifestFile {
            schema_version: GIT_SYNC_SCHEMA_VERSION.to_string(),
            connection: sanitized,
        };
        write_if_changed(&conns_dir.join(&filename), &serialize_pretty_lf(&manifest)?)?;
    }
    remove_stale_files(&conns_dir, &expected_conn_files)?;

    let mut expected_query_files: HashSet<String> = HashSet::new();
    for sq in snapshot.saved_queries.values() {
        let stem = format!(
            "{}__{}",
            slugify_filename(&sq.title),
            safe_id_fragment(&sq.id)
        );
        let body_filename = format!("{stem}.{}", query_extension(sq.engine));
        let meta_filename = format!("{stem}.meta.json");
        expected_query_files.insert(body_filename.clone());
        expected_query_files.insert(meta_filename.clone());

        let mut body_bytes = normalize_query_body(&sq.body).into_bytes();
        body_bytes.push(b'\n');
        write_if_changed(&queries_dir.join(&body_filename), &body_bytes)?;

        let meta = SavedQueryMetaFile {
            schema_version: GIT_SYNC_SCHEMA_VERSION.to_string(),
            id: sq.id.clone(),
            connection_id: sq.connection_id.clone(),
            folder_name: sq.folder_name.clone(),
            target_table: sq.target_table.clone(),
            title: sq.title.clone(),
            engine: sq.engine,
            sort_order: sq.sort_order,
        };
        write_if_changed(&queries_dir.join(&meta_filename), &serialize_pretty_lf(&meta)?)?;
    }
    remove_stale_files(&queries_dir, &expected_query_files)?;

    Ok(())
}

fn remove_stale_files(dir: &Path, expected: &HashSet<String>) -> RiftResult<()> {
    let entries = fs::read_dir(dir)
        .map_err(|e| RiftError::Storage(format!("Failed reading sync dir '{}': {e}", dir.display())))?;
    for entry in entries {
        let entry = entry.map_err(|e| {
            RiftError::Storage(format!("Failed inspecting entry in '{}': {e}", dir.display()))
        })?;
        let path = entry.path();
        if !path.is_file() {
            continue;
        }
        if let Some(name) = path.file_name().and_then(|n| n.to_str()) {
            if !expected.contains(name) {
                fs::remove_file(&path).map_err(|e| {
                    RiftError::Storage(format!(
                        "Failed removing stale sync file '{}': {e}",
                        path.display()
                    ))
                })?;
            }
        }
    }
    Ok(())
}

pub fn read_snapshot_from_dir(sync_dir: &Path) -> RiftResult<Option<WorkspaceSyncSnapshot>> {
    let ws_path = sync_dir.join("workspace.json");
    if !ws_path.exists() {
        return Ok(None);
    }

    let ws_raw = fs::read_to_string(&ws_path)
        .map_err(|e| RiftError::Storage(format!("Failed reading '{}': {e}", ws_path.display())))?;
    let ws_manifest: WorkspaceManifestFile = serde_json::from_str(&ws_raw).map_err(|e| {
        RiftError::Validation(format!("Invalid workspace.json in sync folder: {e}"))
    })?;
    if ws_manifest.schema_version != GIT_SYNC_SCHEMA_VERSION {
        return Err(RiftError::Validation(format!(
            "Unsupported git sync schema '{}' (expected '{}').",
            ws_manifest.schema_version, GIT_SYNC_SCHEMA_VERSION
        )));
    }

    let mut snapshot = WorkspaceSyncSnapshot {
        workspace_name: ws_manifest.name.trim().to_string(),
        folders: BTreeMap::new(),
        connections: BTreeMap::new(),
        saved_queries: BTreeMap::new(),
    };

    let folders_path = sync_dir.join("folders.json");
    if folders_path.exists() {
        let raw = fs::read_to_string(&folders_path).map_err(|e| {
            RiftError::Storage(format!("Failed reading '{}': {e}", folders_path.display()))
        })?;
        let parsed: FoldersManifestFile = serde_json::from_str(&raw).map_err(|e| {
            RiftError::Validation(format!("Invalid folders.json in sync folder: {e}"))
        })?;
        if parsed.schema_version != GIT_SYNC_SCHEMA_VERSION {
            return Err(RiftError::Validation(format!(
                "Unsupported folders.json schema '{}'.",
                parsed.schema_version
            )));
        }
        for mut f in parsed.folders {
            f.name = f.name.trim().to_string();
            if !f.id.trim().is_empty() && !f.name.is_empty() {
                snapshot.folders.insert(f.id.clone(), f);
            }
        }
    }

    let conns_dir = sync_dir.join("connections");
    if conns_dir.is_dir() {
        let mut conn_paths: Vec<_> = fs::read_dir(&conns_dir)
            .map_err(|e| RiftError::Storage(format!("Failed reading connections dir: {e}")))?
            .filter_map(|e| e.ok().map(|entry| entry.path()))
            .filter(|p| p.is_file() && p.extension().and_then(|e| e.to_str()) == Some("json"))
            .collect();
        conn_paths.sort();

        for path in conn_paths {
            let raw = fs::read_to_string(&path).map_err(|e| {
                RiftError::Storage(format!("Failed reading '{}': {e}", path.display()))
            })?;
            let parsed: ConnectionManifestFile = serde_json::from_str(&raw).map_err(|e| {
                RiftError::Validation(format!(
                    "Invalid connection file '{}': {e}",
                    path.display()
                ))
            })?;
            if parsed.schema_version != GIT_SYNC_SCHEMA_VERSION {
                return Err(RiftError::Validation(format!(
                    "Unsupported connection schema '{}' in '{}'.",
                    parsed.schema_version,
                    path.display()
                )));
            }
            let mut conn = parsed.connection;
            conn.name = conn.name.trim().to_string();
            conn.options = canonicalize_json(&sanitize_options_value(&conn.options));
            if !conn.id.trim().is_empty() && !conn.name.is_empty() {
                snapshot.connections.insert(conn.id.clone(), conn);
            }
        }
    }

    let queries_dir = sync_dir.join("queries");
    if queries_dir.is_dir() {
        let mut all_files: Vec<_> = fs::read_dir(&queries_dir)
            .map_err(|e| RiftError::Storage(format!("Failed reading queries dir: {e}")))?
            .filter_map(|e| e.ok().map(|entry| entry.path()))
            .filter(|p| p.is_file())
            .collect();
        all_files.sort();

        let mut covered_body_names: HashSet<String> = HashSet::new();

        for path in &all_files {
            let Some(file_name) = path.file_name().and_then(|n| n.to_str()) else {
                continue;
            };
            if !file_name.ends_with(".meta.json") {
                continue;
            }
            let stem = &file_name[..file_name.len() - ".meta.json".len()];
            let raw_meta = fs::read_to_string(path).map_err(|e| {
                RiftError::Storage(format!("Failed reading '{}': {e}", path.display()))
            })?;
            let meta: SavedQueryMetaFile = serde_json::from_str(&raw_meta).map_err(|e| {
                RiftError::Validation(format!(
                    "Invalid query metadata '{}': {e}",
                    path.display()
                ))
            })?;
            if meta.schema_version != GIT_SYNC_SCHEMA_VERSION {
                return Err(RiftError::Validation(format!(
                    "Unsupported query metadata schema '{}' in '{}'.",
                    meta.schema_version,
                    path.display()
                )));
            }

            let expected_body_name = format!("{stem}.{}", query_extension(meta.engine));
            let body_path = queries_dir.join(&expected_body_name);
            let body = if body_path.is_file() {
                covered_body_names.insert(expected_body_name);
                fs::read_to_string(&body_path).map_err(|e| {
                    RiftError::Storage(format!("Failed reading '{}': {e}", body_path.display()))
                })?
            } else {
                String::new()
            };

            let title = meta.title.trim().to_string();
            if !meta.id.trim().is_empty() && !title.is_empty() {
                snapshot.saved_queries.insert(
                    meta.id.clone(),
                    SyncSavedQuery {
                        id: meta.id,
                        connection_id: meta.connection_id,
                        folder_name: meta.folder_name,
                        target_table: meta.target_table,
                        title,
                        engine: meta.engine,
                        body: normalize_query_body(&body),
                        sort_order: meta.sort_order,
                    },
                );
            }
        }

        // Gracefully import standalone .sql/.mql/.redis files created externally without .meta.json
        for path in &all_files {
            let Some(file_name) = path.file_name().and_then(|n| n.to_str()) else {
                continue;
            };
            if file_name.ends_with(".meta.json") || covered_body_names.contains(file_name) {
                continue;
            }
            let Some(ext) = path.extension().and_then(|e| e.to_str()) else {
                continue;
            };
            let Some(engine) = engine_from_extension(ext) else {
                continue;
            };
            let Some(stem) = path.file_stem().and_then(|s| s.to_str()) else {
                continue;
            };
            let raw_body = fs::read_to_string(path).map_err(|e| {
                RiftError::Storage(format!("Failed reading '{}': {e}", path.display()))
            })?;
            let mut hasher = Sha256::new();
            hasher.update(file_name.as_bytes());
            let hex = format!("{:x}", hasher.finalize());
            let id = format!("ext-{}", &hex[..16]);
            if snapshot.saved_queries.contains_key(&id) {
                continue;
            }
            snapshot.saved_queries.insert(
                id.clone(),
                SyncSavedQuery {
                    id,
                    connection_id: None,
                    folder_name: None,
                    target_table: None,
                    title: stem.to_string(),
                    engine,
                    body: normalize_query_body(&raw_body),
                    sort_order: 0,
                },
            );
        }
    }

    Ok(Some(snapshot))
}

pub fn compute_folder_fingerprint(sync_dir: &Path) -> RiftResult<String> {
    let mut entries: Vec<(String, Vec<u8>)> = Vec::new();

    for top in ["workspace.json", "folders.json"] {
        let p = sync_dir.join(top);
        if p.is_file() {
            let bytes = fs::read(&p).map_err(|e| {
                RiftError::Storage(format!("Failed fingerprinting '{}': {e}", p.display()))
            })?;
            entries.push((top.to_string(), bytes));
        }
    }

    for sub in ["connections", "queries"] {
        let dir = sync_dir.join(sub);
        if !dir.is_dir() {
            continue;
        }
        let rd = fs::read_dir(&dir).map_err(|e| {
            RiftError::Storage(format!("Failed fingerprinting '{}': {e}", dir.display()))
        })?;
        for item in rd {
            let item = item.map_err(|e| {
                RiftError::Storage(format!("Failed reading entry in '{}': {e}", dir.display()))
            })?;
            let path = item.path();
            if !path.is_file() {
                continue;
            }
            let Some(name) = path.file_name().and_then(|n| n.to_str()) else {
                continue;
            };
            let bytes = fs::read(&path).map_err(|e| {
                RiftError::Storage(format!("Failed fingerprinting '{}': {e}", path.display()))
            })?;
            entries.push((format!("{sub}/{name}"), bytes));
        }
    }

    entries.sort_by(|a, b| a.0.cmp(&b.0));

    let mut hasher = Sha256::new();
    for (rel, bytes) in entries {
        hasher.update(rel.as_bytes());
        hasher.update([0u8]);
        hasher.update((bytes.len() as u64).to_le_bytes());
        hasher.update(&bytes);
        hasher.update([0xffu8]);
    }
    Ok(format!("{:x}", hasher.finalize()))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::models::{ConnectionFolder, SavedQuery, SshAuthMethod, SshConfig, TlsConfig, TlsMode};

    #[test]
    fn disk_format_is_deterministic_secret_free_and_round_trips() {
        let store = SqliteStore::open_in_memory().expect("open sqlite");
        let ws = store.list_workspaces().expect("ws").remove(0);

        let folder = store
            .save_folder(&ConnectionFolder {
                id: "fld-1".to_string(),
                workspace_id: ws.id.clone(),
                parent_id: None,
                name: "Prod Cluster".to_string(),
                sort_order: 0,
            })
            .expect("save folder");

        let conn = store
            .save_connection(&ConnectionProfile {
                id: "conn-1".to_string(),
                workspace_id: ws.id.clone(),
                folder_id: Some(folder.id.clone()),
                name: "Primary PG".to_string(),
                engine: EngineKind::Postgres,
                environment: EnvironmentTag::Prod,
                host: "pg.internal".to_string(),
                port: 5432,
                database_name: Some("core".to_string()),
                username: Some("app".to_string()),
                tls: TlsConfig {
                    mode: TlsMode::VerifyFull,
                    ca_cert_path: Some("/etc/ssl/ca.pem".to_string()),
                    client_cert_path: Some("/etc/ssl/client.pem".to_string()),
                    has_client_key: true,
                },
                ssh: SshConfig {
                    enabled: true,
                    host: Some("bastion.internal".to_string()),
                    port: 22,
                    username: Some("jump".to_string()),
                    auth_method: SshAuthMethod::PrivateKey,
                    private_key_path: Some("~/.ssh/id_ed25519".to_string()),
                    known_host_fingerprint: Some("SHA256:xyz".to_string()),
                },
                read_only: true,
                secret_ref: Some("secret-uuid-123".to_string()),
                options: serde_json::json!({
                    "zebra": 1,
                    "alpha": "ok",
                    "password": "must-never-appear",
                    "nested": { "ssh_passphrase": "also-hidden", "timeout": 5000 }
                }),
                sort_order: 0,
                created_at: String::new(),
                updated_at: String::new(),
            })
            .expect("save conn");

        let _sq = store
            .save_query(&SavedQuery {
                id: "sq-1".to_string(),
                workspace_id: ws.id.clone(),
                connection_id: Some(conn.id.clone()),
                folder_name: Some("Reports".to_string()),
                target_table: Some("public.users".to_string()),
                title: "Daily Active Users".to_string(),
                engine: EngineKind::Postgres,
                body: "SELECT COUNT(*) FROM users;\r\n".to_string(),
                sort_order: 0,
                created_at: String::new(),
                updated_at: String::new(),
            })
            .expect("save query");

        let dir = std::env::temp_dir().join(format!("riftdb-sync-fmt-{}", uuid::Uuid::new_v4()));
        let snapshot = snapshot_from_store(&store, &ws.id).expect("snapshot");
        write_snapshot_to_dir(&dir, &ws.id, &snapshot).expect("write snapshot");

        let fp1 = compute_folder_fingerprint(&dir).expect("fp1");
        // Re-writing the exact same snapshot produces identical bytes and fingerprint
        write_snapshot_to_dir(&dir, &ws.id, &snapshot).expect("write again");
        let fp2 = compute_folder_fingerprint(&dir).expect("fp2");
        assert_eq!(fp1, fp2);

        // Verify zero secrets anywhere in written files
        let conn_file = dir.join("connections/primary-pg__conn-1.json");
        let conn_json = fs::read_to_string(&conn_file).expect("read conn json");
        assert!(!conn_json.contains("secret_ref"));
        assert!(!conn_json.contains("secret-uuid-123"));
        assert!(!conn_json.contains("has_client_key"));
        assert!(!conn_json.contains("must-never-appear"));
        assert!(!conn_json.contains("also-hidden"));
        // Canonical sorted keys: "alpha" before "zebra"
        assert!(conn_json.find("\"alpha\"").unwrap() < conn_json.find("\"zebra\"").unwrap());

        let sql_file = dir.join("queries/daily-active-users__sq-1.sql");
        assert!(sql_file.is_file());
        assert_eq!(
            fs::read_to_string(&sql_file).expect("read sql"),
            "SELECT COUNT(*) FROM users;\n"
        );

        let round_tripped = read_snapshot_from_dir(&dir)
            .expect("read snapshot")
            .expect("some snapshot");
        assert_eq!(round_tripped, snapshot);

        // Standalone query file without sidecar is imported gracefully
        fs::write(dir.join("queries/adhoc-check.sql"), "SELECT 42;\n").expect("write adhoc");
        let with_adhoc = read_snapshot_from_dir(&dir)
            .expect("read with adhoc")
            .expect("some");
        assert_eq!(with_adhoc.saved_queries.len(), 2);
        assert!(with_adhoc
            .saved_queries
            .values()
            .any(|q| q.title == "adhoc-check" && q.body == "SELECT 42;"));

        let _ = fs::remove_dir_all(&dir);
    }
}
