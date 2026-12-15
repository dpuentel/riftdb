import { Download, FolderOpen, XCircle } from "lucide-react";
import { useEffect, useId, useState } from "react";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Input";
import { ResizableDialog } from "@/components/ui/ResizableDialog";
import {
  cancelExport,
  exportDataset,
  onExportProgress,
  pickSavePath,
  RiftIpcError,
} from "@/lib/tauri";
import { useToastStore } from "@/stores";
import type {
  CellValue,
  ColumnMeta,
  EngineKind,
  ExportFormat,
  ExportProgressEvent,
  ExportSource,
  Int64JsonMode,
  SortDirection,
} from "@/types";

export interface ExportTableSourceMeta {
  connectionId: string;
  objectId: string;
  sortColumn: string | null;
  sortDirection: SortDirection | null;
}

export interface ExportQuerySourceMeta {
  connectionId: string;
  database: string | null;
  query: string;
}

export interface ExportModalProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  defaultTableName: string;
  engine: EngineKind | null;
  columns: ColumnMeta[];
  rows: CellValue[][];
  tableSource?: ExportTableSourceMeta | null;
  querySource?: ExportQuerySourceMeta | null;
}

const FORMAT_LABELS: Array<{ id: ExportFormat; label: string; ext: string }> = [
  { id: "csv", label: "CSV", ext: "csv" },
  { id: "json", label: "JSON", ext: "json" },
  { id: "ndjson", label: "NDJSON", ext: "ndjson" },
  { id: "sql_insert", label: "SQL INSERT", ext: "sql" },
];

const FORMAT_META: Record<ExportFormat, { label: string; ext: string }> = {
  csv: { label: "CSV", ext: "csv" },
  json: { label: "JSON", ext: "json" },
  ndjson: { label: "NDJSON", ext: "ndjson" },
  sql_insert: { label: "SQL INSERT", ext: "sql" },
};

function sanitizeDefaultBaseName(name: string): string {
  const cleaned = name
    .trim()
    .replace(/[^a-zA-Z0-9_.-]+/g, "_")
    .replace(/^_+|_+$/g, "");
  return cleaned || "export";
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function replaceExtension(path: string, ext: string): string {
  const base = path.replace(/\.(csv|json|ndjson|sql)$/i, "");
  return `${base}.${ext}`;
}

export function ExportModal({
  open,
  onOpenChange,
  defaultTableName,
  engine,
  columns,
  rows,
  tableSource = null,
  querySource = null,
}: ExportModalProps) {
  const pushToast = useToastStore((s) => s.pushToast);
  const progressId = useId();

  const [format, setFormat] = useState<ExportFormat>("csv");
  const [scope, setScope] = useState<"rows" | "table" | "query">(
    tableSource ? "table" : "rows",
  );
  const [outputPath, setOutputPath] = useState<string>("");
  const [csvDelimiter, setCsvDelimiter] = useState<string>(",");
  const [csvIncludeHeader, setCsvIncludeHeader] = useState<boolean>(true);
  const [jsonInt64Mode, setJsonInt64Mode] = useState<Int64JsonMode>("string");
  const [jsonPretty, setJsonPretty] = useState<boolean>(false);
  const [sqlTableName, setSqlTableName] = useState<string>(
    defaultTableName || "exported_rows",
  );
  const [sqlEngine, setSqlEngine] = useState<EngineKind>(engine ?? "postgres");
  const [sqlBatchSize, setSqlBatchSize] = useState<number>(100);

  const [exporting, setExporting] = useState<boolean>(false);
  const [activeExportId, setActiveExportId] = useState<string | null>(null);
  const [progress, setProgress] = useState<ExportProgressEvent | null>(null);

  useEffect(() => {
    if (!open) return;
    const base = sanitizeDefaultBaseName(defaultTableName);
    const meta = FORMAT_META[format];
    setOutputPath(`${base}.${meta.ext}`);
    setSqlTableName(defaultTableName || "exported_rows");
    setSqlEngine(engine ?? "postgres");
    setScope(tableSource ? "table" : "rows");
    setProgress(null);
    setActiveExportId(null);
    // Reset defaults when modal opens
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, defaultTableName, engine, Boolean(tableSource)]);

  useEffect(() => {
    if (!open) return;
    let unlisten: (() => void) | null = null;
    void onExportProgress((ev) => {
      if (!activeExportId || ev.export_id === activeExportId) {
        setProgress(ev);
      }
    }).then((fn) => {
      unlisten = fn;
    });
    return () => {
      unlisten?.();
    };
  }, [open, activeExportId]);

  const handleFormatChange = (nextFormat: ExportFormat) => {
    setFormat(nextFormat);
    const ext =
      FORMAT_LABELS.find((f) => f.id === nextFormat)?.ext ?? "csv";
    setOutputPath((prev) =>
      prev.trim()
        ? replaceExtension(prev, ext)
        : `${sanitizeDefaultBaseName(defaultTableName)}.${ext}`,
    );
  };

  const handleBrowse = async () => {
    const meta = FORMAT_META[format];
    const picked = await pickSavePath({
      title: `Export as ${meta.label}`,
      defaultPath:
        outputPath || `${sanitizeDefaultBaseName(defaultTableName)}.${meta.ext}`,
      filters: [{ name: meta.label, extensions: [meta.ext] }],
    });
    if (picked) {
      setOutputPath(picked);
    }
  };

  const handleStartExport = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmedPath = outputPath.trim();
    if (!trimmedPath) {
      pushToast({
        variant: "warning",
        title: "Destination required",
        description: "Choose or enter an output file path before exporting.",
      });
      return;
    }

    const exportId = `exp-${Date.now()}`;
    setActiveExportId(exportId);
    setExporting(true);
    setProgress({
      export_id: exportId,
      rows_written: 0,
      bytes_written: 0,
      done: false,
      cancelled: false,
    });

    let source: ExportSource;
    if (scope === "table" && tableSource) {
      source = {
        kind: "table",
        connection_id: tableSource.connectionId,
        object_id: tableSource.objectId,
        sort_column: tableSource.sortColumn,
        sort_direction: tableSource.sortDirection,
        filter: null,
      };
    } else if (scope === "query" && querySource) {
      source = {
        kind: "query",
        connection_id: querySource.connectionId,
        database: querySource.database,
        query: querySource.query,
        max_rows: 100_000,
      };
    } else {
      source = {
        kind: "rows",
        columns,
        rows,
      };
    }

    try {
      const summary = await exportDataset({
        export_id: exportId,
        source,
        options: {
          format,
          output_path: trimmedPath,
          csv_delimiter: csvDelimiter,
          csv_include_header: csvIncludeHeader,
          json_int64_mode: jsonInt64Mode,
          json_pretty: jsonPretty,
          sql_table_name: sqlTableName.trim() || "exported_rows",
          sql_engine: sqlEngine,
          sql_batch_size: Math.min(5000, Math.max(1, sqlBatchSize || 100)),
        },
      });
      pushToast({
        variant: "success",
        title: "Export complete",
        description: `Wrote ${summary.rows_written.toLocaleString()} row(s) (${formatBytes(summary.bytes_written)}) to ${summary.output_path}.`,
      });
      onOpenChange(false);
    } catch (err) {
      const isCancelled =
        err instanceof RiftIpcError && err.payload.code === "QUERY_CANCELLED";
      const msg =
        err instanceof RiftIpcError
          ? err.payload.message
          : err instanceof Error
            ? err.message
            : String(err);
      pushToast({
        variant: isCancelled ? "info" : "error",
        title: isCancelled ? "Export cancelled" : "Export failed",
        description: msg,
      });
    } finally {
      setExporting(false);
    }
  };

  const handleCancel = async () => {
    if (!activeExportId) return;
    await cancelExport(activeExportId);
  };

  const statusText = progress
    ? `${progress.rows_written.toLocaleString()} rows written · ${formatBytes(progress.bytes_written)}`
    : "Preparing export stream...";

  return (
    <ResizableDialog
      modalId="export-modal"
      open={open}
      onOpenChange={onOpenChange}
      heading="Export Dataset"
      description="Stream query or table results directly to disk in bounded memory."
      defaultWidth={540}
      defaultHeight={470}
    >
      <form onSubmit={(e) => void handleStartExport(e)} className="space-y-4 text-xs">
        {/* Format Picker */}
        <div>
          <div className="mb-1.5 font-medium text-[var(--text-primary)]">
            Output Format
          </div>
          <div className="grid grid-cols-4 gap-1.5">
            {FORMAT_LABELS.map((item) => (
              <Button
                key={item.id}
                type="button"
                variant={format === item.id ? "primary" : "default"}
                size="xs"
                disabled={exporting}
                onClick={() => handleFormatChange(item.id)}
              >
                {item.label}
              </Button>
            ))}
          </div>
        </div>

        {/* Scope Picker */}
        <div>
          <div className="mb-1.5 font-medium text-[var(--text-primary)]">
            Dataset Scope
          </div>
          <div className="flex flex-wrap gap-1.5">
            {tableSource && (
              <Button
                type="button"
                variant={scope === "table" ? "primary" : "default"}
                size="xs"
                disabled={exporting}
                onClick={() => setScope("table")}
              >
                Stream Full Table
              </Button>
            )}
            {querySource && (
              <Button
                type="button"
                variant={scope === "query" ? "primary" : "default"}
                size="xs"
                disabled={exporting}
                onClick={() => setScope("query")}
              >
                Stream Full Query (up to 100k)
              </Button>
            )}
            <Button
              type="button"
              variant={scope === "rows" ? "primary" : "default"}
              size="xs"
              disabled={exporting}
              onClick={() => setScope("rows")}
            >
              Current Result Rows ({rows.length.toLocaleString()})
            </Button>
          </div>
        </div>

        {/* Destination Path */}
        <div>
          <label
            htmlFor="export-output-path"
            className="mb-1 block font-medium text-[var(--text-primary)]"
          >
            Destination File
          </label>
          <div className="flex items-center gap-1.5">
            <Input
              id="export-output-path"
              value={outputPath}
              onChange={(e) => setOutputPath(e.target.value)}
              disabled={exporting}
              placeholder="path/to/export.csv"
              className="flex-1 font-mono"
            />
            <Button
              type="button"
              variant="default"
              size="sm"
              disabled={exporting}
              onClick={() => void handleBrowse()}
            >
              <FolderOpen className="h-3.5 w-3.5" />
              Browse
            </Button>
          </div>
        </div>

        {/* Format-Specific Options */}
        {format === "csv" && (
          <div className="grid grid-cols-2 gap-3 rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-base)] p-3">
            <label className="space-y-1">
              <span className="block font-medium text-[var(--text-primary)]">
                Delimiter
              </span>
              <select
                aria-label="CSV delimiter"
                value={csvDelimiter}
                disabled={exporting}
                onChange={(e) => setCsvDelimiter(e.target.value)}
                className="h-7 w-full rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 text-xs text-[var(--text-primary)]"
              >
                <option value=",">Comma (,)</option>
                <option value=";">Semicolon (;)</option>
                <option value="\t">Tab (\t)</option>
                <option value="|">Pipe (|)</option>
              </select>
            </label>

            <label className="flex items-center gap-2 self-end pb-1 text-[var(--text-primary)] cursor-pointer">
              <input
                type="checkbox"
                checked={csvIncludeHeader}
                disabled={exporting}
                onChange={(e) => setCsvIncludeHeader(e.target.checked)}
              />
              <span>Include header row</span>
            </label>
          </div>
        )}

        {(format === "json" || format === "ndjson") && (
          <div className="grid grid-cols-2 gap-3 rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-base)] p-3">
            <label className="space-y-1">
              <span className="block font-medium text-[var(--text-primary)]">
                64-bit / Decimal Encoding
              </span>
              <select
                aria-label="64-bit and Decimal encoding"
                value={jsonInt64Mode}
                disabled={exporting}
                onChange={(e) =>
                  setJsonInt64Mode(e.target.value as Int64JsonMode)
                }
                className="h-7 w-full rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 text-xs text-[var(--text-primary)]"
              >
                <option value="string">Lossless Strings (JS-safe)</option>
                <option value="raw_number">Raw JSON Numbers</option>
              </select>
            </label>

            {format === "json" && (
              <label className="flex items-center gap-2 self-end pb-1 text-[var(--text-primary)] cursor-pointer">
                <input
                  type="checkbox"
                  checked={jsonPretty}
                  disabled={exporting}
                  onChange={(e) => setJsonPretty(e.target.checked)}
                />
                <span>Pretty-print JSON</span>
              </label>
            )}
          </div>
        )}

        {format === "sql_insert" && (
          <div className="grid grid-cols-3 gap-2.5 rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-base)] p-3">
            <label className="col-span-3 sm:col-span-1 space-y-1">
              <span className="block font-medium text-[var(--text-primary)]">
                Target Table
              </span>
              <Input
                aria-label="Target SQL table"
                value={sqlTableName}
                disabled={exporting}
                onChange={(e) => setSqlTableName(e.target.value)}
                className="font-mono"
              />
            </label>

            <label className="space-y-1">
              <span className="block font-medium text-[var(--text-primary)]">
                SQL Dialect
              </span>
              <select
                aria-label="SQL dialect"
                value={sqlEngine}
                disabled={exporting}
                onChange={(e) => setSqlEngine(e.target.value as EngineKind)}
                className="h-7 w-full rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 text-xs text-[var(--text-primary)]"
              >
                <option value="postgres">PostgreSQL</option>
                <option value="mysql">MySQL</option>
                <option value="mariadb">MariaDB</option>
              </select>
            </label>

            <label className="space-y-1">
              <span className="block font-medium text-[var(--text-primary)]">
                Batch Size
              </span>
              <Input
                aria-label="SQL batch size"
                type="number"
                min={1}
                max={5000}
                value={sqlBatchSize}
                disabled={exporting}
                onChange={(e) => setSqlBatchSize(Number(e.target.value))}
                className="tabular-nums font-mono"
              />
            </label>
          </div>
        )}

        {/* Streaming Progress */}
        {exporting && (
          <div className="space-y-1.5 rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-base)] p-3">
            <label
              htmlFor={progressId}
              className="block text-[0.6875rem] font-medium text-[var(--text-primary)]"
            >
              Streaming Export Progress
            </label>
            <progress
              id={progressId}
              aria-label="Export progress"
              className="rift-progress"
            />
            <div
              role="status"
              aria-live="polite"
              className="tabular-nums font-mono text-[0.6875rem] text-[var(--text-secondary)]"
            >
              {statusText}
            </div>
          </div>
        )}

        {/* Footer Actions */}
        <div className="flex items-center justify-end gap-2 pt-2">
          {exporting ? (
            <Button
              type="button"
              variant="danger"
              size="sm"
              onClick={() => void handleCancel()}
            >
              <XCircle className="h-3.5 w-3.5" />
              Cancel Export
            </Button>
          ) : (
            <>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => onOpenChange(false)}
              >
                Close
              </Button>
              <Button type="submit" variant="primary" size="sm">
                <Download className="h-3.5 w-3.5" />
                Export File
              </Button>
            </>
          )}
        </div>
      </form>
    </ResizableDialog>
  );
}
