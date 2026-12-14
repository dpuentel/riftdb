| Field | Value |
| :--- | :--- |
| **ID** | T018 |
| **Phase** | Phase 4 — NoSQL Engines (MongoDB & Redis) |
| **Status** | `done` |
| **Priority** | P1 |
| **Dependencies** | T013, T017 |
| **Area** | Both |

# T018 — Redis UX: Prefix Tree Browser, Typed Key Editor, Staging & Command Console

## Goal
Build the Redis frontend experience: delimiter-grouped prefix tree browser with incremental `Load More (SCAN)`, typed key inspector/editor with staged Redis command preview, and a CodeMirror-powered Redis command console with command autocomplete.

## Scope & Key Technical Details
- **Prefix Tree in Sidebar (`src/components/sidebar/RedisKeyTree.tsx`):**
  - Groups keys by delimiter (`:` default), shows key counts per prefix branch, allows pattern filter (`user:*`) and cursor-based `Scan More` button, plus DB selector (`db0`..`db15`).
- **Typed Key Inspector & Editor (`src/components/results/RedisInspector.tsx`):**
  - Header bar: key name, type badge (`STRING`, `HASH`, `LIST`, `SET`, `ZSET`, `STREAM`), live `TTL` badge with inline TTL editor (`EXPIRE` / `PERSIST`), and `Delete Key` action.
  - Per-type views:
    - `STRING`: text / pretty JSON / hex toggle.
    - `HASH`: field/value grid with add/edit/remove field.
    - `LIST`: index/value grid with push/set/remove.
    - `SET` / `ZSET`: member (and score) grid with add/update/remove.
    - `STREAM`: entry ID + field/value inspector (read-only + XADD/XDEL staged option).
- **Staging & Console:**
  - Edits to key values, fields, or TTL stage exact Redis commands (`SET`, `HSET`, `HDEL`, `ZADD`, `EXPIRE`, `DEL`) into `StagingDrawer` for review and execution.
  - Redis Console mode in `QueryEditor` with command/flag autocomplete (`GET`, `SET`, `HSCAN`, `ZRANGE`, etc.) and formatted RESP output viewer.

## Out of Scope
- Pub/Sub real-time stream monitor.

## Acceptance Criteria
- [x] Prefix tree renders hierarchical folders from flat `SCAN` keys without blocking UI.
- [x] Users can inspect and stage edits to `String`, `Hash`, `List`, `Set`, `ZSet`, and `TTL` and preview exact Redis commands in `StagingDrawer` before running them.
- [x] Redis Console autocompletes commands and respects `Read-Only` and `DestructiveGuardModal`.

## Verification & Tests
- Vitest + Testing Library tests for: prefix tree grouping algorithm, `RedisInspector` rendering across all 6 data types, TTL formatting (`No expiry` vs `tabular-nums` seconds), Redis command autocomplete, and staging command preview generation.
