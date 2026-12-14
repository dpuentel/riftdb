| Field | Value |
| :--- | :--- |
| **ID** | T003 |
| **Phase** | Phase 1 — Core Desktop Shell, Persistence & Security |
| **Status** | `todo` |
| **Priority** | P0 |
| **Dependencies** | T002 |
| **Area** | Both |

# T003 — Centralized IPC Bridge & Shared Rust/TS Contracts

## Goal
Define the 1:1 shared data contracts between Rust and TypeScript—most critically lossless `CellValue` and sanitized `RiftError`—and implement `src/lib/tauri.ts` as the single IPC boundary with a deterministic in-memory fallback for browser previews and Vitest.

## Scope & Key Technical Details
- **Rust Models (`src-tauri/src/models/`, `src-tauri/src/error.rs`):**
  - `EngineKind`: `Postgres | Mysql | Mariadb | Redis | Mongo`.
  - `EnvironmentTag`: `Local | Dev | Staging | Prod`.
  - `CellValue` tagged enum (`#[serde(tag = "kind", content = "value", rename_all = "snake_case")]`):
    `Null`, `Bool(bool)`, `Int64(String)`, `Float64(f64)`, `Decimal(String)`, `String(String)`, `Bytes { preview: String, byte_len: usize }`, `Temporal(String)`, `Uuid(String)`, `Json(String)`, `ObjectId(String)`, `Array(Vec<CellValue>)`.
  - `QueryResult`, `ColumnMeta`, `SchemaNode`, `ConnectionProfile` (containing `secret_ref: Option<String>`, never raw passwords), `StagingOperation`, `SafetyAssessment`.
  - `RiftError` (`thiserror`) serializable to `{ code, message, retryable }` with explicit secret redaction guarantees.
- **TypeScript Contracts (`src/types/`):**
  - Exact 1:1 discriminated unions matching Rust `serde` output.
  - `src/lib/cellFormat.ts` for lossless formatting, type badges, and safe string conversion without coercion to JS `number` for `int64`/`decimal`.
- **Single IPC Bridge (`src/lib/tauri.ts`):**
  - Detects Tauri runtime (`isTauriRuntime()`) and routes `invoke`/`listen` calls through typed wrapper functions.
  - Provides an in-memory mock backend implementation covering workspaces, sample connections across all 5 engines, schema trees, and sample query execution so the full UI can run in Vite browser preview and Vitest offline.
  - Add lint rule (ESLint `no-restricted-imports`) forbidding `@tauri-apps/*` imports outside `src/lib/tauri.ts`.

## Out of Scope
- Real SQLite persistence, OS keychain access, or live database drivers.

## Acceptance Criteria
- [ ] `CellValue` round-trips 64-bit integers (`"9007199254740993"` > `Number.MAX_SAFE_INTEGER`) and high-precision decimals (`"12345678901234567890.000000123456"`) with zero precision loss between Rust and TypeScript.
- [ ] ESLint rejects any `@tauri-apps/*` import outside `src/lib/tauri.ts`.
- [ ] `src/lib/tauri.ts` works seamlessly in both Tauri runtime and browser/Vitest fallback mode.

## Verification & Tests
- Rust unit tests verifying `serde_json` serialization/deserialization of every `CellValue` variant, `RiftError`, and `ConnectionProfile`.
- Vitest tests for `src/lib/cellFormat.ts` and `src/lib/tauri.ts` fallback behavior, plus ESLint check confirming `no-restricted-imports` enforcement.
