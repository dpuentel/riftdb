| Field | Value |
| :--- | :--- |
| **ID** | T014 |
| **Phase** | Phase 3 — DataGrid, Safe Inline Editing (Staging), Editor & Export |
| **Status** | `done` |
| **Priority** | P1 |
| **Dependencies** | T004, T005, T011 |
| **Area** | Both |

# T014 — Streaming Data Export & Sanitized Workspace JSON Portability

## Goal
Implement streaming disk export from Rust (`CSV`, `JSON`, `NDJSON`, `SQL INSERT`) with progress/cancellation for large datasets, plus sanitized workspace/connection/saved-query JSON import and export guaranteed to exclude all secrets.

## Scope & Key Technical Details
- **Streaming Exporter (`src-tauri/src/export/`):**
  - Writes directly to user-selected path (Tauri Save dialog via `src/lib/tauri.ts`) using `BufWriter` without materializing huge export strings in frontend memory.
  - Formats:
    - `CSV`: RFC 4180 escaping, optional header row, configurable delimiter.
    - `JSON`: streamed array of objects preserving `CellValue` types (no `Int64` precision loss where JSON numbers exceed 53 bits — configurable string/raw JSON emission).
    - `NDJSON`: one JSON document per line.
    - `SQL INSERT`: dialect-quoted table & column names with escaped literal values (`NULL`, strings, booleans, hex bytes) and configurable batch size.
  - Emits progress events (`rows_written`) and supports cancellation.
- **Sanitized Workspace Import/Export (`src-tauri/src/storage/portability.rs`):**
  - Exports workspaces, folders, connections (explicitly stripping `secret_ref` and never touching `SecretStore`), and saved queries to a versioned JSON schema (`riftdb.workspace.v1`).
  - Imports JSON with conflict handling (new IDs, merge or new workspace), prompting user later only for missing credentials when connecting.

## Out of Scope
- Bulk data *import* (`CSV`/`JSON`/`SQL dump` into tables — V2-03).
- Git Sync directory watcher/merge (V2-01).

## Acceptance Criteria
- [x] Exporting 100k+ rows streams in bounded memory in Rust and writes valid `CSV`, `JSON`, `NDJSON`, and `SQL INSERT` files.
- [x] Exported workspace JSON passes strict assertion checks verifying zero passwords, SSH keys, passphrases, or `secret_ref` tokens exist in the output.
- [x] Re-importing an exported workspace file creates usable connections and saved queries without overwriting existing IDs unexpectedly.

## Verification & Tests
- Offline Rust tests for every exporter format (`CSV` quoting/newlines, `JSON`, `NDJSON`, `SQL INSERT` escaping and `NULL` handling) writing to tempdir/buffer, plus workspace export/import round-trip tests asserting zero secret fields leak.
- Vitest tests for `ExportModal` options and progress/toast states.
