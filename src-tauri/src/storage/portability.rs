use std::collections::{HashMap, HashSet};

use rusqlite::params;
use serde::{Deserialize, Serialize};

use crate::error::{RiftError, RiftResult};
use crate::models::{
    utc_now_rfc3339, ConnectionFolder, ConnectionProfile, EngineKind, EnvironmentTag,
    SavedQuery, SshAuthMethod, SshConfig, TlsConfig, TlsMode, Workspace,
};

use super::{decode_col_enum, decode_col_json, map_db_err, map_json_err, serialize_enum, SqliteStore};

pub const WORKSPACE_BUNDLE_SCHEMA: &str = "riftdb.workspace.v1";

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct ExportedWorkspace {
    pub name: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct ExportedFolder {
    pub id: String,
    pub parent_id: Option<String>,
    pub name: String,
    pub sort_order: i32,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct ExportedTlsConfig {
    pub mode: TlsMode,
    pub ca_cert_path: Option<String>,
    pub client_cert_path: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct ExportedSshConfig {
    pub enabled: bool,
    pub host: Option<String>,
    pub port: u16,
    pub username: Option<String>,
    pub auth_method: SshAuthMethod,
    pub private_key_path: Option<String>,
    pub known_host_fingerprint: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct ExportedConnection {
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
pub struct ExportedSavedQuery {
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

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct WorkspaceExportBundle {
    pub schema_version: String,
    pub exported_at: String,
    pub workspace: ExportedWorkspace,
    pub folders: Vec<ExportedFolder>,
    pub connections: Vec<ExportedConnection>,
    pub saved_queries: Vec<ExportedSavedQuery>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum WorkspaceImportMode {
    NewWorkspace { name_override: Option<String> },
    MergeIntoWorkspace { target_workspace_id: String },
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct WorkspaceImportSummary {
    pub workspace: Workspace,
    pub folders_imported: usize,
    pub connections_imported: usize,
    pub saved_queries_imported: usize,
}

const SENSITIVE_OPTION_KEYS: &[&str] = &[
    "password",
    "secret",
    "secret_ref",
    "token",
    "private_key",
    "passphrase",
    "client_key",
    "ssh_password",
    "ssh_passphrase",
    "ssh_private_key",
    "tls_client_key",
];

pub(crate) fn sanitize_options_value(value: &serde_json::Value) -> serde_json::Value {
    match value {
        serde_json::Value::Object(map) => {
            let mut clean = serde_json::Map::new();
            for (k, v) in map {
                let lower = k.to_ascii_lowercase();
                if SENSITIVE_OPTION_KEYS
                    .iter()
                    .any(|sensitive| lower.contains(sensitive))
                {
                    continue;
                }
                clean.insert(k.clone(), sanitize_options_value(v));
            }
            serde_json::Value::Object(clean)
        }
        serde_json::Value::Array(items) => {
            serde_json::Value::Array(items.iter().map(sanitize_options_value).collect())
        }
        other => other.clone(),
    }
}

fn to_exported_connection(profile: &ConnectionProfile) -> ExportedConnection {
    ExportedConnection {
        id: profile.id.clone(),
        folder_id: profile.folder_id.clone(),
        name: profile.name.clone(),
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
        options: sanitize_options_value(&profile.options),
        sort_order: profile.sort_order,
    }
}

pub(crate) fn order_folders_topologically(folders: &[ExportedFolder]) -> Vec<ExportedFolder> {
    let mut remaining: Vec<ExportedFolder> = folders.to_vec();
    let known_ids: HashSet<String> = remaining.iter().map(|f| f.id.clone()).collect();
    for folder in &mut remaining {
        if let Some(pid) = &folder.parent_id {
            if !known_ids.contains(pid) || pid == &folder.id {
                folder.parent_id = None;
            }
        }
    }

    let mut ordered = Vec::with_capacity(remaining.len());
    let mut placed: HashSet<String> = HashSet::new();

    while !remaining.is_empty() {
        let mut progressed = false;
        let mut next_remaining = Vec::new();
        for folder in remaining {
            let parent_ready = folder
                .parent_id
                .as_ref()
                .map(|pid| placed.contains(pid))
                .unwrap_or(true);
            if parent_ready {
                placed.insert(folder.id.clone());
                ordered.push(folder);
                progressed = true;
            } else {
                next_remaining.push(folder);
            }
        }

        if !progressed {
            // Break cycle safely by detaching parent_id on remaining head
            if let Some(mut head) = next_remaining.first().cloned() {
                head.parent_id = None;
                placed.insert(head.id.clone());
                ordered.push(head);
                next_remaining.remove(0);
            }
        }
        remaining = next_remaining;
    }

    ordered
}

impl SqliteStore {
    pub fn export_workspace_bundle(&self, workspace_id: &str) -> RiftResult<WorkspaceExportBundle> {
        let workspaces = self.list_workspaces()?;
        let workspace = workspaces
            .into_iter()
            .find(|w| w.id == workspace_id)
            .ok_or_else(|| RiftError::NotFound(format!("Workspace '{workspace_id}' not found.")))?;

        let folders = self
            .list_folders(workspace_id)?
            .into_iter()
            .map(|f| ExportedFolder {
                id: f.id,
                parent_id: f.parent_id,
                name: f.name,
                sort_order: f.sort_order,
            })
            .collect();

        let connections = self
            .list_connections(workspace_id)?
            .iter()
            .map(to_exported_connection)
            .collect();

        let saved_queries = self
            .list_saved_queries(workspace_id)?
            .into_iter()
            .map(|sq| ExportedSavedQuery {
                id: sq.id,
                connection_id: sq.connection_id,
                folder_name: sq.folder_name,
                target_table: sq.target_table,
                title: sq.title,
                engine: sq.engine,
                body: sq.body,
                sort_order: sq.sort_order,
            })
            .collect();

        Ok(WorkspaceExportBundle {
            schema_version: WORKSPACE_BUNDLE_SCHEMA.to_string(),
            exported_at: utc_now_rfc3339(),
            workspace: ExportedWorkspace {
                name: workspace.name,
            },
            folders,
            connections,
            saved_queries,
        })
    }

    pub fn export_workspace_json(&self, workspace_id: &str) -> RiftResult<String> {
        let bundle = self.export_workspace_bundle(workspace_id)?;
        serde_json::to_string_pretty(&bundle).map_err(map_json_err)
    }

    pub fn import_workspace_json(
        &self,
        json: &str,
        mode: WorkspaceImportMode,
    ) -> RiftResult<WorkspaceImportSummary> {
        let bundle: WorkspaceExportBundle = serde_json::from_str(json).map_err(|e| {
            RiftError::Validation(format!("Invalid workspace bundle JSON: {e}"))
        })?;

        if bundle.schema_version != WORKSPACE_BUNDLE_SCHEMA {
            return Err(RiftError::Validation(format!(
                "Unsupported workspace schema '{}'. Expected '{}'.",
                bundle.schema_version, WORKSPACE_BUNDLE_SCHEMA
            )));
        }

        let mut conn = self.lock_conn()?;
        let tx = conn.transaction().map_err(map_db_err)?;
        let now = utc_now_rfc3339();

        let target_workspace = match mode {
            WorkspaceImportMode::NewWorkspace { name_override } => {
                let raw_name = name_override
                    .as_deref()
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .unwrap_or_else(|| bundle.workspace.name.trim());
                if raw_name.is_empty() {
                    return Err(RiftError::Validation(
                        "Imported workspace name cannot be empty.".to_string(),
                    ));
                }

                let existing_names: Vec<String> = {
                    let mut stmt = tx
                        .prepare("SELECT name FROM workspaces")
                        .map_err(map_db_err)?;
                    let rows = stmt
                        .query_map([], |row| row.get(0))
                        .map_err(map_db_err)?;
                    rows.collect::<Result<Vec<String>, _>>().map_err(map_db_err)?
                };

                let final_name = if existing_names
                    .iter()
                    .any(|n| n.eq_ignore_ascii_case(raw_name))
                {
                    let mut candidate = format!("{raw_name} (Imported)");
                    let mut counter = 2usize;
                    while existing_names
                        .iter()
                        .any(|n| n.eq_ignore_ascii_case(&candidate))
                    {
                        candidate = format!("{raw_name} (Imported {counter})");
                        counter += 1;
                    }
                    candidate
                } else {
                    raw_name.to_string()
                };

                let ws = Workspace {
                    id: uuid::Uuid::new_v4().to_string(),
                    name: final_name,
                    created_at: now.clone(),
                    updated_at: now.clone(),
                };
                tx.execute(
                    "INSERT INTO workspaces (id, name, created_at, updated_at) VALUES (?1, ?2, ?3, ?4)",
                    params![ws.id, ws.name, ws.created_at, ws.updated_at],
                )
                .map_err(map_db_err)?;
                ws
            }
            WorkspaceImportMode::MergeIntoWorkspace {
                target_workspace_id,
            } => {
                let mut stmt = tx
                    .prepare(
                        "SELECT id, name, created_at, updated_at FROM workspaces WHERE id = ?1",
                    )
                    .map_err(map_db_err)?;
                stmt.query_row([&target_workspace_id], |row| {
                    Ok(Workspace {
                        id: row.get(0)?,
                        name: row.get(1)?,
                        created_at: row.get(2)?,
                        updated_at: row.get(3)?,
                    })
                })
                .map_err(|err| match err {
                    rusqlite::Error::QueryReturnedNoRows => RiftError::NotFound(format!(
                        "Target workspace '{target_workspace_id}' not found."
                    )),
                    other => map_db_err(other),
                })?
            }
        };

        let ordered_folders = order_folders_topologically(&bundle.folders);
        let mut folder_id_map: HashMap<String, String> = HashMap::new();
        let mut folders_imported = 0usize;

        for folder in &ordered_folders {
            let trimmed = folder.name.trim();
            if trimmed.is_empty() {
                continue;
            }
            let new_id = uuid::Uuid::new_v4().to_string();
            let mapped_parent = folder
                .parent_id
                .as_ref()
                .and_then(|old_parent| folder_id_map.get(old_parent).cloned());

            let cf = ConnectionFolder {
                id: new_id.clone(),
                workspace_id: target_workspace.id.clone(),
                parent_id: mapped_parent,
                name: trimmed.to_string(),
                sort_order: folder.sort_order,
            };
            tx.execute(
                "INSERT INTO connection_folders (id, workspace_id, parent_id, name, sort_order)
                 VALUES (?1, ?2, ?3, ?4, ?5)",
                params![cf.id, cf.workspace_id, cf.parent_id, cf.name, cf.sort_order],
            )
            .map_err(map_db_err)?;

            folder_id_map.insert(folder.id.clone(), new_id);
            folders_imported += 1;
        }

        let mut connection_id_map: HashMap<String, String> = HashMap::new();
        let mut connections_imported = 0usize;

        for exported in &bundle.connections {
            let trimmed_name = exported.name.trim();
            if trimmed_name.is_empty() {
                continue;
            }
            let new_conn_id = uuid::Uuid::new_v4().to_string();
            let mapped_folder = exported
                .folder_id
                .as_ref()
                .and_then(|old_f| folder_id_map.get(old_f).cloned());

            let profile = ConnectionProfile {
                id: new_conn_id.clone(),
                workspace_id: target_workspace.id.clone(),
                folder_id: mapped_folder,
                name: trimmed_name.to_string(),
                engine: exported.engine,
                environment: exported.environment,
                host: exported.host.clone(),
                port: exported.port,
                database_name: exported.database_name.clone(),
                username: exported.username.clone(),
                tls: TlsConfig {
                    mode: exported.tls.mode,
                    ca_cert_path: exported.tls.ca_cert_path.clone(),
                    client_cert_path: exported.tls.client_cert_path.clone(),
                    has_client_key: false,
                },
                ssh: SshConfig {
                    enabled: exported.ssh.enabled,
                    host: exported.ssh.host.clone(),
                    port: exported.ssh.port,
                    username: exported.ssh.username.clone(),
                    auth_method: exported.ssh.auth_method,
                    private_key_path: exported.ssh.private_key_path.clone(),
                    known_host_fingerprint: exported.ssh.known_host_fingerprint.clone(),
                },
                read_only: exported.read_only,
                secret_ref: None,
                options: sanitize_options_value(&exported.options),
                sort_order: exported.sort_order,
                created_at: now.clone(),
                updated_at: now.clone(),
            };

            let engine_str = serialize_enum(&profile.engine)?;
            let env_str = serialize_enum(&profile.environment)?;
            let tls_json = serde_json::to_string(&profile.tls).map_err(map_json_err)?;
            let ssh_json = serde_json::to_string(&profile.ssh).map_err(map_json_err)?;
            let options_json = serde_json::to_string(&profile.options).map_err(map_json_err)?;

            tx.execute(
                "INSERT INTO connections (
                    id, workspace_id, folder_id, name, engine, environment, host, port,
                    database_name, username, tls_config_json, ssh_config_json, read_only,
                    secret_ref, options_json, sort_order, created_at, updated_at
                 )
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18)",
                params![
                    profile.id,
                    profile.workspace_id,
                    profile.folder_id,
                    profile.name,
                    engine_str,
                    env_str,
                    profile.host,
                    i64::from(profile.port),
                    profile.database_name,
                    profile.username,
                    tls_json,
                    ssh_json,
                    i64::from(profile.read_only),
                    profile.secret_ref,
                    options_json,
                    profile.sort_order,
                    profile.created_at,
                    profile.updated_at,
                ],
            )
            .map_err(map_db_err)?;

            connection_id_map.insert(exported.id.clone(), new_conn_id);
            connections_imported += 1;
        }

        let mut saved_queries_imported = 0usize;
        for sq in &bundle.saved_queries {
            let trimmed_title = sq.title.trim();
            if trimmed_title.is_empty() {
                continue;
            }
            let new_sq_id = uuid::Uuid::new_v4().to_string();
            let mapped_conn = sq
                .connection_id
                .as_ref()
                .and_then(|old_c| connection_id_map.get(old_c).cloned());

            let model = SavedQuery {
                id: new_sq_id,
                workspace_id: target_workspace.id.clone(),
                connection_id: mapped_conn,
                folder_name: sq.folder_name.clone(),
                target_table: sq.target_table.clone(),
                title: trimmed_title.to_string(),
                engine: sq.engine,
                body: sq.body.clone(),
                sort_order: sq.sort_order,
                created_at: now.clone(),
                updated_at: now.clone(),
            };
            let engine_str = serialize_enum(&model.engine)?;
            tx.execute(
                "INSERT INTO saved_queries (
                    id, workspace_id, connection_id, folder_name, target_table, title, engine, body,
                    sort_order, created_at, updated_at
                 )
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)",
                params![
                    model.id,
                    model.workspace_id,
                    model.connection_id,
                    model.folder_name,
                    model.target_table,
                    model.title,
                    engine_str,
                    model.body,
                    model.sort_order,
                    model.created_at,
                    model.updated_at,
                ],
            )
            .map_err(map_db_err)?;
            saved_queries_imported += 1;
        }

        tx.commit().map_err(map_db_err)?;
        // Avoid unused warnings on helper imports in non-test builds if any
        let _ = (
            decode_col_enum::<EngineKind> as fn(usize, String) -> rusqlite::Result<EngineKind>,
            decode_col_json::<serde_json::Value>
                as fn(usize, &str) -> rusqlite::Result<serde_json::Value>,
        );

        Ok(WorkspaceImportSummary {
            workspace: target_workspace,
            folders_imported,
            connections_imported,
            saved_queries_imported,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn workspace_export_excludes_all_secrets_and_round_trips_safely() {
        let store = SqliteStore::open_in_memory().expect("open sqlite");
        let default_ws = store.list_workspaces().expect("ws").remove(0);

        let root_folder = store
            .save_folder(&ConnectionFolder {
                id: "folder-root-1".to_string(),
                workspace_id: default_ws.id.clone(),
                parent_id: None,
                name: "Production".to_string(),
                sort_order: 0,
            })
            .expect("save root folder");

        let child_folder = store
            .save_folder(&ConnectionFolder {
                id: "folder-child-1".to_string(),
                workspace_id: default_ws.id.clone(),
                parent_id: Some(root_folder.id.clone()),
                name: "Analytics".to_string(),
                sort_order: 1,
            })
            .expect("save child folder");

        let conn = store
            .save_connection(&ConnectionProfile {
                id: "conn-prod-1".to_string(),
                workspace_id: default_ws.id.clone(),
                folder_id: Some(child_folder.id.clone()),
                name: "Core PG".to_string(),
                engine: EngineKind::Postgres,
                environment: EnvironmentTag::Prod,
                host: "db.internal".to_string(),
                port: 5432,
                database_name: Some("core".to_string()),
                username: Some("analyst".to_string()),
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
                    known_host_fingerprint: Some("SHA256:abc".to_string()),
                },
                read_only: true,
                secret_ref: Some("secret-uuid-9999".to_string()),
                options: serde_json::json!({
                    "application_name": "riftdb",
                    "password": "leaked-if-not-stripped",
                    "nested": { "ssh_passphrase": "bad-secret", "timeout_ms": 5000 }
                }),
                sort_order: 0,
                created_at: String::new(),
                updated_at: String::new(),
            })
            .expect("save connection");

        let sq = store
            .save_query(&SavedQuery {
                id: "sq-orig-1".to_string(),
                workspace_id: default_ws.id.clone(),
                connection_id: Some(conn.id.clone()),
                folder_name: Some("Reports".to_string()),
                target_table: Some("public.ledger".to_string()),
                title: "Daily Revenue".to_string(),
                engine: EngineKind::Postgres,
                body: "SELECT SUM(amount) FROM ledger;".to_string(),
                sort_order: 0,
                created_at: String::new(),
                updated_at: String::new(),
            })
            .expect("save query");

        let exported_json = store
            .export_workspace_json(&default_ws.id)
            .expect("export workspace json");

        // Strict zero-secret assertions on serialized JSON output
        assert!(!exported_json.contains("secret_ref"));
        assert!(!exported_json.contains("secret-uuid-9999"));
        assert!(!exported_json.contains("has_client_key"));
        assert!(!exported_json.contains("leaked-if-not-stripped"));
        assert!(!exported_json.contains("bad-secret"));
        assert!(!exported_json.contains("\"password\""));
        assert!(!exported_json.contains("\"ssh_password\""));
        assert!(!exported_json.contains("\"ssh_passphrase\""));
        assert!(!exported_json.contains("\"ssh_private_key\""));
        assert!(!exported_json.contains("\"tls_client_key\""));
        assert!(exported_json.contains("\"schema_version\": \"riftdb.workspace.v1\""));
        assert!(exported_json.contains("\"application_name\": \"riftdb\""));

        // Import into a brand-new workspace: IDs are freshly minted and references remapped
        let imported_new = store
            .import_workspace_json(
                &exported_json,
                WorkspaceImportMode::NewWorkspace {
                    name_override: None,
                },
            )
            .expect("import new workspace");

        assert_ne!(imported_new.workspace.id, default_ws.id);
        assert_eq!(imported_new.workspace.name, "Default Workspace (Imported)");
        assert_eq!(imported_new.folders_imported, 2);
        assert_eq!(imported_new.connections_imported, 1);
        assert_eq!(imported_new.saved_queries_imported, 1);

        let new_folders = store
            .list_folders(&imported_new.workspace.id)
            .expect("new folders");
        assert_eq!(new_folders.len(), 2);
        let new_root = new_folders
            .iter()
            .find(|f| f.name == "Production")
            .expect("root");
        let new_child = new_folders
            .iter()
            .find(|f| f.name == "Analytics")
            .expect("child");
        assert_ne!(new_root.id, root_folder.id);
        assert_ne!(new_child.id, child_folder.id);
        assert_eq!(new_child.parent_id.as_deref(), Some(new_root.id.as_str()));

        let new_conns = store
            .list_connections(&imported_new.workspace.id)
            .expect("new conns");
        assert_eq!(new_conns.len(), 1);
        let imported_conn = &new_conns[0];
        assert_ne!(imported_conn.id, conn.id);
        assert_eq!(imported_conn.folder_id.as_deref(), Some(new_child.id.as_str()));
        assert_eq!(imported_conn.secret_ref, None);
        assert!(!imported_conn.tls.has_client_key);
        assert!(imported_conn.read_only);

        let new_queries = store
            .list_saved_queries(&imported_new.workspace.id)
            .expect("new queries");
        assert_eq!(new_queries.len(), 1);
        assert_ne!(new_queries[0].id, sq.id);
        assert_eq!(
            new_queries[0].connection_id.as_deref(),
            Some(imported_conn.id.as_str())
        );
        assert_eq!(
            new_queries[0].target_table.as_deref(),
            Some("public.ledger")
        );

        // Original workspace data remains completely intact
        let orig_conn = store.get_connection(&conn.id).expect("original untouched");
        assert_eq!(orig_conn.secret_ref.as_deref(), Some("secret-uuid-9999"));
        assert!(orig_conn.tls.has_client_key);

        // Merge into another workspace preserves target's existing items while minting new IDs
        let target_ws = store.create_workspace("Target").expect("target ws");
        let merged = store
            .import_workspace_json(
                &exported_json,
                WorkspaceImportMode::MergeIntoWorkspace {
                    target_workspace_id: target_ws.id.clone(),
                },
            )
            .expect("merge import");
        assert_eq!(merged.workspace.id, target_ws.id);
        assert_eq!(merged.connections_imported, 1);

        // Invalid schema rejected
        let bad_schema = exported_json.replace("riftdb.workspace.v1", "riftdb.workspace.v99");
        let err = store
            .import_workspace_json(
                &bad_schema,
                WorkspaceImportMode::NewWorkspace {
                    name_override: Some("Bad".to_string()),
                },
            )
            .unwrap_err();
        assert!(matches!(err, RiftError::Validation(_)));
    }
}
