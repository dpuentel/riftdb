| Field | Value |
| :--- | :--- |
| **ID** | T013 |
| **Phase** | Phase 3 — DataGrid, Safe Inline Editing (Staging), Editor & Export |
| **Status** | `todo` |
| **Priority** | P1 |
| **Dependencies** | T004, T009, T010, T011 |
| **Area** | Both |

# T013 — CodeMirror 6 SQL Editor, Schema-Aware Autocomplete, Formatting & History

## Goal
Integrate CodeMirror 6 for SQL editing with dialect- and schema-aware autocompletion (tables, views, columns, and table aliases), SQL formatting, saved queries CRUD, and searchable execution history.

## Scope & Key Technical Details
- **CodeMirror 6 Editor (`src/components/editor/QueryEditor.tsx`):**
  - Configured with `@codemirror/lang-sql` (`PostgreSQL`, `MySQL`, `MariaDB` dialects), semantic theme mapped 1:1 to `src/index.css` variables (`--code-font-size`, `--font-mono`), line numbers (`tabular-nums`), active line highlight, and selection-aware execution (`Ctrl/Cmd+Enter` runs current statement or selection; `Ctrl/Cmd+Shift+Enter` runs selection explicitly).
  - **Schema-Aware Autocomplete (`src/components/editor/sqlAutocomplete.ts`):**
    - Pulls cached introspection schema from the active connection/database (`tables`, `views`, `columns` with types).
    - Resolves `FROM table AS alias` / `JOIN table alias` so typing `alias.` suggests exact columns of that table.
- **Formatting & Query Management:**
  - `Format` action (`Ctrl/Cmd+Shift+F`) using lightweight SQL formatter (`sql-formatter`) tuned to PG/MySQL dialects.
  - `Save Query` (`Ctrl/Cmd+S`) modal saving into SQLite (`saved_queries`) and appearing in the sidebar Saved Queries tree.
  - Execution History sidebar/drawer powered by SQLite `query_history` (search by query text/connection, status badge, duration `ms`, one-click load into active or new tab).
  - Destructive Guard Modal wired to `NeedsDestructiveConfirmation` responses from Rust (`Staging`/`Prod`).

## Out of Scope
- MongoDB MQL autocomplete (T016) and Redis command autocomplete (T018).
- Visual `EXPLAIN` plan graphs (V2-02).

## Acceptance Criteria
- [ ] CodeMirror 6 renders cleanly in both Dark and Light themes and scales immediately when `--code-font-size` changes.
- [ ] Typing `SELECT u.` after `FROM users u` suggests `users` columns with their data types.
- [ ] Running a destructive SQL query on a `Prod` or `Staging` connection opens `DestructiveGuardModal` before execution proceeds.
- [ ] Saved queries and query history persist via IPC and reopen cleanly in new tabs.

## Verification & Tests
- Vitest tests for `sqlAutocomplete` alias resolution (`FROM`, `JOIN`, schema-qualified `public.users u`), `QueryEditor` selection extraction, `DestructiveGuardModal` confirmation flow, and saved-query / history store interactions.
