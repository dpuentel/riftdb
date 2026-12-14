| Field | Value |
| :--- | :--- |
| **ID** | V2-02 |
| **Phase** | Backlog v2 (Post-MVP) |
| **Status** | `backlog-v2` |
| **Priority** | P2 |
| **Dependencies** | T009, T010, T015 |
| **Area** | Both |

# V2-02 — Visual `EXPLAIN` / `EXPLAIN ANALYZE` Plan Viewer

## Goal
Provide an interactive execution-plan tree/flame view for PostgreSQL (`EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON)`), MySQL/MariaDB (`EXPLAIN FORMAT=JSON`), and MongoDB (`explain("executionStats")`).

## Scope & Key Technical Details
- Parse engine JSON explain output in Rust into a unified `ExplainPlanNode` tree (cost, actual time `ms`, rows estimated vs actual, scan type, filter/index used, buffers).
- Render interactive collapsible node tree + hotspot highlight for sequential scans, high row-estimate skew, and slow stages.
- Ensure `EXPLAIN ANALYZE` on mutating queries respects `Read-Only` and `Staging`/`Prod` guardrails (offering rollback-wrapped dry run or non-`ANALYZE` `EXPLAIN` by default).

## Out of Scope
- Automated index recommendation AI/heuristics beyond highlighting sequential scans and cost hotspots.

## Acceptance Criteria
- [ ] One-click `Explain` action renders visual node metrics (`tabular-nums`) for PG, MySQL/MariaDB, and MongoDB.
- [ ] `Read-Only` connections block `EXPLAIN ANALYZE` on write statements.

## Verification & Tests
- Offline Rust parser tests with captured `EXPLAIN FORMAT=JSON` fixtures from PG, MySQL, MariaDB, and MongoDB, plus Vitest tree rendering tests.
