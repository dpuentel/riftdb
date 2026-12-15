import { create } from "zustand";
import type {
  ConnectionProfile,
  EngineKind,
  EnvironmentTag,
  QueryExecutionResponse,
  QueryResult,
  RedisKeyInspection,
  SavedQuery,
  SortDirection,
  TableStructure,
} from "@/types";

export type TabKind = "query" | "table" | "structure" | "redis_key";

export interface WorkspaceTab {
  id: string;
  title: string;
  kind: TabKind;
  isConnectionEditor: boolean;
  savedQueryId: string | null;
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
  activeResultIndex: number;
  objectId: string | null;
  tablePage: number;
  tablePageSize: number;
  tableSortColumn: string | null;
  tableSortDirection: SortDirection | null;
  tableFilter: string | null;
  tableResult: QueryResult | null;
  tableStructure: TableStructure | null;
  tableViewMode: "data" | "structure";
  redisDb: number;
  redisKey: string | null;
  redisInspection: RedisKeyInspection | null;
}

interface TabsState {
  tabs: WorkspaceTab[];
  activeTabId: string | null;

  openOrFocusConnectionTab: (
    connection: ConnectionProfile,
    savedDraft?: string | null,
  ) => WorkspaceTab;
  openNewQueryTab: (connection?: ConnectionProfile | null) => WorkspaceTab;
  openSavedQueryTab: (
    savedQuery: SavedQuery,
    connection?: ConnectionProfile | null,
  ) => WorkspaceTab;
  openTableTab: (
    connection: ConnectionProfile,
    objectId: string,
    objectName: string,
    initialMode?: "data" | "structure",
    defaultPageSize?: number,
  ) => WorkspaceTab;
  openRedisKeyTab: (
    connection: ConnectionProfile,
    db: number,
    key: string,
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
        | "activeResultIndex"
      >
    >,
  ) => void;
  setTabTableState: (
    id: string,
    patch: Partial<
      Pick<
        WorkspaceTab,
        | "tablePage"
        | "tablePageSize"
        | "tableSortColumn"
        | "tableSortDirection"
        | "tableFilter"
        | "tableResult"
        | "tableStructure"
        | "tableViewMode"
        | "running"
        | "lastError"
      >
    >,
  ) => void;
  setTabRedisState: (
    id: string,
    patch: Partial<
      Pick<
        WorkspaceTab,
        "redisDb" | "redisKey" | "redisInspection" | "running" | "lastError"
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

  openOrFocusConnectionTab: (connection, savedDraft = null) => {
    const existing = get().tabs.find(
      (t) =>
        t.kind === "query" &&
        t.isConnectionEditor &&
        t.connectionId === connection.id,
    );
    if (existing) {
      set({ activeTabId: existing.id });
      return existing;
    }

    const id = `tab-${++tabSeq}`;
    const hasDraft = savedDraft !== null && savedDraft !== undefined;
    const tab: WorkspaceTab = {
      id,
      title: connection.name,
      kind: "query",
      isConnectionEditor: true,
      savedQueryId: null,
      connectionId: connection.id,
      engine: connection.engine,
      environment: connection.environment,
      database: connection.database_name ?? null,
      query: hasDraft ? savedDraft : defaultQueryForEngine(connection.engine),
      dirty: false,
      stagedCount: 0,
      running: false,
      activeQueryId: null,
      lastResponse: null,
      lastError: null,
      activeResultIndex: 0,
      objectId: null,
      tablePage: 0,
      tablePageSize: 500,
      tableSortColumn: null,
      tableSortDirection: null,
      tableFilter: null,
      tableResult: null,
      tableStructure: null,
      tableViewMode: "data",
      redisDb: 0,
      redisKey: null,
      redisInspection: null,
    };
    set((state) => ({
      tabs: [...state.tabs, tab],
      activeTabId: tab.id,
    }));
    return tab;
  },

  openNewQueryTab: (connection = null) => {
    const id = `tab-${++tabSeq}`;
    const tab: WorkspaceTab = {
      id,
      title: connection ? `${connection.name}` : `Query ${tabSeq}`,
      kind: "query",
      isConnectionEditor: false,
      savedQueryId: null,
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
      activeResultIndex: 0,
      objectId: null,
      tablePage: 0,
      tablePageSize: 500,
      tableSortColumn: null,
      tableSortDirection: null,
      tableFilter: null,
      tableResult: null,
      tableStructure: null,
      tableViewMode: "data",
      redisDb: 0,
      redisKey: null,
      redisInspection: null,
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
      isConnectionEditor: false,
      savedQueryId: savedQuery.id,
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
      activeResultIndex: 0,
      objectId: null,
      tablePage: 0,
      tablePageSize: 500,
      tableSortColumn: null,
      tableSortDirection: null,
      tableFilter: null,
      tableResult: null,
      tableStructure: null,
      tableViewMode: "data",
      redisDb: 0,
      redisKey: null,
      redisInspection: null,
    };
    set((state) => ({
      tabs: [...state.tabs, tab],
      activeTabId: tab.id,
    }));
    return tab;
  },

  openTableTab: (
    connection,
    objectId,
    objectName,
    initialMode = "data",
    defaultPageSize = 500,
  ) => {
    const existing = get().tabs.find(
      (t) =>
        t.connectionId === connection.id &&
        t.objectId === objectId &&
        t.kind === "table",
    );
    if (existing) {
      set((state) => ({
        activeTabId: existing.id,
        tabs: state.tabs.map((t) =>
          t.id === existing.id ? { ...t, tableViewMode: initialMode } : t,
        ),
      }));
      return { ...existing, tableViewMode: initialMode };
    }

    const id = `tab-${++tabSeq}`;
    const tab: WorkspaceTab = {
      id,
      title: objectName,
      kind: "table",
      isConnectionEditor: false,
      savedQueryId: null,
      connectionId: connection.id,
      engine: connection.engine,
      environment: connection.environment,
      database: connection.database_name,
      query: "",
      dirty: false,
      stagedCount: 0,
      running: false,
      activeQueryId: null,
      lastResponse: null,
      lastError: null,
      activeResultIndex: 0,
      objectId,
      tablePage: 0,
      tablePageSize: defaultPageSize,
      tableSortColumn: null,
      tableSortDirection: null,
      tableFilter: null,
      tableResult: null,
      tableStructure: null,
      tableViewMode: initialMode,
      redisDb: 0,
      redisKey: null,
      redisInspection: null,
    };
    set((state) => ({
      tabs: [...state.tabs, tab],
      activeTabId: tab.id,
    }));
    return tab;
  },

  openRedisKeyTab: (connection, db, key) => {
    const existing = get().tabs.find(
      (t) =>
        t.kind === "redis_key" &&
        t.connectionId === connection.id &&
        t.redisDb === db &&
        t.redisKey === key,
    );
    if (existing) {
      set({ activeTabId: existing.id });
      return existing;
    }

    const id = `tab-${++tabSeq}`;
    const tab: WorkspaceTab = {
      id,
      title: key,
      kind: "redis_key",
      isConnectionEditor: false,
      savedQueryId: null,
      connectionId: connection.id,
      engine: connection.engine,
      environment: connection.environment,
      database: `db${db}`,
      query: "",
      dirty: false,
      stagedCount: 0,
      running: false,
      activeQueryId: null,
      lastResponse: null,
      lastError: null,
      activeResultIndex: 0,
      objectId: `key:${db}:${key}`,
      tablePage: 0,
      tablePageSize: 500,
      tableSortColumn: null,
      tableSortDirection: null,
      tableFilter: null,
      tableResult: null,
      tableStructure: null,
      tableViewMode: "data",
      redisDb: db,
      redisKey: key,
      redisInspection: null,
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

  setTabTableState: (id, patch) => {
    set((state) => ({
      tabs: state.tabs.map((t) => (t.id === id ? { ...t, ...patch } : t)),
    }));
  },

  setTabRedisState: (id, patch) => {
    set((state) => ({
      tabs: state.tabs.map((t) => (t.id === id ? { ...t, ...patch } : t)),
    }));
  },

  resetTabs: () => {
    set({ tabs: [], activeTabId: null });
  },
}));
