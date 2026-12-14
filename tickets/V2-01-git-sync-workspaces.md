| Field | Value |
| :--- | :--- |
| **ID** | V2-01 |
| **Phase** | Backlog v2 (Post-MVP) |
| **Status** | `backlog-v2` |
| **Priority** | P2 |
| **Dependencies** | T014 |
| **Area** | Both |

# V2-01 — Bidirectional Folder-Based Git Sync (Secret-Free)

## Goal
Allow workspaces to bind to a local folder synced with Git (mirroring RiftQL's Git Sync model) using deterministic, diff-friendly JSON/SQL files with strict zero-secret guarantees.

## Scope & Key Technical Details
- Map workspace folders, connection definitions (without `secret_ref` or credentials), and saved queries (`.sql`/`.mql`/`.redis` + metadata sidecar) to clean, stably sorted files in a user-chosen directory.
- File watcher + 3-way conflict detection when `git pull` updates files externally, syncing cleanly with local SQLite cache.
- Optional in-app `git status` / commit / pull / push helper or external Git CLI workflow compatibility.

## Out of Scope
- Syncing query execution history or credentials.

## Acceptance Criteria
- [ ] Workspace changes write deterministic, diff-friendly files with zero secrets.
- [ ] External edits (`git pull`) reload connections and saved queries safely without crashing open tabs.

## Verification & Tests
- Offline round-trip sync and conflict resolution tests on temp directories.
