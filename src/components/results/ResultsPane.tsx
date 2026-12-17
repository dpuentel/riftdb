import * as DropdownMenu from "@radix-ui/react-dropdown-menu";
import {
  AlertTriangle,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Copy,
  Download,
  GitBranch,
  Lock,
  PanelRight,
  X,
} from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { DecoderScriptModal } from "@/components/modals/DecoderScriptModal";
import { Button } from "@/components/ui/Button";
import { cellToPlainJsValue } from "@/lib/cellDecoders";
import {
  copyTextToClipboard,
  formatCellForClipboard,
  serializeRowsAsCsv,
  serializeRowsAsJson,
  serializeRowsAsMarkdown,
  serializeRowsAsSqlInsert,
} from "@/lib/formatters";
import { decoderColumnKey, useDecoderStore, useToastStore } from "@/stores";
import type {
  ColumnDecoderAssignment,
  EngineKind,
  ExplainPlanResponse,
  QueryResult,
  SortDirection,
} from "@/types";
import { CellInspector } from "./CellInspector";
import {
  DataGrid,
  type DataGridStagingProps,
  type SelectedCellTarget,
} from "./DataGrid";
import { ExplainPlanViewer } from "./ExplainPlanViewer";
import {
  MongoViewer,
  type MongoQuickBarProps,
  type MongoStagingProps,
} from "./MongoViewer";

export interface TablePaginationState {
  page: number;
  pageSize: number;
  estimatedTotalRows?: number | null;
  hasMore: boolean;
  onPageChange: (page: number) => void;
  onPageSizeChange: (pageSize: number) => void;
  onClearSort?: () => void;
}

export interface ResultsPaneProps {
  results: QueryResult[];
  activeResultIndex?: number;
  onSelectResultIndex?: (index: number) => void;
  loading?: boolean;
  error?: string | null;
  engine?: EngineKind | null;
  tableName?: string;
  sortColumn?: string | null;
  sortDirection?: SortDirection | null;
  onSort?: (columnName: string) => void;
  onExport?: () => void;
  explainPlan?: ExplainPlanResponse | null;
  viewMode?: "results" | "explain";
  onViewModeChange?: (mode: "results" | "explain") => void;
  pagination?: TablePaginationState;
  staging?: DataGridStagingProps;
  mongoQuickBar?: MongoQuickBarProps;
  mongoStaging?: MongoStagingProps;
}

const PAGE_SIZE_OPTIONS = [100, 250, 500, 1000, 2500] as const;

export function ResultsPane({
  results,
  activeResultIndex = 0,
  onSelectResultIndex,
  loading = false,
  error = null,
  engine = null,
  tableName = "results",
  sortColumn = null,
  sortDirection = null,
  onSort,
  onExport,
  explainPlan = null,
  viewMode = "results",
  onViewModeChange,
  pagination,
  staging,
  mongoQuickBar,
  mongoStaging,
}: ResultsPaneProps) {
  const pushToast = useToastStore((s) => s.pushToast);
  const decoderScripts = useDecoderStore((s) => s.scripts);
  const allColumnDecoders = useDecoderStore((s) => s.columnDecoders);
  const setColumnDecoder = useDecoderStore((s) => s.setColumnDecoder);
  const [selectedCell, setSelectedCell] = useState<SelectedCellTarget | null>(
    null,
  );
  const [inspectorOpen, setInspectorOpen] = useState(false);
  const [decoderModalOpen, setDecoderModalOpen] = useState(false);

  const safeIndex = Math.min(
    Math.max(0, activeResultIndex),
    Math.max(0, results.length - 1),
  );
  const activeResult = results[safeIndex] ?? null;
  const showingExplain = viewMode === "explain" && explainPlan !== null;
  const decoderScopeKey = `${engine ?? "sql"}:${tableName || "results"}`;

  const colDecodersForResult = useMemo(() => {
    const out: Record<string, ColumnDecoderAssignment> = {};
    if (!activeResult) return out;
    for (const col of activeResult.columns) {
      const a = allColumnDecoders[decoderColumnKey(decoderScopeKey, col.name)];
      if (a) out[col.name] = a;
    }
    return out;
  }, [activeResult, allColumnDecoders, decoderScopeKey]);

  const selectedRowValues = useMemo(() => {
    if (!activeResult || !selectedCell) return {};
    const row = activeResult.rows[selectedCell.rowIndex];
    if (!row) return {};
    return Object.fromEntries(
      activeResult.columns.map((c, idx) => [
        c.name,
        cellToPlainJsValue(row[idx] ?? { kind: "null" }),
      ]),
    );
  }, [activeResult, selectedCell]);

  useEffect(() => {
    setSelectedCell(null);
  }, [activeResult]);

  const handleCopyAll = async (
    format: "csv" | "json" | "markdown" | "sql",
  ) => {
    if (!activeResult) return;
    let output = "";
    let label = "CSV";
    switch (format) {
      case "csv":
        output = serializeRowsAsCsv(activeResult.columns, activeResult.rows);
        label = "CSV";
        break;
      case "json":
        output = serializeRowsAsJson(activeResult.columns, activeResult.rows);
        label = "JSON";
        break;
      case "markdown":
        output = serializeRowsAsMarkdown(
          activeResult.columns,
          activeResult.rows,
        );
        label = "Markdown";
        break;
      case "sql":
        output = serializeRowsAsSqlInsert(
          tableName,
          activeResult.columns,
          activeResult.rows,
          engine,
        );
        label = "SQL INSERT";
        break;
    }
    const ok = await copyTextToClipboard(output);
    pushToast({
      variant: ok ? "success" : "info",
      title: ok ? `Copied all rows as ${label}` : `Prepared ${label}`,
      description: `${activeResult.rows.length.toLocaleString()} row(s) serialized.`,
    });
  };

  return (
    <section
      aria-label="Results pane"
      className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-[var(--bg-surface)]"
    >
      {/* MultiResultBar + Telemetry Toolbar */}
      <div className="flex min-h-8 shrink-0 flex-wrap items-center justify-between gap-2 border-b border-[var(--border-subtle)] bg-[var(--bg-base)] px-3 py-1 text-xs">
        <div className="flex min-w-0 items-center gap-1.5">
          {results.length > 0 || explainPlan ? (
            <div
              role="tablist"
              aria-label="Query result sets"
              className="flex items-center gap-1"
            >
              {results.map((res, idx) => {
                const selected = !showingExplain && idx === safeIndex;
                const countText =
                  res.columns.length > 0
                    ? `${res.rows.length.toLocaleString()} rows`
                    : `${res.affected_rows ?? 0} affected`;
                return (
                  <button
                    key={`${res.statement_index}-${idx}`}
                    type="button"
                    role="tab"
                    aria-selected={selected}
                    data-testid={`result-tab-${idx}`}
                    onClick={() => {
                      onViewModeChange?.("results");
                      onSelectResultIndex?.(idx);
                    }}
                    className={`flex h-6 items-center gap-1.5 rounded-[var(--radius-sm)] border px-2 text-xs transition-colors cursor-pointer ${
                      selected
                        ? "border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--text-primary)]"
                        : "border-transparent text-[var(--text-secondary)] hover:bg-[var(--bg-elevated)] hover:text-[var(--text-primary)]"
                    }`}
                  >
                    <span className="font-medium">Result {idx + 1}</span>
                    <span className="tabular-nums font-mono text-[0.625rem] text-[var(--text-muted)]">
                      {countText} · {res.duration_ms}ms
                    </span>
                  </button>
                );
              })}

              {explainPlan && (
                <button
                  type="button"
                  role="tab"
                  aria-selected={showingExplain}
                  data-testid="result-tab-explain"
                  onClick={() => onViewModeChange?.("explain")}
                  className={`flex h-6 items-center gap-1.5 rounded-[var(--radius-sm)] border px-2 text-xs transition-colors cursor-pointer ${
                    showingExplain
                      ? "border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--text-primary)]"
                      : "border-transparent text-[var(--text-secondary)] hover:bg-[var(--bg-elevated)] hover:text-[var(--text-primary)]"
                  }`}
                >
                  <GitBranch className="h-3 w-3 text-[var(--accent)]" />
                  <span className="font-medium">Explain Plan</span>
                </button>
              )}
            </div>
          ) : (
            <span className="font-medium text-[var(--text-secondary)]">
              Results
            </span>
          )}
        </div>

        <div className="flex items-center gap-2">
          {staging && !staging.editable && staging.lockReason && (
            <span
              data-testid="editing-lock-indicator"
              className="inline-flex items-center gap-1 rounded border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-1.5 py-0.5 text-[0.625rem] text-[var(--text-secondary)]"
            >
              <Lock className="h-2.5 w-2.5 text-[var(--status-warning)]" />
              {staging.lockReason}
            </span>
          )}
          {!showingExplain && activeResult && (
            <div className="tabular-nums flex items-center gap-2 font-mono text-[0.6875rem] text-[var(--text-secondary)]">
              <span>{activeResult.rows.length.toLocaleString()} rows</span>
              <span>·</span>
              <span>{activeResult.duration_ms} ms</span>
              {activeResult.affected_rows !== null && (
                <>
                  <span>·</span>
                  <span>
                    {activeResult.affected_rows.toLocaleString()} affected
                  </span>
                </>
              )}
              {activeResult.truncated && !pagination && (
                <span className="inline-flex items-center gap-1 rounded border border-[var(--status-warning)] bg-[var(--status-warning-soft)] px-1.5 py-0 text-[0.625rem] text-[var(--status-warning)]">
                  <AlertTriangle className="h-2.5 w-2.5" />
                  Truncated
                </span>
              )}
            </div>
          )}

          {!showingExplain && activeResult && activeResult.columns.length > 0 && (
            <>
              <DropdownMenu.Root>
                <DropdownMenu.Trigger asChild>
                  <Button variant="ghost" size="xs">
                    <Copy className="h-3 w-3" />
                    Copy
                    <ChevronDown className="h-3 w-3" />
                  </Button>
                </DropdownMenu.Trigger>
                <DropdownMenu.Portal>
                  <DropdownMenu.Content
                    align="end"
                    sideOffset={4}
                    className="z-50 w-44 rounded-[var(--radius-md)] border border-[var(--border-strong)] bg-[var(--bg-elevated)] p-1 shadow-xl"
                  >
                    <DropdownMenu.Item
                      onSelect={() => void handleCopyAll("csv")}
                      className="flex h-7 cursor-pointer items-center rounded-[var(--radius-sm)] px-2 text-xs text-[var(--text-primary)] outline-none hover:bg-[var(--accent-soft)]"
                    >
                      Copy all as CSV
                    </DropdownMenu.Item>
                    <DropdownMenu.Item
                      onSelect={() => void handleCopyAll("json")}
                      className="flex h-7 cursor-pointer items-center rounded-[var(--radius-sm)] px-2 text-xs text-[var(--text-primary)] outline-none hover:bg-[var(--accent-soft)]"
                    >
                      Copy all as JSON
                    </DropdownMenu.Item>
                    <DropdownMenu.Item
                      onSelect={() => void handleCopyAll("markdown")}
                      className="flex h-7 cursor-pointer items-center rounded-[var(--radius-sm)] px-2 text-xs text-[var(--text-primary)] outline-none hover:bg-[var(--accent-soft)]"
                    >
                      Copy all as Markdown
                    </DropdownMenu.Item>
                    <DropdownMenu.Item
                      onSelect={() => void handleCopyAll("sql")}
                      className="flex h-7 cursor-pointer items-center rounded-[var(--radius-sm)] px-2 text-xs text-[var(--text-primary)] outline-none hover:bg-[var(--accent-soft)]"
                    >
                      Copy all as SQL INSERT
                    </DropdownMenu.Item>
                  </DropdownMenu.Content>
                </DropdownMenu.Portal>
              </DropdownMenu.Root>

              {onExport && (
                <Button
                  variant="ghost"
                  size="xs"
                  onClick={onExport}
                  aria-label="Export dataset"
                >
                  <Download className="h-3 w-3" />
                  Export
                </Button>
              )}

              <Button
                variant={inspectorOpen ? "default" : "ghost"}
                size="xs"
                onClick={() => setInspectorOpen((v) => !v)}
                aria-label="Toggle cell inspector"
              >
                <PanelRight className="h-3 w-3" />
                Inspector
              </Button>
            </>
          )}
        </div>
      </div>

      {/* Main content area: Grid + Optional Slide-Over Cell Inspector */}
      <div className="flex min-h-0 min-w-0 flex-1 overflow-hidden">
        {error ? (
          <div className="flex-1 overflow-auto p-3">
            <div className="rounded-[var(--radius-md)] border border-[var(--status-danger)] bg-[var(--status-danger-soft)] p-3 font-mono text-xs text-[var(--status-danger)]">
              {error}
            </div>
          </div>
        ) : loading && !activeResult && !showingExplain ? (
          <div className="flex flex-1 items-center justify-center p-6 text-xs text-[var(--text-secondary)]">
            Executing query...
          </div>
        ) : showingExplain && explainPlan ? (
          <ExplainPlanViewer plan={explainPlan} />
        ) : activeResult ? (
          <>
            {engine === "mongo" ? (
              <MongoViewer
                result={activeResult}
                collectionName={tableName}
                sortColumn={sortColumn}
                sortDirection={sortDirection}
                onSort={onSort}
                selectedCell={selectedCell}
                onSelectCell={(target) => setSelectedCell(target)}
                onInspectCell={(target) => {
                  setSelectedCell(target);
                  setInspectorOpen(true);
                }}
                quickBar={mongoQuickBar}
                mongoStaging={mongoStaging}
              />
            ) : (
              <DataGrid
                result={activeResult}
                engine={engine}
                tableName={tableName}
                sortColumn={sortColumn}
                sortDirection={sortDirection}
                onSort={onSort}
                selectedCell={selectedCell}
                onSelectCell={(target) => setSelectedCell(target)}
                onInspectCell={(target) => {
                  setSelectedCell(target);
                  setInspectorOpen(true);
                }}
                staging={staging}
                columnDecoders={colDecodersForResult}
                decoderScripts={decoderScripts}
                onSetColumnDecoder={(colName, assignment) => {
                  void setColumnDecoder(decoderScopeKey, colName, assignment);
                }}
                onManageDecoders={() => setDecoderModalOpen(true)}
              />
            )}
            {inspectorOpen && selectedCell && (
              <CellInspector
                target={selectedCell}
                rowValues={selectedRowValues}
                decoderAssignment={
                  colDecodersForResult[selectedCell.column.name] ?? null
                }
                decoderScripts={decoderScripts}
                onChangeDecoder={(assignment) => {
                  void setColumnDecoder(
                    decoderScopeKey,
                    selectedCell.column.name,
                    assignment,
                  );
                }}
                onOpenDecoderManager={() => setDecoderModalOpen(true)}
                onClose={() => setInspectorOpen(false)}
              />
            )}
          </>
        ) : (
          <div className="flex flex-1 items-center justify-center p-6 text-xs text-[var(--text-muted)]">
            Run a query or select a table to inspect results here.
          </div>
        )}
      </div>

      {/* Server-side Table Explorer Pagination Bar */}
      {pagination && (
        <div
          data-testid="pagination-bar"
          className="flex h-8 shrink-0 items-center justify-between border-t border-[var(--border-subtle)] bg-[var(--bg-base)] px-3 text-xs text-[var(--text-secondary)]"
        >
          <div className="flex items-center gap-2">
            <label className="flex items-center gap-1.5 text-[0.6875rem]">
              <span>Page size</span>
              <select
                aria-label="Page size"
                value={pagination.pageSize}
                onChange={(e) =>
                  pagination.onPageSizeChange(Number(e.target.value))
                }
                className="h-6 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-1.5 font-mono text-[0.6875rem] text-[var(--text-primary)]"
              >
                {PAGE_SIZE_OPTIONS.map((size) => (
                  <option key={size} value={size}>
                    {size}
                  </option>
                ))}
              </select>
            </label>

            {sortColumn && sortDirection && (
              <span className="inline-flex items-center gap-1 rounded border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-1.5 py-0.5 font-mono text-[0.625rem] text-[var(--text-primary)]">
                Sort: {sortColumn} {sortDirection.toUpperCase()}
                {pagination.onClearSort && (
                  <button
                    type="button"
                    aria-label="Clear sort"
                    onClick={pagination.onClearSort}
                    className="text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer"
                  >
                    <X className="h-2.5 w-2.5" />
                  </button>
                )}
              </span>
            )}
          </div>

          <div className="flex items-center gap-2">
            <span className="tabular-nums font-mono text-[0.6875rem]">
              Page {pagination.page + 1}
              {pagination.estimatedTotalRows != null
                ? ` · ~${pagination.estimatedTotalRows.toLocaleString()} est. rows`
                : ""}
            </span>
            <Button
              variant="ghost"
              size="xs"
              disabled={pagination.page === 0 || loading}
              onClick={() => pagination.onPageChange(pagination.page - 1)}
              aria-label="Previous page"
            >
              <ChevronLeft className="h-3.5 w-3.5" />
              Prev
            </Button>
            <Button
              variant="ghost"
              size="xs"
              disabled={!pagination.hasMore || loading}
              onClick={() => pagination.onPageChange(pagination.page + 1)}
              aria-label="Next page"
            >
              Next
              <ChevronRight className="h-3.5 w-3.5" />
            </Button>
          </div>
        </div>
      )}

      <DecoderScriptModal
        open={decoderModalOpen}
        onOpenChange={setDecoderModalOpen}
        initialSampleValue={
          selectedCell ? formatCellForClipboard(selectedCell.value) : undefined
        }
      />
    </section>
  );
}
