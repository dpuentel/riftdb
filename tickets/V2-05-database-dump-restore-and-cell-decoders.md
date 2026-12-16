| Field | Value |
| :--- | :--- |
| **ID** | V2-05 |
| **Phase** | Backlog v2 (Post-MVP) |
| **Status** | `done` |
| **Priority** | P1 |
| **Dependencies** | V2-03, T011, T014 |
| **Area** | Both |

# V2-05 — Database/Table Dump & Restore + Base64 / JS-TS Column Value Decoders

## Goal
Enable streaming database/table dump creation and restore across SQL & MongoDB connections without relying on external CLI binaries (`pg_dump`/`mysqldump`), plus non-destructive display decoders (built-in Base64 and custom sandboxed JS/TS scripts) for inspecting encoded column values in DataGrid and CellInspector.

## Scope & Key Technical Details
- **1. Database & Table Dump (`DumpModal` + streaming Rust dumper):**
  - Target scope: single table/collection, selected tables, or entire database/schema.
  - Content modes: `Schema + Data`, `Schema Only` (DDL + indexes + foreign keys), or `Data Only`.
  - Output options: SQL script (`CREATE TABLE` + batched `INSERT`/`COPY`-compatible statements per PostgreSQL or MySQL/MariaDB dialect) or MongoDB EJSON/NDJSON archive, optional `DROP ... IF EXISTS` header guards, transactional wrapper (`BEGIN`/`COMMIT`), and optional `.gz` compression (`flate2`) written directly to disk from Rust with byte/table/row progress events (`dump:progress`) and cancellation (`CancellationRegistry`).
  - Zero secret leakage (connection strings/credentials never written to dump headers or logs).
- **2. Dump Restore (`RestoreDumpModal` + Rust streaming restore executor):**
  - Reuses & extends the streaming `import` engine (`SqlStatementStreamReader`, EJSON/NDJSON stream, optional transparent `.gz` decompression) with a pre-flight inspection banner (detected dialect, statement/object count, presence of destructive `DROP`/`TRUNCATE` statements).
  - Configurable target database/schema, error policy (`Stop & Rollback` vs `Continue on Error`), live progress/cancellation, and strict backend enforcement: blocks `Read-Only` connections and requires `DestructiveGuardModal` confirmation hash on `Staging` and `Prod` connections before applying any mutating or destructive statements.
- **3. Column Value Decoders (Base64 & Sandboxed JS/TS Scripts):**
  - Per-column and per-cell non-destructive **Display Decoders** persisted in local preferences/SQLite workspace settings without mutating underlying `CellValue` payloads (inline staging edits and raw copy still use the lossless backend value).
  - **Built-in Base64 Decoder:** Decodes Base64 / Base64URL (`String` and `Bytes`) to UTF-8 text, auto-formatted JSON preview (pretty tree), or hex summary when binary, flagging invalid Base64 inputs cleanly.
  - **Custom JS / TS Script Decoders:** Users can define named decoder scripts (e.g., `(value, row, column) => string | object`) edited in CodeMirror 6 (transpiling TypeScript syntax safely with `sucrase` or minimal TS type-stripping inside an isolated Web Worker with `fetch`/`XMLHttpRequest`/`WebSocket`/storage/DOM/IPC shadowed and a strict per-batch execution timeout). Supports decode preview inside `CellInspector`, column header decoder toggle in `DataGrid`, and optional decoded export column mode.

## Out of Scope
- Shelling out to host `pg_dump`, `pg_restore`, `mysqldump`, or `mongorestore` binaries (everything stays pure-Rust inside the app sandbox).
- Letting custom JS/TS decoder scripts perform network calls, filesystem I/O, or database writes.

## Acceptance Criteria
- [x] Streaming database/table dumps (`Schema + Data`, `Schema Only`, `Data Only`, optional `.sql.gz`) complete without buffering entire datasets in WebView memory or leaking secrets.
- [x] Dump restore streams SQL/EJSON dumps safely, blocks `Read-Only` connections in Rust, and enforces `DestructiveGuardModal` confirmation on `Staging`/`Prod`.
- [x] Base64 decoder and sandboxed JS/TS script decoders transform rendered column/cell values safely with strict timeout enforcement while preserving lossless raw `CellValue` for staging edits.

## Verification & Tests
- Offline Rust unit tests for schema+data DDL/DML dump ordering (FK dependency order), `.gz` round-trip, and restore safety guards (`Read-Only` + `Prod` hash).
- Offline Vitest tests for Base64 decoding (UTF-8, JSON, invalid input), isolated JS/TS decoder timeout & sandbox restrictions, `DumpModal`, and `RestoreDumpModal`.
