| Field | Value |
| :--- | :--- |
| **ID** | T017 |
| **Phase** | Phase 4 — NoSQL Engines (MongoDB & Redis) |
| **Status** | `done` |
| **Priority** | P0 |
| **Dependencies** | T008 |
| **Area** | Rust |

# T017 — Redis Driver (`redis` async), `SCAN` Prefix Navigation & Typed Key Inspector

## Goal
Implement the Redis `EngineDriver` using async `redis` (with `rustls` / SSH tunnel support), safe `SCAN`-based key discovery (never `KEYS *`), typed key inspection (`String`, `Hash`, `List`, `Set`, `ZSet`, `Stream` + TTL/memory), and command execution with safety classification.

## Scope & Key Technical Details
- **Driver (`src-tauri/src/drivers/redis.rs`):**
  - Supports standalone Redis (logical DBs `db0`..`db15`), password / ACL username+password (`SecretString`), and `rustls` TLS (`rediss://`).
  - **Safe Key Discovery (`SCAN`):**
    - Iterates with `SCAN <cursor> MATCH <pattern> COUNT <batch>` (bounded cursor pagination) and builds a hierarchical prefix tree grouped by configurable delimiter (`:` default). **Strictly forbids `KEYS *`.**
  - **Typed Key Inspector:**
    - Fetches key type (`TYPE`), `PTTL`, encoding/memory (`MEMORY USAGE` with graceful fallback if disabled), and value payload paginated/bounded by type (`GET`, `HSCAN`, `LRANGE`, `SSCAN`, `ZSCAN`, `XRANGE`).
  - **Command Parser & Safety Classifier:**
    - Tokenizes Redis CLI lines (supporting single/double quotes and escapes).
    - Classifies commands against a curated command table (`ReadOnly`: `GET`, `MGET`, `HGETALL`, `LRANGE`, `ZRANGE`, `SCAN`, `TTL`, `INFO`, `PING`; `Write`: `SET`, `HSET`, `LPUSH`, `ZADD`, `EXPIRE`, `DEL`; `Destructive`: `FLUSHDB`, `FLUSHALL`, `SWAPDB`, `CONFIG SET`, `SHUTDOWN`, `SCRIPT FLUSH`).
    - Rejects `Write`/`Destructive` on `ReadOnly` connections and triggers `NeedsDestructiveConfirmation` on `Staging`/`Prod`.

## Out of Scope
- Redis Cluster slot-redirect UI / Pub-Sub live streaming tab (can be evaluated post-MVP).
- Frontend prefix tree and typed editor UI (T018).

## Acceptance Criteria
- [x] Key browsing uses `SCAN` exclusively (verifiable via code search and unit tests).
- [x] All 6 core Redis types (`String`, `Hash`, `List`, `Set`, `ZSet`, `Stream`) decode cleanly into structured inspector payloads with TTL and size metadata.
- [x] Command tokenizer and safety classifier accurately block mutating commands in `Read-Only` mode and guard `FLUSHDB`/`FLUSHALL` on `Staging`/`Prod`.

## Verification & Tests
- Offline Rust unit tests for: prefix tree builder from flat key lists, Redis command tokenizer (quoted strings, escaped quotes), command safety classification (`ReadOnly` vs `Write` vs `Destructive`), and RESP value formatting.
- Marked `#[ignore]` integration tests against `docker-compose.dev.yml` Redis container (wired in T019).
