| Field | Value |
| :--- | :--- |
| **ID** | T010 |
| **Phase** | Phase 2 — Secure Networking (TLS/SSH) & SQL Engines |
| **Status** | `done` |
| **Priority** | P0 |
| **Dependencies** | T008 |
| **Area** | Rust |

# T010 — MySQL & MariaDB Driver (`mysql_async`)

## Goal
Implement the `EngineDriver` for both **MySQL** and **MariaDB** using `mysql_async` with `rustls`, covering version/dialect differences, lossless `CellValue` mapping, schema introspection (`SHOW CREATE TABLE`, `information_schema`), server-side pagination, and `KILL QUERY` cancellation.

## Scope & Key Technical Details
- **Module (`src-tauri/src/drivers/mysql.rs`):**
  - Parameterized `MysqlDialect` (`MySql8` vs `MariaDb`) sharing common `mysql_async` transport while handling subtle metadata differences (e.g., JSON alias vs `LONGTEXT` check constraints in MariaDB, `INFORMATION_SCHEMA` compatibility, auth plugins).
  - Connect directly or via `SshTunnelGuard` with `rustls` TLS/mTLS options.
  - **Lossless Type Mapping (`CellValue`):** `TINYINT(1)` boolean heuristic / integer, `BIGINT` (`i64`/`u64` -> `CellValue::Int64(String)`), `DECIMAL`/`NEWDECIMAL` (`CellValue::Decimal(String)`), `JSON`, `BINARY`/`BLOB` (`Bytes`), `DATETIME`/`TIMESTAMP`/`DATE`/`TIME`, `BIT`, `ENUM`/`SET`.
  - **Introspection:** databases, tables, views, routines, columns (PK/auto_increment/nullable/default), indexes (`SHOW INDEX`), foreign keys, and native `SHOW CREATE TABLE` DDL.
  - **Execution & Cancellation:** capture `connection_id` on checkout so `cancel_query` issues `KILL QUERY <connection_id>` on a control connection; support multi-statement batches and `max_rows` truncation.

## Out of Scope
- SQL staging UI/commit flow (T012) and DataGrid frontend (T011).

## Acceptance Criteria
- [x] Both MySQL and MariaDB profiles connect, introspect schemas/tables/columns/indexes/DDL, and execute queries via one shared parameterized module (zero duplicated driver logic).
- [x] `BIGINT UNSIGNED` and `DECIMAL` values preserve exact string representation in `CellValue`.
- [x] Backtick identifier quoting prevents injection in table explorer pagination and sorting.
- [x] Cancellation targets the exact `connection_id` via `KILL QUERY`.

## Verification & Tests
- Offline Rust unit tests for backtick quoting, MySQL/MariaDB `mysql_async::Value` -> `CellValue` conversion, and pagination/sort query builders.
- Marked `#[ignore]` integration tests against `docker-compose.dev.yml` MySQL and MariaDB containers (wired in T019).
