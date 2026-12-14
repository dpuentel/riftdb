| Field | Value |
| :--- | :--- |
| **ID** | V2-03 |
| **Phase** | Backlog v2 (Post-MVP) |
| **Status** | `backlog-v2` |
| **Priority** | P2 |
| **Dependencies** | T014 |
| **Area** | Both |

# V2-03 — Bulk Data Import (`CSV`, `JSON`, `NDJSON`, `SQL Dump`)

## Goal
Allow streaming import of local `CSV`, `JSON`, `NDJSON`, and SQL files into PostgreSQL, MySQL, MariaDB, or MongoDB with column mapping, type preview, and batch transaction/error reporting.

## Scope & Key Technical Details
- Wizard modal (`ImportModal`) inside `ResizableDialog`: select file, preview first 50 rows, auto-map or manually map source fields to target columns, choose batch size and error policy (`Stop & Rollback` vs `Skip Failed`).
- Streaming Rust reader using `COPY` (PostgreSQL), batched prepared `INSERT` (MySQL/MariaDB), or `insert_many` (MongoDB).
- Respects `Read-Only` locks and `Prod` confirmation guard.

## Out of Scope
- Cross-database live ETL / CDC pipelines.

## Acceptance Criteria
- [ ] Streams large CSV/NDJSON files from Rust without loading entire file into frontend memory.
- [ ] Reports inserted/skipped row counts and line-level error summaries without leaking secrets.

## Verification & Tests
- Offline Rust parser & column-mapping tests on malformed/quoted CSV and NDJSON edge cases.
