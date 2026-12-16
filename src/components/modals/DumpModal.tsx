import {
  CheckCircle2,
  DatabaseBackup,
  FolderOpen,
  XCircle,
} from "lucide-react";
import { useEffect, useId, useMemo, useState } from "react";
import { EngineBadge, EnvBadge } from "@/components/ui/Badges";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Input";
import { ResizableDialog } from "@/components/ui/ResizableDialog";
import {
  cancelDump,
  dumpDatabase,
  introspectSchemaGraph,
  listSchemaNodes,
  onDumpProgress,
  pickSavePath,
  RiftIpcError,
} from "@/lib/tauri";
import { useToastStore } from "@/stores";
import type {
  ConnectionProfile,
  DumpContentMode,
  DumpProgressEvent,
  DumpSummary,
} from "@/types";

export interface DumpModalProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  connection: ConnectionProfile | null;
  schemaName?: string | null;
  defaultTableName?: string | null;
}

function sanitizeBaseName(name: string): string {
  const cleaned = name
    .trim()
    .replace(/^(table|view|materialized_view|collection):/, "")
    .replace(/[^a-zA-Z0-9._-]+/g, "_");
  return cleaned || "riftdb-backup";
}

function defaultDumpExtension(
  isMongo: boolean,
  compressGzip: boolean,
): string {
  if (isMongo) {
    return compressGzip ? "ndjson.gz" : "ndjson";
  }
  return compressGzip ? "sql.gz" : "sql";
}

function replaceDumpExtension(pathValue: string, ext: string): string {
  const stripped = pathValue.replace(/\.(sql|ndjson|jsonl|json)(\.gz)?$/i, "");
  return `${stripped || "riftdb-backup"}.${ext}`;
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function DumpModal({
  open,
  onOpenChange,
  connection,
  schemaName = null,
  defaultTableName = null,
}: DumpModalProps) {
  const pushToast = useToastStore((s) => s.pushToast);
  const progressId = useId();

  const isMongo = connection?.engine === "mongo";

  const [scope, setScope] = useState<"all" | "selected">(
    defaultTableName ? "selected" : "all",
  );
  const [availableTables, setAvailableTables] = useState<string[]>([]);
  const [selectedTables, setSelectedTables] = useState<string[]>([]);
  const [contentMode, setContentMode] =
    useState<DumpContentMode>("schema_and_data");
  const [includeDrop, setIncludeDrop] = useState(true);
  const [wrapTransaction, setWrapTransaction] = useState(true);
  const [compressGzip, setCompressGzip] = useState(false);
  const [batchSize, setBatchSize] = useState<number>(500);
  const [outputPath, setOutputPath] = useState("");

  const [dumping, setDumping] = useState(false);
  const [activeDumpId, setActiveDumpId] = useState<string | null>(null);
  const [progress, setProgress] = useState<DumpProgressEvent | null>(null);
  const [summary, setSummary] = useState<DumpSummary | null>(null);
  const [error, setError] = useState<string | null>(null);

  const effectiveSchema = useMemo(() => {
    if (schemaName?.trim()) return schemaName.trim();
    if (!connection) return null;
    return connection.engine === "postgres"
      ? "public"
      : (connection.database_name ?? null);
  }, [connection, schemaName]);

  useEffect(() => {
    if (!open || !connection) return;

    const cleanDefaultTable = defaultTableName
      ? defaultTableName
          .trim()
          .replace(/^(table|view|materialized_view|collection):/, "")
          .replace(/^[^.]+\./, "")
      : "";

    setScope(cleanDefaultTable ? "selected" : "all");
    setSelectedTables(cleanDefaultTable ? [cleanDefaultTable] : []);
    setContentMode("schema_and_data");
    setIncludeDrop(true);
    setWrapTransaction(true);
    setCompressGzip(false);
    setBatchSize(500);
    setDumping(false);
    setActiveDumpId(null);
    setProgress(null);
    setSummary(null);
    setError(null);

    const ext = defaultDumpExtension(connection.engine === "mongo", false);
    const defaultName = cleanDefaultTable
      ? `${sanitizeBaseName(cleanDefaultTable)}.${ext}`
      : `${sanitizeBaseName(effectiveSchema || connection.name)}-dump.${ext}`;
    setOutputPath(defaultName);

    let cancelled = false;
    if (connection.engine === "mongo") {
      void listSchemaNodes(connection.id, null)
        .then((nodes) => {
          if (cancelled) return;
          const names = nodes
            .filter((n) => n.kind === "collection")
            .map((n) => n.name);
          setAvailableTables(names);
        })
        .catch(() => {
          if (!cancelled) setAvailableTables([]);
        });
    } else if (connection.engine !== "redis") {
      void introspectSchemaGraph(connection.id, effectiveSchema)
        .then((graph) => {
          if (cancelled) return;
          setAvailableTables(graph.tables.map((t) => t.name));
        })
        .catch(() => {
          if (!cancelled) setAvailableTables([]);
        });
    }

    return () => {
      cancelled = true;
    };
  }, [open, connection?.id, defaultTableName, effectiveSchema]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!open) return;
    let unlisten: (() => void) | null = null;
    void onDumpProgress((ev) => {
      if (!activeDumpId || ev.dump_id === activeDumpId) {
        setProgress(ev);
      }
    }).then((fn) => {
      unlisten = fn;
    });
    return () => {
      unlisten?.();
    };
  }, [open, activeDumpId]);

  const handleGzipToggle = (nextGzip: boolean) => {
    setCompressGzip(nextGzip);
    const ext = defaultDumpExtension(isMongo, nextGzip);
    setOutputPath((prev) => replaceDumpExtension(prev, ext));
  };

  const handleBrowseOutput = async () => {
    const ext = defaultDumpExtension(isMongo, compressGzip);
    const picked = await pickSavePath({
      title: "Save Database Dump",
      defaultPath: outputPath || `riftdb-backup.${ext}`,
      filters: [
        {
          name: compressGzip ? "Compressed Dump" : "Database Dump",
          extensions: [ext],
        },
      ],
    });
    if (picked) {
      setOutputPath(picked);
    }
  };

  const handleStartDump = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!connection) return;
    const trimmedPath = outputPath.trim();
    if (!trimmedPath) {
      setError("Choose or enter a destination file path before dumping.");
      return;
    }
    if (scope === "selected" && selectedTables.length === 0) {
      setError("Select at least one table/collection to dump.");
      return;
    }

    const dumpId = `dump-${Date.now()}`;
    setActiveDumpId(dumpId);
    setDumping(true);
    setError(null);
    setSummary(null);
    setProgress({
      dump_id: dumpId,
      tables_done: 0,
      total_tables: scope === "selected" ? selectedTables.length : 1,
      current_table: null,
      rows_written: 0,
      bytes_written: 0,
      done: false,
      cancelled: false,
    });

    try {
      const res = await dumpDatabase({
        dump_id: dumpId,
        connection_id: connection.id,
        schema_name: effectiveSchema,
        tables: scope === "selected" ? selectedTables : [],
        content_mode: isMongo ? "data_only" : contentMode,
        include_drop: includeDrop,
        wrap_transaction: wrapTransaction,
        compress_gzip: compressGzip,
        batch_size: batchSize,
        output_path: trimmedPath,
      });
      setSummary(res);
      pushToast({
        variant: "success",
        title: "Database dump created",
        description: `${res.tables_dumped} object(s), ${res.rows_written.toLocaleString()} row(s) saved to ${res.output_path}.`,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setError(msg);
      pushToast({
        variant:
          err instanceof RiftIpcError && err.payload.code === "QUERY_CANCELLED"
            ? "info"
            : "error",
        title: "Dump failed",
        description: msg,
      });
    } finally {
      setDumping(false);
    }
  };

  const handleCancel = async () => {
    if (activeDumpId) {
      await cancelDump(activeDumpId);
    }
  };

  const toggleTableSelection = (tableName: string) => {
    setSelectedTables((prev) =>
      prev.includes(tableName)
        ? prev.filter((t) => t !== tableName)
        : [...prev, tableName],
    );
  };

  return (
    <ResizableDialog
      modalId="dump-modal"
      open={open}
      onOpenChange={(next) => {
        if (!dumping) onOpenChange(next);
      }}
      heading="Create Database / Table Dump"
      description="Stream pure-Rust DDL and data backups to disk without external CLI tools."
      defaultWidth={620}
      defaultHeight={520}
      minWidth={480}
      minHeight={400}
      footer={
        <div className="flex w-full items-center justify-end gap-2">
          <Button
            type="button"
            variant="ghost"
            disabled={dumping}
            onClick={() => onOpenChange(false)}
          >
            {summary ? "Close" : "Cancel"}
          </Button>
          {dumping ? (
            <Button
              type="button"
              variant="danger"
              onClick={() => void handleCancel()}
            >
              <XCircle className="h-3.5 w-3.5" />
              Cancel Dump
            </Button>
          ) : (
            <Button
              type="submit"
              form="dump-modal-form"
              variant="primary"
              disabled={!connection}
              data-testid="dump-start-btn"
            >
              <DatabaseBackup className="h-3.5 w-3.5" />
              {summary ? "Run Again" : "Create Dump"}
            </Button>
          )}
        </div>
      }
    >
      <form
        id="dump-modal-form"
        onSubmit={(e) => void handleStartDump(e)}
        className="space-y-3.5 text-xs"
      >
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
          {effectiveSchema && (
            <span className="font-mono text-[0.6875rem] text-[var(--text-muted)]">
              Schema: {effectiveSchema}
            </span>
          )}
        </div>

        {/* Scope selector */}
        <div className="space-y-2 rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-base)] p-3">
          <div className="font-medium text-[var(--text-primary)]">
            Dump Scope
          </div>
          <div className="grid grid-cols-2 gap-2">
            <button
              type="button"
              disabled={dumping}
              onClick={() => setScope("all")}
              className={`rounded-[var(--radius-sm)] border px-2.5 py-1.5 text-left transition-colors cursor-pointer ${
                scope === "all"
                  ? "border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)] font-medium"
                  : "border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)]"
              }`}
            >
              Entire {isMongo ? "Database Collections" : "Schema / Database"}
            </button>
            <button
              type="button"
              disabled={dumping}
              onClick={() => setScope("selected")}
              className={`rounded-[var(--radius-sm)] border px-2.5 py-1.5 text-left transition-colors cursor-pointer ${
                scope === "selected"
                  ? "border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)] font-medium"
                  : "border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)]"
              }`}
            >
              Selected {isMongo ? "Collection(s)" : "Table(s)"} (
              {selectedTables.length})
            </button>
          </div>

          {scope === "selected" && (
            <div className="max-h-32 overflow-y-auto rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-2 rift-scroll">
              {availableTables.length === 0 ? (
                <Input
                  aria-label="Table name to dump"
                  value={selectedTables.join(", ")}
                  onChange={(e) =>
                    setSelectedTables(
                      e.target.value
                        .split(",")
                        .map((s) => s.trim())
                        .filter(Boolean),
                    )
                  }
                  placeholder="users, orders"
                  className="font-mono"
                />
              ) : (
                <div className="grid grid-cols-2 gap-1">
                  {availableTables.map((tbl) => (
                    <label
                      key={tbl}
                      className="flex cursor-pointer items-center gap-1.5 rounded px-1.5 py-0.5 font-mono text-[0.6875rem] hover:bg-[var(--bg-elevated)]"
                    >
                      <input
                        type="checkbox"
                        checked={selectedTables.includes(tbl)}
                        disabled={dumping}
                        onChange={() => toggleTableSelection(tbl)}
                      />
                      <span className="truncate">{tbl}</span>
                    </label>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>

        {/* Content mode & options */}
        {!isMongo && (
          <div className="space-y-2 rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-base)] p-3">
            <div className="font-medium text-[var(--text-primary)]">
              SQL Dump Content
            </div>
            <div className="grid grid-cols-3 gap-2">
              {(
                [
                  { id: "schema_and_data", label: "Schema + Data" },
                  { id: "schema_only", label: "Schema Only" },
                  { id: "data_only", label: "Data Only" },
                ] as Array<{ id: DumpContentMode; label: string }>
              ).map((m) => (
                <button
                  key={m.id}
                  type="button"
                  disabled={dumping}
                  onClick={() => setContentMode(m.id)}
                  className={`rounded-[var(--radius-sm)] border px-2 py-1.5 text-center transition-colors cursor-pointer ${
                    contentMode === m.id
                      ? "border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)] font-medium"
                      : "border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)]"
                  }`}
                >
                  {m.label}
                </button>
              ))}
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 pt-1 text-[0.6875rem]">
              <label className="flex cursor-pointer items-center gap-2 text-[var(--text-primary)]">
                <input
                  type="checkbox"
                  checked={includeDrop}
                  disabled={dumping || contentMode === "data_only"}
                  onChange={(e) => setIncludeDrop(e.target.checked)}
                />
                <span>Include DROP TABLE IF EXISTS</span>
              </label>

              <label className="flex cursor-pointer items-center gap-2 text-[var(--text-primary)]">
                <input
                  type="checkbox"
                  checked={wrapTransaction}
                  disabled={dumping}
                  onChange={(e) => setWrapTransaction(e.target.checked)}
                />
                <span>Wrap dump in transaction</span>
              </label>
            </div>
          </div>
        )}

        {/* Output path & Gzip */}
        <div className="space-y-2 rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-base)] p-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <label
              htmlFor="dump-output-path"
              className="font-medium text-[var(--text-primary)]"
            >
              Destination File
            </label>
            <label className="flex cursor-pointer items-center gap-1.5 text-[0.6875rem] text-[var(--text-primary)]">
              <input
                type="checkbox"
                checked={compressGzip}
                disabled={dumping}
                onChange={(e) => handleGzipToggle(e.target.checked)}
              />
              <span>Compress with Gzip (.gz)</span>
            </label>
          </div>
          <div className="flex gap-2">
            <Input
              id="dump-output-path"
              aria-label="Dump output path"
              value={outputPath}
              disabled={dumping}
              onChange={(e) => setOutputPath(e.target.value)}
              className="flex-1 font-mono"
            />
            <Button
              type="button"
              variant="default"
              disabled={dumping}
              onClick={() => void handleBrowseOutput()}
            >
              <FolderOpen className="h-3.5 w-3.5" />
              Browse…
            </Button>
          </div>
        </div>

        {dumping && (
          <div className="space-y-1.5 rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-base)] p-3">
            <label
              htmlFor={progressId}
              className="block text-[0.6875rem] font-medium text-[var(--text-primary)]"
            >
              Streaming Dump Progress
            </label>
            <progress
              id={progressId}
              aria-label="Dump progress"
              className="rift-progress"
              value={progress?.tables_done}
              max={progress?.total_tables || undefined}
            />
            <div className="flex justify-between text-[0.6875rem] tabular-nums text-[var(--text-secondary)]">
              <span>
                {progress?.tables_done ?? 0}/{progress?.total_tables ?? 0} tables
                {progress?.current_table ? ` · ${progress.current_table}` : ""}
              </span>
              <span>
                {(progress?.rows_written ?? 0).toLocaleString()} rows ·{" "}
                {formatBytes(progress?.bytes_written ?? 0)}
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
          <div
            data-testid="dump-summary-panel"
            className="flex items-center justify-between gap-2 rounded-[var(--radius-md)] border border-[var(--status-success)] bg-[var(--status-success-soft)] px-3 py-2 text-[var(--status-success)]"
          >
            <div className="flex items-center gap-2">
              <CheckCircle2 className="h-4 w-4 shrink-0" />
              <div>
                <div className="font-semibold">
                  Dump complete ({summary.tables_dumped} object(s),{" "}
                  {summary.rows_written.toLocaleString()} rows)
                </div>
                <div className="font-mono text-[0.6875rem]">
                  {summary.output_path} · {formatBytes(summary.bytes_written)}{" "}
                  {summary.compressed ? "(gzip)" : ""}
                </div>
              </div>
            </div>
            <span className="font-mono text-[0.6875rem] tabular-nums">
              {summary.duration_ms} ms
            </span>
          </div>
        )}
      </form>
    </ResizableDialog>
  );
}
