| Field | Value |
| :--- | :--- |
| **ID** | T005 |
| **Phase** | Phase 1 — Core Desktop Shell, Persistence & Security |
| **Status** | `done` |
| **Priority** | P0 |
| **Dependencies** | T003, T004 |
| **Area** | Rust |

# T005 — Secrets Vault (OS Keychain + Encrypted Fallback) & Zero-Leak Guards

## Goal
Build a hardened credential management layer that stores database passwords, SSH passphrases, SSH private keys, and TLS client keys in the OS Keychain (`keyring`), with an opt-in encrypted local vault fallback (`AES-256-GCM` + `Argon2id`) when Secret Service is unavailable.

## Scope & Key Technical Details
- **Module (`src-tauri/src/secrets/`):**
  - Wrap all sensitive payloads in `secrecy::SecretString` / `SecretBox` in memory; implement redacted `Debug` wrappers.
  - Define `SecretBundle` (DB password, SSH password/passphrase, SSH private key PEM, TLS client key PEM) indexed by `secret_ref` (UUID stored on `ConnectionProfile`).
  - `SecretStore` trait with two implementations:
    1. `KeyringSecretStore`: uses `keyring` crate (`service = "com.riftdb.app"`, `user = secret_ref`).
    2. `EncryptedVaultStore`: opt-in fallback storing a single encrypted blob file (`vault.enc`) using `Argon2id` key derivation + `AES-256-GCM` authenticated encryption with random per-save 96-bit nonces and salt, unlocked by user master passphrase in memory for the session.
  - `SecretManager` routes to `KeyringSecretStore` by default, detects unavailable Linux Secret Service cleanly, and prompts/allows switching to the opt-in encrypted vault via IPC.
- **Zero-Leak Redaction Helpers:**
  - `sanitize_error_message(raw, secrets)` helper stripping any known secret values or URL password segments (`://user:pass@`) before constructing `RiftError` or writing `query_history.error_summary`.

## Out of Scope
- Cloud sync or external password manager CLI integrations (1Password/Bitwarden CLI).

## Acceptance Criteria
- [x] Secrets are never written in plaintext to SQLite, `vault.enc` plaintext headers, `tracing` logs, or `RiftError` strings.
- [x] `EncryptedVaultStore` rejects wrong passphrases deterministically and verifies AEAD tag integrity.
- [x] Deleting a connection deletes its corresponding `secret_ref` entry from the active `SecretStore`.
- [x] `sanitize_error_message` scrubs credentials from connection URIs and raw driver errors.

## Verification & Tests
- Offline Rust unit tests with an in-memory mock `SecretStore` and real `EncryptedVaultStore` (on tempdir): encrypt/decrypt round-trip, wrong passphrase failure, tampered ciphertext rejection, `Debug` output assertion verifying secrets do not appear, and URI/error sanitization tests.
