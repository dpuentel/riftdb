| Field | Value |
| :--- | :--- |
| **ID** | T002 |
| **Phase** | Phase 0 — Foundation & Documentation |
| **Status** | `todo` |
| **Priority** | P0 |
| **Dependencies** | T001 |
| **Area** | Both |

# T002 — Project Scaffolding & Local Dev Stack

## Goal
Initialize a minimal, cleanly configured Tauri v2 + Rust + React 19 + TypeScript + Vite + Tailwind CSS v4 + Vitest workspace alongside an opt-in `docker-compose.dev.yml` for the 5 supported database engines.

## Scope & Key Technical Details
- **Frontend (`package.json`, `vite.config.ts`, `tsconfig.json`, `index.html`, `src/`):**
  - Configure `pnpm` with React 19, strict TypeScript (`strict: true`, `noUncheckedIndexedAccess: true`, `exactOptionalPropertyTypes` where practical), Vite, Tailwind CSS v4 (`@tailwindcss/vite`), Lucide icons, Zustand, Radix UI primitives, `@fontsource-variable/inter`, `@fontsource-variable/jetbrains-mono`, Vitest, and Testing Library (`jsdom`).
  - Add scripts: `dev`, `build`, `preview`, `typecheck`, `lint`, `test`.
  - Ensure `index.html` loads zero external fonts or CDNs.
- **Backend (`src-tauri/`):**
  - Initialize `Cargo.toml` and `tauri.conf.json` with identifier `com.riftdb.app`, product name `RiftDB`, `dragDropEnabled: false` on the main window, and app icons generated from the `BRANDING.md` split-strata SVG spec.
  - Core Rust dependencies: `tauri` (v2), `tokio`, `serde`, `serde_json`, `thiserror`, `tracing`, `uuid`, `chrono`. (Engine drivers added in later tickets to keep compile times fast early on, or declared cleanly).
- **Local Dev Integration (`docker-compose.dev.yml`):**
  - Define reproducible containers with pinned versions and healthchecks for PostgreSQL, MySQL, MariaDB, Redis, and MongoDB on non-conflicting local ports for opt-in testing.

## Out of Scope
- Implementing database drivers, SQLite schema, secrets vault, or full IDE layout.

## Acceptance Criteria
- [ ] `pnpm install` completes cleanly and `pnpm build`, `pnpm typecheck`, `pnpm lint`, and `pnpm test` pass offline with a minimal smoke test.
- [ ] `cargo check --manifest-path src-tauri/Cargo.toml` and `cargo test --manifest-path src-tauri/Cargo.toml` pass offline.
- [ ] `src-tauri/tauri.conf.json` configures `identifier: "com.riftdb.app"` and `dragDropEnabled: false`.
- [ ] Bundled `@fontsource-variable/inter` and `@fontsource-variable/jetbrains-mono` load locally in Vite build output.
- [ ] `docker-compose.dev.yml` defines valid services and healthchecks for all 5 engines.

## Verification & Tests
- Run `pnpm typecheck`, `pnpm lint`, `pnpm test`, `pnpm build`.
- Run `cargo check --manifest-path src-tauri/Cargo.toml` and `cargo test --manifest-path src-tauri/Cargo.toml`.
- Validate `docker compose -f docker-compose.dev.yml config` (if Docker is available).
