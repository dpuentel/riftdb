import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  CheckCircle2,
  FolderOpen,
  Lock,
  Sparkles,
  Upload,
  XCircle,
} from "lucide-react";
import { useEffect, useId, useMemo, useState } from "react";
import { DestructiveGuardModal } from "@/components/modals/DestructiveGuardModal";
import { EngineBadge, EnvBadge } from "@/components/ui/Badges";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Input";
import { ResizableDialog } from "@/components/ui/ResizableDialog";
import { formatCellValue } from "@/lib/cellFormat";
import {
  cancelImport,
  importDataset,
  onImportProgress,
  pickOpenPath,
  previewImportFile,
  RiftIpcError,
} from "@/lib/tauri";
import { useToastStore } from "@/stores";
import type {
  ConnectionProfile,
  ImportColumnMapping,
  ImportErrorPolicy,
  ImportFormat,
  ImportPreviewResponse,
  ImportProgressEvent,
  ImportSourceColumn,
  ImportSummary,
} from "@/types";

export interface ImportModalProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  connection: ConnectionProfile | null;
  database?: string | null;
  defaultTargetObject?: string;
  targetColumns?: string[];
  onImported?: (summary: ImportSummary) => void;
}

type WizardStep = 1 | 2 | 3;

const FORMAT_OPTIONS: Array<{
  id: ImportFormat;
  label: string;
  extensions: string[];
}> = [
  { id: "csv", label: "CSV", extensions: ["csv", "tsv", "txt"] },
  { id: "json", label: "JSON", extensions: ["json"] },
  { id: "ndjson", label: "NDJSON", extensions: ["ndjson", "jsonl"] },
  { id: "sql", label: "SQL Dump", extensions: ["sql"] },
];

const BATCH_SIZES = [100, 500, 1000, 5000] as const;

function detectFormatFromPath(filePath: string): ImportFormat | null {
  const lower = filePath.trim().toLowerCase();
  if (!lower) return null;
  if (lower.endsWith(".ndjson") || lower.endsWith(".jsonl")) return "ndjson";
  if (lower.endsWith(".json")) return "json";
  if (lower.endsWith(".sql")) return "sql";
  if (lower.endsWith(".csv") || lower.endsWith(".tsv")) return "csv";
  return null;
}

function buildAutoMappings(
  sourceColumns: ImportSourceColumn[],
  targetColumns: string[],
): ImportColumnMapping[] {
  const normalizedTarget = new Map<string, string>();
  for (const col of targetColumns) {
    normalizedTarget.set(col.trim().toLowerCase(), col);
  }
  return sourceColumns.map((col) => {
    const matched = normalizedTarget.get(col.name.trim().toLowerCase());
    return {
      source_index: col.index,
      source_name: col.name,
      target_column: matched ?? col.name,
      enabled: true,
    };
  });
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function ImportModal({
  open,
  onOpenChange,
  connection,
  database = null,
  defaultTargetObject = "",
  targetColumns = [],
  onImported,
}: ImportModalProps) {
  const pushToast = useToastStore((s) => s.pushToast);
  const progressId = useId();
  const targetListId = useId();

  const [step, setStep] = useState<WizardStep>(1);
  const [targetObject, setTargetObject] = useState(defaultTargetObject);
  const [filePath, setFilePath] = useState("");
  const [format, setFormat] = useState<ImportFormat>("csv");
  const [csvDelimiter, setCsvDelimiter] = useState(",");
  const [csvHasHeader, setCsvHasHeader] = useState(true);

  const [previewing, setPreviewing] = useState(false);
  const [preview, setPreview] = useState<ImportPreviewResponse | null>(null);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [mappings, setMappings] = useState<ImportColumnMapping[]>([]);

  const [batchSize, setBatchSize] = useState<number>(1000);
  const [errorPolicy, setErrorPolicy] =
    useState<ImportErrorPolicy>("stop_rollback");
  const [importing, setImporting] = useState(false);
  const [activeImportId, setActiveImportId] = useState<string | null>(null);
  const [progress, setProgress] = useState<ImportProgressEvent | null>(null);
  const [summary, setSummary] = useState<ImportSummary | null>(null);
  const [importError, setImportError] = useState<string | null>(null);
  const [destructivePrompt, setDestructivePrompt] = useState<{
    hash: string;
    reason: string;
  } | null>(null);

  const isMongo = connection?.engine === "mongo";
  const isReadOnly = connection?.read_only ?? false;
  const requiresProdGuard =
    connection?.environment === "prod" ||
    (connection?.environment === "staging" && format === "sql");

  useEffect(() => {
    if (!open) return;
    setStep(1);
    setTargetObject(defaultTargetObject);
    setFilePath("");
    setFormat("csv");
    setCsvDelimiter(",");
    setCsvHasHeader(true);
    setPreview(null);
    setPreviewError(null);
    setMappings([]);
    setBatchSize(1000);
    setErrorPolicy("stop_rollback");
    setImporting(false);
    setActiveImportId(null);
    setProgress(null);
    setSummary(null);
    setImportError(null);
    setDestructivePrompt(null);
  }, [open, defaultTargetObject, connection?.id]);

  useEffect(() => {
    if (!open) return;
    let unlisten: (() => void) | null = null;
    void onImportProgress((ev) => {
      if (!activeImportId || ev.import_id === activeImportId) {
        setProgress(ev);
      }
    }).then((fn) => {
      unlisten = fn;
    });
    return () => {
      unlisten?.();
    };
  }, [open, activeImportId]);

  const enabledMappingCount = useMemo(
    () =>
      mappings.filter((m) => m.enabled && m.target_column.trim().length > 0)
        .length,
    [mappings],
  );

  const handleBrowseFile = async () => {
    const picked = await pickOpenPath({
      title: "Select Data File to Import",
      filters: [
        {
          name: "Supported Import Files",
          extensions: isMongo
            ? ["csv", "tsv", "json", "ndjson", "jsonl"]
            : ["csv", "tsv", "json", "ndjson", "jsonl", "sql"],
        },
        { name: "All Files", extensions: ["*"] },
      ],
    });
    if (picked) {
      setFilePath(picked);
      setPreviewError(null);
      const detected = detectFormatFromPath(picked);
      if (detected && !(isMongo && detected === "sql")) {
        setFormat(detected);
      }
    }
  };

  const handlePreviewFile = async () => {
    const trimmedPath = filePath.trim();
    if (!trimmedPath) {
      setPreviewError("Choose or enter a file path before previewing.");
      return;
    }
    if (format !== "sql" && !targetObject.trim()) {
      setPreviewError(
        `Enter a target ${isMongo ? "collection" : "table"} name before previewing.`,
      );
      return;
    }

    setPreviewing(true);
    setPreviewError(null);
    try {
      const res = await previewImportFile({
        file_path: trimmedPath,
        format,
        csv_delimiter: format === "csv" ? csvDelimiter : null,
        csv_has_header: format === "csv" ? csvHasHeader : null,
        max_preview_rows: 50,
      });
      setPreview(res);
      setFormat(res.detected_format);
      setMappings(buildAutoMappings(res.columns, targetColumns));
      setSummary(null);
      setImportError(null);
      setStep(2);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setPreviewError(msg);
      pushToast({
        variant: "error",
        title: "Preview failed",
        description: msg,
      });
    } finally {
      setPreviewing(false);
    }
  };

  const executeImport = async (confirmedHash: string | null) => {
    if (!connection) return;
    if (connection.read_only) {
      setImportError(
        `Connection '${connection.name}' is Read-Only; bulk import is blocked.`,
      );
      return;
    }

    const importId = `imp-${Date.now()}`;
    setActiveImportId(importId);
    setImporting(true);
    setImportError(null);
    setSummary(null);
    setProgress({
      import_id: importId,
      rows_processed: 0,
      rows_inserted: 0,
      rows_skipped: 0,
      bytes_read: 0,
      total_bytes: preview?.file_size_bytes ?? 0,
      done: false,
      cancelled: false,
    });

    try {
      const res = await importDataset({
        import_id: importId,
        connection_id: connection.id,
        database,
        target_object: targetObject.trim(),
        file_path: filePath.trim(),
        format,
        csv_delimiter: format === "csv" ? csvDelimiter : null,
        csv_has_header: format === "csv" ? csvHasHeader : null,
        mappings,
        batch_size: batchSize,
        error_policy: errorPolicy,
        confirmed_destructive_hash: confirmedHash,
      });

      setSummary(res);
      setDestructivePrompt(null);
      if (res.rows_inserted > 0) {
        onImported?.(res);
      }
      pushToast({
        variant: res.rows_skipped > 0 ? "warning" : "success",
        title:
          res.rows_skipped > 0
            ? "Import completed with skipped rows"
            : "Import completed",
        description: `${res.rows_inserted.toLocaleString()} row(s) imported${
          res.rows_skipped > 0
            ? `, ${res.rows_skipped.toLocaleString()} skipped`
            : ""
        } in ${res.duration_ms} ms.`,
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
      setImportError(msg);
      pushToast({
        variant:
          err instanceof RiftIpcError && err.payload.code === "QUERY_CANCELLED"
            ? "info"
            : "error",
        title: "Import failed",
        description: msg,
      });
    } finally {
      setImporting(false);
    }
  };

  const handleCancelImport = async () => {
    if (!activeImportId) return;
    await cancelImport(activeImportId);
  };

  const handleAutoMap = () => {
    if (!preview) return;
    setMappings(buildAutoMappings(preview.columns, targetColumns));
  };

  const updateMapping = (
    sourceIndex: number,
    patch: Partial<ImportColumnMapping>,
  ) => {
    setMappings((prev) =>
      prev.map((m) =>
        m.source_index === sourceIndex ? { ...m, ...patch } : m,
      ),
    );
  };

  const guardSummarySql = useMemo(() => {
    const label = targetObject.trim() || "(database)";
    const engineLabel = connection?.engine.toUpperCase() ?? "DB";
    return `-- Bulk ${format.toUpperCase()} import into ${label} (${engineLabel})\n-- File: ${filePath.trim()}\n-- Policy: ${errorPolicy === "stop_rollback" ? "Stop & Rollback" : "Skip Failed Rows"}`;
  }, [connection?.engine, errorPolicy, filePath, format, targetObject]);

  return (
    <>
      <ResizableDialog
        modalId="import-modal"
        open={open}
        onOpenChange={(next) => {
          if (!importing) onOpenChange(next);
        }}
        heading="Bulk Data Import"
        description="Stream CSV, JSON, NDJSON, or SQL dumps into a table or collection."
        defaultWidth={760}
        defaultHeight={580}
        minWidth={560}
        minHeight={440}
        footer={
          <div className="flex w-full items-center justify-between gap-2">
            <div className="text-[0.6875rem] text-[var(--text-muted)]">
              Step {step} of 3
            </div>
            <div className="flex items-center gap-2">
              {step > 1 && !importing && (
                <Button
                  type="button"
                  variant="ghost"
                  onClick={() => setStep((s) => (s === 3 ? 2 : 1))}
                >
                  <ArrowLeft className="h-3.5 w-3.5" />
                  Back
                </Button>
              )}

              <Button
                type="button"
                variant="ghost"
                disabled={importing}
                onClick={() => onOpenChange(false)}
              >
                {summary ? "Close" : "Cancel"}
              </Button>

              {step === 1 && (
                <Button
                  type="button"
                  variant="primary"
                  disabled={previewing || isReadOnly || !connection}
                  onClick={() => void handlePreviewFile()}
                  data-testid="import-preview-btn"
                >
                  {previewing ? "Previewing…" : "Preview File"}
                  <ArrowRight className="h-3.5 w-3.5" />
                </Button>
              )}

              {step === 2 && (
                <Button
                  type="button"
                  variant="primary"
                  disabled={
                    isReadOnly ||
                    (format !== "sql" && enabledMappingCount === 0)
                  }
                  onClick={() => setStep(3)}
                  data-testid="import-next-step3-btn"
                >
                  Next: Options
                  <ArrowRight className="h-3.5 w-3.5" />
                </Button>
              )}

              {step === 3 &&
                (importing ? (
                  <Button
                    type="button"
                    variant="danger"
                    onClick={() => void handleCancelImport()}
                    data-testid="import-cancel-run-btn"
                  >
                    <XCircle className="h-3.5 w-3.5" />
                    Cancel Import
                  </Button>
                ) : (
                  <Button
                    type="button"
                    variant="primary"
                    disabled={
                      isReadOnly ||
                      !connection ||
                      (format !== "sql" && enabledMappingCount === 0)
                    }
                    onClick={() => void executeImport(null)}
                    data-testid="import-start-btn"
                  >
                    <Upload className="h-3.5 w-3.5" />
                    {summary ? "Run Again" : "Start Import"}
                  </Button>
                ))}
            </div>
          </div>
        }
      >
        <div className="space-y-4 text-xs">
          {/* Connection Header & Stepper */}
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
                  No active connection selected
                </span>
              )}
            </div>
            <div className="flex items-center gap-1.5 text-[0.6875rem]">
              {[
                { id: 1 as WizardStep, label: "1. Source" },
                { id: 2 as WizardStep, label: "2. Mapping" },
                { id: 3 as WizardStep, label: "3. Import" },
              ].map((item) => (
                <span
                  key={item.id}
                  className={
                    step === item.id
                      ? "rounded-[var(--radius-sm)] bg-[var(--accent-soft)] px-2 py-0.5 font-semibold text-[var(--accent)]"
                      : "rounded-[var(--radius-sm)] px-2 py-0.5 text-[var(--text-muted)]"
                  }
                >
                  {item.label}
                </span>
              ))}
            </div>
          </div>

          {isReadOnly && (
            <div
              role="alert"
              className="flex items-start gap-2 rounded-[var(--radius-md)] border border-[var(--status-danger)] bg-[var(--status-danger-soft)] px-3 py-2 text-[var(--status-danger)]"
            >
              <Lock className="mt-0.5 h-3.5 w-3.5 shrink-0" />
              <div>
                <p className="font-semibold">
                  Read-Only Connection: Bulk Import Disabled
                </p>
                <p className="text-[0.6875rem] opacity-90">
                  Connection &lsquo;{connection?.name}&rsquo; is marked Read-Only.
                  All data mutations are blocked by backend safety enforcement.
                </p>
              </div>
            </div>
          )}

          {/* Step 1: File & Target */}
          {step === 1 && (
            <div className="space-y-3">
              <div className="space-y-1.5">
                <span className="block font-medium text-[var(--text-primary)]">
                  Source Format
                </span>
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                  {FORMAT_OPTIONS.map((opt) => {
                    const disabled = isMongo && opt.id === "sql";
                    const selected = format === opt.id;
                    return (
                      <button
                        key={opt.id}
                        type="button"
                        disabled={disabled}
                        onClick={() => setFormat(opt.id)}
                        className={`rounded-[var(--radius-md)] border px-3 py-2 text-left transition-colors ${
                          selected
                            ? "border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]"
                            : "border-[var(--border-subtle)] bg-[var(--bg-base)] text-[var(--text-secondary)] hover:border-[var(--border-strong)]"
                        } disabled:cursor-not-allowed disabled:opacity-45`}
                      >
                        <div className="font-medium">{opt.label}</div>
                        <div className="text-[0.6875rem] text-[var(--text-muted)]">
                          .{opt.extensions[0]}
                        </div>
                      </button>
                    );
                  })}
                </div>
              </div>

              <label className="block space-y-1.5">
                <span className="block font-medium text-[var(--text-primary)]">
                  {isMongo ? "Target Collection" : "Target Table"}
                  {format === "sql" && (
                    <span className="ml-1.5 font-normal text-[var(--text-muted)]">
                      (optional for SQL dumps)
                    </span>
                  )}
                </span>
                <Input
                  aria-label="Target table or collection"
                  value={targetObject}
                  disabled={isReadOnly}
                  onChange={(e) => setTargetObject(e.target.value)}
                  placeholder={isMongo ? "users" : "public.users"}
                  className="font-mono"
                />
              </label>

              <div className="space-y-1.5">
                <label
                  htmlFor="import-file-path"
                  className="block font-medium text-[var(--text-primary)]"
                >
                  Source File Path
                </label>
                <div className="flex gap-2">
                  <Input
                    id="import-file-path"
                    aria-label="Import file path"
                    value={filePath}
                    disabled={isReadOnly}
                    onChange={(e) => {
                      const next = e.target.value;
                      setFilePath(next);
                      const detected = detectFormatFromPath(next);
                      if (detected && !(isMongo && detected === "sql")) {
                        setFormat(detected);
                      }
                    }}
                    placeholder="/path/to/dataset.csv"
                    className="flex-1 font-mono"
                  />
                  <Button
                    type="button"
                    variant="default"
                    disabled={isReadOnly}
                    onClick={() => void handleBrowseFile()}
                  >
                    <FolderOpen className="h-3.5 w-3.5" />
                    Browse…
                  </Button>
                </div>
              </div>

              {format === "csv" && (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-base)] p-3">
                  <label className="space-y-1">
                    <span className="block font-medium text-[var(--text-primary)]">
                      CSV Delimiter
                    </span>
                    <select
                      aria-label="CSV delimiter"
                      value={csvDelimiter}
                      disabled={isReadOnly}
                      onChange={(e) => setCsvDelimiter(e.target.value)}
                      className="h-7 w-full rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 text-xs text-[var(--text-primary)]"
                    >
                      <option value=",">Comma (,)</option>
                      <option value=";">Semicolon (;)</option>
                      <option value="\t">Tab (\t)</option>
                      <option value="|">Pipe (|)</option>
                    </select>
                  </label>

                  <label className="flex items-center gap-2 self-end pb-1 cursor-pointer text-[var(--text-primary)]">
                    <input
                      type="checkbox"
                      checked={csvHasHeader}
                      disabled={isReadOnly}
                      onChange={(e) => setCsvHasHeader(e.target.checked)}
                    />
                    <span>First row contains column headers</span>
                  </label>
                </div>
              )}

              {previewError && (
                <div
                  role="alert"
                  className="rounded-[var(--radius-md)] border border-[var(--status-danger)] bg-[var(--status-danger-soft)] px-3 py-2 text-[var(--status-danger)]"
                >
                  {previewError}
                </div>
              )}
            </div>
          )}

          {/* Step 2: Column Mapping & Preview */}
          {step === 2 && preview && (
            <div className="space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2 text-[0.6875rem] text-[var(--text-secondary)]">
                <div>
                  File:{" "}
                  <span className="font-mono text-[var(--text-primary)]">
                    {preview.file_path}
                  </span>{" "}
                  ({formatBytes(preview.file_size_bytes)})
                </div>
                {format !== "sql" && (
                  <Button
                    type="button"
                    size="xs"
                    variant="default"
                    onClick={handleAutoMap}
                  >
                    <Sparkles className="h-3 w-3" />
                    Auto-Map
                  </Button>
                )}
              </div>

              {preview.warnings.length > 0 && (
                <div className="rounded-[var(--radius-md)] border border-[var(--status-warning)] bg-[var(--status-warning-soft)] px-3 py-2 text-[var(--status-warning)]">
                  {preview.warnings.map((w, idx) => (
                    <div key={idx}>{w}</div>
                  ))}
                </div>
              )}

              {format === "sql" ? (
                <div className="space-y-1.5">
                  <div className="font-medium text-[var(--text-primary)]">
                    Detected SQL Statements (first{" "}
                    {preview.preview_sql_statements.length})
                  </div>
                  <div className="max-h-64 overflow-auto rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-base)] divide-y divide-[var(--border-subtle)]">
                    {preview.preview_sql_statements.length === 0 ? (
                      <div className="p-3 text-[var(--text-muted)]">
                        No SQL statements detected in preview window.
                      </div>
                    ) : (
                      preview.preview_sql_statements.map((stmt) => (
                        <div
                          key={`${stmt.line_number}-${stmt.sql.slice(0, 16)}`}
                          className="flex gap-2.5 px-3 py-2 font-mono text-[0.6875rem]"
                        >
                          <span className="shrink-0 tabular-nums text-[var(--text-muted)]">
                            L{stmt.line_number}
                          </span>
                          <pre className="whitespace-pre-wrap break-all text-[var(--text-primary)]">
                            {stmt.sql}
                          </pre>
                        </div>
                      ))
                    )}
                  </div>
                </div>
              ) : (
                <>
                  {/* Column Mapping Table */}
                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between">
                      <span className="font-medium text-[var(--text-primary)]">
                        Column Mapping ({enabledMappingCount}/{mappings.length}{" "}
                        selected)
                      </span>
                      <span className="text-[0.6875rem] text-[var(--text-muted)]">
                        Target: <code className="font-mono">{targetObject}</code>
                      </span>
                    </div>

                    <datalist id={targetListId}>
                      {targetColumns.map((col) => (
                        <option key={col} value={col} />
                      ))}
                    </datalist>

                    <div className="max-h-44 overflow-auto rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-base)]">
                      <table className="w-full border-collapse text-left">
                        <thead className="sticky top-0 bg-[var(--bg-surface)] text-[0.6875rem] text-[var(--text-muted)]">
                          <tr className="border-b border-[var(--border-subtle)]">
                            <th className="w-10 px-2 py-1.5 font-medium">Use</th>
                            <th className="px-2 py-1.5 font-medium">
                              Source Column
                            </th>
                            <th className="w-24 px-2 py-1.5 font-medium">
                              Inferred
                            </th>
                            <th className="px-2 py-1.5 font-medium">
                              Target {isMongo ? "Field" : "Column"}
                            </th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-[var(--border-subtle)]">
                          {preview.columns.map((col) => {
                            const mapping = mappings.find(
                              (m) => m.source_index === col.index,
                            );
                            if (!mapping) return null;
                            return (
                              <tr key={col.index}>
                                <td className="px-2 py-1">
                                  <input
                                    type="checkbox"
                                    aria-label={`Include column ${col.name}`}
                                    checked={mapping.enabled}
                                    onChange={(e) =>
                                      updateMapping(col.index, {
                                        enabled: e.target.checked,
                                      })
                                    }
                                  />
                                </td>
                                <td className="px-2 py-1 font-mono text-[var(--text-primary)]">
                                  {col.name}
                                </td>
                                <td className="px-2 py-1">
                                  <span className="inline-block rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-1.5 py-0.5 font-mono text-[0.625rem] uppercase text-[var(--text-secondary)]">
                                    {col.inferred_type}
                                  </span>
                                </td>
                                <td className="px-2 py-1">
                                  <Input
                                    aria-label={`Target column for ${col.name}`}
                                    list={targetListId}
                                    value={mapping.target_column}
                                    disabled={!mapping.enabled}
                                    onChange={(e) =>
                                      updateMapping(col.index, {
                                        target_column: e.target.value,
                                      })
                                    }
                                    className="h-6 font-mono text-xs"
                                  />
                                </td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>
                  </div>

                  {/* Preview First 50 Rows */}
                  <div className="space-y-1.5">
                    <div className="font-medium text-[var(--text-primary)]">
                      Preview Rows ({preview.preview_rows.length})
                    </div>
                    <div className="max-h-44 overflow-auto rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-base)]">
                      <table className="w-full border-collapse text-left font-mono text-[0.6875rem]">
                        <thead className="sticky top-0 bg-[var(--bg-surface)] text-[var(--text-muted)]">
                          <tr className="border-b border-[var(--border-subtle)]">
                            <th className="px-2 py-1 font-medium">#</th>
                            {preview.columns.map((col) => (
                              <th
                                key={col.index}
                                className="px-2 py-1 font-medium whitespace-nowrap"
                              >
                                {col.name}
                              </th>
                            ))}
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-[var(--border-subtle)]">
                          {preview.preview_rows.map((row, rowIdx) => (
                            <tr key={rowIdx}>
                              <td className="px-2 py-1 tabular-nums text-[var(--text-muted)]">
                                {rowIdx + 1}
                              </td>
                              {preview.columns.map((col, colIdx) => {
                                const cell = row[colIdx];
                                if (!cell || cell.kind === "null") {
                                  return (
                                    <td
                                      key={col.index}
                                      className="px-2 py-1 italic text-[var(--text-muted)]"
                                    >
                                      NULL
                                    </td>
                                  );
                                }
                                return (
                                  <td
                                    key={col.index}
                                    className="max-w-48 truncate px-2 py-1 tabular-nums text-[var(--text-primary)]"
                                  >
                                    {formatCellValue(cell)}
                                  </td>
                                );
                              })}
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </div>
                </>
              )}
            </div>
          )}

          {/* Step 3: Options, Live Progress & Summary */}
          {step === 3 && (
            <div className="space-y-3">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-base)] p-3">
                <label className="space-y-1">
                  <span className="block font-medium text-[var(--text-primary)]">
                    Batch Size
                  </span>
                  <select
                    aria-label="Import batch size"
                    value={batchSize}
                    disabled={importing}
                    onChange={(e) => setBatchSize(Number(e.target.value))}
                    className="h-7 w-full rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 text-xs text-[var(--text-primary)]"
                  >
                    {BATCH_SIZES.map((sz) => (
                      <option key={sz} value={sz}>
                        {sz.toLocaleString()} rows / batch
                      </option>
                    ))}
                  </select>
                </label>

                <div className="space-y-1">
                  <span className="block font-medium text-[var(--text-primary)]">
                    Error Policy
                  </span>
                  <div className="grid grid-cols-2 gap-1.5">
                    <button
                      type="button"
                      disabled={importing}
                      onClick={() => setErrorPolicy("stop_rollback")}
                      className={`h-7 rounded-[var(--radius-sm)] border px-2 text-xs font-medium transition-colors ${
                        errorPolicy === "stop_rollback"
                          ? "border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]"
                          : "border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)]"
                      }`}
                    >
                      Stop & Rollback
                    </button>
                    <button
                      type="button"
                      disabled={importing}
                      onClick={() => setErrorPolicy("skip_failed")}
                      className={`h-7 rounded-[var(--radius-sm)] border px-2 text-xs font-medium transition-colors ${
                        errorPolicy === "skip_failed"
                          ? "border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]"
                          : "border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)]"
                      }`}
                    >
                      Skip Failed Rows
                    </button>
                  </div>
                </div>
              </div>

              {requiresProdGuard && !summary && (
                <div className="flex items-start gap-2 rounded-[var(--radius-md)] border border-[var(--status-warning)] bg-[var(--status-warning-soft)] px-3 py-2 text-[var(--status-warning)]">
                  <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                  <p className="text-[0.6875rem]">
                    Protected environment ({connection?.environment.toUpperCase()}
                    ): starting the import will prompt for destructive operation
                    confirmation before writing data.
                  </p>
                </div>
              )}

              {importing && (
                <div className="space-y-1.5 rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-base)] p-3">
                  <label
                    htmlFor={progressId}
                    className="block text-[0.6875rem] font-medium text-[var(--text-primary)]"
                  >
                    Streaming Import Progress
                  </label>
                  <progress
                    id={progressId}
                    aria-label="Import progress"
                    className="rift-progress"
                    value={progress?.bytes_read}
                    max={progress?.total_bytes || undefined}
                  />
                  <div
                    role="status"
                    className="flex flex-wrap items-center justify-between gap-2 text-[0.6875rem] tabular-nums text-[var(--text-secondary)]"
                  >
                    <span>
                      {(progress?.rows_processed ?? 0).toLocaleString()} processed ·{" "}
                      {(progress?.rows_inserted ?? 0).toLocaleString()} inserted ·{" "}
                      {(progress?.rows_skipped ?? 0).toLocaleString()} skipped
                    </span>
                    <span>
                      {formatBytes(progress?.bytes_read ?? 0)} /{" "}
                      {formatBytes(progress?.total_bytes ?? 0)}
                    </span>
                  </div>
                </div>
              )}

              {importError && (
                <div
                  role="alert"
                  className="rounded-[var(--radius-md)] border border-[var(--status-danger)] bg-[var(--status-danger-soft)] px-3 py-2 text-[var(--status-danger)]"
                >
                  {importError}
                </div>
              )}

              {summary && (
                <div className="space-y-2.5 rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-base)] p-3">
                  <div className="flex items-center justify-between">
                    <div className="flex items-center gap-1.5 font-semibold text-[var(--text-primary)]">
                      <CheckCircle2 className="h-4 w-4 text-[var(--status-success)]" />
                      <span>Import Summary</span>
                    </div>
                    <span className="font-mono text-[0.6875rem] tabular-nums text-[var(--text-muted)]">
                      {summary.duration_ms} ms
                    </span>
                  </div>

                  <div className="grid grid-cols-3 gap-2 text-center">
                    <div className="rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1.5">
                      <div className="text-[0.6875rem] text-[var(--text-muted)]">
                        Processed
                      </div>
                      <div className="font-mono text-sm font-semibold tabular-nums text-[var(--text-primary)]">
                        {summary.rows_processed.toLocaleString()}
                      </div>
                    </div>
                    <div className="rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1.5">
                      <div className="text-[0.6875rem] text-[var(--text-muted)]">
                        Inserted
                      </div>
                      <div className="font-mono text-sm font-semibold tabular-nums text-[var(--status-success)]">
                        {summary.rows_inserted.toLocaleString()}
                      </div>
                    </div>
                    <div className="rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1.5">
                      <div className="text-[0.6875rem] text-[var(--text-muted)]">
                        Skipped
                      </div>
                      <div className="font-mono text-sm font-semibold tabular-nums text-[var(--status-warning)]">
                        {summary.rows_skipped.toLocaleString()}
                      </div>
                    </div>
                  </div>

                  {summary.errors.length > 0 && (
                    <div className="space-y-1">
                      <div className="text-[0.6875rem] font-medium text-[var(--text-primary)]">
                        Line-Level Errors ({summary.errors.length}
                        {summary.truncated_errors > 0
                          ? ` shown, ${summary.truncated_errors} truncated`
                          : ""}
                        )
                      </div>
                      <div className="max-h-36 overflow-auto rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-surface)]">
                        <table className="w-full border-collapse text-left text-[0.6875rem]">
                          <thead className="sticky top-0 bg-[var(--bg-elevated)] text-[var(--text-muted)]">
                            <tr className="border-b border-[var(--border-subtle)]">
                              <th className="w-16 px-2 py-1 font-medium">
                                Line
                              </th>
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
                    </div>
                  )}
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
        sqlText={guardSummarySql}
        reason={destructivePrompt?.reason ?? ""}
        submitting={importing}
        onConfirm={() => {
          if (!destructivePrompt) return;
          const hash = destructivePrompt.hash;
          setDestructivePrompt(null);
          void executeImport(hash);
        }}
      />
    </>
  );
}
