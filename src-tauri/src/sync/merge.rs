use std::collections::BTreeSet;

use serde::{Deserialize, Serialize};

use crate::error::{RiftError, RiftResult};

use super::format::{SyncConnection, SyncFolder, SyncSavedQuery, WorkspaceSyncSnapshot};

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum GitSyncEntityKind {
    Workspace,
    Folder,
    Connection,
    SavedQuery,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum GitSyncConflictReason {
    BothModified,
    ModifiedLocallyDeletedRemotely,
    DeletedLocallyModifiedRemotely,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum GitSyncConflictResolution {
    KeepLocal,
    TakeRemote,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct GitSyncConflict {
    pub entity_kind: GitSyncEntityKind,
    pub entity_id: String,
    pub label: String,
    pub reason: GitSyncConflictReason,
    pub local_preview: Option<String>,
    pub remote_preview: Option<String>,
}

#[derive(Debug, Clone)]
pub struct MergeOutcome {
    pub target_local: WorkspaceSyncSnapshot,
    pub target_remote: WorkspaceSyncSnapshot,
    pub next_base: WorkspaceSyncSnapshot,
    pub conflicts: Vec<GitSyncConflict>,
    pub pulled_count: usize,
    pub pushed_count: usize,
}

fn preview_folder(folder: &SyncFolder) -> String {
    format!(
        "Folder '{}' (parent: {}, order: {})",
        folder.name,
        folder.parent_id.as_deref().unwrap_or("root"),
        folder.sort_order
    )
}

fn preview_connection(conn: &SyncConnection) -> String {
    let user = conn.username.as_deref().unwrap_or("-");
    let db = conn.database_name.as_deref().unwrap_or("-");
    format!(
        "{} ({:?}/{:?}) {}:{} db={} user={} ro={}",
        conn.name, conn.engine, conn.environment, conn.host, conn.port, db, user, conn.read_only
    )
}

fn preview_query(sq: &SyncSavedQuery) -> String {
    let first_line = sq.body.lines().next().unwrap_or("").trim();
    let snippet = if first_line.len() > 80 {
        format!("{}...", &first_line[..80])
    } else {
        first_line.to_string()
    };
    format!("{} [{:?}] {}", sq.title, sq.engine, snippet)
}

enum ThreeWayAction<T> {
    Clean(Option<T>),
    Pull(Option<T>),
    Push(Option<T>),
    Conflict(GitSyncConflictReason),
}

fn three_way_opt<T: PartialEq + Clone>(
    base: Option<&T>,
    local: Option<&T>,
    remote: Option<&T>,
) -> ThreeWayAction<T> {
    if local == remote {
        return ThreeWayAction::Clean(local.cloned());
    }
    if local == base {
        return ThreeWayAction::Pull(remote.cloned());
    }
    if remote == base {
        return ThreeWayAction::Push(local.cloned());
    }
    let reason = match (local, remote) {
        (Some(_), Some(_)) => GitSyncConflictReason::BothModified,
        (Some(_), None) => GitSyncConflictReason::ModifiedLocallyDeletedRemotely,
        (None, Some(_)) => GitSyncConflictReason::DeletedLocallyModifiedRemotely,
        (None, None) => unreachable!(),
    };
    ThreeWayAction::Conflict(reason)
}

pub fn merge_snapshots(
    base: &WorkspaceSyncSnapshot,
    local: &WorkspaceSyncSnapshot,
    remote: &WorkspaceSyncSnapshot,
) -> MergeOutcome {
    let mut target_local = WorkspaceSyncSnapshot::default();
    let mut target_remote = WorkspaceSyncSnapshot::default();
    let mut next_base = WorkspaceSyncSnapshot::default();
    let mut conflicts = Vec::new();
    let mut pulled_count = 0usize;
    let mut pushed_count = 0usize;

    // 1. Workspace name
    if local.workspace_name == remote.workspace_name {
        target_local.workspace_name = local.workspace_name.clone();
        target_remote.workspace_name = local.workspace_name.clone();
        next_base.workspace_name = local.workspace_name.clone();
    } else if local.workspace_name == base.workspace_name {
        target_local.workspace_name = remote.workspace_name.clone();
        target_remote.workspace_name = remote.workspace_name.clone();
        next_base.workspace_name = remote.workspace_name.clone();
        pulled_count += 1;
    } else if remote.workspace_name == base.workspace_name {
        target_local.workspace_name = local.workspace_name.clone();
        target_remote.workspace_name = local.workspace_name.clone();
        next_base.workspace_name = local.workspace_name.clone();
        pushed_count += 1;
    } else {
        target_local.workspace_name = local.workspace_name.clone();
        target_remote.workspace_name = remote.workspace_name.clone();
        next_base.workspace_name = base.workspace_name.clone();
        conflicts.push(GitSyncConflict {
            entity_kind: GitSyncEntityKind::Workspace,
            entity_id: "workspace".to_string(),
            label: local.workspace_name.clone(),
            reason: GitSyncConflictReason::BothModified,
            local_preview: Some(local.workspace_name.clone()),
            remote_preview: Some(remote.workspace_name.clone()),
        });
    }

    // 2. Folders
    let mut folder_ids = BTreeSet::new();
    folder_ids.extend(base.folders.keys().cloned());
    folder_ids.extend(local.folders.keys().cloned());
    folder_ids.extend(remote.folders.keys().cloned());

    for id in folder_ids {
        let b = base.folders.get(&id);
        let l = local.folders.get(&id);
        let r = remote.folders.get(&id);
        match three_way_opt(b, l, r) {
            ThreeWayAction::Clean(val) => {
                if let Some(v) = val {
                    target_local.folders.insert(id.clone(), v.clone());
                    target_remote.folders.insert(id.clone(), v.clone());
                    next_base.folders.insert(id, v);
                }
            }
            ThreeWayAction::Pull(val) => {
                pulled_count += 1;
                if let Some(v) = val {
                    target_local.folders.insert(id.clone(), v.clone());
                    target_remote.folders.insert(id.clone(), v.clone());
                    next_base.folders.insert(id, v);
                }
            }
            ThreeWayAction::Push(val) => {
                pushed_count += 1;
                if let Some(v) = val {
                    target_local.folders.insert(id.clone(), v.clone());
                    target_remote.folders.insert(id.clone(), v.clone());
                    next_base.folders.insert(id, v);
                }
            }
            ThreeWayAction::Conflict(reason) => {
                if let Some(lv) = l {
                    target_local.folders.insert(id.clone(), lv.clone());
                }
                if let Some(rv) = r {
                    target_remote.folders.insert(id.clone(), rv.clone());
                }
                if let Some(bv) = b {
                    next_base.folders.insert(id.clone(), bv.clone());
                }
                let label = l
                    .or(r)
                    .or(b)
                    .map(|f| f.name.clone())
                    .unwrap_or_else(|| id.clone());
                conflicts.push(GitSyncConflict {
                    entity_kind: GitSyncEntityKind::Folder,
                    entity_id: id,
                    label,
                    reason,
                    local_preview: l.map(preview_folder),
                    remote_preview: r.map(preview_folder),
                });
            }
        }
    }

    // 3. Connections
    let mut conn_ids = BTreeSet::new();
    conn_ids.extend(base.connections.keys().cloned());
    conn_ids.extend(local.connections.keys().cloned());
    conn_ids.extend(remote.connections.keys().cloned());

    for id in conn_ids {
        let b = base.connections.get(&id);
        let l = local.connections.get(&id);
        let r = remote.connections.get(&id);
        match three_way_opt(b, l, r) {
            ThreeWayAction::Clean(val) => {
                if let Some(v) = val {
                    target_local.connections.insert(id.clone(), v.clone());
                    target_remote.connections.insert(id.clone(), v.clone());
                    next_base.connections.insert(id, v);
                }
            }
            ThreeWayAction::Pull(val) => {
                pulled_count += 1;
                if let Some(v) = val {
                    target_local.connections.insert(id.clone(), v.clone());
                    target_remote.connections.insert(id.clone(), v.clone());
                    next_base.connections.insert(id, v);
                }
            }
            ThreeWayAction::Push(val) => {
                pushed_count += 1;
                if let Some(v) = val {
                    target_local.connections.insert(id.clone(), v.clone());
                    target_remote.connections.insert(id.clone(), v.clone());
                    next_base.connections.insert(id, v);
                }
            }
            ThreeWayAction::Conflict(reason) => {
                if let Some(lv) = l {
                    target_local.connections.insert(id.clone(), lv.clone());
                }
                if let Some(rv) = r {
                    target_remote.connections.insert(id.clone(), rv.clone());
                }
                if let Some(bv) = b {
                    next_base.connections.insert(id.clone(), bv.clone());
                }
                let label = l
                    .or(r)
                    .or(b)
                    .map(|c| c.name.clone())
                    .unwrap_or_else(|| id.clone());
                conflicts.push(GitSyncConflict {
                    entity_kind: GitSyncEntityKind::Connection,
                    entity_id: id,
                    label,
                    reason,
                    local_preview: l.map(preview_connection),
                    remote_preview: r.map(preview_connection),
                });
            }
        }
    }

    // 4. Saved Queries
    let mut query_ids = BTreeSet::new();
    query_ids.extend(base.saved_queries.keys().cloned());
    query_ids.extend(local.saved_queries.keys().cloned());
    query_ids.extend(remote.saved_queries.keys().cloned());

    for id in query_ids {
        let b = base.saved_queries.get(&id);
        let l = local.saved_queries.get(&id);
        let r = remote.saved_queries.get(&id);
        match three_way_opt(b, l, r) {
            ThreeWayAction::Clean(val) => {
                if let Some(v) = val {
                    target_local.saved_queries.insert(id.clone(), v.clone());
                    target_remote.saved_queries.insert(id.clone(), v.clone());
                    next_base.saved_queries.insert(id, v);
                }
            }
            ThreeWayAction::Pull(val) => {
                pulled_count += 1;
                if let Some(v) = val {
                    target_local.saved_queries.insert(id.clone(), v.clone());
                    target_remote.saved_queries.insert(id.clone(), v.clone());
                    next_base.saved_queries.insert(id, v);
                }
            }
            ThreeWayAction::Push(val) => {
                pushed_count += 1;
                if let Some(v) = val {
                    target_local.saved_queries.insert(id.clone(), v.clone());
                    target_remote.saved_queries.insert(id.clone(), v.clone());
                    next_base.saved_queries.insert(id, v);
                }
            }
            ThreeWayAction::Conflict(reason) => {
                if let Some(lv) = l {
                    target_local.saved_queries.insert(id.clone(), lv.clone());
                }
                if let Some(rv) = r {
                    target_remote.saved_queries.insert(id.clone(), rv.clone());
                }
                if let Some(bv) = b {
                    next_base.saved_queries.insert(id.clone(), bv.clone());
                }
                let label = l
                    .or(r)
                    .or(b)
                    .map(|q| q.title.clone())
                    .unwrap_or_else(|| id.clone());
                conflicts.push(GitSyncConflict {
                    entity_kind: GitSyncEntityKind::SavedQuery,
                    entity_id: id,
                    label,
                    reason,
                    local_preview: l.map(preview_query),
                    remote_preview: r.map(preview_query),
                });
            }
        }
    }

    MergeOutcome {
        target_local,
        target_remote,
        next_base,
        conflicts,
        pulled_count,
        pushed_count,
    }
}

pub fn apply_conflict_resolution(
    base: &WorkspaceSyncSnapshot,
    local: &WorkspaceSyncSnapshot,
    remote: &WorkspaceSyncSnapshot,
    entity_kind: GitSyncEntityKind,
    entity_id: &str,
    resolution: GitSyncConflictResolution,
) -> RiftResult<(
    WorkspaceSyncSnapshot,
    WorkspaceSyncSnapshot,
    WorkspaceSyncSnapshot,
)> {
    let mut next_base = base.clone();
    let mut next_local = local.clone();
    let mut next_remote = remote.clone();

    match entity_kind {
        GitSyncEntityKind::Workspace => {
            let chosen = match resolution {
                GitSyncConflictResolution::KeepLocal => local.workspace_name.clone(),
                GitSyncConflictResolution::TakeRemote => remote.workspace_name.clone(),
            };
            if chosen.trim().is_empty() {
                return Err(RiftError::Validation(
                    "Resolved workspace name cannot be empty.".to_string(),
                ));
            }
            next_base.workspace_name = chosen.clone();
            next_local.workspace_name = chosen.clone();
            next_remote.workspace_name = chosen;
        }
        GitSyncEntityKind::Folder => {
            let chosen = match resolution {
                GitSyncConflictResolution::KeepLocal => local.folders.get(entity_id).cloned(),
                GitSyncConflictResolution::TakeRemote => remote.folders.get(entity_id).cloned(),
            };
            set_map_entry(&mut next_base.folders, entity_id, chosen.clone());
            set_map_entry(&mut next_local.folders, entity_id, chosen.clone());
            set_map_entry(&mut next_remote.folders, entity_id, chosen);
        }
        GitSyncEntityKind::Connection => {
            let chosen = match resolution {
                GitSyncConflictResolution::KeepLocal => local.connections.get(entity_id).cloned(),
                GitSyncConflictResolution::TakeRemote => remote.connections.get(entity_id).cloned(),
            };
            set_map_entry(&mut next_base.connections, entity_id, chosen.clone());
            set_map_entry(&mut next_local.connections, entity_id, chosen.clone());
            set_map_entry(&mut next_remote.connections, entity_id, chosen);
        }
        GitSyncEntityKind::SavedQuery => {
            let chosen = match resolution {
                GitSyncConflictResolution::KeepLocal => {
                    local.saved_queries.get(entity_id).cloned()
                }
                GitSyncConflictResolution::TakeRemote => {
                    remote.saved_queries.get(entity_id).cloned()
                }
            };
            set_map_entry(&mut next_base.saved_queries, entity_id, chosen.clone());
            set_map_entry(&mut next_local.saved_queries, entity_id, chosen.clone());
            set_map_entry(&mut next_remote.saved_queries, entity_id, chosen);
        }
    }

    Ok((next_base, next_local, next_remote))
}

fn set_map_entry<V>(map: &mut std::collections::BTreeMap<String, V>, key: &str, val: Option<V>) {
    match val {
        Some(v) => {
            map.insert(key.to_string(), v);
        }
        None => {
            map.remove(key);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::models::EngineKind;

    fn sample_query(id: &str, title: &str, body: &str) -> SyncSavedQuery {
        SyncSavedQuery {
            id: id.to_string(),
            connection_id: None,
            folder_name: None,
            target_table: None,
            title: title.to_string(),
            engine: EngineKind::Postgres,
            body: body.to_string(),
            sort_order: 0,
        }
    }

    #[test]
    fn three_way_merge_handles_clean_pull_push_and_conflicts() {
        let mut base = WorkspaceSyncSnapshot {
            workspace_name: "Team".to_string(),
            ..Default::default()
        };
        base.saved_queries
            .insert("q-shared".to_string(), sample_query("q-shared", "Shared", "SELECT 1;"));
        base.saved_queries
            .insert("q-remote-edit".to_string(), sample_query("q-remote-edit", "RemoteEdit", "SELECT 2;"));
        base.saved_queries
            .insert("q-local-edit".to_string(), sample_query("q-local-edit", "LocalEdit", "SELECT 3;"));
        base.saved_queries
            .insert("q-conflict".to_string(), sample_query("q-conflict", "Conflict", "SELECT 4;"));

        let mut local = base.clone();
        local.saved_queries.insert(
            "q-local-edit".to_string(),
            sample_query("q-local-edit", "LocalEdit", "SELECT 30;"),
        );
        local.saved_queries.insert(
            "q-conflict".to_string(),
            sample_query("q-conflict", "Conflict", "SELECT 40;"),
        );

        let mut remote = base.clone();
        remote.saved_queries.insert(
            "q-remote-edit".to_string(),
            sample_query("q-remote-edit", "RemoteEdit", "SELECT 20;"),
        );
        remote.saved_queries.insert(
            "q-conflict".to_string(),
            sample_query("q-conflict", "Conflict", "SELECT 400;"),
        );

        let outcome = merge_snapshots(&base, &local, &remote);
        assert_eq!(outcome.pulled_count, 1);
        assert_eq!(outcome.pushed_count, 1);
        assert_eq!(outcome.conflicts.len(), 1);
        assert_eq!(outcome.conflicts[0].entity_id, "q-conflict");
        assert_eq!(
            outcome.conflicts[0].reason,
            GitSyncConflictReason::BothModified
        );
        // Clean changes propagated to both sides
        assert_eq!(
            outcome.target_local.saved_queries["q-remote-edit"].body,
            "SELECT 20;"
        );
        assert_eq!(
            outcome.target_remote.saved_queries["q-local-edit"].body,
            "SELECT 30;"
        );
        // Conflicting item stayed separated until explicitly resolved
        assert_eq!(
            outcome.target_local.saved_queries["q-conflict"].body,
            "SELECT 40;"
        );
        assert_eq!(
            outcome.target_remote.saved_queries["q-conflict"].body,
            "SELECT 400;"
        );

        let (resolved_base, resolved_local, resolved_remote) = apply_conflict_resolution(
            &outcome.next_base,
            &outcome.target_local,
            &outcome.target_remote,
            GitSyncEntityKind::SavedQuery,
            "q-conflict",
            GitSyncConflictResolution::TakeRemote,
        )
        .expect("resolve");
        assert_eq!(
            resolved_local.saved_queries["q-conflict"].body,
            "SELECT 400;"
        );
        let re_merged = merge_snapshots(&resolved_base, &resolved_local, &resolved_remote);
        assert!(re_merged.conflicts.is_empty());
    }
}
