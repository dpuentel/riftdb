| Field | Value |
| :--- | :--- |
| **ID** | T008 |
| **Phase** | Phase 2 — Secure Networking (TLS/SSH) & SQL Engines |
| **Status** | `todo` |
| **Priority** | P0 |
| **Dependencies** | T003, T007 |
| **Area** | Rust |

# T008 — `EngineDriver` Trait, Session/Cancellation Registry & Safety Guard

## Goal
Define the unified async `EngineDriver` trait, `ConnectionManager` (pooling + tab-pinned sessions + active `query_id` cancellation), and the AST-backed `safety` classifier enforcing Read-Only connections and destructive query confirmation.

## Scope & Key Technical Details
- **Driver Trait (`src-tauri/src/drivers/mod.rs`):**
  - Unified async interface (`#[async_trait]` or RPITIT):
    - `test_connection() -> ServerInfo`
    - `list_databases()`, `list_schema_nodes(parent)`, `describe_table_or_collection(target)` (columns, types, PKs, indexes, FKs, DDL)
    - `execute_query(ctx, request) -> QueryExecutionResponse` (supporting multiple result sets, `max_rows` truncation flag, `query_id` cancellation)
    - `fetch_table_page(target, page, page_size, sort, filter)` (server-side pagination)
    - `apply_staged_ops(ops)` (transactional where supported)
- **Session & Cancellation Manager (`ConnectionManager`):**
  - Maintains shared pools for sidebar introspection and optional tab-pinned session handles (so `BEGIN`, `SET search_path`, `USE db`, `SELECT <db>` persist per tab).
  - Tracks `HashMap<QueryId, CancellationHandle>` allowing `cancel_query(query_id)` IPC to trigger driver-level abort (`CancelToken` / `KILL QUERY` / `killOp` / task abort) immediately.
- **Safety Classifier (`src-tauri/src/safety/`):**
  - Uses `sqlparser` (`PostgreSqlDialect`, `MySqlDialect`) to split statements accurately and classify each statement as `ReadOnly`, `Write`, or `Destructive` (`DROP`, `TRUNCATE`, `ALTER`, `DELETE` without `WHERE`, `UPDATE` without `WHERE`, `GRANT`/`REVOKE`).
  - Also exposes MongoDB & Redis safety hooks (implemented in T015/T017) under one `SafetyClassification` contract.
  - Enforces:
    1. `ReadOnly` connection -> hard reject any `Write` or `Destructive` statement in Rust.
    2. `Staging` / `Prod` connection + `Destructive` statement -> returns `NeedsDestructiveConfirmation` challenge unless accompanied by explicit confirmed token matching the exact statement hash.

## Out of Scope
- Concrete PostgreSQL, MySQL, MongoDB, and Redis driver implementations (T009, T010, T015, T017).

## Acceptance Criteria
- [ ] `sqlparser` classifier handles multi-statement batches, comments, CTEs (`WITH ... SELECT` vs `WITH ... DELETE`), and string literals containing keywords (`SELECT 'DROP TABLE x'`) without false positives.
- [ ] `ReadOnly` connections reject mutating queries at the Rust command boundary even if invoked directly via IPC.
- [ ] `Staging`/`Prod` destructive statements require an explicit statement-hash confirmation token before execution.
- [ ] `cancel_query(query_id)` removes and triggers the active handle safely without deadlocks.

## Verification & Tests
- Comprehensive offline Rust unit tests for `safety` across PG and MySQL dialects (CTEs, comments, `DELETE` with/without `WHERE`, `UPDATE` with/without `WHERE`, `DROP`, `TRUNCATE`, multi-statement batches where 2nd statement is destructive) and `ConnectionManager` cancellation registry concurrency tests.
