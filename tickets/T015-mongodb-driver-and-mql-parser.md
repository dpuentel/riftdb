| Field | Value |
| :--- | :--- |
| **ID** | T015 |
| **Phase** | Phase 4 — NoSQL Engines (MongoDB & Redis) |
| **Status** | `todo` |
| **Priority** | P0 |
| **Dependencies** | T008 |
| **Area** | Rust |

# T015 — MongoDB Driver (`mongodb`) & Native MQL Parser

## Goal
Implement the MongoDB `EngineDriver` using the official Rust `mongodb` crate (with `rustls` / SSH tunnel support), schema sampling, index introspection, `killOp` cancellation, and a native Rust MQL parser for familiar `db.<collection>.<method>(...)` queries without requiring `mongosh`.

## Scope & Key Technical Details
- **Driver (`src-tauri/src/drivers/mongo.rs`):**
  - Connects via `ClientOptions` using resolved host/SSH local endpoint, auth credentials (`SecretString`), and `rustls` TLS config.
  - Introspects databases, collections, views, document count estimates, indexes (`list_indexes`), and **field schema sampling** (samples up to N documents, e.g., 50, to infer dotted field paths and observed BSON types for autocomplete and flattened table columns).
  - Maps BSON types cleanly to `CellValue`: `ObjectId`, `Int32`/`Int64`, `Decimal128`, `Double`, `DateTime`, `Binary`, `Document` (`Json`), `Array`, `Boolean`, `Null`.
  - Executes `find`, `aggregate`, `countDocuments`, `distinct`, `insertOne`/`insertMany`, `updateOne`/`updateMany`, `deleteOne`/`deleteMany`, and `getIndexes`, plus `killOp` cancellation via `comment`/op lookup.
- **Native MQL Parser (`src-tauri/src/drivers/mongo_parser.rs`):**
  - Parses user queries written in `db.collection.find({...}, {...}).sort({...}).limit(50).skip(0)` or `db.getCollection("name").aggregate([...])` syntax (also supporting relaxed JSON keys like `{ status: "active" }` and EJSON helpers `ObjectId("...")`, `ISODate("...")`, `NumberLong("...")`, `UUID("...")`).
  - Integrates with `src-tauri/src/safety/` to classify `ReadOnly`, `Write`, and `Destructive` (`drop()`, `dropDatabase()`, `deleteMany({})`).

## Out of Scope
- Arbitrary JavaScript execution (`for` loops, `print()`, custom JS functions — explicitly not `mongosh`).
- Frontend JSON Tree / Table dual viewer (T016).

## Acceptance Criteria
- [ ] Native MQL parser handles `find`, `findOne`, `aggregate`, `countDocuments`, `distinct`, `insertOne`, `insertMany`, `updateOne`, `updateMany`, `deleteOne`, `deleteMany`, relaxed unquoted keys, and `ObjectId(...)`/`ISODate(...)` constructors without external `mongosh`.
- [ ] `ReadOnly` MongoDB connections reject `insert*`, `update*`, `delete*`, and `drop*` commands in Rust.
- [ ] `deleteMany({})` and `drop()` trigger `NeedsDestructiveConfirmation` on `Staging`/`Prod`.
- [ ] Schema sampling extracts nested dotted field names cleanly.

## Verification & Tests
- Extensive offline Rust unit tests for `mongo_parser` (relaxed JSON, chained `.sort().limit().skip()`, `aggregate` pipelines, EJSON constructors, syntax error spans), BSON <-> `CellValue` lossless conversion (`ObjectId`, `Decimal128`, `Int64`), and MQL safety classification.
- Marked `#[ignore]` integration tests against `docker-compose.dev.yml` MongoDB container (wired in T019).
