| Field | Value |
| :--- | :--- |
| **ID** | T001 |
| **Phase** | Phase 0 — Foundation & Documentation |
| **Status** | `done` |
| **Priority** | P0 |
| **Dependencies** | — |
| **Area** | Docs |

# T001 — Foundation Docs (`BRANDING.md`, `DESIGN.md`, `AGENTS.md`) & Ticket Board

## Goal
Establish RiftDB's architectural rules, brand identity, design system specification, and incremental ticket roadmap before initializing any application code.

## Scope & Key Technical Details
- Author `BRANDING.md` defining `com.riftdb.app`, sibling relationship to RiftQL, split-strata SVG monogram, Electric Cyan primary accent (`#22D3EE` / `#0891B2`), desaturated semantic & engine palettes, environment safety indicators, bundled font policy, and English UI voice.
- Author `DESIGN.md` defining *"Quiet Chrome, Loud Data"*, CSS variables with dynamic `--ui-font-size` / `--code-font-size` `rem` scaling, `tabular-nums`, compact `h-7` density, Radix-only tooltips (no native `title`), Sonner-style toasts (no `window.alert/confirm/prompt`), `ResizableDialog`, `dragDropEnabled: false`, IDE layout, staging/preview flow, destructive guard modal, and central shortcut table.
- Author `AGENTS.md` codifying the non-negotiable engineering invariants (single IPC bridge `src/lib/tauri.ts`, zero plaintext secrets, lossless `CellValue`, pure-Rust `rustls`/`russh` networking, `sqlparser` safety guard, `SCAN`-only Redis discovery, offline unit tests, and verification commands).
- Create `tickets/README.md` and individual tickets `T001`–`T020` (MVP) plus `V2-01`–`V2-04` (Backlog v2).

## Out of Scope
- Creating `package.json`, `src/`, `src-tauri/`, or `docker-compose.dev.yml`.

## Acceptance Criteria
- [x] `BRANDING.md`, `DESIGN.md`, and `AGENTS.md` exist at repository root and align on all architecture and UX decisions.
- [x] `tickets/README.md` links cleanly to all 20 MVP tickets and 4 v2 tickets.
- [x] Every ticket defines Goal, Scope, Out of Scope, Acceptance Criteria, and Verification & Tests.
- [x] Zero source code or scaffolding files created in this ticket.

## Verification & Tests
- Verify file tree contains exactly the 28 expected markdown files and all relative markdown links in `tickets/README.md` resolve to existing files.
