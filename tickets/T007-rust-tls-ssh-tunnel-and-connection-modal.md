| Field | Value |
| :--- | :--- |
| **ID** | T007 |
| **Phase** | Phase 2 — Secure Networking (TLS/SSH) & SQL Engines |
| **Status** | `todo` |
| **Priority** | P0 |
| **Dependencies** | T005, T006 |
| **Area** | Both |

# T007 — Native Rust TLS (`rustls`), SSH Tunnel (`russh`) & Connection Modal

## Goal
Implement pure-Rust TLS/mTLS configuration (`rustls`) and native SSH local port-forwarding (`russh`), paired with the full `ConnectionModal` UI supporting all 5 engines, environment tags, Read-Only mode, and live `Test Connection`.

## Scope & Key Technical Details
- **TLS Builder (`src-tauri/src/net/tls.rs`):**
  - Modes: `Disable | Prefer | Require | VerifyCa | VerifyFull`.
  - Support system/webpki roots, custom CA PEM, and mTLS client certificate + private key (`SecretString` from `SecretStore`).
- **SSH Tunnel Forwarder (`src-tauri/src/net/ssh.rs`):**
  - Pure-Rust `russh` client connecting to bastion host using password, private key PEM (+ optional passphrase), or SSH agent where supported.
  - Known-hosts fingerprint verification flow (store/confirm host key fingerprint on first connect via IPC, never silently skip without user awareness).
  - Spawns a local `tokio::net::TcpListener` (`127.0.0.1:0`) forwarding streams over `direct-tcpip` channel to `target_host:target_port`, returning a RAII `SshTunnelGuard` that shuts down cleanly when connections close.
- **Connection Modal (`src/components/modals/ConnectionModal.tsx`):**
  - Engine selector (`PG`, `MY`, `MA`, `MG`, `RD`), Environment tag (`Local`, `Dev`, `Staging`, `Prod`), `Read-Only` toggle, Folder assignment.
  - Tabs inside `ResizableDialog`: `General` (host/port/db/user/password or URI parser), `TLS / SSL` (mode + CA/cert pickers), `SSH Tunnel` (bastion host/port/auth), `Options` (default limit, Redis delimiter).
  - `Test Connection` button displaying round-trip latency (`ms`), server version, and TLS/SSH status, with sanitized errors.

## Out of Scope
- Full query execution or schema tree population (T008–T010, T015, T017).

## Acceptance Criteria
- [ ] `rustls` builds valid `ClientConfig` for system roots, custom CA, and mTLS without OpenSSL.
- [ ] `russh` tunnel binds an ephemeral local port, forwards TCP traffic bidirectionally, and drops cleanly on teardown.
- [ ] `ConnectionModal` parses pasted connection URIs (`postgres://`, `mysql://`, `mongodb://`, `redis://`) into structured fields while routing passwords straight into `SecretBundle` (never keeping plaintext password in SQLite fields).
- [ ] `Test Connection` returns latency and server version or a sanitized `RiftError`.

## Verification & Tests
- Offline Rust tests: TLS config builder validation (invalid PEM error handling, mode combinations), URI parser round-trips with secret extraction, and loopback TCP tunnel forwarding test with mock `russh` server/channel where feasible.
- Vitest tests for `ConnectionModal`: engine switching defaults (`5432`, `3306`, `27017`, `6379`), URI paste behavior, Read-Only/Environment state, and `Test Connection` feedback states.
