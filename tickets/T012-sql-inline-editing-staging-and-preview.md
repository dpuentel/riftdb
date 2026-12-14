| Field | Value |
| :--- | :--- |
| **ID** | T012 |
| **Phase** | Phase 3 — DataGrid, Safe Inline Editing (Staging), Editor & Export |
| **Status** | `todo` |
| **Priority** | P0 |
| **Dependencies** | T009, T010, T011 |
| **Area** | Both |

# T012 — SQL Inline Editing, Staging Drawer, SQL Preview & Transactional Commit

## Goal
Enable safe inline cell editing, row insertion, and row deletion on SQL tables using a client-side staging queue with live SQL preview and atomic transactional execution (`BEGIN ... COMMIT`) in Rust.

## Scope & Key Technical Details
- **Staging Store (`src/stores/stagingStore.ts`) & Grid Integration:**
  - Per-tab staging buffer tracking `UpdateCell`, `InsertRow`, and `DeleteRow` anchored by Primary Key values (never mutable on tables lacking a PK/unique identifier, unless user explicitly enables opt-in `ctid` mode on Postgres with warning).
  - Visual diff cues inside `DataGrid`: amber border/tint for modified cells (preserving original value for undo), emerald tint for staged new rows, coral tint + strikethrough for staged deletions.
  - Inline type-aware editors (text, numeric string validation without JS float truncation, boolean toggle, `Set NULL`, JSON modal/drawer editor).
  - Blocked completely when connection is `Read-Only`.
- **Staging Backend (`src-tauri/src/staging/sql.rs`):**
  - Generates exact parameterized/dialect-quoted preview SQL (`PostgreSQL` `"ident"`, `MySQL/MariaDB` `` `ident` ``) for display in `StagingDrawer` (`Review Changes`).
  - Executes staged batch inside a single database transaction (`BEGIN` -> parameterized `UPDATE`/`INSERT`/`DELETE` with `WHERE pk = ...` -> `COMMIT`, or `ROLLBACK` on first error), verifying `rows_affected == 1` per PK-targeted `UPDATE`/`DELETE` to prevent stale concurrent overwrites.
  - Routes through T008 `safety` guardrails (`Read-Only` rejection + `Staging`/`Prod` confirmation if deletes are included).

## Out of Scope
- MongoDB `_id` staging (T016) and Redis key staging (T018).

## Acceptance Criteria
- [ ] Double-clicking/pressing `Enter` on an editable cell stages an edit without hitting the database.
- [ ] `StagingDrawer` (`Ctrl/Cmd+Shift+S`) previews exact SQL statements and allows discarding individual changes or all changes.
- [ ] Applying staged changes wraps all statements in a transaction; if the 2nd of 3 statements fails, the 1st rolls back cleanly and the staging queue remains intact for user correction.
- [ ] Tables without a Primary Key show a clear read-only lock indicator explaining why inline editing is disabled.

## Verification & Tests
- Rust unit tests for SQL preview generation (PG vs MySQL quoting, `NULL` vs typed values, `Int64`/`Decimal` preservation) and transaction rollback behavior using mock/unit executor assertions.
- Vitest tests for `stagingStore` (stage, coalesce multiple edits to same cell, discard single, discard all), `StagingDrawer`, and read-only/no-PK lock state.
