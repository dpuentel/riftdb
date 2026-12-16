# SQL Engines, DataGrid & Staged Edits

RiftDB supports **PostgreSQL**, **MySQL**, and **MariaDB** with dialect-specific SQL parsing, introspection, high-throughput virtualized grids, and transactional staging.

## Schema Explorer & Query Editor

- Expand schemas, tables, views, columns, primary keys, and types in the collapsible sidebar tree (`Cmd/Ctrl+B` to toggle, `Cmd/Ctrl+P` to filter).
- Clicking a table can open a quick **Table Browser** tab (`SELECT` with keyset/offset paging and server-side sorting/filtering) or inspect **Structure** (columns, types, nullability, defaults, and constraints).
- The CodeMirror 6 SQL editor adapts completions dynamically to the active connection's schema cache (tables, aliases, columns, and dialect keywords).
- Multi-statement scripts, configurable row caps (Explorer default: `500`, Editor default: `10,000`), and in-flight query cancellation (`Cancel`) work across all three relational drivers.

## Lossless `CellValue` Rendering

JavaScript `number` loses precision above $2^{53} - 1$ (`Number.MAX_SAFE_INTEGER`). To prevent silent corruption of 64-bit IDs or financial decimals, Rust serializes every cell through a strongly typed tagged `CellValue` enum:

- `int64` / `uint64` / `decimal`: transmitted as canonical strings so both display rendering and staged `WHERE` predicates preserve exact digits.
- `uuid`, `timestamp`, `date`, `json`, `bytes` (hex/base64 summary), `null`, `bool`, and `text` retain distinct visual styling and faithful serialization when copied or exported.

## Inline Cell Editing & Transactional Staging

Instead of firing immediate `UPDATE` queries on every keystroke:

1. Double-click or press **Enter** on a cell in any table result backed by a primary key (or insert/delete rows directly in the grid).
2. Edits enter the workspace **Staging Store** without mutating the database yet.
3. Open the **Staging Drawer** (`Cmd/Ctrl+Shift+S` by default) to inspect the generated dialect SQL preview (`BEGIN` / parameterized statements / `COMMIT` or Mongo/Redis equivalents).
4. **Commit** executes the batch atomically inside a database transaction (rolling back cleanly on any failure), while **Discard** reverts all local un-committed changes.

## Visual `EXPLAIN` & `EXPLAIN ANALYZE`

Click **Explain** in the SQL editor toolbar to inspect the execution plan tree in the **Explain Plan** tab:

- **Planner-Only (`EXPLAIN`):** Uses `EXPLAIN (FORMAT JSON)` on PostgreSQL and `EXPLAIN FORMAT=JSON` on MySQL/MariaDB without executing mutations — safe on `Read-Only` and `Prod` connections.
- **Execution Stats (`EXPLAIN ANALYZE`):** Runs `EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON)` on PostgreSQL and `ANALYZE FORMAT=JSON` on MariaDB (or rolls back inside a transaction when **Rollback Dry Run** is chosen). Mutating statements remain blocked on `Read-Only` connections and require destructive confirmation on `Staging`/`Prod`.
- **Hotspot Highlights:** Automatically flags sequential/table scans (`Seq Scan`), large row-estimate skew (`Row Skew`), slow stages (`Slow Stage`), and dominant cost nodes (`High Cost`), with collapsible nodes, buffer metrics, and raw JSON export.

## Schema Diff & Auto-Generated ER Diagrams

Compare SQL schemas across environments and visualize foreign-key graphs from the top bar (**Diff** / **ER**), the Command Palette, or any schema/database node in the sidebar:

- **Schema Diff Comparator:** Introspects two SQL targets (`PostgreSQL`, `MySQL`, `MariaDB`) and flags added, removed, or modified tables, column types/nullability/defaults/PKs, indexes, and foreign-key constraints (`ON DELETE` / `ON UPDATE`), normalizing schema prefixes when comparing environments (e.g. `dev` vs `staging`).
- **Non-Destructive DDL Preview:** Emits executable additive DDL (`CREATE TABLE`, `ADD COLUMN`, `CREATE INDEX`, `ADD CONSTRAINT`) in the target dialect and automatically comments out destructive `DROP` statements (`-- [DESTRUCTIVE - REVIEW REQUIRED]`) so migrations can be inspected in a Query Editor tab without blind execution.
- **Interactive ER Diagrams:** Computes an overlap-free layered layout from primary/foreign keys with crow's-foot (`1:1` and `N:1`) cardinality notation, pan/zoom, `Keys Only` compactness, table search & 1-hop relationship isolation, double-click jump to Table Browser, and **SVG / PNG** export.

## Column Value Decoders (Base64 & Sandboxed JS / TS)

Assign non-destructive display decoders per column or inspected cell from any `DataGrid` header menu or the **Cell Inspector** without mutating the underlying lossless `CellValue`:

- **Built-In Base64 Decoders:** Decode Base64 / Base64URL payloads inline as **UTF-8**, formatted **JSON**, or **Hex** bytes.
- **Custom JS / TS Transform Scripts (`DecoderScriptModal`):** Author `(value, row, column) => decoded` functions in TypeScript or JavaScript, test them against sample inputs in a live playground, and run them inside an isolated sandboxed worker (zero DOM, network, storage, or Tauri IPC access, with a strict 250 ms execution timeout). Inline staging edits and raw copies continue to preserve the exact original backend value.
