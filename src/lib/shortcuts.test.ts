import { describe, expect, it } from "vitest";
import {
  eventToChord,
  findShortcutConflict,
  formatShortcutForDisplay,
  getDefaultShortcutMap,
  matchesChord,
} from "./shortcuts";

describe("shortcuts registry", () => {
  it("formats chords appropriately for Windows/Linux and macOS", () => {
    expect(formatShortcutForDisplay("Mod+K", false)).toBe("Ctrl+K");
    expect(formatShortcutForDisplay("Mod+K", true)).toBe("⌘K");
    expect(formatShortcutForDisplay("Mod+Shift+F", false)).toBe("Ctrl+Shift+F");
    expect(formatShortcutForDisplay("Mod+Shift+Enter", true)).toBe("⌘⇧↵");
    expect(formatShortcutForDisplay("Escape", false)).toBe("Esc");
  });

  it("extracts chords from keyboard events and matches bindings", () => {
    const winCtrlK = {
      key: "k",
      ctrlKey: true,
      metaKey: false,
      shiftKey: false,
      altKey: false,
    };
    expect(eventToChord(winCtrlK, false)).toBe("Mod+K");
    expect(matchesChord(winCtrlK, "Mod+K", false)).toBe(true);
    expect(matchesChord(winCtrlK, "Mod+Shift+K", false)).toBe(false);

    const modifierOnly = {
      key: "Control",
      ctrlKey: true,
      metaKey: false,
      shiftKey: false,
      altKey: false,
    };
    expect(eventToChord(modifierOnly, false)).toBeNull();
  });

  it("detects shortcut conflicts across actions", () => {
    const defaults = getDefaultShortcutMap();
    const conflict = findShortcutConflict(defaults, "query.format", "Mod+K");
    expect(conflict?.id).toBe("palette.open");

    expect(findShortcutConflict(defaults, "palette.open", "Mod+K")).toBeNull();
  });
});
