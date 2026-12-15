export type ShortcutActionId =
  | "palette.open"
  | "query.run"
  | "query.runSelection"
  | "query.cancel"
  | "query.format"
  | "query.save"
  | "tab.new"
  | "tab.close"
  | "tab.next"
  | "tab.prev"
  | "sidebar.toggle"
  | "sidebar.filter"
  | "staging.review"
  | "settings.open";

export interface ShortcutDefinition {
  id: ShortcutActionId;
  label: string;
  category: "Navigation" | "Query" | "Tabs" | "Workspace";
  defaultChord: string;
  scope: string;
}

export const SHORTCUT_DEFINITIONS: readonly ShortcutDefinition[] = [
  {
    id: "palette.open",
    label: "Open Command Palette",
    category: "Navigation",
    defaultChord: "Mod+K",
    scope: "Global",
  },
  {
    id: "query.run",
    label: "Run Query",
    category: "Query",
    defaultChord: "Mod+Enter",
    scope: "Editor",
  },
  {
    id: "query.runSelection",
    label: "Run Selection",
    category: "Query",
    defaultChord: "Mod+Shift+Enter",
    scope: "Editor",
  },
  {
    id: "query.cancel",
    label: "Cancel Query / Close Drawer",
    category: "Query",
    defaultChord: "Escape",
    scope: "Active execution",
  },
  {
    id: "query.format",
    label: "Format Query",
    category: "Query",
    defaultChord: "Mod+Shift+F",
    scope: "Editor",
  },
  {
    id: "query.save",
    label: "Save Query",
    category: "Query",
    defaultChord: "Mod+S",
    scope: "Editor",
  },
  {
    id: "tab.new",
    label: "New Query Tab",
    category: "Tabs",
    defaultChord: "Mod+T",
    scope: "Global",
  },
  {
    id: "tab.close",
    label: "Close Active Tab",
    category: "Tabs",
    defaultChord: "Mod+W",
    scope: "Global",
  },
  {
    id: "tab.next",
    label: "Next Tab",
    category: "Tabs",
    defaultChord: "Mod+Tab",
    scope: "Global",
  },
  {
    id: "tab.prev",
    label: "Previous Tab",
    category: "Tabs",
    defaultChord: "Mod+Shift+Tab",
    scope: "Global",
  },
  {
    id: "sidebar.toggle",
    label: "Toggle Sidebar",
    category: "Navigation",
    defaultChord: "Mod+B",
    scope: "Global",
  },
  {
    id: "sidebar.filter",
    label: "Focus Sidebar Filter",
    category: "Navigation",
    defaultChord: "Mod+P",
    scope: "Global",
  },
  {
    id: "staging.review",
    label: "Review Staged Changes",
    category: "Workspace",
    defaultChord: "Mod+Shift+S",
    scope: "Active tab",
  },
  {
    id: "settings.open",
    label: "Open Settings",
    category: "Workspace",
    defaultChord: "Mod+,",
    scope: "Global",
  },
] as const;

export function isMacPlatform(): boolean {
  if (typeof navigator === "undefined") {
    return false;
  }
  return /mac|iphone|ipad|ipod/i.test(navigator.platform || navigator.userAgent);
}

export function getDefaultShortcutMap(): Record<ShortcutActionId, string> {
  const map = {} as Record<ShortcutActionId, string>;
  for (const def of SHORTCUT_DEFINITIONS) {
    map[def.id] = def.defaultChord;
  }
  return map;
}

const MODIFIER_KEYS = new Set(["Control", "Meta", "Shift", "Alt"]);

function normalizeKeyName(key: string): string {
  if (key === " ") return "Space";
  if (key === "Esc") return "Escape";
  if (key.length === 1) {
    return key.toUpperCase();
  }
  return key;
}

export function formatShortcutForDisplay(
  chord: string | undefined,
  isMac = isMacPlatform(),
): string {
  if (!chord) return "";
  const parts = chord.split("+").filter(Boolean);
  if (isMac) {
    return parts
      .map((part) => {
        switch (part) {
          case "Mod":
            return "⌘";
          case "Ctrl":
            return "⌃";
          case "Alt":
            return "⌥";
          case "Shift":
            return "⇧";
          case "Enter":
            return "↵";
          case "Escape":
            return "Esc";
          default:
            return part;
        }
      })
      .join("");
  }

  return parts
    .map((part) => {
      switch (part) {
        case "Mod":
          return "Ctrl";
        case "Escape":
          return "Esc";
        default:
          return part;
      }
    })
    .join("+");
}

export interface KeyboardEventLike {
  key: string;
  ctrlKey: boolean;
  metaKey: boolean;
  shiftKey: boolean;
  altKey: boolean;
}

export function eventToChord(
  event: KeyboardEventLike,
  isMac = isMacPlatform(),
): string | null {
  if (MODIFIER_KEYS.has(event.key)) {
    return null;
  }
  const tokens: string[] = [];
  const hasMod = isMac ? event.metaKey : event.ctrlKey;
  if (hasMod) {
    tokens.push("Mod");
  }
  if (isMac && event.ctrlKey) {
    tokens.push("Ctrl");
  }
  if (!isMac && event.metaKey) {
    tokens.push("Meta");
  }
  if (event.altKey) {
    tokens.push("Alt");
  }
  if (event.shiftKey) {
    tokens.push("Shift");
  }
  tokens.push(normalizeKeyName(event.key));
  return tokens.join("+");
}

export function matchesChord(
  event: KeyboardEventLike,
  chord: string,
  isMac = isMacPlatform(),
): boolean {
  const actual = eventToChord(event, isMac);
  if (!actual) return false;
  return actual.toLowerCase() === chord.toLowerCase();
}

export function findShortcutConflict(
  bindings: Record<ShortcutActionId, string>,
  targetActionId: ShortcutActionId,
  candidateChord: string,
): ShortcutDefinition | null {
  const normalized = candidateChord.trim().toLowerCase();
  for (const def of SHORTCUT_DEFINITIONS) {
    if (def.id === targetActionId) continue;
    if (bindings[def.id].toLowerCase() === normalized) {
      return def;
    }
  }
  return null;
}
