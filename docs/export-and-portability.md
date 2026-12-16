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

Configure folder-based Git synchronization in **Settings -> Git Sync** (your data always stays safe in local SQLite if you toggle back to **SQLite Only**):

- **Activation & Migration Modes:**
  - **Migrate SQLite → Folder:** Exports the active workspace into the selected folder (optionally running `git init` and configuring `origin`).
  - **Import Folder → SQLite:** Loads existing `riftdb.gitsync.v1` files from a folder/repo into SQLite.
  - **Clone Git Repo:** Clones a remote repository URL into an empty folder, sets up `.gitignore`, and imports existing workspace files (or exports the local workspace if empty).
- **Deterministic Disk Layout:**
  - `.gitignore` (automatically protects `*.sqlite*`, `*.db*`, `vault.enc`, `.riftdb-sync-probe`, `.DS_Store`, `Thumbs.db`)
  - `workspace.json` (`schema_version`, `workspace_id`, `name`)
  - `folders.json` (sorted connection folder hierarchy)
  - `connections/<slug>__<id>.json` (canonical sorted JSON with zero secrets)
  - `queries/<slug>__<id>.sql` / `.mql` / `.redis` alongside `<slug>__<id>.meta.json`
- **Zero Secrets & Keychain/Vault Git Auth:**
  - Passwords, SSH private keys, passphrases, TLS client keys, `secret_ref` UUIDs, and query execution history are never written to disk exports.
  - **SSH (`git@host:org/repo.git`)** works via system SSH keys/agent; **HTTPS (`https://...`)** credentials (username + PAT/password) are stored inside RiftDB's OS Keychain or Encrypted Vault (never inside `.git/config` or workspace JSON) and passed ephemerally to `git` per operation.
- **Auto-Sync, Auto-Commit & Push, and Auto-Fetch:**
  - **2s Disk Watcher & 3-Way Merge:** Detects external edits (`git pull`, `git checkout`), updates clean connections/saved queries without interrupting open tabs, and lets you resolve conflicts (`Keep Local` / `Take Disk`).
  - **Auto-Commit & Push:** Optionally auto-commits and pushes local edits to `origin` after a configurable quiet delay (`10s`, `15s` default, `30s`, `60s`) with a pulsing `Pushing…` status indicator in the status bar and safe non-fast-forward handling (never force-pushes).
  - **Periodic Auto-Fetch & Remote Updates Modal:** Silently runs `git fetch origin --prune` every `1–60 min`, surfaces a persistent notification (`View & Pull…`, `Later (Xm)`, `Mute`) plus a clickable **`↓N`** badge in the status bar, and offers **Pull Now** (`--ff-only`) or **Pull (Rebase & Autostash)** when local changes or unpushed commits exist.

## Bulk Data Import

Import large **CSV**, **JSON** (array of objects), **NDJSON**, or **SQL Dump** files directly from disk via the **Import** button in any Table Explorer or Query Editor toolbar (supported for PostgreSQL, MySQL, MariaDB, and MongoDB):

- **3-Step Streaming Wizard:**
  1. **Source & Target:** Auto-detects format from file extension (with CSV delimiter/header options and SQL dump blocked on MongoDB) and reads only the first 50 rows into the WebView for previewing.
  2. **Column Mapping & Preview:** Infers column types (`integer`, `float`, `boolean`, `temporal`, `json`, `text`), supports case-insensitive **Auto-Map** against target columns or manual remapping/exclusion, and renders a lossless 50-row preview.
  3. **Execution & Error Policy:** Choose **Stop & Rollback** (transactional abort on first failure) or **Skip Failed Rows** (uses PostgreSQL/MySQL `SAVEPOINT` recovery or unordered MongoDB `insert_many` with line-level error reporting) alongside live `import:progress` byte/row telemetry and **Cancel**.
- **Native Engine Fast Paths:**
  - **PostgreSQL:** Streams rows via `COPY ... FROM STDIN WITH (FORMAT csv)`.
  - **MySQL / MariaDB:** Executes batched parameterized `INSERT` statements.
  - **MongoDB:** Streams documents via batched `insert_many`.
- **Backend Safety Enforcement:** Blocks bulk import on `Read-Only` connections, rejects SQL dumps on MongoDB and all imports on Redis, and enforces `DestructiveGuardModal` hash confirmation on `Prod` (and `Staging` SQL) connections.

## Database & Table Dump / Restore

Create and restore portable database or table backups in pure Rust (zero dependency on host `pg_dump`, `mysqldump`, or `mongorestore` binaries) via the **Dump** menu in any Table Explorer or Query Editor toolbar:

- **Database / Table Dump (`DumpModal`):**
  - Export an entire schema/database or selected tables/collections in FK-dependency order (parents before children).
  - Supports **Schema + Data**, **Schema Only**, and **Data Only** modes, optional `DROP TABLE IF EXISTS`, transactional wrappers, and streaming `.sql.gz` / `.ndjson.gz` Gzip compression with live `dump:progress` byte/row telemetry and cancellation.
- **Dump Restore (`RestoreDumpModal`):**
  - Auto-detects plain or `.gz` SQL dumps and MongoDB NDJSON archives, runs a streaming pre-flight inspection flagging destructive statements (`DROP`, `TRUNCATE`, `DELETE`), enforces `Stop & Rollback` vs `Continue on Error`, blocks `Read-Only` connections in Rust, and requires `DestructiveGuardModal` confirmation on `Staging` and `Prod`.
