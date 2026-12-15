# RiftDB

**RiftDB** (`com.riftdb.app`) is a local-first, cross-platform desktop database workbench supporting **PostgreSQL**, **MySQL**, **MariaDB**, **MongoDB**, and **Redis** in one unified IDE workspace.

## Architecture & Security

- **Desktop Runtime & Native Backend (`src-tauri/`):** Tauri v2 + Rust (`tokio`, `rusqlite` bundled, `tokio-postgres`, `mysql_async`, `mongodb`, `redis`). All database pooling, introspection, query cancellation, disk export, TLS/mTLS, and SSH port forwarding execute natively in Rust.
- **Pure-Rust Networking:** TLS/mTLS is handled exclusively by `rustls` + `ring` (zero OpenSSL / `aws-lc-sys`). SSH tunneling runs natively in-process via `russh`.
- **Single IPC Bridge (`src/lib/tauri.ts`):** React 19 components and Zustand stores never import `@tauri-apps/*` directly. All IPC flows through `src/lib/tauri.ts`, which provides a deterministic in-memory fallback for browser previews and Vitest.
- **Zero Plaintext Secrets:** Passwords, SSH keys/passphrases, and TLS private keys are wrapped in `secrecy::SecretString` and persisted in the OS Keychain (`keyring`) or the opt-in `AES-256-GCM` + `Argon2id` local vault. SQLite and workspace exports store only `secret_ref` UUIDs or sanitized metadata.
- **Backend Safety Guards:** `Read-Only` connections reject mutating queries/commands in Rust (`sqlparser` AST for SQL, native MQL AST for MongoDB, tokenizer & curated command table for Redis) before reaching any driver. `Staging`/`Prod` destructive operations require SHA-256 statement hash confirmation. Redis discovery uses bounded `SCAN` exclusively — never `KEYS *`.
- **UI & Typography:** Local bundled `@fontsource-variable/inter` and `@fontsource-variable/jetbrains-mono` with zero external CDN requests, semantic Dark/Light theme parity, Radix dialogs/tooltips, and virtualized 10k+ row DataGrid.

## Quickstart

### Prerequisites

- Node.js 26 LTS+ & `pnpm` 12+
- Rust stable toolchain & platform Tauri v2 prerequisites (WebView2 + MSVC Build Tools on Windows; Xcode CLT on macOS; `libwebkit2gtk-4.1-dev`, `libayatana-appindicator3-dev`, and `libsecret-1-dev` on Linux)

### Install & Run

```powershell
pnpm install
pnpm tauri dev
```

Browser-only UI preview (using deterministic offline mocks):

```powershell
pnpm dev
```

## Verification Commands

### Frontend (`pnpm`)

```powershell
pnpm typecheck
pnpm lint
pnpm test
pnpm build
```

### Rust Backend (100% Offline)

```powershell
cargo clippy --manifest-path src-tauri/Cargo.toml --all-targets -- -D warnings
cargo test --manifest-path src-tauri/Cargo.toml
```

### Opt-In 5-Engine Docker Integration Suite

```powershell
docker compose -f docker-compose.dev.yml up -d --wait
$env:RIFTDB_INTEGRATION = "1"
cargo test --manifest-path src-tauri/Cargo.toml -- --ignored --test-threads=1
docker compose -f docker-compose.dev.yml down -v
```

## Multi-Platform Packaging & Signing

Cut a synchronized version bump (`package.json`, `src-tauri/tauri.conf.json`, `src-tauri/Cargo.toml`, `src-tauri/Cargo.lock`) and push the release tag with:

```powershell
pnpm release <patch|minor|major|X.Y.Z>
```

Tagging `v*` triggers [`.github/workflows/release.yml`](.github/workflows/release.yml) via `tauri-apps/tauri-action@v1` across:

- `windows-latest` (`x86_64-pc-windows-msvc` — MSI / NSIS)
- `macos-latest` (`aarch64-apple-darwin` & `x86_64-apple-darwin` — DMG / `.app`)
- `ubuntu-24.04` (`x86_64-unknown-linux-gnu` — AppImage / `.deb`)

Unsigned builds succeed out-of-the-box. When `TAURI_SIGNING_PRIVATE_KEY` is configured, CI sets `bundle.createUpdaterArtifacts: true`, generates signed updater bundles, and publishes [`latest.json`](scripts/generate-latest-json.mjs) for the in-app auto-updater (**Settings -> Updates**). To enable macOS signing/notarization, configure repository secrets for `APPLE_CERTIFICATE`, `APPLE_CERTIFICATE_PASSWORD`, `APPLE_SIGNING_IDENTITY`, `APPLE_ID`, `APPLE_PASSWORD`, and `APPLE_TEAM_ID`.

## Documentation & Product Website

- **Markdown Documentation:** [`docs/README.md`](docs/README.md) (connections, TLS/SSH, vault, SQL staging, MongoDB, Redis, exports, shortcuts, releases).
- **Astro + Starlight Site:** [`website/`](website/) syncs `docs/*.md` into static documentation at build time and deploys cleanly via [`website/Dockerfile`](website/Dockerfile) and Dokploy.
