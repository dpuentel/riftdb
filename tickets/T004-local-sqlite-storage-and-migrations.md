| Field | Value |
| :--- | :--- |
| **ID** | T004 |
| **Phase** | Phase 1 — Core Desktop Shell, Persistence & Security |
| **Status** | `done` |
| **Priority** | P0 |
| **Dependencies** | T003 |
| **Area** | Rust |

# T004 — Local SQLite Storage (`rusqlite` bundled) & Schema Migrations

## Goal
Implement local-first persistence in SQLite (`rusqlite` with `bundled` feature) for workspaces, connection folders, non-secret connection profiles, saved queries, query execution history, and UI/preferences state.

## Scope & Key Technical Details
- **Module (`src-tauri/src/storage/`):**
  - `SqliteStore` initialized under Tauri's app data directory (or `:memory:` / temp dir in unit tests), configured with `PRAGMA journal_mode = WAL;`, `PRAGMA foreign_keys = ON;`, and `PRAGMA busy_timeout = 5000;`.
  - Forward-only versioned migration runner (`schema_migrations` table).
  - Initial `001_init.sql` schema:
    - `workspaces` (`id`, `name`, `created_at`, `updated_at`)
    - `connection_folders` (`id`, `workspace_id`, `parent_id`, `name`, `sort_order`)
    - `connections` (`id`, `workspace_id`, `folder_id`, `name`, `engine`, `environment`, `host`, `port`, `database_name`, `username`, `tls_config_json`, `ssh_config_json`, `read_only`, `secret_ref`, `options_json`, `sort_order`, `created_at`, `updated_at`) — **no secret columns**.
    - `saved_queries` (`id`, `workspace_id`, `connection_id`, `folder_name`, `title`, `engine`, `body`, `created_at`, `updated_at`)
    - `query_history` (`id`, `workspace_id`, `connection_id`, `engine`, `database_name`, `body`, `duration_ms`, `row_count`, `status`, `error_summary`, `executed_at`)
    - `preferences` (`key`, `value_json` — theme, `--ui-font-size`, `--code-font-size`, custom shortcuts, `ResizableDialog` dimensions, sidebar width).
  - Expose CRUD commands via Tauri IPC and update `src/lib/tauri.ts` fallback to match.

## Out of Scope
- Storing passwords/SSH keys in SQLite (handled exclusively via `SecretStore` in T005).
- Git Sync (V2-01).

## Acceptance Criteria
- [x] Migrations run idempotently on fresh and already-migrated databases.
- [x] Full CRUD works for workspaces, folders, connections, saved queries, history (with search & capped retention), and preferences.
- [x] Deleting a workspace or folder cascades cleanly without orphan rows.
- [x] Schema contains zero columns capable of holding raw database passwords or private keys.

## Verification & Tests
- Offline Rust tests using `:memory:` and temporary file SQLite instances verifying migrations, CRUD operations, history search/pagination, cascade deletes, and preference persistence.
