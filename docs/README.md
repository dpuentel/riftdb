# RiftDB Documentation

RiftDB (`com.riftdb.app`) is a local-first, cross-platform desktop database IDE built with **Tauri v2**, **Rust**, and **React 19**. It connects to **PostgreSQL**, **MySQL**, **MariaDB**, **Redis**, and **MongoDB** inside one unified, keyboard-driven workspace.

## Supported Engines

| Engine | Querying & Exploration | Safety & Mutation Flow |
| :--- | :--- | :--- |
| **PostgreSQL** | Schema/table tree, SQL editor with schema autocomplete, virtualized DataGrid | AST-checked Read-Only enforcement, destructive confirmation, transactional Staging (`INSERT`/`UPDATE`/`DELETE`) |
| **MySQL & MariaDB** | Schema/table/column introspection, dialect-aware SQL execution, paginated browsing | Backend SQL AST classifier, PK-anchored inline edits, transactional Staging |
| **Redis** | Bounded `SCAN` prefix key tree, typed inspectors (`string`, `hash`, `list`, `set`, `zset`, `stream`), command console | `KEYS *` blocked by default, inline TTL `EXPIRE`/`PERSIST`, destructive confirmation for `FLUSHDB`/`FLUSHALL`/`DEL` |
| **MongoDB** | Database & collection browser, schema field sampling, native Rust MQL query parser | Table / JSON Tree / Raw EJSON views, `_id`-anchored Staged document diffs |

## Core Principles

- **Quiet Chrome, Loud Data:** Subtle 1px slate borders and semantic engine colors keep tables, documents, and query results front and center in both Dark and Light mode.
- **Zero Plaintext Secrets:** Passwords, SSH private keys, SSH passphrases, and client TLS keys live only in `secrecy::SecretString` in memory and the OS Keychain (or an opt-in encrypted `AES-256-GCM` + `Argon2id` local vault).
- **Pure-Rust Networking:** Native `rustls` TLS/mTLS and `russh` SSH port forwarding run cleanly without OpenSSL or external `ssh` / `mongosh` binaries.
- **Lossless Data Precision:** 64-bit integers (`BIGINT`), `DECIMAL`/`NUMERIC`, UUIDs, ObjectIds, and binary blobs cross the IPC bridge via tagged `CellValue` variants without IEEE-754 JavaScript precision loss.

## Guides

1. [Connections, TLS, SSH & Security](./connections-and-security.md)
2. [SQL Engines, DataGrid & Staged Edits](./sql-engines-and-staging.md)
3. [MongoDB Workflow](./mongodb.md)
4. [Redis Key Browser & Typed Inspectors](./redis.md)
5. [Streaming Exports & Workspace Portability](./export-and-portability.md)
6. [Keyboard Shortcuts, Themes & IDE UX](./shortcuts-and-ux.md)
7. [Development, Testing & Release Pipeline](./development-and-releases.md)
8. [Shared Desktop App Standards (Rift Family Blueprint)](./desktop-app-standards.md)
