import { Clock, Plus, Search, Trash2, X } from "lucide-react";
import { useState } from "react";
import { EngineBadge } from "@/components/ui/Badges";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Input";
import { Tooltip } from "@/components/ui/Tooltip";
import { useTabsStore, useToastStore, useWorkspaceStore } from "@/stores";
import type { QueryHistoryEntry } from "@/types";

export interface HistoryDrawerProps {
  onClose: () => void;
}

function statusBadgeClass(status: QueryHistoryEntry["status"]): string {
  switch (status) {
    case "success":
      return "border-[var(--status-success)] bg-[var(--status-success-soft)] text-[var(--status-success)]";
    case "error":
      return "border-[var(--status-danger)] bg-[var(--status-danger-soft)] text-[var(--status-danger)]";
    case "cancelled":
      return "border-[var(--status-warning)] bg-[var(--status-warning-soft)] text-[var(--status-warning)]";
  }
}

export function HistoryDrawer({ onClose }: HistoryDrawerProps) {
  const history = useWorkspaceStore((s) => s.history);
  const connections = useWorkspaceStore((s) => s.connections);
  const searchWorkspaceHistory = useWorkspaceStore(
    (s) => s.searchWorkspaceHistory,
  );
  const clearWorkspaceHistory = useWorkspaceStore(
    (s) => s.clearWorkspaceHistory,
  );
  const deleteHistoryEntry = useWorkspaceStore((s) => s.deleteHistoryEntry);
  const activeTabId = useTabsStore((s) => s.activeTabId);
  const tabs = useTabsStore((s) => s.tabs);
  const updateTabQuery = useTabsStore((s) => s.updateTabQuery);
  const openNewQueryTab = useTabsStore((s) => s.openNewQueryTab);
  const pushToast = useToastStore((s) => s.pushToast);

  const [searchTerm, setSearchTerm] = useState("");

  const activeTab = tabs.find((t) => t.id === activeTabId) ?? null;

  const filtered = history.filter((entry) => {
    const q = searchTerm.trim().toLowerCase();
    if (!q) return true;
    const connName =
      connections.find((c) => c.id === entry.connection_id)?.name ?? "";
    return (
      entry.body.toLowerCase().includes(q) ||
      connName.toLowerCase().includes(q) ||
      (entry.database_name?.toLowerCase().includes(q) ?? false)
    );
  });

  const handleLoadIntoActive = (entry: QueryHistoryEntry) => {
    if (activeTab && activeTab.kind === "query") {
      updateTabQuery(activeTab.id, entry.body);
      return;
    }
    const conn =
      connections.find((c) => c.id === entry.connection_id) ?? null;
    const tab = openNewQueryTab(conn);
    updateTabQuery(tab.id, entry.body);
  };

  const handleOpenInNewTab = (entry: QueryHistoryEntry) => {
    const conn =
      connections.find((c) => c.id === entry.connection_id) ?? null;
    const tab = openNewQueryTab(conn);
    updateTabQuery(tab.id, entry.body);
  };

  const handleClear = async () => {
    await clearWorkspaceHistory();
    pushToast({
      variant: "info",
      title: "Execution history cleared",
    });
  };

  return (
    <aside
      aria-label="Query history"
      data-testid="history-drawer"
      className="flex h-full w-80 shrink-0 flex-col border-l border-[var(--border-subtle)] bg-[var(--bg-base)]"
    >
      <div className="flex h-9 shrink-0 items-center justify-between border-b border-[var(--border-subtle)] px-3">
        <div className="flex items-center gap-1.5">
          <Clock className="h-3.5 w-3.5 text-[var(--accent)]" />
          <span className="text-xs font-medium text-[var(--text-primary)]">
            Query History
          </span>
          <span className="tabular-nums font-mono text-[0.625rem] text-[var(--text-muted)]">
            {filtered.length}
          </span>
        </div>

        <div className="flex items-center gap-1">
          {history.length > 0 && (
            <Button
              variant="ghost"
              size="xs"
              aria-label="Clear history"
              onClick={() => void handleClear()}
            >
              <Trash2 className="h-3 w-3" />
            </Button>
          )}
          <button
            type="button"
            aria-label="Close history drawer"
            onClick={onClose}
            className="inline-flex h-6 w-6 items-center justify-center rounded text-[var(--text-muted)] hover:bg-[var(--bg-elevated)] hover:text-[var(--text-primary)] cursor-pointer"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>

      <div className="border-b border-[var(--border-subtle)] p-2">
        <div className="relative flex items-center">
          <Search className="pointer-events-none absolute left-2 h-3.5 w-3.5 text-[var(--text-muted)]" />
          <Input
            data-testid="history-search-input"
            aria-label="Search query history"
            value={searchTerm}
            onChange={(e) => {
              const next = e.target.value;
              setSearchTerm(next);
              void searchWorkspaceHistory(next || undefined);
            }}
            placeholder="Filter by SQL or connection..."
            className="pl-7"
          />
        </div>
      </div>

      <div className="min-h-0 flex-1 space-y-2 overflow-y-auto p-2">
        {filtered.length === 0 ? (
          <p className="p-2 text-xs text-[var(--text-muted)]">
            No matching query executions.
          </p>
        ) : (
          filtered.map((entry) => {
            const conn =
              connections.find((c) => c.id === entry.connection_id) ?? null;
            return (
              <div
                key={entry.id}
                data-testid={`history-entry-${entry.id}`}
                className="space-y-1.5 rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-2 text-xs"
              >
                <div className="flex items-center justify-between gap-1.5">
                  <div className="flex min-w-0 items-center gap-1.5">
                    <EngineBadge engine={entry.engine} />
                    {conn && (
                      <span className="truncate text-[0.6875rem] text-[var(--text-secondary)]">
                        {conn.name}
                      </span>
                    )}
                  </div>
                  <span
                    className={`rounded border px-1 py-0 font-mono text-[0.625rem] uppercase ${statusBadgeClass(entry.status)}`}
                  >
                    {entry.status}
                  </span>
                </div>

                <pre className="max-h-16 overflow-hidden font-mono text-[0.6875rem] whitespace-pre-wrap break-all text-[var(--text-primary)]">
                  {entry.body}
                </pre>

                <div className="flex items-center justify-between pt-0.5 text-[0.625rem] text-[var(--text-muted)]">
                  <span className="tabular-nums font-mono">
                    {entry.duration_ms} ms
                    {entry.row_count != null ? ` · ${entry.row_count} rows` : ""}
                  </span>
                  <div className="flex items-center gap-1">
                    <Button
                      variant="ghost"
                      size="xs"
                      onClick={() => handleLoadIntoActive(entry)}
                    >
                      Load
                    </Button>
                    <Tooltip content="Open in New Tab">
                      <Button
                        variant="ghost"
                        size="xs"
                        aria-label="Open history item in new tab"
                        onClick={() => handleOpenInNewTab(entry)}
                      >
                        <Plus className="h-3 w-3" />
                      </Button>
                    </Tooltip>
                    <Tooltip content="Delete entry">
                      <Button
                        variant="ghost"
                        size="xs"
                        aria-label={`Delete history entry ${entry.id}`}
                        onClick={() => void deleteHistoryEntry(entry.id)}
                      >
                        <Trash2 className="h-3 w-3" />
                      </Button>
                    </Tooltip>
                  </div>
                </div>
              </div>
            );
          })
        )}
      </div>
    </aside>
  );
}
