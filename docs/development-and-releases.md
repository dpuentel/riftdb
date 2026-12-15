# Development, Testing & Release Pipeline

## Tech Stack Overview

- **Backend (`src-tauri/`):** Tauri v2, Rust, `tokio`, `rusqlite` (bundled), `rustls` (`ring`), `russh`, `sqlparser`, `tokio-postgres`, `deadpool-postgres`, `mysql_async`, `mongodb`, `redis`, `keyring`, `aes-gcm`, `argon2`, `tauri-plugin-updater`.
- **Frontend (`src/`):** React 19, strict TypeScript, Vite, Tailwind CSS v4, Radix UI, Zustand, CodeMirror 6, `@tanstack/react-table`, `@tanstack/react-virtual`, Lucide icons, bundled `@fontsource-variable/inter` and `@fontsource-variable/jetbrains-mono`.
- **Website (`website/`):** Astro + Starlight building static documentation synced directly from `docs/*.md`.

## Local Development

Install frontend dependencies with `pnpm`:

```powershell
pnpm install --frozen-lockfile
```

Run the Vite web preview (uses `src/lib/tauri.ts` in-memory fallbacks) or launch the full Tauri desktop app:

```powershell
pnpm dev
pnpm tauri dev
```

## Verification Gates

All unit tests run 100% offline with zero Docker or network dependencies:

```powershell
# Frontend checks
pnpm typecheck
pnpm lint
pnpm test
pnpm build

# Rust checks
cargo check --manifest-path src-tauri/Cargo.toml
cargo clippy --manifest-path src-tauri/Cargo.toml --all-targets -- -D warnings
cargo test --manifest-path src-tauri/Cargo.toml
```

### Opt-In Multi-Engine Integration Tests

To run live integration suites against PostgreSQL, MySQL, MariaDB, Redis, and MongoDB using the local compose stack:

```powershell
docker compose -f docker-compose.dev.yml up -d
$env:RIFTDB_INTEGRATION = "1"
cargo test --manifest-path src-tauri/Cargo.toml -- --ignored
```

## Versioning & Releases

RiftDB manages synchronized versions across `package.json`, `src-tauri/tauri.conf.json`, `src-tauri/Cargo.toml`, and `src-tauri/Cargo.lock`:

```powershell
pnpm release <patch|minor|major|X.Y.Z|vX.Y.Z>
```

Useful flags:

- `--dry-run`: preview version changes without writing or pushing.
- `--no-push`: commit `chore(release): vX.Y.Z` and create the annotated tag locally only.
- `--skip-checks`: skip local `typecheck` / `lint` / `test` preflight.

Pushing a `v*` tag triggers [`.github/workflows/release.yml`](../.github/workflows/release.yml), which verifies frontend tests, prepares a draft GitHub Release, builds installers for **Windows (`x86_64`)**, **macOS (`aarch64` & `x86_64`)**, and **Linux (`ubuntu-24.04`)**, generates signed `latest.json` via `scripts/generate-latest-json.mjs` when `TAURI_SIGNING_PRIVATE_KEY` is configured, and publishes the release.

### Enabling Signed Auto-Updates

Generate a signing keypair locally with `pnpm tauri signer generate`:

1. Paste the public key into `plugins.updater.pubkey` in `src-tauri/tauri.conf.json`.
2. Add `TAURI_SIGNING_PRIVATE_KEY` (and optional `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`) as GitHub Actions repository secrets.

## Documentation Website & Dokploy

The product site and Starlight docs live under [`website/`](../website/):

```powershell
pnpm --dir website install
pnpm --dir website build
```

Every build runs `website/scripts/sync-docs.mjs` to copy and adapt `docs/*.md` into Starlight content. A multi-stage [`website/Dockerfile`](../website/Dockerfile) builds the static bundle with Node 26 Alpine and serves it via Nginx on port `80` for automated push deploys on Dokploy.
