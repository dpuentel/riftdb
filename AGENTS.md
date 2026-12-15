# AGENTS.md — Engineering Rules & Repository Guide for RiftDB

## 1. Project Overview

**RiftDB** (`com.riftdb.app`) is a local-first, cross-platform desktop database client supporting **PostgreSQL**, **MySQL**, **MariaDB**, **Redis**, and **MongoDB** in one unified IDE workspace.

### Core Stack
- **Desktop & Backend (`src-tauri/`):** Tauri v2, Rust (`tokio`, `serde`, `thiserror`, `rusqlite` bundled, `secrecy`, `keyring`, `argon2`, `aes-gcm`, `rustls`, `russh`, `sqlparser`, `tokio-postgres`, `deadpool-postgres`, `mysql_async`, `redis`, `mongodb`).
- **Frontend (`src/`):** React 19, strict TypeScript, Vite, Tailwind CSS v4, Radix UI, Zustand, CodeMirror 6, `@tanstack/react-table`, `@tanstack/react-virtual`, Lucide icons, bundled `@fontsource-variable/inter` & `@fontsource-variable/jetbrains-mono`.
- **Testing & Tooling:** `pnpm`, Vitest, Testing Library, Cargo unit tests, and opt-in `docker-compose.dev.yml` integration suite.

---

## 2. Planned Repository Structure

```text
riftdb/
├── AGENTS.md                   # Engineering rules, architecture boundaries, verification commands
├── BRANDING.md                 # Visual identity, Electric Cyan accent, engine colors, voice
├── DESIGN.md                   # Design tokens, density, IDE layout, staging & safety UX
├── docs/                       # User & cross-app guides (see docs/desktop-app-standards.md)
├── tickets/                    # Incremental MVP & v2 roadmap (T001–T020, V2-01–V2-04)
├── docker-compose.dev.yml      # Opt-in 5-engine integration environment (PG, MySQL, MariaDB, Redis, Mongo)
├── package.json                # pnpm workspace scripts & frontend dependencies
├── src/
│   ├── index.css               # Semantic CSS variables (dark/light), rem font scaling, tabular-nums
│   ├── lib/
│   │   ├── tauri.ts            # ONLY allowed IPC bridge + deterministic in-memory fallback
│   │   ├── shortcuts.ts        # Central customizable shortcut registry
│   │   ├── formatters.ts       # SQL/JSON/EJSON formatters & clipboard serializers
│   │   └── cellFormat.ts       # Lossless CellValue formatting & edit validation
│   ├── types/                  # TypeScript types mirrored 1:1 with Rust serde models
│   ├── stores/                 # Zustand stores (workspaces, connections, tabs, staging, settings, toasts)
│   ├── components/             # layout/, sidebar/, editor/, results/, staging/, modals/, ui/
│   └── test/                   # Vitest setup & offline fixtures
└── src-tauri/
    ├── tauri.conf.json         # identifier: com.riftdb.app, dragDropEnabled: false
    ├── Cargo.toml
    └── src/
        ├── error.rs            # Sanitized RiftError (thiserror)
        ├── models/             # ConnectionProfile, CellValue, QueryResult, SchemaNode, StagingOp
        ├── secrets/            # SecretStore trait: OS keyring + opt-in AES-256-GCM/Argon2id vault
        ├── storage/            # SQLite local state & migrations (workspaces, connections, queries, history)
        ├── net/                # rustls TLS/mTLS builder + russh native SSH tunnel forwarder
        ├── safety/             # AST/command safety classifier (Read-Only + destructive guard)
        ├── drivers/            # EngineDriver trait + postgres, mysql, mongo, redis implementations
        ├── staging/            # Staged change SQL/command generator & transactional executor
        ├── export/             # Streaming disk exporter (CSV, JSON, NDJSON, SQL INSERT)
        └── commands/           # Thin #[tauri::command] IPC entrypoints
```

---

## 3. Non-Negotiable Engineering Rules

1. **Single IPC Boundary (`src/lib/tauri.ts`):**
   - Components, hooks, and Zustand stores MUST NEVER import from `@tauri-apps/*` directly.
   - All `invoke` and `listen` calls pass exclusively through `src/lib/tauri.ts`, which provides a clean, deterministic in-memory fallback when running in a browser preview or Vitest.
2. **Zero Plaintext Secrets:**
   - Passwords, SSH passphrases, SSH private keys, and TLS client private keys MUST be wrapped in `secrecy::SecretString` in Rust and stored in the OS Keychain (`keyring`) or the opt-in encrypted fallback vault (`AES-256-GCM` + `Argon2id`).
   - NEVER write secrets to SQLite, exported workspace JSON files, logs (`tracing`), `RiftError` messages, or UI error banners/toasts. SQLite stores only `secret_ref` UUIDs.
3. **Lossless Precision Across IPC (`CellValue`):**
   - JavaScript `number` loses precision above $2^{53}-1$. Rust MUST serialize `BIGINT`/`i64`/`u64`, `NUMERIC`/`DECIMAL`, `UUID`, `ObjectId`, and binary blobs using the tagged `CellValue` enum (string-backed for arbitrary/64-bit numeric & ID values) so rendering and staged `WHERE` predicates never corrupt data.
4. **Pure Rust Networking (No OpenSSL / No External `ssh` / No `mongosh`):**
   - TLS/mTLS uses `rustls` exclusively. SSH tunneling uses `russh` port forwarding in `tokio`. MongoDB MQL parsing uses a native Rust parser.
5. **Safety & Read-Only Enforcement in Backend:**
   - Frontend guardrails are UX helpers only; the Rust `safety` module is the source of truth.
   - SQL queries are parsed via `sqlparser` (PostgreSQL and MySQL/MariaDB dialects) — never rely on naive regex alone.
   - Redis key discovery MUST use `SCAN` with bounded `COUNT`, never `KEYS *`.
   - `Read-Only` connections reject all mutating statements/commands in Rust before reaching the driver.
6. **Desktop UX Hygiene:**
   - Never use `window.alert`, `window.confirm`, or `window.prompt`. Use Radix dialogs and the Sonner-style toast store.
   - Never use native HTML `title` attributes. Use Radix tooltips synchronized with `src/lib/shortcuts.ts`.
   - Keep `dragDropEnabled: false` in `tauri.conf.json`.
   - Bundle fonts locally (`@fontsource-variable/inter`, `@fontsource-variable/jetbrains-mono`); zero external CDN/font requests.
7. **100% Offline Unit Tests:**
   - `pnpm test` and `cargo test` MUST run and pass completely offline with zero Docker or network dependencies.
   - Real-database tests against `docker-compose.dev.yml` MUST be marked `#[ignore]` and gated behind `RIFTDB_INTEGRATION=1`.
8. **Minimal, Justified Dependencies:**
   - Reject bloat, ORMs, or redundant utility libraries. Every new dependency must justify its bundle/compile footprint.

---

## 4. Ticket-Driven Workflow

Work progresses incrementally through `tickets/`:
1. Pick the next unblocked ticket in `tickets/README.md` and set its status to `in_progress`.
2. Implement strictly within the ticket's **Scope** and **Acceptance Criteria** (avoid premature v2 features).
3. Add or update unit tests (Vitest and/or Rust `#[cfg(test)]`) covering happy paths, error/sanitization paths, and edge cases.
4. Run all applicable verification commands before marking the ticket `done` in both the ticket file and `tickets/README.md`.

---

## 5. Verification Commands

### Frontend (`pnpm`)
```powershell
pnpm typecheck
pnpm lint
pnpm test
pnpm build
```

### Rust Backend (`src-tauri/`)
```powershell
cargo check --manifest-path src-tauri/Cargo.toml
cargo clippy --manifest-path src-tauri/Cargo.toml -- -D warnings
cargo test --manifest-path src-tauri/Cargo.toml
```

### Opt-In Integration Suite (Requires Docker)
```powershell
docker compose -f docker-compose.dev.yml up -d
$env:RIFTDB_INTEGRATION = "1"
cargo test --manifest-path src-tauri/Cargo.toml -- --ignored
```
