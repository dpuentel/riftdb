# Connections, TLS, SSH & Security

All database networking, credential resolution, and query safety checks execute inside the native Rust backend (`src-tauri/`).

## Connection Profiles & Quick URI Import

You can configure connections manually or paste a standard connection URI (for example `postgres://user:pass@host:5432/db`, `mysql://...`, `mariadb://...`, `redis://...` / `rediss://...`, or `mongodb://...`) into the Connection Modal:

- RiftDB parses the URI locally, fills host, port, database/index, TLS flag, and username fields, and keeps the password isolated as a secret reference (`secret_ref`) — the raw credential is never persisted in SQLite.
- Profiles are organized per workspace inside collapsible folders with environment tags (`local`, `dev`, `staging`, `prod`).
- Clicking **Test Connection** verifies TCP, SSH tunnel, TLS handshake, and driver authentication latency (`ms`) plus server version before saving.

## Secret Storage & Encrypted Fallback Vault

RiftDB never stores passwords or private keys in SQLite rows, exported workspace bundles, tracing logs, or error banners:

- **Primary backend:** OS Keychain (`keyring` on Windows Credential Manager, macOS Keychain, and Linux Secret Service).
- **Opt-in Encrypted Vault:** For headless Linux desktops or restricted environments without a keyring daemon, initialize or unlock `vault.enc` protected by an **Argon2id**-derived master key and **AES-256-GCM** encryption.
- SQLite holds only opaque `secret_ref` UUIDs referencing entries in the active secret store.

## Pure-Rust TLS / mTLS & Native SSH Tunnels

- **TLS / mTLS:** Built exclusively on `rustls` and `webpki-roots`, supporting CA bundles plus PEM client certificate + key pairs for mutual TLS without OpenSSL.
- **SSH Port Forwarding:** Powered directly by `russh` inside the `tokio` runtime:
  - Authenticate with an encrypted/unencrypted private key (+ passphrase) or password.
  - Supports host key verification (`accept` or `strict` TOFU known-hosts pinning).
  - Opens a local loopback forwarder (`127.0.0.1:<ephemeral>`) torn down cleanly when the session ends.

## Read-Only Mode & Destructive Guards

Security guardrails run in Rust (`src-tauri/src/safety/`) before any query reaches a driver:

- **Read-Only connections** reject mutating SQL AST nodes (`INSERT`, `UPDATE`, `DELETE`, `DROP`, `ALTER`, `TRUNCATE`, `CREATE`, `GRANT`, `REVOKE`, writable CTEs) as well as mutating MongoDB or Redis commands.
- **Destructive Confirmation:** Statements like `DROP`, `TRUNCATE`, un-filtered `DELETE`/`UPDATE`, `FLUSHDB`, `FLUSHALL`, or multi-document destructive operations require explicit confirmation in the UI anchored to the exact `statement_hash`.
