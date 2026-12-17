import * as DropdownMenu from "@radix-ui/react-dropdown-menu";
import {
  ChevronDown,
  Clock,
  Code2,
  DatabaseBackup,
  FileCode2,
  GitBranch,
  GitCommitHorizontal,
  LocateFixed,
  Lock,
  Play,
  Plus,
  RefreshCw,
  RotateCcw,
  Save,
  Square,
  Table2,
  Terminal,
  Upload,
  Wand2,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  buildMongoCatalogFromNodes,
  buildSchemaCatalogFromNodes,
  cleanFieldType,
  extractColumnType,
  HistoryDrawer,
  type MongoCollectionSuggestion,
  type MongoFieldSuggestion,
  QueryEditor,
  type QueryEditorHandle,
  type SqlColumnSuggestion,
  type SqlTableSuggestion,
  TablePicker,
} from "@/components/editor";
import {
  DestructiveGuardModal,
  DumpModal,
  ExportModal,
  ImportModal,
  RestoreDumpModal,
  SaveQueryModal,
} from "@/components/modals";
import {
  buildMqlFromQuickBar,
  RedisInspector,
  ResultsPane,
  StructureView,
} from "@/components/results";
import { DatabaseMonitorView } from "@/components/monitor";
import { ErDiagramView, SchemaDiffView } from "@/components/schema-tools";
import { StagingDrawer } from "@/components/staging";
import { EngineBadge, EnvBadge } from "@/components/ui/Badges";
import { Button } from "@/components/ui/Button";
import { Tooltip } from "@/components/ui/Tooltip";
import { formatSqlQuery } from "@/lib/formatters";
import {
  buildTemplateQueryForTable,
  inferPrimaryTableFromQuery,
} from "@/lib/tableTarget";
import {
  cancelQuery,
  describeObject,
  executeQuery,
  explainQuery,
  fetchTablePage,
  redisInspectKey,
  RiftIpcError,
} from "@/lib/tauri";
import {
  useSettingsStore,
  useStagingStore,
  useTabsStore,
  useToastStore,
  useWorkspaceStore,
} from "@/stores";
import type { KeyValuePair } from "@/types";

const EMPTY_STAGED: never[] = [];

export function WorkspacePane() {
  const tabs = useTabsStore((s) => s.tabs);
  const activeTabId = useTabsStore((s) => s.activeTabId);
  const openNewQueryTab = useTabsStore((s) => s.openNewQueryTab);
  const openTableTab = useTabsStore((s) => s.openTableTab);
  const updateTabQuery = useTabsStore((s) => s.updateTabQuery);
  const setTabTargetTable = useTabsStore((s) => s.setTabTargetTable);
  const setTabExecutionState = useTabsStore((s) => s.setTabExecutionState);
  const setTabTableState = useTabsStore((s) => s.setTabTableState);
  const setTabRedisState = useTabsStore((s) => s.setTabRedisState);

  const connections = useWorkspaceStore((s) => s.connections);
  const savedQueries = useWorkspaceStore((s) => s.savedQueries);
  const schemaNodesByKey = useWorkspaceStore((s) => s.schemaNodesByKey);
  const refreshHistory = useWorkspaceStore((s) => s.refreshHistory);
  const saveConnectionEditorDraft = useWorkspaceStore(
    (s) => s.saveConnectionEditorDraft,
  );
  const saveWorkspaceQuery = useWorkspaceStore((s) => s.saveWorkspaceQuery);
  const revealObjectInTree = useWorkspaceStore((s) => s.revealObjectInTree);

  const defaultEditorLimit = useSettingsStore((s) => s.defaultEditorLimit);
  const defaultExplorerLimit = useSettingsStore((s) => s.defaultExplorerLimit);
  const setSidebarVisible = useSettingsStore((s) => s.setSidebarVisible);
  const editorSplitRatio = useSettingsStore((s) => s.editorSplitRatio);
  const setEditorSplitRatio = useSettingsStore((s) => s.setEditorSplitRatio);
  const pushToast = useToastStore((s) => s.pushToast);

  const entriesByTab = useStagingStore((s) => s.entriesByTab);
  const drawerOpen = useStagingStore((s) => s.drawerOpen);
  const setDrawerOpen = useStagingStore((s) => s.setDrawerOpen);
  const useCtidByTab = useStagingStore((s) => s.useCtidByTab);
  const setUseCtid = useStagingStore((s) => s.setUseCtid);
  const stageCellUpdate = useStagingStore((s) => s.stageCellUpdate);
  const stageRowInsert = useStagingStore((s) => s.stageRowInsert);
  const updateStagedInsertCell = useStagingStore(
    (s) => s.updateStagedInsertCell,
  );
  const stageRowDelete = useStagingStore((s) => s.stageRowDelete);
  const stageMongoUpdate = useStagingStore((s) => s.stageMongoUpdate);
  const stageMongoInsert = useStagingStore((s) => s.stageMongoInsert);
  const stageMongoDelete = useStagingStore((s) => s.stageMongoDelete);
  const stageRedisCommand = useStagingStore((s) => s.stageRedisCommand);
  const discardEntry = useStagingStore((s) => s.discardEntry);

  const containerRef = useRef<HTMLDivElement>(null);
  const editorRef = useRef<QueryEditorHandle>(null);

  const [historyOpen, setHistoryOpen] = useState(false);
  const [saveModalOpen, setSaveModalOpen] = useState(false);
  const [exportModalOpen, setExportModalOpen] = useState(false);
  const [importModalOpen, setImportModalOpen] = useState(false);
  const [dumpModalOpen, setDumpModalOpen] = useState(false);
  const [restoreModalOpen, setRestoreModalOpen] = useState(false);
  const [destructivePrompt, setDestructivePrompt] = useState<{
    kind: "query" | "explain";
    sqlText: string;
    analyze?: boolean;
    rollbackDryRun?: boolean;
    statementHash: string;
    reason: string;
  } | null>(null);

  const activeTab = tabs.find((t) => t.id === activeTabId) ?? null;
  const activeConnection =
    connections.find((c) => c.id === activeTab?.connectionId) ?? null;
  const supportsBulkImport =
    activeConnection != null && activeConnection.engine !== "redis";

  const isTableTab =
    activeTab?.kind === "table" || activeTab?.kind === "structure";
  const isRedisKeyTab = activeTab?.kind === "redis_key";

  const sqlCatalog = useMemo(
    () =>
      buildSchemaCatalogFromNodes(
        activeTab?.connectionId ?? null,
        schemaNodesByKey,
      ),
    [activeTab?.connectionId, schemaNodesByKey],
  );

  const mongoCatalog = useMemo(
    () =>
      buildMongoCatalogFromNodes(
        activeTab?.connectionId ?? null,
        schemaNodesByKey,
      ),
    [activeTab?.connectionId, schemaNodesByKey],
  );

  const inFlightSqlColumnLoadsRef = useRef<
    Map<string, Promise<SqlColumnSuggestion[]>>
  >(new Map());
  const inFlightMongoFieldLoadsRef = useRef<
    Map<string, Promise<MongoFieldSuggestion[]>>
  >(new Map());
  const warmedCatalogConnIdsRef = useRef<Set<string>>(new Set());

  const handleLoadTableColumns = useCallback(
    async (table: SqlTableSuggestion): Promise<SqlColumnSuggestion[]> => {
      const connectionId = activeTab?.connectionId;
      if (!connectionId || !table.nodeId) {
        return [];
      }
      const cacheKey = `${connectionId}::${table.nodeId}`;
      const store = useWorkspaceStore.getState();
      const cached = store.schemaNodesByKey[cacheKey];
      if (cached) {
        return cached
          .filter((c) => c.kind === "column")
          .map((c) => ({
            name: c.name,
            dataType: extractColumnType(c.detail),
          }));
      }

      const existingPromise = inFlightSqlColumnLoadsRef.current.get(cacheKey);
      if (existingPromise) {
        return existingPromise;
      }

      const promise = store
        .loadSchemaNodes(connectionId, table.nodeId)
        .then((nodes) =>
          nodes
            .filter((c) => c.kind === "column")
            .map((c) => ({
              name: c.name,
              dataType: extractColumnType(c.detail),
            })),
        )
        .catch(() => [] as SqlColumnSuggestion[])
        .finally(() => {
          inFlightSqlColumnLoadsRef.current.delete(cacheKey);
        });

      inFlightSqlColumnLoadsRef.current.set(cacheKey, promise);
      return promise;
    },
    [activeTab?.connectionId],
  );

  const handleLoadCollectionFields = useCallback(
    async (
      collection: MongoCollectionSuggestion,
    ): Promise<MongoFieldSuggestion[]> => {
      const connectionId = activeTab?.connectionId;
      if (!connectionId || !collection.nodeId) {
        return [];
      }
      const cacheKey = `${connectionId}::${collection.nodeId}`;
      const store = useWorkspaceStore.getState();
      const cached = store.schemaNodesByKey[cacheKey];
      if (cached) {
        return cached
          .filter((c) => c.kind === "column")
          .map((c) => ({
            path: c.name,
            dataType: cleanFieldType(c.detail),
          }));
      }

      const existingPromise = inFlightMongoFieldLoadsRef.current.get(cacheKey);
      if (existingPromise) {
        return existingPromise;
      }

      const promise = store
        .loadSchemaNodes(connectionId, collection.nodeId)
        .then((nodes) =>
          nodes
            .filter((c) => c.kind === "column")
            .map((c) => ({
              path: c.name,
              dataType: cleanFieldType(c.detail),
            })),
        )
        .catch(() => [] as MongoFieldSuggestion[])
        .finally(() => {
          inFlightMongoFieldLoadsRef.current.delete(cacheKey);
        });

      inFlightMongoFieldLoadsRef.current.set(cacheKey, promise);
      return promise;
    },
    [activeTab?.connectionId],
  );

  const activeTabKind = activeTab?.kind;
  const activeTabIdForWarmup = activeTab?.id;

  useEffect(() => {
    if (
      activeTabKind !== "query" ||
      !activeConnection ||
      activeConnection.engine === "redis"
    ) {
      return;
    }

    const connId = activeConnection.id;
    if (warmedCatalogConnIdsRef.current.has(connId)) {
      return;
    }
    warmedCatalogConnIdsRef.current.add(connId);

    let cancelled = false;
    const warmCatalog = async () => {
      try {
        const store = useWorkspaceStore.getState();
        const rootKey = `${connId}::__root__`;
        const rootNodes =
          store.schemaNodesByKey[rootKey] ??
          (await store.loadSchemaNodes(connId, null));
        if (cancelled) return;

        const containers = rootNodes.filter(
          (n) => n.kind === "schema" || n.kind === "database",
        );
        if (containers.length === 0) return;

        const preferredNames = [
          activeConnection.database_name?.toLowerCase(),
          activeConnection.engine === "postgres" ? "public" : undefined,
        ].filter((v): v is string => Boolean(v));

        const sortedContainers = [...containers].sort((a, b) => {
          const aPref = preferredNames.includes(a.name.toLowerCase()) ? 0 : 1;
          const bPref = preferredNames.includes(b.name.toLowerCase()) ? 0 : 1;
          return aPref - bPref;
        });

        for (const container of sortedContainers.slice(0, 3)) {
          if (cancelled) return;
          const childKey = `${connId}::${container.id}`;
          if (!useWorkspaceStore.getState().schemaNodesByKey[childKey]) {
            await useWorkspaceStore
              .getState()
              .loadSchemaNodes(connId, container.id)
              .catch(() => []);
          }
        }
      } catch {
        // Silent background warmup: offline/unconfigured connections stay quiet
      }
    };

    void warmCatalog();
    return () => {
      cancelled = true;
    };
  }, [activeTabKind, activeTabIdForWarmup, activeConnection]);

  const loadTableTabContent = useCallback(async () => {
    if (
      !activeTab ||
      !isTableTab ||
      !activeTab.connectionId ||
      !activeTab.objectId
    ) {
      return;
    }

    setTabTableState(activeTab.id, { running: true, lastError: null });
    try {
      if (activeTab.tableViewMode === "structure") {
        const structure = await describeObject(
          activeTab.connectionId,
          activeTab.objectId,
        );
        setTabTableState(activeTab.id, {
          running: false,
          tableStructure: structure,
          lastError: null,
        });
      } else {
        const [result, maybeStructure] = await Promise.all([
          fetchTablePage(
            {
              connection_id: activeTab.connectionId,
              object_id: activeTab.objectId,
              page: activeTab.tablePage,
              page_size: activeTab.tablePageSize,
              sort_column: activeTab.tableSortColumn,
              sort_direction: activeTab.tableSortDirection,
              filter: activeTab.tableFilter,
            },
            activeTab.id,
          ),
          activeTab.tableStructure === null
            ? describeObject(activeTab.connectionId, activeTab.objectId).catch(
                () => null,
              )
            : Promise.resolve(activeTab.tableStructure),
        ]);
        setTabTableState(activeTab.id, {
          running: false,
          tableResult: result,
          tableStructure: maybeStructure ?? activeTab.tableStructure,
          lastError: null,
        });
      }
    } catch (err) {
      const msg =
        err instanceof RiftIpcError
          ? err.payload.message
          : err instanceof Error
            ? err.message
            : String(err);
      setTabTableState(activeTab.id, { running: false, lastError: msg });
      pushToast({
        variant: "error",
        title: "Failed loading table",
        description: msg,
      });
    }
  }, [activeTab, isTableTab, pushToast, setTabTableState]);

  useEffect(() => {
    if (!activeTab || !isTableTab) return;
    void loadTableTabContent();
    // Trigger reload on identity/page/sort/view switches only
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    activeTab?.id,
    activeTab?.tableViewMode,
    activeTab?.tablePage,
    activeTab?.tablePageSize,
    activeTab?.tableSortColumn,
    activeTab?.tableSortDirection,
    activeTab?.tableFilter,
  ]);

  const loadRedisKeyContent = useCallback(async () => {
    if (
      !activeTab ||
      !isRedisKeyTab ||
      !activeTab.connectionId ||
      !activeTab.redisKey
    ) {
      return;
    }

    setTabRedisState(activeTab.id, { running: true, lastError: null });
    try {
      const inspection = await redisInspectKey(
        activeTab.connectionId,
        activeTab.redisDb,
        activeTab.redisKey,
        defaultEditorLimit,
      );
      setTabRedisState(activeTab.id, {
        running: false,
        redisInspection: inspection,
        lastError: null,
      });
    } catch (err) {
      const msg =
        err instanceof RiftIpcError
          ? err.payload.message
          : err instanceof Error
            ? err.message
            : String(err);
      setTabRedisState(activeTab.id, { running: false, lastError: msg });
      pushToast({
        variant: "error",
        title: "Failed inspecting Redis key",
        description: msg,
      });
    }
  }, [
    activeTab,
    defaultEditorLimit,
    isRedisKeyTab,
    pushToast,
    setTabRedisState,
  ]);

  useEffect(() => {
    if (!activeTab || !isRedisKeyTab) return;
    void loadRedisKeyContent();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeTab?.id, activeTab?.redisDb, activeTab?.redisKey]);

  if (!activeTab) {
    return (
      <main className="flex min-w-0 flex-1 flex-col items-center justify-center bg-[var(--bg-surface)] p-6 text-center">
        <Terminal className="mb-3 h-7 w-7 text-[var(--accent)]" />
        <p className="text-xs font-medium text-[var(--text-primary)]">
          No active query tab
        </p>
        <p className="mt-1 text-xs text-[var(--text-secondary)]">
          Select a connection from the sidebar or open a fresh query tab.
        </p>
        <Button
          variant="primary"
          className="mt-3"
          onClick={() => openNewQueryTab(connections[0] ?? null)}
        >
          <Plus className="h-3.5 w-3.5" />
          New Query Tab
        </Button>
      </main>
    );
  }

  if (activeTab.kind === "schema_diff") {
    return (
      <main className="flex min-w-0 flex-1 flex-col overflow-hidden bg-[var(--bg-surface)]">
        <SchemaDiffView
          tabId={activeTab.id}
          initialSourceConnectionId={activeTab.connectionId}
          initialSourceSchemaName={activeTab.schemaName}
          initialTargetConnectionId={activeTab.diffTargetConnectionId}
          initialTargetSchemaName={activeTab.diffTargetSchemaName}
        />
      </main>
    );
  }

  if (activeTab.kind === "er_diagram") {
    return (
      <main className="flex min-w-0 flex-1 flex-col overflow-hidden bg-[var(--bg-surface)]">
        <ErDiagramView
          tabId={activeTab.id}
          initialConnectionId={activeTab.connectionId}
          initialSchemaName={activeTab.schemaName}
        />
      </main>
    );
  }

  if (activeTab.kind === "monitor") {
    return (
      <main className="flex min-w-0 flex-1 flex-col overflow-hidden bg-[var(--bg-surface)]">
        <DatabaseMonitorView initialConnectionId={activeTab.connectionId} />
      </main>
    );
  }

  if (isRedisKeyTab) {
    const stagedCount = (entriesByTab[activeTab.id] ?? EMPTY_STAGED).length;
    return (
      <main className="flex min-w-0 flex-1 overflow-hidden bg-[var(--bg-surface)]">
        <RedisInspector
          tabId={activeTab.id}
          inspection={activeTab.redisInspection}
          loading={activeTab.running}
          error={activeTab.lastError}
          readOnly={activeConnection?.read_only ?? false}
          stagedCount={stagedCount}
          onRefresh={() => void loadRedisKeyContent()}
          onOpenStaging={() => setDrawerOpen(!drawerOpen)}
          onStageCommand={(input) => stageRedisCommand(activeTab.id, input)}
        />
        {drawerOpen && (
          <StagingDrawer
            tabId={activeTab.id}
            connectionId={activeTab.connectionId}
            engine={activeTab.engine}
            environment={activeTab.environment}
            readOnly={activeConnection?.read_only ?? false}
            onClose={() => setDrawerOpen(false)}
            onApplied={() => void loadRedisKeyContent()}
          />
        )}
      </main>
    );
  }

  if (isTableTab) {
    const stagedEntries = entriesByTab[activeTab.id] ?? EMPTY_STAGED;
    const useCtid = Boolean(useCtidByTab[activeTab.id]);

    const structurePkCols =
      activeTab.tableStructure?.columns
        .filter((c) => c.is_primary_key)
        .map((c) => c.name) ?? [];
    const resultPkCols =
      activeTab.tableResult?.columns
        .filter((c) => c.is_primary_key)
        .map((c) => c.name) ?? [];
    const rawPkCols =
      structurePkCols.length > 0 ? structurePkCols : resultPkCols;

    const effectivePkCols =
      rawPkCols.length > 0
        ? rawPkCols
        : activeConnection?.engine === "postgres" && useCtid
          ? ["ctid"]
          : [];

    const isSqlEngine =
      activeConnection?.engine === "postgres" ||
      activeConnection?.engine === "mysql" ||
      activeConnection?.engine === "mariadb";
    const isMongoEngine = activeConnection?.engine === "mongo";

    let lockReason: string | null = null;
    if (activeConnection?.read_only) {
      lockReason = "Read-Only connection — inline editing disabled";
    } else if (!isSqlEngine && !isMongoEngine) {
      lockReason = "Inline staging is unavailable for this engine";
    } else if (isSqlEngine && effectivePkCols.length === 0) {
      lockReason = "No Primary Key — inline editing disabled";
    }

    const editable =
      lockReason === null && activeTab.tableViewMode === "data";
    const qualifiedTable = activeTab.tableStructure?.schema
      ? `${activeTab.tableStructure.schema}.${activeTab.tableStructure.name}`
      : (activeTab.objectId ?? activeTab.title);

    const handleAddRow = () => {
      if (isMongoEngine) {
        stageMongoInsert(activeTab.id, qualifiedTable, "{}");
        return;
      }
      const cols =
        activeTab.tableResult?.columns ??
        activeTab.tableStructure?.columns ??
        [];
      if (cols.length === 0) return;
      const defaults: KeyValuePair[] = cols.map((c) => ({
        column: c.name,
        value: { kind: "null" },
      }));
      stageRowInsert(activeTab.id, qualifiedTable, defaults);
    };

    const handleSortColumn = (columnName: string) => {
      let nextDir: "asc" | "desc" | null = "asc";
      if (activeTab.tableSortColumn === columnName) {
        if (activeTab.tableSortDirection === "asc") {
          nextDir = "desc";
        } else if (activeTab.tableSortDirection === "desc") {
          nextDir = null;
        }
      }
      setTabTableState(activeTab.id, {
        tableSortColumn: nextDir ? columnName : null,
        tableSortDirection: nextDir,
        tablePage: 0,
      });
    };

    return (
      <main className="flex min-w-0 flex-1 flex-col overflow-hidden bg-[var(--bg-surface)]">
        <div className="flex h-9 shrink-0 items-center justify-between border-b border-[var(--border-subtle)] bg-[var(--bg-base)] px-3">
          <div className="flex items-center gap-2">
            {activeConnection && (
              <>
                <EngineBadge engine={activeConnection.engine} />
                <EnvBadge environment={activeConnection.environment} />
              </>
            )}
            <span className="font-mono text-xs font-medium text-[var(--text-primary)]">
              {activeTab.title}
            </span>
            {activeTab.connectionId && activeTab.objectId && (
              <Tooltip content="Locate in Sidebar Tree">
                <Button
                  variant="ghost"
                  size="xs"
                  aria-label="Locate table in sidebar"
                  data-testid="table-locate-in-sidebar"
                  onClick={() => {
                    setSidebarVisible(true);
                    if (activeTab.connectionId && activeTab.objectId) {
                      void revealObjectInTree(
                        activeTab.connectionId,
                        activeTab.objectId,
                      );
                    }
                  }}
                >
                  <LocateFixed className="h-3 w-3 text-[var(--accent)]" />
                </Button>
              </Tooltip>
            )}
          </div>

          <div className="flex items-center gap-1.5">
            {activeConnection?.engine === "postgres" &&
              rawPkCols.length === 0 &&
              !activeConnection.read_only &&
              activeTab.tableViewMode === "data" && (
                <Button
                  variant={useCtid ? "primary" : "ghost"}
                  size="xs"
                  onClick={() => setUseCtid(activeTab.id, !useCtid)}
                >
                  <Lock className="h-3 w-3" />
                  {useCtid ? "ctid enabled" : "Enable ctid"}
                </Button>
              )}

            {editable && (
              <Button variant="ghost" size="xs" onClick={handleAddRow}>
                <Plus className="h-3 w-3" />
                {isMongoEngine ? "Add Doc" : "Add Row"}
              </Button>
            )}

            <Tooltip
              content="Review Staged Changes"
              shortcutAction="staging.review"
            >
              <Button
                variant={stagedEntries.length > 0 ? "primary" : "ghost"}
                size="xs"
                onClick={() => setDrawerOpen(!drawerOpen)}
                aria-label="Review Changes"
              >
                <GitCommitHorizontal className="h-3 w-3" />
                Review Changes
                {stagedEntries.length > 0 && (
                  <span className="tabular-nums rounded bg-[var(--bg-base)] px-1 font-mono text-[0.625rem] text-[var(--text-primary)]">
                    {stagedEntries.length}
                  </span>
                )}
              </Button>
            </Tooltip>

            <div
              role="group"
              aria-label="Table explorer mode"
              className="flex items-center rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-0.5"
            >
              <button
                type="button"
                onClick={() =>
                  setTabTableState(activeTab.id, { tableViewMode: "data" })
                }
                className={`flex h-5 items-center gap-1 rounded-[var(--radius-sm)] px-2 text-[0.6875rem] cursor-pointer ${
                  activeTab.tableViewMode === "data"
                    ? "bg-[var(--accent-soft)] text-[var(--accent)]"
                    : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                }`}
              >
                <Table2 className="h-3 w-3" />
                Data
              </button>
              <button
                type="button"
                onClick={() =>
                  setTabTableState(activeTab.id, { tableViewMode: "structure" })
                }
                className={`flex h-5 items-center gap-1 rounded-[var(--radius-sm)] px-2 text-[0.6875rem] cursor-pointer ${
                  activeTab.tableViewMode === "structure"
                    ? "bg-[var(--accent-soft)] text-[var(--accent)]"
                    : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                }`}
              >
                <FileCode2 className="h-3 w-3" />
                Structure
              </button>
            </div>

            <Button
              variant="ghost"
              size="xs"
              onClick={() => void loadTableTabContent()}
            >
              <RefreshCw className="h-3 w-3" />
              Refresh
            </Button>

            {supportsBulkImport && activeConnection && (
              <>
                <Tooltip
                  content={
                    activeConnection.read_only
                      ? "Connection is Read-Only; bulk import is disabled"
                      : "Import CSV, JSON, NDJSON, or SQL file"
                  }
                >
                  <span className="inline-flex">
                    <Button
                      variant="ghost"
                      size="xs"
                      disabled={activeConnection.read_only}
                      onClick={() => setImportModalOpen(true)}
                    >
                      <Upload className="h-3 w-3" />
                      Import
                    </Button>
                  </span>
                </Tooltip>

                <DropdownMenu.Root>
                  <DropdownMenu.Trigger asChild>
                    <Button variant="ghost" size="xs">
                      <DatabaseBackup className="h-3 w-3" />
                      Dump
                      <ChevronDown className="h-2.5 w-2.5" />
                    </Button>
                  </DropdownMenu.Trigger>
                  <DropdownMenu.Portal>
                    <DropdownMenu.Content
                      align="end"
                      sideOffset={4}
                      className="z-50 w-48 rounded-[var(--radius-md)] border border-[var(--border-strong)] bg-[var(--bg-elevated)] p-1 text-xs shadow-xl"
                    >
                      <DropdownMenu.Item
                        onSelect={() => setDumpModalOpen(true)}
                        className="flex h-7 cursor-pointer items-center gap-2 rounded-[var(--radius-sm)] px-2 text-[var(--text-primary)] outline-none hover:bg-[var(--accent-soft)]"
                      >
                        <DatabaseBackup className="h-3 w-3" />
                        Dump Table / Schema…
                      </DropdownMenu.Item>
                      <DropdownMenu.Item
                        disabled={activeConnection.read_only}
                        onSelect={() => setRestoreModalOpen(true)}
                        className="flex h-7 cursor-pointer items-center gap-2 rounded-[var(--radius-sm)] px-2 text-[var(--text-primary)] outline-none hover:bg-[var(--accent-soft)] data-[disabled]:cursor-not-allowed data-[disabled]:opacity-45"
                      >
                        <RotateCcw className="h-3 w-3" />
                        Restore Dump…
                      </DropdownMenu.Item>
                    </DropdownMenu.Content>
                  </DropdownMenu.Portal>
                </DropdownMenu.Root>
              </>
            )}

            {activeConnection && (
              <Button
                variant="ghost"
                size="xs"
                onClick={() => {
                  const queryTab = openNewQueryTab(activeConnection);
                  updateTabQuery(
                    queryTab.id,
                    isMongoEngine
                      ? buildMqlFromQuickBar(activeTab.title, {
                          filter: activeTab.tableFilter ?? "{}",
                          limit: activeTab.tablePageSize,
                        })
                      : `SELECT * FROM ${activeTab.title} LIMIT 500;`,
                  );
                }}
              >
                <Terminal className="h-3 w-3" />
                {isMongoEngine ? "MQL" : "SQL"}
              </Button>
            )}
          </div>
        </div>

        <div className="flex min-h-0 min-w-0 flex-1 overflow-hidden">
          {activeTab.tableViewMode === "structure" ? (
            <StructureView
              structure={activeTab.tableStructure}
              engine={activeTab.engine}
              loading={activeTab.running}
              error={activeTab.lastError}
              onRefresh={() => void loadTableTabContent()}
            />
          ) : (
            <ResultsPane
              results={activeTab.tableResult ? [activeTab.tableResult] : []}
              loading={activeTab.running}
              error={activeTab.lastError}
              engine={activeTab.engine}
              tableName={activeTab.title}
              sortColumn={activeTab.tableSortColumn}
              sortDirection={activeTab.tableSortDirection}
              onSort={handleSortColumn}
              onExport={() => setExportModalOpen(true)}
              staging={{
                editable,
                lockReason,
                tableName: qualifiedTable,
                primaryKeyColumns: effectivePkCols,
                stagedEntries,
                onStageCellUpdate: (input) =>
                  stageCellUpdate(activeTab.id, input),
                onStageRowDelete: (input) =>
                  stageRowDelete(activeTab.id, input),
                onDiscardEntry: (entryId) =>
                  discardEntry(activeTab.id, entryId),
                onUpdateStagedInsertCell: (entryId, column, value) =>
                  updateStagedInsertCell(activeTab.id, entryId, column, value),
              }}
              mongoQuickBar={
                isMongoEngine
                  ? {
                      filter: activeTab.tableFilter ?? "{}",
                      projection: "",
                      sort: activeTab.tableSortColumn
                        ? `{ "${activeTab.tableSortColumn}": ${activeTab.tableSortDirection === "desc" ? -1 : 1} }`
                        : "",
                      limit: activeTab.tablePageSize,
                      onApply: ({ filter, projection, sort, limit }) => {
                        const normalizedFilter = filter.trim() || "{}";
                        if (projection.trim() || sort.trim()) {
                          const mql = buildMqlFromQuickBar(activeTab.title, {
                            filter: normalizedFilter,
                            projection,
                            sort,
                            limit,
                          });
                          void (async () => {
                            if (!activeTab.connectionId) return;
                            setTabTableState(activeTab.id, {
                              running: true,
                              lastError: null,
                            });
                            try {
                              const resp = await executeQuery({
                                connection_id: activeTab.connectionId,
                                database: activeTab.database,
                                query: mql,
                                max_rows: limit,
                                query_id: null,
                                confirmed_destructive_hash: null,
                              });
                              setTabTableState(activeTab.id, {
                                running: false,
                                tableResult: resp.results[0] ?? null,
                                lastError: null,
                              });
                            } catch (err) {
                              const msg =
                                err instanceof RiftIpcError
                                  ? err.payload.message
                                  : err instanceof Error
                                    ? err.message
                                    : String(err);
                              setTabTableState(activeTab.id, {
                                running: false,
                                lastError: msg,
                              });
                            }
                          })();
                        } else {
                          setTabTableState(activeTab.id, {
                            tableFilter: normalizedFilter === "{}" ? null : normalizedFilter,
                            tablePageSize: limit,
                            tablePage: 0,
                          });
                        }
                      },
                      onOpenMql: (mql) => {
                        if (!activeConnection) return;
                        const queryTab = openNewQueryTab(activeConnection);
                        updateTabQuery(queryTab.id, mql);
                      },
                    }
                  : undefined
              }
              mongoStaging={
                isMongoEngine
                  ? {
                      editable,
                      collection: qualifiedTable,
                      stagedEntries,
                      onStageMongoUpdate: (input) =>
                        stageMongoUpdate(activeTab.id, input),
                      onStageMongoDelete: (input) =>
                        stageMongoDelete(activeTab.id, input),
                      onDiscardEntry: (entryId) =>
                        discardEntry(activeTab.id, entryId),
                    }
                  : undefined
              }
              pagination={{
                page: activeTab.tablePage,
                pageSize: activeTab.tablePageSize,
                estimatedTotalRows:
                  activeTab.tableStructure?.row_count_estimate ?? null,
                hasMore: activeTab.tableResult?.truncated ?? false,
                onPageChange: (nextPage) =>
                  setTabTableState(activeTab.id, {
                    tablePage: Math.max(0, nextPage),
                  }),
                onPageSizeChange: (nextSize) =>
                  setTabTableState(activeTab.id, {
                    tablePageSize: nextSize,
                    tablePage: 0,
                  }),
                onClearSort: () =>
                  setTabTableState(activeTab.id, {
                    tableSortColumn: null,
                    tableSortDirection: null,
                    tablePage: 0,
                  }),
              }}
            />
          )}

          {drawerOpen && (
            <StagingDrawer
              tabId={activeTab.id}
              connectionId={activeTab.connectionId}
              engine={activeTab.engine}
              environment={activeTab.environment}
              readOnly={activeConnection?.read_only ?? false}
              onClose={() => setDrawerOpen(false)}
              onApplied={() => void loadTableTabContent()}
            />
          )}
        </div>

        <ExportModal
          open={exportModalOpen}
          onOpenChange={setExportModalOpen}
          defaultTableName={qualifiedTable}
          engine={activeTab.engine}
          columns={activeTab.tableResult?.columns ?? []}
          rows={activeTab.tableResult?.rows ?? []}
          tableSource={
            activeTab.connectionId && activeTab.objectId
              ? {
                  connectionId: activeTab.connectionId,
                  objectId: activeTab.objectId,
                  sortColumn: activeTab.tableSortColumn,
                  sortDirection: activeTab.tableSortDirection,
                }
              : null
          }
        />

        <ImportModal
          open={importModalOpen}
          onOpenChange={setImportModalOpen}
          connection={activeConnection}
          database={activeTab.database}
          defaultTargetObject={qualifiedTable}
          targetColumns={(activeTab.tableResult?.columns ?? []).map(
            (col) => col.name,
          )}
          onImported={() => void loadTableTabContent()}
        />

        <DumpModal
          open={dumpModalOpen}
          onOpenChange={setDumpModalOpen}
          connection={activeConnection}
          schemaName={activeTab.tableStructure?.schema ?? activeTab.database}
          defaultTableName={activeTab.objectId ?? qualifiedTable}
        />

        <RestoreDumpModal
          open={restoreModalOpen}
          onOpenChange={setRestoreModalOpen}
          connection={activeConnection}
          database={activeTab.database}
          onRestored={() => void loadTableTabContent()}
        />
      </main>
    );
  }

  const runSql = async (
    sqlText: string,
    confirmedDestructiveHash: string | null = null,
  ) => {
    if (!activeTab.connectionId) {
      pushToast({
        variant: "warning",
        title: "No connection selected",
        description: "Pick a database connection before executing a query.",
      });
      return;
    }

    const queryToRun = sqlText.trim() || activeTab.query.trim();
    if (!queryToRun) return;

    const queryId = `q-${Date.now()}`;
    setTabExecutionState(activeTab.id, {
      running: true,
      activeQueryId: queryId,
      lastError: null,
    });

    try {
      const response = await executeQuery({
        connection_id: activeTab.connectionId,
        database: activeTab.database,
        query: queryToRun,
        max_rows: defaultEditorLimit,
        query_id: queryId,
        confirmed_destructive_hash: confirmedDestructiveHash,
      });
      setDestructivePrompt(null);
      setTabExecutionState(activeTab.id, {
        running: false,
        activeQueryId: null,
        lastResponse: response,
        resultsViewMode: "results",
        activeResultIndex: 0,
        lastError: null,
      });
      void refreshHistory();
    } catch (err) {
      if (
        err instanceof RiftIpcError &&
        err.payload.code === "DESTRUCTIVE_CONFIRMATION_REQUIRED" &&
        err.payload.statement_hash
      ) {
        setTabExecutionState(activeTab.id, {
          running: false,
          activeQueryId: null,
        });
        setDestructivePrompt({
          kind: "query",
          sqlText: queryToRun,
          statementHash: err.payload.statement_hash,
          reason: err.payload.message,
        });
        return;
      }

      const msg =
        err instanceof RiftIpcError
          ? err.payload.message
          : err instanceof Error
            ? err.message
            : String(err);
      setTabExecutionState(activeTab.id, {
        running: false,
        activeQueryId: null,
        lastError: msg,
      });
      pushToast({
        variant: "error",
        title:
          err instanceof RiftIpcError ? err.payload.code : "Execution failed",
        description: msg,
      });
    }
  };

  const runExplain = async (
    sqlText: string,
    analyze: boolean,
    rollbackDryRun: boolean,
    confirmedDestructiveHash: string | null = null,
  ) => {
    if (!activeTab.connectionId) {
      pushToast({
        variant: "warning",
        title: "No connection selected",
        description: "Pick a database connection before running EXPLAIN.",
      });
      return;
    }

    const queryToExplain = sqlText.trim() || activeTab.query.trim();
    if (!queryToExplain) return;

    const queryId = `exp-${Date.now()}`;
    setTabExecutionState(activeTab.id, {
      running: true,
      activeQueryId: queryId,
      lastError: null,
    });

    try {
      const plan = await explainQuery(
        {
          connection_id: activeTab.connectionId,
          database: activeTab.database,
          query: queryToExplain,
          analyze,
          rollback_dry_run: rollbackDryRun,
          query_id: queryId,
          confirmed_destructive_hash: confirmedDestructiveHash,
        },
        activeTab.id,
      );
      setDestructivePrompt(null);
      setTabExecutionState(activeTab.id, {
        running: false,
        activeQueryId: null,
        lastExplainPlan: plan,
        resultsViewMode: "explain",
        lastError: null,
      });
    } catch (err) {
      if (
        err instanceof RiftIpcError &&
        err.payload.code === "DESTRUCTIVE_CONFIRMATION_REQUIRED" &&
        err.payload.statement_hash
      ) {
        setTabExecutionState(activeTab.id, {
          running: false,
          activeQueryId: null,
        });
        setDestructivePrompt({
          kind: "explain",
          sqlText: queryToExplain,
          analyze,
          rollbackDryRun,
          statementHash: err.payload.statement_hash,
          reason: err.payload.message,
        });
        return;
      }

      const msg =
        err instanceof RiftIpcError
          ? err.payload.message
          : err instanceof Error
            ? err.message
            : String(err);
      setTabExecutionState(activeTab.id, {
        running: false,
        activeQueryId: null,
        lastError: msg,
      });
      pushToast({
        variant: "error",
        title:
          err instanceof RiftIpcError ? err.payload.code : "Explain failed",
        description: msg,
      });
    }
  };

  const handleFormat = () => {
    const formatted = formatSqlQuery(activeTab.query, activeConnection?.engine);
    updateTabQuery(activeTab.id, formatted);
  };

  const handleSave = async () => {
    if (activeTab.isConnectionEditor && activeTab.connectionId) {
      await saveConnectionEditorDraft(activeTab.connectionId, activeTab.query);
      setTabExecutionState(activeTab.id, { dirty: false });
      pushToast({
        variant: "success",
        title: "Editor saved",
        description: activeConnection?.name ?? activeTab.title,
      });
      return;
    }

    if (activeTab.savedQueryId) {
      const existing = savedQueries.find(
        (q) => q.id === activeTab.savedQueryId,
      );
      if (existing) {
        const nextTargetTable =
          activeTab.targetTable ??
          inferPrimaryTableFromQuery(activeTab.query, activeTab.engine) ??
          existing.target_table ??
          null;
        const updated = await saveWorkspaceQuery({
          ...existing,
          connection_id: activeTab.connectionId,
          target_table: nextTargetTable,
          body: activeTab.query,
        });
        setTabExecutionState(activeTab.id, {
          title: updated.title,
          targetTable: updated.target_table ?? null,
          dirty: false,
        });
        pushToast({
          variant: "success",
          title: "Saved query updated",
          description: updated.title,
        });
        return;
      }
    }

    setSaveModalOpen(true);
  };

  const handleCancel = async () => {
    if (!activeTab.activeQueryId) return;
    await cancelQuery(activeTab.activeQueryId);
    setTabExecutionState(activeTab.id, {
      running: false,
      activeQueryId: null,
    });
  };

  const startSplitResize = (e: React.PointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    const rect = containerRef.current?.getBoundingClientRect();
    if (!rect || rect.height <= 0) return;

    const onMove = (ev: PointerEvent) => {
      const nextRatio = (ev.clientY - rect.top) / rect.height;
      setEditorSplitRatio(nextRatio);
    };
    const onUp = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
    };

    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  };

  return (
    <main className="flex min-w-0 flex-1 overflow-hidden bg-[var(--bg-surface)]">
      <div
        ref={containerRef}
        className="flex min-w-0 flex-1 flex-col overflow-hidden"
      >
        {/* Editor Pane */}
        <section
          style={{ height: `${Math.round(editorSplitRatio * 100)}%` }}
          className="flex min-h-28 flex-col"
        >
          {/* Editor Toolbar */}
          <div className="flex h-9 shrink-0 items-center justify-between border-b border-[var(--border-subtle)] bg-[var(--bg-base)] px-3">
            <div className="flex items-center gap-2">
              {activeConnection ? (
                <>
                  <EngineBadge engine={activeConnection.engine} />
                  <span className="text-xs font-medium text-[var(--text-primary)]">
                    {activeConnection.name}
                  </span>
                  <EnvBadge environment={activeConnection.environment} />
                  {activeConnection.read_only && (
                    <span className="inline-flex items-center gap-1 rounded border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-1.5 py-0.5 text-[0.625rem] text-[var(--text-secondary)]">
                      <Lock className="h-2.5 w-2.5" />
                      Read-Only
                    </span>
                  )}
                  {activeConnection.engine !== "redis" && (
                    <div className="flex items-center gap-1">
                      <TablePicker
                        compact
                        connection={activeConnection}
                        value={activeTab.targetTable}
                        onChange={(val) => setTabTargetTable(activeTab.id, val)}
                        placeholder="Target table..."
                        testIdPrefix="editor-table-picker"
                      />
                      {activeTab.targetTable && (
                        <>
                          <Tooltip content="Insert SELECT template for selected table">
                            <button
                              type="button"
                              aria-label="Insert query for selected table"
                              data-testid="editor-insert-table-template"
                              onClick={() =>
                                updateTabQuery(
                                  activeTab.id,
                                  buildTemplateQueryForTable(
                                    activeTab.targetTable!,
                                    activeConnection.engine,
                                    defaultEditorLimit,
                                  ),
                                )
                              }
                              className="inline-flex h-6 w-6 items-center justify-center rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-muted)] hover:border-[var(--accent)] hover:text-[var(--accent)] cursor-pointer"
                            >
                              <Code2 className="h-3 w-3" />
                            </button>
                          </Tooltip>
                          {(() => {
                            const shortName = activeTab.targetTable
                              .split(".")
                              .pop()
                              ?.toLowerCase();
                            const prefix = `${activeConnection.id}::`;
                            let matchedNode:
                              | { id: string; name: string }
                              | null = null;
                            for (const [k, nodes] of Object.entries(
                              schemaNodesByKey,
                            )) {
                              if (!k.startsWith(prefix)) continue;
                              const found = nodes.find(
                                (n) =>
                                  (n.kind === "table" ||
                                    n.kind === "view" ||
                                    n.kind === "materialized_view" ||
                                    n.kind === "collection") &&
                                  n.name.toLowerCase() === shortName,
                              );
                              if (found) {
                                matchedNode = found;
                                break;
                              }
                            }
                            if (!matchedNode) return null;
                            return (
                              <Tooltip content={`Open ${activeTab.targetTable}`}>
                                <button
                                  type="button"
                                  aria-label={`Open table ${activeTab.targetTable}`}
                                  data-testid="editor-open-selected-table"
                                  onClick={() =>
                                    openTableTab(
                                      activeConnection,
                                      matchedNode!.id,
                                      matchedNode!.name,
                                      "data",
                                      defaultExplorerLimit,
                                    )
                                  }
                                  className="inline-flex h-6 w-6 items-center justify-center rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-muted)] hover:border-[var(--accent)] hover:text-[var(--accent)] cursor-pointer"
                                >
                                  <Table2 className="h-3 w-3" />
                                </button>
                              </Tooltip>
                            );
                          })()}
                        </>
                      )}
                    </div>
                  )}
                </>
              ) : (
                <span className="text-xs text-[var(--text-muted)]">
                  Unassigned tab
                </span>
              )}
            </div>

            <div className="flex items-center gap-1.5">
              <span className="tabular-nums rounded border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-0.5 font-mono text-[0.6875rem] text-[var(--text-secondary)]">
                Limit {defaultEditorLimit.toLocaleString()}
              </span>

              <Tooltip content="Format Query" shortcutAction="query.format">
                <Button variant="ghost" size="xs" onClick={handleFormat}>
                  <Wand2 className="h-3 w-3" />
                  Format
                </Button>
              </Tooltip>

              <Tooltip
                content={
                  activeTab.isConnectionEditor
                    ? "Save Connection Editor"
                    : activeTab.savedQueryId
                      ? "Update Saved Query"
                      : "Save Query"
                }
                shortcutAction="query.save"
              >
                <Button
                  variant="ghost"
                  size="xs"
                  onClick={() => void handleSave()}
                >
                  <Save className="h-3 w-3" />
                  Save
                </Button>
              </Tooltip>

              {(activeTab.isConnectionEditor || activeTab.savedQueryId) && (
                <Tooltip content="Save as Named Query">
                  <Button
                    variant="ghost"
                    size="xs"
                    onClick={() => setSaveModalOpen(true)}
                  >
                    Save As
                  </Button>
                </Tooltip>
              )}

              <Button
                variant={historyOpen ? "default" : "ghost"}
                size="xs"
                onClick={() => setHistoryOpen((v) => !v)}
                aria-label="Toggle History"
              >
                <Clock className="h-3 w-3" />
                History
              </Button>

              {supportsBulkImport && activeConnection && (
                <>
                  <Tooltip
                    content={
                      activeConnection.read_only
                        ? "Connection is Read-Only; bulk import is disabled"
                        : "Import CSV, JSON, NDJSON, or SQL file"
                    }
                  >
                    <span className="inline-flex">
                      <Button
                        variant="ghost"
                        size="xs"
                        disabled={activeConnection.read_only}
                        onClick={() => setImportModalOpen(true)}
                      >
                        <Upload className="h-3 w-3" />
                        Import
                      </Button>
                    </span>
                  </Tooltip>

                  <DropdownMenu.Root>
                    <DropdownMenu.Trigger asChild>
                      <Button variant="ghost" size="xs">
                        <DatabaseBackup className="h-3 w-3" />
                        Dump
                        <ChevronDown className="h-2.5 w-2.5" />
                      </Button>
                    </DropdownMenu.Trigger>
                    <DropdownMenu.Portal>
                      <DropdownMenu.Content
                        align="end"
                        sideOffset={4}
                        className="z-50 w-48 rounded-[var(--radius-md)] border border-[var(--border-strong)] bg-[var(--bg-elevated)] p-1 text-xs shadow-xl"
                      >
                        <DropdownMenu.Item
                          onSelect={() => setDumpModalOpen(true)}
                          className="flex h-7 cursor-pointer items-center gap-2 rounded-[var(--radius-sm)] px-2 text-[var(--text-primary)] outline-none hover:bg-[var(--accent-soft)]"
                        >
                          <DatabaseBackup className="h-3 w-3" />
                          Dump Database / Schema…
                        </DropdownMenu.Item>
                        <DropdownMenu.Item
                          disabled={activeConnection.read_only}
                          onSelect={() => setRestoreModalOpen(true)}
                          className="flex h-7 cursor-pointer items-center gap-2 rounded-[var(--radius-sm)] px-2 text-[var(--text-primary)] outline-none hover:bg-[var(--accent-soft)] data-[disabled]:cursor-not-allowed data-[disabled]:opacity-45"
                        >
                          <RotateCcw className="h-3 w-3" />
                          Restore Dump…
                        </DropdownMenu.Item>
                      </DropdownMenu.Content>
                    </DropdownMenu.Portal>
                  </DropdownMenu.Root>
                </>
              )}

              {activeConnection?.engine === "mongo" &&
                (entriesByTab[activeTab.id]?.length ?? 0) > 0 && (
                  <Tooltip
                    content="Review Staged Changes"
                    shortcutAction="staging.review"
                  >
                    <Button
                      variant="primary"
                      size="xs"
                      onClick={() => setDrawerOpen(!drawerOpen)}
                      aria-label="Review Changes"
                    >
                      <GitCommitHorizontal className="h-3 w-3" />
                      Review Changes
                      <span className="tabular-nums rounded bg-[var(--bg-base)] px-1 font-mono text-[0.625rem] text-[var(--text-primary)]">
                        {entriesByTab[activeTab.id]?.length ?? 0}
                      </span>
                    </Button>
                  </Tooltip>
                )}

              {!activeTab.running &&
                activeConnection &&
                activeConnection.engine !== "redis" && (
                  <div className="inline-flex items-center">
                    <Tooltip content="Explain Execution Plan (Planner Only)">
                      <Button
                        variant="default"
                        size="xs"
                        aria-label="Explain query"
                        onClick={() =>
                          void runExplain(
                            editorRef.current?.getRunTarget(false) ??
                              activeTab.query,
                            false,
                            false,
                          )
                        }
                        className="rounded-r-none border-r-0"
                      >
                        <GitBranch className="h-3 w-3 text-[var(--accent)]" />
                        Explain
                      </Button>
                    </Tooltip>
                    <DropdownMenu.Root>
                      <DropdownMenu.Trigger asChild>
                        <Button
                          variant="default"
                          size="xs"
                          aria-label="Explain options"
                          className="rounded-l-none px-1.5"
                        >
                          <ChevronDown className="h-3 w-3" />
                        </Button>
                      </DropdownMenu.Trigger>
                      <DropdownMenu.Portal>
                        <DropdownMenu.Content
                          align="end"
                          sideOffset={4}
                          className="z-50 w-60 rounded-[var(--radius-md)] border border-[var(--border-strong)] bg-[var(--bg-elevated)] p-1 shadow-xl"
                        >
                          <DropdownMenu.Item
                            onSelect={() =>
                              void runExplain(
                                editorRef.current?.getRunTarget(false) ??
                                  activeTab.query,
                                false,
                                false,
                              )
                            }
                            className="flex h-7 cursor-pointer items-center rounded-[var(--radius-sm)] px-2 text-xs text-[var(--text-primary)] outline-none hover:bg-[var(--accent-soft)]"
                          >
                            Explain (Plan Only)
                          </DropdownMenu.Item>
                          <DropdownMenu.Item
                            onSelect={() =>
                              void runExplain(
                                editorRef.current?.getRunTarget(false) ??
                                  activeTab.query,
                                true,
                                false,
                              )
                            }
                            className="flex h-7 cursor-pointer items-center rounded-[var(--radius-sm)] px-2 text-xs text-[var(--text-primary)] outline-none hover:bg-[var(--accent-soft)]"
                          >
                            Explain Analyze (Execute)
                          </DropdownMenu.Item>
                          {activeConnection.engine !== "mongo" && (
                            <DropdownMenu.Item
                              onSelect={() =>
                                void runExplain(
                                  editorRef.current?.getRunTarget(false) ??
                                    activeTab.query,
                                  true,
                                  true,
                                )
                              }
                              className="flex h-7 cursor-pointer items-center rounded-[var(--radius-sm)] px-2 text-xs text-[var(--text-primary)] outline-none hover:bg-[var(--accent-soft)]"
                            >
                              Explain Analyze (Rollback Dry Run)
                            </DropdownMenu.Item>
                          )}
                        </DropdownMenu.Content>
                      </DropdownMenu.Portal>
                    </DropdownMenu.Root>
                  </div>
                )}

              {activeTab.running ? (
                <Tooltip content="Cancel Query" shortcutAction="query.cancel">
                  <Button
                    variant="danger"
                    size="xs"
                    onClick={() => void handleCancel()}
                  >
                    <Square className="h-3 w-3" />
                    Cancel
                  </Button>
                </Tooltip>
              ) : (
                <Tooltip content="Run Query" shortcutAction="query.run">
                  <Button
                    variant="primary"
                    size="xs"
                    onClick={() =>
                      void runSql(
                        editorRef.current?.getRunTarget(false) ?? activeTab.query,
                      )
                    }
                  >
                    <Play className="h-3 w-3" />
                    Run
                  </Button>
                </Tooltip>
              )}
            </div>
          </div>

          <QueryEditor
            ref={editorRef}
            value={activeTab.query}
            engine={activeTab.engine}
            catalog={sqlCatalog}
            mongoCatalog={mongoCatalog}
            targetTable={activeTab.targetTable}
            onLoadTableColumns={handleLoadTableColumns}
            onLoadCollectionFields={handleLoadCollectionFields}
            onChange={(val) => updateTabQuery(activeTab.id, val)}
            onRun={(sqlText) => void runSql(sqlText)}
            onRunSelection={(sqlText) => void runSql(sqlText)}
            onFormat={handleFormat}
            onSave={() => void handleSave()}
          />
        </section>

        {/* Split Divider */}
        <div
          role="separator"
          aria-orientation="horizontal"
          aria-label="Resize editor and results"
          onPointerDown={startSplitResize}
          className="h-1 shrink-0 cursor-ns-resize border-y border-[var(--border-subtle)] bg-[var(--bg-base)] hover:bg-[var(--accent)]"
        />

        {/* Results Pane */}
        <ResultsPane
          results={activeTab.lastResponse?.results ?? []}
          activeResultIndex={activeTab.activeResultIndex}
          onSelectResultIndex={(index) =>
            setTabExecutionState(activeTab.id, { activeResultIndex: index })
          }
          explainPlan={activeTab.lastExplainPlan}
          viewMode={activeTab.resultsViewMode}
          onViewModeChange={(mode) =>
            setTabExecutionState(activeTab.id, { resultsViewMode: mode })
          }
          loading={activeTab.running}
          error={activeTab.lastError}
          engine={activeConnection?.engine ?? null}
          tableName={activeTab.targetTable ?? activeTab.title}
          onExport={() => setExportModalOpen(true)}
          mongoStaging={
            activeConnection?.engine === "mongo" &&
            /\bdb\.(?:getCollection\(\s*['"]([^'"]+)['"]\s*\)|([A-Za-z_$][A-Za-z0-9_$.]*))\./.test(
              activeTab.query,
            )
              ? {
                  editable: !activeConnection.read_only,
                  collection:
                    /\bdb\.getCollection\(\s*['"]([^'"]+)['"]\s*\)/.exec(
                      activeTab.query,
                    )?.[1] ??
                    /\bdb\.([A-Za-z_$][A-Za-z0-9_$.]*)\./.exec(
                      activeTab.query,
                    )?.[1] ??
                    activeTab.title,
                  stagedEntries: entriesByTab[activeTab.id] ?? EMPTY_STAGED,
                  onStageMongoUpdate: (input) =>
                    stageMongoUpdate(activeTab.id, input),
                  onStageMongoDelete: (input) =>
                    stageMongoDelete(activeTab.id, input),
                  onDiscardEntry: (entryId) =>
                    discardEntry(activeTab.id, entryId),
                }
              : undefined
          }
        />
      </div>

      {historyOpen && <HistoryDrawer onClose={() => setHistoryOpen(false)} />}
      {drawerOpen && activeConnection?.engine === "mongo" && (
        <StagingDrawer
          tabId={activeTab.id}
          connectionId={activeTab.connectionId}
          engine={activeTab.engine}
          environment={activeTab.environment}
          readOnly={activeConnection.read_only}
          onClose={() => setDrawerOpen(false)}
          onApplied={() => void runSql(activeTab.query)}
        />
      )}

      <SaveQueryModal
        open={saveModalOpen}
        onOpenChange={setSaveModalOpen}
        connection={activeConnection}
        connectionId={activeTab.connectionId}
        engine={activeTab.engine}
        defaultTitle={activeTab.title}
        defaultTargetTable={
          activeTab.targetTable ??
          inferPrimaryTableFromQuery(activeTab.query, activeTab.engine)
        }
        queryBody={activeTab.query}
        onSaved={(saved) =>
          setTabExecutionState(activeTab.id, {
            savedQueryId: saved.id,
            title: saved.title,
            targetTable: saved.target_table ?? null,
            dirty: false,
          })
        }
      />

      <DestructiveGuardModal
        open={destructivePrompt !== null}
        onOpenChange={(open) => {
          if (!open) setDestructivePrompt(null);
        }}
        connection={activeConnection}
        sqlText={destructivePrompt?.sqlText ?? ""}
        reason={destructivePrompt?.reason ?? ""}
        submitting={activeTab.running}
        onConfirm={() => {
          if (destructivePrompt) {
            if (destructivePrompt.kind === "explain") {
              void runExplain(
                destructivePrompt.sqlText,
                Boolean(destructivePrompt.analyze),
                Boolean(destructivePrompt.rollbackDryRun),
                destructivePrompt.statementHash,
              );
            } else {
              void runSql(
                destructivePrompt.sqlText,
                destructivePrompt.statementHash,
              );
            }
          }
        }}
      />

      <ExportModal
        open={exportModalOpen}
        onOpenChange={setExportModalOpen}
        defaultTableName={activeTab.targetTable ?? activeTab.title}
        engine={activeConnection?.engine ?? null}
        columns={
          activeTab.lastResponse?.results[activeTab.activeResultIndex]
            ?.columns ?? []
        }
        rows={
          activeTab.lastResponse?.results[activeTab.activeResultIndex]?.rows ??
          []
        }
        querySource={
          activeTab.connectionId && activeTab.query.trim()
            ? {
                connectionId: activeTab.connectionId,
                database: activeTab.database,
                query: activeTab.query,
              }
            : null
        }
      />

      <ImportModal
        open={importModalOpen}
        onOpenChange={setImportModalOpen}
        connection={activeConnection}
        database={activeTab.database}
        defaultTargetObject=""
        targetColumns={[]}
      />

      <DumpModal
        open={dumpModalOpen}
        onOpenChange={setDumpModalOpen}
        connection={activeConnection}
        schemaName={activeTab.database}
      />

      <RestoreDumpModal
        open={restoreModalOpen}
        onOpenChange={setRestoreModalOpen}
        connection={activeConnection}
        database={activeTab.database}
      />
    </main>
  );
}
