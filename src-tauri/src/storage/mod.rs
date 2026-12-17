pub mod migrations;
pub mod portability;
pub mod storage_config;

use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use rusqlite::{params, Connection, OptionalExtension};

use crate::error::{RiftError, RiftResult};
use crate::models::{
    utc_now_rfc3339, ConnectionFolder, ConnectionProfile, EngineKind, EnvironmentTag,
    QueryHistoryEntry, SavedQuery, SshConfig, StorageInfo, TlsConfig, Workspace,
};
use portability::{order_folders_topologically, sanitize_options_value, ExportedFolder};
use storage_config::{resolve_active_data_dir, save_storage_config, DB_FILE_NAME};

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct GitSyncBindingRow {
    pub workspace_id: String,
    pub sync_dir: String,
    pub enabled: bool,
    pub remote_url: Option<String>,
    pub branch: Option<String>,
    pub auto_sync: bool,
    pub auto_push: bool,
    pub auto_push_delay_secs: u64,
    pub auto_fetch: bool,
    pub auto_fetch_interval_mins: u64,
    pub fetch_snooze_mins: u64,
    pub git_auth_username: Option<String>,
    pub git_secret_ref: Option<String>,
    pub last_synced_at: Option<String>,
    pub last_disk_fingerprint: Option<String>,
    pub base_snapshot_json: String,
    pub updated_at: String,
}

pub struct SqliteStore {
    conn: Mutex<Connection>,
    default_data_dir: PathBuf,
    current_data_dir: Mutex<PathBuf>,
}

fn ensure_writable_dir(dir: &Path) -> RiftResult<()> {
    std::fs::create_dir_all(dir)
        .map_err(|e| RiftError::Storage(format!("Failed creating storage directory: {e}")))?;
    let probe = dir.join(".riftdb-write-test");
    std::fs::write(&probe, b"ok")
        .map_err(|e| RiftError::Storage(format!("Directory is not writable: {e}")))?;
    let _ = std::fs::remove_file(&probe);
    Ok(())
}

fn open_sqlite_file_conn(path: &Path) -> RiftResult<Connection> {
    if let Some(parent) = path.parent() {
        if !parent.as_os_str().is_empty() {
            std::fs::create_dir_all(parent).map_err(|e| {
                RiftError::Storage(format!("Failed creating storage directory: {e}"))
            })?;
        }
    }
    let mut conn = Connection::open(path)
        .map_err(|e| RiftError::Storage(format!("Failed opening SQLite database: {e}")))?;
    conn.execute_batch(
        "PRAGMA journal_mode = WAL;
         PRAGMA foreign_keys = ON;
         PRAGMA busy_timeout = 5000;",
    )
    .map_err(|e| RiftError::Storage(format!("Failed applying SQLite pragmas: {e}")))?;
    migrations::run_migrations(&mut conn)?;
    seed_default_workspace_on_conn(&conn)?;
    Ok(conn)
}

fn seed_default_workspace_on_conn(conn: &Connection) -> RiftResult<()> {
    let count: i64 = conn
        .query_row("SELECT COUNT(*) FROM workspaces", [], |row| row.get(0))
        .map_err(map_db_err)?;
    if count == 0 {
        let now = utc_now_rfc3339();
        conn.execute(
            "INSERT INTO workspaces (id, name, created_at, updated_at) VALUES (?1, ?2, ?3, ?4)",
            params![
                uuid::Uuid::new_v4().to_string(),
                "Default Workspace",
                now,
                now
            ],
        )
        .map_err(map_db_err)?;
    }
    Ok(())
}

impl SqliteStore {
    pub fn open(path: &Path) -> RiftResult<Self> {
        let parent = path
            .parent()
            .filter(|p| !p.as_os_str().is_empty())
            .unwrap_or_else(|| Path::new("."))
            .to_path_buf();
        let conn = open_sqlite_file_conn(path)?;
        Ok(Self {
            conn: Mutex::new(conn),
            default_data_dir: parent.clone(),
            current_data_dir: Mutex::new(parent),
        })
    }

    /// Opens `riftdb.sqlite`, resolving any custom data directory from `<default_data_dir>/storage-config.json`.
    /// Falls back cleanly to `default_data_dir` if a previously configured custom directory is unavailable.
    pub fn open_with_default_dir(default_data_dir: PathBuf) -> RiftResult<Self> {
        std::fs::create_dir_all(&default_data_dir)
            .map_err(|e| RiftError::Storage(format!("Failed creating default data dir: {e}")))?;
        let (preferred_dir, is_custom) = resolve_active_data_dir(&default_data_dir);

        if is_custom && ensure_writable_dir(&preferred_dir).is_ok() {
            let db_path = preferred_dir.join(DB_FILE_NAME);
            if let Ok(conn) = open_sqlite_file_conn(&db_path) {
                return Ok(Self {
                    conn: Mutex::new(conn),
                    default_data_dir,
                    current_data_dir: Mutex::new(preferred_dir),
                });
            }
        }

        let fallback_db = default_data_dir.join(DB_FILE_NAME);
        let conn = open_sqlite_file_conn(&fallback_db)?;
        Ok(Self {
            conn: Mutex::new(conn),
            default_data_dir: default_data_dir.clone(),
            current_data_dir: Mutex::new(default_data_dir),
        })
    }

    pub fn open_in_memory() -> RiftResult<Self> {
        let mut conn = Connection::open_in_memory()
            .map_err(|e| RiftError::Storage(format!("Failed opening in-memory SQLite: {e}")))?;
        conn.execute_batch("PRAGMA foreign_keys = ON;")
            .map_err(|e| RiftError::Storage(format!("Failed applying SQLite pragmas: {e}")))?;
        migrations::run_migrations(&mut conn)?;
        seed_default_workspace_on_conn(&conn)?;
        Ok(Self {
            conn: Mutex::new(conn),
            default_data_dir: PathBuf::from(":memory:"),
            current_data_dir: Mutex::new(PathBuf::from(":memory:")),
        })
    }

    pub fn active_data_dir(&self) -> PathBuf {
        self.current_data_dir
            .lock()
            .map(|g| g.clone())
            .unwrap_or_else(|_| self.default_data_dir.clone())
    }

    pub fn storage_info(&self) -> StorageInfo {
        let cur = self.active_data_dir();
        let db_path = cur.join(DB_FILE_NAME);
        StorageInfo {
            current_data_dir: cur.to_string_lossy().to_string(),
            db_path: db_path.to_string_lossy().to_string(),
            default_data_dir: self.default_data_dir.to_string_lossy().to_string(),
            is_custom: cur != self.default_data_dir,
        }
    }

    /// Switches the active SQLite storage directory (or resets to default when `new_dir` is `None`),
    /// checkpointing WAL, optionally copying `riftdb.sqlite` when the destination has none,
    /// persisting `<default_data_dir>/storage-config.json`, and hot-swapping the active handle.
    pub fn set_data_directory(
        &self,
        new_dir: Option<PathBuf>,
        migrate_existing: bool,
    ) -> RiftResult<StorageInfo> {
        let target_dir = match new_dir {
            Some(dir) if !dir.as_os_str().is_empty() => dir,
            Some(_) => {
                return Err(RiftError::Validation(
                    "Data directory path cannot be empty.".to_string(),
                ));
            }
            None => self.default_data_dir.clone(),
        };

        ensure_writable_dir(&target_dir)?;

        let mut conn_guard = self.lock_conn()?;
        let mut dir_guard = self
            .current_data_dir
            .lock()
            .map_err(|_| RiftError::Storage("Current data directory mutex poisoned".to_string()))?;

        if target_dir == *dir_guard {
            let db_path = target_dir.join(DB_FILE_NAME);
            return Ok(StorageInfo {
                current_data_dir: target_dir.to_string_lossy().to_string(),
                db_path: db_path.to_string_lossy().to_string(),
                default_data_dir: self.default_data_dir.to_string_lossy().to_string(),
                is_custom: target_dir != self.default_data_dir,
            });
        }

        let _ = conn_guard.execute_batch("PRAGMA wal_checkpoint(TRUNCATE);");

        let source_db = dir_guard.join(DB_FILE_NAME);
        let target_db = target_dir.join(DB_FILE_NAME);

        // Close active SQLite handle before copying so Windows releases OS file locks
        *conn_guard = Connection::open_in_memory().map_err(map_db_err)?;

        let swap_result: RiftResult<Connection> = (|| {
            if migrate_existing && source_db.exists() && !target_db.exists() {
                std::fs::copy(&source_db, &target_db).map_err(|e| {
                    RiftError::Storage(format!("Failed copying SQLite database: {e}"))
                })?;
            }
            open_sqlite_file_conn(&target_db)
        })();

        match swap_result {
            Ok(next_conn) => {
                *conn_guard = next_conn;
                let is_custom = target_dir != self.default_data_dir;
                save_storage_config(
                    &self.default_data_dir,
                    if is_custom { Some(&target_dir) } else { None },
                )?;
                *dir_guard = target_dir.clone();
                Ok(StorageInfo {
                    current_data_dir: target_dir.to_string_lossy().to_string(),
                    db_path: target_db.to_string_lossy().to_string(),
                    default_data_dir: self.default_data_dir.to_string_lossy().to_string(),
                    is_custom,
                })
            }
            Err(err) => {
                if let Ok(restored) = open_sqlite_file_conn(&source_db) {
                    *conn_guard = restored;
                }
                Err(err)
            }
        }
    }

    fn lock_conn(&self) -> RiftResult<std::sync::MutexGuard<'_, Connection>> {
        self.conn
            .lock()
            .map_err(|_| RiftError::Storage("SQLite mutex poisoned".to_string()))
    }

    // -----------------------------------------------------------------------
    // Workspaces
    // -----------------------------------------------------------------------

    pub fn list_workspaces(&self) -> RiftResult<Vec<Workspace>> {
        let conn = self.lock_conn()?;
        let mut stmt = conn
            .prepare(
                "SELECT id, name, created_at, updated_at
                 FROM workspaces
                 ORDER BY created_at ASC, name ASC",
            )
            .map_err(map_db_err)?;
        let rows = stmt
            .query_map([], |row| {
                Ok(Workspace {
                    id: row.get(0)?,
                    name: row.get(1)?,
                    created_at: row.get(2)?,
                    updated_at: row.get(3)?,
                })
            })
            .map_err(map_db_err)?;
        rows.collect::<Result<Vec<_>, _>>().map_err(map_db_err)
    }

    pub fn create_workspace(&self, name: &str) -> RiftResult<Workspace> {
        let trimmed = name.trim();
        if trimmed.is_empty() {
            return Err(RiftError::Validation(
                "Workspace name cannot be empty.".to_string(),
            ));
        }
        let now = utc_now_rfc3339();
        let ws = Workspace {
            id: uuid::Uuid::new_v4().to_string(),
            name: trimmed.to_string(),
            created_at: now.clone(),
            updated_at: now,
        };
        let conn = self.lock_conn()?;
        conn.execute(
            "INSERT INTO workspaces (id, name, created_at, updated_at) VALUES (?1, ?2, ?3, ?4)",
            params![ws.id, ws.name, ws.created_at, ws.updated_at],
        )
        .map_err(map_db_err)?;
        Ok(ws)
    }

    pub fn rename_workspace(&self, workspace_id: &str, name: &str) -> RiftResult<Workspace> {
        let trimmed = name.trim();
        if trimmed.is_empty() {
            return Err(RiftError::Validation(
                "Workspace name cannot be empty.".to_string(),
            ));
        }
        let now = utc_now_rfc3339();
        let conn = self.lock_conn()?;
        let updated = conn
            .execute(
                "UPDATE workspaces SET name = ?1, updated_at = ?2 WHERE id = ?3",
                params![trimmed, now, workspace_id],
            )
            .map_err(map_db_err)?;
        if updated == 0 {
            return Err(RiftError::NotFound(format!(
                "Workspace '{workspace_id}' not found."
            )));
        }
        conn.query_row(
            "SELECT id, name, created_at, updated_at FROM workspaces WHERE id = ?1",
            [workspace_id],
            |row| {
                Ok(Workspace {
                    id: row.get(0)?,
                    name: row.get(1)?,
                    created_at: row.get(2)?,
                    updated_at: row.get(3)?,
                })
            },
        )
        .map_err(map_db_err)
    }

    pub fn delete_workspace(&self, workspace_id: &str) -> RiftResult<()> {
        let conn = self.lock_conn()?;
        let count: i64 = conn
            .query_row("SELECT COUNT(*) FROM workspaces", [], |row| row.get(0))
            .map_err(map_db_err)?;
        if count <= 1 {
            return Err(RiftError::Validation(
                "Cannot delete the last remaining workspace.".to_string(),
            ));
        }
        let deleted = conn
            .execute("DELETE FROM workspaces WHERE id = ?1", [workspace_id])
            .map_err(map_db_err)?;
        if deleted == 0 {
            return Err(RiftError::NotFound(format!(
                "Workspace '{workspace_id}' not found."
            )));
        }
        Ok(())
    }

    // -----------------------------------------------------------------------
    // Connection Folders
    // -----------------------------------------------------------------------

    pub fn list_folders(&self, workspace_id: &str) -> RiftResult<Vec<ConnectionFolder>> {
        let conn = self.lock_conn()?;
        let mut stmt = conn
            .prepare(
                "SELECT id, workspace_id, parent_id, name, sort_order
                 FROM connection_folders
                 WHERE workspace_id = ?1
                 ORDER BY sort_order ASC, name ASC",
            )
            .map_err(map_db_err)?;
        let rows = stmt
            .query_map([workspace_id], |row| {
                Ok(ConnectionFolder {
                    id: row.get(0)?,
                    workspace_id: row.get(1)?,
                    parent_id: row.get(2)?,
                    name: row.get(3)?,
                    sort_order: row.get(4)?,
                })
            })
            .map_err(map_db_err)?;
        rows.collect::<Result<Vec<_>, _>>().map_err(map_db_err)
    }

    pub fn save_folder(&self, folder: &ConnectionFolder) -> RiftResult<ConnectionFolder> {
        let trimmed = folder.name.trim();
        if trimmed.is_empty() {
            return Err(RiftError::Validation(
                "Folder name cannot be empty.".to_string(),
            ));
        }
        let mut saved = folder.clone();
        if saved.id.trim().is_empty() {
            saved.id = uuid::Uuid::new_v4().to_string();
        }
        saved.name = trimmed.to_string();

        let conn = self.lock_conn()?;
        conn.execute(
            "INSERT INTO connection_folders (id, workspace_id, parent_id, name, sort_order)
             VALUES (?1, ?2, ?3, ?4, ?5)
             ON CONFLICT(id) DO UPDATE SET
               parent_id = excluded.parent_id,
               name = excluded.name,
               sort_order = excluded.sort_order",
            params![
                saved.id,
                saved.workspace_id,
                saved.parent_id,
                saved.name,
                saved.sort_order
            ],
        )
        .map_err(map_db_err)?;
        Ok(saved)
    }

    pub fn delete_folder(&self, folder_id: &str) -> RiftResult<()> {
        let conn = self.lock_conn()?;
        let deleted = conn
            .execute("DELETE FROM connection_folders WHERE id = ?1", [folder_id])
            .map_err(map_db_err)?;
        if deleted == 0 {
            return Err(RiftError::NotFound(format!(
                "Folder '{folder_id}' not found."
            )));
        }
        Ok(())
    }

    // -----------------------------------------------------------------------
    // Connections (Zero Secrets)
    // -----------------------------------------------------------------------

    pub fn list_connections(&self, workspace_id: &str) -> RiftResult<Vec<ConnectionProfile>> {
        let conn = self.lock_conn()?;
        let mut stmt = conn
            .prepare(
                "SELECT id, workspace_id, folder_id, name, engine, environment, host, port,
                        database_name, username, tls_config_json, ssh_config_json, read_only,
                        secret_ref, options_json, sort_order, created_at, updated_at
                 FROM connections
                 WHERE workspace_id = ?1
                 ORDER BY sort_order ASC, name ASC",
            )
            .map_err(map_db_err)?;
        let rows = stmt
            .query_map([workspace_id], map_connection_row)
            .map_err(map_db_err)?;
        rows.collect::<Result<Vec<_>, _>>().map_err(map_db_err)
    }

    pub fn get_connection(&self, connection_id: &str) -> RiftResult<ConnectionProfile> {
        let conn = self.lock_conn()?;
        conn.query_row(
            "SELECT id, workspace_id, folder_id, name, engine, environment, host, port,
                    database_name, username, tls_config_json, ssh_config_json, read_only,
                    secret_ref, options_json, sort_order, created_at, updated_at
             FROM connections
             WHERE id = ?1",
            [connection_id],
            map_connection_row,
        )
        .optional()
        .map_err(map_db_err)?
        .ok_or_else(|| RiftError::NotFound(format!("Connection '{connection_id}' not found.")))
    }

    pub fn save_connection(&self, profile: &ConnectionProfile) -> RiftResult<ConnectionProfile> {
        let trimmed_name = profile.name.trim();
        if trimmed_name.is_empty() {
            return Err(RiftError::Validation(
                "Connection name cannot be empty.".to_string(),
            ));
        }

        let now = utc_now_rfc3339();
        let mut saved = profile.clone();
        if saved.id.trim().is_empty() {
            saved.id = uuid::Uuid::new_v4().to_string();
        }
        if saved.created_at.trim().is_empty() {
            saved.created_at = now.clone();
        }
        saved.name = trimmed_name.to_string();
        saved.updated_at = now;

        let engine_str = serialize_enum(&saved.engine)?;
        let env_str = serialize_enum(&saved.environment)?;
        let tls_json = serde_json::to_string(&saved.tls).map_err(map_json_err)?;
        let ssh_json = serde_json::to_string(&saved.ssh).map_err(map_json_err)?;
        let options_json = serde_json::to_string(&saved.options).map_err(map_json_err)?;

        let conn = self.lock_conn()?;
        conn.execute(
            "INSERT INTO connections (
                id, workspace_id, folder_id, name, engine, environment, host, port,
                database_name, username, tls_config_json, ssh_config_json, read_only,
                secret_ref, options_json, sort_order, created_at, updated_at
             )
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18)
             ON CONFLICT(id) DO UPDATE SET
                workspace_id = excluded.workspace_id,
                folder_id = excluded.folder_id,
                name = excluded.name,
                engine = excluded.engine,
                environment = excluded.environment,
                host = excluded.host,
                port = excluded.port,
                database_name = excluded.database_name,
                username = excluded.username,
                tls_config_json = excluded.tls_config_json,
                ssh_config_json = excluded.ssh_config_json,
                read_only = excluded.read_only,
                secret_ref = excluded.secret_ref,
                options_json = excluded.options_json,
                sort_order = excluded.sort_order,
                updated_at = excluded.updated_at",
            params![
                saved.id,
                saved.workspace_id,
                saved.folder_id,
                saved.name,
                engine_str,
                env_str,
                saved.host,
                i64::from(saved.port),
                saved.database_name,
                saved.username,
                tls_json,
                ssh_json,
                i64::from(saved.read_only),
                saved.secret_ref,
                options_json,
                saved.sort_order,
                saved.created_at,
                saved.updated_at,
            ],
        )
        .map_err(map_db_err)?;

        Ok(saved)
    }

    pub fn delete_connection(&self, connection_id: &str) -> RiftResult<Option<String>> {
        let conn = self.lock_conn()?;
        let secret_ref: Option<String> = conn
            .query_row(
                "SELECT secret_ref FROM connections WHERE id = ?1",
                [connection_id],
                |row| row.get(0),
            )
            .optional()
            .map_err(map_db_err)?
            .flatten();

        let deleted = conn
            .execute("DELETE FROM connections WHERE id = ?1", [connection_id])
            .map_err(map_db_err)?;
        if deleted == 0 {
            return Err(RiftError::NotFound(format!(
                "Connection '{connection_id}' not found."
            )));
        }
        Ok(secret_ref)
    }

    pub fn reorder_connections(&self, workspace_id: &str, ordered_ids: &[String]) -> RiftResult<()> {
        let mut conn = self.lock_conn()?;
        let tx = conn.transaction().map_err(map_db_err)?;
        for (idx, id) in ordered_ids.iter().enumerate() {
            tx.execute(
                "UPDATE connections SET sort_order = ?1 WHERE id = ?2 AND workspace_id = ?3",
                params![idx as i32, id, workspace_id],
            )
            .map_err(map_db_err)?;
        }
        tx.commit().map_err(map_db_err)?;
        Ok(())
    }

    // -----------------------------------------------------------------------
    // Saved Queries
    // -----------------------------------------------------------------------

    pub fn list_saved_queries(&self, workspace_id: &str) -> RiftResult<Vec<SavedQuery>> {
        let conn = self.lock_conn()?;
        let mut stmt = conn
            .prepare(
                "SELECT id, workspace_id, connection_id, folder_name, target_table, title, engine, body,
                        sort_order, created_at, updated_at
                 FROM saved_queries
                 WHERE workspace_id = ?1
                 ORDER BY sort_order ASC, title ASC, updated_at DESC",
            )
            .map_err(map_db_err)?;
        let rows = stmt
            .query_map([workspace_id], |row| {
                let engine_str: String = row.get(6)?;
                let engine: EngineKind = serde_json::from_value(serde_json::Value::String(
                    engine_str,
                ))
                .map_err(|e| {
                    rusqlite::Error::FromSqlConversionFailure(
                        6,
                        rusqlite::types::Type::Text,
                        Box::new(e),
                    )
                })?;
                Ok(SavedQuery {
                    id: row.get(0)?,
                    workspace_id: row.get(1)?,
                    connection_id: row.get(2)?,
                    folder_name: row.get(3)?,
                    target_table: row.get(4)?,
                    title: row.get(5)?,
                    engine,
                    body: row.get(7)?,
                    sort_order: row.get(8)?,
                    created_at: row.get(9)?,
                    updated_at: row.get(10)?,
                })
            })
            .map_err(map_db_err)?;
        rows.collect::<Result<Vec<_>, _>>().map_err(map_db_err)
    }

    pub fn save_query(&self, query: &SavedQuery) -> RiftResult<SavedQuery> {
        let trimmed_title = query.title.trim();
        if trimmed_title.is_empty() {
            return Err(RiftError::Validation(
                "Query title cannot be empty.".to_string(),
            ));
        }
        let now = utc_now_rfc3339();
        let mut saved = query.clone();
        if saved.id.trim().is_empty() {
            saved.id = uuid::Uuid::new_v4().to_string();
        }
        if saved.created_at.trim().is_empty() {
            saved.created_at = now.clone();
        }
        saved.title = trimmed_title.to_string();
        saved.folder_name = saved
            .folder_name
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string);
        saved.target_table = saved
            .target_table
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string);
        saved.updated_at = now;

        let engine_str = serialize_enum(&saved.engine)?;
        let conn = self.lock_conn()?;
        conn.execute(
            "INSERT INTO saved_queries (
                id, workspace_id, connection_id, folder_name, target_table, title, engine, body,
                sort_order, created_at, updated_at
             )
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)
             ON CONFLICT(id) DO UPDATE SET
                connection_id = excluded.connection_id,
                folder_name = excluded.folder_name,
                target_table = excluded.target_table,
                title = excluded.title,
                engine = excluded.engine,
                body = excluded.body,
                sort_order = excluded.sort_order,
                updated_at = excluded.updated_at",
            params![
                saved.id,
                saved.workspace_id,
                saved.connection_id,
                saved.folder_name,
                saved.target_table,
                saved.title,
                engine_str,
                saved.body,
                saved.sort_order,
                saved.created_at,
                saved.updated_at,
            ],
        )
        .map_err(map_db_err)?;
        Ok(saved)
    }

    pub fn delete_saved_query(&self, query_id: &str) -> RiftResult<()> {
        let conn = self.lock_conn()?;
        let deleted = conn
            .execute("DELETE FROM saved_queries WHERE id = ?1", [query_id])
            .map_err(map_db_err)?;
        if deleted == 0 {
            return Err(RiftError::NotFound(format!(
                "Saved query '{query_id}' not found."
            )));
        }
        Ok(())
    }

    pub fn reorder_saved_queries(
        &self,
        workspace_id: &str,
        ordered_ids: &[String],
    ) -> RiftResult<()> {
        let mut conn = self.lock_conn()?;
        let tx = conn.transaction().map_err(map_db_err)?;
        for (idx, id) in ordered_ids.iter().enumerate() {
            tx.execute(
                "UPDATE saved_queries SET sort_order = ?1 WHERE id = ?2 AND workspace_id = ?3",
                params![idx as i32, id, workspace_id],
            )
            .map_err(map_db_err)?;
        }
        tx.commit().map_err(map_db_err)?;
        Ok(())
    }

    // -----------------------------------------------------------------------
    // Query History (With Search & Retention Cap)
    // -----------------------------------------------------------------------

    pub fn record_query_history(
        &self,
        entry: &QueryHistoryEntry,
        max_entries: usize,
    ) -> RiftResult<()> {
        let engine_str = serialize_enum(&entry.engine)?;
        let status_str = serialize_enum(&entry.status)?;
        let conn = self.lock_conn()?;

        conn.execute(
            "INSERT INTO query_history (
                id, workspace_id, connection_id, engine, database_name, body,
                duration_ms, row_count, status, error_summary, executed_at
             )
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)",
            params![
                entry.id,
                entry.workspace_id,
                entry.connection_id,
                engine_str,
                entry.database_name,
                entry.body,
                entry.duration_ms.min(i64::MAX as u64) as i64,
                entry.row_count.map(|v| v.min(i64::MAX as u64) as i64),
                status_str,
                entry.error_summary,
                entry.executed_at,
            ],
        )
        .map_err(map_db_err)?;

        if max_entries > 0 {
            conn.execute(
                "DELETE FROM query_history
                 WHERE workspace_id = ?1
                   AND id NOT IN (
                       SELECT id FROM query_history
                       WHERE workspace_id = ?1
                       ORDER BY executed_at DESC, rowid DESC
                       LIMIT ?2
                   )",
                params![entry.workspace_id, max_entries as i64],
            )
            .map_err(map_db_err)?;
        }

        Ok(())
    }

    pub fn list_query_history(
        &self,
        workspace_id: &str,
        search: Option<&str>,
        limit: usize,
        offset: usize,
    ) -> RiftResult<Vec<QueryHistoryEntry>> {
        let conn = self.lock_conn()?;
        let effective_limit = limit.clamp(1, 500) as i64;
        let effective_offset = offset as i64;

        let trimmed_search = search.map(str::trim).filter(|s| !s.is_empty());
        let like_pattern = trimmed_search.map(|s| format!("%{s}%"));

        let sql = if like_pattern.is_some() {
            "SELECT id, workspace_id, connection_id, engine, database_name, body,
                    duration_ms, row_count, status, error_summary, executed_at
             FROM query_history
             WHERE workspace_id = ?1
               AND (body LIKE ?2 OR COALESCE(database_name, '') LIKE ?2)
             ORDER BY executed_at DESC, rowid DESC
             LIMIT ?3 OFFSET ?4"
        } else {
            "SELECT id, workspace_id, connection_id, engine, database_name, body,
                    duration_ms, row_count, status, error_summary, executed_at
             FROM query_history
             WHERE workspace_id = ?1
             ORDER BY executed_at DESC, rowid DESC
             LIMIT ?2 OFFSET ?3"
        };

        let mut stmt = conn.prepare(sql).map_err(map_db_err)?;
        let rows = if let Some(pattern) = like_pattern {
            stmt.query_map(
                params![workspace_id, pattern, effective_limit, effective_offset],
                map_history_row,
            )
            .map_err(map_db_err)?
            .collect::<Result<Vec<_>, _>>()
            .map_err(map_db_err)?
        } else {
            stmt.query_map(
                params![workspace_id, effective_limit, effective_offset],
                map_history_row,
            )
            .map_err(map_db_err)?
            .collect::<Result<Vec<_>, _>>()
            .map_err(map_db_err)?
        };

        Ok(rows)
    }

    pub fn clear_query_history(&self, workspace_id: &str) -> RiftResult<()> {
        let conn = self.lock_conn()?;
        conn.execute(
            "DELETE FROM query_history WHERE workspace_id = ?1",
            [workspace_id],
        )
        .map_err(map_db_err)?;
        Ok(())
    }

    pub fn delete_query_history_entry(&self, entry_id: &str) -> RiftResult<()> {
        let conn = self.lock_conn()?;
        let deleted = conn
            .execute("DELETE FROM query_history WHERE id = ?1", [entry_id])
            .map_err(map_db_err)?;
        if deleted == 0 {
            return Err(RiftError::NotFound(format!(
                "Query history entry '{entry_id}' not found."
            )));
        }
        Ok(())
    }

    // -----------------------------------------------------------------------
    // Preferences
    // -----------------------------------------------------------------------

    pub fn get_preference(&self, key: &str) -> RiftResult<Option<serde_json::Value>> {
        let conn = self.lock_conn()?;
        let raw: Option<String> = conn
            .query_row(
                "SELECT value_json FROM preferences WHERE key = ?1",
                [key],
                |row| row.get(0),
            )
            .optional()
            .map_err(map_db_err)?;
        match raw {
            Some(json_str) => Ok(Some(
                serde_json::from_str(&json_str).map_err(map_json_err)?,
            )),
            None => Ok(None),
        }
    }

    pub fn list_preferences(&self) -> RiftResult<HashMap<String, serde_json::Value>> {
        let conn = self.lock_conn()?;
        let mut stmt = conn
            .prepare("SELECT key, value_json FROM preferences ORDER BY key ASC")
            .map_err(map_db_err)?;
        let rows = stmt
            .query_map([], |row| {
                let key: String = row.get(0)?;
                let value_json: String = row.get(1)?;
                Ok((key, value_json))
            })
            .map_err(map_db_err)?;

        let mut map = HashMap::new();
        for pair in rows {
            let (key, value_json) = pair.map_err(map_db_err)?;
            let val: serde_json::Value =
                serde_json::from_str(&value_json).map_err(map_json_err)?;
            map.insert(key, val);
        }
        Ok(map)
    }

    pub fn set_preference(&self, key: &str, value: &serde_json::Value) -> RiftResult<()> {
        let trimmed = key.trim();
        if trimmed.is_empty() {
            return Err(RiftError::Validation(
                "Preference key cannot be empty.".to_string(),
            ));
        }
        let encoded = serde_json::to_string(value).map_err(map_json_err)?;
        let conn = self.lock_conn()?;
        conn.execute(
            "INSERT INTO preferences (key, value_json, updated_at)
             VALUES (?1, ?2, ?3)
             ON CONFLICT(key) DO UPDATE SET
               value_json = excluded.value_json,
               updated_at = excluded.updated_at",
            params![trimmed, encoded, utc_now_rfc3339()],
        )
        .map_err(map_db_err)?;
        Ok(())
    }

    // -----------------------------------------------------------------------
    // Git Sync Metadata & Snapshot Application
    // -----------------------------------------------------------------------

    pub fn get_workspace(&self, workspace_id: &str) -> RiftResult<Workspace> {
        let conn = self.lock_conn()?;
        conn.query_row(
            "SELECT id, name, created_at, updated_at FROM workspaces WHERE id = ?1",
            [workspace_id],
            |row| {
                Ok(Workspace {
                    id: row.get(0)?,
                    name: row.get(1)?,
                    created_at: row.get(2)?,
                    updated_at: row.get(3)?,
                })
            },
        )
        .optional()
        .map_err(map_db_err)?
        .ok_or_else(|| RiftError::NotFound(format!("Workspace '{workspace_id}' not found.")))
    }

    pub fn get_workspace_id_for_folder(&self, folder_id: &str) -> RiftResult<Option<String>> {
        let conn = self.lock_conn()?;
        conn.query_row(
            "SELECT workspace_id FROM connection_folders WHERE id = ?1",
            [folder_id],
            |row| row.get(0),
        )
        .optional()
        .map_err(map_db_err)
    }

    pub fn get_workspace_id_for_connection(&self, connection_id: &str) -> RiftResult<Option<String>> {
        let conn = self.lock_conn()?;
        conn.query_row(
            "SELECT workspace_id FROM connections WHERE id = ?1",
            [connection_id],
            |row| row.get(0),
        )
        .optional()
        .map_err(map_db_err)
    }

    pub fn get_workspace_id_for_saved_query(&self, query_id: &str) -> RiftResult<Option<String>> {
        let conn = self.lock_conn()?;
        conn.query_row(
            "SELECT workspace_id FROM saved_queries WHERE id = ?1",
            [query_id],
            |row| row.get(0),
        )
        .optional()
        .map_err(map_db_err)
    }

    pub fn get_git_sync_binding(&self, workspace_id: &str) -> RiftResult<Option<GitSyncBindingRow>> {
        let conn = self.lock_conn()?;
        conn.query_row(
            "SELECT workspace_id, sync_dir, auto_sync, last_synced_at, last_disk_fingerprint,
                    base_snapshot_json, updated_at, enabled, remote_url, branch, auto_push,
                    auto_push_delay_secs, auto_fetch, auto_fetch_interval_mins,
                    fetch_snooze_mins, git_auth_username, git_secret_ref
             FROM workspace_git_sync
             WHERE workspace_id = ?1",
            [workspace_id],
            map_git_sync_row,
        )
        .optional()
        .map_err(map_db_err)
    }

    pub fn list_git_sync_bindings(&self) -> RiftResult<Vec<GitSyncBindingRow>> {
        let conn = self.lock_conn()?;
        let mut stmt = conn
            .prepare(
                "SELECT workspace_id, sync_dir, auto_sync, last_synced_at, last_disk_fingerprint,
                        base_snapshot_json, updated_at, enabled, remote_url, branch, auto_push,
                        auto_push_delay_secs, auto_fetch, auto_fetch_interval_mins,
                        fetch_snooze_mins, git_auth_username, git_secret_ref
                 FROM workspace_git_sync
                 ORDER BY workspace_id ASC",
            )
            .map_err(map_db_err)?;
        let rows = stmt
            .query_map([], map_git_sync_row)
            .map_err(map_db_err)?;
        rows.collect::<Result<Vec<_>, _>>().map_err(map_db_err)
    }

    pub fn upsert_git_sync_binding(&self, row: &GitSyncBindingRow) -> RiftResult<()> {
        let conn = self.lock_conn()?;
        conn.execute(
            "INSERT INTO workspace_git_sync (
                workspace_id, sync_dir, auto_sync, last_synced_at, last_disk_fingerprint,
                base_snapshot_json, updated_at, enabled, remote_url, branch, auto_push,
                auto_push_delay_secs, auto_fetch, auto_fetch_interval_mins,
                fetch_snooze_mins, git_auth_username, git_secret_ref
             )
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17)
             ON CONFLICT(workspace_id) DO UPDATE SET
                sync_dir = excluded.sync_dir,
                auto_sync = excluded.auto_sync,
                last_synced_at = excluded.last_synced_at,
                last_disk_fingerprint = excluded.last_disk_fingerprint,
                base_snapshot_json = excluded.base_snapshot_json,
                updated_at = excluded.updated_at,
                enabled = excluded.enabled,
                remote_url = excluded.remote_url,
                branch = excluded.branch,
                auto_push = excluded.auto_push,
                auto_push_delay_secs = excluded.auto_push_delay_secs,
                auto_fetch = excluded.auto_fetch,
                auto_fetch_interval_mins = excluded.auto_fetch_interval_mins,
                fetch_snooze_mins = excluded.fetch_snooze_mins,
                git_auth_username = excluded.git_auth_username,
                git_secret_ref = excluded.git_secret_ref",
            params![
                row.workspace_id,
                row.sync_dir,
                i64::from(row.auto_sync),
                row.last_synced_at,
                row.last_disk_fingerprint,
                row.base_snapshot_json,
                row.updated_at,
                i64::from(row.enabled),
                row.remote_url,
                row.branch,
                i64::from(row.auto_push),
                i64::try_from(row.auto_push_delay_secs).unwrap_or(15),
                i64::from(row.auto_fetch),
                i64::try_from(row.auto_fetch_interval_mins).unwrap_or(5),
                i64::try_from(row.fetch_snooze_mins).unwrap_or(30),
                row.git_auth_username,
                row.git_secret_ref,
            ],
        )
        .map_err(map_db_err)?;
        Ok(())
    }

    pub fn delete_git_sync_binding(&self, workspace_id: &str) -> RiftResult<()> {
        let conn = self.lock_conn()?;
        conn.execute(
            "DELETE FROM workspace_git_sync WHERE workspace_id = ?1",
            [workspace_id],
        )
        .map_err(map_db_err)?;
        Ok(())
    }

    pub fn apply_sync_snapshot_to_workspace(
        &self,
        workspace_id: &str,
        snapshot: &crate::sync::format::WorkspaceSyncSnapshot,
    ) -> RiftResult<()> {
        let now = utc_now_rfc3339();
        let mut conn = self.lock_conn()?;
        let tx = conn.transaction().map_err(map_db_err)?;

        let ws_name = snapshot.workspace_name.trim();
        if ws_name.is_empty() {
            return Err(RiftError::Validation(
                "Synced workspace name cannot be empty.".to_string(),
            ));
        }

        let updated_ws = tx
            .execute(
                "UPDATE workspaces SET name = ?1, updated_at = ?2 WHERE id = ?3",
                params![ws_name, now, workspace_id],
            )
            .map_err(map_db_err)?;
        if updated_ws == 0 {
            return Err(RiftError::NotFound(format!(
                "Workspace '{workspace_id}' not found."
            )));
        }

        struct PreservedConnectionMeta {
            secret_ref: Option<String>,
            has_client_key: bool,
            created_at: String,
        }

        let existing_conns: HashMap<String, PreservedConnectionMeta> = {
            let mut stmt = tx
                .prepare(
                    "SELECT id, secret_ref, tls_config_json, created_at
                     FROM connections WHERE workspace_id = ?1",
                )
                .map_err(map_db_err)?;
            let rows = stmt
                .query_map([workspace_id], |row| {
                    let id: String = row.get(0)?;
                    let secret_ref: Option<String> = row.get(1)?;
                    let tls_json: String = row.get(2)?;
                    let created_at: String = row.get(3)?;
                    let tls: TlsConfig = decode_col_json(2, &tls_json)?;
                    Ok((
                        id,
                        PreservedConnectionMeta {
                            secret_ref,
                            has_client_key: tls.has_client_key,
                            created_at,
                        },
                    ))
                })
                .map_err(map_db_err)?;
            rows.collect::<Result<HashMap<_, _>, _>>().map_err(map_db_err)?
        };

        let existing_queries: HashMap<String, String> = {
            let mut stmt = tx
                .prepare("SELECT id, created_at FROM saved_queries WHERE workspace_id = ?1")
                .map_err(map_db_err)?;
            let rows = stmt
                .query_map([workspace_id], |row| {
                    Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
                })
                .map_err(map_db_err)?;
            rows.collect::<Result<HashMap<_, _>, _>>().map_err(map_db_err)?
        };

        let existing_folder_ids: Vec<String> = {
            let mut stmt = tx
                .prepare("SELECT id FROM connection_folders WHERE workspace_id = ?1")
                .map_err(map_db_err)?;
            let rows = stmt
                .query_map([workspace_id], |row| row.get(0))
                .map_err(map_db_err)?;
            rows.collect::<Result<Vec<String>, _>>().map_err(map_db_err)?
        };

        // 1. Delete removed saved queries and connections first (never touch SecretStore).
        for sq_id in existing_queries.keys() {
            if !snapshot.saved_queries.contains_key(sq_id) {
                tx.execute(
                    "DELETE FROM saved_queries WHERE id = ?1 AND workspace_id = ?2",
                    params![sq_id, workspace_id],
                )
                .map_err(map_db_err)?;
            }
        }
        for conn_id in existing_conns.keys() {
            if !snapshot.connections.contains_key(conn_id) {
                tx.execute(
                    "DELETE FROM connections WHERE id = ?1 AND workspace_id = ?2",
                    params![conn_id, workspace_id],
                )
                .map_err(map_db_err)?;
            }
        }

        // 2. Upsert folders topologically so parent_id FKs always resolve cleanly.
        let exported_folders: Vec<ExportedFolder> = snapshot
            .folders
            .values()
            .map(|f| ExportedFolder {
                id: f.id.clone(),
                parent_id: f.parent_id.clone(),
                name: f.name.clone(),
                sort_order: f.sort_order,
            })
            .collect();
        let ordered_folders = order_folders_topologically(&exported_folders);
        let valid_folder_ids: HashSet<String> =
            ordered_folders.iter().map(|f| f.id.clone()).collect();

        for folder in &ordered_folders {
            let trimmed = folder.name.trim();
            if trimmed.is_empty() {
                continue;
            }
            let parent_id = folder
                .parent_id
                .as_ref()
                .filter(|pid| valid_folder_ids.contains(*pid) && *pid != &folder.id)
                .cloned();
            tx.execute(
                "INSERT INTO connection_folders (id, workspace_id, parent_id, name, sort_order)
                 VALUES (?1, ?2, ?3, ?4, ?5)
                 ON CONFLICT(id) DO UPDATE SET
                    workspace_id = excluded.workspace_id,
                    parent_id = excluded.parent_id,
                    name = excluded.name,
                    sort_order = excluded.sort_order",
                params![folder.id, workspace_id, parent_id, trimmed, folder.sort_order],
            )
            .map_err(map_db_err)?;
        }

        // 3. Upsert connections, preserving local secret_ref, tls.has_client_key, and created_at.
        let mut valid_conn_ids: HashSet<String> = HashSet::new();
        for c in snapshot.connections.values() {
            let trimmed_name = c.name.trim();
            if trimmed_name.is_empty() {
                continue;
            }
            let preserved = existing_conns.get(&c.id);
            let folder_id = c
                .folder_id
                .as_ref()
                .filter(|fid| valid_folder_ids.contains(*fid))
                .cloned();
            let tls = TlsConfig {
                mode: c.tls.mode,
                ca_cert_path: c.tls.ca_cert_path.clone(),
                client_cert_path: c.tls.client_cert_path.clone(),
                has_client_key: preserved.map(|p| p.has_client_key).unwrap_or(false),
            };
            let ssh = SshConfig {
                enabled: c.ssh.enabled,
                host: c.ssh.host.clone(),
                port: c.ssh.port,
                username: c.ssh.username.clone(),
                auth_method: c.ssh.auth_method,
                private_key_path: c.ssh.private_key_path.clone(),
                known_host_fingerprint: c.ssh.known_host_fingerprint.clone(),
            };
            let secret_ref = preserved.and_then(|p| p.secret_ref.clone());
            let created_at = preserved
                .map(|p| p.created_at.clone())
                .filter(|s| !s.is_empty())
                .unwrap_or_else(|| now.clone());

            let engine_str = serialize_enum(&c.engine)?;
            let env_str = serialize_enum(&c.environment)?;
            let tls_json = serde_json::to_string(&tls).map_err(map_json_err)?;
            let ssh_json = serde_json::to_string(&ssh).map_err(map_json_err)?;
            let options_json =
                serde_json::to_string(&sanitize_options_value(&c.options)).map_err(map_json_err)?;

            tx.execute(
                "INSERT INTO connections (
                    id, workspace_id, folder_id, name, engine, environment, host, port,
                    database_name, username, tls_config_json, ssh_config_json, read_only,
                    secret_ref, options_json, sort_order, created_at, updated_at
                 )
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18)
                 ON CONFLICT(id) DO UPDATE SET
                    workspace_id = excluded.workspace_id,
                    folder_id = excluded.folder_id,
                    name = excluded.name,
                    engine = excluded.engine,
                    environment = excluded.environment,
                    host = excluded.host,
                    port = excluded.port,
                    database_name = excluded.database_name,
                    username = excluded.username,
                    tls_config_json = excluded.tls_config_json,
                    ssh_config_json = excluded.ssh_config_json,
                    read_only = excluded.read_only,
                    secret_ref = excluded.secret_ref,
                    options_json = excluded.options_json,
                    sort_order = excluded.sort_order,
                    updated_at = excluded.updated_at",
                params![
                    c.id,
                    workspace_id,
                    folder_id,
                    trimmed_name,
                    engine_str,
                    env_str,
                    c.host,
                    i64::from(c.port),
                    c.database_name,
                    c.username,
                    tls_json,
                    ssh_json,
                    i64::from(c.read_only),
                    secret_ref,
                    options_json,
                    c.sort_order,
                    created_at,
                    now,
                ],
            )
            .map_err(map_db_err)?;
            valid_conn_ids.insert(c.id.clone());
        }

        // 4. Delete removed folders now that kept connections/folders no longer reference them.
        for folder_id in &existing_folder_ids {
            if !valid_folder_ids.contains(folder_id) {
                tx.execute(
                    "DELETE FROM connection_folders WHERE id = ?1 AND workspace_id = ?2",
                    params![folder_id, workspace_id],
                )
                .map_err(map_db_err)?;
            }
        }

        // 5. Upsert saved queries, preserving created_at and clearing dangling connection_id.
        for sq in snapshot.saved_queries.values() {
            let trimmed_title = sq.title.trim();
            if trimmed_title.is_empty() {
                continue;
            }
            let conn_id = sq
                .connection_id
                .as_ref()
                .filter(|cid| valid_conn_ids.contains(*cid))
                .cloned();
            let created_at = existing_queries
                .get(&sq.id)
                .cloned()
                .filter(|s| !s.is_empty())
                .unwrap_or_else(|| now.clone());
            let engine_str = serialize_enum(&sq.engine)?;

            tx.execute(
                "INSERT INTO saved_queries (
                    id, workspace_id, connection_id, folder_name, target_table, title, engine, body,
                    sort_order, created_at, updated_at
                 )
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)
                 ON CONFLICT(id) DO UPDATE SET
                    workspace_id = excluded.workspace_id,
                    connection_id = excluded.connection_id,
                    folder_name = excluded.folder_name,
                    target_table = excluded.target_table,
                    title = excluded.title,
                    engine = excluded.engine,
                    body = excluded.body,
                    sort_order = excluded.sort_order,
                    updated_at = excluded.updated_at",
                params![
                    sq.id,
                    workspace_id,
                    conn_id,
                    sq.folder_name,
                    sq.target_table,
                    trimmed_title,
                    engine_str,
                    sq.body,
                    sq.sort_order,
                    created_at,
                    now,
                ],
            )
            .map_err(map_db_err)?;
        }

        tx.commit().map_err(map_db_err)?;
        Ok(())
    }
}

fn map_git_sync_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<GitSyncBindingRow> {
    let auto_sync_i64: i64 = row.get(2)?;
    let enabled_i64: i64 = row.get(7)?;
    let auto_push_i64: i64 = row.get(10)?;
    let delay_secs_i64: i64 = row.get(11)?;
    let auto_fetch_i64: i64 = row.get(12)?;
    let fetch_interval_i64: i64 = row.get(13)?;
    let fetch_snooze_i64: i64 = row.get(14)?;
    Ok(GitSyncBindingRow {
        workspace_id: row.get(0)?,
        sync_dir: row.get(1)?,
        auto_sync: auto_sync_i64 != 0,
        last_synced_at: row.get(3)?,
        last_disk_fingerprint: row.get(4)?,
        base_snapshot_json: row.get(5)?,
        updated_at: row.get(6)?,
        enabled: enabled_i64 != 0,
        remote_url: row.get(8)?,
        branch: row.get(9)?,
        auto_push: auto_push_i64 != 0,
        auto_push_delay_secs: delay_secs_i64.clamp(5, 300) as u64,
        auto_fetch: auto_fetch_i64 != 0,
        auto_fetch_interval_mins: fetch_interval_i64.clamp(1, 240) as u64,
        fetch_snooze_mins: fetch_snooze_i64.clamp(5, 240) as u64,
        git_auth_username: row.get(15)?,
        git_secret_ref: row.get(16)?,
    })
}

fn map_db_err(err: rusqlite::Error) -> RiftError {
    RiftError::Storage(format!("SQLite error: {err}"))
}

fn map_json_err(err: serde_json::Error) -> RiftError {
    RiftError::Storage(format!("JSON serialization error in storage: {err}"))
}

fn serialize_enum<T: serde::Serialize>(val: &T) -> RiftResult<String> {
    match serde_json::to_value(val).map_err(map_json_err)? {
        serde_json::Value::String(s) => Ok(s),
        other => Err(RiftError::Storage(format!(
            "Expected string enum serialization, got {other}"
        ))),
    }
}

fn decode_col_json<T: serde::de::DeserializeOwned>(
    col_idx: usize,
    raw: &str,
) -> rusqlite::Result<T> {
    serde_json::from_str(raw).map_err(|e| {
        rusqlite::Error::FromSqlConversionFailure(col_idx, rusqlite::types::Type::Text, Box::new(e))
    })
}

fn decode_col_enum<T: serde::de::DeserializeOwned>(
    col_idx: usize,
    raw: String,
) -> rusqlite::Result<T> {
    serde_json::from_value(serde_json::Value::String(raw)).map_err(|e| {
        rusqlite::Error::FromSqlConversionFailure(col_idx, rusqlite::types::Type::Text, Box::new(e))
    })
}

fn map_connection_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<ConnectionProfile> {
    let engine_str: String = row.get(4)?;
    let env_str: String = row.get(5)?;
    let port_i64: i64 = row.get(7)?;
    let tls_json: String = row.get(10)?;
    let ssh_json: String = row.get(11)?;
    let read_only_i64: i64 = row.get(12)?;
    let options_json: String = row.get(14)?;

    let engine: EngineKind = decode_col_enum(4, engine_str)?;
    let environment: EnvironmentTag = decode_col_enum(5, env_str)?;
    let tls: TlsConfig = decode_col_json(10, &tls_json)?;
    let ssh: SshConfig = decode_col_json(11, &ssh_json)?;
    let options: serde_json::Value = decode_col_json(14, &options_json)?;

    Ok(ConnectionProfile {
        id: row.get(0)?,
        workspace_id: row.get(1)?,
        folder_id: row.get(2)?,
        name: row.get(3)?,
        engine,
        environment,
        host: row.get(6)?,
        port: u16::try_from(port_i64).unwrap_or(engine.default_port()),
        database_name: row.get(8)?,
        username: row.get(9)?,
        tls,
        ssh,
        read_only: read_only_i64 != 0,
        secret_ref: row.get(13)?,
        options,
        sort_order: row.get(15)?,
        created_at: row.get(16)?,
        updated_at: row.get(17)?,
    })
}

fn map_history_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<QueryHistoryEntry> {
    let engine_str: String = row.get(3)?;
    let status_str: String = row.get(8)?;
    let duration_i64: i64 = row.get(6)?;
    let row_count_i64: Option<i64> = row.get(7)?;

    Ok(QueryHistoryEntry {
        id: row.get(0)?,
        workspace_id: row.get(1)?,
        connection_id: row.get(2)?,
        engine: decode_col_enum(3, engine_str)?,
        database_name: row.get(4)?,
        body: row.get(5)?,
        duration_ms: duration_i64.max(0) as u64,
        row_count: row_count_i64.map(|v| v.max(0) as u64),
        status: decode_col_enum(8, status_str)?,
        error_summary: row.get(9)?,
        executed_at: row.get(10)?,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::models::QueryHistoryStatus;

    fn sample_connection(ws_id: &str, folder_id: Option<String>, name: &str) -> ConnectionProfile {
        ConnectionProfile {
            id: uuid::Uuid::new_v4().to_string(),
            workspace_id: ws_id.to_string(),
            folder_id,
            name: name.to_string(),
            engine: EngineKind::Postgres,
            environment: EnvironmentTag::Dev,
            host: "localhost".to_string(),
            port: 5432,
            database_name: Some("rift_dev".to_string()),
            username: Some("rift".to_string()),
            tls: TlsConfig::default(),
            ssh: SshConfig::default(),
            read_only: false,
            secret_ref: Some("sec-ref-uuid".to_string()),
            options: serde_json::json!({"max_rows": 500}),
            sort_order: 0,
            created_at: String::new(),
            updated_at: String::new(),
        }
    }

    #[test]
    fn migrations_are_idempotent_and_connections_table_has_no_secret_columns() {
        let dir = std::env::temp_dir().join(format!("riftdb-test-{}", uuid::Uuid::new_v4()));
        let db_path = dir.join("riftdb.sqlite");

        {
            let store = SqliteStore::open(&db_path).expect("open sqlite store");
            let conn = store.lock_conn().expect("lock");
            let mode: String = conn
                .query_row("PRAGMA journal_mode", [], |r| r.get(0))
                .expect("read journal_mode");
            assert_eq!(mode.to_lowercase(), "wal");

            let mut stmt = conn
                .prepare("PRAGMA table_info(connections)")
                .expect("table_info");
            let cols: Vec<String> = stmt
                .query_map([], |r| r.get::<_, String>(1))
                .expect("cols")
                .collect::<Result<Vec<_>, _>>()
                .expect("collect");

            for forbidden in ["password", "ssh_password", "ssh_private_key", "passphrase", "client_key"] {
                assert!(
                    !cols.iter().any(|c| c == forbidden),
                    "connections table must never contain secret column {forbidden}"
                );
            }
            assert!(cols.iter().any(|c| c == "secret_ref"));
        }

        // Re-opening runs migrations idempotently and preserves seeded default workspace
        {
            let store = SqliteStore::open(&db_path).expect("re-open sqlite store");
            assert_eq!(store.list_workspaces().expect("list").len(), 1);
        }

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn workspaces_folders_connections_and_cascades_work() {
        let store = SqliteStore::open_in_memory().expect("open in-memory");
        let default_ws = store.list_workspaces().expect("default").remove(0);

        let ops_ws = store.create_workspace("Ops").expect("create Ops");
        let renamed = store
            .rename_workspace(&ops_ws.id, "Production Ops")
            .expect("rename");
        assert_eq!(renamed.name, "Production Ops");

        let folder = store
            .save_folder(&ConnectionFolder {
                id: String::new(),
                workspace_id: ops_ws.id.clone(),
                parent_id: None,
                name: "Core".to_string(),
                sort_order: 1,
            })
            .expect("save folder");

        let conn_a = store
            .save_connection(&sample_connection(
                &ops_ws.id,
                Some(folder.id.clone()),
                "pg-primary",
            ))
            .expect("save conn_a");

        // Deleting folder sets folder_id = NULL without deleting connection
        store.delete_folder(&folder.id).expect("delete folder");
        let fetched = store.get_connection(&conn_a.id).expect("get conn_a");
        assert_eq!(fetched.folder_id, None);

        // Deleting connection returns its secret_ref for SecretStore cleanup
        let conn_b = store
            .save_connection(&sample_connection(&ops_ws.id, None, "pg-replica"))
            .expect("save conn_b");
        let removed_ref = store.delete_connection(&conn_b.id).expect("delete conn_b");
        assert_eq!(removed_ref.as_deref(), Some("sec-ref-uuid"));

        // Deleting workspace cascades remaining connections cleanly
        store.delete_workspace(&ops_ws.id).expect("delete workspace");
        assert!(store.list_connections(&ops_ws.id).expect("list").is_empty());

        // Cannot delete the final remaining workspace
        let err = store.delete_workspace(&default_ws.id).unwrap_err();
        assert!(matches!(err, RiftError::Validation(_)));
    }

    #[test]
    fn saved_queries_history_search_retention_and_preferences_work() {
        let store = SqliteStore::open_in_memory().expect("open in-memory");
        let ws = store.list_workspaces().expect("ws").remove(0);

        let sq = store
            .save_query(&SavedQuery {
                id: String::new(),
                workspace_id: ws.id.clone(),
                connection_id: None,
                folder_name: Some("Audit".to_string()),
                target_table: Some("public.users".to_string()),
                title: "Active Users".to_string(),
                engine: EngineKind::Postgres,
                body: "SELECT * FROM users WHERE active = true;".to_string(),
                sort_order: 0,
                created_at: String::new(),
                updated_at: String::new(),
            })
            .expect("save query");
        let saved_list = store.list_saved_queries(&ws.id).expect("list");
        assert_eq!(saved_list.len(), 1);
        assert_eq!(saved_list[0].target_table.as_deref(), Some("public.users"));
        store.delete_saved_query(&sq.id).expect("delete query");
        assert!(store.list_saved_queries(&ws.id).expect("list").is_empty());

        for idx in 1..=5 {
            store
                .record_query_history(
                    &QueryHistoryEntry {
                        id: format!("h-{idx}"),
                        workspace_id: ws.id.clone(),
                        connection_id: None,
                        engine: EngineKind::Postgres,
                        database_name: Some("app".to_string()),
                        body: if idx == 4 {
                            "SELECT * FROM invoices;".to_string()
                        } else {
                            format!("SELECT {idx};")
                        },
                        duration_ms: idx * 5,
                        row_count: Some(idx),
                        status: QueryHistoryStatus::Success,
                        error_summary: None,
                        executed_at: format!("2026-12-14T18:00:0{idx}Z"),
                    },
                    3,
                )
                .expect("record history");
        }

        // Retention cap kept the latest 3 entries (h-5, h-4, h-3)
        let recent = store
            .list_query_history(&ws.id, None, 10, 0)
            .expect("list history");
        assert_eq!(recent.len(), 3);
        assert_eq!(recent[0].id, "h-5");

        let filtered = store
            .list_query_history(&ws.id, Some("invoices"), 10, 0)
            .expect("search history");
        assert_eq!(filtered.len(), 1);
        assert_eq!(filtered[0].id, "h-4");

        store.clear_query_history(&ws.id).expect("clear history");
        assert!(store
            .list_query_history(&ws.id, None, 10, 0)
            .expect("empty")
            .is_empty());

        store
            .set_preference("ui.font_size", &serde_json::json!(14))
            .expect("set pref");
        assert_eq!(
            store.get_preference("ui.font_size").expect("get pref"),
            Some(serde_json::json!(14))
        );
        assert_eq!(
            store.list_preferences().expect("list prefs").get("ui.font_size"),
            Some(&serde_json::json!(14))
        );
    }

    #[test]
    fn reorder_connections_saved_queries_and_delete_individual_history_work() {
        let store = SqliteStore::open_in_memory().expect("open in-memory");
        let ws = store.list_workspaces().expect("ws").remove(0);

        let conn_a = store
            .save_connection(&sample_connection(&ws.id, None, "Zeta"))
            .expect("conn_a");
        let conn_b = store
            .save_connection(&sample_connection(&ws.id, None, "Alpha"))
            .expect("conn_b");

        store
            .reorder_connections(&ws.id, &[conn_a.id.clone(), conn_b.id.clone()])
            .expect("reorder connections");
        let listed_conns = store.list_connections(&ws.id).expect("list conns");
        assert_eq!(listed_conns[0].id, conn_a.id);
        assert_eq!(listed_conns[0].sort_order, 0);
        assert_eq!(listed_conns[1].id, conn_b.id);
        assert_eq!(listed_conns[1].sort_order, 1);

        let q1 = store
            .save_query(&SavedQuery {
                id: String::new(),
                workspace_id: ws.id.clone(),
                connection_id: Some(conn_a.id.clone()),
                folder_name: None,
                target_table: None,
                title: "Second Query".to_string(),
                engine: EngineKind::Postgres,
                body: "SELECT 2;".to_string(),
                sort_order: 1,
                created_at: String::new(),
                updated_at: String::new(),
            })
            .expect("q1");
        let q2 = store
            .save_query(&SavedQuery {
                id: String::new(),
                workspace_id: ws.id.clone(),
                connection_id: Some(conn_a.id.clone()),
                folder_name: None,
                target_table: None,
                title: "First Query".to_string(),
                engine: EngineKind::Postgres,
                body: "SELECT 1;".to_string(),
                sort_order: 0,
                created_at: String::new(),
                updated_at: String::new(),
            })
            .expect("q2");

        store
            .reorder_saved_queries(&ws.id, &[q1.id.clone(), q2.id.clone()])
            .expect("reorder queries");
        let listed_queries = store.list_saved_queries(&ws.id).expect("list queries");
        assert_eq!(listed_queries[0].id, q1.id);
        assert_eq!(listed_queries[0].sort_order, 0);
        assert_eq!(listed_queries[1].id, q2.id);
        assert_eq!(listed_queries[1].sort_order, 1);

        for idx in 1..=2 {
            store
                .record_query_history(
                    &QueryHistoryEntry {
                        id: format!("hist-{idx}"),
                        workspace_id: ws.id.clone(),
                        connection_id: Some(conn_a.id.clone()),
                        engine: EngineKind::Postgres,
                        database_name: None,
                        body: format!("SELECT {idx};"),
                        duration_ms: 1,
                        row_count: Some(1),
                        status: QueryHistoryStatus::Success,
                        error_summary: None,
                        executed_at: format!("2026-12-15T10:00:0{idx}Z"),
                    },
                    50,
                )
                .expect("record");
        }
        store
            .delete_query_history_entry("hist-1")
            .expect("delete individual entry");
        let remaining = store
            .list_query_history(&ws.id, None, 10, 0)
            .expect("remaining");
        assert_eq!(remaining.len(), 1);
        assert_eq!(remaining[0].id, "hist-2");

        assert!(matches!(
            store.delete_query_history_entry("missing-id"),
            Err(RiftError::NotFound(_))
        ));
    }

    #[test]
    fn custom_data_directory_migrates_persists_resets_and_falls_back_cleanly() {
        let root = std::env::temp_dir().join(format!("riftdb-datadir-{}", uuid::Uuid::new_v4()));
        let default_dir = root.join("default");
        let custom_dir = root.join("custom");

        {
            let store = SqliteStore::open_with_default_dir(default_dir.clone())
                .expect("open default dir");
            let info = store.storage_info();
            assert!(!info.is_custom);
            assert_eq!(PathBuf::from(&info.default_data_dir), default_dir);

            let ws = store.list_workspaces().expect("ws").remove(0);
            store
                .save_connection(&sample_connection(&ws.id, None, "migrated-pg"))
                .expect("save connection in default");

            let moved = store
                .set_data_directory(Some(custom_dir.clone()), true)
                .expect("move to custom dir");
            assert!(moved.is_custom);
            assert_eq!(PathBuf::from(&moved.current_data_dir), custom_dir);
            assert!(custom_dir.join(DB_FILE_NAME).exists());
            assert!(default_dir.join(storage_config::CONFIG_FILE_NAME).exists());

            let conns = store.list_connections(&ws.id).expect("migrated conns");
            assert_eq!(conns.len(), 1);
            assert_eq!(conns[0].name, "migrated-pg");
        }

        // Re-opening resolves the custom data dir from storage-config.json
        {
            let reopened = SqliteStore::open_with_default_dir(default_dir.clone())
                .expect("reopen custom dir");
            let info = reopened.storage_info();
            assert!(info.is_custom);
            assert_eq!(PathBuf::from(&info.current_data_dir), custom_dir);
            let ws = reopened.list_workspaces().expect("ws").remove(0);
            assert_eq!(
                reopened.list_connections(&ws.id).expect("conns").len(),
                1
            );

            // Reset back to default
            let reset = reopened
                .set_data_directory(None, false)
                .expect("reset to default");
            assert!(!reset.is_custom);
            assert_eq!(PathBuf::from(&reset.current_data_dir), default_dir);
            assert!(!default_dir.join(storage_config::CONFIG_FILE_NAME).exists());
        }

        // Fallback gracefully if storage-config points to a non-directory file path
        let blocking_file = root.join("not-a-dir");
        std::fs::write(&blocking_file, b"file").expect("write blocking file");
        save_storage_config(&default_dir, Some(&blocking_file)).expect("write bad config");
        {
            let fallback = SqliteStore::open_with_default_dir(default_dir.clone())
                .expect("fallback cleanly");
            assert!(!fallback.storage_info().is_custom);
            assert_eq!(fallback.active_data_dir(), default_dir);
        }

        let _ = std::fs::remove_dir_all(&root);
    }
}
