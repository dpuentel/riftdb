CREATE TABLE IF NOT EXISTS workspace_git_sync (
    workspace_id TEXT PRIMARY KEY REFERENCES workspaces(id) ON DELETE CASCADE,
    sync_dir TEXT NOT NULL,
    auto_sync INTEGER NOT NULL DEFAULT 1,
    last_synced_at TEXT,
    last_disk_fingerprint TEXT,
    base_snapshot_json TEXT NOT NULL DEFAULT '{}',
    updated_at TEXT NOT NULL
);
