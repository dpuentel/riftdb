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
