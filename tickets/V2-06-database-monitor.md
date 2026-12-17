| Field | Value |
| :--- | :--- |
| **ID** | V2-06 |
| **Phase** | Backlog v2 (Post-MVP) |
| **Status** | `done` |
| **Priority** | P1 |
| **Dependencies** | T008, T009, T010, T015, T017 |
| **Area** | Both |

# V2-06 — Database Health & Live Activity Monitor

## Goal
Provide a unified, low-overhead live **Database Monitor** tab across **PostgreSQL**, **MySQL**, **MariaDB**, **Redis**, and **MongoDB** — plus a multi-connection **Workspace Health Overview** — with configurable **Include / Exclude** filtering for both individual **databases** and **connections**.

## Scope & Key Technical Details
- **1. Multi-Engine Rust Monitor Engine (`src-tauri/src/monitor/` + `EngineDriver`):**
  - `EngineDriver::collect_monitor_snapshot` & `terminate_activity` implemented natively for:
    - **PostgreSQL:** `version()`, uptime, `pg_is_in_recovery()`, `max_connections`, `pg_stat_database` (commits, rollbacks, cache hit ratio, deadlocks, sizes), `pg_stat_activity` (active/idle/waiting + SQL), `pg_locks` + `pg_blocking_pids`, `pg_stat_replication`, and `pg_cancel_backend` / `pg_terminate_backend`.
    - **MySQL / MariaDB:** `VERSION()`, `SHOW GLOBAL STATUS` / `VARIABLES` (threads, InnoDB buffer pool hit ratio, slow queries, row lock waits, network bytes), `SHOW DATABASES` + `information_schema.TABLES`, `SHOW FULL PROCESSLIST`, `SHOW REPLICA STATUS` / `SHOW SLAVE STATUS`, and `KILL QUERY` / `KILL CONNECTION`.
    - **Redis:** `INFO ALL` (memory, RSS, maxmemory, fragmentation, ops/sec, keyspace hit/miss, eviction, clients, db0..db15 keyspace), `SLOWLOG GET 25`, `CLIENT LIST`, and `CLIENT KILL ID` (O(1) commands only, never `KEYS *`).
    - **MongoDB:** `serverStatus` (with graceful `buildInfo` fallback), `listDatabases`, `currentOp`, `replSetGetStatus`, and `killOp`.
  - Graceful per-section privilege degradation (`warnings`) and full secret/credential sanitization.
  - `probe_connections_health` command with bounded concurrency and per-connection timeout for Workspace Health Overview.
- **2. Backend Safety Guards (`enforce_monitor_terminate_safety`):**
  - Strict integer ID validation for PID / thread / client / op IDs (preventing command/SQL injection).
  - Blocks `Cancel` / `Terminate` (`Kill`) on `Read-Only` connections.
  - Requires `DestructiveGuardModal` SHA-256 confirmation hash on `Staging` and `Prod` connections.
- **3. Include / Exclude Filtering & Persisted Preferences (`monitorStore`):**
  - **Per-connection Database Filter:** Exclude/include individual databases (e.g., `postgres`, `template0`, `information_schema`, `performance_schema`, `local`), plus one-click **Hide System DBs** and **Include All** presets. Filtered on backend + persisted per connection.
  - **Workspace Overview Connection Filter:** Exclude/include connections from health probing with instant restore chips.
- **4. Frontend Monitor Tab (`DatabaseMonitorView` + SVG `Sparkline`):**
  - Live KPI cards with 60-sample rolling SVG sparklines (zero external charting bloat), polling controls (`Manual`, `2s`, `5s`, `10s`, `30s`, auto-pause on hidden window), database storage/keyspace table, active sessions/slowlog/locks tables, query inspection/open-in-tab, and JSON snapshot export.

## Out of Scope
- Installing host OS agents, Prometheus/Grafana exporters, or polling in background when the Monitor tab/window is hidden.
- Using `KEYS *` on Redis or spawning external CLI tools (`psql`, `mysql`, `mongosh`, `redis-cli`).

## Acceptance Criteria
- [x] All 5 engines return sanitized `MonitorSnapshot` telemetry with graceful warnings on missing optional admin privileges.
- [x] Users can exclude and re-include individual databases (plus one-click "Hide System DBs") and connections, persisted across restarts.
- [x] `Cancel` / `Terminate` session actions are blocked on `Read-Only` connections and guarded by `DestructiveGuardModal` on `Staging` / `Prod`.
- [x] Workspace Health Overview probes only included connections concurrently with latency & online/offline status.
- [x] All unit tests (Vitest + Rust `cargo test`) run 100% offline.

## Verification & Tests
- Rust offline unit tests (`monitor::tests`): DB exclusion filtering, Redis `INFO`/`CLIENT LIST` parsing, cache hit ratio math, and terminate safety/hash verification.
- Vitest offline tests (`DatabaseMonitorView.test.tsx`): KPIs & sparklines rendering, DB exclude/include & system preset, Workspace Overview connection exclude/include, and Read-Only / Prod terminate guards.
