| Field | Value |
| :--- | :--- |
| **ID** | T006 |
| **Phase** | Phase 1 — Core Desktop Shell, Persistence & Security |
| **Status** | `done` |
| **Priority** | P0 |
| **Dependencies** | T003 |
| **Area** | Frontend |

# T006 — IDE Shell, Design System, Shortcuts & Command Palette

## Goal
Implement the *"Quiet Chrome, Loud Data"* design system in `src/index.css` and build the complete desktop IDE shell: TopBar + multi-session TabStrip, Resizable Sidebar, Split Workspace, StatusBar, Settings Modal, `ResizableDialog`, Sonner-style Toasts, Shortcut Registry, and `Ctrl/Cmd+K` Command Palette.

## Scope & Key Technical Details
- **Design Tokens (`src/index.css`):**
  - Implement all Dark (`#09090B`) and Light (`#FAFAFA`) CSS variables, Electric Cyan accent (`#22D3EE` / `#0891B2`), desaturated semantic & engine colors, environment stripe tokens, `--ui-font-size` and `--code-font-size` dynamic `rem` scaling, and `tabular-nums` utilities.
- **UI Primitives (`src/components/ui/`):**
  - Compact `h-7` / `text-xs` Radix-backed `Button`, `Input`, `Select`, `Tooltip` (never native `title` attribute; reads live keybinding from `src/lib/shortcuts.ts`), `ResizableDialog` (persisting width/height per `modalId`), and `ToastContainer` (Sonner-style bottom-right stack).
- **Shortcuts & Command Palette (`src/lib/shortcuts.ts`, `src/components/modals/CommandPalette.tsx`):**
  - Central action registry with conflict detection and user-customizable bindings saved via `src/lib/tauri.ts`.
  - Fuzzy-searchable `Ctrl/Cmd+K` Command Palette listing actions, open tabs, connections, and saved queries.
- **IDE Shell (`src/components/layout/`, `src/stores/`):**
  - `TopBar`: Workspace switcher, draggable/reorderable `TabStrip` (with engine dot, environment top stripe, dirty/staged marker, close button), theme toggle, settings trigger.
  - `Sidebar`: resizable (`220px`–`480px`), filterable tree skeleton for Connections / Saved Queries / History.
  - `SplitPane`: resizable horizontal/vertical dividers with persisted ratios.
  - `StatusBar`: connection/TLS/SSH pill, environment badge, Read-Only indicator, staged counter, font scale indicator.
  - `SettingsModal`: Theme (`Dark`/`Light`/`System`), `--ui-font-size`, `--code-font-size`, default explorer/editor row limits, shortcut remapper.

## Out of Scope
- Real CodeMirror 6 query execution, DataGrid cell virtualization, and Connection creation form (covered in T007, T011, T013).

## Acceptance Criteria
- [x] Dark and Light themes render with full contrast parity and zero hardcoded hex colors outside `src/index.css` token definitions.
- [x] Changing `--ui-font-size` and `--code-font-size` scales the interface cleanly without overflowing `h-7` controls.
- [x] Zero native `title` attributes and zero `window.alert`/`confirm`/`prompt` calls in `src/`.
- [x] Customizing a shortcut updates both Command Palette hints and Radix Tooltip labels immediately.
- [x] `ResizableDialog` persists resized dimensions across reopen cycles.

## Verification & Tests
- Vitest + Testing Library tests for: theme switching, font-size CSS variable updates, shortcut customization syncing to tooltips, `CommandPalette` keyboard navigation (`Ctrl/Cmd+K`), `ToastContainer` rendering, and `TabStrip` open/close/reorder state.
