# DESIGN.md — RiftDB Design System & Desktop UX Specification

## 1. Design Philosophy: "Quiet Chrome, Loud Data"

RiftDB is a high-density workbench for engineers inspecting schemas, writing queries, and verifying production data.
- **Chrome recedes:** Panels, toolbars, and tabs stay monochromatic, delimited by sharp `1px` borders (`--border-subtle`) without heavy shadows, gradients, or decorative chrome.
- **Data leads:** Syntax-highlighted queries, crisp tabular grids, JSON trees, Redis values, and staged diffs carry the visual contrast and color.
- **Viewport budget:** At least `85%` of the window area belongs to the sidebar tree, query editor, and results grid/inspector.

---

## 2. CSS Token Architecture (`src/index.css`)

All styling uses Tailwind CSS v4 backed by semantic CSS custom properties toggled via `data-theme="dark"` (default) or `data-theme="light"` on `document.documentElement`.

### Theme & Typography Variables
```css
:root {
  --ui-font-size: 13px;
  --code-font-size: 13px;
  --font-ui: "Inter Variable", system-ui, -apple-system, sans-serif;
  --font-mono: "JetBrains Mono Variable", ui-monospace, SFMono-Regular, monospace;
}

html {
  font-size: var(--ui-font-size);
  font-family: var(--font-ui);
}
```
- **Dynamic Scaling:** Settings allow adjusting `--ui-font-size` (`11px`–`16px`) and `--code-font-size` (`11px`–`18px`) independently. All UI dimensions, heights, paddings, and icon sizes use `rem` so the entire interface scales proportionally without layout breakage.
- **Tabular Numerals:** Apply `font-variant-numeric: tabular-nums` (`tabular-nums`) to row counts, execution timers (`ms`), byte sizes, Redis TTLs, pagination counters, line numbers, and numeric DataGrid columns.

---

## 3. Control Density & Component Standards

### Compact Controls
- Standard interactive height: `h-7` (`1.75rem`) for toolbar buttons, inputs, selects, and search fields; `h-6` (`1.5rem`) for inline table/tab micro-actions.
- Typography: `text-xs` (`0.75rem`) for toolbar controls, sidebar tree nodes, and status bar; `text-[11px]` only for uppercase section captions or keybinding badges (`kbd`).
- Radii: `4px` (`rounded`) for buttons/inputs/cells, `6px` (`rounded-md`) for popovers and menus, `8px` (`rounded-lg`) for modals.

### Tooltips (Zero Native `title` Attributes)
- Every icon button, truncated label, and toolbar action uses **Radix UI Tooltip**.
- Tooltips automatically render the live bound shortcut from `src/lib/shortcuts.ts` (e.g., `Run Query  ⌘↵` / `Ctrl+Enter`).
- **Rule:** Never set the HTML `title="..."` attribute anywhere in JSX; native browser tooltips duplicate or clash with Radix tooltips.

### Non-Blocking Notifications (Sonner-Style Toast Stack)
- Bottom-right non-blocking toast stack built on a lightweight Zustand notification store + accessible live region.
- Supports `info`, `success`, `warning`, and `error` variants, optional action button (e.g. `Copy Error`, `View Details`, `Undo`), and pause-on-hover.
- **Rule:** `window.alert`, `window.confirm`, and `window.prompt` are strictly forbidden.

### Resizable Persistent Modals (`ResizableDialog`)
- Built over Radix Dialog with edge and corner drag handles (`nwse-resize`, `ew-resize`, `ns-resize`) clamped to viewport bounds.
- Dimensions (`width`, `height`) persist per `modalId` (e.g. `connection-modal`, `settings-modal`, `export-modal`) in user preferences.

### Drag & Drop Compatibility
- `tauri.conf.json` sets `"dragDropEnabled": false` on the main window so internal HTML5/Pointer drag-and-drop (reordering tabs, organizing connections into folders) operates cleanly without Tauri intercepting drag events for OS file drops.

---

## 4. IDE Workspace Layout

```text
+--------------------------------------------------------------------------+
| TopBar: [Workspace v] | [PG prod-users *] [MG logs] [RD cache] [+] | ⌘K⚙ |
+----------------+---------------------------------------------------------+
| Sidebar (resz) | Editor Toolbar: [conn/db v] [Run] [Cancel] [Fmt] [Save] |
| [Filter... /]  +---------------------------------------------------------+
| v Prod Folder  | CodeMirror 6 Editor (SQL / MQL / Redis)                 |
|   * PG main    | (schema-aware autocomplete, selection run)              |
|     > public   +---------------------------------------------------------+
|     > tables   | Results Header: [Result 1] [Result 2] | 500 rows · 14ms |
|   * RD cache   | DataGrid / JSON Tree / Redis Inspector / Structure DDL  |
| v Saved        | + Cell Inspector Drawer (on right when cell selected)   |
| v History      | + Staging Bar: [3 staged changes] [Review] [Discard]    |
+----------------+---------------------------------------------------------+
| StatusBar: PG main · SSH+TLS · [PROD] · Read-Only: OFF · 13px/13px       |
+--------------------------------------------------------------------------+
```

### Region Specifications
1. **TopBar & Multi-Session `TabStrip` (`h-9`):**
   - Left: Workspace switcher dropdown.
   - Center: Scrollable tab strip supporting query tabs, table/collection data tabs, structure/DDL tabs, and Redis key-inspector tabs. Each tab displays: `2px` top environment stripe (`Prod`/`Staging`), engine dot, connection + object/query title, staged-edits dot or dirty marker, running spinner, and close button (`x`).
   - Right: Command Palette button (`Ctrl/Cmd+K`), Theme toggle (`Dark`/`Light`), Settings gear.
2. **Resizable Left Sidebar (`220px`–`480px`, collapsible via `Ctrl/Cmd+B`):**
   - Quick filter input (`/` when sidebar focused) filtering connections, tables, collections, and cached Redis prefixes.
   - Lazy-loaded hierarchical tree:
     - **PostgreSQL / MySQL / MariaDB:** Connection → Database → Schema (PG) / Database (MySQL/MariaDB) → Tables / Views / Routines → Columns (type + PK/FK icons), Indexes, Foreign Keys.
     - **MongoDB:** Connection → Database → Collections → Indexes / Sampled Fields.
     - **Redis:** Connection → Logical DB (`db0`..`db15`) → Prefix Tree built incrementally via `SCAN` (`:` delimiter by default, configurable). Never executes `KEYS *`.
   - Collapsible **Saved Queries** and **Execution History** drawers/tabs in the sidebar for instant reload.
3. **Main Split Workspace (Resizable Vertical Split):**
   - **Editor Pane:** CodeMirror 6 instance configured per active engine (`sql` with PG/MySQL dialects, `javascript`/MQL subset for MongoDB, custom Redis command grammar). Toolbar shows connection & target database/schema selector, `Run`, `Run Selection`, `Cancel` (when executing), `Format`, `Save Query`, configurable `Limit` pill (`500` explorer / `10,000` editor safety cap), `Read-Only` lock toggle, and `Export`.
   - **Results Pane:**
     - `MultiResultBar` when multiple SQL statements execute in one batch.
     - Telemetry strip: row count (`tabular-nums`), duration (`ms`), affected rows, server-side pagination controls (`Prev` / `Page X` / `Next`), and truncation warning badge if safety cap hit.
     - **Engine-Specific Viewers:**
       - **SQL:** Virtualized `DataGrid` (`@tanstack/react-table` + `@tanstack/react-virtual`) supporting smooth scrolling at 10k+ rows, column sorting (server-side in table explorer, client-side on ad-hoc results), column resize, `NULL`/boolean/type badges, copy cell/row (`CSV`, `JSON`, `Markdown`, `SQL INSERT`), and slide-over **Cell Inspector** for long text, JSON, hex bytes, or temporal values. Plus a **Structure / DDL / Indexes** sub-tab per table.
       - **MongoDB:** Switchable `Table` (flattened dot-notation columns) / `JSON Tree` (collapsible nodes with type tags) / `Raw EJSON` views + compact Filter / Projection / Sort bar synced with MQL queries.
       - **Redis:** Typed Key Inspector supporting `STRING` (text/JSON/hex preview), `HASH` (field/value grid), `LIST` (index/value), `SET` (members), `ZSET` (member + score), `STREAM` (entry ID + fields), inline TTL countdown & editor, plus Redis Command Console output.

---

## 5. Inline Editing, Staging & Safety UX

### Staging Workflow (Zero Accidental Writes)
1. **Inline Trigger:** Double-click a cell (or press `Enter` / `F2`) in an editable table, MongoDB document, or Redis key value to edit; use `+ Row` or `Delete Row` toolbar/context actions to stage inserts or deletes.
2. **Primary Key Guard:**
   - SQL tables without a Primary Key or unique row identifier are locked for inline editing with an explicit tooltip explaining why (PostgreSQL optionally permits explicit opt-in via `ctid` with a clear warning banner).
   - MongoDB edits always anchor on `_id`.
   - Redis edits always anchor on exact key + field/index/score.
3. **Visual Diff States:**
   - Modified cell: subtle amber left border + background tint (`--status-warning` at 10% opacity) with original value shown on hover/inspector.
   - Inserted row/key: subtle emerald tint (`--status-success` at 10% opacity).
   - Deleted row/key: subtle coral tint (`--status-danger` at 10% opacity) + strikethrough.
4. **Staging Drawer (`Ctrl/Cmd+Shift+S`):**
   - Lists every staged operation grouped by target table/collection/key.
   - Displays the **exact parameterized/escaped SQL, MongoDB operation, or Redis command** that will execute.
   - Supports discarding individual operations, discarding all, or **Commit** (wrapped in `BEGIN ... COMMIT` for SQL engines with automatic `ROLLBACK` on any error).

### Read-Only & Destructive Guardrails
- Connections with `Read-Only` enabled block all write statements/commands and disable staging controls at both UI and Rust backend levels.
- Connections tagged `Staging` or `Prod` intercept destructive operations (`DROP`, `TRUNCATE`, `DELETE`/`UPDATE` without `WHERE`, `dropDatabase`, `deleteMany({})`, `FLUSHDB`, `FLUSHALL`) and present the **Destructive Guard Modal** showing the exact query, connection name, and environment badge before allowing execution (`Prod` requires explicit confirmation input of the connection or database name).

---

## 6. Keyboard-First Navigation & Command Palette

All shortcuts are defined centrally in `src/lib/shortcuts.ts`, customizable in Settings, persisted locally, and rendered identically in the Command Palette (`Ctrl/Cmd+K`) and Radix tooltips.

| Action ID | Default Windows / Linux | Default macOS | Scope |
| :--- | :--- | :--- | :--- |
| `palette.open` | `Ctrl+K` | `Cmd+K` | Global |
| `query.run` | `Ctrl+Enter` | `Cmd+Enter` | Editor |
| `query.runSelection` | `Ctrl+Shift+Enter` | `Cmd+Shift+Enter` | Editor |
| `query.cancel` | `Escape` | `Escape` | Active execution / drawer |
| `query.format` | `Ctrl+Shift+F` | `Cmd+Shift+F` | Editor |
| `query.save` | `Ctrl+S` | `Cmd+S` | Editor |
| `tab.new` | `Ctrl+T` | `Cmd+T` | Global |
| `tab.close` | `Ctrl+W` | `Cmd+W` | Global |
| `sidebar.toggle` | `Ctrl+B` | `Cmd+B` | Global |
| `sidebar.filter` | `Ctrl+P` | `Cmd+P` | Global |
| `staging.review` | `Ctrl+Shift+S` | `Cmd+Shift+S` | Active tab |
| `settings.open` | `Ctrl+,` | `Cmd+,` | Global |
