# Shared Desktop App Standards (Rift Family Blueprint)

This document captures the common architecture, OS integration, UI/UX conventions, CI/release automation, and documentation standards shared across **RiftQL**, **RiftDB**, and future **Tauri v2 + React 19** desktop applications. Using this guide from Day 0 prevents repeating platform-specific fixes (Ubuntu dock icons, AppImage integration, white startup flashes, CI build order, and updater manifest edge cases).

---

## 1. Linux / Ubuntu Desktop Integration & Dock Pinning

On Ubuntu (GNOME Shell on Wayland and X11), a Tauri app only displays its icon cleanly in the dock and allows **"Pin to Dash / Keep in Dock"** when the running GTK window `app_id` / `WM_CLASS` matches an installed `.desktop` entry:

1. **Enable GTK App ID (`src-tauri/tauri.conf.json`):**
   - Set a reverse-DNS `identifier` (`"com.riftdb.app"`, `"com.riftql.app"`).
   - Enable `"enableGTKAppId": true` under `app` so WebKitGTK/GTK sets `app_id` / `WM_CLASS` to the app identifier.
2. **Explicit Window Icon (`src-tauri/src/lib.rs`):**
   Inside `.setup(|app| { ... })`, set the runtime window icon explicitly using Tauri's bundled default icon:
   ```rust
   if let (Some(window), Some(icon)) = (
       app.get_webview_window("main"),
       app.default_window_icon(),
   ) {
       let _ = window.set_icon(icon.clone());
   }

   #[cfg(target_os = "linux")]
   linux_desktop::ensure_appimage_desktop_integration();
   ```
3. **Complete Bundle Icons (`src-tauri/tauri.conf.json`):**
   Include all raster and platform icon sizes in `bundle.icon`:
   `icons/32x32.png`, `icons/64x64.png`, `icons/128x128.png`, `icons/128x128@2x.png`, `icons/icon.png`, `icons/icon.icns`, `icons/icon.ico`.
4. **Custom `.deb` & `.rpm` Desktop Template (`src-tauri/linux/<app>.desktop`):**
   Configure `bundle.linux.deb.desktopTemplate` and `bundle.linux.rpm.desktopTemplate` pointing to a template containing `StartupWMClass=<identifier>`:
   ```ini
   [Desktop Entry]
   Categories={{categories}}
   Comment={{comment}}
   Exec={{exec}}{{exec_arg}}
   Icon={{icon}}
   Name={{name}}
   Terminal=false
   Type=Application
   StartupWMClass=com.riftdb.app
   ```
5. **Automatic AppImage XDG Registration (`src-tauri/src/linux_desktop.rs`):**
   Because `.AppImage` files run un-installed outside `/usr/share/applications`, detect the `APPIMAGE` environment variable at startup (`#[cfg(target_os = "linux")]`) and idempotently write:
   - `$XDG_DATA_HOME/icons/hicolor/256x256/apps/<identifier>.png` (embedded via `include_bytes!("../icons/128x128@2x.png")`)
   - `$XDG_DATA_HOME/applications/<identifier>.desktop` with quoted/escaped `Exec="...AppImage" %U`, `TryExec`, `Icon=<icon_path>`, and `StartupWMClass=<identifier>`.

---

## 2. Window Defaults & Native Desktop UX Hygiene

- **Initial Window Geometry (`src-tauri/tauri.conf.json`):** `width: 1400`, `height: 900`, `minWidth: 960`, `minHeight: 640`.
- **Internal Drag-and-Drop (`dragDropEnabled: false`):** Always set `"dragDropEnabled": false` on `app.windows[0]` so Tauri's native OS file-drop interception never hijacks in-app HTML5 tab, request, folder, or table reordering.
- **No Native Browser Dialogs or `title=` Tooltips:**
  - Never call `window.alert`, `window.confirm`, or `window.prompt`. Use Radix dialogs, inline confirmation states, and non-blocking Sonner-style toasts.
  - Never use native HTML `title="..."` attributes; use Radix tooltips bound centrally to `src/lib/shortcuts.ts`.
- **Bundled Fonts & Zero CDN Calls:** Bundle `@fontsource-variable/inter` and `@fontsource-variable/jetbrains-mono` locally. Keep `index.html` and CSS free of `fonts.googleapis.com`, `unpkg.com`, or external script/font CDNs.
- **Resizable Dialogs:** Persist modal width/height per dialog ID (`storageKey` or `modalSizes`) so complex settings/connection/diff modals remember user sizing.

### Shared Visual System & Modal Patterns

To keep every Rift-family desktop app visually cohesive (differentiated only by its brand accent — e.g., Violet `#8B5CF6`/`#7C3AED` in RiftQL, Electric Cyan `#22D3EE`/`#0891B2` in RiftDB):

- **Quiet Chrome Surfaces & Tokens:** Use matching semantic variables (`--bg-base`, `--bg-surface`, `--bg-elevated`, `--bg-hover`, `--border-subtle`, `--border-strong`, `--accent`, `--accent-soft`, `--scrollbar-thumb`) with zero hardcoded hex colors in TSX.
- **Dialog Shell (`ResizableDialog`):** Backdrop overlay uses `bg-black/55 backdrop-blur-[1px] overscroll-contain`; container uses `rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] shadow-2xl`; spacious header (`min-h-12 py-3`, `text-sm font-semibold tracking-tight` title + `text-xs` description, never a cramped fixed `h-10` bar); diagonal bottom-right resize grip SVG; clean `Done` primary button in the footer.
- **Settings Modal Layout:**
  - Horizontal **underline tab bar** (`h-8`, icon + label, `after:h-[2px] after:bg-[var(--accent)]` active indicator, accent dot on `Updates` when a newer version is available).
  - **Theme Picker:** 3-column selectable card grid (`Dark`, `Light`, `System (Dark/Light)`).
  - **Typography Card (`bg-[var(--bg-base)]`):** Interface Font Size with 4 preset buttons (`Compact 14px`, `Default 16px`, `Comfortable 18px`, `Large 20px`) + `-` / range slider / `+` stepper; Code Font Size with `-` / range slider / `+` stepper + live monospace preview block.
  - **Shortcuts Tab:** Filter input + `Reset Defaults` + bordered scrollable table (`Action`, `Category`, `Shortcut`, per-row reset button).
  - **Toggle Switches & Form Accents:** Accessible `role="switch"` pill toggle (`h-4 w-7 rounded-full`) plus `accent-color: var(--accent)` with `@supports not (accent-color: auto)` range fallbacks.
  - **Scrollbars & Toasts:** `.rift-scroll` with `scrollbar-width: thin; scrollbar-color` + `@supports not (scrollbar-color: auto)` WebKit fallback (never transition `scrollbar-color`); toasts use `w-[23rem] rounded-lg border-l-[3px] shadow-xl` with semantic left accent bars and `role="alert"` for warnings/errors.

---

## 3. No-FOUC Startup, Live System Theme & Strict `rem` Scaling

1. **Instant Pre-Paint Theme & Typography (`index.html`):**
   - Declare `<meta name="color-scheme" content="light dark" />`.
   - Execute a compact synchronous inline `<script>` in `<head>` reading the last saved theme (`dark`, `light`, or `system`) and font sizes (`--ui-font-size`, `--code-font-size`) from `localStorage` before React mounts, eliminating white flashes on startup.
2. **Live OS Color-Scheme Tracking:**
   - When theme preference is `"system"`, update `<meta name="color-scheme">` to `"light dark"` and attach a `window.matchMedia` `change` listener so OS Light/Dark transitions update the IDE immediately. Detach when explicit `"dark"` or `"light"` is selected.
3. **Typography Defaults & `rem`-Only Scaling:**
   - **UI font size (`--ui-font-size`):** default **`16px`**, range **`13–22px`**.
   - **Code / Grid font size (`--code-font-size`):** default **`13px`**, range **`11–22px`**.
   - **Rule:** Never hardcode pixel font sizes (`text-[11px]`, `text-[10px]`, `text-[9px]`) in JSX/TSX UI components — use `rem` classes (`text-xs`, `text-[0.6875rem]`, `text-[0.625rem]`, `text-[0.5625rem]`) so every control, badge, sidebar node, and status bar scales together when `--ui-font-size` changes.
   - Enforce this rule continuously with an automated Vitest static audit test (`AuditAndPerf.test.tsx`).

---

## 4. Single IPC Boundary & 100% Offline Verification

- **Single IPC Bridge (`src/lib/tauri.ts`):** React components, hooks, and Zustand stores never import `@tauri-apps/*` directly (`eslint` enforces `no-restricted-imports` + Vitest static hygiene check). All `invoke` and `listen` calls pass exclusively through `src/lib/tauri.ts`, which supplies deterministic in-memory fallbacks for browser previews (`pnpm dev`) and Vitest.
- **100% Offline Testability:** Both `pnpm test` and `cargo test --offline` must pass without network access or Docker containers. Any live database or external service tests live behind `#[ignore]` and explicit opt-in environment flags.

---

## 5. Pure-Rust Networking & Zero Plaintext Secrets

- **Pure-Rust Crypto & TLS:** Configure HTTP/driver crates (`reqwest`, database drivers) with `rustls` + `ring` (`default-features = false` where needed) and verify via `cargo tree -i openssl-sys` and `cargo tree -i aws-lc-sys` that zero OpenSSL or CMake-dependent TLS crates enter `Cargo.lock`.
- **Secrets Isolation:** Keep credentials in `secrecy::SecretString` backed by OS Keychain (`keyring`) or an encrypted local vault (`AES-256-GCM` + `Argon2id`), never in SQLite rows, workspace export JSONs, logs, or UI error strings.

---

## 6. In-App Auto-Updater (`tauri-plugin-updater`)

- **Repository Safe Defaults:** Keep `"createUpdaterArtifacts": false` in `src-tauri/tauri.conf.json` so unsigned local `tauri build` runs work without private keys. Set `"plugins.updater.pubkey"` in `tauri.conf.json` to the base64 public key matching the repository's `TAURI_SIGNING_PRIVATE_KEY` secret in GitHub Actions (Rift-family apps can share the same Minisign signing keypair or use per-app secrets).
- **Conditional Plugin Registration:** Only register `tauri_plugin_updater::Builder::new().build()` in `src-tauri/src/lib.rs` when `plugins.updater.pubkey` is non-empty.
- **Graceful Fallback Check:** When `pubkey` is absent or the remote `latest.json` manifest is unavailable for the latest release, fall back gracefully to GitHub Releases REST API (`https://api.github.com/repos/<owner>/<repo>/releases/latest`) with `reqwest` (`rustls-tls`), surfacing a clear `autoInstallUnavailableReason` notice and linking directly to GitHub Releases instead of failing hard.
- **UI & Startup Flow:** Provide a **Settings -> Updates** tab (version, platform/package format detection including `APPIMAGE`, auto-check switch, manual check, download progress bar with stage/bytes/percentage, one-click `Update Now` on supported packages, and an accent indicator dot on the Settings icon) plus a non-blocking startup toast with direct `Update Now` action when auto-install is supported. Validate any external URL opened via `open_external_url_cmd` strictly as `https://` before invoking `cmd /C start` (Windows `CREATE_NO_WINDOW`) / `open` / `xdg-open`.

---

## 6b. Configurable Local Data Directory & Session Tab Persistence

- **Bootstrap Pointer (`storage-config.json`):** Open the local SQLite database via `open_with_default_dir(app_data_dir)`, resolving `<default_data_dir>/storage-config.json`. If a configured custom folder is valid and writable, store both the SQLite DB (`riftdb.sqlite` / `riftql.db`) and any local encrypted vault (`vault.enc`) there; if unavailable, fall back cleanly to `app_data_dir`.
- **Hot-Swapping Directory (`get_storage_info_cmd`, `set_data_directory_cmd`):**
  - Flush WAL (`PRAGMA wal_checkpoint(TRUNCATE)`), close the active SQLite handle cleanly so Windows releases OS file locks, optionally copy the existing database and `vault.enc` when the target folder has none, run migrations, persist/clear `storage-config.json`, relocate the vault path, and re-hydrate frontend state without requiring an app restart.
  - Expose this in **Settings -> Data** showing the **active directory**, **database path**, **system default directory**, copy-to-clipboard button, migration checkbox, **`Change Folder…`** (`pickOpenDirectory`), and **`Reset to Default`**.
- **Session Tab Persistence & Tab Controls:**
  - Debounce open tab state (`tabs`, `activeTabId`) into local SQLite preferences (`session.open_tabs`) and restore it on startup (falling back to a default initial tab only when nothing was restored).
  - Support **middle-click to close**, **drag-to-reorder**, right-click **Tab Context Menu** (`Duplicate Tab`, `Close Tab`, `Close Other Tabs`), and keyboard tab cycling (`Ctrl+Tab` / `Ctrl+Shift+Tab`).

---

## 7. Release CLI, CI & Multi-Platform Packaging

1. **Automated Release CLI (`scripts/release.mjs`):**
   - Invoked via `pnpm release <patch|minor|major|X.Y.Z|vX.Y.Z>` (supports prereleases, `--dry-run`, `--no-push`, `--skip-checks`, `--allow-dirty`).
   - Synchronizes `"version"` cleanly across `package.json`, `src-tauri/tauri.conf.json`, `src-tauri/Cargo.toml`, and `src-tauri/Cargo.lock`, runs `typecheck`/`lint`/`test`, creates `chore(release): vX.Y.Z`, creates an annotated tag, and pushes branch + tag.
2. **CI Build Safeguards (`.github/workflows/ci.yml`):**
   - Add `concurrency` per ref (`cancel-in-progress: true`).
   - Run `mkdir -p dist` before any `cargo clippy` / `cargo test` step so `tauri::generate_context!()` never fails when no prior Vite build ran on that runner.
   - Use **Node 26 LTS**, **pnpm 12**, and `@v6` GitHub Actions (`actions/checkout@v6`, `actions/setup-node@v6`, `pnpm/action-setup@v6`).
3. **4-Stage Release Pipeline (`.github/workflows/release.yml`):**
   - **`test`:** Full frontend verification gate (`typecheck`, `lint`, `test`).
   - **`prepare-release`:** Creates/reuses a single Draft Release via GitHub REST API (`draft=true`, auto `prerelease` if tag contains `-`, `generate_release_notes=true`).
   - **`build`:** Compiles **`ubuntu-22.04`** (broad glibc compatibility for AppImage + `libsecret-1-dev` for `keyring`, no `libssl-dev`), **`windows-latest`**, **`macos-latest` (`aarch64-apple-darwin`)**, and **`macos-latest` (`x86_64-apple-darwin`)**. Dynamically enables `createUpdaterArtifacts: true` via temporary `--config` JSON only when `secrets.TAURI_SIGNING_PRIVATE_KEY` is non-empty, attaches assets via `tauri-apps/tauri-action@v1` (`uploadUpdaterJson: false`), and uploads backup artifacts with `actions/upload-artifact@v7`.
   - **`publish`:** Runs `scripts/generate-latest-json.mjs` (rewriting any `/releases/download/untagged-*/` draft URLs to permanent tag URLs; selecting NSIS `*-setup.exe` for Windows, `.AppImage` exclusively for Linux, `.app.tar.gz` for Apple Silicon/Intel), uploads `latest.json` if signatures exist, and switches `draft=false`.

---

## 8. Astro + Starlight Product Website & Dokploy Auto-Deploy

- **Documentation Single Source of Truth (`docs/*.md` -> `website/`):** Keep user & technical docs in root `docs/*.md` and run `website/scripts/sync-docs.mjs` on every build to rewrite links and emit Starlight frontmatter + `meta.json`.
- **Toolchain & Docker Build (`website/`):**
  - Ignore `website` in root `eslint.config.js` and `website/{node_modules,dist,.astro,src/content/docs,src/generated}` in `.gitignore`.
  - Allow `esbuild` and `sharp` build scripts via `allowBuilds` in `website/pnpm-workspace.yaml`.
  - Use `FROM node:26-alpine AS builder` with `ENV ASTRO_TELEMETRY_DISABLED=1`, `RUN npm install -g pnpm@12.23.0` (Node 26 Alpine omits Corepack), `COPY package.json docs website`, and serve `dist/` with `nginx:stable-alpine` + gzip + cache headers (`website/nginx.conf`).
- **Dokploy Settings:** `buildType: "dockerfile"`, `dockerfile: "website/Dockerfile"`, `dockerContextPath: "."`, `autoDeploy: true`, `watchPaths: ["website/**", "docs/**"]`.

---

## 9. Day-0 Checklist for New Rift Apps

- [ ] Set `identifier`, `enableGTKAppId: true`, `dragDropEnabled: false`, `1400x900` window size, full `bundle.icon` array, and `linux/{deb,rpm}.desktopTemplate` in `src-tauri/tauri.conf.json`.
- [ ] Add `src-tauri/linux/<app>.desktop` with `StartupWMClass=<identifier>`, `src-tauri/src/linux_desktop.rs` AppImage handler, and `window.set_icon()` in `src-tauri/src/lib.rs`.
- [ ] Configure `index.html` pre-paint `<script>` + `<meta name="color-scheme" content="light dark">` + live `matchMedia` listener + `16px`/`13px` defaults + `rem`-only TSX rule.
- [ ] Enforce `src/lib/tauri.ts` as single IPC boundary + Vitest static hygiene audit (`AuditAndPerf.test.tsx`).
- [ ] Verify pure-Rust TLS (`cargo tree -i openssl-sys` & `aws-lc-sys` empty) and offline tests (`cargo test --offline`, `pnpm test`).
- [ ] Add `tauri-plugin-updater` + `commands/updater.rs` (configured `pubkey` + graceful GitHub Releases fallback) + Settings `Updates` tab (`Update Now`) + `scripts/release.mjs` + `scripts/generate-latest-json.mjs` + 4-stage `release.yml` + `mkdir -p dist` in `ci.yml`.
- [ ] Add `storage-config.json` + hot-swap **Local Data Directory** UI in Settings -> `Data` (showing active, database, and default paths + `Change Folder…` / `Reset to Default`) + **Session Tab Persistence** + tab context menu & `Ctrl+Tab` cycling.
- [ ] Author `docs/*.md` + `website/` Astro Starlight site + Dockerfile for Dokploy push auto-deploys.
