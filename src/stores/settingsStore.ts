import { create } from "zustand";
import {
  getDefaultShortcutMap,
  type ShortcutActionId,
} from "@/lib/shortcuts";
import { getPreferences, setPreference } from "@/lib/tauri";

export type ThemePreference = "dark" | "light" | "system";
export type ResolvedTheme = "dark" | "light";

export interface ModalDimensions {
  width: number;
  height: number;
}

export interface SettingsState {
  theme: ThemePreference;
  resolvedTheme: ResolvedTheme;
  uiFontSize: number;
  codeFontSize: number;
  defaultExplorerLimit: number;
  defaultEditorLimit: number;
  sidebarVisible: boolean;
  sidebarWidth: number;
  editorSplitRatio: number;
  shortcuts: Record<ShortcutActionId, string>;
  modalSizes: Record<string, ModalDimensions>;
  autoCheckUpdates: boolean;
  hydrated: boolean;

  hydrateSettings: () => Promise<void>;
  applyDomTokens: () => void;
  setTheme: (theme: ThemePreference) => void;
  toggleTheme: () => void;
  setUiFontSize: (size: number) => void;
  setCodeFontSize: (size: number) => void;
  setDefaultLimits: (explorerLimit: number, editorLimit: number) => void;
  toggleSidebar: () => void;
  setSidebarVisible: (visible: boolean) => void;
  setSidebarWidth: (width: number) => void;
  setEditorSplitRatio: (ratio: number) => void;
  setShortcut: (actionId: ShortcutActionId, chord: string) => void;
  resetShortcuts: () => void;
  setModalSize: (modalId: string, size: ModalDimensions) => void;
  setAutoCheckUpdates: (enabled: boolean) => void;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function resolveSystemTheme(): ResolvedTheme {
  if (typeof window !== "undefined" && typeof window.matchMedia === "function") {
    return window.matchMedia("(prefers-color-scheme: light)").matches
      ? "light"
      : "dark";
  }
  return "dark";
}

function computeResolvedTheme(pref: ThemePreference): ResolvedTheme {
  if (pref === "system") {
    return resolveSystemTheme();
  }
  return pref;
}

function persistPref(key: string, value: unknown): void {
  void setPreference(key, value).catch(() => {
    // Non-fatal in preview/offline initialization
  });
}

function applyToDocument(state: {
  theme: ThemePreference;
  resolvedTheme: ResolvedTheme;
  uiFontSize: number;
  codeFontSize: number;
}): void {
  if (typeof document !== "undefined") {
    const root = document.documentElement;
    root.dataset.theme = state.resolvedTheme;
    root.style.setProperty("--ui-font-size", `${state.uiFontSize}px`);
    root.style.setProperty("--code-font-size", `${state.codeFontSize}px`);
    const meta = document.querySelector('meta[name="color-scheme"]');
    if (meta) {
      meta.setAttribute(
        "content",
        state.theme === "system" ? "light dark" : state.resolvedTheme,
      );
    }
  }
  try {
    const storage =
      typeof window !== "undefined" ? window.localStorage : undefined;
    if (storage && typeof storage.setItem === "function") {
      storage.setItem("riftdb-theme", state.theme);
      storage.setItem("riftdb-ui-font-size", String(state.uiFontSize));
      storage.setItem("riftdb-code-font-size", String(state.codeFontSize));
    }
  } catch {
    // Ignore storage access errors in restricted environments
  }
}

let systemMediaCleanup: (() => void) | null = null;

function attachSystemMediaListener(
  pref: ThemePreference,
  onChange: (resolved: ResolvedTheme) => void,
): void {
  if (systemMediaCleanup) {
    systemMediaCleanup();
    systemMediaCleanup = null;
  }
  if (
    pref === "system" &&
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function"
  ) {
    const mq = window.matchMedia("(prefers-color-scheme: light)");
    const listener = () => {
      onChange(computeResolvedTheme("system"));
    };
    mq.addEventListener("change", listener);
    systemMediaCleanup = () => mq.removeEventListener("change", listener);
  }
}

export const MIN_UI_FONT_SIZE = 13;
export const MAX_UI_FONT_SIZE = 22;
export const DEFAULT_UI_FONT_SIZE = 16;
export const MIN_CODE_FONT_SIZE = 11;
export const MAX_CODE_FONT_SIZE = 22;
export const DEFAULT_CODE_FONT_SIZE = 13;

export const useSettingsStore = create<SettingsState>((set, get) => ({
  theme: "dark",
  resolvedTheme: "dark",
  uiFontSize: DEFAULT_UI_FONT_SIZE,
  codeFontSize: DEFAULT_CODE_FONT_SIZE,
  defaultExplorerLimit: 500,
  defaultEditorLimit: 10000,
  sidebarVisible: true,
  sidebarWidth: 260,
  editorSplitRatio: 0.42,
  shortcuts: getDefaultShortcutMap(),
  modalSizes: {},
  autoCheckUpdates: true,
  hydrated: false,

  applyDomTokens: () => {
    const s = get();
    applyToDocument(s);
  },

  hydrateSettings: async () => {
    try {
      const prefs = await getPreferences();
      const rawTheme = prefs["appearance.theme"];
      const theme: ThemePreference =
        rawTheme === "dark" || rawTheme === "light" || rawTheme === "system"
          ? rawTheme
          : "dark";

      const uiFontSize =
        typeof prefs["appearance.ui_font_size"] === "number"
          ? clamp(prefs["appearance.ui_font_size"], MIN_UI_FONT_SIZE, MAX_UI_FONT_SIZE)
          : DEFAULT_UI_FONT_SIZE;
      const codeFontSize =
        typeof prefs["appearance.code_font_size"] === "number"
          ? clamp(prefs["appearance.code_font_size"], MIN_CODE_FONT_SIZE, MAX_CODE_FONT_SIZE)
          : DEFAULT_CODE_FONT_SIZE;

      const defaultExplorerLimit =
        typeof prefs["execution.explorer_limit"] === "number"
          ? clamp(prefs["execution.explorer_limit"], 50, 5000)
          : 500;
      const defaultEditorLimit =
        typeof prefs["execution.editor_limit"] === "number"
          ? clamp(prefs["execution.editor_limit"], 100, 100000)
          : 10000;

      const sidebarVisible =
        typeof prefs["layout.sidebar_visible"] === "boolean"
          ? prefs["layout.sidebar_visible"]
          : true;
      const sidebarWidth =
        typeof prefs["layout.sidebar_width"] === "number"
          ? clamp(prefs["layout.sidebar_width"], 220, 480)
          : 260;
      const editorSplitRatio =
        typeof prefs["layout.editor_split_ratio"] === "number"
          ? clamp(prefs["layout.editor_split_ratio"], 0.2, 0.8)
          : 0.42;

      const defaultShortcuts = getDefaultShortcutMap();
      const rawShortcuts = prefs["shortcuts.bindings"];
      const mergedShortcuts = { ...defaultShortcuts };
      if (rawShortcuts && typeof rawShortcuts === "object") {
        for (const [k, v] of Object.entries(rawShortcuts)) {
          if (k in mergedShortcuts && typeof v === "string" && v.trim()) {
            mergedShortcuts[k as ShortcutActionId] = v;
          }
        }
      }

      const rawModalSizes = prefs["layout.modal_sizes"];
      const modalSizes: Record<string, ModalDimensions> = {};
      if (rawModalSizes && typeof rawModalSizes === "object") {
        for (const [k, v] of Object.entries(rawModalSizes)) {
          if (
            v &&
            typeof v === "object" &&
            typeof (v as ModalDimensions).width === "number" &&
            typeof (v as ModalDimensions).height === "number"
          ) {
            modalSizes[k] = {
              width: (v as ModalDimensions).width,
              height: (v as ModalDimensions).height,
            };
          }
        }
      }

      const autoCheckUpdates =
        typeof prefs["updates.auto_check"] === "boolean"
          ? prefs["updates.auto_check"]
          : true;

      const resolvedTheme = computeResolvedTheme(theme);
      set({
        theme,
        resolvedTheme,
        uiFontSize,
        codeFontSize,
        defaultExplorerLimit,
        defaultEditorLimit,
        sidebarVisible,
        sidebarWidth,
        editorSplitRatio,
        shortcuts: mergedShortcuts,
        modalSizes,
        autoCheckUpdates,
        hydrated: true,
      });
      applyToDocument({ theme, resolvedTheme, uiFontSize, codeFontSize });
      attachSystemMediaListener(theme, (nextResolved) => {
        const s = get();
        if (s.theme !== "system") return;
        set({ resolvedTheme: nextResolved });
        applyToDocument({
          theme: "system",
          resolvedTheme: nextResolved,
          uiFontSize: s.uiFontSize,
          codeFontSize: s.codeFontSize,
        });
      });
    } catch {
      const s = get();
      applyToDocument(s);
      set({ hydrated: true });
    }
  },

  setTheme: (theme) => {
    const resolvedTheme = computeResolvedTheme(theme);
    const s = get();
    set({ theme, resolvedTheme });
    applyToDocument({
      theme,
      resolvedTheme,
      uiFontSize: s.uiFontSize,
      codeFontSize: s.codeFontSize,
    });
    attachSystemMediaListener(theme, (nextResolved) => {
      const curr = get();
      if (curr.theme !== "system") return;
      set({ resolvedTheme: nextResolved });
      applyToDocument({
        theme: "system",
        resolvedTheme: nextResolved,
        uiFontSize: curr.uiFontSize,
        codeFontSize: curr.codeFontSize,
      });
    });
    persistPref("appearance.theme", theme);
  },

  toggleTheme: () => {
    const next: ThemePreference =
      get().resolvedTheme === "dark" ? "light" : "dark";
    get().setTheme(next);
  },

  setUiFontSize: (size) => {
    const uiFontSize = clamp(Math.round(size), MIN_UI_FONT_SIZE, MAX_UI_FONT_SIZE);
    const s = get();
    set({ uiFontSize });
    applyToDocument({
      theme: s.theme,
      resolvedTheme: s.resolvedTheme,
      uiFontSize,
      codeFontSize: s.codeFontSize,
    });
    persistPref("appearance.ui_font_size", uiFontSize);
  },

  setCodeFontSize: (size) => {
    const codeFontSize = clamp(Math.round(size), MIN_CODE_FONT_SIZE, MAX_CODE_FONT_SIZE);
    const s = get();
    set({ codeFontSize });
    applyToDocument({
      theme: s.theme,
      resolvedTheme: s.resolvedTheme,
      uiFontSize: s.uiFontSize,
      codeFontSize,
    });
    persistPref("appearance.code_font_size", codeFontSize);
  },

  setDefaultLimits: (explorerLimit, editorLimit) => {
    const defaultExplorerLimit = clamp(Math.round(explorerLimit), 50, 5000);
    const defaultEditorLimit = clamp(Math.round(editorLimit), 100, 100000);
    set({ defaultExplorerLimit, defaultEditorLimit });
    persistPref("execution.explorer_limit", defaultExplorerLimit);
    persistPref("execution.editor_limit", defaultEditorLimit);
  },

  toggleSidebar: () => {
    const next = !get().sidebarVisible;
    set({ sidebarVisible: next });
    persistPref("layout.sidebar_visible", next);
  },

  setSidebarVisible: (visible) => {
    set({ sidebarVisible: visible });
    persistPref("layout.sidebar_visible", visible);
  },

  setSidebarWidth: (width) => {
    const sidebarWidth = clamp(Math.round(width), 220, 480);
    set({ sidebarWidth });
    persistPref("layout.sidebar_width", sidebarWidth);
  },

  setEditorSplitRatio: (ratio) => {
    const editorSplitRatio = clamp(Number(ratio.toFixed(3)), 0.2, 0.8);
    set({ editorSplitRatio });
    persistPref("layout.editor_split_ratio", editorSplitRatio);
  },

  setShortcut: (actionId, chord) => {
    const next = { ...get().shortcuts, [actionId]: chord };
    set({ shortcuts: next });
    persistPref("shortcuts.bindings", next);
  },

  resetShortcuts: () => {
    const defaults = getDefaultShortcutMap();
    set({ shortcuts: defaults });
    persistPref("shortcuts.bindings", defaults);
  },

  setModalSize: (modalId, size) => {
    const next = {
      ...get().modalSizes,
      [modalId]: {
        width: Math.round(size.width),
        height: Math.round(size.height),
      },
    };
    set({ modalSizes: next });
    persistPref("layout.modal_sizes", next);
  },

  setAutoCheckUpdates: (enabled) => {
    set({ autoCheckUpdates: enabled });
    persistPref("updates.auto_check", enabled);
  },
}));
