import { create } from "zustand";
import {
  clearQueryHistory,
  createWorkspace,
  deleteConnection,
  deleteQueryHistoryEntry,
  deleteSavedQuery,
  deleteWorkspace,
  getPreferences,
  importWorkspaceBundle,
  listConnections,
  listFolders,
  listQueryHistory,
  listSavedQueries,
  listSchemaNodes,
  listWorkspaces,
  renameWorkspace,
  reorderConnections,
  reorderSavedQueries,
  saveConnection,
  saveQuery,
  setPreference,
} from "@/lib/tauri";
import type {
  ConnectionFolder,
  ConnectionProfile,
  QueryHistoryEntry,
  SaveConnectionPayload,
  SavedQuery,
  SchemaNode,
  Workspace,
  WorkspaceImportMode,
  WorkspaceImportSummary,
} from "@/types";

export function schemaCacheKey(
  connectionId: string,
  parentId: string | null,
): string {
  return `${connectionId}::${parentId ?? "__root__"}`;
}

interface WorkspaceState {
  workspaces: Workspace[];
  activeWorkspaceId: string | null;
  folders: ConnectionFolder[];
  connections: ConnectionProfile[];
  savedQueries: SavedQuery[];
  history: QueryHistoryEntry[];
  connectionEditorDrafts: Record<string, string>;
  schemaNodesByKey: Record<string, SchemaNode[]>;
  expandedNodeKeys: Record<string, boolean>;
  loadingNodeKeys: Record<string, boolean>;
  sidebarFilter: string;
  loading: boolean;

  hydrateWorkspace: () => Promise<void>;
  selectWorkspace: (workspaceId: string) => Promise<void>;
  createNewWorkspace: (name: string) => Promise<Workspace>;
  renameExistingWorkspace: (
    workspaceId: string,
    name: string,
  ) => Promise<Workspace>;
  removeWorkspace: (workspaceId: string) => Promise<void>;
  saveWorkspaceConnection: (
    payload: SaveConnectionPayload,
  ) => Promise<ConnectionProfile>;
  removeWorkspaceConnection: (connectionId: string) => Promise<void>;
  reorderWorkspaceConnections: (orderedIds: string[]) => Promise<void>;
  sortWorkspaceConnectionsAlphabetically: () => Promise<void>;
  saveConnectionEditorDraft: (
    connectionId: string,
    query: string,
  ) => Promise<void>;
  loadSchemaNodes: (
    connectionId: string,
    parentId?: string | null,
  ) => Promise<SchemaNode[]>;
  toggleNodeExpanded: (
    nodeKey: string,
    connectionId: string,
    parentId?: string | null,
  ) => Promise<void>;
  setSidebarFilter: (filter: string) => void;
  refreshHistory: () => Promise<void>;
  searchWorkspaceHistory: (search?: string) => Promise<void>;
  clearWorkspaceHistory: () => Promise<void>;
  deleteHistoryEntry: (entryId: string) => Promise<void>;
  saveWorkspaceQuery: (query: SavedQuery) => Promise<SavedQuery>;
  removeWorkspaceQuery: (queryId: string) => Promise<void>;
  reorderWorkspaceQueries: (orderedIds: string[]) => Promise<void>;
  sortWorkspaceQueriesAlphabetically: () => Promise<void>;
  importWorkspace: (params: {
    jsonContent?: string | null;
    inputPath?: string | null;
    mode: WorkspaceImportMode;
  }) => Promise<WorkspaceImportSummary>;
  reloadActiveWorkspaceEntities: () => Promise<{
    connections: ConnectionProfile[];
    savedQueries: SavedQuery[];
  }>;
}

const CONNECTION_DRAFTS_PREF_KEY = "editor.connection_drafts";

function parseConnectionDrafts(raw: unknown): Record<string, string> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return {};
  }
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (typeof v === "string") {
      out[k] = v;
    }
  }
  return out;
}

export const useWorkspaceStore = create<WorkspaceState>((set, get) => ({
  workspaces: [],
  activeWorkspaceId: null,
  folders: [],
  connections: [],
  savedQueries: [],
  history: [],
  connectionEditorDrafts: {},
  schemaNodesByKey: {},
  expandedNodeKeys: {},
  loadingNodeKeys: {},
  sidebarFilter: "",
  loading: false,

  hydrateWorkspace: async () => {
    set({ loading: true });
    try {
      const [workspaces, prefs] = await Promise.all([
        listWorkspaces(),
        getPreferences().catch(() => ({}) as Record<string, unknown>),
      ]);
      const drafts = parseConnectionDrafts(prefs[CONNECTION_DRAFTS_PREF_KEY]);
      const targetId =
        get().activeWorkspaceId &&
        workspaces.some((w) => w.id === get().activeWorkspaceId)
          ? get().activeWorkspaceId
          : (workspaces[0]?.id ?? null);

      set({
        workspaces,
        activeWorkspaceId: targetId,
        connectionEditorDrafts: drafts,
      });
      if (targetId) {
        await get().selectWorkspace(targetId);
      }
    } finally {
      set({ loading: false });
    }
  },

  selectWorkspace: async (workspaceId) => {
    set({ loading: true, activeWorkspaceId: workspaceId });
    try {
      const [folders, connections, savedQueries, history] = await Promise.all([
        listFolders(workspaceId),
        listConnections(workspaceId),
        listSavedQueries(workspaceId),
        listQueryHistory(workspaceId, undefined, 50, 0),
      ]);
      set({
        folders,
        connections,
        savedQueries,
        history,
        schemaNodesByKey: {},
        expandedNodeKeys: {},
      });
    } finally {
      set({ loading: false });
    }
  },

  createNewWorkspace: async (name) => {
    const ws = await createWorkspace(name);
    set((state) => ({ workspaces: [...state.workspaces, ws] }));
    await get().selectWorkspace(ws.id);
    return ws;
  },

  renameExistingWorkspace: async (workspaceId, name) => {
    const updated = await renameWorkspace(workspaceId, name);
    set((state) => ({
      workspaces: state.workspaces.map((w) =>
        w.id === updated.id ? updated : w,
      ),
    }));
    return updated;
  },

  removeWorkspace: async (workspaceId) => {
    await deleteWorkspace(workspaceId);
    const remaining = get().workspaces.filter((w) => w.id !== workspaceId);
    set({ workspaces: remaining });
    if (get().activeWorkspaceId === workspaceId) {
      const next = remaining[0];
      if (next) {
        await get().selectWorkspace(next.id);
      } else {
        set({
          activeWorkspaceId: null,
          folders: [],
          connections: [],
          savedQueries: [],
          history: [],
          schemaNodesByKey: {},
          expandedNodeKeys: {},
        });
      }
    }
  },

  saveWorkspaceConnection: async (payload) => {
    const saved = await saveConnection(payload);
    set((state) => {
      const exists = state.connections.some((c) => c.id === saved.id);
      const connections = exists
        ? state.connections.map((c) => (c.id === saved.id ? saved : c))
        : [...state.connections, saved];
      return { connections };
    });
    return saved;
  },

  removeWorkspaceConnection: async (connectionId) => {
    await deleteConnection(connectionId);
    const nextDrafts = { ...get().connectionEditorDrafts };
    const hadDraft = Object.prototype.hasOwnProperty.call(
      nextDrafts,
      connectionId,
    );
    delete nextDrafts[connectionId];
    set((state) => ({
      connections: state.connections.filter((c) => c.id !== connectionId),
      connectionEditorDrafts: nextDrafts,
    }));
    if (hadDraft) {
      await setPreference(CONNECTION_DRAFTS_PREF_KEY, nextDrafts);
    }
  },

  reorderWorkspaceConnections: async (orderedIds) => {
    const wsId = get().activeWorkspaceId;
    if (!wsId || orderedIds.length === 0) return;
    const byId = new Map(get().connections.map((c) => [c.id, c]));
    const reordered: ConnectionProfile[] = [];
    const seen = new Set<string>();
    for (const id of orderedIds) {
      const conn = byId.get(id);
      if (conn && !seen.has(id)) {
        seen.add(id);
        reordered.push({ ...conn, sort_order: reordered.length });
      }
    }
    for (const conn of get().connections) {
      if (!seen.has(conn.id)) {
        reordered.push({ ...conn, sort_order: reordered.length });
      }
    }
    set({ connections: reordered });
    await reorderConnections(
      wsId,
      reordered.map((c) => c.id),
    );
  },

  sortWorkspaceConnectionsAlphabetically: async () => {
    const sorted = [...get().connections].sort((a, b) =>
      a.name.localeCompare(b.name, undefined, { sensitivity: "base" }),
    );
    await get().reorderWorkspaceConnections(sorted.map((c) => c.id));
  },

  saveConnectionEditorDraft: async (connectionId, query) => {
    const nextDrafts = {
      ...get().connectionEditorDrafts,
      [connectionId]: query,
    };
    set({ connectionEditorDrafts: nextDrafts });
    await setPreference(CONNECTION_DRAFTS_PREF_KEY, nextDrafts);
  },

  loadSchemaNodes: async (connectionId, parentId = null) => {
    const key = schemaCacheKey(connectionId, parentId);
    set((state) => ({
      loadingNodeKeys: { ...state.loadingNodeKeys, [key]: true },
    }));
    try {
      const nodes = await listSchemaNodes(connectionId, parentId);
      set((state) => ({
        schemaNodesByKey: { ...state.schemaNodesByKey, [key]: nodes },
      }));
      return nodes;
    } finally {
      set((state) => {
        const next = { ...state.loadingNodeKeys };
        delete next[key];
        return { loadingNodeKeys: next };
      });
    }
  },

  toggleNodeExpanded: async (nodeKey, connectionId, parentId = null) => {
    const currentlyExpanded = Boolean(get().expandedNodeKeys[nodeKey]);
    const nextExpanded = !currentlyExpanded;
    set((state) => ({
      expandedNodeKeys: { ...state.expandedNodeKeys, [nodeKey]: nextExpanded },
    }));
    const cacheKey = schemaCacheKey(connectionId, parentId);
    if (nextExpanded && !get().schemaNodesByKey[cacheKey]) {
      await get().loadSchemaNodes(connectionId, parentId);
    }
  },

  setSidebarFilter: (filter) => {
    set({ sidebarFilter: filter });
  },

  refreshHistory: async () => {
    const wsId = get().activeWorkspaceId;
    if (!wsId) return;
    const history = await listQueryHistory(wsId, undefined, 50, 0);
    set({ history });
  },

  searchWorkspaceHistory: async (search?: string) => {
    const wsId = get().activeWorkspaceId;
    if (!wsId) return;
    const history = await listQueryHistory(wsId, search, 100, 0);
    set({ history });
  },

  clearWorkspaceHistory: async () => {
    const wsId = get().activeWorkspaceId;
    if (!wsId) return;
    await clearQueryHistory(wsId);
    set({ history: [] });
  },

  deleteHistoryEntry: async (entryId) => {
    await deleteQueryHistoryEntry(entryId);
    set((state) => ({
      history: state.history.filter((entry) => entry.id !== entryId),
    }));
  },

  saveWorkspaceQuery: async (query) => {
    const saved = await saveQuery(query);
    set((state) => {
      const exists = state.savedQueries.some((q) => q.id === saved.id);
      const savedQueries = exists
        ? state.savedQueries.map((q) => (q.id === saved.id ? saved : q))
        : [saved, ...state.savedQueries];
      return { savedQueries };
    });
    return saved;
  },

  removeWorkspaceQuery: async (queryId) => {
    await deleteSavedQuery(queryId);
    set((state) => ({
      savedQueries: state.savedQueries.filter((q) => q.id !== queryId),
    }));
  },

  reorderWorkspaceQueries: async (orderedIds) => {
    const wsId = get().activeWorkspaceId;
    if (!wsId || orderedIds.length === 0) return;
    const byId = new Map(get().savedQueries.map((q) => [q.id, q]));
    const reordered: SavedQuery[] = [];
    const seen = new Set<string>();
    for (const id of orderedIds) {
      const q = byId.get(id);
      if (q && !seen.has(id)) {
        seen.add(id);
        reordered.push({ ...q, sort_order: reordered.length });
      }
    }
    for (const q of get().savedQueries) {
      if (!seen.has(q.id)) {
        reordered.push({ ...q, sort_order: reordered.length });
      }
    }
    set({ savedQueries: reordered });
    await reorderSavedQueries(
      wsId,
      reordered.map((q) => q.id),
    );
  },

  sortWorkspaceQueriesAlphabetically: async () => {
    const sorted = [...get().savedQueries].sort((a, b) =>
      a.title.localeCompare(b.title, undefined, { sensitivity: "base" }),
    );
    await get().reorderWorkspaceQueries(sorted.map((q) => q.id));
  },

  importWorkspace: async (params) => {
    const summary = await importWorkspaceBundle(params);
    const workspaces = await listWorkspaces();
    set({ workspaces });
    await get().selectWorkspace(summary.workspace.id);
    return summary;
  },

  reloadActiveWorkspaceEntities: async () => {
    const wsId = get().activeWorkspaceId;
    if (!wsId) {
      return { connections: [], savedQueries: [] };
    }
    const [workspaces, folders, connections, savedQueries] = await Promise.all([
      listWorkspaces(),
      listFolders(wsId),
      listConnections(wsId),
      listSavedQueries(wsId),
    ]);
    set({
      workspaces,
      folders,
      connections,
      savedQueries,
    });
    return { connections, savedQueries };
  },
}));
