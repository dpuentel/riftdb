import { beforeEach, describe, expect, it } from "vitest";
import { __resetMockBackend, getPreferences } from "@/lib/tauri";
import { getDefaultShortcutMap } from "@/lib/shortcuts";
import { useSettingsStore } from "./settingsStore";

describe("settingsStore", () => {
  beforeEach(() => {
    __resetMockBackend();
    useSettingsStore.setState({
      theme: "dark",
      resolvedTheme: "dark",
      uiFontSize: 16,
      codeFontSize: 13,
      defaultExplorerLimit: 500,
      defaultEditorLimit: 10000,
      sidebarVisible: true,
      sidebarWidth: 260,
      editorSplitRatio: 0.42,
      shortcuts: getDefaultShortcutMap(),
      modalSizes: {},
      hydrated: false,
    });
  });

  it("toggles themes and updates DOM data-theme and font CSS variables", () => {
    const store = useSettingsStore.getState();
    store.toggleTheme();
    expect(useSettingsStore.getState().resolvedTheme).toBe("light");
    expect(document.documentElement.dataset.theme).toBe("light");

    store.setUiFontSize(15);
    store.setCodeFontSize(17);
    expect(document.documentElement.style.getPropertyValue("--ui-font-size")).toBe(
      "15px",
    );
    expect(
      document.documentElement.style.getPropertyValue("--code-font-size"),
    ).toBe("17px");

    // Clamps out-of-range values
    store.setUiFontSize(99);
    expect(useSettingsStore.getState().uiFontSize).toBe(22);

    // Mirrors startup no-FOUC preferences in localStorage
    expect(localStorage.getItem("riftdb-theme")).toBe("light");
    expect(localStorage.getItem("riftdb-ui-font-size")).toBe("22");
    expect(localStorage.getItem("riftdb-code-font-size")).toBe("17");
  });

  it("persists shortcut remaps and modal sizes via tauri preferences", async () => {
    useSettingsStore.getState().setShortcut("palette.open", "Mod+Shift+P");
    useSettingsStore
      .getState()
      .setModalSize("settings-modal", { width: 720, height: 540 });

    await new Promise((r) => setTimeout(r, 10));
    const prefs = await getPreferences();
    expect((prefs["shortcuts.bindings"] as Record<string, string>)["palette.open"]).toBe(
      "Mod+Shift+P",
    );
    expect((prefs["layout.modal_sizes"] as Record<string, { width: number; height: number }>)["settings-modal"]).toEqual({
      width: 720,
      height: 540,
    });

    useSettingsStore.setState({ modalSizes: {}, shortcuts: getDefaultShortcutMap() });
    await useSettingsStore.getState().hydrateSettings();
    expect(useSettingsStore.getState().shortcuts["palette.open"]).toBe(
      "Mod+Shift+P",
    );
    expect(useSettingsStore.getState().modalSizes["settings-modal"]).toEqual({
      width: 720,
      height: 540,
    });
  });
});
