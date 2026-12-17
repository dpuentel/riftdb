import { create } from "zustand";
import { getPreferences, setPreference } from "@/lib/tauri";
import type { EngineKind } from "@/types";

const EXCLUDED_CONNECTIONS_PREF_KEY = "monitor.excluded_connections";
const EXCLUDED_DATABASES_PREF_KEY = "monitor.excluded_databases";
const REFRESH_INTERVAL_PREF_KEY = "monitor.refresh_interval_ms";

export const DEFAULT_MONITOR_REFRESH_MS = 5000;

export function getSystemDatabasesForEngine(engine: EngineKind): string[] {
  switch (engine) {
    case "postgres":
      return ["template0", "template1", "postgres"];
    case "mysql":
    case "mariadb":
      return ["information_schema", "mysql", "performance_schema", "sys"];
    case "mongo":
      return ["admin", "config", "local"];
    case "redis":
      return [];
  }
}

interface MonitorState {
  excludedConnectionIds: string[];
  excludedDatabasesByConnection: Record<string, string[]>;
  refreshIntervalMs: number;
  hydrated: boolean;

  hydrateMonitorPrefs: () => Promise<void>;
  toggleConnectionIncluded: (connectionId: string) => Promise<void>;
  includeAllConnections: () => Promise<void>;
  excludeConnections: (connectionIds: string[]) => Promise<void>;
  toggleDatabaseIncluded: (
    connectionId: string,
    databaseName: string,
  ) => Promise<void>;
  setExcludedDatabases: (
    connectionId: string,
    databases: string[],
  ) => Promise<void>;
  excludeSystemDatabases: (
    connectionId: string,
    engine: EngineKind,
    availableDatabases?: string[],
  ) => Promise<void>;
  includeAllDatabases: (connectionId: string) => Promise<void>;
  setRefreshIntervalMs: (intervalMs: number) => Promise<void>;
  resetMonitorPrefs: () => void;
}

export const useMonitorStore = create<MonitorState>((set, get) => ({
  excludedConnectionIds: [],
  excludedDatabasesByConnection: {},
  refreshIntervalMs: DEFAULT_MONITOR_REFRESH_MS,
  hydrated: false,

  hydrateMonitorPrefs: async () => {
    try {
      const prefs = await getPreferences();
      const rawConns = prefs[EXCLUDED_CONNECTIONS_PREF_KEY];
      const rawDbs = prefs[EXCLUDED_DATABASES_PREF_KEY];
      const rawInterval = prefs[REFRESH_INTERVAL_PREF_KEY];

      set({
        excludedConnectionIds: Array.isArray(rawConns)
          ? rawConns.filter((v): v is string => typeof v === "string")
          : [],
        excludedDatabasesByConnection:
          rawDbs && typeof rawDbs === "object"
            ? (rawDbs as Record<string, string[]>)
            : {},
        refreshIntervalMs:
          typeof rawInterval === "number" && Number.isFinite(rawInterval)
            ? rawInterval
            : DEFAULT_MONITOR_REFRESH_MS,
        hydrated: true,
      });
    } catch {
      set({ hydrated: true });
    }
  },

  toggleConnectionIncluded: async (connectionId) => {
    const current = get().excludedConnectionIds;
    const exists = current.includes(connectionId);
    const next = exists
      ? current.filter((id) => id !== connectionId)
      : [...current, connectionId];
    set({ excludedConnectionIds: next });
    await setPreference(EXCLUDED_CONNECTIONS_PREF_KEY, next);
  },

  includeAllConnections: async () => {
    set({ excludedConnectionIds: [] });
    await setPreference(EXCLUDED_CONNECTIONS_PREF_KEY, []);
  },

  excludeConnections: async (connectionIds) => {
    const next = Array.from(
      new Set([...get().excludedConnectionIds, ...connectionIds]),
    );
    set({ excludedConnectionIds: next });
    await setPreference(EXCLUDED_CONNECTIONS_PREF_KEY, next);
  },

  toggleDatabaseIncluded: async (connectionId, databaseName) => {
    const map = { ...get().excludedDatabasesByConnection };
    const current = map[connectionId] ?? [];
    const normalized = databaseName.trim();
    if (!normalized) return;
    const isExcluded = current.some(
      (d) => d.toLowerCase() === normalized.toLowerCase(),
    );
    const nextList = isExcluded
      ? current.filter((d) => d.toLowerCase() !== normalized.toLowerCase())
      : [...current, normalized];
    if (nextList.length === 0) {
      delete map[connectionId];
    } else {
      map[connectionId] = nextList;
    }
    set({ excludedDatabasesByConnection: map });
    await setPreference(EXCLUDED_DATABASES_PREF_KEY, map);
  },

  setExcludedDatabases: async (connectionId, databases) => {
    const map = { ...get().excludedDatabasesByConnection };
    const clean = Array.from(
      new Set(databases.map((d) => d.trim()).filter(Boolean)),
    );
    if (clean.length === 0) {
      delete map[connectionId];
    } else {
      map[connectionId] = clean;
    }
    set({ excludedDatabasesByConnection: map });
    await setPreference(EXCLUDED_DATABASES_PREF_KEY, map);
  },

  excludeSystemDatabases: async (connectionId, engine, availableDatabases) => {
    const systemDbs = getSystemDatabasesForEngine(engine);
    if (systemDbs.length === 0) return;
    const current = get().excludedDatabasesByConnection[connectionId] ?? [];
    const targets =
      availableDatabases && availableDatabases.length > 0
        ? availableDatabases.filter((name) =>
            systemDbs.includes(name.toLowerCase()),
          )
        : systemDbs;
    const merged = Array.from(new Set([...current, ...targets]));
    await get().setExcludedDatabases(connectionId, merged);
  },

  includeAllDatabases: async (connectionId) => {
    await get().setExcludedDatabases(connectionId, []);
  },

  setRefreshIntervalMs: async (intervalMs) => {
    const safe = Math.max(0, Math.round(intervalMs));
    set({ refreshIntervalMs: safe });
    await setPreference(REFRESH_INTERVAL_PREF_KEY, safe);
  },

  resetMonitorPrefs: () => {
    set({
      excludedConnectionIds: [],
      excludedDatabasesByConnection: {},
      refreshIntervalMs: DEFAULT_MONITOR_REFRESH_MS,
      hydrated: false,
    });
  },
}));
