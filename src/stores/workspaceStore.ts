import { create } from "zustand";
import {
  clearQueryHistory,
  createWorkspace,
  deleteConnection,
  deleteFolder,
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
  saveFolder,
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
  savedQueryFolders: string[];
  savedQueryFoldersByWorkspace: Record<string, string[]>;
  connections: ConnectionProfile[];
  savedQueries: SavedQuery[];
  history: QueryHistoryEntry[];
  connectionEditorDrafts: Record<string, string>;
  schemaNodesByKey: Record<string, SchemaNode[]>;
  expandedNodeKeys: Record<string, boolean>;
  loadingNodeKeys: Record<string, boolean>;
  revealRequest: { connectionId: string; objectId: string; nonce: number } | null;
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
  saveWorkspaceFolder: (params: {
    id?: string;
    name: string;
    parent_id?: string | null;
  }) => Promise<ConnectionFolder>;
  removeWorkspaceFolder: (folderId: string) => Promise<void>;
  moveWorkspaceFolder: (
    folderId: string,
    parentId: string | null,
  ) => Promise<void>;
  moveConnectionToFolder: (
    connectionId: string,
    folderId: string | null,
  ) => Promise<void>;
  createSavedQueryFolder: (folderPath: string) => Promise<void>;
  renameSavedQueryFolder: (oldPath: string, newPath: string) => Promise<void>;
  removeSavedQueryFolder: (folderPath: string) => Promise<void>;
  moveSavedQueryToFolder: (
    queryId: string,
    folderPath: string | null,
  ) => Promise<void>;
  toggleFolderExpanded: (folderKey: string) => void;
  collapseAllTrees: () => void;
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
  revealObjectInTree: (
    connectionId: string,
    objectId: string,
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
const SAVED_QUERY_FOLDERS_PREF_KEY = "sidebar.saved_query_folders";

export function normalizeFolderPath(raw: string): string {
  return raw
    .split("/")
    .map((s) => s.trim())
    .filter(Boolean)
    .join("/");
}

export function expandFolderPrefixes(path: string): string[] {
  const normalized = normalizeFolderPath(path);
  if (!normalized) return [];
  const parts = normalized.split("/");
  const prefixes: string[] = [];
  for (let i = 0; i < parts.length; i++) {
    prefixes.push(parts.slice(0, i + 1).join("/"));
  }
  return prefixes;
}

function parseSavedQueryFoldersByWorkspace(
  raw: unknown,
): Record<string, string[]> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return {};
  }
  const out: Record<string, string[]> = {};
  for (const [wsId, list] of Object.entries(raw as Record<string, unknown>)) {
    if (!Array.isArray(list)) continue;
    const set = new Set<string>();
    for (const item of list) {
      if (typeof item !== "string") continue;
      for (const prefix of expandFolderPrefixes(item)) {
        set.add(prefix);
      }
    }
    out[wsId] = Array.from(set).sort((a, b) => a.localeCompare(b));
  }
  return out;
}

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

function extractContainerNameFromObjectId(objectId: string): string | null {
  const withoutPrefix = objectId.replace(
    /^(?:table|view|materialized_view|col|collection):/i,
    "",
  );
  const dotIdx = withoutPrefix.indexOf(".");
  if (dotIdx <= 0) return null;
  return withoutPrefix.slice(0, dotIdx);
}

export const useWorkspaceStore = create<WorkspaceState>((set, get) => ({
  workspaces: [],
  activeWorkspaceId: null,
  folders: [],
  savedQueryFolders: [],
  savedQueryFoldersByWorkspace: {},
  connections: [],
  savedQueries: [],
  history: [],
  connectionEditorDrafts: {},
  schemaNodesByKey: {},
  expandedNodeKeys: {},
  loadingNodeKeys: {},
  revealRequest: null,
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
      const queryFoldersMap = parseSavedQueryFoldersByWorkspace(
        prefs[SAVED_QUERY_FOLDERS_PREF_KEY],
      );
      const targetId =
        get().activeWorkspaceId &&
        workspaces.some((w) => w.id === get().activeWorkspaceId)
          ? get().activeWorkspaceId
          : (workspaces[0]?.id ?? null);

      set({
        workspaces,
        activeWorkspaceId: targetId,
        connectionEditorDrafts: drafts,
        savedQueryFoldersByWorkspace: queryFoldersMap,
        savedQueryFolders: targetId ? (queryFoldersMap[targetId] ?? []) : [],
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
        savedQueryFolders: get().savedQueryFoldersByWorkspace[workspaceId] ?? [],
        connections,
        savedQueries,
        history,
        schemaNodesByKey: {},
        expandedNodeKeys: {},
        revealRequest: null,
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
          savedQueryFolders: [],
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

  saveWorkspaceFolder: async ({ id, name, parent_id = null }) => {
    const wsId = get().activeWorkspaceId;
    if (!wsId) {
      throw new Error("No active workspace selected.");
    }
    const existing = id ? get().folders.find((f) => f.id === id) : undefined;
    const saved = await saveFolder({
      id: existing?.id ?? "",
      workspace_id: existing?.workspace_id ?? wsId,
      parent_id: existing ? existing.parent_id : parent_id,
      name: name.trim(),
      sort_order: existing?.sort_order ?? get().folders.length,
    });
    set((state) => {
      const exists = state.folders.some((f) => f.id === saved.id);
      const folders = exists
        ? state.folders.map((f) => (f.id === saved.id ? saved : f))
        : [...state.folders, saved];
      const nextExpanded = {
        ...state.expandedNodeKeys,
        [`folder:conn:${saved.id}`]: true,
      };
      if (saved.parent_id) {
        nextExpanded[`folder:conn:${saved.parent_id}`] = true;
      }
      return { folders, expandedNodeKeys: nextExpanded };
    });
    return saved;
  },

  removeWorkspaceFolder: async (folderId) => {
    await deleteFolder(folderId);
    const currentFolders = get().folders;
    const toDelete = new Set<string>([folderId]);
    let added = true;
    while (added) {
      added = false;
      for (const f of currentFolders) {
        if (f.parent_id && toDelete.has(f.parent_id) && !toDelete.has(f.id)) {
          toDelete.add(f.id);
          added = true;
        }
      }
    }
    set((state) => ({
      folders: state.folders.filter((f) => !toDelete.has(f.id)),
      connections: state.connections.map((c) =>
        c.folder_id && toDelete.has(c.folder_id)
          ? { ...c, folder_id: null }
          : c,
      ),
    }));
  },

  moveWorkspaceFolder: async (folderId, parentId) => {
    const folders = get().folders;
    const folder = folders.find((f) => f.id === folderId);
    if (!folder || folder.parent_id === parentId) return;

    if (parentId) {
      if (parentId === folderId) return;
      const byId = new Map(folders.map((f) => [f.id, f]));
      let curr: ConnectionFolder | undefined = byId.get(parentId);
      const seen = new Set<string>();
      while (curr && !seen.has(curr.id)) {
        if (curr.id === folderId) return;
        seen.add(curr.id);
        curr = curr.parent_id ? byId.get(curr.parent_id) : undefined;
      }
    }

    const saved = await saveFolder({
      ...folder,
      parent_id: parentId,
    });
    set((state) => {
      const nextExpanded = { ...state.expandedNodeKeys };
      if (parentId) {
        nextExpanded[`folder:conn:${parentId}`] = true;
      }
      return {
        folders: state.folders.map((f) => (f.id === saved.id ? saved : f)),
        expandedNodeKeys: nextExpanded,
      };
    });
  },

  moveConnectionToFolder: async (connectionId, folderId) => {
    const conn = get().connections.find((c) => c.id === connectionId);
    if (!conn || conn.folder_id === folderId) return;
    await get().saveWorkspaceConnection({
      profile: {
        ...conn,
        folder_id: folderId,
      },
    });
    if (folderId) {
      set((state) => ({
        expandedNodeKeys: {
          ...state.expandedNodeKeys,
          [`folder:conn:${folderId}`]: true,
        },
      }));
    }
  },

  createSavedQueryFolder: async (folderPath) => {
    const wsId = get().activeWorkspaceId;
    const prefixes = expandFolderPrefixes(folderPath);
    if (!wsId || prefixes.length === 0) return;

    const merged = new Set(get().savedQueryFolders);
    const nextExpanded = { ...get().expandedNodeKeys };
    for (const p of prefixes) {
      merged.add(p);
      nextExpanded[`folder:sq:${p}`] = true;
    }
    const nextList = Array.from(merged).sort((a, b) => a.localeCompare(b));
    const nextMap = {
      ...get().savedQueryFoldersByWorkspace,
      [wsId]: nextList,
    };
    set({
      savedQueryFolders: nextList,
      savedQueryFoldersByWorkspace: nextMap,
      expandedNodeKeys: nextExpanded,
    });
    await setPreference(SAVED_QUERY_FOLDERS_PREF_KEY, nextMap);
  },

  renameSavedQueryFolder: async (oldPath, newPath) => {
    const wsId = get().activeWorkspaceId;
    const normOld = normalizeFolderPath(oldPath);
    const normNew = normalizeFolderPath(newPath);
    if (!wsId || !normOld || !normNew || normOld === normNew) return;

    const remap = (path: string): string => {
      if (path === normOld) return normNew;
      if (path.startsWith(`${normOld}/`)) {
        return `${normNew}${path.slice(normOld.length)}`;
      }
      return path;
    };

    const nextSet = new Set<string>();
    for (const existing of get().savedQueryFolders) {
      for (const prefix of expandFolderPrefixes(remap(existing))) {
        nextSet.add(prefix);
      }
    }
    const nextExpanded = { ...get().expandedNodeKeys };
    for (const prefix of expandFolderPrefixes(normNew)) {
      nextSet.add(prefix);
      nextExpanded[`folder:sq:${prefix}`] = true;
    }
    const nextList = Array.from(nextSet).sort((a, b) => a.localeCompare(b));
    const nextMap = {
      ...get().savedQueryFoldersByWorkspace,
      [wsId]: nextList,
    };
    set({
      savedQueryFolders: nextList,
      savedQueryFoldersByWorkspace: nextMap,
      expandedNodeKeys: nextExpanded,
    });
    await setPreference(SAVED_QUERY_FOLDERS_PREF_KEY, nextMap);

    const affected = get().savedQueries.filter((sq) => {
      const f = sq.folder_name ? normalizeFolderPath(sq.folder_name) : "";
      return f === normOld || f.startsWith(`${normOld}/`);
    });
    await Promise.all(
      affected.map((sq) =>
        get().saveWorkspaceQuery({
          ...sq,
          folder_name: remap(normalizeFolderPath(sq.folder_name ?? "")),
        }),
      ),
    );
  },

  removeSavedQueryFolder: async (folderPath) => {
    const wsId = get().activeWorkspaceId;
    const norm = normalizeFolderPath(folderPath);
    if (!wsId || !norm) return;

    const slashIdx = norm.lastIndexOf("/");
    const fallbackParent = slashIdx > 0 ? norm.slice(0, slashIdx) : null;

    const nextList = get()
      .savedQueryFolders.filter(
        (p) => p !== norm && !p.startsWith(`${norm}/`),
      )
      .sort((a, b) => a.localeCompare(b));
    const nextMap = {
      ...get().savedQueryFoldersByWorkspace,
      [wsId]: nextList,
    };
    set({
      savedQueryFolders: nextList,
      savedQueryFoldersByWorkspace: nextMap,
    });
    await setPreference(SAVED_QUERY_FOLDERS_PREF_KEY, nextMap);

    const affected = get().savedQueries.filter((sq) => {
      const f = sq.folder_name ? normalizeFolderPath(sq.folder_name) : "";
      return f === norm || f.startsWith(`${norm}/`);
    });
    await Promise.all(
      affected.map((sq) =>
        get().saveWorkspaceQuery({
          ...sq,
          folder_name: fallbackParent,
        }),
      ),
    );
  },

  moveSavedQueryToFolder: async (queryId, folderPath) => {
    const sq = get().savedQueries.find((q) => q.id === queryId);
    if (!sq) return;
    const normalized = folderPath ? normalizeFolderPath(folderPath) || null : null;
    if ((sq.folder_name ?? null) === normalized) return;
    await get().saveWorkspaceQuery({
      ...sq,
      folder_name: normalized,
    });
    if (normalized) {
      await get().createSavedQueryFolder(normalized);
    }
  },

  toggleFolderExpanded: (folderKey) => {
    set((state) => {
      const current = state.expandedNodeKeys[folderKey] ?? true;
      return {
        expandedNodeKeys: {
          ...state.expandedNodeKeys,
          [folderKey]: !current,
        },
      };
    });
  },

  collapseAllTrees: () => {
    const collapsed: Record<string, boolean> = {};
    for (const f of get().folders) {
      collapsed[`folder:conn:${f.id}`] = false;
    }
    for (const p of get().savedQueryFolders) {
      for (const prefix of expandFolderPrefixes(p)) {
        collapsed[`folder:sq:${prefix}`] = false;
      }
    }
    for (const sq of get().savedQueries) {
      if (sq.folder_name) {
        for (const prefix of expandFolderPrefixes(sq.folder_name)) {
          collapsed[`folder:sq:${prefix}`] = false;
        }
      }
    }
    set({ expandedNodeKeys: collapsed });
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

  revealObjectInTree: async (connectionId, objectId) => {
    const conn = get().connections.find((c) => c.id === connectionId);
    const currentFilter = get().sidebarFilter.trim().toLowerCase();
    if (currentFilter && conn) {
      const matchesConn =
        conn.name.toLowerCase().includes(currentFilter) ||
        conn.engine.toLowerCase().includes(currentFilter) ||
        (conn.database_name?.toLowerCase().includes(currentFilter) ?? false);
      if (!matchesConn) {
        set({ sidebarFilter: "" });
      }
    }

    const rootNodeKey = `${connectionId}:root`;
    set((state) => ({
      expandedNodeKeys: { ...state.expandedNodeKeys, [rootNodeKey]: true },
    }));

    const rootCacheKey = schemaCacheKey(connectionId, null);
    let rootNodes = get().schemaNodesByKey[rootCacheKey];
    if (!rootNodes) {
      rootNodes = await get().loadSchemaNodes(connectionId, null);
    }

    const emitReveal = () => {
      const nextNonce = (get().revealRequest?.nonce ?? 0) + 1;
      set({ revealRequest: { connectionId, objectId, nonce: nextNonce } });
    };

    if (rootNodes.some((n) => n.id === objectId)) {
      emitReveal();
      return;
    }

    let targetContainer: SchemaNode | undefined;

    for (const rootNode of rootNodes) {
      const childKey = schemaCacheKey(connectionId, rootNode.id);
      const cachedChildren = get().schemaNodesByKey[childKey];
      if (cachedChildren?.some((child) => child.id === objectId)) {
        targetContainer = rootNode;
        break;
      }
    }

    if (!targetContainer) {
      targetContainer = rootNodes.find((r) =>
        objectId.startsWith(`${r.id}:`),
      );
    }

    if (!targetContainer) {
      const containerName = extractContainerNameFromObjectId(objectId);
      if (containerName) {
        const lower = containerName.toLowerCase();
        targetContainer = rootNodes.find(
          (r) =>
            r.id.toLowerCase() === `schema:${lower}` ||
            r.id.toLowerCase() === `db:${lower}` ||
            r.name.toLowerCase() === lower,
        );
      }
    }

    if (targetContainer) {
      const containerNodeKey = `${connectionId}:node:${targetContainer.id}`;
      set((state) => ({
        expandedNodeKeys: {
          ...state.expandedNodeKeys,
          [containerNodeKey]: true,
        },
      }));
      const childCacheKey = schemaCacheKey(connectionId, targetContainer.id);
      if (!get().schemaNodesByKey[childCacheKey]) {
        await get().loadSchemaNodes(connectionId, targetContainer.id);
      }
      emitReveal();
      return;
    }

    for (const rootNode of rootNodes) {
      if (!rootNode.has_children) continue;
      const childCacheKey = schemaCacheKey(connectionId, rootNode.id);
      let children = get().schemaNodesByKey[childCacheKey];
      if (!children) {
        children = await get().loadSchemaNodes(connectionId, rootNode.id);
      }
      if (children.some((child) => child.id === objectId)) {
        const containerNodeKey = `${connectionId}:node:${rootNode.id}`;
        set((state) => ({
          expandedNodeKeys: {
            ...state.expandedNodeKeys,
            [containerNodeKey]: true,
          },
        }));
        break;
      }
    }

    emitReveal();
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
