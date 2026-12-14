| Field | Value |
| :--- | :--- |
| **ID** | V2-04 |
| **Phase** | Backlog v2 (Post-MVP) |
| **Status** | `backlog-v2` |
| **Priority** | P2 |
| **Dependencies** | T011 |
| **Area** | Both |

# V2-04 — Schema Diff Comparator & Auto-Generated ER Diagrams

## Goal
Enable side-by-side schema comparison between two SQL connections/schemas (with migration DDL preview) and interactive auto-generated Entity-Relationship (ER) diagrams from introspected foreign keys.

## Scope & Key Technical Details
- **Schema Diff:** Compare tables, columns, nullability, defaults, indexes, and foreign keys between two targets (e.g., `Dev` vs `Staging`), displaying added/removed/changed items and generating non-destructive preview DDL.
- **ER Diagram:** Lightweight SVG/Canvas layout rendered from introspected table columns & FK edges, supporting pan/zoom, search focus, and SVG/PNG export.

## Out of Scope
- Automatic execution of destructive schema migrations without explicit user review.

## Acceptance Criteria
- [ ] Schema Diff accurately flags column type, nullable, index, and FK differences between two introspected schemas.
- [ ] ER diagram renders tables and FK cardinality edges cleanly for 50+ tables without overlapping labels excessively.

## Verification & Tests
- Offline Rust diff engine tests comparing fixture schema graphs, plus Vitest tests for diff view filtering and ER edge layout.
