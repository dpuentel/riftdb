| Field | Value |
| :--- | :--- |
| **ID** | T016 |
| **Phase** | Phase 4 — NoSQL Engines (MongoDB & Redis) |
| **Status** | `done` |
| **Priority** | P1 |
| **Dependencies** | T013, T015 |
| **Area** | Both |

# T016 — MongoDB UX: Dual Viewer (Table / JSON Tree / Raw EJSON), Autocomplete & `_id` Staging

## Goal
Build the MongoDB workspace experience inside RiftDB's unified IDE: switchable `Table` / `JSON Tree` / `Raw EJSON` viewers, compact Filter/Projection/Sort bar, CodeMirror 6 MQL autocompletion, and `_id`-anchored staging with preview.

## Scope & Key Technical Details
- **Viewers (`src/components/results/MongoViewer.tsx`):**
  - `Table` mode: flattens sampled/returned document fields into `DataGrid` columns (dot-notation for nested fields, type badges for `ObjectId`, `Date`, nested objects/arrays opening in `CellInspector`).
  - `JSON Tree` mode: collapsible virtualized tree with type-colored values, copy path / copy EJSON value actions.
  - `Raw EJSON` mode: read-only formatted Extended JSON view.
  - Collection Explorer quick bar: `Filter`, `Projection`, `Sort`, `Limit` inputs synchronized cleanly with MQL queries.
- **Editor Autocomplete:**
  - Extend CodeMirror 6 completion provider for MongoDB connections with collection names, sampled field paths, MQL methods (`.find`, `.aggregate`, `.sort`), and aggregation/query operators (`$match`, `$group`, `$project`, `$lookup`, `$in`, `$gte`, `$regex`).
- **Staging & Preview (`src-tauri/src/staging/mongo.rs` + `StagingDrawer`):**
  - Inline edit/insert/delete of documents anchored by `_id` stages `replaceOne`/`updateOne`/`insertOne`/`deleteOne` operations, displays exact MQL preview in `StagingDrawer`, and executes cleanly (disabled in `Read-Only`).

## Out of Scope
- Schema validation rule editor (`$jsonSchema` validator wizard).

## Acceptance Criteria
- [x] Users can toggle between `Table`, `JSON Tree`, and `Raw EJSON` views on any MongoDB query or collection result without re-querying.
- [x] MQL autocomplete suggests collection names, sampled fields, and `$` operators.
- [x] Editing a document field or deleting a document stages the `_id`-targeted MQL mutation and previews it in `StagingDrawer` before execution.

## Verification & Tests
- Vitest tests for document flattening, `JSON Tree` expand/collapse & type rendering, MQL autocomplete suggestions, and `_id` staging preview generation.
- Rust unit tests for MongoDB staged operation preview/validation.
