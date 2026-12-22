# BRANDING.md — RiftDB Brand & Visual Identity

## 1. Product Identity & Sibling Relationship

- **Product Name:** RiftDB
- **Bundle Identifier:** `com.riftdb.app`
- **Category:** Local-first, zero-bloat, cross-platform desktop database client (PostgreSQL, MySQL, MariaDB, Redis, MongoDB).
- **Sibling Relationship:** RiftDB is the database counterpart to **RiftQL** (API client, Violet `#8B5CF6` / `#7C3AED`) and **RiftMX** (email client, Electric Blue `#3B82F6` / `#2563EB`). All three share the same core engineering DNA:
  - Native desktop speed without Electron overhead (Tauri v2 + Rust).
  - Local-first persistence with strict credential isolation.
  - *"Quiet Chrome, Loud Data"* — disciplined restraint inspired by Linear, Raycast, and Vercel.
  - Keyboard-first IDE ergonomics and identical dark/light slate foundations so users switching between RiftQL, RiftMX, and RiftDB feel immediately at home while distinguishing each app at a glance.

---

## 2. Logo & App Icon Specification

### Concept: "The Stratified Database Rift"
The RiftDB monogram mirrors RiftQL's and RiftMX's edge-to-edge clipped architectural tile: three tiered dark slate planes (`#18181B`, `#202024`, `#27272A`) fractured cleanly by two curved **Electric Cyan** rift beams evoking stacked database cylinder strata.

- **Grid & Proportions:** `512×512` canonical SVG (`48,48,416,416 rx="96"` clipped squircle tile with `4px` `#27272A` rim, aligning horizontally with RiftMX's `y=138` rift line; scales cleanly from `16×16` taskbar/favicon to `512×512` app icon).
- **Primary Dark Accent:** `#22D3EE` (Electric Cyan, gradient `#67E8F9 → #22D3EE → #0891B2`).
- **Primary Light Accent:** `#0891B2` (Deep Cyan).
- **Icon Assets:** `public/riftdb.svg`, `website/public/favicon.svg`, `website/src/assets/riftdb-logo.svg`, and `src-tauri/icons/{32x32.png,64x64.png,128x128.png,128x128@2x.png,icon.png,icon.ico,icon.icns,Square*Logo.png,StoreLogo.png}`.

### Reference SVG Geometry
```svg
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512" width="512" height="512" fill="none">
  <defs>
    <linearGradient id="riftDbGlow" x1="64" y1="138" x2="448" y2="350" gradientUnits="userSpaceOnUse">
      <stop offset="0%" stop-color="#67E8F9" />
      <stop offset="50%" stop-color="#22D3EE" />
      <stop offset="100%" stop-color="#0891B2" />
    </linearGradient>
    <clipPath id="roundedSquare">
      <rect x="48" y="48" width="416" height="416" rx="96" />
    </clipPath>
  </defs>
  <rect x="48" y="48" width="416" height="416" rx="96" fill="#09090B" />
  <g clip-path="url(#roundedSquare)">
    <!-- Upper slate cap stratum -->
    <path d="M48 48 H464 V142 Q256 208 48 142 Z" fill="#18181B" />
    <!-- Middle slate storage stratum -->
    <path d="M48 190 Q256 256 464 190 V268 Q256 334 48 268 Z" fill="#202024" />
    <!-- Lower slate base stratum -->
    <path d="M48 316 Q256 382 464 316 V464 H48 Z" fill="#27272A" />
    <!-- Upper Electric Cyan database rift beam -->
    <path d="M48 138 Q256 204 464 138 V192 Q256 258 48 192 Z" fill="url(#riftDbGlow)" />
    <!-- Lower Electric Cyan database rift beam -->
    <path d="M48 264 Q256 330 464 264 V318 Q256 384 48 318 Z" fill="url(#riftDbGlow)" />
  </g>
  <rect x="49" y="49" width="414" height="414" rx="95" stroke="#27272A" stroke-width="4" />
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
