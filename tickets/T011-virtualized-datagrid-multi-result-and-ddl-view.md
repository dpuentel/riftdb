| Field | Value |
| :--- | :--- |
| **ID** | T011 |
| **Phase** | Phase 3 — DataGrid, Safe Inline Editing (Staging), Editor & Export |
| **Status** | `todo` |
| **Priority** | P0 |
| **Dependencies** | T006, T009, T010 |
| **Area** | Frontend |

# T011 — Virtualized DataGrid, Multi-Result Bar, Cell Inspector & Structure/DDL View

## Goal
Build the high-density results experience: a virtualized DataGrid handling 10,000+ rows smoothly, multi-result-set tabs, server-side table explorer pagination/sorting, a slide-over Cell/JSON Inspector, and a table Structure/DDL/Indexes view.

## Scope & Key Technical Details
- **Virtualized DataGrid (`src/components/results/DataGrid.tsx`):**
  - Powered by `@tanstack/react-table` + `@tanstack/react-virtual` (vertical row virtualization + horizontal column virtualization for wide tables).
  - Resizable columns, monospace `tabular-nums` alignment for numeric columns, distinct muted `NULL` pills, boolean badges, and truncation indicator for long strings/bytes.
  - Keyboard cell navigation (arrow keys), multi-cell/row selection, and context menu copying cell/selection as `Raw`, `CSV`, `JSON`, `Markdown`, or `SQL INSERT`.
- **Multi-Result & Pagination Controls (`src/components/results/ResultsPane.tsx`):**
  - `MultiResultBar` switching cleanly between multiple result sets returned by a multi-statement execution.
  - Execution telemetry strip (`rows · ms · affected`, truncated warning pill when `max_rows` hit).
  - Server-side pagination bar (`500` rows/page default, configurable page size, Prev/Next, total/estimated count) and column header click -> server-side `ORDER BY` in table explorer mode.
- **Cell Inspector Drawer (`src/components/results/CellInspector.tsx`):**
  - Side drawer inspecting full text, pretty-printed JSON/JSONB, hex/length summary for `Bytes`, and exact `Int64`/`Decimal`/`UUID` string values.
- **Structure / DDL / Indexes View (`src/components/results/StructureView.tsx`):**
  - Displays columns (type, nullable, default, PK/FK), indexes, foreign keys, and read-only CodeMirror/monospace `CREATE TABLE` DDL block with Copy DDL action.

## Out of Scope
- Inline editing and staging mutations (T012).
- MongoDB/Redis specialized viewers (T016, T018).

## Acceptance Criteria
- [ ] Grid renders 10,000 rows without freezing the UI thread (`@tanstack/react-virtual` renders only visible window rows).
- [ ] Multi-statement execution displays switchable `Result 1`, `Result 2`, ... tabs with independent row counts and durations.
- [ ] Copying rows as CSV, JSON, Markdown, or SQL INSERT produces valid escaped output without losing `Int64`/`Decimal` precision.
- [ ] `StructureView` displays columns, indexes, foreign keys, and copyable DDL for PostgreSQL, MySQL, and MariaDB tables.

## Verification & Tests
- Vitest + Testing Library tests for: `DataGrid` virtualized rendering and `NULL`/number formatting, `MultiResultBar` tab switching, `CellInspector` JSON pretty-print, `StructureView` rendering, and clipboard formatter unit tests (`CSV`/`JSON`/`Markdown`/`SQL INSERT`).
