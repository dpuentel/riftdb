import { create } from "zustand";
import { clearDecoderCache, DEFAULT_DECODER_TEMPLATE } from "@/lib/cellDecoders";
import { getPreferences, setPreference } from "@/lib/tauri";
import type { ColumnDecoderAssignment, CustomDecoderScript } from "@/types";

const DECODER_SCRIPTS_PREF_KEY = "decoders.scripts";
const COLUMN_DECODERS_PREF_KEY = "decoders.assignments";

export function decoderColumnKey(scopeKey: string, columnName: string): string {
  return `${scopeKey}::${columnName.toLowerCase()}`;
}

interface DecoderState {
  scripts: CustomDecoderScript[];
  columnDecoders: Record<string, ColumnDecoderAssignment>;
  hydrated: boolean;

  hydrateDecoders: () => Promise<void>;
  saveScript: (input: {
    id?: string;
    name: string;
    language: "ts" | "js";
    code: string;
  }) => Promise<CustomDecoderScript>;
  deleteScript: (scriptId: string) => Promise<void>;
  setColumnDecoder: (
    scopeKey: string,
    columnName: string,
    assignment: ColumnDecoderAssignment | null,
  ) => Promise<void>;
  resetDecoders: () => void;
}

const DEFAULT_SAMPLE_SCRIPT: CustomDecoderScript = {
  id: "decoder-jwt-payload",
  name: "JWT Payload",
  language: "ts",
  code: `// Decode JWT middle segment into readable JSON
(value: string) => {
  const parts = String(value ?? "").split(".");
  if (parts.length < 2) throw new Error("Expected JWT token");
  return JSON.parse(decodeBase64(parts[1]!));
}`,
  created_at: "2026-01-01T00:00:00Z",
  updated_at: "2026-01-01T00:00:00Z",
};

export { DEFAULT_DECODER_TEMPLATE };

export const useDecoderStore = create<DecoderState>((set, get) => ({
  scripts: [DEFAULT_SAMPLE_SCRIPT],
  columnDecoders: {},
  hydrated: false,

  hydrateDecoders: async () => {
    try {
      const prefs = await getPreferences();
      const rawScripts = prefs[DECODER_SCRIPTS_PREF_KEY];
      const rawAssignments = prefs[COLUMN_DECODERS_PREF_KEY];
      set({
        scripts:
          Array.isArray(rawScripts) && rawScripts.length > 0
            ? (rawScripts as CustomDecoderScript[])
            : [DEFAULT_SAMPLE_SCRIPT],
        columnDecoders:
          rawAssignments && typeof rawAssignments === "object"
            ? (rawAssignments as Record<string, ColumnDecoderAssignment>)
            : {},
        hydrated: true,
      });
    } catch {
      set({ hydrated: true });
    }
  },

  saveScript: async ({ id, name, language, code }) => {
    const trimmedName = name.trim() || "Untitled Decoder";
    const now = new Date().toISOString();
    const existing = id ? get().scripts.find((s) => s.id === id) : undefined;
    const saved: CustomDecoderScript = existing
      ? { ...existing, name: trimmedName, language, code, updated_at: now }
      : {
          id: `decoder-${Date.now()}`,
          name: trimmedName,
          language,
          code,
          created_at: now,
          updated_at: now,
        };

    const nextScripts = existing
      ? get().scripts.map((s) => (s.id === saved.id ? saved : s))
      : [...get().scripts, saved];

    clearDecoderCache();
    set({ scripts: nextScripts });
    await setPreference(DECODER_SCRIPTS_PREF_KEY, nextScripts).catch(() => {});
    return saved;
  },

  deleteScript: async (scriptId) => {
    const nextScripts = get().scripts.filter((s) => s.id !== scriptId);
    const nextAssignments: Record<string, ColumnDecoderAssignment> = {};
    for (const [k, v] of Object.entries(get().columnDecoders)) {
      if (v.kind === "script" && v.scriptId === scriptId) continue;
      nextAssignments[k] = v;
    }
    clearDecoderCache();
    set({ scripts: nextScripts, columnDecoders: nextAssignments });
    await Promise.all([
      setPreference(DECODER_SCRIPTS_PREF_KEY, nextScripts).catch(() => {}),
      setPreference(COLUMN_DECODERS_PREF_KEY, nextAssignments).catch(() => {}),
    ]);
  },

  setColumnDecoder: async (scopeKey, columnName, assignment) => {
    const key = decoderColumnKey(scopeKey, columnName);
    const next = { ...get().columnDecoders };
    if (!assignment || assignment.kind === "none") {
      delete next[key];
    } else {
      next[key] = assignment;
    }
    set({ columnDecoders: next });
    await setPreference(COLUMN_DECODERS_PREF_KEY, next).catch(() => {});
  },

  resetDecoders: () => {
    clearDecoderCache();
    set({
      scripts: [DEFAULT_SAMPLE_SCRIPT],
      columnDecoders: {},
      hydrated: false,
    });
  },
}));
