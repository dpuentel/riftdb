import { create } from "zustand";
import type {
  ConnectionProfile,
  EngineKind,
  EnvironmentTag,
  QueryExecutionResponse,
  SavedQuery,
} from "@/types";

export type TabKind = "query" | "table" | "structure" | "redis_key";

export interface WorkspaceTab {
  id: string;
  title: string;
  kind: TabKind;
  connectionId: string | null;
  engine: EngineKind | null;
  environment: EnvironmentTag | null;
  database: string | null;
  query: string;
  dirty: boolean;
  stagedCount: number;
  running: boolean;
  activeQueryId: string | null;
  lastResponse: QueryExecutionResponse | null;
  lastError: string | null;
}

interface TabsState {
  tabs: WorkspaceTab[];
  activeTabId: string | null;

  openNewQueryTab: (connection?: ConnectionProfile | null) => WorkspaceTab;
  openSavedQueryTab: (
    savedQuery: SavedQuery,
    connection?: ConnectionProfile | null,
  ) => WorkspaceTab;
  closeTab: (id: string) => void;
  setActiveTab: (id: string) => void;
  reorderTabs: (fromIndex: number, toIndex: number) => void;
  updateTabQuery: (id: string, query: string) => void;
  setTabConnection: (id: string, connection: ConnectionProfile | null) => void;
  setTabExecutionState: (
    id: string,
    patch: Partial<
      Pick<
        WorkspaceTab,
        | "running"
        | "activeQueryId"
        | "lastResponse"
        | "lastError"
        | "dirty"
        | "stagedCount"
        | "title"
      >
    >,
  ) => void;
  resetTabs: () => void;
}

let tabSeq = 0;

function defaultQueryForEngine(engine: EngineKind | null): string {
  switch (engine) {
    case "mongo":
      return "db.events.find({}).limit(50)";
    case "redis":
      return "PING";
    case "postgres":
    case "mysql":
    case "mariadb":
    default:
      return "SELECT id, amount, status FROM public.ledger LIMIT 100;";
  }
}

export const useTabsStore = create<TabsState>((set, get) => ({
  tabs: [],
  activeTabId: null,

  openNewQueryTab: (connection = null) => {
    const id = `tab-${++tabSeq}`;
    const tab: WorkspaceTab = {
      id,
      title: connection ? `${connection.name}` : `Query ${tabSeq}`,
      kind: "query",
      connectionId: connection?.id ?? null,
      engine: connection?.engine ?? null,
      environment: connection?.environment ?? null,
      database: connection?.database_name ?? null,
      query: defaultQueryForEngine(connection?.engine ?? null),
      dirty: false,
      stagedCount: 0,
      running: false,
      activeQueryId: null,
      lastResponse: null,
      lastError: null,
    };
    set((state) => ({
      tabs: [...state.tabs, tab],
      activeTabId: tab.id,
    }));
    return tab;
  },

  openSavedQueryTab: (savedQuery, connection = null) => {
    const id = `tab-${++tabSeq}`;
    const tab: WorkspaceTab = {
      id,
      title: savedQuery.title,
      kind: "query",
      connectionId: connection?.id ?? savedQuery.connection_id,
      engine: connection?.engine ?? savedQuery.engine,
      environment: connection?.environment ?? null,
      database: connection?.database_name ?? null,
      query: savedQuery.body,
      dirty: false,
      stagedCount: 0,
      running: false,
      activeQueryId: null,
      lastResponse: null,
      lastError: null,
    };
    set((state) => ({
      tabs: [...state.tabs, tab],
      activeTabId: tab.id,
    }));
    return tab;
  },

  closeTab: (id) => {
    const { tabs, activeTabId } = get();
    const idx = tabs.findIndex((t) => t.id === id);
    if (idx < 0) return;

    const nextTabs = tabs.filter((t) => t.id !== id);
    let nextActive = activeTabId;
    if (activeTabId === id) {
      const replacement = nextTabs[idx] ?? nextTabs[idx - 1] ?? null;
      nextActive = replacement?.id ?? null;
    }
    set({ tabs: nextTabs, activeTabId: nextActive });
  },

  setActiveTab: (id) => {
    if (get().tabs.some((t) => t.id === id)) {
      set({ activeTabId: id });
    }
  },

  reorderTabs: (fromIndex, toIndex) => {
    const { tabs } = get();
    if (
      fromIndex === toIndex ||
      fromIndex < 0 ||
      toIndex < 0 ||
      fromIndex >= tabs.length ||
      toIndex >= tabs.length
    ) {
      return;
    }
    const next = [...tabs];
    const [moved] = next.splice(fromIndex, 1);
    if (!moved) return;
    next.splice(toIndex, 0, moved);
    set({ tabs: next });
  },

  updateTabQuery: (id, query) => {
    set((state) => ({
      tabs: state.tabs.map((t) =>
        t.id === id ? { ...t, query, dirty: true } : t,
      ),
    }));
  },

  setTabConnection: (id, connection) => {
    set((state) => ({
      tabs: state.tabs.map((t) =>
        t.id === id
          ? {
              ...t,
              connectionId: connection?.id ?? null,
              engine: connection?.engine ?? null,
              environment: connection?.environment ?? null,
              database: connection?.database_name ?? null,
              title: connection ? connection.name : t.title,
            }
          : t,
      ),
    }));
  },

  setTabExecutionState: (id, patch) => {
    set((state) => ({
      tabs: state.tabs.map((t) => (t.id === id ? { ...t, ...patch } : t)),
    }));
  },

  resetTabs: () => {
    set({ tabs: [], activeTabId: null });
  },
}));
