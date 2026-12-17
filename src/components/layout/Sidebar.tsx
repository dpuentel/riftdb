import {
  Activity,
  ArrowDownAZ,
  ChevronDown,
  ChevronRight,
  Clock,
  Database,
  FileCode2,
  Folder,
  Key,
  Layers,
  Lock,
  Network,
  Pencil,
  Plus,
  Search,
  Table2,
  Trash2,
} from "lucide-react";
import { forwardRef, useRef, useState } from "react";
import { EngineBadge, EnvBadge } from "@/components/ui/Badges";
import { Input } from "@/components/ui/Input";
import { Tooltip } from "@/components/ui/Tooltip";
import { RedisKeyTree } from "@/components/sidebar/RedisKeyTree";
import {
  schemaCacheKey,
  useSettingsStore,
  useTabsStore,
  useToastStore,
  useWorkspaceStore,
} from "@/stores";
import type { ConnectionProfile, SchemaNode } from "@/types";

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
}: {
  connection: ConnectionProfile;
  parentId: string | null;
  depth: number;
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

        return (
          <div key={node.id}>
            <div
              style={{ paddingLeft: `${depth * 12 + 4}px` }}
              className="group flex h-6 items-center gap-1 rounded-[var(--radius-sm)] pr-1 hover:bg-[var(--bg-elevated)]"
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

              <button
                type="button"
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
                className="flex min-w-0 flex-1 items-center gap-1.5 text-left text-xs text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
              >
                <SchemaNodeIcon kind={node.kind} />
                <span className="truncate">{node.name}</span>
                {node.detail && (
                  <span className="ml-auto shrink-0 font-mono text-[0.625rem] text-[var(--text-muted)]">
                    {node.detail}
                  </span>
                )}
              </button>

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
  const sidebarWidth = useSettingsStore((s) => s.sidebarWidth);
  const setSidebarWidth = useSettingsStore((s) => s.setSidebarWidth);

  const connections = useWorkspaceStore((s) => s.connections);
  const savedQueries = useWorkspaceStore((s) => s.savedQueries);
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

  const widthRef = useRef(sidebarWidth);
  widthRef.current = sidebarWidth;

  if (!sidebarVisible) return null;

  const queryFilter = sidebarFilter.trim().toLowerCase();
  const filteredConnections = connections.filter((c) => {
    if (!queryFilter) return true;
    return (
      c.name.toLowerCase().includes(queryFilter) ||
      c.engine.toLowerCase().includes(queryFilter) ||
      (c.database_name?.toLowerCase().includes(queryFilter) ?? false)
    );
  });

  const filteredSaved = savedQueries.filter((q) => {
    if (!queryFilter) return true;
    return (
      q.title.toLowerCase().includes(queryFilter) ||
      q.body.toLowerCase().includes(queryFilter)
    );
  });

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
      {/* Filter */}
      <div className="border-b border-[var(--border-subtle)] p-2">
        <div className="relative flex items-center">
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
      </div>

      {/* Scrollable tree */}
      <div className="min-h-0 flex-1 overflow-y-auto px-1.5 py-2 space-y-4">
        {/* Connections */}
        <section>
          <div className="mb-1 flex items-center justify-between px-1.5 text-[0.6875rem] font-medium uppercase tracking-wider text-[var(--text-muted)]">
            <span>Connections</span>
            <div className="flex items-center gap-1">
              <span className="tabular-nums font-mono">
                {filteredConnections.length}
              </span>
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
            {filteredConnections.map((conn) => {
              const rootKey = `${conn.id}:root`;
              const isExpanded = Boolean(expandedNodeKeys[rootKey]);
              return (
                <div
                  key={conn.id}
                  data-testid={`sidebar-connection-${conn.id}`}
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
                        void toggleNodeExpanded(rootKey, conn.id, null).catch(
                          (err: unknown) => {
                            pushToast({
                              variant: "error",
                              title: `Failed loading schema for ${conn.name}`,
                              description:
                                err instanceof Error
                                  ? err.message
                                  : String(err),
                            });
                          },
                        );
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
                      />
                    ))}
                </div>
              );
            })}
            {filteredConnections.length === 0 && (
              <p className="px-2 py-1 text-xs text-[var(--text-muted)]">
                No matching connections.
              </p>
            )}
          </div>
        </section>

        {/* Saved Queries */}
        <section>
          <div className="mb-1 flex items-center justify-between px-1.5 text-[0.6875rem] font-medium uppercase tracking-wider text-[var(--text-muted)]">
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
            </div>
          </div>
          <div className="flex flex-col gap-0.5">
            {filteredSaved.map((sq) => {
              const conn =
                connections.find((c) => c.id === sq.connection_id) ?? null;
              return (
                <div
                  key={sq.id}
                  data-testid={`sidebar-saved-query-${sq.id}`}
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
                  className="group flex h-7 items-center gap-1 rounded-[var(--radius-sm)] px-2 hover:bg-[var(--bg-elevated)]"
                >
                  <button
                    type="button"
                    onClick={() => openSavedQueryTab(sq, conn)}
                    className="flex min-w-0 flex-1 items-center gap-1.5 text-left text-xs text-[var(--text-secondary)] group-hover:text-[var(--text-primary)] cursor-pointer"
                  >
                    <FileCode2 className="h-3.5 w-3.5 shrink-0 text-[var(--accent)]" />
                    <span className="truncate">{sq.title}</span>
                  </button>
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
            })}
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
    </aside>
  );
});
