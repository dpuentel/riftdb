import * as Dialog from "@radix-ui/react-dialog";
import {
  Activity,
  ArrowDownAZ,
  ChevronDown,
  ChevronRight,
  ChevronsDownUp,
  Clock,
  Database,
  FileCode2,
  Folder,
  FolderOpen,
  FolderPlus,
  Key,
  Layers,
  LocateFixed,
  Lock,
  Network,
  Pencil,
  Plus,
  Search,
  Table2,
  Trash2,
} from "lucide-react";
import { forwardRef, useEffect, useMemo, useRef, useState } from "react";
import { EngineBadge, EnvBadge } from "@/components/ui/Badges";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Input";
import { Tooltip } from "@/components/ui/Tooltip";
import { RedisKeyTree } from "@/components/sidebar/RedisKeyTree";
import {
  expandFolderPrefixes,
  normalizeFolderPath,
  schemaCacheKey,
  useSettingsStore,
  useTabsStore,
  useToastStore,
  useWorkspaceStore,
} from "@/stores";
import type {
  ConnectionFolder,
  ConnectionProfile,
  SavedQuery,
  SchemaNode,
} from "@/types";

interface SavedQueryFolderTreeNode {
  name: string;
  path: string;
  children: SavedQueryFolderTreeNode[];
  queries: SavedQuery[];
}

function buildSavedQueryFolderTree(
  folderPaths: string[],
  queries: SavedQuery[],
  filter: string,
): { tree: SavedQueryFolderTreeNode[]; rootQueries: SavedQuery[] } {
  interface MutableNode {
    name: string;
    path: string;
    children: Map<string, MutableNode>;
    queries: SavedQuery[];
  }

  const rootChildren = new Map<string, MutableNode>();
  const ensureNode = (rawPath: string): MutableNode | null => {
    const normalized = normalizeFolderPath(rawPath);
    if (!normalized) return null;
    const parts = normalized.split("/");
    let map = rootChildren;
    let current: MutableNode | null = null;
    let acc = "";
    for (const seg of parts) {
      acc = acc ? `${acc}/${seg}` : seg;
      let node = map.get(seg);
      if (!node) {
        node = { name: seg, path: acc, children: new Map(), queries: [] };
        map.set(seg, node);
      }
      current = node;
      map = node.children;
    }
    return current;
  };

  if (!filter) {
    for (const fp of folderPaths) {
      for (const prefix of expandFolderPrefixes(fp)) {
        ensureNode(prefix);
      }
    }
  }

  const rootQueries: SavedQuery[] = [];
  for (const sq of queries) {
    const folderNode = sq.folder_name ? ensureNode(sq.folder_name) : null;
    if (folderNode) {
      folderNode.queries.push(sq);
    } else {
      rootQueries.push(sq);
    }
  }

  if (filter) {
    for (const fp of folderPaths) {
      const norm = normalizeFolderPath(fp);
      if (norm && norm.toLowerCase().includes(filter)) {
        ensureNode(norm);
      }
    }
  }

  const toImmutable = (map: Map<string, MutableNode>): SavedQueryFolderTreeNode[] =>
    Array.from(map.values())
      .sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: "base" }))
      .map((node) => ({
        name: node.name,
        path: node.path,
        children: toImmutable(node.children),
        queries: node.queries,
      }));

  return { tree: toImmutable(rootChildren), rootQueries };
}

function SchemaNodeIcon({ kind }: { kind: SchemaNode["kind"] }) {
  switch (kind) {
    case "database":
    case "schema":
      return <Database className="h-3 w-3 shrink-0 text-[var(--text-muted)]" />;
    case "table":
    case "view":
    case "materialized_view":
      return <Table2 className="h-3 w-3 shrink-0 text-[var(--accent)]" />;
    case "collection":
      return <Layers className="h-3 w-3 shrink-0 text-[var(--engine-mongo)]" />;
    case "key_prefix":
      return <Folder className="h-3 w-3 shrink-0 text-[var(--text-muted)]" />;
    case "key":
      return <Key className="h-3 w-3 shrink-0 text-[var(--engine-redis)]" />;
    default:
      return <FileCode2 className="h-3 w-3 shrink-0 text-[var(--text-muted)]" />;
  }
}

function SchemaTreeBranch({
  connection,
  parentId,
  depth,
  activeObjectId,
}: {
  connection: ConnectionProfile;
  parentId: string | null;
  depth: number;
  activeObjectId: string | null;
}) {
  const cacheKey = schemaCacheKey(connection.id, parentId);
  const nodes = useWorkspaceStore((s) => s.schemaNodesByKey[cacheKey]);
  const expandedNodeKeys = useWorkspaceStore((s) => s.expandedNodeKeys);
  const toggleNodeExpanded = useWorkspaceStore((s) => s.toggleNodeExpanded);
  const defaultExplorerLimit = useSettingsStore((s) => s.defaultExplorerLimit);
  const openTableTab = useTabsStore((s) => s.openTableTab);
  const openErDiagramTab = useTabsStore((s) => s.openErDiagramTab);
  const isSqlConnection =
    connection.engine === "postgres" ||
    connection.engine === "mysql" ||
    connection.engine === "mariadb";

  if (!nodes || nodes.length === 0) return null;

  return (
    <div className="flex flex-col">
      {nodes.map((node) => {
        const nodeKey = `${connection.id}:node:${node.id}`;
        const isExpanded = Boolean(expandedNodeKeys[nodeKey]);
        const isTableLike =
          node.kind === "table" ||
          node.kind === "view" ||
          node.kind === "materialized_view" ||
          node.kind === "collection";
        const isActiveObject =
          activeObjectId !== null && node.id === activeObjectId;

        const nodeButton = (
          <button
            type="button"
            aria-current={isActiveObject ? "page" : undefined}
            onClick={() => {
              if (isTableLike) {
                openTableTab(
                  connection,
                  node.id,
                  node.name,
                  "data",
                  defaultExplorerLimit,
                );
              } else if (node.has_children) {
                void toggleNodeExpanded(nodeKey, connection.id, node.id);
              }
            }}
            className={`flex min-w-0 flex-1 items-center gap-1.5 text-left text-xs cursor-pointer ${
              isActiveObject
                ? "font-medium text-[var(--accent)]"
                : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
            }`}
          >
            <SchemaNodeIcon kind={node.kind} />
            <span className="truncate">{node.name}</span>
            {node.detail && (
              <span className="ml-auto shrink-0 font-mono text-[0.625rem] text-[var(--text-muted)]">
                {node.detail}
              </span>
            )}
          </button>
        );

        return (
          <div key={node.id}>
            <div
              data-connection-id={connection.id}
              data-schema-node-id={node.id}
              data-active-table={isActiveObject ? "true" : undefined}
              style={{ paddingLeft: `${depth * 12 + 4}px` }}
              className={`group flex h-6 items-center gap-1 rounded-[var(--radius-sm)] pr-1 ${
                isActiveObject
                  ? "bg-[var(--accent-soft)] ring-1 ring-inset ring-[var(--accent)]/40"
                  : "hover:bg-[var(--bg-elevated)]"
              }`}
            >
              {node.has_children ? (
                <button
                  type="button"
                  aria-label={`Expand ${node.name}`}
                  onClick={() =>
                    void toggleNodeExpanded(nodeKey, connection.id, node.id)
                  }
                  className="inline-flex h-4 w-4 shrink-0 items-center justify-center rounded text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer"
                >
                  {isExpanded ? (
                    <ChevronDown className="h-3 w-3" />
                  ) : (
                    <ChevronRight className="h-3 w-3" />
                  )}
                </button>
              ) : (
                <span className="w-4 shrink-0" />
              )}

              {isTableLike ? (
                <Tooltip
                  side="right"
                  content={
                    <div className="flex flex-col gap-0.5">
                      <span className="font-mono text-xs break-all text-[var(--text-primary)]">
                        {node.name}
                      </span>
                      {node.detail && (
                        <span className="font-mono text-[0.6875rem] text-[var(--text-muted)]">
                          {node.detail}
                        </span>
                      )}
                    </div>
                  }
                >
                  {nodeButton}
                </Tooltip>
              ) : (
                nodeButton
              )}

              {isSqlConnection &&
                (node.kind === "schema" || node.kind === "database") && (
                  <Tooltip content="Open ER Diagram">
                    <button
                      type="button"
                      aria-label={`Open ER diagram for ${node.name}`}
                      onClick={(e) => {
                        e.stopPropagation();
                        openErDiagramTab(connection, node.name);
                      }}
                      className="inline-flex h-4 w-4 shrink-0 items-center justify-center rounded text-[var(--text-muted)] opacity-0 group-hover:opacity-100 hover:bg-[var(--bg-surface)] hover:text-[var(--accent)] focus:opacity-100 cursor-pointer"
                    >
                      <Network className="h-3 w-3" />
                    </button>
                  </Tooltip>
                )}

              {isTableLike && (
                <Tooltip content="Structure & DDL">
                  <button
                    type="button"
                    aria-label={`Inspect structure of ${node.name}`}
                    onClick={() =>
                      openTableTab(
                        connection,
                        node.id,
                        node.name,
                        "structure",
                        defaultExplorerLimit,
                      )
                    }
                    className="inline-flex h-4 w-4 shrink-0 items-center justify-center rounded text-[var(--text-muted)] opacity-0 group-hover:opacity-100 hover:bg-[var(--bg-surface)] hover:text-[var(--accent)] focus:opacity-100 cursor-pointer"
                  >
                    <FileCode2 className="h-3 w-3" />
                  </button>
                </Tooltip>
              )}
            </div>

            {node.has_children && isExpanded && (
              <SchemaTreeBranch
                connection={connection}
                parentId={node.id}
                depth={depth + 1}
                activeObjectId={activeObjectId}
              />
            )}
          </div>
        );
      })}
    </div>
  );
}

export interface SidebarProps {
  onNewConnection: () => void;
  onEditConnection: (connection: ConnectionProfile) => void;
}

export const Sidebar = forwardRef<HTMLInputElement, SidebarProps>(
  function Sidebar({ onNewConnection, onEditConnection }, ref) {
  const sidebarVisible = useSettingsStore((s) => s.sidebarVisible);
  const setSidebarVisible = useSettingsStore((s) => s.setSidebarVisible);
  const sidebarWidth = useSettingsStore((s) => s.sidebarWidth);
  const setSidebarWidth = useSettingsStore((s) => s.setSidebarWidth);

  const connections = useWorkspaceStore((s) => s.connections);
  const folders = useWorkspaceStore((s) => s.folders);
  const savedQueries = useWorkspaceStore((s) => s.savedQueries);
  const savedQueryFolders = useWorkspaceStore((s) => s.savedQueryFolders);
  const removeWorkspaceQuery = useWorkspaceStore((s) => s.removeWorkspaceQuery);
  const reorderWorkspaceConnections = useWorkspaceStore(
    (s) => s.reorderWorkspaceConnections,
  );
  const sortWorkspaceConnectionsAlphabetically = useWorkspaceStore(
    (s) => s.sortWorkspaceConnectionsAlphabetically,
  );
  const reorderWorkspaceQueries = useWorkspaceStore(
    (s) => s.reorderWorkspaceQueries,
  );
  const sortWorkspaceQueriesAlphabetically = useWorkspaceStore(
    (s) => s.sortWorkspaceQueriesAlphabetically,
  );
  const saveWorkspaceFolder = useWorkspaceStore((s) => s.saveWorkspaceFolder);
  const removeWorkspaceFolder = useWorkspaceStore(
    (s) => s.removeWorkspaceFolder,
  );
  const moveConnectionToFolder = useWorkspaceStore(
    (s) => s.moveConnectionToFolder,
  );
  const createSavedQueryFolder = useWorkspaceStore(
    (s) => s.createSavedQueryFolder,
  );
  const renameSavedQueryFolder = useWorkspaceStore(
    (s) => s.renameSavedQueryFolder,
  );
  const removeSavedQueryFolder = useWorkspaceStore(
    (s) => s.removeSavedQueryFolder,
  );
  const moveSavedQueryToFolder = useWorkspaceStore(
    (s) => s.moveSavedQueryToFolder,
  );
  const toggleFolderExpanded = useWorkspaceStore((s) => s.toggleFolderExpanded);
  const collapseAllTrees = useWorkspaceStore((s) => s.collapseAllTrees);
  const connectionEditorDrafts = useWorkspaceStore(
    (s) => s.connectionEditorDrafts,
  );
  const history = useWorkspaceStore((s) => s.history);
  const deleteHistoryEntry = useWorkspaceStore((s) => s.deleteHistoryEntry);
  const clearWorkspaceHistory = useWorkspaceStore(
    (s) => s.clearWorkspaceHistory,
  );
  const sidebarFilter = useWorkspaceStore((s) => s.sidebarFilter);
  const setSidebarFilter = useWorkspaceStore((s) => s.setSidebarFilter);
  const expandedNodeKeys = useWorkspaceStore((s) => s.expandedNodeKeys);
  const toggleNodeExpanded = useWorkspaceStore((s) => s.toggleNodeExpanded);
  const revealRequest = useWorkspaceStore((s) => s.revealRequest);
  const revealObjectInTree = useWorkspaceStore((s) => s.revealObjectInTree);

  const activeTab = useTabsStore(
    (s) => s.tabs.find((t) => t.id === s.activeTabId) ?? null,
  );
  const openOrFocusConnectionTab = useTabsStore(
    (s) => s.openOrFocusConnectionTab,
  );
  const openNewQueryTab = useTabsStore((s) => s.openNewQueryTab);
  const openMonitorTab = useTabsStore((s) => s.openMonitorTab);
  const openSavedQueryTab = useTabsStore((s) => s.openSavedQueryTab);
  const updateTabQuery = useTabsStore((s) => s.updateTabQuery);
  const pushToast = useToastStore((s) => s.pushToast);

  const [dragConnId, setDragConnId] = useState<string | null>(null);
  const [dragQueryId, setDragQueryId] = useState<string | null>(null);
  const [folderModal, setFolderModal] = useState<
    | { kind: "create-conn"; parentId: string | null; parentLabel?: string }
    | { kind: "rename-conn"; folder: ConnectionFolder }
    | { kind: "create-sq"; parentPath: string | null }
    | { kind: "rename-sq"; oldPath: string; initialSegment: string }
    | null
  >(null);
  const [folderNameDraft, setFolderNameDraft] = useState("");

  const widthRef = useRef(sidebarWidth);
  widthRef.current = sidebarWidth;
  const treeScrollRef = useRef<HTMLDivElement>(null);

  const activeTableTarget =
    activeTab &&
    (activeTab.kind === "table" || activeTab.kind === "structure") &&
    activeTab.connectionId &&
    activeTab.objectId
      ? { connectionId: activeTab.connectionId, objectId: activeTab.objectId }
      : null;

  useEffect(() => {
    if (!revealRequest) return;
    let raf2 = 0;
    const raf1 = requestAnimationFrame(() => {
      raf2 = requestAnimationFrame(() => {
        const container = treeScrollRef.current;
        if (!container) return;
        const candidates =
          container.querySelectorAll<HTMLElement>("[data-schema-node-id]");
        for (const el of candidates) {
          if (
            el.dataset.connectionId === revealRequest.connectionId &&
            el.dataset.schemaNodeId === revealRequest.objectId
          ) {
            if (typeof el.scrollIntoView === "function") {
              el.scrollIntoView({ block: "center", behavior: "smooth" });
            }
            break;
          }
        }
      });
    });
    return () => {
      cancelAnimationFrame(raf1);
      if (raf2) cancelAnimationFrame(raf2);
    };
  }, [revealRequest]);

  const queryFilter = sidebarFilter.trim().toLowerCase();
  const filteredConnections = useMemo(
    () =>
      connections.filter((c) => {
        if (!queryFilter) return true;
        return (
          c.name.toLowerCase().includes(queryFilter) ||
          c.engine.toLowerCase().includes(queryFilter) ||
          (c.database_name?.toLowerCase().includes(queryFilter) ?? false)
        );
      }),
    [connections, queryFilter],
  );

  const filteredSaved = useMemo(
    () =>
      savedQueries.filter((q) => {
        if (!queryFilter) return true;
        return (
          q.title.toLowerCase().includes(queryFilter) ||
          q.body.toLowerCase().includes(queryFilter) ||
          (q.target_table?.toLowerCase().includes(queryFilter) ?? false) ||
          (q.folder_name?.toLowerCase().includes(queryFilter) ?? false)
        );
      }),
    [savedQueries, queryFilter],
  );

  const folderIds = useMemo(
    () => new Set(folders.map((f) => f.id)),
    [folders],
  );
  const rootConnections = useMemo(
    () =>
      filteredConnections.filter(
        (c) => !c.folder_id || !folderIds.has(c.folder_id),
      ),
    [filteredConnections, folderIds],
  );
  const savedQueryTree = useMemo(
    () =>
      buildSavedQueryFolderTree(savedQueryFolders, filteredSaved, queryFilter),
    [savedQueryFolders, filteredSaved, queryFilter],
  );

  if (!sidebarVisible) return null;

  const openFolderPrompt = (
    modal: NonNullable<typeof folderModal>,
    initialName: string,
  ) => {
    setFolderModal(modal);
    setFolderNameDraft(initialName);
  };

  const handleFolderPromptSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!folderModal) return;
    const trimmed = folderNameDraft.trim().replace(/\//g, "-");
    if (!trimmed) return;

    try {
      if (folderModal.kind === "create-conn") {
        await saveWorkspaceFolder({
          name: trimmed,
          parent_id: folderModal.parentId,
        });
      } else if (folderModal.kind === "rename-conn") {
        await saveWorkspaceFolder({
          id: folderModal.folder.id,
          name: trimmed,
          parent_id: folderModal.folder.parent_id,
        });
      } else if (folderModal.kind === "create-sq") {
        const nextPath = folderModal.parentPath
          ? `${folderModal.parentPath}/${trimmed}`
          : trimmed;
        await createSavedQueryFolder(nextPath);
      } else if (folderModal.kind === "rename-sq") {
        const slashIdx = folderModal.oldPath.lastIndexOf("/");
        const nextPath =
          slashIdx > 0
            ? `${folderModal.oldPath.slice(0, slashIdx)}/${trimmed}`
            : trimmed;
        await renameSavedQueryFolder(folderModal.oldPath, nextPath);
      }
      setFolderModal(null);
    } catch (err) {
      pushToast({
        variant: "error",
        title: "Folder operation failed",
        description: err instanceof Error ? err.message : String(err),
      });
    }
  };

  const startResize = (e: React.PointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    const startX = e.clientX;
    const startWidth = widthRef.current;

    const onMove = (ev: PointerEvent) => {
      setSidebarWidth(startWidth + (ev.clientX - startX));
    };

    const onUp = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
    };

    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  };

  const moveIdOrder = (ids: string[], sourceId: string, targetId: string) => {
    const from = ids.indexOf(sourceId);
    const to = ids.indexOf(targetId);
    if (from < 0 || to < 0 || from === to) return null;
    const next = [...ids];
    const [moved] = next.splice(from, 1);
    if (!moved) return null;
    next.splice(to, 0, moved);
    return next;
  };

  return (
    <aside
      aria-label="Database explorer sidebar"
      style={{ width: `${sidebarWidth}px` }}
      className="relative flex h-full shrink-0 flex-col border-r border-[var(--border-subtle)] bg-[var(--bg-base)] select-none"
    >
      {/* Filter + Collapse All */}
      <div className="border-b border-[var(--border-subtle)] p-2">
        <div className="flex items-center gap-1.5">
          <div className="relative flex min-w-0 flex-1 items-center">
            <Search className="pointer-events-none absolute left-2 h-3.5 w-3.5 text-[var(--text-muted)]" />
            <Input
              ref={ref}
              data-testid="sidebar-filter"
              aria-label="Filter connections and queries"
              value={sidebarFilter}
              onChange={(e) => setSidebarFilter(e.target.value)}
              placeholder="Filter connections, queries..."
              className="pl-7"
            />
          </div>
          <Tooltip content="Collapse All Trees">
            <button
              type="button"
              aria-label="Collapse All Trees"
              data-testid="sidebar-collapse-all-trees"
              onClick={collapseAllTrees}
              className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-muted)] hover:bg-[var(--bg-elevated)] hover:text-[var(--text-primary)] cursor-pointer"
            >
              <ChevronsDownUp className="h-3.5 w-3.5" />
            </button>
          </Tooltip>
        </div>
      </div>

      {/* Scrollable tree */}
      <div
        ref={treeScrollRef}
        className="min-h-0 flex-1 overflow-y-auto px-1.5 py-2 space-y-4"
      >
        {/* Connections */}
        <section>
          <div
            onDragOver={(e) => {
              if (!queryFilter && dragConnId) e.preventDefault();
            }}
            onDrop={(e) => {
              e.preventDefault();
              if (!queryFilter && dragConnId) {
                void moveConnectionToFolder(dragConnId, null);
              }
              setDragConnId(null);
            }}
            className="mb-1 flex items-center justify-between px-1.5 text-[0.6875rem] font-medium uppercase tracking-wider text-[var(--text-muted)]"
          >
            <span>Connections</span>
            <div className="flex items-center gap-1">
              <span className="tabular-nums font-mono">
                {filteredConnections.length}
              </span>
              {activeTableTarget && (
                <Tooltip content="Locate Active Table in Tree">
                  <button
                    type="button"
                    aria-label="Locate Active Table in Tree"
                    data-testid="sidebar-locate-active-table"
                    onClick={() => {
                      setSidebarVisible(true);
                      void revealObjectInTree(
                        activeTableTarget.connectionId,
                        activeTableTarget.objectId,
                      );
                    }}
                    className="inline-flex h-4 w-4 items-center justify-center rounded text-[var(--accent)] hover:bg-[var(--bg-elevated)] cursor-pointer"
                  >
                    <LocateFixed className="h-3 w-3" />
                  </button>
                </Tooltip>
              )}
              {connections.length > 1 && (
                <Tooltip content="Sort Connections A-Z">
                  <button
                    type="button"
                    aria-label="Sort Connections A-Z"
                    onClick={() => void sortWorkspaceConnectionsAlphabetically()}
                    className="inline-flex h-4 w-4 items-center justify-center rounded text-[var(--text-muted)] hover:bg-[var(--bg-elevated)] hover:text-[var(--accent)] cursor-pointer"
                  >
                    <ArrowDownAZ className="h-3 w-3" />
                  </button>
                </Tooltip>
              )}
              <Tooltip content="New Connection Folder">
                <button
                  type="button"
                  aria-label="New Connection Folder"
                  data-testid="sidebar-new-connection-folder"
                  onClick={() =>
                    openFolderPrompt({ kind: "create-conn", parentId: null }, "")
                  }
                  className="inline-flex h-4 w-4 items-center justify-center rounded text-[var(--text-muted)] hover:bg-[var(--bg-elevated)] hover:text-[var(--accent)] cursor-pointer"
                >
                  <FolderPlus className="h-3 w-3" />
                </button>
              </Tooltip>
              <Tooltip content="Workspace Health Monitor">
                <button
                  type="button"
                  aria-label="Workspace Health Monitor"
                  onClick={() => openMonitorTab(null)}
                  className="inline-flex h-4 w-4 items-center justify-center rounded text-[var(--text-muted)] hover:bg-[var(--bg-elevated)] hover:text-[var(--accent)] cursor-pointer"
                >
                  <Activity className="h-3 w-3" />
                </button>
              </Tooltip>
              <Tooltip content="New Connection">
                <button
                  type="button"
                  aria-label="New Connection"
                  onClick={onNewConnection}
                  className="inline-flex h-4 w-4 items-center justify-center rounded text-[var(--text-muted)] hover:bg-[var(--bg-elevated)] hover:text-[var(--accent)] cursor-pointer"
                >
                  <Plus className="h-3 w-3" />
                </button>
              </Tooltip>
            </div>
          </div>
          <div className="flex flex-col gap-0.5">
            {(() => {
              const renderConnectionItem = (
                conn: ConnectionProfile,
                depth: number,
              ) => {
                const rootKey = `${conn.id}:root`;
                const isExpanded = Boolean(expandedNodeKeys[rootKey]);
                return (
                  <div
                    key={conn.id}
                    data-testid={`sidebar-connection-${conn.id}`}
                    style={
                      depth > 0 ? { paddingLeft: `${depth * 12}px` } : undefined
                    }
                    draggable={!queryFilter}
                    onDragStart={() => setDragConnId(conn.id)}
                    onDragOver={(e) => {
                      if (!queryFilter && dragConnId && dragConnId !== conn.id) {
                        e.preventDefault();
                      }
                    }}
                    onDrop={(e) => {
                      e.preventDefault();
                      if (!queryFilter && dragConnId && dragConnId !== conn.id) {
                        const nextOrder = moveIdOrder(
                          connections.map((c) => c.id),
                          dragConnId,
                          conn.id,
                        );
                        if (nextOrder) {
                          void reorderWorkspaceConnections(nextOrder);
                        }
                      }
                      setDragConnId(null);
                    }}
                    onDragEnd={() => setDragConnId(null)}
                  >
                    <div className="group flex h-7 items-center gap-1 rounded-[var(--radius-sm)] px-1 hover:bg-[var(--bg-elevated)]">
                      <button
                        type="button"
                        aria-label={`Expand ${conn.name}`}
                        onClick={() => {
                          void toggleNodeExpanded(
                            rootKey,
                            conn.id,
                            null,
                          ).catch((err: unknown) => {
                            pushToast({
                              variant: "error",
                              title: `Failed loading schema for ${conn.name}`,
                              description:
                                err instanceof Error
                                  ? err.message
                                  : String(err),
                            });
                          });
                        }}
                        className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer"
                      >
                        {isExpanded ? (
                          <ChevronDown className="h-3.5 w-3.5" />
                        ) : (
                          <ChevronRight className="h-3.5 w-3.5" />
                        )}
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          openOrFocusConnectionTab(
                            conn,
                            connectionEditorDrafts[conn.id] ?? null,
                          )
                        }
                        className="flex min-w-0 flex-1 items-center gap-1.5 text-left text-xs text-[var(--text-primary)] cursor-pointer"
                      >
                        <EngineBadge engine={conn.engine} />
                        <span className="truncate">{conn.name}</span>
                        {activeTableTarget?.connectionId === conn.id &&
                          !isExpanded && (
                            <span
                              aria-hidden="true"
                              className="h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--accent)]"
                            />
                          )}
                        {conn.read_only && (
                          <Lock className="h-3 w-3 shrink-0 text-[var(--text-muted)]" />
                        )}
                        <span className="ml-auto shrink-0">
                          <EnvBadge environment={conn.environment} />
                        </span>
                      </button>
                      <Tooltip content={`Monitor ${conn.name}`}>
                        <button
                          type="button"
                          aria-label={`Monitor ${conn.name}`}
                          onClick={() => openMonitorTab(conn)}
                          className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded text-[var(--text-muted)] opacity-0 group-hover:opacity-100 hover:bg-[var(--bg-surface)] hover:text-[var(--accent)] focus:opacity-100 cursor-pointer"
                        >
                          <Activity className="h-3 w-3" />
                        </button>
                      </Tooltip>
                      <Tooltip content={`Edit ${conn.name}`}>
                        <button
                          type="button"
                          aria-label={`Edit ${conn.name}`}
                          onClick={() => onEditConnection(conn)}
                          className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded text-[var(--text-muted)] opacity-0 group-hover:opacity-100 hover:bg-[var(--bg-surface)] hover:text-[var(--text-primary)] focus:opacity-100 cursor-pointer"
                        >
                          <Pencil className="h-3 w-3" />
                        </button>
                      </Tooltip>
                    </div>

                    {isExpanded &&
                      (conn.engine === "redis" ? (
                        <RedisKeyTree connection={conn} />
                      ) : (
                        <SchemaTreeBranch
                          connection={conn}
                          parentId={null}
                          depth={1}
                          activeObjectId={
                            activeTableTarget?.connectionId === conn.id
                              ? activeTableTarget.objectId
                              : null
                          }
                        />
                      ))}
                  </div>
                );
              };

              const hasMatchingConnDescendant = (
                folderId: string,
              ): boolean => {
                if (
                  filteredConnections.some((c) => c.folder_id === folderId)
                ) {
                  return true;
                }
                return folders
                  .filter((f) => f.parent_id === folderId)
                  .some((child) => hasMatchingConnDescendant(child.id));
              };

              const renderConnFolderBranch = (
                parentId: string | null,
                depth: number,
              ) => {
                const siblingFolders = folders
                  .filter((f) => {
                    if (parentId === null) {
                      return !f.parent_id || !folderIds.has(f.parent_id);
                    }
                    return f.parent_id === parentId;
                  })
                  .filter((f) => {
                    if (!queryFilter) return true;
                    return (
                      f.name.toLowerCase().includes(queryFilter) ||
                      hasMatchingConnDescendant(f.id)
                    );
                  })
                  .sort(
                    (a, b) =>
                      a.sort_order - b.sort_order ||
                      a.name.localeCompare(b.name, undefined, {
                        sensitivity: "base",
                      }),
                  );

                return siblingFolders.map((folder) => {
                  const folderKey = `folder:conn:${folder.id}`;
                  const isFolderOpen =
                    queryFilter.length > 0 ||
                    (expandedNodeKeys[folderKey] ?? true);
                  const folderConns = filteredConnections.filter(
                    (c) => c.folder_id === folder.id,
                  );

                  return (
                    <div
                      key={folder.id}
                      data-testid={`sidebar-conn-folder-${folder.id}`}
                    >
                      <div
                        style={{ paddingLeft: `${depth * 12 + 4}px` }}
                        onDragOver={(e) => {
                          if (!queryFilter && dragConnId) e.preventDefault();
                        }}
                        onDrop={(e) => {
                          e.preventDefault();
                          if (!queryFilter && dragConnId) {
                            void moveConnectionToFolder(dragConnId, folder.id);
                          }
                          setDragConnId(null);
                        }}
                        className="group flex h-7 items-center gap-1 rounded-[var(--radius-sm)] pr-1 hover:bg-[var(--bg-elevated)]"
                      >
                        <button
                          type="button"
                          aria-label={`Toggle folder ${folder.name}`}
                          onClick={() => toggleFolderExpanded(folderKey)}
                          className="inline-flex h-4 w-4 shrink-0 items-center justify-center rounded text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer"
                        >
                          {isFolderOpen ? (
                            <ChevronDown className="h-3 w-3" />
                          ) : (
                            <ChevronRight className="h-3 w-3" />
                          )}
                        </button>
                        <button
                          type="button"
                          onClick={() => toggleFolderExpanded(folderKey)}
                          className="flex min-w-0 flex-1 items-center gap-1.5 text-left text-xs font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
                        >
                          {isFolderOpen ? (
                            <FolderOpen className="h-3.5 w-3.5 shrink-0 text-[var(--accent)]" />
                          ) : (
                            <Folder className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" />
                          )}
                          <span className="truncate">{folder.name}</span>
                        </button>
                        <Tooltip content={`New Subfolder in ${folder.name}`}>
                          <button
                            type="button"
                            aria-label={`New Subfolder in ${folder.name}`}
                            onClick={() =>
                              openFolderPrompt(
                                {
                                  kind: "create-conn",
                                  parentId: folder.id,
                                  parentLabel: folder.name,
                                },
                                "",
                              )
                            }
                            className="inline-flex h-4 w-4 shrink-0 items-center justify-center rounded text-[var(--text-muted)] opacity-0 group-hover:opacity-100 hover:bg-[var(--bg-surface)] hover:text-[var(--accent)] focus:opacity-100 cursor-pointer"
                          >
                            <FolderPlus className="h-3 w-3" />
                          </button>
                        </Tooltip>
                        <Tooltip content={`Rename ${folder.name}`}>
                          <button
                            type="button"
                            aria-label={`Rename ${folder.name}`}
                            onClick={() =>
                              openFolderPrompt(
                                { kind: "rename-conn", folder },
                                folder.name,
                              )
                            }
                            className="inline-flex h-4 w-4 shrink-0 items-center justify-center rounded text-[var(--text-muted)] opacity-0 group-hover:opacity-100 hover:bg-[var(--bg-surface)] hover:text-[var(--text-primary)] focus:opacity-100 cursor-pointer"
                          >
                            <Pencil className="h-3 w-3" />
                          </button>
                        </Tooltip>
                        <Tooltip content={`Delete ${folder.name}`}>
                          <button
                            type="button"
                            aria-label={`Delete ${folder.name}`}
                            onClick={() => void removeWorkspaceFolder(folder.id)}
                            className="inline-flex h-4 w-4 shrink-0 items-center justify-center rounded text-[var(--text-muted)] opacity-0 group-hover:opacity-100 hover:bg-[var(--bg-surface)] hover:text-[var(--status-danger)] focus:opacity-100 cursor-pointer"
                          >
                            <Trash2 className="h-3 w-3" />
                          </button>
                        </Tooltip>
                      </div>

                      {isFolderOpen && (
                        <div>
                          {renderConnFolderBranch(folder.id, depth + 1)}
                          {folderConns.map((conn) =>
                            renderConnectionItem(conn, depth + 1),
                          )}
                        </div>
                      )}
                    </div>
                  );
                });
              };

              return (
                <>
                  {renderConnFolderBranch(null, 0)}
                  {rootConnections.map((conn) => renderConnectionItem(conn, 0))}
                </>
              );
            })()}
            {filteredConnections.length === 0 && folders.length === 0 && (
              <p className="px-2 py-1 text-xs text-[var(--text-muted)]">
                No matching connections.
              </p>
            )}
          </div>
        </section>

        {/* Saved Queries */}
        <section>
          <div
            onDragOver={(e) => {
              if (!queryFilter && dragQueryId) e.preventDefault();
            }}
            onDrop={(e) => {
              e.preventDefault();
              if (!queryFilter && dragQueryId) {
                void moveSavedQueryToFolder(dragQueryId, null);
              }
              setDragQueryId(null);
            }}
            className="mb-1 flex items-center justify-between px-1.5 text-[0.6875rem] font-medium uppercase tracking-wider text-[var(--text-muted)]"
          >
            <span>Saved Queries</span>
            <div className="flex items-center gap-1">
              <span className="tabular-nums font-mono">
                {filteredSaved.length}
              </span>
              {savedQueries.length > 1 && (
                <Tooltip content="Sort Saved Queries A-Z">
                  <button
                    type="button"
                    aria-label="Sort Saved Queries A-Z"
                    onClick={() => void sortWorkspaceQueriesAlphabetically()}
                    className="inline-flex h-4 w-4 items-center justify-center rounded text-[var(--text-muted)] hover:bg-[var(--bg-elevated)] hover:text-[var(--accent)] cursor-pointer"
                  >
                    <ArrowDownAZ className="h-3 w-3" />
                  </button>
                </Tooltip>
              )}
              <Tooltip content="New Query Folder">
                <button
                  type="button"
                  aria-label="New Query Folder"
                  data-testid="sidebar-new-query-folder"
                  onClick={() =>
                    openFolderPrompt({ kind: "create-sq", parentPath: null }, "")
                  }
                  className="inline-flex h-4 w-4 items-center justify-center rounded text-[var(--text-muted)] hover:bg-[var(--bg-elevated)] hover:text-[var(--accent)] cursor-pointer"
                >
                  <FolderPlus className="h-3 w-3" />
                </button>
              </Tooltip>
            </div>
          </div>
          <div className="flex flex-col gap-0.5">
            {(() => {
              const renderSavedQueryItem = (
                sq: SavedQuery,
                depth: number,
              ) => {
                const conn =
                  connections.find((c) => c.id === sq.connection_id) ?? null;
                return (
                  <div
                    key={sq.id}
                    data-testid={`sidebar-saved-query-${sq.id}`}
                    style={
                      depth > 0 ? { paddingLeft: `${depth * 12 + 8}px` } : undefined
                    }
                    draggable={!queryFilter}
                    onDragStart={() => setDragQueryId(sq.id)}
                    onDragOver={(e) => {
                      if (!queryFilter && dragQueryId && dragQueryId !== sq.id) {
                        e.preventDefault();
                      }
                    }}
                    onDrop={(e) => {
                      e.preventDefault();
                      if (!queryFilter && dragQueryId && dragQueryId !== sq.id) {
                        const nextOrder = moveIdOrder(
                          savedQueries.map((q) => q.id),
                          dragQueryId,
                          sq.id,
                        );
                        if (nextOrder) {
                          void reorderWorkspaceQueries(nextOrder);
                        }
                      }
                      setDragQueryId(null);
                    }}
                    onDragEnd={() => setDragQueryId(null)}
                    className={`group flex h-7 items-center gap-1 rounded-[var(--radius-sm)] ${
                      depth > 0 ? "pr-2" : "px-2"
                    } hover:bg-[var(--bg-elevated)]`}
                  >
                    <Tooltip
                      side="right"
                      content={
                        <div className="flex flex-col gap-0.5">
                          <span className="font-medium text-[var(--text-primary)]">
                            {sq.title}
                          </span>
                          {sq.target_table && (
                            <span className="font-mono text-[0.6875rem] text-[var(--accent)]">
                              Table: {sq.target_table}
                            </span>
                          )}
                          {sq.folder_name && (
                            <span className="font-mono text-[0.6875rem] text-[var(--text-muted)]">
                              Folder: {sq.folder_name}
                            </span>
                          )}
                        </div>
                      }
                    >
                      <button
                        type="button"
                        onClick={() => openSavedQueryTab(sq, conn)}
                        className="flex min-w-0 flex-1 items-center gap-1.5 text-left text-xs text-[var(--text-secondary)] group-hover:text-[var(--text-primary)] cursor-pointer"
                      >
                        <FileCode2 className="h-3.5 w-3.5 shrink-0 text-[var(--accent)]" />
                        <span className="truncate">{sq.title}</span>
                        {sq.target_table && (
                          <span className="ml-auto max-w-24 truncate font-mono text-[0.625rem] text-[var(--text-muted)]">
                            {sq.target_table}
                          </span>
                        )}
                      </button>
                    </Tooltip>
                    <Tooltip content={`Delete ${sq.title}`}>
                      <button
                        type="button"
                        aria-label={`Delete ${sq.title}`}
                        onClick={() => void removeWorkspaceQuery(sq.id)}
                        className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded text-[var(--text-muted)] opacity-0 group-hover:opacity-100 hover:bg-[var(--bg-surface)] hover:text-[var(--status-danger)] focus:opacity-100 cursor-pointer"
                      >
                        <Trash2 className="h-3 w-3" />
                      </button>
                    </Tooltip>
                  </div>
                );
              };

              const renderQueryFolderBranch = (
                nodes: SavedQueryFolderTreeNode[],
                depth: number,
              ): React.ReactNode =>
                nodes.map((node) => {
                  const folderKey = `folder:sq:${node.path}`;
                  const isFolderOpen =
                    queryFilter.length > 0 ||
                    (expandedNodeKeys[folderKey] ?? true);
                  return (
                    <div
                      key={node.path}
                      data-testid={`sidebar-query-folder-${node.path}`}
                    >
                      <div
                        style={{ paddingLeft: `${depth * 12 + 4}px` }}
                        onDragOver={(e) => {
                          if (!queryFilter && dragQueryId) e.preventDefault();
                        }}
                        onDrop={(e) => {
                          e.preventDefault();
                          if (!queryFilter && dragQueryId) {
                            void moveSavedQueryToFolder(dragQueryId, node.path);
                          }
                          setDragQueryId(null);
                        }}
                        className="group flex h-7 items-center gap-1 rounded-[var(--radius-sm)] pr-1 hover:bg-[var(--bg-elevated)]"
                      >
                        <button
                          type="button"
                          aria-label={`Toggle query folder ${node.name}`}
                          onClick={() => toggleFolderExpanded(folderKey)}
                          className="inline-flex h-4 w-4 shrink-0 items-center justify-center rounded text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer"
                        >
                          {isFolderOpen ? (
                            <ChevronDown className="h-3 w-3" />
                          ) : (
                            <ChevronRight className="h-3 w-3" />
                          )}
                        </button>
                        <button
                          type="button"
                          onClick={() => toggleFolderExpanded(folderKey)}
                          className="flex min-w-0 flex-1 items-center gap-1.5 text-left text-xs font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
                        >
                          {isFolderOpen ? (
                            <FolderOpen className="h-3.5 w-3.5 shrink-0 text-[var(--accent)]" />
                          ) : (
                            <Folder className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" />
                          )}
                          <span className="truncate">{node.name}</span>
                        </button>
                        <Tooltip content={`New Subfolder in ${node.name}`}>
                          <button
                            type="button"
                            aria-label={`New Subfolder in ${node.name}`}
                            onClick={() =>
                              openFolderPrompt(
                                { kind: "create-sq", parentPath: node.path },
                                "",
                              )
                            }
                            className="inline-flex h-4 w-4 shrink-0 items-center justify-center rounded text-[var(--text-muted)] opacity-0 group-hover:opacity-100 hover:bg-[var(--bg-surface)] hover:text-[var(--accent)] focus:opacity-100 cursor-pointer"
                          >
                            <FolderPlus className="h-3 w-3" />
                          </button>
                        </Tooltip>
                        <Tooltip content={`Rename ${node.name}`}>
                          <button
                            type="button"
                            aria-label={`Rename ${node.name}`}
                            onClick={() =>
                              openFolderPrompt(
                                {
                                  kind: "rename-sq",
                                  oldPath: node.path,
                                  initialSegment: node.name,
                                },
                                node.name,
                              )
                            }
                            className="inline-flex h-4 w-4 shrink-0 items-center justify-center rounded text-[var(--text-muted)] opacity-0 group-hover:opacity-100 hover:bg-[var(--bg-surface)] hover:text-[var(--text-primary)] focus:opacity-100 cursor-pointer"
                          >
                            <Pencil className="h-3 w-3" />
                          </button>
                        </Tooltip>
                        <Tooltip content={`Delete ${node.name}`}>
                          <button
                            type="button"
                            aria-label={`Delete ${node.name}`}
                            onClick={() =>
                              void removeSavedQueryFolder(node.path)
                            }
                            className="inline-flex h-4 w-4 shrink-0 items-center justify-center rounded text-[var(--text-muted)] opacity-0 group-hover:opacity-100 hover:bg-[var(--bg-surface)] hover:text-[var(--status-danger)] focus:opacity-100 cursor-pointer"
                          >
                            <Trash2 className="h-3 w-3" />
                          </button>
                        </Tooltip>
                      </div>

                      {isFolderOpen && (
                        <div>
                          {renderQueryFolderBranch(node.children, depth + 1)}
                          {node.queries.map((sq) =>
                            renderSavedQueryItem(sq, depth + 1),
                          )}
                        </div>
                      )}
                    </div>
                  );
                });

              return (
                <>
                  {renderQueryFolderBranch(savedQueryTree.tree, 0)}
                  {savedQueryTree.rootQueries.map((sq) =>
                    renderSavedQueryItem(sq, 0),
                  )}
                </>
              );
            })()}
          </div>
        </section>

        {/* Recent History */}
        <section>
          <div className="mb-1 flex items-center justify-between px-1.5 text-[0.6875rem] font-medium uppercase tracking-wider text-[var(--text-muted)]">
            <span>History</span>
            <div className="flex items-center gap-1">
              <span className="tabular-nums font-mono">{history.length}</span>
              {history.length > 0 && (
                <Tooltip content="Clear Query History">
                  <button
                    type="button"
                    aria-label="Clear query history"
                    onClick={() => {
                      void clearWorkspaceHistory().then(() => {
                        pushToast({
                          variant: "info",
                          title: "Execution history cleared",
                        });
                      });
                    }}
                    className="inline-flex h-4 w-4 items-center justify-center rounded text-[var(--text-muted)] hover:bg-[var(--bg-elevated)] hover:text-[var(--status-danger)] cursor-pointer"
                  >
                    <Trash2 className="h-3 w-3" />
                  </button>
                </Tooltip>
              )}
            </div>
          </div>
          <div className="flex flex-col gap-0.5">
            {history.slice(0, 12).map((entry) => {
              const conn =
                connections.find((c) => c.id === entry.connection_id) ?? null;
              return (
                <div
                  key={entry.id}
                  data-testid={`sidebar-history-${entry.id}`}
                  className="group flex h-7 items-center gap-1 rounded-[var(--radius-sm)] px-1 hover:bg-[var(--bg-elevated)]"
                >
                  <button
                    type="button"
                    onClick={() => {
                      const tab = openNewQueryTab(conn);
                      updateTabQuery(tab.id, entry.body);
                    }}
                    className="flex min-w-0 flex-1 items-center gap-1.5 px-1 text-left text-xs text-[var(--text-secondary)] group-hover:text-[var(--text-primary)] cursor-pointer"
                  >
                    <Clock className="h-3 w-3 shrink-0 text-[var(--text-muted)]" />
                    <span className="truncate font-mono text-[0.6875rem]">
                      {entry.body}
                    </span>
                    <span className="ml-auto shrink-0 tabular-nums font-mono text-[0.625rem] text-[var(--text-muted)]">
                      {entry.duration_ms}ms
                    </span>
                  </button>
                  <Tooltip content="Delete history entry">
                    <button
                      type="button"
                      aria-label={`Delete history entry ${entry.id}`}
                      onClick={() => void deleteHistoryEntry(entry.id)}
                      className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded text-[var(--text-muted)] opacity-0 group-hover:opacity-100 hover:bg-[var(--bg-surface)] hover:text-[var(--status-danger)] focus:opacity-100 cursor-pointer"
                    >
                      <Trash2 className="h-3 w-3" />
                    </button>
                  </Tooltip>
                </div>
              );
            })}
            {history.length === 0 && (
              <p className="px-2 py-1 text-xs text-[var(--text-muted)]">
                No executed queries yet.
              </p>
            )}
          </div>
        </section>
      </div>

      {/* Right resize handle */}
      <div
        role="separator"
        aria-orientation="vertical"
        aria-label="Resize sidebar"
        onPointerDown={startResize}
        className="absolute top-0 right-0 bottom-0 w-1 cursor-ew-resize hover:bg-[var(--accent)]"
      />

      {/* Folder Create / Rename Dialog */}
      <Dialog.Root
        open={folderModal !== null}
        onOpenChange={(open) => {
          if (!open) setFolderModal(null);
        }}
      >
        <Dialog.Portal>
          <Dialog.Overlay className="fixed inset-0 z-40 bg-black/55 backdrop-blur-[1px]" />
          <Dialog.Content
            aria-label={
              folderModal?.kind === "rename-conn" ||
              folderModal?.kind === "rename-sq"
                ? "Rename Folder"
                : "New Folder"
            }
            className="fixed inset-0 m-auto z-50 h-fit w-[360px] max-w-[calc(100vw-2rem)] rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4 text-[var(--text-primary)] shadow-2xl"
          >
            <Dialog.Title className="text-sm font-semibold">
              {folderModal?.kind === "rename-conn" ||
              folderModal?.kind === "rename-sq"
                ? "Rename Folder"
                : folderModal?.kind === "create-sq"
                  ? folderModal.parentPath
                    ? `New Subfolder in ${folderModal.parentPath}`
                    : "New Query Folder"
                  : folderModal?.kind === "create-conn" &&
                      folderModal.parentLabel
                    ? `New Subfolder in ${folderModal.parentLabel}`
                    : "New Connection Folder"}
            </Dialog.Title>
            <Dialog.Description className="mt-1 text-xs text-[var(--text-secondary)]">
              Enter a folder name to organize items in the sidebar.
            </Dialog.Description>
            <form
              onSubmit={(e) => void handleFolderPromptSubmit(e)}
              className="mt-3 space-y-3"
            >
              <Input
                autoFocus
                data-testid="folder-name-input"
                aria-label="Folder name"
                value={folderNameDraft}
                onChange={(e) => setFolderNameDraft(e.target.value)}
                placeholder="e.g. Production or Analytics"
              />
              <div className="flex justify-end gap-2">
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={() => setFolderModal(null)}
                >
                  Cancel
                </Button>
                <Button
                  type="submit"
                  variant="primary"
                  size="sm"
                  disabled={!folderNameDraft.trim()}
                >
                  Save
                </Button>
              </div>
            </form>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>
    </aside>
  );
});
