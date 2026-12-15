# Redis Key Browser & Typed Inspectors

RiftDB treats Redis as a first-class database engine inside the same IDE workspace rather than an external CLI tab.

## Safe Key Discovery (`SCAN`-Only)

- **Never runs `KEYS *`:** Key discovery uses non-blocking cursor `SCAN` with configurable match pattern, prefix grouping, and bounded `COUNT` so production Redis instances remain responsive.
- Switch logical databases (`db0`–`db15`), search by pattern (`session:*`, `queue:*`), and collapse shared `:` namespaces into a hierarchical prefix tree in the sidebar or Redis workspace view.

## Six Typed Value Inspectors

Selecting a key fetches its type (`string`, `hash`, `list`, `set`, `zset`, `stream`), TTL (`ms`), encoding, and memory footprint (`MEMORY USAGE` when permitted), opening a tailored inspector:

- **`string`:** Syntax-highlighted JSON or UTF-8/binary viewer with length stats and direct update support.
- **`hash`:** Field/value table with inline add, edit, and field removal.
- **`list`:** Indexed sequence browser (`LPUSH`/`RPUSH`, element inspection).
- **`set`:** Distinct member list with quick filter and add/remove staging.
- **`zset` (Sorted Set):** Member + numeric score table ordered cleanly with tabular numbers.
- **`stream`:** Entry ID (`<ms>-<seq>`) timeline displaying structured field/value maps.

## TTL Controls & Command Console

- Inspect live TTL countdowns and adjust expiry inline via `EXPIRE` / `PEXPIRE` or remove expiration with `PERSIST`.
- Run ad-hoc commands in the Redis command editor (for example `GET user:42`, `HGETALL profile:1`, `XRANGE events - + COUNT 25`).
- On **Read-Only** profiles, write commands (`SET`, `HSET`, `DEL`, `LPUSH`, `FLUSHDB`, etc.) are blocked in Rust before transmission; destructive flush/multi-key commands trigger an explicit confirmation dialog on writable profiles.
