# BRANDING.md — RiftDB Brand & Visual Identity

## 1. Product Identity & Sibling Relationship

- **Product Name:** RiftDB
- **Bundle Identifier:** `com.riftdb.app`
- **Category:** Local-first, zero-bloat, cross-platform desktop database client (PostgreSQL, MySQL, MariaDB, Redis, MongoDB).
- **Sibling Relationship:** RiftDB is the database counterpart to **RiftQL** (API client). Both products share the same core engineering DNA:
  - Native desktop speed without Electron overhead (Tauri v2 + Rust).
  - Local-first persistence with strict credential isolation.
  - *"Quiet Chrome, Loud Data"* — disciplined restraint inspired by Linear, Raycast, and Vercel.
  - Keyboard-first IDE ergonomics and identical dark/light slate foundations so users switching between RiftQL and RiftDB feel immediately at home while distinguishing each app at a glance.

---

## 2. Logo & App Icon Specification

### Concept: "The Split Strata Monogram"
The RiftDB mark pairs two crisp, offset slate geometric plates (evoking structured data strata / database tables) separated by a sharp diagonal fracture ("the rift") illuminated by the brand's **Electric Cyan** accent.

- **Grid & Proportions:** `32x32` viewBox (scales cleanly to `16px`, `32px`, `128px`, `256px`, `512px`, `1024px`).
- **Stroke / Corner Discipline:** `2px` minimum gap across the rift so the silhouette never collapses at `16px` taskbar/favicon sizes. Outer rounded square container (`rx="7"`) for app icon targets; unboxed mark for inline top-bar/about placement.
- **Variants:**
  - **Primary App Icon (Dark):** `#121316` rounded square plate, `#27272A` 1px rim, `#F4F4F5` / `#A1A1AA` strata geometry, `#22D3EE` rift line.
  - **Primary App Icon (Light):** `#FFFFFF` / `#F4F4F5` strata geometry, `#0891B2` rift line.
  - **Monochrome Template (macOS / Linux tray):** Pure single-color vector silhouette (`currentColor`) with negative-space rift cutout.

### Reference SVG Geometry
```svg
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32" fill="none">
  <rect x="2" y="2" width="28" height="28" rx="7" fill="#121316" stroke="#27272A" stroke-width="1.25"/>
  <!-- Upper-left data stratum -->
  <path d="M8 9.5C8 8.67 8.67 8 9.5 8H20.5L15.2 14.5H8V9.5Z" fill="#F4F4F5"/>
  <path d="M8 16.5H13.6L11.2 19.5H8V16.5Z" fill="#A1A1AA"/>
  <!-- Lower-right data stratum -->
  <path d="M18.4 14.5L24 14.5V22.5C24 23.33 23.33 24 22.5 24H12.5L18.4 14.5Z" fill="#F4F4F5"/>
  <!-- Electric Cyan Rift Fracture -->
  <path d="M21.5 7.5L10.5 24.5" stroke="#22D3EE" stroke-width="2" stroke-linecap="round"/>
</svg>
```

---

## 3. Color System (Dark-First with Full Light Parity)

RiftDB differentiates itself from RiftQL through its **Electric Cyan / Teal** primary accent while preserving the cold slate neutral foundation across both themes.

### Primary Brand Accent
| Token | Dark Mode | Light Mode | Usage |
| :--- | :--- | :--- | :--- |
| `--accent` | `#22D3EE` | `#0891B2` | Active tab indicator, focus rings, primary action buttons, active toggles |
| `--accent-hover` | `#06B6D4` | `#0E7490` | Primary hover states |
| `--accent-soft` | `rgba(34, 211, 238, 0.12)` | `rgba(8, 145, 178, 0.10)` | Active tree selection, subtle highlight pills |
| `--accent-fg` | `#09090B` | `#FFFFFF` | Text/icon on solid `--accent` buttons |

### Neutral Surfaces, Borders & Text
| Token | Dark Mode | Light Mode | Usage |
| :--- | :--- | :--- | :--- |
| `--bg-base` | `#09090B` | `#FAFAFA` | Window chrome, sidebar backdrop, status bar |
| `--bg-surface` | `#121316` | `#FFFFFF` | Editor pane, data grid surface, cards |
| `--bg-elevated` | `#18191D` | `#F4F4F5` | Modals, popovers, command palette, hover rows |
| `--border-subtle` | `#27272A` | `#E4E4E7` | `1px` panel dividers, grid lines, inputs |
| `--border-strong` | `#3F3F46` | `#D4D4D8` | Focused borders, resize handles, button outlines |
| `--text-primary` | `#F4F4F5` | `#09090B` | Primary headings, active tabs, cell values |
| `--text-secondary` | `#A1A1AA` | `#52525B` | Labels, column headers, secondary metadata |
| `--text-muted` | `#71717A` | `#71717A` | `NULL` badges, placeholders, disabled hints |

### Desaturated Semantic Palette
| Role | Dark Mode | Light Mode | Usage |
| :--- | :--- | :--- | :--- |
| `--status-success` | `#34D399` | `#059669` | Connected state, commit success, staged inserts |
| `--status-warning` | `#FBBF24` | `#D97706` | Staged cell edits, truncated results, `Staging` badge |
| `--status-info` | `#60A5FA` | `#2563EB` | Informational notices, active query badges |
| `--status-danger` | `#F87171` | `#DC2626` | Errors, staged row deletes, `Prod` badge, destructive guard |
| `--status-alt` | `#E879F9` | `#C026D3` | Special type markers, secondary engine distinction |

### Engine Signature Colors & Monograms
Used exclusively as compact `8px` dots, `1px` badges, or `2-letter` monograms in the sidebar, connection modal, and tab strip — never as large background fills:

| Engine | Short Code | Color (Dark) | Color (Light) |
| :--- | :--- | :--- | :--- |
| **PostgreSQL** | `PG` | `#60A5FA` (Blue) | `#2563EB` |
| **MySQL** | `MY` | `#FBBF24` (Amber) | `#D97706` |
| **MariaDB** | `MA` | `#E879F9` (Magenta) | `#C026D3` |
| **MongoDB** | `MG` | `#34D399` (Emerald) | `#059669` |
| **Redis** | `RD` | `#F87171` (Coral Red) | `#DC2626` |

### Environment Safety Indicators
Displayed as a compact pill and a crisp `2px` top accent line on active session tabs connected to sensitive environments:

| Environment | Color (Dark / Light) | Behavior |
| :--- | :--- | :--- |
| `Local` | `#71717A` / `#71717A` | No extra friction |
| `Dev` | `#34D399` / `#059669` | Standard workflow |
| `Staging` | `#FBBF24` / `#D97706` | Destructive statement confirmation modal |
| `Prod` | `#F87171` / `#DC2626` | Destructive statement confirmation + explicit target verification |

---

## 4. Typography & Product Voice

### Bundled Local Fonts (Zero Remote Requests)
- **UI Font:** `@fontsource-variable/inter` — Clean geometric sans-serif for navigation, labels, dialogs, and controls.
- **Code & Data Font:** `@fontsource-variable/jetbrains-mono` — Monospace variable font for SQL/MQL/Redis editors, DataGrid cells, JSON trees, DDL previews, UUIDs, timestamps, and numeric metrics (`tabular-nums`).

### UI Copy & Voice Guidelines
- **Language:** English across the entire UI (standard developer tooling convention).
- **Tone:** Direct, factual, unhurried, and free of filler or exclamation marks.
- **Labeling:**
  - Prefer explicit verbs: `Run Query`, `Run Selection`, `Cancel`, `Test Connection`, `Review 3 Changes`, `Commit Transaction`, `Discard All`.
  - Keep error messages actionable and sanitized (never expose credentials, connection strings with passwords, or raw internal stack traces to toasts).
  - Always include units and context in telemetry: `1,240 rows · 18 ms`, `Truncated at 10,000 rows`, `SSH + TLS`.
