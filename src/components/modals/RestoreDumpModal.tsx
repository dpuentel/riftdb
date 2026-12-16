import {
  AlertTriangle,
  CheckCircle2,
  FolderOpen,
  Lock,
  RotateCcw,
  Search,
  XCircle,
} from "lucide-react";
import { useEffect, useId, useMemo, useState } from "react";
import { DestructiveGuardModal } from "@/components/modals/DestructiveGuardModal";
import { EngineBadge, EnvBadge } from "@/components/ui/Badges";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Input";
import { ResizableDialog } from "@/components/ui/ResizableDialog";
import {
  cancelRestore,
  inspectDumpFile,
  onRestoreProgress,
  pickOpenPath,
  restoreDump,
  RiftIpcError,
} from "@/lib/tauri";
import { useToastStore } from "@/stores";
import type {
  ConnectionProfile,
  DumpInspectResponse,
  ImportErrorPolicy,
  RestoreProgressEvent,
  RestoreSummary,
} from "@/types";

export interface RestoreDumpModalProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  connection: ConnectionProfile | null;
  database?: string | null;
  onRestored?: (summary: RestoreSummary) => void;
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function RestoreDumpModal({
  open,
  onOpenChange,
  connection,
  database = null,
  onRestored,
}: RestoreDumpModalProps) {
  const pushToast = useToastStore((s) => s.pushToast);
  const progressId = useId();

  const [filePath, setFilePath] = useState("");
  const [inspecting, setInspecting] = useState(false);
  const [inspection, setInspection] = useState<DumpInspectResponse | null>(
    null,
  );
  const [errorPolicy, setErrorPolicy] =
    useState<ImportErrorPolicy>("stop_rollback");
  const [restoring, setRestoring] = useState(false);
  const [activeRestoreId, setActiveRestoreId] = useState<string | null>(null);
  const [progress, setProgress] = useState<RestoreProgressEvent | null>(null);
  const [summary, setSummary] = useState<RestoreSummary | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [destructivePrompt, setDestructivePrompt] = useState<{
    hash: string;
    reason: string;
  } | null>(null);

  const isReadOnly = connection?.read_only ?? false;
  const isProtectedEnv =
    connection?.environment === "prod" || connection?.environment === "staging";

  useEffect(() => {
    if (!open) return;
    setFilePath("");
    setInspecting(false);
    setInspection(null);
    setErrorPolicy("stop_rollback");
    setRestoring(false);
    setActiveRestoreId(null);
    setProgress(null);
    setSummary(null);
    setError(null);
    setDestructivePrompt(null);
  }, [open, connection?.id]);

  useEffect(() => {
    if (!open) return;
    let unlisten: (() => void) | null = null;
    void onRestoreProgress((ev) => {
      if (!activeRestoreId || ev.restore_id === activeRestoreId) {
        setProgress(ev);
      }
    }).then((fn) => {
      unlisten = fn;
    });
    return () => {
      unlisten?.();
    };
  }, [open, activeRestoreId]);

  const handleBrowse = async () => {
    const picked = await pickOpenPath({
      title: "Select Dump File to Restore",
      filters: [
        {
          name: "Database Dumps",
          extensions: ["sql", "gz", "ndjson", "jsonl", "json"],
        },
        { name: "All Files", extensions: ["*"] },
      ],
    });
    if (picked) {
      setFilePath(picked);
      setInspection(null);
      setError(null);
      setSummary(null);
    }
  };

  const handleInspect = async () => {
    const trimmed = filePath.trim();
    if (!trimmed) {
      setError("Choose or enter a dump file path first.");
      return;
    }
    setInspecting(true);
    setError(null);
    setSummary(null);
    try {
      const res = await inspectDumpFile({
        file_path: trimmed,
        max_preview_statements: 25,
      });
      setInspection(res);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setError(msg);
    } finally {
      setInspecting(false);
    }
  };

  const executeRestore = async (confirmedHash: string | null) => {
    if (!connection) return;
    if (connection.read_only) {
      setError(
        `Connection '${connection.name}' is Read-Only; dump restore is blocked.`,
      );
      return;
    }
    const trimmed = filePath.trim();
    if (!trimmed) {
      setError("Choose or enter a dump file path first.");
      return;
    }

    const restoreId = `res-${Date.now()}`;
    setActiveRestoreId(restoreId);
    setRestoring(true);
    setError(null);
    setSummary(null);
    setProgress({
      restore_id: restoreId,
      statements_executed: 0,
      statements_failed: 0,
      bytes_read: 0,
      total_bytes: inspection?.file_size_bytes ?? 0,
      done: false,
      cancelled: false,
    });

    try {
      const res = await restoreDump({
        restore_id: restoreId,
        connection_id: connection.id,
        database,
        file_path: trimmed,
        error_policy: errorPolicy,
        confirmed_destructive_hash: confirmedHash,
      });
      setSummary(res);
      setDestructivePrompt(null);
      onRestored?.(res);
      pushToast({
        variant: res.statements_failed > 0 ? "warning" : "success",
        title:
          res.statements_failed > 0
            ? "Restore completed with warnings"
            : "Dump restored",
        description: `${res.statements_executed.toLocaleString()} statement(s) applied${
          res.statements_failed > 0
            ? `, ${res.statements_failed.toLocaleString()} failed`
            : ""
        }.`,
      });
    } catch (err) {
      if (
        err instanceof RiftIpcError &&
        err.payload.code === "DESTRUCTIVE_CONFIRMATION_REQUIRED" &&
        err.payload.statement_hash
      ) {
        setDestructivePrompt({
          hash: err.payload.statement_hash,
          reason: err.message,
        });
        return;
      }

      const msg = err instanceof Error ? err.message : String(err);
      setError(msg);
      pushToast({
        variant:
          err instanceof RiftIpcError && err.payload.code === "QUERY_CANCELLED"
            ? "info"
            : "error",
        title: "Dump restore failed",
        description: msg,
      });
    } finally {
      setRestoring(false);
    }
  };

  const guardSqlSummary = useMemo(() => {
    const kws =
      inspection && inspection.destructive_keywords.length > 0
        ? inspection.destructive_keywords.join(", ")
        : "CREATE / INSERT";
    return `-- Restore dump file: ${filePath.trim()}\n-- Target: ${connection?.name ?? "database"} (${connection?.engine.toUpperCase() ?? "SQL"})\n-- Detected operations: ${kws}\n-- Error policy: ${errorPolicy}`;
  }, [connection?.engine, connection?.name, errorPolicy, filePath, inspection]);

  return (
    <>
      <ResizableDialog
        modalId="restore-dump-modal"
        open={open}
        onOpenChange={(next) => {
          if (!restoring) onOpenChange(next);
        }}
        heading="Restore Database / Table Dump"
        description="Inspect and stream plain or .gz SQL/EJSON dump archives onto the target connection."
        defaultWidth={680}
        defaultHeight={560}
        minWidth={520}
        minHeight={420}
        footer={
          <div className="flex w-full items-center justify-end gap-2">
            <Button
              type="button"
              variant="ghost"
              disabled={restoring}
              onClick={() => onOpenChange(false)}
            >
              {summary ? "Close" : "Cancel"}
            </Button>
            {restoring ? (
              <Button
                type="button"
                variant="danger"
                onClick={() => {
                  if (activeRestoreId) void cancelRestore(activeRestoreId);
                }}
              >
                <XCircle className="h-3.5 w-3.5" />
                Cancel Restore
              </Button>
            ) : (
              <Button
                type="button"
                variant="primary"
                disabled={isReadOnly || !connection || !filePath.trim()}
                onClick={() => void executeRestore(null)}
                data-testid="restore-start-btn"
              >
                <RotateCcw className="h-3.5 w-3.5" />
                {summary ? "Restore Again" : "Restore Dump"}
              </Button>
            )}
          </div>
        }
      >
        <div className="space-y-3.5 text-xs">
          {/* Connection banner */}
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-base)] px-3 py-2">
            <div className="flex items-center gap-2 min-w-0">
              {connection ? (
                <>
                  <EngineBadge engine={connection.engine} />
                  <EnvBadge environment={connection.environment} />
                  <span className="truncate font-medium text-[var(--text-primary)]">
                    {connection.name}
                  </span>
                </>
              ) : (
                <span className="text-[var(--text-muted)]">
                  No active connection
                </span>
              )}
            </div>
            {database && (
              <span className="font-mono text-[0.6875rem] text-[var(--text-muted)]">
                DB: {database}
              </span>
            )}
          </div>

          {isReadOnly && (
            <div
              role="alert"
              className="flex items-start gap-2 rounded-[var(--radius-md)] border border-[var(--status-danger)] bg-[var(--status-danger-soft)] px-3 py-2 text-[var(--status-danger)]"
            >
              <Lock className="mt-0.5 h-3.5 w-3.5 shrink-0" />
              <div>
                <p className="font-semibold">
                  Read-Only Connection: Restore Blocked
                </p>
                <p className="text-[0.6875rem] opacity-90">
                  Connection &lsquo;{connection?.name}&rsquo; is Read-Only.
                  Restoring dumps is blocked by backend safety guards.
                </p>
              </div>
            </div>
          )}

          {/* File picker + Inspect button */}
          <div className="space-y-1.5">
            <label
              htmlFor="restore-file-path"
              className="block font-medium text-[var(--text-primary)]"
            >
              Dump File (.sql, .sql.gz, .ndjson, .ndjson.gz)
            </label>
            <div className="flex gap-2">
              <Input
                id="restore-file-path"
                aria-label="Restore dump file path"
                value={filePath}
                disabled={isReadOnly || restoring}
                onChange={(e) => {
                  setFilePath(e.target.value);
                  setInspection(null);
                  setError(null);
                }}
                placeholder="/path/to/backup.sql.gz"
                className="flex-1 font-mono"
              />
              <Button
                type="button"
                variant="default"
                disabled={isReadOnly || restoring}
                onClick={() => void handleBrowse()}
              >
                <FolderOpen className="h-3.5 w-3.5" />
                Browse…
              </Button>
              <Button
                type="button"
                variant="default"
                disabled={inspecting || restoring || !filePath.trim()}
                onClick={() => void handleInspect()}
                data-testid="restore-inspect-btn"
              >
                <Search className="h-3.5 w-3.5" />
                {inspecting ? "Inspecting…" : "Inspect"}
              </Button>
            </div>
          </div>

          {/* Pre-flight Inspection */}
          {inspection && (
            <div className="space-y-2 rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-base)] p-3">
              <div className="flex flex-wrap items-center justify-between gap-2 text-[0.6875rem]">
                <div className="flex items-center gap-2">
                  <span className="font-semibold text-[var(--text-primary)]">
                    Pre-Flight Inspection
                  </span>
                  <span className="rounded border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-1.5 py-0.5 font-mono text-[0.625rem] uppercase text-[var(--accent)]">
                    {inspection.detected_kind}
                    {inspection.is_gzip ? " · gzip" : ""}
                  </span>
                </div>
                <span className="tabular-nums text-[var(--text-secondary)]">
                  ~{inspection.statement_count_estimate.toLocaleString()}{" "}
                  statements · {formatBytes(inspection.file_size_bytes)}
                </span>
              </div>

              {inspection.has_destructive_statements && (
                <div className="flex items-start gap-2 rounded-[var(--radius-sm)] border border-[var(--status-warning)] bg-[var(--status-warning-soft)] px-2.5 py-1.5 text-[0.6875rem] text-[var(--status-warning)]">
                  <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                  <span>
                    Contains destructive keywords:{" "}
                    <strong>
                      {inspection.destructive_keywords.join(", ")}
                    </strong>
                    . Review carefully before executing.
                  </span>
                </div>
              )}

              <div className="max-h-36 overflow-auto rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] divide-y divide-[var(--border-subtle)]">
                {inspection.preview_statements.map((stmt) => (
                  <div
                    key={`${stmt.line_number}-${stmt.sql.slice(0, 12)}`}
                    className="flex gap-2 px-2.5 py-1 font-mono text-[0.6875rem]"
                  >
                    <span className="shrink-0 tabular-nums text-[var(--text-muted)]">
                      L{stmt.line_number}
                    </span>
                    <span className="truncate text-[var(--text-primary)]">
                      {stmt.sql}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Error Policy + Protected Env Notice */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-base)] p-3">
            <div className="space-y-1">
              <span className="block font-medium text-[var(--text-primary)]">
                Error Policy
              </span>
              <div className="grid grid-cols-2 gap-1.5">
                <button
                  type="button"
                  disabled={restoring}
                  onClick={() => setErrorPolicy("stop_rollback")}
                  className={`h-7 rounded-[var(--radius-sm)] border px-2 text-xs font-medium cursor-pointer ${
                    errorPolicy === "stop_rollback"
                      ? "border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]"
                      : "border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)]"
                  }`}
                >
                  Stop & Rollback
                </button>
                <button
                  type="button"
                  disabled={restoring}
                  onClick={() => setErrorPolicy("skip_failed")}
                  className={`h-7 rounded-[var(--radius-sm)] border px-2 text-xs font-medium cursor-pointer ${
                    errorPolicy === "skip_failed"
                      ? "border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]"
                      : "border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)]"
                  }`}
                >
                  Continue on Error
                </button>
              </div>
            </div>

            {isProtectedEnv && (
              <div className="flex items-start gap-2 rounded-[var(--radius-sm)] border border-[var(--status-warning)] bg-[var(--status-warning-soft)] px-2.5 py-1.5 text-[0.6875rem] text-[var(--status-warning)]">
                <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                <span>
                  {connection?.environment.toUpperCase()} target requires explicit
                  destructive confirmation before restore runs.
                </span>
              </div>
            )}
          </div>

          {restoring && (
            <div className="space-y-1.5 rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-base)] p-3">
              <label
                htmlFor={progressId}
                className="block text-[0.6875rem] font-medium text-[var(--text-primary)]"
              >
                Streaming Restore Progress
              </label>
              <progress
                id={progressId}
                aria-label="Restore progress"
                className="rift-progress"
                value={progress?.bytes_read}
                max={progress?.total_bytes || undefined}
              />
              <div className="flex justify-between text-[0.6875rem] tabular-nums text-[var(--text-secondary)]">
                <span>
                  {(progress?.statements_executed ?? 0).toLocaleString()} applied
                  · {(progress?.statements_failed ?? 0).toLocaleString()} failed
                </span>
                <span>
                  {formatBytes(progress?.bytes_read ?? 0)} /{" "}
                  {formatBytes(progress?.total_bytes ?? 0)}
                </span>
              </div>
            </div>
          )}

          {error && (
            <div
              role="alert"
              className="rounded-[var(--radius-md)] border border-[var(--status-danger)] bg-[var(--status-danger-soft)] px-3 py-2 text-[var(--status-danger)]"
            >
              {error}
            </div>
          )}

          {summary && (
            <div className="space-y-2 rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-base)] p-3">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-1.5 font-semibold text-[var(--text-primary)]">
                  <CheckCircle2 className="h-4 w-4 text-[var(--status-success)]" />
                  <span>Restore Summary</span>
                </div>
                <span className="font-mono text-[0.6875rem] tabular-nums text-[var(--text-muted)]">
                  {summary.duration_ms} ms
                </span>
              </div>
              <div className="flex gap-4 text-[0.6875rem] tabular-nums">
                <span className="text-[var(--status-success)]">
                  Executed: {summary.statements_executed.toLocaleString()}
                </span>
                <span className="text-[var(--status-warning)]">
                  Failed: {summary.statements_failed.toLocaleString()}
                </span>
              </div>
              {summary.errors.length > 0 && (
                <div className="max-h-32 overflow-auto rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-surface)]">
                  <table className="w-full border-collapse text-left text-[0.6875rem]">
                    <thead className="sticky top-0 bg-[var(--bg-elevated)] text-[var(--text-muted)]">
                      <tr className="border-b border-[var(--border-subtle)]">
                        <th className="w-16 px-2 py-1 font-medium">Line</th>
                        <th className="px-2 py-1 font-medium">Error</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[var(--border-subtle)]">
                      {summary.errors.map((err, idx) => (
                        <tr key={`${err.line_number}-${idx}`}>
                          <td className="px-2 py-1 font-mono tabular-nums text-[var(--status-warning)]">
                            {err.line_number}
                          </td>
                          <td className="px-2 py-1 text-[var(--text-primary)]">
                            {err.message}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          )}
        </div>
      </ResizableDialog>

      <DestructiveGuardModal
        open={destructivePrompt !== null}
        onOpenChange={(next) => {
          if (!next) setDestructivePrompt(null);
        }}
        connection={connection}
        sqlText={guardSqlSummary}
        reason={destructivePrompt?.reason ?? ""}
        submitting={restoring}
        onConfirm={() => {
          if (!destructivePrompt) return;
          const hash = destructivePrompt.hash;
          setDestructivePrompt(null);
          void executeRestore(hash);
        }}
      />
    </>
  );
}
