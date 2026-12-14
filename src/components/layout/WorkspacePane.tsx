import {
  Lock,
  Play,
  Plus,
  Square,
  Terminal,
  Wand2,
} from "lucide-react";
import { useRef } from "react";
import { EngineBadge, EnvBadge } from "@/components/ui/Badges";
import { Button } from "@/components/ui/Button";
import { Tooltip } from "@/components/ui/Tooltip";
import { formatCellValue, isNumericCell } from "@/lib/cellFormat";
import { cancelQuery, executeQuery, RiftIpcError } from "@/lib/tauri";
import {
  useSettingsStore,
  useTabsStore,
  useToastStore,
  useWorkspaceStore,
} from "@/stores";

export function WorkspacePane() {
  const tabs = useTabsStore((s) => s.tabs);
  const activeTabId = useTabsStore((s) => s.activeTabId);
  const openNewQueryTab = useTabsStore((s) => s.openNewQueryTab);
  const updateTabQuery = useTabsStore((s) => s.updateTabQuery);
  const setTabExecutionState = useTabsStore((s) => s.setTabExecutionState);

  const connections = useWorkspaceStore((s) => s.connections);
  const refreshHistory = useWorkspaceStore((s) => s.refreshHistory);

  const defaultEditorLimit = useSettingsStore((s) => s.defaultEditorLimit);
  const editorSplitRatio = useSettingsStore((s) => s.editorSplitRatio);
  const setEditorSplitRatio = useSettingsStore((s) => s.setEditorSplitRatio);
  const codeFontSize = useSettingsStore((s) => s.codeFontSize);
  const pushToast = useToastStore((s) => s.pushToast);

  const containerRef = useRef<HTMLDivElement>(null);

  const activeTab = tabs.find((t) => t.id === activeTabId) ?? null;
  const activeConnection =
    connections.find((c) => c.id === activeTab?.connectionId) ?? null;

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

  const handleRun = async () => {
    if (!activeTab.connectionId) {
      pushToast({
        variant: "warning",
        title: "No connection selected",
        description: "Pick a database connection before executing a query.",
      });
      return;
    }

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
        query: activeTab.query,
        max_rows: defaultEditorLimit,
        query_id: queryId,
        confirmed_destructive_hash: null,
      });
      setTabExecutionState(activeTab.id, {
        running: false,
        activeQueryId: null,
        lastResponse: response,
        lastError: null,
      });
      void refreshHistory();
    } catch (err) {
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

  const firstResult = activeTab.lastResponse?.results[0] ?? null;

  return (
    <main
      ref={containerRef}
      className="flex min-w-0 flex-1 flex-col overflow-hidden bg-[var(--bg-surface)]"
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
                  <span className="inline-flex items-center gap-1 rounded border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-1.5 py-0.5 text-[10px] text-[var(--text-secondary)]">
                    <Lock className="h-2.5 w-2.5" />
                    Read-Only
                  </span>
                )}
              </>
            ) : (
              <span className="text-xs text-[var(--text-muted)]">
                Unassigned tab
              </span>
            )}
          </div>

          <div className="flex items-center gap-1.5">
            <span className="tabular-nums rounded border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-0.5 font-mono text-[11px] text-[var(--text-secondary)]">
              Limit {defaultEditorLimit.toLocaleString()}
            </span>

            <Tooltip content="Format Query" shortcutAction="query.format">
              <Button
                variant="ghost"
                size="xs"
                onClick={() =>
                  updateTabQuery(activeTab.id, activeTab.query.trim())
                }
              >
                <Wand2 className="h-3 w-3" />
                Format
              </Button>
            </Tooltip>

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
                  onClick={() => void handleRun()}
                >
                  <Play className="h-3 w-3" />
                  Run
                </Button>
              </Tooltip>
            )}
          </div>
        </div>

        {/* Code surface (CodeMirror 6 mounted in T013) */}
        <textarea
          aria-label="Query editor"
          value={activeTab.query}
          onChange={(e) => updateTabQuery(activeTab.id, e.target.value)}
          spellCheck={false}
          style={{ fontSize: `${codeFontSize}px` }}
          className="min-h-0 flex-1 resize-none border-none bg-[var(--bg-surface)] p-3 font-mono leading-relaxed text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none"
          placeholder="Write SQL, MongoDB MQL, or Redis commands..."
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

      {/* Results Pane (TanStack Virtual DataGrid mounted in T011) */}
      <section className="flex min-h-0 flex-1 flex-col bg-[var(--bg-surface)]">
        <div className="flex h-8 shrink-0 items-center justify-between border-b border-[var(--border-subtle)] bg-[var(--bg-base)] px-3 text-xs">
          <span className="font-medium text-[var(--text-secondary)]">
            Results
          </span>
          {firstResult && (
            <div className="tabular-nums flex items-center gap-3 font-mono text-[11px] text-[var(--text-secondary)]">
              <span>{firstResult.rows.length} rows</span>
              <span>{firstResult.duration_ms} ms</span>
            </div>
          )}
        </div>

        <div className="min-h-0 flex-1 overflow-auto p-3">
          {activeTab.lastError ? (
            <div className="rounded-[var(--radius-md)] border border-[var(--status-danger)] bg-[var(--status-danger-soft)] p-3 text-xs text-[var(--status-danger)]">
              {activeTab.lastError}
            </div>
          ) : firstResult ? (
            <table className="w-full border-collapse font-mono text-xs">
              <thead>
                <tr className="border-b border-[var(--border-subtle)] text-left text-[var(--text-secondary)]">
                  {firstResult.columns.map((col) => (
                    <th
                      key={col.name}
                      className="px-2 py-1.5 font-medium whitespace-nowrap"
                    >
                      {col.name}{" "}
                      <span className="text-[10px] text-[var(--text-muted)]">
                        {col.data_type}
                      </span>
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {firstResult.rows.map((row, rowIdx) => (
                  <tr
                    key={rowIdx}
                    className="border-b border-[var(--border-subtle)] hover:bg-[var(--bg-elevated)]"
                  >
                    {row.map((cell, colIdx) => (
                      <td
                        key={colIdx}
                        className={`px-2 py-1 whitespace-nowrap ${
                          isNumericCell(cell) ? "tabular-nums text-right" : ""
                        } ${
                          cell.kind === "null"
                            ? "text-[var(--text-muted)] italic"
                            : "text-[var(--text-primary)]"
                        }`}
                      >
                        {formatCellValue(cell)}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          ) : (
            <p className="text-xs text-[var(--text-muted)]">
              Run a query to inspect results here.
            </p>
          )}
        </div>
      </section>
    </main>
  );
}
