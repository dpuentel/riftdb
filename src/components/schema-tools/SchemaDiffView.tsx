import {
  AlertTriangle,
  ArrowLeftRight,
  Copy,
  FileCode2,
  GitCompareArrows,
  Play,
  Search,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { EngineBadge, EnvBadge } from "@/components/ui/Badges";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Input";
import { Tooltip } from "@/components/ui/Tooltip";
import { copyTextToClipboard } from "@/lib/formatters";
import { compareSchemas, listSchemaNodes } from "@/lib/tauri";
import { useTabsStore, useToastStore, useWorkspaceStore } from "@/stores";
import type {
  ConnectionProfile,
  DiffStatus,
  SchemaDiffResult,
  TableDiff,
} from "@/types";

export interface SchemaDiffViewProps {
  tabId: string;
  initialSourceConnectionId: string | null;
  initialSourceSchemaName: string | null;
  initialTargetConnectionId: string | null;
  initialTargetSchemaName: string | null;
}

const SQL_ENGINES = new Set(["postgres", "mysql", "mariadb"]);

type DiffFilter = "all_changes" | "all" | DiffStatus;

function defaultSchemaForConn(conn: ConnectionProfile | null): string {
  if (!conn) return "public";
  return conn.engine === "postgres" ? "public" : conn.database_name || "public";
}

function statusPillClasses(status: DiffStatus): string {
  switch (status) {
    case "added":
      return "border-[var(--status-success)] bg-[var(--status-success-soft)] text-[var(--status-success)]";
    case "removed":
      return "border-[var(--status-danger)] bg-[var(--status-danger-soft)] text-[var(--status-danger)]";
    case "modified":
      return "border-[var(--status-warning)] bg-[var(--status-warning-soft)] text-[var(--status-warning)]";
    case "unchanged":
      return "border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-muted)]";
  }
}

function statusLabel(status: DiffStatus): string {
  switch (status) {
    case "added":
      return "+ Added";
    case "removed":
      return "- Removed";
    case "modified":
      return "~ Modified";
    case "unchanged":
      return "= Unchanged";
  }
}

export function SchemaDiffView({
  tabId,
  initialSourceConnectionId,
  initialSourceSchemaName,
  initialTargetConnectionId,
  initialTargetSchemaName,
}: SchemaDiffViewProps) {
  const connections = useWorkspaceStore((s) => s.connections);
  const openNewQueryTab = useTabsStore((s) => s.openNewQueryTab);
  const updateTabQuery = useTabsStore((s) => s.updateTabQuery);
  const setTabExecutionState = useTabsStore((s) => s.setTabExecutionState);
  const pushToast = useToastStore((s) => s.pushToast);

  const sqlConnections = useMemo(
    () => connections.filter((c) => SQL_ENGINES.has(c.engine)),
    [connections],
  );

  const [sourceConnId, setSourceConnId] = useState<string>(
    () =>
      initialSourceConnectionId &&
      sqlConnections.some((c) => c.id === initialSourceConnectionId)
        ? initialSourceConnectionId
        : (sqlConnections[0]?.id ?? ""),
  );
  const [targetConnId, setTargetConnId] = useState<string>(() => {
    if (
      initialTargetConnectionId &&
      sqlConnections.some((c) => c.id === initialTargetConnectionId)
    ) {
      return initialTargetConnectionId;
    }
    return sqlConnections[1]?.id ?? sqlConnections[0]?.id ?? "";
  });

  const sourceConn = useMemo(
    () => sqlConnections.find((c) => c.id === sourceConnId) ?? null,
    [sourceConnId, sqlConnections],
  );
  const targetConn = useMemo(
    () => sqlConnections.find((c) => c.id === targetConnId) ?? null,
    [sqlConnections, targetConnId],
  );

  const [sourceSchema, setSourceSchema] = useState<string>(
    () => initialSourceSchemaName || defaultSchemaForConn(sourceConn),
  );
  const [targetSchema, setTargetSchema] = useState<string>(
    () => initialTargetSchemaName || defaultSchemaForConn(targetConn),
  );
  const [sourceSchemas, setSourceSchemas] = useState<string[]>([]);
  const [targetSchemas, setTargetSchemas] = useState<string[]>([]);

  const [comparing, setComparing] = useState(false);
  const [result, setResult] = useState<SchemaDiffResult | null>(null);
  const [error, setError] = useState<string | null>(null);

  const [statusFilter, setStatusFilter] = useState<DiffFilter>("all_changes");
  const [searchQuery, setSearchQuery] = useState("");
  const [selectedTableName, setSelectedTableName] = useState<string | null>(
    null,
  );
  const [ddlScope, setDdlScope] = useState<"selected" | "full">("selected");

  useEffect(() => {
    if (!sourceConn) {
      setSourceSchemas([]);
      return;
    }
    let cancelled = false;
    void listSchemaNodes(sourceConn.id, null)
      .then((nodes) => {
        if (cancelled) return;
        const names = nodes
          .filter((n) => n.kind === "schema" || n.kind === "database")
          .map((n) => n.name);
        setSourceSchemas(names);
        if (names.length > 0 && !names.includes(sourceSchema)) {
          setSourceSchema(
            sourceConn.engine === "postgres" && names.includes("public")
              ? "public"
              : (names[0] ?? defaultSchemaForConn(sourceConn)),
          );
        }
      })
      .catch(() => {
        if (!cancelled) setSourceSchemas([]);
      });
    return () => {
      cancelled = true;
    };
  }, [sourceConn?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!targetConn) {
      setTargetSchemas([]);
      return;
    }
    let cancelled = false;
    void listSchemaNodes(targetConn.id, null)
      .then((nodes) => {
        if (cancelled) return;
        const names = nodes
          .filter((n) => n.kind === "schema" || n.kind === "database")
          .map((n) => n.name);
        setTargetSchemas(names);
        if (names.length > 0 && !names.includes(targetSchema)) {
          setTargetSchema(
            targetConn.engine === "postgres" && names.includes("public")
              ? "public"
              : (names[0] ?? defaultSchemaForConn(targetConn)),
          );
        }
      })
      .catch(() => {
        if (!cancelled) setTargetSchemas([]);
      });
    return () => {
      cancelled = true;
    };
  }, [targetConn?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const runCompare = useCallback(async () => {
    if (!sourceConn || !targetConn) return;
    setComparing(true);
    setError(null);
    setTabExecutionState(tabId, { running: true });
    try {
      const diff = await compareSchemas({
        source: {
          connection_id: sourceConn.id,
          schema_name: sourceSchema.trim() || null,
        },
        target: {
          connection_id: targetConn.id,
          schema_name: targetSchema.trim() || null,
        },
        dialect: targetConn.engine,
      });
      setResult(diff);
      const firstChanged =
        diff.tables.find((t) => t.status !== "unchanged") ?? diff.tables[0];
      setSelectedTableName(firstChanged?.table_name ?? null);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setError(msg);
      pushToast({
        variant: "error",
        title: "Schema comparison failed",
        description: msg,
      });
    } finally {
      setComparing(false);
      setTabExecutionState(tabId, { running: false });
    }
  }, [
    pushToast,
    setTabExecutionState,
    sourceConn,
    sourceSchema,
    tabId,
    targetConn,
    targetSchema,
  ]);

  useEffect(() => {
    if (sourceConn && targetConn) {
      void runCompare();
    }
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const filteredTables = useMemo(() => {
    if (!result) return [];
    const q = searchQuery.trim().toLowerCase();
    return result.tables.filter((t) => {
      if (statusFilter === "all_changes" && t.status === "unchanged") {
        return false;
      }
      if (
        statusFilter !== "all" &&
        statusFilter !== "all_changes" &&
        t.status !== statusFilter
      ) {
        return false;
      }
      if (!q) return true;
      return (
        t.table_name.toLowerCase().includes(q) ||
        t.columns.some((c) => c.name.toLowerCase().includes(q)) ||
        t.indexes.some((i) => i.name.toLowerCase().includes(q)) ||
        t.foreign_keys.some((f) => f.name.toLowerCase().includes(q))
      );
    });
  }, [result, searchQuery, statusFilter]);

  const selectedTable: TableDiff | null = useMemo(() => {
    if (!result) return null;
    if (selectedTableName) {
      const found = filteredTables.find(
        (t) => t.table_name === selectedTableName,
      );
      if (found) return found;
    }
    return filteredTables[0] ?? null;
  }, [filteredTables, result, selectedTableName]);

  const activeDdlText = useMemo(() => {
    if (!result) return "";
    if (ddlScope === "full") {
      return result.preview_ddl;
    }
    if (!selectedTable || selectedTable.preview_ddl.length === 0) return "";
    return `-- Table: ${selectedTable.table_name}\n${selectedTable.preview_ddl.join("\n")}`;
  }, [ddlScope, result, selectedTable]);

  const handleSwap = () => {
    const nextSrcId = targetConnId;
    const nextSrcSchema = targetSchema;
    setTargetConnId(sourceConnId);
    setTargetSchema(sourceSchema);
    setSourceConnId(nextSrcId);
    setSourceSchema(nextSrcSchema);
  };

  const handleCopyDdl = async () => {
    if (!activeDdlText.trim()) return;
    const ok = await copyTextToClipboard(activeDdlText);
    pushToast({
      variant: ok ? "success" : "info",
      title: ok ? "Preview DDL copied" : "Preview DDL ready",
    });
  };

  const handleOpenInEditor = () => {
    if (!activeDdlText.trim()) return;
    const tab = openNewQueryTab(targetConn);
    updateTabQuery(tab.id, activeDdlText);
  };

  if (sqlConnections.length === 0) {
    return (
      <div className="flex flex-1 flex-col items-center justify-center gap-2 p-8 text-center text-xs text-[var(--text-muted)]">
        <GitCompareArrows className="h-8 w-8 text-[var(--accent)] opacity-70" />
        <p className="text-sm font-medium text-[var(--text-primary)]">
          No SQL Connections Available
        </p>
        <p className="max-w-md">
          Configure at least one PostgreSQL, MySQL, or MariaDB connection to
          compare schemas and preview migration DDL.
        </p>
      </div>
    );
  }

  return (
    <section
      aria-label="Schema Diff Comparator"
      data-testid="schema-diff-view"
      className="flex min-h-0 flex-1 flex-col bg-[var(--bg-surface)] text-xs"
    >
      {/* Top Selector Bar */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-subtle)] bg-[var(--bg-base)] px-3 py-2">
        <div className="flex flex-wrap items-center gap-2">
          <div className="flex items-center gap-1.5">
            <span className="font-medium text-[var(--text-muted)]">Source:</span>
            {sourceConn && (
              <>
                <EngineBadge engine={sourceConn.engine} />
                <EnvBadge environment={sourceConn.environment} />
              </>
            )}
            <select
              aria-label="Source connection"
              value={sourceConnId}
              onChange={(e) => {
                const next =
                  sqlConnections.find((c) => c.id === e.target.value) ?? null;
                setSourceConnId(e.target.value);
                setSourceSchema(defaultSchemaForConn(next));
              }}
              className="h-7 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 text-xs text-[var(--text-primary)]"
            >
              {sqlConnections.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </select>
            {sourceSchemas.length > 0 ? (
              <select
                aria-label="Source schema"
                value={sourceSchema}
                onChange={(e) => setSourceSchema(e.target.value)}
                className="h-7 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 font-mono text-xs text-[var(--text-primary)]"
              >
                {sourceSchemas.map((s) => (
                  <option key={s} value={s}>
                    {s}
                  </option>
                ))}
              </select>
            ) : (
              <Input
                aria-label="Source schema"
                value={sourceSchema}
                onChange={(e) => setSourceSchema(e.target.value)}
                className="h-7 w-28 font-mono text-xs"
              />
            )}
          </div>

          <Tooltip content="Swap source and target">
            <Button
              type="button"
              variant="ghost"
              size="xs"
              aria-label="Swap source and target"
              onClick={handleSwap}
            >
              <ArrowLeftRight className="h-3.5 w-3.5" />
            </Button>
          </Tooltip>

          <div className="flex items-center gap-1.5">
            <span className="font-medium text-[var(--text-muted)]">Target:</span>
            {targetConn && (
              <>
                <EngineBadge engine={targetConn.engine} />
                <EnvBadge environment={targetConn.environment} />
              </>
            )}
            <select
              aria-label="Target connection"
              value={targetConnId}
              onChange={(e) => {
                const next =
                  sqlConnections.find((c) => c.id === e.target.value) ?? null;
                setTargetConnId(e.target.value);
                setTargetSchema(defaultSchemaForConn(next));
              }}
              className="h-7 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 text-xs text-[var(--text-primary)]"
            >
              {sqlConnections.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </select>
            {targetSchemas.length > 0 ? (
              <select
                aria-label="Target schema"
                value={targetSchema}
                onChange={(e) => setTargetSchema(e.target.value)}
                className="h-7 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 font-mono text-xs text-[var(--text-primary)]"
              >
                {targetSchemas.map((s) => (
                  <option key={s} value={s}>
                    {s}
                  </option>
                ))}
              </select>
            ) : (
              <Input
                aria-label="Target schema"
                value={targetSchema}
                onChange={(e) => setTargetSchema(e.target.value)}
                className="h-7 w-28 font-mono text-xs"
              />
            )}
          </div>
        </div>

        <Button
          type="button"
          variant="primary"
          size="xs"
          disabled={comparing || !sourceConn || !targetConn}
          onClick={() => void runCompare()}
          data-testid="compare-schemas-btn"
        >
          <Play className="h-3 w-3" />
          {comparing ? "Comparing…" : "Compare Schemas"}
        </Button>
      </div>

      {/* Summary & Filters */}
      {result && (
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-subtle)] bg-[var(--bg-base)] px-3 py-1.5">
          <div className="flex flex-wrap items-center gap-1.5 text-[0.6875rem]">
            {(
              [
                {
                  id: "all_changes" as DiffFilter,
                  label: `All Changes (${result.summary.tables_added + result.summary.tables_removed + result.summary.tables_modified})`,
                },
                {
                  id: "added" as DiffFilter,
                  label: `Added (${result.summary.tables_added})`,
                },
                {
                  id: "removed" as DiffFilter,
                  label: `Removed (${result.summary.tables_removed})`,
                },
                {
                  id: "modified" as DiffFilter,
                  label: `Modified (${result.summary.tables_modified})`,
                },
                {
                  id: "unchanged" as DiffFilter,
                  label: `Unchanged (${result.summary.tables_unchanged})`,
                },
              ] satisfies Array<{ id: DiffFilter; label: string }>
            ).map((item) => (
              <button
                key={item.id}
                type="button"
                onClick={() => setStatusFilter(item.id)}
                className={`rounded-[var(--radius-sm)] border px-2 py-0.5 tabular-nums transition-colors cursor-pointer ${
                  statusFilter === item.id
                    ? "border-[var(--accent)] bg-[var(--accent-soft)] font-semibold text-[var(--accent)]"
                    : "border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                }`}
              >
                {item.label}
              </button>
            ))}
          </div>

          <div className="relative">
            <Search className="pointer-events-none absolute left-2 top-1/2 h-3 w-3 -translate-y-1/2 text-[var(--text-muted)]" />
            <Input
              aria-label="Filter diff tables"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Filter tables or columns…"
              className="h-6 w-48 pl-6 text-xs"
            />
          </div>
        </div>
      )}

      {result && result.warnings.length > 0 && (
        <div className="flex items-start gap-2 border-b border-[var(--border-subtle)] bg-[var(--status-warning-soft)] px-3 py-1.5 text-[0.6875rem] text-[var(--status-warning)]">
          <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          <div className="space-y-0.5">
            {result.warnings.map((w, idx) => (
              <div key={idx}>{w}</div>
            ))}
          </div>
        </div>
      )}

      {error ? (
        <div className="m-4 rounded-[var(--radius-md)] border border-[var(--status-danger)] bg-[var(--status-danger-soft)] p-3 font-mono text-xs text-[var(--status-danger)]">
          {error}
        </div>
      ) : comparing && !result ? (
        <div className="flex flex-1 items-center justify-center p-6 text-xs text-[var(--text-secondary)]">
          Comparing introspected SQL schemas…
        </div>
      ) : !result ? null : (
        <div className="flex min-h-0 flex-1 overflow-hidden">
          {/* Left: Table list */}
          <aside className="w-64 shrink-0 overflow-y-auto border-r border-[var(--border-subtle)] bg-[var(--bg-base)] p-2 rift-scroll">
            {filteredTables.length === 0 ? (
              <div className="p-3 text-center text-[0.6875rem] text-[var(--text-muted)]">
                No tables match the selected diff filter.
              </div>
            ) : (
              <div className="space-y-1">
                {filteredTables.map((t) => {
                  const active = selectedTable?.table_name === t.table_name;
                  return (
                    <button
                      key={t.table_name}
                      type="button"
                      onClick={() => setSelectedTableName(t.table_name)}
                      className={`flex w-full items-center justify-between gap-2 rounded-[var(--radius-sm)] border px-2.5 py-1.5 text-left transition-colors cursor-pointer ${
                        active
                          ? "border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--text-primary)]"
                          : "border-transparent hover:bg-[var(--bg-elevated)] text-[var(--text-secondary)]"
                      }`}
                    >
                      <span className="truncate font-mono font-medium">
                        {t.table_name}
                      </span>
                      <span
                        className={`shrink-0 rounded-[var(--radius-sm)] border px-1.5 py-0.5 font-mono text-[0.625rem] uppercase ${statusPillClasses(t.status)}`}
                      >
                        {t.status}
                      </span>
                    </button>
                  );
                })}
              </div>
            )}
          </aside>

          {/* Right: Side-by-side detail + Preview DDL */}
          <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
            <div className="min-h-0 flex-1 overflow-y-auto p-3 space-y-4 rift-scroll">
              {!selectedTable ? (
                <div className="p-6 text-center text-[var(--text-muted)]">
                  Select a table from the left list to inspect column, index,
                  and foreign-key differences.
                </div>
              ) : (
                <>
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <span className="font-mono text-sm font-semibold text-[var(--text-primary)]">
                        {selectedTable.table_name}
                      </span>
                      <span
                        className={`rounded-[var(--radius-sm)] border px-1.5 py-0.5 font-mono text-[0.625rem] ${statusPillClasses(selectedTable.status)}`}
                      >
                        {statusLabel(selectedTable.status)}
                      </span>
                    </div>
                    <span className="text-[0.6875rem] text-[var(--text-muted)]">
                      {result.source_schema} → {result.target_schema}
                    </span>
                  </div>

                  {/* Columns Diff */}
                  <div className="space-y-1.5">
                    <h3 className="font-semibold text-[var(--text-primary)]">
                      Columns ({selectedTable.columns.length})
                    </h3>
                    <div className="overflow-auto rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-base)]">
                      <table className="w-full border-collapse text-left">
                        <thead className="bg-[var(--bg-elevated)] text-[0.6875rem] text-[var(--text-muted)]">
                          <tr className="border-b border-[var(--border-subtle)]">
                            <th className="px-2.5 py-1.5 font-medium">Status</th>
                            <th className="px-2.5 py-1.5 font-medium">Column</th>
                            <th className="px-2.5 py-1.5 font-medium">
                              Source ({result.source_schema})
                            </th>
                            <th className="px-2.5 py-1.5 font-medium">
                              Target ({result.target_schema})
                            </th>
                            <th className="px-2.5 py-1.5 font-medium">
                              Differences
                            </th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-[var(--border-subtle)]">
                          {selectedTable.columns.map((c) => (
                            <tr key={c.name}>
                              <td className="px-2.5 py-1.5">
                                <span
                                  className={`rounded-[var(--radius-sm)] border px-1.5 py-0.5 font-mono text-[0.625rem] ${statusPillClasses(c.status)}`}
                                >
                                  {c.status}
                                </span>
                              </td>
                              <td className="px-2.5 py-1.5 font-mono text-[var(--text-primary)]">
                                {c.name}
                              </td>
                              <td className="px-2.5 py-1.5 font-mono text-[0.6875rem] text-[var(--text-secondary)]">
                                {c.source
                                  ? `${c.source.data_type}${c.source.nullable ? " NULL" : " NOT NULL"}${c.source.default_value ? ` DEFAULT ${c.source.default_value}` : ""}`
                                  : "—"}
                              </td>
                              <td className="px-2.5 py-1.5 font-mono text-[0.6875rem] text-[var(--text-secondary)]">
                                {c.target
                                  ? `${c.target.data_type}${c.target.nullable ? " NULL" : " NOT NULL"}${c.target.default_value ? ` DEFAULT ${c.target.default_value}` : ""}`
                                  : "—"}
                              </td>
                              <td className="px-2.5 py-1.5 text-[0.6875rem] text-[var(--text-primary)]">
                                {c.changes.length > 0
                                  ? c.changes.join(" · ")
                                  : "—"}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </div>

                  {/* Indexes Diff */}
                  {selectedTable.indexes.length > 0 && (
                    <div className="space-y-1.5">
                      <h3 className="font-semibold text-[var(--text-primary)]">
                        Indexes ({selectedTable.indexes.length})
                      </h3>
                      <div className="overflow-auto rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-base)]">
                        <table className="w-full border-collapse text-left">
                          <thead className="bg-[var(--bg-elevated)] text-[0.6875rem] text-[var(--text-muted)]">
                            <tr className="border-b border-[var(--border-subtle)]">
                              <th className="px-2.5 py-1.5 font-medium">
                                Status
                              </th>
                              <th className="px-2.5 py-1.5 font-medium">
                                Index
                              </th>
                              <th className="px-2.5 py-1.5 font-medium">
                                Details
                              </th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-[var(--border-subtle)]">
                            {selectedTable.indexes.map((idx) => (
                              <tr key={idx.name}>
                                <td className="px-2.5 py-1.5">
                                  <span
                                    className={`rounded-[var(--radius-sm)] border px-1.5 py-0.5 font-mono text-[0.625rem] ${statusPillClasses(idx.status)}`}
                                  >
                                    {idx.status}
                                  </span>
                                </td>
                                <td className="px-2.5 py-1.5 font-mono text-[var(--text-primary)]">
                                  {idx.name}
                                </td>
                                <td className="px-2.5 py-1.5 text-[0.6875rem] text-[var(--text-secondary)]">
                                  {idx.changes.length > 0
                                    ? idx.changes.join(" · ")
                                    : `${(idx.source ?? idx.target)?.unique ? "UNIQUE " : ""}(${(idx.source ?? idx.target)?.columns.join(", ") ?? ""})`}
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    </div>
                  )}

                  {/* Foreign Keys Diff */}
                  {selectedTable.foreign_keys.length > 0 && (
                    <div className="space-y-1.5">
                      <h3 className="font-semibold text-[var(--text-primary)]">
                        Foreign Keys ({selectedTable.foreign_keys.length})
                      </h3>
                      <div className="overflow-auto rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-base)]">
                        <table className="w-full border-collapse text-left">
                          <thead className="bg-[var(--bg-elevated)] text-[0.6875rem] text-[var(--text-muted)]">
                            <tr className="border-b border-[var(--border-subtle)]">
                              <th className="px-2.5 py-1.5 font-medium">
                                Status
                              </th>
                              <th className="px-2.5 py-1.5 font-medium">
                                Constraint
                              </th>
                              <th className="px-2.5 py-1.5 font-medium">
                                Details
                              </th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-[var(--border-subtle)]">
                            {selectedTable.foreign_keys.map((fk) => (
                              <tr key={fk.name}>
                                <td className="px-2.5 py-1.5">
                                  <span
                                    className={`rounded-[var(--radius-sm)] border px-1.5 py-0.5 font-mono text-[0.625rem] ${statusPillClasses(fk.status)}`}
                                  >
                                    {fk.status}
                                  </span>
                                </td>
                                <td className="px-2.5 py-1.5 font-mono text-[var(--text-primary)]">
                                  {fk.name}
                                </td>
                                <td className="px-2.5 py-1.5 text-[0.6875rem] text-[var(--text-secondary)]">
                                  {fk.changes.length > 0
                                    ? fk.changes.join(" · ")
                                    : `${(fk.source ?? fk.target)?.columns.join(", ")} -> ${(fk.source ?? fk.target)?.referenced_table}`}
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    </div>
                  )}
                </>
              )}
            </div>

            {/* Bottom Non-Destructive Preview DDL Panel */}
            <div className="flex h-48 shrink-0 flex-col border-t border-[var(--border-subtle)] bg-[var(--bg-base)]">
              <div className="flex items-center justify-between gap-2 border-b border-[var(--border-subtle)] px-3 py-1.5">
                <div className="flex items-center gap-2">
                  <span className="font-semibold text-[var(--text-primary)]">
                    Non-Destructive Migration DDL Preview
                  </span>
                  <div className="inline-flex rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-0.5 text-[0.6875rem]">
                    <button
                      type="button"
                      onClick={() => setDdlScope("selected")}
                      className={`rounded-[var(--radius-sm)] px-2 py-0.5 cursor-pointer ${
                        ddlScope === "selected"
                          ? "bg-[var(--accent-soft)] font-semibold text-[var(--accent)]"
                          : "text-[var(--text-secondary)]"
                      }`}
                    >
                      Selected Table
                    </button>
                    <button
                      type="button"
                      onClick={() => setDdlScope("full")}
                      className={`rounded-[var(--radius-sm)] px-2 py-0.5 cursor-pointer ${
                        ddlScope === "full"
                          ? "bg-[var(--accent-soft)] font-semibold text-[var(--accent)]"
                          : "text-[var(--text-secondary)]"
                      }`}
                    >
                      Full Script
                    </button>
                  </div>
                </div>

                <div className="flex items-center gap-1.5">
                  <Button
                    type="button"
                    variant="ghost"
                    size="xs"
                    disabled={!activeDdlText.trim()}
                    onClick={() => void handleCopyDdl()}
                  >
                    <Copy className="h-3 w-3" />
                    Copy DDL
                  </Button>
                  <Button
                    type="button"
                    variant="default"
                    size="xs"
                    disabled={!activeDdlText.trim()}
                    onClick={handleOpenInEditor}
                    data-testid="schema-diff-open-editor-btn"
                  >
                    <FileCode2 className="h-3 w-3" />
                    Open in Query Editor
                  </Button>
                </div>
              </div>

              <pre
                data-testid="schema-diff-ddl-preview"
                className="flex-1 overflow-auto p-3 font-mono text-[0.6875rem] leading-relaxed text-[var(--text-primary)] rift-scroll"
              >
                {activeDdlText.trim() ||
                  "-- No migration statements needed for this selection."}
              </pre>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
