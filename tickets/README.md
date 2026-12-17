# RiftDB Ticket Board

Incremental engineering roadmap for **RiftDB** (`com.riftdb.app`).

## Status & Priority Legend

- **Status:** `todo` | `in_progress` | `done` | `backlog-v2`
- **Priority:** `P0` (critical path / MVP blocker) | `P1` (MVP core) | `P2` (MVP polish & release)
- **Dependency Rule:** Do not start a ticket until all listed `Dependencies` are `done`. Keep changes strictly within each ticket's Scope and Out-of-Scope boundaries.

---

## Phase 0 — Foundation & Documentation

| ID | Title | Area | Priority | Status | Dependencies |
| :--- | :--- | :--- | :--- | :--- | :--- |
| [T001](./T001-foundation-docs-and-ticket-board.md) | Foundation docs (`BRANDING.md`, `DESIGN.md`, `AGENTS.md`) & ticket board | Docs | P0 | `done` | — |
| [T002](./T002-project-scaffolding-and-dev-stack.md) | Project scaffolding (Tauri v2 + React 19 + Vite + Tailwind v4 + Cargo + Docker dev) | Both | P0 | `done` | T001 |

## Phase 1 — Core Desktop Shell, Persistence & Security

| ID | Title | Area | Priority | Status | Dependencies |
| :--- | :--- | :--- | :--- | :--- | :--- |
| [T003](./T003-ipc-bridge-and-shared-contracts.md) | Centralized IPC bridge (`src/lib/tauri.ts`) & shared Rust/TS contracts | Both | P0 | `done` | T002 |
| [T004](./T004-local-sqlite-storage-and-migrations.md) | Local SQLite storage (`rusqlite` bundled) & schema migrations | Rust | P0 | `done` | T003 |
| [T005](./T005-secrets-vault-and-zero-leak-guards.md) | Secrets vault (OS Keychain + AES-256-GCM/Argon2id fallback) & zero-leak guards | Rust | P0 | `done` | T003, T004 |
| [T006](./T006-ide-shell-design-system-and-command-palette.md) | IDE Shell, Design System tokens, Command Palette & Shortcut Registry | Frontend | P0 | `done` | T003 |

## Phase 2 — Secure Networking (TLS/SSH) & SQL Engines

| ID | Title | Area | Priority | Status | Dependencies |
| :--- | :--- | :--- | :--- | :--- | :--- |
| [T007](./T007-rust-tls-ssh-tunnel-and-connection-modal.md) | Native Rust `rustls` TLS/mTLS & `russh` SSH tunnel + Connection Modal | Both | P0 | `done` | T005, T006 |
| [T008](./T008-engine-driver-trait-sessions-and-safety-guard.md) | `EngineDriver` trait, session/cancellation registry & `sqlparser` safety guard | Rust | P0 | `done` | T003, T007 |
| [T009](./T009-postgresql-driver.md) | PostgreSQL driver (`tokio-postgres`), introspection, multi-statement & CancelToken | Rust | P0 | `done` | T008 |
| [T010](./T010-mysql-and-mariadb-driver.md) | MySQL & MariaDB driver (`mysql_async`), introspection & `KILL QUERY` | Rust | P0 | `done` | T008 |

## Phase 3 — DataGrid, Safe Inline Editing (Staging), Editor & Export

| ID | Title | Area | Priority | Status | Dependencies |
| :--- | :--- | :--- | :--- | :--- | :--- |
| [T011](./T011-virtualized-datagrid-multi-result-and-ddl-view.md) | Virtualized DataGrid, Multi-Result bar, Cell Inspector & Structure/DDL view | Frontend | P0 | `done` | T006, T009, T010 |
| [T012](./T012-sql-inline-editing-staging-and-preview.md) | SQL inline cell/row editing with Staging Drawer, SQL preview & transactional commit | Both | P0 | `done` | T009, T010, T011 |
| [T013](./T013-codemirror-sql-editor-autocomplete-and-history.md) | CodeMirror 6 SQL editor, schema-aware autocomplete, formatting & query history | Both | P1 | `done` | T004, T009, T010, T011 |
| [T014](./T014-streaming-export-and-workspace-portability.md) | Streaming disk export (`CSV`/`JSON`/`NDJSON`/`SQL INSERT`) & sanitized workspace JSON I/O | Both | P1 | `done` | T004, T005, T011 |

## Phase 4 — NoSQL Engines (MongoDB & Redis)

| ID | Title | Area | Priority | Status | Dependencies |
| :--- | :--- | :--- | :--- | :--- | :--- |
| [T015](./T015-mongodb-driver-and-mql-parser.md) | MongoDB driver (`mongodb`), native `db.col.*` MQL parser & schema sampling | Rust | P0 | `done` | T008 |
| [T016](./T016-mongodb-ux-dual-viewer-and-staging.md) | MongoDB UX: Table / JSON Tree / Raw EJSON viewer, MQL autocomplete & `_id` staging | Both | P1 | `done` | T013, T015 |
| [T017](./T017-redis-driver-scan-and-typed-inspector.md) | Redis driver (`redis` async), `SCAN` prefix navigation & typed key inspector | Rust | P0 | `done` | T008 |
| [T018](./T018-redis-ux-prefix-tree-inspector-and-staging.md) | Redis UX: Prefix tree browser, typed key editor, staging preview & command console | Both | P1 | `done` | T013, T017 |

## Phase 5 — Quality, Integration & Multi-Platform Release

| ID | Title | Area | Priority | Status | Dependencies |
| :--- | :--- | :--- | :--- | :--- | :--- |
| [T019](./T019-integration-test-suite-and-perf-a11y-audit.md) | Opt-in 5-engine + SSH integration test suite, performance & a11y audit | Both | P1 | `done` | T012, T014, T016, T018 |
| [T020](./T020-ci-cd-cross-platform-packaging-and-v0-1-0.md) | GitHub Actions CI/CD, Windows/macOS/Linux bundles & v0.1.0 release readiness | DevOps | P2 | `done` | T019 |

---

## Backlog v2 (Explicitly Post-MVP)

| ID | Title | Area | Priority | Status | Dependencies |
| :--- | :--- | :--- | :--- | :--- | :--- |
| [V2-01](./V2-01-git-sync-workspaces.md) | Bidirectional folder-based Git Sync (clean JSON/SQL without secrets) | Both | P2 | `done` | T014 |
| [V2-02](./V2-02-visual-explain-plans.md) | Visual `EXPLAIN` / `EXPLAIN ANALYZE` plan viewer (SQL & MongoDB) | Both | P2 | `done` | T009, T010, T015 |
| [V2-03](./V2-03-bulk-data-import.md) | Bulk data importer (CSV, JSON, NDJSON, SQL dump) | Both | P2 | `done` | T014 |
| [V2-04](./V2-04-schema-diff-and-er-diagrams.md) | Schema Diff comparator & auto-generated ER diagrams | Both | P2 | `done` | T011 |
| [V2-05](./V2-05-database-dump-restore-and-cell-decoders.md) | Database/table dump & restore + Base64 & JS/TS column decoders | Both | P1 | `done` | V2-03, T011, T014 |
| [V2-06](./V2-06-database-monitor.md) | Database Health & Live Activity Monitor (5 engines + DB/Connection filters) | Both | P1 | `done` | T008, T009, T010, T015, T017 |
