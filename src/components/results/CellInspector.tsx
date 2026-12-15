import { Copy, KeyRound, Link2, X } from "lucide-react";
import { useState } from "react";
import { Button } from "@/components/ui/Button";
import { formatCellValue, getCellTypeBadge } from "@/lib/cellFormat";
import {
  copyTextToClipboard,
  formatCellForClipboard,
  formatJsonPretty,
} from "@/lib/formatters";
import { useToastStore } from "@/stores";
import type { SelectedCellTarget } from "./DataGrid";

export interface CellInspectorProps {
  target: SelectedCellTarget;
  onClose: () => void;
}

export function CellInspector({ target, onClose }: CellInspectorProps) {
  const pushToast = useToastStore((s) => s.pushToast);
  const [rawMode, setRawMode] = useState(false);

  const { column, value, rowIndex } = target;
  const badge = getCellTypeBadge(value);

  const rawText = formatCellForClipboard(value);
  const prettyCandidate =
    value.kind === "json" || value.kind === "string"
      ? formatJsonPretty(value.value)
      : { formatted: rawText, valid: false };
  const isJsonLike = value.kind === "json" || prettyCandidate.valid;

  const displayBody =
    value.kind === "null"
      ? "NULL"
      : value.kind === "bytes"
        ? `${value.value.preview}\n\nLength: ${value.value.byte_len.toLocaleString()} bytes`
        : isJsonLike && !rawMode
          ? prettyCandidate.formatted
          : formatCellValue(value);

  const exceedsJsSafeInt = (() => {
    if (value.kind !== "int64") return false;
    try {
      const n = BigInt(value.value);
      return (
        n > BigInt(Number.MAX_SAFE_INTEGER) ||
        n < BigInt(Number.MIN_SAFE_INTEGER)
      );
    } catch {
      return false;
    }
  })();

  const handleCopy = async () => {
    const ok = await copyTextToClipboard(
      isJsonLike && !rawMode ? prettyCandidate.formatted : rawText,
    );
    pushToast({
      variant: ok ? "success" : "info",
      title: ok ? "Cell copied" : "Copy prepared",
      description: `${column.name} (row ${rowIndex + 1})`,
    });
  };

  return (
    <aside
      aria-label="Cell inspector"
      data-testid="cell-inspector"
      className="flex h-full w-80 shrink-0 flex-col border-l border-[var(--border-subtle)] bg-[var(--bg-base)]"
    >
      <div className="flex h-9 shrink-0 items-center justify-between border-b border-[var(--border-subtle)] px-3">
        <div className="flex min-w-0 items-center gap-1.5">
          <span className="truncate font-mono text-xs font-medium text-[var(--text-primary)]">
            {column.name}
          </span>
          <span className="shrink-0 rounded border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-1.5 py-0 font-mono text-[0.625rem] text-[var(--accent)]">
            {badge}
          </span>
        </div>
        <button
          type="button"
          aria-label="Close cell inspector"
          onClick={onClose}
          className="inline-flex h-6 w-6 items-center justify-center rounded text-[var(--text-muted)] hover:bg-[var(--bg-elevated)] hover:text-[var(--text-primary)] cursor-pointer"
        >
          <X className="h-3.5 w-3.5" />
        </button>
      </div>

      <div className="flex flex-wrap items-center gap-1.5 border-b border-[var(--border-subtle)] px-3 py-2 text-[0.6875rem] text-[var(--text-secondary)]">
        <span className="tabular-nums font-mono">Row {rowIndex + 1}</span>
        <span>·</span>
        <span className="font-mono text-[var(--text-muted)]">
          {column.data_type}
        </span>
        {column.is_primary_key && (
          <span className="inline-flex items-center gap-0.5 rounded bg-[var(--accent-soft)] px-1 text-[0.625rem] text-[var(--accent)]">
            <KeyRound className="h-2.5 w-2.5" />
            PK
          </span>
        )}
        {column.is_foreign_key && (
          <span className="inline-flex items-center gap-0.5 rounded bg-[var(--status-info-soft)] px-1 text-[0.625rem] text-[var(--status-info)]">
            <Link2 className="h-2.5 w-2.5" />
            FK
          </span>
        )}
      </div>

      <div className="flex items-center justify-between border-b border-[var(--border-subtle)] px-3 py-1.5">
        <div className="flex items-center gap-1">
          {isJsonLike && (
            <Button
              variant="ghost"
              size="xs"
              onClick={() => setRawMode((v) => !v)}
            >
              {rawMode ? "Pretty JSON" : "Raw"}
            </Button>
          )}
        </div>
        <Button variant="ghost" size="xs" onClick={() => void handleCopy()}>
          <Copy className="h-3 w-3" />
          Copy
        </Button>
      </div>

      <div className="min-h-0 flex-1 overflow-auto p-3">
        {exceedsJsSafeInt && (
          <div className="mb-2 rounded-[var(--radius-sm)] border border-[var(--status-warning)] bg-[var(--status-warning-soft)] px-2 py-1 text-[0.6875rem] text-[var(--status-warning)]">
            Exact 64-bit integer preserved as string (exceeds IEEE-754 safe
            range).
          </div>
        )}

        {value.kind === "bytes" ? (
          <div
            data-testid="cell-inspector-bytes"
            className="space-y-2 font-mono text-xs"
          >
            <div className="tabular-nums text-[0.6875rem] text-[var(--text-secondary)]">
              Binary payload · {value.value.byte_len.toLocaleString()} bytes
            </div>
            <pre className="rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-2.5 whitespace-pre-wrap break-all text-[var(--text-primary)]">
              {value.value.preview}
            </pre>
          </div>
        ) : isJsonLike && !rawMode ? (
          <pre
            data-testid="cell-inspector-json"
            className="rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-2.5 font-mono text-xs whitespace-pre-wrap break-words text-[var(--text-primary)]"
          >
            {displayBody}
          </pre>
        ) : (
          <pre
            data-testid="cell-inspector-value"
            className={`rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-2.5 font-mono text-xs whitespace-pre-wrap break-all ${
              value.kind === "null"
                ? "italic text-[var(--text-muted)]"
                : "text-[var(--text-primary)]"
            }`}
          >
            {displayBody}
          </pre>
        )}
      </div>

      <div className="flex h-7 shrink-0 items-center justify-between border-t border-[var(--border-subtle)] px-3 text-[0.6875rem] text-[var(--text-muted)]">
        <span className="tabular-nums font-mono">
          {rawText.length.toLocaleString()} chars
        </span>
        <span>{column.nullable ? "NULLABLE" : "NOT NULL"}</span>
      </div>
    </aside>
  );
}
