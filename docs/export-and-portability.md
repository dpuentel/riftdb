# Streaming Exports & Workspace Portability

## Streaming Result Exporter

Any query result or table/collection dataset can be exported directly to disk from Rust without buffering massive payloads inside the WebView:

- **Supported Formats:**
  - **CSV** (configurable header row and RFC-4180 escaping)
  - **JSON** (formatted array preserving lossless string representations where needed for huge integers/decimals)
  - **NDJSON** (newline-delimited JSON, ideal for log/warehouse ingestion)
  - **SQL `INSERT`** (escaped table-targeted `INSERT INTO ... VALUES ...` statements)
- Progress events stream incrementally to the UI modal with byte/row counters and a **Cancel** control that aborts disk writes cleanly.

## Sanitized Workspace Export & Import (`riftdb.workspace.v1`)

Share connection topologies, folders, and saved queries across machines or teammates safely via `Settings -> Workspaces`:

- **Exported Bundle Schema:** `riftdb.workspace.v1` JSON containing workspace name, folders, connection hosts/ports/options/TLS mode/SSH host info, and saved queries.
- **Zero Secrets Guarantee:** `secret_ref` credentials, passwords, SSH private keys, SSH passphrases, and TLS client keys are stripped automatically during export.
- **Import Modes:**
  - **Create New Workspace** (with optional workspace name override).
  - **Merge Into Active Workspace** (adds folders, connections, and saved queries cleanly without overwriting credentials).
- After importing, assign missing credentials per connection using the OS Keychain or Encrypted Vault.

## Folder-Based Git Sync (`riftdb.gitsync.v1`)

Bind any workspace to a local Git-tracked folder under `Settings -> Data -> Workspace Git Sync` for continuous bidirectional sync across teammates or machines:

- **Deterministic Disk Layout:**
  - `workspace.json` (`schema_version`, `workspace_id`, `name`)
  - `folders.json` (sorted connection folder hierarchy)
  - `connections/<slug>__<id>.json` (canonical sorted JSON with zero secrets)
  - `queries/<slug>__<id>.sql` / `.mql` / `.redis` alongside `<slug>__<id>.meta.json`
- **Zero Secrets & Local Isolation:** Passwords, SSH private keys, passphrases, TLS client keys, `secret_ref` UUIDs, and query execution history are never written to disk. Local credentials remain intact when synced connections update from disk.
- **3-Way Merge & Watcher:** A background watcher detects external updates (such as `git pull`) every 2 seconds, updates clean connections/saved queries without interrupting open tabs, and surfaces any 3-way conflicts (`Keep Local` / `Take Disk`) in `Settings -> Data`.
- **Optional Git CLI Helper:** Inspect branch/ahead/behind/dirty state, initialize a repository, commit changes, pull (`--ff-only`), and push directly from the sync panel (or use your preferred external Git client).
