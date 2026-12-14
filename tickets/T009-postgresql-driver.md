| Field | Value |
| :--- | :--- |
| **ID** | T009 |
| **Phase** | Phase 2 — Secure Networking (TLS/SSH) & SQL Engines |
| **Status** | `done` |
| **Priority** | P0 |
| **Dependencies** | T008 |
| **Area** | Rust |

# T009 — PostgreSQL Driver (`tokio-postgres`)

## Goal
Implement the full PostgreSQL `EngineDriver` using `tokio-postgres`, `deadpool-postgres`, and `tokio-postgres-rustls` with lossless type mapping, schema introspection, multi-statement execution, server-side pagination, and native `CancelToken` abort.

## Scope & Key Technical Details
- **Module (`src-tauri/src/drivers/postgres.rs`):**
  - Connect directly or via `SshTunnelGuard` local endpoint using `rustls` TLS/mTLS config from T007.
  - **Lossless Type Mapping (`CellValue`):** map `INT2`/`INT4` (`Int64` or `Float64` safe), `INT8`/`OID` (`CellValue::Int64(String)`), `NUMERIC`/`MONEY` (`CellValue::Decimal(String)`), `FLOAT4`/`FLOAT8`, `BOOL`, `UUID`, `JSON`/`JSONB`, `BYTEA` (preview + `byte_len`), `TIMESTAMP`/`TIMESTAMPTZ`/`DATE`/`TIME`/`INTERVAL`, `ARRAY` types, enums, and fallback text representation.
  - **Schema Introspection (`pg_catalog` / `information_schema`):**
    - Databases, schemas (excluding internal noise by default with toggle), tables, views, materialized views, functions.
    - Table metadata: columns (type, nullable, default, PK/FK), indexes (unique, method, columns), foreign keys, and reconstructed DDL / `CREATE TABLE` preview.
  - **Execution & Cancellation:**
    - Capture `CancelToken` per connection/execution and register it in `ConnectionManager`.
    - Support multi-statement execution returning `Vec<QueryResult>` (each with columns, rows, affected count, notices, duration `ms`, and `truncated` flag when hitting `max_rows` limit).
    - Server-side `fetch_table_page` with safe identifier quoting, `ORDER BY`, `LIMIT`/`OFFSET`, and estimated vs exact row count (`reltuples` fallback for huge tables).

## Out of Scope
- DataGrid UI rendering (T011) and SQL staging executor/UI (T012).

## Acceptance Criteria
- [x] All PostgreSQL scalar, temporal, JSONB, UUID, array, and `BYTEA` types map cleanly into `CellValue` without panicking or losing 64-bit/decimal precision.
- [x] Identifier quoting helper safely handles mixed-case, spaces, and quotes in schema/table/column names.
- [x] `CancelToken` cancels an in-flight long-running query cleanly.
- [x] Introspection queries retrieve schemas, tables, views, columns, PKs, FKs, and indexes.

## Verification & Tests
- Offline Rust unit tests for identifier quoting, `CellValue` conversion helpers, DDL assembly formatting, and pagination SQL builder (`ORDER BY` + `LIMIT`/`OFFSET` sanitization).
- Marked `#[ignore]` integration tests against `docker-compose.dev.yml` Postgres container (wired in T019).
