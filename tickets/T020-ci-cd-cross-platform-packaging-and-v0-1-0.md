| Field | Value |
| :--- | :--- |
| **ID** | T020 |
| **Phase** | Phase 5 — Quality, Integration & Multi-Platform Release |
| **Status** | `done` |
| **Priority** | P2 |
| **Dependencies** | T019 |
| **Area** | DevOps |

# T020 — Cross-Platform CI/CD, Packaging & v0.1.0 Release Readiness

## Goal
Automate quality checks and multi-platform Tauri v2 builds (Windows, macOS Apple Silicon + Intel, Linux AppImage/deb) via GitHub Actions and validate clean `v0.1.0` desktop packaging.

## Scope & Key Technical Details
- **CI Workflow (`.github/workflows/ci.yml`):**
  - Runs on PRs and `main`: `pnpm install --frozen-lockfile`, `pnpm typecheck`, `pnpm lint`, `pnpm test`, `pnpm build`, `cargo clippy -- -D warnings`, `cargo test` (offline).
  - Optional/manual or dedicated integration job spinning up `docker-compose.dev.yml` on `ubuntu-latest` to run `RIFTDB_INTEGRATION=1 cargo test -- --ignored`.
- **Release Workflow (`.github/workflows/release.yml`):**
  - Triggered on `v*` tags using `tauri-apps/tauri-action`.
  - Matrix targets:
    - `windows-latest` (`x86_64-pc-windows-msvc` — NSIS / MSI)
    - `macos-latest` (`aarch64-apple-darwin` & `x86_64-apple-darwin` — DMG / `.app`)
    - `ubuntu-22.04` (`x86_64-unknown-linux-gnu` — AppImage / `.deb`)
  - Includes clear documentation for optional Apple code signing / notarization secrets without blocking unsigned local/CI builds.
- **Bundle & Metadata Check:**
  - Verify `tauri.conf.json` metadata (`com.riftdb.app`, version `0.1.0`, icons, CSP permitting only local bundled assets), `README.md` quickstart, and clean startup check.

## Out of Scope
- Auto-updater server infrastructure (can be added post-v0.1.0).

## Acceptance Criteria
- [x] CI workflow YAML validates cleanly and covers frontend + Rust lint/test/build checks.
- [x] Release matrix covers Windows, macOS (arm64 + x64), and Linux (AppImage + deb).
- [x] Local `tauri build` (or dry-run bundle check on host OS) produces a launchable `RiftDB` binary with bundled fonts and icons.

## Verification & Tests
- Validate GitHub Actions YAML syntax and run local `pnpm tauri build` (or host-OS bundle verification) plus full offline test suite.
