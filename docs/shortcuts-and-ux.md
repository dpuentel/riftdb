# Keyboard Shortcuts, Themes & IDE UX

RiftDB is designed around a **keyboard-first**, dense IDE layout inspired by Linear, Raycast, and Vercel.

## Default Shortcuts

All shortcuts are customizable in **Settings -> Shortcuts** (`Cmd/Ctrl+,`) and stay automatically synchronized with tooltips and the **Command Palette** (`Cmd/Ctrl+K`):

| Action | Default Shortcut |
| :--- | :--- |
| Open Command Palette | `Cmd/Ctrl + K` |
| Execute Query | `Cmd/Ctrl + Enter` |
| New Query Tab | `Cmd/Ctrl + T` |
| Close Active Tab | `Cmd/Ctrl + W` |
| Toggle Sidebar | `Cmd/Ctrl + B` |
| Focus Sidebar Filter | `Cmd/Ctrl + P` |
| Open Settings | `Cmd/Ctrl + ,` |
| Review Staged Changes | `Cmd/Ctrl + Shift + S` |

Press **Escape** while recording a new binding to cancel. RiftDB detects conflicting bindings and warns you via a non-blocking toast before overwriting another action.

## Appearance & Typography Scaling

Configure visual ergonomics under **Settings -> Appearance**:

- **Theme Modes:** `Dark` (base `#09090B`, Electric Cyan `#22D3EE` accent), `Light` (base `#FAFAFA`, `#0891B2` accent), or `System` following your OS preference live.
- **UI Font Size (`13–22px`, default `16px`):** Scales layout typography (`--ui-font-size`) proportionally using `rem` units while keeping bundled `@fontsource-variable/inter` crisp without network calls.
- **Code & Grid Font Size (`11–22px`, default `13px`):** Controls the CodeMirror 6 query editor, DataGrid cells, Redis inspectors, and JSON trees (`--code-font-size`) using `@fontsource-variable/jetbrains-mono`.

## Native Desktop Hygiene

- Modals remember their resized width and height per dialog (`ResizableDialog`).
- Feedback uses non-blocking Sonner-style toasts and Radix dialogs — never native `alert`/`confirm`/`prompt` popups or duplicate HTML `title` tooltips.
- Under **Settings -> Updates**, check GitHub Releases manually or toggle startup checks; signed builds support automatic one-click download and install on Windows, macOS, and Linux AppImage.
