import { AlertTriangle, Check, Play, RotateCcw, Trash2, X } from "lucide-react";
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/Button";
import { formatCellValue } from "@/lib/cellFormat";
import {
  applyStagedChanges,
  previewStagedChanges,
  RiftIpcError,
} from "@/lib/tauri";
import {
  useStagingStore,
  useToastStore,
  useWorkspaceStore,
  type StagedEntry,
} from "@/stores";
import type { EngineKind, EnvironmentTag } from "@/types";

export interface StagingDrawerProps {
  tabId: string;
  connectionId: string | null;
  engine?: EngineKind | null;
  environment?: EnvironmentTag | null;
  readOnly?: boolean;
  onClose: () => void;
  onApplied?: () => void;
}

function summarizeEntry(entry: StagedEntry): {
  badge: string;
  badgeClass: string;
  detail: string;
} {
  const op = entry.operation;
  switch (op.kind) {
    case "sql_update":
      return {
        badge: "UPDATE",
        badgeClass:
          "border-[var(--status-warning)] bg-[var(--status-warning-soft)] text-[var(--status-warning)]",
        detail: `${op.column}: ${formatCellValue(op.old_value)} -> ${formatCellValue(op.new_value)}`,
      };
    case "sql_insert":
      return {
        badge: "INSERT",
        badgeClass:
          "border-[var(--status-success)] bg-[var(--status-success-soft)] text-[var(--status-success)]",
        detail: op.values
          .map((kv) => `${kv.column}=${formatCellValue(kv.value)}`)
          .join(", "),
      };
    case "sql_delete":
      return {
        badge: "DELETE",
        badgeClass:
          "border-[var(--status-danger)] bg-[var(--status-danger-soft)] text-[var(--status-danger)]",
        detail: op.primary_key
          .map((pk) => `${pk.column}=${formatCellValue(pk.value)}`)
          .join(" AND "),
      };
    case "mongo_update":
      return {
        badge: "UPDATE",
        badgeClass:
          "border-[var(--status-warning)] bg-[var(--status-warning-soft)] text-[var(--status-warning)]",
        detail: `_id=${formatCellValue(op.document_id)} · ${op.patch_ejson}`,
      };
    case "mongo_insert":
      return {
        badge: "INSERT",
        badgeClass:
          "border-[var(--status-success)] bg-[var(--status-success-soft)] text-[var(--status-success)]",
        detail: `${op.collection} · ${op.document_ejson}`,
      };
    case "mongo_delete":
      return {
        badge: "DELETE",
        badgeClass:
          "border-[var(--status-danger)] bg-[var(--status-danger-soft)] text-[var(--status-danger)]",
        detail: `${op.collection} · _id=${formatCellValue(op.document_id)}`,
      };
    case "redis_command": {
      const cmdUpper = op.command.trim().toUpperCase();
      const isDestructive = /^(DEL|UNLINK|FLUSHDB|FLUSHALL|SWAPDB|HDEL|LREM|SREM|ZREM|XDEL)$/.test(
        cmdUpper,
      );
      const isInsert = /^(RPUSH|LPUSH|SADD|XADD)$/.test(cmdUpper);
      const badgeClass = isDestructive
        ? "border-[var(--status-danger)] bg-[var(--status-danger-soft)] text-[var(--status-danger)]"
        : isInsert
          ? "border-[var(--status-success)] bg-[var(--status-success-soft)] text-[var(--status-success)]"
          : "border-[var(--status-warning)] bg-[var(--status-warning-soft)] text-[var(--status-warning)]";
      return {
        badge: cmdUpper,
        badgeClass,
        detail: op.args.length > 0 ? op.args.join(" ") : cmdUpper,
      };
    }
    default:
      return {
        badge: "OP",
        badgeClass:
          "border-[var(--border-subtle)] bg-[var(--bg-elevated)] text-[var(--text-secondary)]",
        detail: JSON.stringify(op),
      };
  }
}

const EMPTY_ENTRIES: StagedEntry[] = [];

export function StagingDrawer({
  tabId,
  connectionId,
  engine = null,
  environment = null,
  readOnly = false,
  onClose,
  onApplied,
}: StagingDrawerProps) {
  const entries = useStagingStore((s) => s.entriesByTab[tabId] ?? EMPTY_ENTRIES);
  const discardEntry = useStagingStore((s) => s.discardEntry);
  const discardAll = useStagingStore((s) => s.discardAll);
  const refreshHistory = useWorkspaceStore((s) => s.refreshHistory);
  const pushToast = useToastStore((s) => s.pushToast);

  const [previewStatements, setPreviewStatements] = useState<string[]>([]);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [applying, setApplying] = useState(false);
  const [applyError, setApplyError] = useState<string | null>(null);
  const [destructiveChallenge, setDestructiveChallenge] = useState<{
    hash: string;
    message: string;
  } | null>(null);

  useEffect(() => {
    setApplyError(null);
    setDestructiveChallenge(null);

    if (!connectionId || entries.length === 0) {
      setPreviewStatements([]);
      setPreviewError(null);
      return;
    }

    let cancelled = false;
    void previewStagedChanges(
      connectionId,
      entries.map((e) => e.operation),
    )
      .then((stmts) => {
        if (!cancelled) {
          setPreviewStatements(stmts);
          setPreviewError(null);
        }
      })
      .catch((err: unknown) => {
        if (!cancelled) {
          setPreviewStatements([]);
          setPreviewError(
            err instanceof Error ? err.message : "Failed building SQL preview.",
          );
        }
      });

    return () => {
      cancelled = true;
    };
  }, [connectionId, entries]);

  const isSql =
    engine !== "mongo" && engine !== "redis";
  const previewSqlText =
    previewStatements.length > 0
      ? isSql
        ? `BEGIN;\n${previewStatements.join("\n")}\nCOMMIT;`
        : previewStatements.join("\n")
      : "";

  const handleApply = async (confirmedHash: string | null = null) => {
    if (!connectionId || entries.length === 0) return;

    setApplying(true);
    setApplyError(null);
    try {
      const affected = await applyStagedChanges(
        connectionId,
        entries.map((e) => e.operation),
        confirmedHash,
        tabId,
      );
      discardAll(tabId);
      setDestructiveChallenge(null);
      pushToast({
        variant: "success",
        title: "Staged changes committed",
        description: isSql
          ? `${affected.toLocaleString()} row(s) updated inside transaction.`
          : engine === "redis"
            ? `${affected.toLocaleString()} Redis command(s) executed.`
            : `${affected.toLocaleString()} document(s) modified.`,
      });
      void refreshHistory();
      onApplied?.();
      onClose();
    } catch (err) {
      if (
        err instanceof RiftIpcError &&
        err.payload.code === "DESTRUCTIVE_CONFIRMATION_REQUIRED" &&
        err.payload.statement_hash
      ) {
        setDestructiveChallenge({
          hash: err.payload.statement_hash,
          message: err.payload.message,
        });
      } else {
        const msg =
          err instanceof RiftIpcError
            ? err.payload.message
            : err instanceof Error
              ? err.message
              : String(err);
        setApplyError(msg);
        pushToast({
          variant: "error",
          title: "Transaction rolled back",
          description: msg,
        });
      }
    } finally {
      setApplying(false);
    }
  };

  return (
    <aside
      aria-label="Review staged changes"
      data-testid="staging-drawer"
      className="flex h-full w-96 shrink-0 flex-col border-l border-[var(--border-subtle)] bg-[var(--bg-base)]"
    >
      <div className="flex h-9 shrink-0 items-center justify-between border-b border-[var(--border-subtle)] px-3">
        <div className="flex items-center gap-2">
          <span className="text-xs font-medium text-[var(--text-primary)]">
            Review Changes
          </span>
          <span className="tabular-nums rounded border border-[var(--status-warning)] bg-[var(--status-warning-soft)] px-1.5 py-0 font-mono text-[0.625rem] text-[var(--status-warning)]">
            {entries.length}
          </span>
          {environment && (
            <span className="font-mono text-[0.625rem] uppercase text-[var(--text-muted)]">
              {environment}
            </span>
          )}
        </div>
        <button
          type="button"
          aria-label="Close review drawer"
          onClick={onClose}
          className="inline-flex h-6 w-6 items-center justify-center rounded text-[var(--text-muted)] hover:bg-[var(--bg-elevated)] hover:text-[var(--text-primary)] cursor-pointer"
        >
          <X className="h-3.5 w-3.5" />
        </button>
      </div>

      <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-3">
        {readOnly && (
          <div className="rounded-[var(--radius-sm)] border border-[var(--status-warning)] bg-[var(--status-warning-soft)] p-2 text-xs text-[var(--status-warning)]">
            Connection is Read-Only. Applying staged mutations will be blocked.
          </div>
        )}

        {applyError && (
          <div
            role="alert"
            data-testid="staging-apply-error"
            className="rounded-[var(--radius-sm)] border border-[var(--status-danger)] bg-[var(--status-danger-soft)] p-2.5 text-xs text-[var(--status-danger)]"
          >
            {applyError}
          </div>
        )}

        {destructiveChallenge && (
          <div
            role="alert"
            data-testid="staging-destructive-challenge"
            className="space-y-2 rounded-[var(--radius-sm)] border border-[var(--status-danger)] bg-[var(--status-danger-soft)] p-2.5 text-xs text-[var(--status-danger)]"
          >
            <div className="flex items-start gap-2">
              <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
              <span>{destructiveChallenge.message}</span>
            </div>
            <div className="flex justify-end gap-1.5">
              <Button
                variant="ghost"
                size="xs"
                onClick={() => setDestructiveChallenge(null)}
              >
                Cancel
              </Button>
              <Button
                variant="danger"
                size="xs"
                disabled={applying}
                onClick={() => void handleApply(destructiveChallenge.hash)}
              >
                <Check className="h-3 w-3" />
                Confirm & Apply
              </Button>
            </div>
          </div>
        )}

        {/* Staged items list */}
        <div>
          <h3 className="mb-1.5 text-[0.6875rem] font-medium uppercase tracking-wider text-[var(--text-muted)]">
            Staged Operations
          </h3>
          {entries.length === 0 ? (
            <p className="text-xs text-[var(--text-muted)]">
              No pending changes staged for this tab.
            </p>
          ) : (
            <div className="space-y-1.5">
              {entries.map((entry) => {
                const summary = summarizeEntry(entry);
                return (
                  <div
                    key={entry.id}
                    data-testid={`staged-entry-${entry.id}`}
                    className="flex items-start justify-between gap-2 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-2 text-xs"
                  >
                    <div className="min-w-0 flex-1 space-y-1">
                      <span
                        className={`inline-block rounded border px-1 py-0 font-mono text-[0.625rem] font-medium ${summary.badgeClass}`}
                      >
                        {summary.badge}
                      </span>
                      <div className="break-all font-mono text-[0.6875rem] text-[var(--text-primary)]">
                        {summary.detail}
                      </div>
                    </div>
                    <button
                      type="button"
                      aria-label="Discard change"
                      onClick={() => discardEntry(tabId, entry.id)}
                      className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded text-[var(--text-muted)] hover:bg-[var(--bg-elevated)] hover:text-[var(--status-danger)] cursor-pointer"
                    >
                      <Trash2 className="h-3 w-3" />
                    </button>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {/* SQL Preview */}
        {entries.length > 0 && (
          <div>
            <h3 className="mb-1.5 text-[0.6875rem] font-medium uppercase tracking-wider text-[var(--text-muted)]">
              {engine === "mongo"
                ? "MQL Mutation Preview"
                : engine === "redis"
                  ? "Redis Command Preview"
                  : "Transactional SQL Preview"}
            </h3>
            {previewError ? (
              <div className="rounded-[var(--radius-sm)] border border-[var(--status-danger)] bg-[var(--status-danger-soft)] p-2 font-mono text-[0.6875rem] text-[var(--status-danger)]">
                {previewError}
              </div>
            ) : (
              <pre
                data-testid="staging-sql-preview"
                className="overflow-x-auto rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-2.5 font-mono text-[0.6875rem] leading-relaxed whitespace-pre-wrap break-words text-[var(--text-primary)]"
              >
                {previewSqlText}
              </pre>
            )}
          </div>
        )}
      </div>

      <div className="flex h-10 shrink-0 items-center justify-between border-t border-[var(--border-subtle)] px-3">
        <Button
          variant="ghost"
          size="xs"
          disabled={entries.length === 0 || applying}
          onClick={() => discardAll(tabId)}
        >
          <RotateCcw className="h-3 w-3" />
          Discard All
        </Button>

        <Button
          variant="primary"
          size="xs"
          disabled={entries.length === 0 || applying || readOnly || !connectionId}
          onClick={() => void handleApply(null)}
        >
          <Play className="h-3 w-3" />
          {applying
            ? "Applying..."
            : `Apply ${entries.length} Change${entries.length === 1 ? "" : "s"}`}
        </Button>
      </div>
    </aside>
  );
}
