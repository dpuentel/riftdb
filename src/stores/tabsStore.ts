import { create } from "zustand";
import { getPreferences, setPreference } from "@/lib/tauri";
import type {
  ConnectionProfile,
  EngineKind,
  EnvironmentTag,
  ExplainPlanResponse,
  QueryExecutionResponse,
  QueryResult,
  RedisKeyInspection,
  SavedQuery,
  SortDirection,
  TableStructure,
} from "@/types";

export type TabKind =
  | "query"
  | "table"
  | "structure"
  | "redis_key"
  | "schema_diff"
  | "er_diagram"
  | "monitor";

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
  targetTable: string | null;
  query: string;
  dirty: boolean;
  stagedCount: number;
  running: boolean;
  activeQueryId: string | null;
  lastResponse: QueryExecutionResponse | null;
  lastExplainPlan: ExplainPlanResponse | null;
  resultsViewMode: "results" | "explain";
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
  schemaName: string | null;
  diffTargetConnectionId: string | null;
  diffTargetSchemaName: string | null;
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
  openSchemaDiffTab: (
    sourceConnection?: ConnectionProfile | null,
    targetConnection?: ConnectionProfile | null,
  ) => WorkspaceTab;
  openErDiagramTab: (
    connection: ConnectionProfile,
    schemaName?: string | null,
  ) => WorkspaceTab;
  openMonitorTab: (connection?: ConnectionProfile | null) => WorkspaceTab;
  closeTab: (id: string) => void;
  closeOtherTabs: (keepId: string) => void;
  duplicateTab: (id: string) => WorkspaceTab | null;
  setActiveTab: (id: string) => void;
  nextTab: () => void;
  prevTab: () => void;
  reorderTabs: (fromIndex: number, toIndex: number) => void;
  hydrateSessionTabs: (
    connections: ConnectionProfile[],
    savedQueries: SavedQuery[],
  ) => Promise<boolean>;
  reconcileWorkspaceReload: (
    connections: ConnectionProfile[],
    savedQueries: SavedQuery[],
  ) => void;
  updateTabQuery: (id: string, query: string) => void;
  setTabConnection: (id: string, connection: ConnectionProfile | null) => void;
  setTabTargetTable: (id: string, targetTable: string | null) => void;
  setTabExecutionState: (
    id: string,
    patch: Partial<
      Pick<
        WorkspaceTab,
        | "savedQueryId"
        | "targetTable"
        | "running"
        | "activeQueryId"
        | "lastResponse"
        | "lastExplainPlan"
        | "resultsViewMode"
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
const SESSION_TABS_PREF_KEY = "session.open_tabs";
let sessionPersistTimer: ReturnType<typeof setTimeout> | null = null;

interface PersistedSessionTab {
  id: string;
  title: string;
  kind: TabKind;
  isConnectionEditor: boolean;
  savedQueryId: string | null;
  connectionId: string | null;
  engine: EngineKind | null;
  environment: EnvironmentTag | null;
  database: string | null;
  targetTable?: string | null;
  query: string;
  dirty: boolean;
  objectId: string | null;
  tableViewMode: "data" | "structure";
  redisDb: number;
  redisKey: string | null;
  schemaName?: string | null;
  diffTargetConnectionId?: string | null;
  diffTargetSchemaName?: string | null;
}

interface PersistedSessionState {
  tabs: PersistedSessionTab[];
  activeTabId: string | null;
}

function serializeSessionTabs(
  tabs: WorkspaceTab[],
  activeTabId: string | null,
): PersistedSessionState {
  return {
    activeTabId,
    tabs: tabs.map((t) => ({
      id: t.id,
      title: t.title,
      kind: t.kind,
      isConnectionEditor: t.isConnectionEditor,
      savedQueryId: t.savedQueryId,
      connectionId: t.connectionId,
      engine: t.engine,
      environment: t.environment,
      database: t.database,
      targetTable: t.targetTable,
      query: t.query,
      dirty: t.dirty,
      objectId: t.objectId,
      tableViewMode: t.tableViewMode,
      redisDb: t.redisDb,
      redisKey: t.redisKey,
      schemaName: t.schemaName,
      diffTargetConnectionId: t.diffTargetConnectionId,
      diffTargetSchemaName: t.diffTargetSchemaName,
    })),
  };
}

function scheduleSessionPersist(getState: () => TabsState): void {
  if (sessionPersistTimer !== null) {
    clearTimeout(sessionPersistTimer);
  }
  sessionPersistTimer = setTimeout(() => {
    sessionPersistTimer = null;
    const { tabs, activeTabId } = getState();
    void setPreference(
      SESSION_TABS_PREF_KEY,
      serializeSessionTabs(tabs, activeTabId),
    ).catch(() => {
      // Ignore persistence errors in ephemeral/mock environments
    });
  }, 250);
}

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
      targetTable: null,
      query: hasDraft ? savedDraft : defaultQueryForEngine(connection.engine),
      dirty: false,
      stagedCount: 0,
      running: false,
      activeQueryId: null,
      lastResponse: null,
      lastError: null,
      activeResultIndex: 0,
      lastExplainPlan: null,
      resultsViewMode: "results",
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
      schemaName: null,
      diffTargetConnectionId: null,
      diffTargetSchemaName: null,
    };
    set((state) => ({
      tabs: [...state.tabs, tab],
      activeTabId: tab.id,
    }));
    scheduleSessionPersist(get);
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
      targetTable: null,
      query: defaultQueryForEngine(connection?.engine ?? null),
      dirty: false,
      stagedCount: 0,
      running: false,
      activeQueryId: null,
      lastResponse: null,
      lastError: null,
      activeResultIndex: 0,
      lastExplainPlan: null,
      resultsViewMode: "results",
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
      schemaName: null,
      diffTargetConnectionId: null,
      diffTargetSchemaName: null,
    };
    set((state) => ({
      tabs: [...state.tabs, tab],
      activeTabId: tab.id,
    }));
    scheduleSessionPersist(get);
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
      targetTable: savedQuery.target_table ?? null,
      query: savedQuery.body,
      dirty: false,
      stagedCount: 0,
      running: false,
      activeQueryId: null,
      lastResponse: null,
      lastError: null,
      activeResultIndex: 0,
      lastExplainPlan: null,
      resultsViewMode: "results",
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
      schemaName: null,
      diffTargetConnectionId: null,
      diffTargetSchemaName: null,
    };
    set((state) => ({
      tabs: [...state.tabs, tab],
      activeTabId: tab.id,
    }));
    scheduleSessionPersist(get);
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
      targetTable: null,
      query: "",
      dirty: false,
      stagedCount: 0,
      running: false,
      activeQueryId: null,
      lastResponse: null,
      lastError: null,
      activeResultIndex: 0,
      lastExplainPlan: null,
      resultsViewMode: "results",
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
      schemaName: null,
      diffTargetConnectionId: null,
      diffTargetSchemaName: null,
    };
    set((state) => ({
      tabs: [...state.tabs, tab],
      activeTabId: tab.id,
    }));
    scheduleSessionPersist(get);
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
      targetTable: null,
      query: "",
      dirty: false,
      stagedCount: 0,
      running: false,
      activeQueryId: null,
      lastResponse: null,
      lastError: null,
      activeResultIndex: 0,
      lastExplainPlan: null,
      resultsViewMode: "results",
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
      schemaName: null,
      diffTargetConnectionId: null,
      diffTargetSchemaName: null,
    };
    set((state) => ({
      tabs: [...state.tabs, tab],
      activeTabId: tab.id,
    }));
    scheduleSessionPersist(get);
    return tab;
  },

  openSchemaDiffTab: (sourceConnection = null, targetConnection = null) => {
    const existing = get().tabs.find((t) => t.kind === "schema_diff");
    if (existing) {
      set({ activeTabId: existing.id });
      return existing;
    }

    const id = `tab-${++tabSeq}`;
    const defaultSchemaFor = (c: ConnectionProfile | null) =>
      c ? (c.engine === "postgres" ? "public" : c.database_name ?? null) : null;
    const tab: WorkspaceTab = {
      id,
      title: "Schema Diff",
      kind: "schema_diff",
      isConnectionEditor: false,
      savedQueryId: null,
      connectionId: sourceConnection?.id ?? null,
      engine: sourceConnection?.engine ?? null,
      environment: sourceConnection?.environment ?? null,
      database: sourceConnection?.database_name ?? null,
      targetTable: null,
      query: "",
      dirty: false,
      stagedCount: 0,
      running: false,
      activeQueryId: null,
      lastResponse: null,
      lastError: null,
      activeResultIndex: 0,
      lastExplainPlan: null,
      resultsViewMode: "results",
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
      schemaName: defaultSchemaFor(sourceConnection),
      diffTargetConnectionId: targetConnection?.id ?? null,
      diffTargetSchemaName: defaultSchemaFor(targetConnection),
    };
    set((state) => ({
      tabs: [...state.tabs, tab],
      activeTabId: tab.id,
    }));
    scheduleSessionPersist(get);
    return tab;
  },

  openErDiagramTab: (connection, schemaName = null) => {
    const resolvedSchema =
      schemaName ??
      (connection.engine === "postgres"
        ? "public"
        : connection.database_name ?? null);
    const existing = get().tabs.find(
      (t) =>
        t.kind === "er_diagram" &&
        t.connectionId === connection.id &&
        t.schemaName === resolvedSchema,
    );
    if (existing) {
      set({ activeTabId: existing.id });
      return existing;
    }

    const id = `tab-${++tabSeq}`;
    const tab: WorkspaceTab = {
      id,
      title: resolvedSchema
        ? `ER: ${connection.name}.${resolvedSchema}`
        : `ER: ${connection.name}`,
      kind: "er_diagram",
      isConnectionEditor: false,
      savedQueryId: null,
      connectionId: connection.id,
      engine: connection.engine,
      environment: connection.environment,
      database: connection.database_name ?? null,
      targetTable: null,
      query: "",
      dirty: false,
      stagedCount: 0,
      running: false,
      activeQueryId: null,
      lastResponse: null,
      lastError: null,
      activeResultIndex: 0,
      lastExplainPlan: null,
      resultsViewMode: "results",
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
      schemaName: resolvedSchema,
      diffTargetConnectionId: null,
      diffTargetSchemaName: null,
    };
    set((state) => ({
      tabs: [...state.tabs, tab],
      activeTabId: tab.id,
    }));
    scheduleSessionPersist(get);
    return tab;
  },

  openMonitorTab: (connection = null) => {
    const connId = connection?.id ?? null;
    const existing = get().tabs.find(
      (t) => t.kind === "monitor" && t.connectionId === connId,
    );
    if (existing) {
      set({ activeTabId: existing.id });
      return existing;
    }

    const id = `tab-${++tabSeq}`;
    const tab: WorkspaceTab = {
      id,
      title: connection ? `Monitor: ${connection.name}` : "Monitor: Overview",
      kind: "monitor",
      isConnectionEditor: false,
      savedQueryId: null,
      connectionId: connId,
      engine: connection?.engine ?? null,
      environment: connection?.environment ?? null,
      database: connection?.database_name ?? null,
      targetTable: null,
      query: "",
      dirty: false,
      stagedCount: 0,
      running: false,
      activeQueryId: null,
      lastResponse: null,
      lastError: null,
      activeResultIndex: 0,
      lastExplainPlan: null,
      resultsViewMode: "results",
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
      schemaName: null,
      diffTargetConnectionId: null,
      diffTargetSchemaName: null,
    };

    set((state) => ({
      tabs: [...state.tabs, tab],
      activeTabId: tab.id,
    }));
    scheduleSessionPersist(get);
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
    scheduleSessionPersist(get);
  },

  closeOtherTabs: (keepId) => {
    const kept = get().tabs.find((t) => t.id === keepId);
    if (!kept) return;
    set({ tabs: [kept], activeTabId: kept.id });
    scheduleSessionPersist(get);
  },

  duplicateTab: (id) => {
    const source = get().tabs.find((t) => t.id === id);
    if (!source) return null;
    const nextId = `tab-${++tabSeq}`;
    const copy: WorkspaceTab = {
      ...source,
      id: nextId,
      title: `${source.title} (copy)`,
      isConnectionEditor: false,
      dirty: false,
      running: false,
      activeQueryId: null,
      stagedCount: 0,
    };
    set((state) => {
      const idx = state.tabs.findIndex((t) => t.id === id);
      const next = [...state.tabs];
      next.splice(idx >= 0 ? idx + 1 : next.length, 0, copy);
      return { tabs: next, activeTabId: copy.id };
    });
    scheduleSessionPersist(get);
    return copy;
  },

  setActiveTab: (id) => {
    if (get().tabs.some((t) => t.id === id)) {
      set({ activeTabId: id });
      scheduleSessionPersist(get);
    }
  },

  nextTab: () => {
    const { tabs, activeTabId } = get();
    if (tabs.length < 2) return;
    const idx = tabs.findIndex((t) => t.id === activeTabId);
    const next = tabs[(idx + 1) % tabs.length];
    if (next) {
      set({ activeTabId: next.id });
      scheduleSessionPersist(get);
    }
  },

  prevTab: () => {
    const { tabs, activeTabId } = get();
    if (tabs.length < 2) return;
    const idx = tabs.findIndex((t) => t.id === activeTabId);
    const prev = tabs[(idx - 1 + tabs.length) % tabs.length];
    if (prev) {
      set({ activeTabId: prev.id });
      scheduleSessionPersist(get);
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
    scheduleSessionPersist(get);
  },

  hydrateSessionTabs: async (connections, savedQueries) => {
    try {
      const prefs = await getPreferences();
      const raw = prefs[SESSION_TABS_PREF_KEY] as
        | Partial<PersistedSessionState>
        | undefined;
      if (!raw || !Array.isArray(raw.tabs) || raw.tabs.length === 0) {
        return false;
      }

      const connById = new Map(connections.map((c) => [c.id, c]));
      const queryById = new Map(savedQueries.map((q) => [q.id, q]));
      const restored: WorkspaceTab[] = [];

      for (const item of raw.tabs) {
        if (!item || typeof item.id !== "string" || typeof item.title !== "string") {
          continue;
        }
        if (item.connectionId && !connById.has(item.connectionId)) {
          continue;
        }
        const conn = item.connectionId ? connById.get(item.connectionId) ?? null : null;
        const sq = item.savedQueryId ? queryById.get(item.savedQueryId) ?? null : null;

        const matchNum = /^tab-(\d+)$/.exec(item.id);
        if (matchNum) {
          const parsedSeq = Number(matchNum[1]);
          if (Number.isFinite(parsedSeq) && parsedSeq > tabSeq) {
            tabSeq = parsedSeq;
          }
        }

        restored.push({
          id: item.id,
          title:
            item.kind === "monitor"
              ? item.title
              : (sq?.title ?? conn?.name ?? item.title),
          kind: item.kind ?? "query",
          isConnectionEditor: Boolean(item.isConnectionEditor),
          savedQueryId: sq ? sq.id : item.savedQueryId ?? null,
          connectionId: conn?.id ?? null,
          engine: conn?.engine ?? item.engine ?? null,
          environment: conn?.environment ?? item.environment ?? null,
          database: conn?.database_name ?? item.database ?? null,
          targetTable: sq?.target_table ?? item.targetTable ?? null,
          query: typeof item.query === "string" ? item.query : "",
          dirty: Boolean(item.dirty),
          stagedCount: 0,
          running: false,
          activeQueryId: null,
          lastResponse: null,
          lastError: null,
          activeResultIndex: 0,
      lastExplainPlan: null,
      resultsViewMode: "results",
          objectId: item.objectId ?? null,
          tablePage: 0,
          tablePageSize: 500,
          tableSortColumn: null,
          tableSortDirection: null,
          tableFilter: null,
          tableResult: null,
          tableStructure: null,
          tableViewMode: item.tableViewMode === "structure" ? "structure" : "data",
          redisDb: typeof item.redisDb === "number" ? item.redisDb : 0,
          redisKey: item.redisKey ?? null,
          redisInspection: null,
          schemaName: item.schemaName ?? null,
          diffTargetConnectionId: item.diffTargetConnectionId ?? null,
          diffTargetSchemaName: item.diffTargetSchemaName ?? null,
        });
      }

      if (restored.length === 0) {
        return false;
      }

      const activeId =
        typeof raw.activeTabId === "string" &&
        restored.some((t) => t.id === raw.activeTabId)
          ? raw.activeTabId
          : restored[0]!.id;

      set({ tabs: restored, activeTabId: activeId });
      return true;
    } catch {
      return false;
    }
  },

  reconcileWorkspaceReload: (connections, savedQueries) => {
    const connById = new Map(connections.map((c) => [c.id, c]));
    const queryById = new Map(savedQueries.map((q) => [q.id, q]));

    set((state) => ({
      tabs: state.tabs.map((tab) => {
        let next = tab;
        if (tab.connectionId) {
          const conn = connById.get(tab.connectionId);
          if (conn) {
            next = {
              ...next,
              engine: conn.engine,
              environment: conn.environment,
              database: conn.database_name,
              title: next.isConnectionEditor ? conn.name : next.title,
            };
          } else {
            next = {
              ...next,
              connectionId: null,
            };
          }
        }
        if (tab.savedQueryId) {
          const sq = queryById.get(tab.savedQueryId);
          if (sq) {
            next = {
              ...next,
              title: sq.title,
              targetTable: sq.target_table ?? null,
              query: next.dirty ? next.query : sq.body,
            };
          } else {
            next = {
              ...next,
              savedQueryId: null,
              dirty: true,
            };
          }
        }
        return next;
      }),
    }));
    scheduleSessionPersist(get);
  },

  updateTabQuery: (id, query) => {
    set((state) => ({
      tabs: state.tabs.map((t) =>
        t.id === id ? { ...t, query, dirty: true } : t,
      ),
    }));
    scheduleSessionPersist(get);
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
    scheduleSessionPersist(get);
  },

  setTabTargetTable: (id, targetTable) => {
    const normalized = targetTable?.trim() || null;
    set((state) => ({
      tabs: state.tabs.map((t) =>
        t.id === id
          ? {
              ...t,
              targetTable: normalized,
              dirty:
                t.savedQueryId !== null && t.targetTable !== normalized
                  ? true
                  : t.dirty,
            }
          : t,
      ),
    }));
    scheduleSessionPersist(get);
  },

  setTabExecutionState: (id, patch) => {
    set((state) => ({
      tabs: state.tabs.map((t) => (t.id === id ? { ...t, ...patch } : t)),
    }));
    if (
      "dirty" in patch ||
      "title" in patch ||
      "savedQueryId" in patch ||
      "targetTable" in patch
    ) {
      scheduleSessionPersist(get);
    }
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
    if (sessionPersistTimer !== null) {
      clearTimeout(sessionPersistTimer);
      sessionPersistTimer = null;
    }
    set({ tabs: [], activeTabId: null });
  },
}));
