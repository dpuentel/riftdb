import { create } from "zustand";
import {
  createWorkspace,
  deleteConnection,
  listConnections,
  listFolders,
  listQueryHistory,
  listSavedQueries,
  listSchemaNodes,
  listWorkspaces,
  saveConnection,
} from "@/lib/tauri";
import type {
  ConnectionFolder,
  ConnectionProfile,
  QueryHistoryEntry,
  SaveConnectionPayload,
  SavedQuery,
  SchemaNode,
  Workspace,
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
  schemaNodesByKey: Record<string, SchemaNode[]>;
  expandedNodeKeys: Record<string, boolean>;
  loadingNodeKeys: Record<string, boolean>;
  sidebarFilter: string;
  loading: boolean;

  hydrateWorkspace: () => Promise<void>;
  selectWorkspace: (workspaceId: string) => Promise<void>;
  createNewWorkspace: (name: string) => Promise<Workspace>;
  saveWorkspaceConnection: (
    payload: SaveConnectionPayload,
  ) => Promise<ConnectionProfile>;
  removeWorkspaceConnection: (connectionId: string) => Promise<void>;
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
}

export const useWorkspaceStore = create<WorkspaceState>((set, get) => ({
  workspaces: [],
  activeWorkspaceId: null,
  folders: [],
  connections: [],
  savedQueries: [],
  history: [],
  schemaNodesByKey: {},
  expandedNodeKeys: {},
  loadingNodeKeys: {},
  sidebarFilter: "",
  loading: false,

  hydrateWorkspace: async () => {
    set({ loading: true });
    try {
      const workspaces = await listWorkspaces();
      const targetId =
        get().activeWorkspaceId &&
        workspaces.some((w) => w.id === get().activeWorkspaceId)
          ? get().activeWorkspaceId
          : (workspaces[0]?.id ?? null);

      set({ workspaces, activeWorkspaceId: targetId });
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
    set((state) => ({
      connections: state.connections.filter((c) => c.id !== connectionId),
    }));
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
}));
