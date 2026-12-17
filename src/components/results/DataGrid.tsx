import * as DropdownMenu from "@radix-ui/react-dropdown-menu";
import {
  columnResizingFeature,
  columnSizingFeature,
  createColumnHelper,
  tableFeatures,
  useTable,
} from "@tanstack/react-table";
import {
  observeElementRect as defaultObserveElementRect,
  useVirtualizer,
  type Rect,
  type Virtualizer,
} from "@tanstack/react-virtual";
import {
  ArrowDown,
  ArrowUp,
  ArrowUpDown,
  Code2,
  Copy,
  Eye,
  Pencil,
  RotateCcw,
  Trash2,
  X,
} from "lucide-react";
import {
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type MouseEvent,
  type WheelEvent,
} from "react";
import { Tooltip, TooltipProvider } from "@/components/ui/Tooltip";
import {
  cellToPlainJsValue,
  decodeCellValue,
  getDecoderLabel,
} from "@/lib/cellDecoders";
import {
  formatCellValue,
  isNumericCell,
  parseEditedCellInput,
} from "@/lib/cellFormat";
import {
  copyTextToClipboard,
  formatCellForClipboard,
  serializeRowsAsCsv,
  serializeRowsAsJson,
  serializeRowsAsMarkdown,
  serializeRowsAsSqlInsert,
} from "@/lib/formatters";
import { buildRowKey, type StagedEntry, useToastStore } from "@/stores";
import type {
  CellValue,
  ColumnDecoderAssignment,
  ColumnMeta,
  CustomDecoderScript,
  EngineKind,
  KeyValuePair,
  QueryResult,
  SortDirection,
} from "@/types";

const gridFeatures = tableFeatures({
  columnSizingFeature,
  columnResizingFeature,
});

const columnHelper = createColumnHelper<typeof gridFeatures, CellValue[]>();

const ROW_GUTTER_WIDTH = 56;
const ROW_HEIGHT = 28;
const LONG_TEXT_THRESHOLD = 64;
const FALLBACK_VIEWPORT: Rect = { width: 1200, height: 420 };

function observeViewportRect<
  TScrollElement extends Element,
  TItemElement extends Element,
>(
  instance: Virtualizer<TScrollElement, TItemElement>,
  cb: (rect: Rect) => void,
) {
  return defaultObserveElementRect(instance, (rect) => {
    cb(rect.width === 0 && rect.height === 0 ? FALLBACK_VIEWPORT : rect);
  });
}

export interface SelectedCellTarget {
  rowIndex: number;
  colIndex: number;
  column: ColumnMeta;
  value: CellValue;
}

export interface DataGridStagingProps {
  editable: boolean;
  lockReason: string | null;
  tableName: string;
  primaryKeyColumns: string[];
  stagedEntries: StagedEntry[];
  onStageCellUpdate: (input: {
    table: string;
    primaryKey: KeyValuePair[];
    column: string;
    oldValue: CellValue;
    newValue: CellValue;
    rowIndex: number;
  }) => void;
  onStageRowDelete: (input: {
    table: string;
    primaryKey: KeyValuePair[];
    rowIndex: number;
  }) => void;
  onDiscardEntry: (entryId: string) => void;
  onUpdateStagedInsertCell?: (
    entryId: string,
    column: string,
    newValue: CellValue,
  ) => void;
}

interface CellCoord {
  row: number;
  col: number;
}

interface SelectionBounds {
  minRow: number;
  maxRow: number;
  minCol: number;
  maxCol: number;
}

interface ContextMenuState {
  x: number;
  y: number;
  row: number;
  col: number;
}

interface InlineEditState {
  rowIndex: number;
  colIndex: number;
  column: ColumnMeta;
  targetKind: CellValue["kind"];
  originalValue: CellValue;
  rowPk: KeyValuePair[];
  draft: string;
}

export interface DataGridProps {
  result: QueryResult;
  engine?: EngineKind | null;
  tableName?: string;
  sortColumn?: string | null;
  sortDirection?: SortDirection | null;
  onSort?: (columnName: string) => void;
  selectedCell?: SelectedCellTarget | null;
  onSelectCell?: (target: SelectedCellTarget) => void;
  onInspectCell?: (target: SelectedCellTarget) => void;
  staging?: DataGridStagingProps;
  columnDecoders?: Record<string, ColumnDecoderAssignment>;
  decoderScripts?: CustomDecoderScript[];
  onSetColumnDecoder?: (
    columnName: string,
    assignment: ColumnDecoderAssignment | null,
  ) => void;
  onManageDecoders?: () => void;
}

function estimateColumnWidth(col: ColumnMeta): number {
  const headerWeight = (col.name.length + col.data_type.length) * 7 + 44;
  return Math.max(120, Math.min(280, headerWeight));
}

function normalizeBounds(
  anchor: CellCoord,
  focus: CellCoord,
): SelectionBounds {
  return {
    minRow: Math.min(anchor.row, focus.row),
    maxRow: Math.max(anchor.row, focus.row),
    minCol: Math.min(anchor.col, focus.col),
    maxCol: Math.max(anchor.col, focus.col),
  };
}

function isTruncatableCell(cell: CellValue): boolean {
  if (cell.kind === "bytes" || cell.kind === "json" || cell.kind === "array") {
    return true;
  }
  return formatCellValue(cell).length > LONG_TEXT_THRESHOLD;
}

export function inferTargetKindFromSqlType(dataType: string): CellValue["kind"] {
  const lower = dataType.toLowerCase();
  if (lower.includes("bool") || lower === "tinyint(1)") return "bool";
  if (lower.includes("bigint") || lower === "int8" || lower === "int4" || lower === "int2" || lower === "integer") {
    return "int64";
  }
  if (lower.includes("numeric") || lower.includes("decimal") || lower.includes("money")) {
    return "decimal";
  }
  if (lower.includes("float") || lower.includes("double") || lower.includes("real")) {
    return "float64";
  }
  if (lower.includes("json")) return "json";
  if (lower.includes("uuid")) return "uuid";
  if (lower.includes("date") || lower.includes("time")) return "temporal";
  return "string";
}

function extractRowPrimaryKey(
  rowData: CellValue[],
  columns: ColumnMeta[],
  pkColumns: string[],
): KeyValuePair[] | null {
  if (pkColumns.length === 0) return null;
  const pairs: KeyValuePair[] = [];
  for (const pkCol of pkColumns) {
    const idx = columns.findIndex((c) => c.name === pkCol);
    if (idx < 0) return null;
    pairs.push({
      column: pkCol,
      value: rowData[idx] ?? { kind: "null" as const },
    });
  }
  return pairs;
}

function CellDisplay({ cell }: { cell: CellValue }) {
  if (cell.kind === "null") {
    return (
      <span
        data-cell-kind="null"
        className="inline-flex items-center rounded border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-1.5 py-0 font-mono text-[0.625rem] italic text-[var(--text-muted)]"
      >
        NULL
      </span>
    );
  }

  if (cell.kind === "bool") {
    return (
      <span
        data-cell-kind="bool"
        className={`inline-flex items-center rounded px-1.5 py-0 font-mono text-[0.6875rem] ${
          cell.value
            ? "bg-[var(--status-success-soft)] text-[var(--status-success)]"
            : "bg-[var(--bg-elevated)] text-[var(--text-secondary)]"
        }`}
      >
        {cell.value ? "true" : "false"}
      </span>
    );
  }

  if (cell.kind === "bytes") {
    return (
      <span className="inline-flex min-w-0 items-center gap-1.5 font-mono text-[0.6875rem] text-[var(--text-secondary)]">
        <span className="truncate">{cell.value.preview}</span>
        <span className="shrink-0 rounded bg-[var(--bg-elevated)] px-1 text-[0.625rem] text-[var(--text-muted)]">
          {cell.value.byte_len}B
        </span>
      </span>
    );
  }

  return (
    <span className="block min-w-0 overflow-hidden text-ellipsis whitespace-nowrap">
      {formatCellValue(cell)}
    </span>
  );
}

export function DataGrid({
  result,
  engine = null,
  tableName = "results",
  sortColumn = null,
  sortDirection = null,
  onSort,
  selectedCell = null,
  onSelectCell,
  onInspectCell,
  staging,
  columnDecoders,
  decoderScripts = [],
  onSetColumnDecoder,
  onManageDecoders,
}: DataGridProps) {
  const pushToast = useToastStore((s) => s.pushToast);
  const scrollContainerRef = useRef<HTMLDivElement>(null);
  const editErrorId = useId();

  const [liveStatus, setLiveStatus] = useState("");
  const [anchorCell, setAnchorCell] = useState<CellCoord | null>(null);
  const [activeCell, setActiveCell] = useState<CellCoord | null>(null);
  const [contextMenu, setContextMenu] = useState<ContextMenuState | null>(null);
  const [editingCell, setEditingCell] = useState<InlineEditState | null>(null);
  const [editError, setEditError] = useState<string | null>(null);

  const defaultSizing = useMemo(() => {
    const map: Record<string, number> = {};
    result.columns.forEach((col, idx) => {
      map[`col_${idx}`] = estimateColumnWidth(col);
    });
    return map;
  }, [result.columns]);

  const columnsSignature = useMemo(
    () => result.columns.map((c) => `${c.name}:${c.data_type}`).join("\u0000"),
    [result.columns],
  );
  const prevColumnsSignatureRef = useRef(columnsSignature);

  const columns = useMemo(
    () =>
      result.columns.map((col, idx) =>
        columnHelper.accessor(
          (row): unknown => row[idx] ?? ({ kind: "null" } as const),
          {
            id: `col_${idx}`,
            header: () => col.name,
            size: defaultSizing[`col_${idx}`] ?? 160,
            minSize: 72,
            maxSize: 900,
          },
        ),
      ),
    [result.columns, defaultSizing],
  );

  const table = useTable(
    {
      features: gridFeatures,
      data: result.rows,
      columns,
      columnResizeMode: "onChange",
      initialState: {
        columnSizing: defaultSizing,
      },
    },
    (state) => ({
      columnSizing: state.columnSizing,
      columnResizing: state.columnResizing,
    }),
  );

  const tableRows = table.getRowModel().rows;
  const leafColumns = table.getAllLeafColumns();
  const columnSizing = table.state.columnSizing;

  const rowVirtualizer = useVirtualizer({
    count: tableRows.length,
    getScrollElement: () => scrollContainerRef.current,
    estimateSize: () => ROW_HEIGHT,
    overscan: 8,
    initialRect: FALLBACK_VIEWPORT,
    observeElementRect: observeViewportRect,
  });

  const colVirtualizer = useVirtualizer({
    horizontal: true,
    count: leafColumns.length,
    getScrollElement: () => scrollContainerRef.current,
    estimateSize: (index) => {
      const col = leafColumns[index];
      if (!col) return 160;
      return columnSizing[col.id] ?? col.getSize();
    },
    paddingStart: ROW_GUTTER_WIDTH,
    overscan: 4,
    initialRect: FALLBACK_VIEWPORT,
    observeElementRect: observeViewportRect,
  });

  useEffect(() => {
    if (prevColumnsSignatureRef.current !== columnsSignature) {
      prevColumnsSignatureRef.current = columnsSignature;
      table.setColumnSizing(defaultSizing);
      if (scrollContainerRef.current) {
        scrollContainerRef.current.scrollLeft = 0;
      }
      colVirtualizer.measure();
    }
  }, [colVirtualizer, columnsSignature, defaultSizing, table]);

  useEffect(() => {
    colVirtualizer.measure();
  }, [colVirtualizer, columnSizing, leafColumns.length]);

  useEffect(() => {
    if (!contextMenu) return;
    const handleOutside = () => setContextMenu(null);
    const handleEsc = (ev: globalThis.KeyboardEvent) => {
      if (ev.key === "Escape") setContextMenu(null);
    };
    window.addEventListener("pointerdown", handleOutside);
    window.addEventListener("keydown", handleEsc);
    return () => {
      window.removeEventListener("pointerdown", handleOutside);
      window.removeEventListener("keydown", handleEsc);
    };
  }, [contextMenu]);

  useEffect(() => {
    setAnchorCell(null);
    setActiveCell(null);
    setContextMenu(null);
    setEditingCell(null);
    setEditError(null);
  }, [result]);

  useEffect(() => {
    if (!onSort) return;
    if (sortColumn && sortDirection) {
      const dirLabel = sortDirection === "asc" ? "ascending" : "descending";
      setLiveStatus(
        `Sorted by ${sortColumn}, ${dirLabel}, ${result.rows.length} rows`,
      );
    }
  }, [onSort, sortColumn, sortDirection, result.rows.length]);

  const stagedLookups = useMemo(() => {
    const updates = new Map<string, StagedEntry>();
    const deletes = new Map<string, StagedEntry>();
    const inserts: StagedEntry[] = [];

    for (const entry of staging?.stagedEntries ?? []) {
      if (entry.kind === "update" && entry.column) {
        updates.set(`${entry.rowKey}::${entry.column}`, entry);
      } else if (entry.kind === "delete") {
        deletes.set(entry.rowKey, entry);
      } else if (entry.kind === "insert") {
        inserts.push(entry);
      }
    }
    return { updates, deletes, inserts };
  }, [staging?.stagedEntries]);

  const selectionBounds = useMemo(() => {
    if (activeCell && anchorCell) {
      return normalizeBounds(anchorCell, activeCell);
    }
    if (activeCell) {
      return normalizeBounds(activeCell, activeCell);
    }
    if (selectedCell) {
      const coord = { row: selectedCell.rowIndex, col: selectedCell.colIndex };
      return normalizeBounds(coord, coord);
    }
    return null;
  }, [activeCell, anchorCell, selectedCell]);

  const getSelectionSlice = (): {
    cols: ColumnMeta[];
    rows: CellValue[][];
  } => {
    if (!selectionBounds) {
      return { cols: result.columns, rows: result.rows };
    }
    const cols = result.columns.slice(
      selectionBounds.minCol,
      selectionBounds.maxCol + 1,
    );
    const rows = result.rows
      .slice(selectionBounds.minRow, selectionBounds.maxRow + 1)
      .map((r) => r.slice(selectionBounds.minCol, selectionBounds.maxCol + 1));
    return { cols, rows };
  };

  const emitCopy = async (label: string, text: string) => {
    const copied = await copyTextToClipboard(text);
    setLiveStatus(`Copied ${label}`);
    pushToast({
      variant: copied ? "success" : "info",
      title: copied ? `Copied as ${label}` : `Prepared ${label} payload`,
      description: copied
        ? `${text.length.toLocaleString()} chars copied to clipboard.`
        : "Clipboard API unavailable in this environment.",
    });
  };

  const beginInlineEdit = (rowIndex: number, colIndex: number) => {
    if (!staging?.editable) return;
    const colMeta = result.columns[colIndex];
    const rowData = result.rows[rowIndex];
    if (!colMeta || !rowData) return;

    const rowPk = extractRowPrimaryKey(
      rowData,
      result.columns,
      staging.primaryKeyColumns,
    );
    if (!rowPk) {
      pushToast({
        variant: "warning",
        title: "Missing Primary Key",
        description:
          "Cannot stage edit because primary key column(s) are not in the result set.",
      });
      return;
    }

    const originalCell = rowData[colIndex] ?? ({ kind: "null" } as const);
    if (originalCell.kind === "bytes" || originalCell.kind === "array") {
      onInspectCell?.({
        rowIndex,
        colIndex,
        column: colMeta,
        value: originalCell,
      });
      pushToast({
        variant: "info",
        title: "Binary / array value",
        description: `Inline editing is disabled for ${originalCell.kind} cells.`,
      });
      return;
    }

    const rowKey = buildRowKey(rowPk);
    const existingUpdate = stagedLookups.updates.get(
      `${rowKey}::${colMeta.name}`,
    );
    const effectiveCell =
      existingUpdate && existingUpdate.operation.kind === "sql_update"
        ? existingUpdate.operation.new_value
        : originalCell;

    const targetKind =
      originalCell.kind !== "null"
        ? originalCell.kind
        : inferTargetKindFromSqlType(colMeta.data_type);

    setEditError(null);
    setEditingCell({
      rowIndex,
      colIndex,
      column: colMeta,
      targetKind,
      originalValue: originalCell,
      rowPk,
      draft:
        effectiveCell.kind === "null" ? "" : formatCellValue(effectiveCell),
    });
  };

  const commitInlineEdit = (overrideValue?: CellValue) => {
    if (!editingCell || !staging) return;

    if (overrideValue) {
      staging.onStageCellUpdate({
        table: staging.tableName,
        primaryKey: editingCell.rowPk,
        column: editingCell.column.name,
        oldValue: editingCell.originalValue,
        newValue: overrideValue,
        rowIndex: editingCell.rowIndex,
      });
      setLiveStatus(`Staged edit for ${editingCell.column.name}`);
      setEditingCell(null);
      setEditError(null);
      scrollContainerRef.current?.focus();
      return;
    }

    const parsed = parseEditedCellInput(
      editingCell.draft,
      editingCell.targetKind,
    );
    if (!parsed.ok) {
      setEditError(parsed.error);
      setLiveStatus(`Invalid value for ${editingCell.column.name}: ${parsed.error}`);
      return;
    }

    staging.onStageCellUpdate({
      table: staging.tableName,
      primaryKey: editingCell.rowPk,
      column: editingCell.column.name,
      oldValue: editingCell.originalValue,
      newValue: parsed.value,
      rowIndex: editingCell.rowIndex,
    });
    setLiveStatus(`Staged edit for ${editingCell.column.name}`);
    setEditingCell(null);
    setEditError(null);
    scrollContainerRef.current?.focus();
  };

  const selectCoord = (coord: CellCoord, extendSelection: boolean) => {
    const colMeta = result.columns[coord.col];
    const rowData = result.rows[coord.row];
    if (!colMeta || !rowData) return;

    setActiveCell(coord);
    if (!extendSelection || !anchorCell) {
      setAnchorCell(coord);
    }
    const cellVal = rowData[coord.col] ?? { kind: "null" as const };
    onSelectCell?.({
      rowIndex: coord.row,
      colIndex: coord.col,
      column: colMeta,
      value: cellVal,
    });
  };

  const handleRowGutterClick = (
    rowIdx: number,
    ev: MouseEvent<HTMLTableCellElement>,
  ) => {
    const lastCol = Math.max(0, result.columns.length - 1);
    if (ev.shiftKey && anchorCell) {
      setAnchorCell({ row: anchorCell.row, col: 0 });
      setActiveCell({ row: rowIdx, col: lastCol });
    } else {
      setAnchorCell({ row: rowIdx, col: 0 });
      setActiveCell({ row: rowIdx, col: lastCol });
    }
    const firstCol = result.columns[0];
    const rowData = result.rows[rowIdx];
    if (firstCol && rowData) {
      onSelectCell?.({
        rowIndex: rowIdx,
        colIndex: 0,
        column: firstCol,
        value: rowData[0] ?? { kind: "null" as const },
      });
    }
  };

  const handleGridKeyDown = (ev: KeyboardEvent<HTMLDivElement>) => {
    if (editingCell) return;
    if (result.rows.length === 0 || result.columns.length === 0) return;

    if ((ev.ctrlKey || ev.metaKey) && ev.key.toLowerCase() === "c") {
      ev.preventDefault();
      if (
        selectionBounds &&
        selectionBounds.minRow === selectionBounds.maxRow &&
        selectionBounds.minCol === selectionBounds.maxCol
      ) {
        const cell =
          result.rows[selectionBounds.minRow]?.[selectionBounds.minCol] ?? {
            kind: "null" as const,
          };
        void emitCopy("Raw", formatCellForClipboard(cell));
      } else {
        const { cols, rows } = getSelectionSlice();
        void emitCopy("CSV", serializeRowsAsCsv(cols, rows));
      }
      return;
    }

    const current = activeCell ?? { row: 0, col: 0 };
    let nextRow = current.row;
    let nextCol = current.col;

    switch (ev.key) {
      case "ArrowDown":
        nextRow = Math.min(result.rows.length - 1, current.row + 1);
        break;
      case "ArrowUp":
        nextRow = Math.max(0, current.row - 1);
        break;
      case "ArrowRight":
        nextCol = Math.min(result.columns.length - 1, current.col + 1);
        break;
      case "ArrowLeft":
        nextCol = Math.max(0, current.col - 1);
        break;
      case "Home":
        nextCol = 0;
        break;
      case "End":
        nextCol = result.columns.length - 1;
        break;
      case "Enter": {
        ev.preventDefault();
        if (staging?.editable) {
          beginInlineEdit(current.row, current.col);
        } else {
          const colMeta = result.columns[current.col];
          const cellVal =
            result.rows[current.row]?.[current.col] ?? { kind: "null" as const };
          if (colMeta) {
            onInspectCell?.({
              rowIndex: current.row,
              colIndex: current.col,
              column: colMeta,
              value: cellVal,
            });
          }
        }
        return;
      }
      default:
        return;
    }

    ev.preventDefault();
    selectCoord({ row: nextRow, col: nextCol }, ev.shiftKey);
    rowVirtualizer.scrollToIndex(nextRow, { align: "auto" });
    colVirtualizer.scrollToIndex(nextCol, { align: "auto" });
  };

  const handleGridWheel = (ev: WheelEvent<HTMLDivElement>) => {
    const scroller = scrollContainerRef.current;
    if (!scroller) return;
    if (ev.shiftKey && ev.deltaX === 0 && ev.deltaY !== 0) {
      if (scroller.scrollWidth > scroller.clientWidth) {
        scroller.scrollLeft += ev.deltaY;
        ev.preventDefault();
      }
    }
  };

  if (result.columns.length === 0) {
    return (
      <div className="flex flex-1 items-center justify-center p-6 text-xs text-[var(--text-secondary)]">
        Statement completed
        {result.affected_rows !== null
          ? ` — ${result.affected_rows.toLocaleString()} row(s) affected.`
          : "."}
      </div>
    );
  }

  const virtualRows = rowVirtualizer.getVirtualItems();
  const virtualCols = colVirtualizer.getVirtualItems();
  const totalTableWidth = Math.max(
    ROW_GUTTER_WIDTH,
    colVirtualizer.getTotalSize(),
  );
  const firstVirtualCol = virtualCols[0];
  const lastVirtualCol = virtualCols[virtualCols.length - 1];
  const leftPadding = firstVirtualCol
    ? Math.max(0, firstVirtualCol.start - ROW_GUTTER_WIDTH)
    : 0;
  const rightPadding = lastVirtualCol
    ? Math.max(0, totalTableWidth - lastVirtualCol.end)
    : 0;

  const headerGroups = table.getHeaderGroups();
  const leafHeaders = headerGroups[0]?.headers ?? [];

  const targetContextCell =
    contextMenu && result.columns[contextMenu.col]
      ? {
          rowIndex: contextMenu.row,
          colIndex: contextMenu.col,
          column: result.columns[contextMenu.col]!,
          value:
            result.rows[contextMenu.row]?.[contextMenu.col] ?? {
              kind: "null" as const,
            },
        }
      : null;

  const contextRowPk =
    targetContextCell && staging
      ? extractRowPrimaryKey(
          result.rows[targetContextCell.rowIndex] ?? [],
          result.columns,
          staging.primaryKeyColumns,
        )
      : null;
  const contextRowKey = contextRowPk ? buildRowKey(contextRowPk) : null;
  const contextModifiedEntry =
    contextRowKey && targetContextCell
      ? stagedLookups.updates.get(
          `${contextRowKey}::${targetContextCell.column.name}`,
        ) ?? null
      : null;
  const contextIsDeleted =
    contextRowKey !== null && stagedLookups.deletes.has(contextRowKey);

  return (
    <div className="relative flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
      <div
        role="status"
        aria-live="polite"
        className="sr-only"
        data-testid="datagrid-live-status"
      >
        {liveStatus}
      </div>

      <div
        ref={scrollContainerRef}
        role="region"
        aria-label="Query results data grid"
        tabIndex={0}
        onKeyDown={handleGridKeyDown}
        onWheel={handleGridWheel}
        data-testid="datagrid-scroll-container"
        className="rift-scroll min-h-0 min-w-0 w-full flex-1 overflow-auto bg-[var(--bg-surface)] focus-visible:outline focus-visible:outline-1 focus-visible:-outline-offset-2 focus-visible:outline-[var(--accent)]"
      >
        <table
          style={{ width: `${totalTableWidth}px`, tableLayout: "fixed" }}
          className="block border-collapse font-mono text-xs"
        >
          <caption className="sr-only">
            {tableName} query results ({result.rows.length} rows)
          </caption>

          <TooltipProvider delayDuration={250}>
            <thead className="sticky top-0 z-10 block bg-[var(--bg-base)]">
              <tr
                style={{ width: `${totalTableWidth}px` }}
                className="flex border-b border-[var(--border-subtle)] text-left text-[var(--text-secondary)]"
              >
                <th
                  scope="col"
                  style={{ width: `${ROW_GUTTER_WIDTH}px` }}
                  className="flex h-8 shrink-0 items-center justify-end border-r border-[var(--border-subtle)] bg-[var(--bg-base)] px-2 text-[0.6875rem] font-medium text-[var(--text-muted)] select-none"
                >
                  #
                </th>

                {leftPadding > 0 && (
                  <th
                    aria-hidden="true"
                    style={{ width: `${leftPadding}px` }}
                    className="shrink-0"
                  />
                )}

                {virtualCols.map((vCol) => {
                  const header = leafHeaders[vCol.index];
                  const colMeta = result.columns[vCol.index];
                  if (!header || !colMeta) return null;

                  const isSorted = sortColumn === colMeta.name;
                  const ariaSort = isSorted
                    ? sortDirection === "desc"
                      ? "descending"
                      : "ascending"
                    : undefined;
                  const headerTooltip = (
                    <span className="flex flex-wrap items-center gap-x-2 gap-y-0.5 font-mono">
                      <span className="break-all font-medium text-[var(--text-primary)]">
                        {colMeta.name}
                      </span>
                      {colMeta.data_type && (
                        <span className="text-[0.6875rem] text-[var(--text-muted)]">
                          {colMeta.data_type}
                        </span>
                      )}
                    </span>
                  );

                  return (
                    <th
                      key={header.id}
                      scope="col"
                      aria-sort={ariaSort}
                      style={{ width: `${vCol.size}px` }}
                      className={`relative flex h-8 shrink-0 items-center border-r border-[var(--border-subtle)] bg-[var(--bg-base)] font-medium ${
                        onSort ? "p-0" : "px-2"
                      }`}
                    >
                      {onSort ? (
                        <Tooltip content={headerTooltip} side="bottom">
                          <button
                            type="button"
                            aria-description="Sortable"
                            onClick={() => onSort(colMeta.name)}
                            className="flex h-full min-w-0 flex-1 items-center justify-between gap-1.5 px-2 text-left text-xs font-medium text-[var(--text-primary)] hover:bg-[var(--bg-elevated)] focus-visible:outline focus-visible:outline-1 focus-visible:-outline-offset-2 focus-visible:outline-[var(--accent)] cursor-pointer"
                          >
                            <span className="flex min-w-0 items-center gap-1.5">
                              <span className="truncate">{colMeta.name}</span>
                              <span className="shrink-0 text-[0.625rem] font-normal text-[var(--text-muted)]">
                                {colMeta.data_type}
                              </span>
                            </span>
                            {isSorted ? (
                              sortDirection === "desc" ? (
                                <ArrowDown
                                  aria-hidden="true"
                                  className="h-3 w-3 shrink-0 text-[var(--accent)]"
                                />
                              ) : (
                                <ArrowUp
                                  aria-hidden="true"
                                  className="h-3 w-3 shrink-0 text-[var(--accent)]"
                                />
                              )
                            ) : (
                              <ArrowUpDown
                                aria-hidden="true"
                                className="h-3 w-3 shrink-0 text-[var(--text-muted)] opacity-50"
                              />
                            )}
                          </button>
                        </Tooltip>
                      ) : (
                        <Tooltip content={headerTooltip} side="bottom">
                          <div className="flex h-full min-w-0 flex-1 items-center gap-1.5">
                            <span className="truncate text-[var(--text-primary)]">
                              {colMeta.name}
                            </span>
                            <span className="shrink-0 text-[0.625rem] font-normal text-[var(--text-muted)]">
                              {colMeta.data_type}
                            </span>
                          </div>
                        </Tooltip>
                      )}

                    {onSetColumnDecoder && (() => {
                      const activeAssignment = columnDecoders?.[colMeta.name];
                      const hasDecoder =
                        activeAssignment != null &&
                        activeAssignment.kind !== "none";
                      return (
                        <DropdownMenu.Root>
                          <DropdownMenu.Trigger asChild>
                            <button
                              type="button"
                              aria-label={`Column decoder for ${colMeta.name}`}
                              onClick={(e) => e.stopPropagation()}
                              className={`mr-1 inline-flex h-5 w-5 shrink-0 items-center justify-center rounded transition-colors cursor-pointer ${
                                hasDecoder
                                  ? "bg-[var(--accent-soft)] text-[var(--accent)]"
                                  : "text-[var(--text-muted)] hover:bg-[var(--bg-elevated)] hover:text-[var(--text-primary)]"
                              }`}
                            >
                              <Code2 className="h-3 w-3" />
                            </button>
                          </DropdownMenu.Trigger>
                          <DropdownMenu.Portal>
                            <DropdownMenu.Content
                              align="end"
                              sideOffset={4}
                              className="z-50 min-w-44 rounded-[var(--radius-md)] border border-[var(--border-strong)] bg-[var(--bg-elevated)] p-1 text-xs text-[var(--text-primary)] shadow-lg"
                            >
                              <div className="px-2 py-1 text-[0.625rem] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                                Value Decoder ({getDecoderLabel(activeAssignment, decoderScripts)})
                              </div>
                              {(
                                [
                                  { kind: "none", label: "Raw (Default)" },
                                  { kind: "base64_utf8", label: "Base64 → UTF-8" },
                                  { kind: "base64_json", label: "Base64 → JSON" },
                                  { kind: "base64_hex", label: "Base64 → Hex" },
                                ] as const
                              ).map((opt) => (
                                <DropdownMenu.Item
                                  key={opt.kind}
                                  onSelect={() =>
                                    onSetColumnDecoder(
                                      colMeta.name,
                                      opt.kind === "none"
                                        ? null
                                        : { kind: opt.kind },
                                    )
                                  }
                                  className={`flex h-6 cursor-pointer items-center rounded-[var(--radius-sm)] px-2 outline-none data-[highlighted]:bg-[var(--accent-soft)] ${
                                    (activeAssignment?.kind ?? "none") === opt.kind
                                      ? "font-semibold text-[var(--accent)]"
                                      : ""
                                  }`}
                                >
                                  {opt.label}
                                </DropdownMenu.Item>
                              ))}

                              {decoderScripts.length > 0 && (
                                <>
                                  <DropdownMenu.Separator className="my-1 h-px bg-[var(--border-subtle)]" />
                                  {decoderScripts.map((script) => (
                                    <DropdownMenu.Item
                                      key={script.id}
                                      onSelect={() =>
                                        onSetColumnDecoder(colMeta.name, {
                                          kind: "script",
                                          scriptId: script.id,
                                        })
                                      }
                                      className={`flex h-6 cursor-pointer items-center justify-between gap-2 rounded-[var(--radius-sm)] px-2 outline-none data-[highlighted]:bg-[var(--accent-soft)] ${
                                        activeAssignment?.kind === "script" &&
                                        activeAssignment.scriptId === script.id
                                          ? "font-semibold text-[var(--accent)]"
                                          : ""
                                      }`}
                                    >
                                      <span className="truncate">
                                        {script.name}
                                      </span>
                                      <span className="font-mono text-[0.625rem] uppercase text-[var(--text-muted)]">
                                        {script.language}
                                      </span>
                                    </DropdownMenu.Item>
                                  ))}
                                </>
                              )}

                              {onManageDecoders && (
                                <>
                                  <DropdownMenu.Separator className="my-1 h-px bg-[var(--border-subtle)]" />
                                  <DropdownMenu.Item
                                    onSelect={() => onManageDecoders()}
                                    className="flex h-6 cursor-pointer items-center rounded-[var(--radius-sm)] px-2 text-[var(--accent)] outline-none data-[highlighted]:bg-[var(--accent-soft)]"
                                  >
                                    Manage JS/TS Scripts…
                                  </DropdownMenu.Item>
                                </>
                              )}
                            </DropdownMenu.Content>
                          </DropdownMenu.Portal>
                        </DropdownMenu.Root>
                      );
                    })()}

                    <div
                      role="separator"
                      aria-orientation="vertical"
                      aria-label={`Resize column ${colMeta.name}`}
                      onPointerDown={header.getResizeHandler()}
                      className={`absolute top-0 right-0 bottom-0 w-1 cursor-col-resize hover:bg-[var(--accent)] ${
                        header.column.getIsResizing() ? "bg-[var(--accent)]" : ""
                      }`}
                    />
                  </th>
                );
              })}

              {rightPadding > 0 && (
                <th
                  aria-hidden="true"
                  style={{ width: `${rightPadding}px` }}
                  className="shrink-0"
                />
              )}
            </tr>
          </thead>
          </TooltipProvider>

          {/* Staged new insert rows */}
          {staging && stagedLookups.inserts.length > 0 && (
            <tbody
              data-testid="staged-insert-rows"
              style={{ width: `${totalTableWidth}px` }}
              className="block border-b border-[var(--status-success)] bg-[var(--status-success-soft)]"
            >
              {stagedLookups.inserts.map((entry) => {
                if (entry.operation.kind !== "sql_insert") return null;
                const valMap = new Map(
                  entry.operation.values.map((kv) => [kv.column, kv.value]),
                );
                return (
                  <tr
                    key={entry.id}
                    data-staged-state="insert"
                    style={{ height: `${ROW_HEIGHT}px`, width: `${totalTableWidth}px` }}
                    className="flex border-b border-[var(--border-subtle)]"
                  >
                    <td
                      style={{ width: `${ROW_GUTTER_WIDTH}px` }}
                      className="flex h-full shrink-0 items-center justify-between border-r border-[var(--border-subtle)] px-1.5 text-[0.6875rem] font-medium text-[var(--status-success)]"
                    >
                      <span>+</span>
                      <button
                        type="button"
                        aria-label="Discard staged row"
                        onClick={() => staging.onDiscardEntry(entry.id)}
                        className="inline-flex h-4 w-4 items-center justify-center rounded hover:bg-[var(--bg-surface)] cursor-pointer"
                      >
                        <X className="h-3 w-3" />
                      </button>
                    </td>

                    {leftPadding > 0 && (
                      <td
                        aria-hidden="true"
                        style={{ width: `${leftPadding}px` }}
                        className="shrink-0"
                      />
                    )}

                    {virtualCols.map((vCol) => {
                      const colMeta = result.columns[vCol.index];
                      if (!colMeta) return null;
                      const currentVal = valMap.get(colMeta.name) ?? {
                        kind: "null" as const,
                      };
                      const targetKind = inferTargetKindFromSqlType(
                        colMeta.data_type,
                      );
                      return (
                        <td
                          key={`${entry.id}_${colMeta.name}`}
                          style={{ width: `${vCol.size}px` }}
                          className="flex h-full shrink-0 items-center border-r border-[var(--border-subtle)] px-1.5"
                        >
                          <input
                            aria-label={`New row ${colMeta.name}`}
                            value={
                              currentVal.kind === "null"
                                ? ""
                                : formatCellValue(currentVal)
                            }
                            placeholder="NULL"
                            onChange={(e) => {
                              const raw = e.target.value;
                              if (raw === "" && colMeta.nullable) {
                                staging.onUpdateStagedInsertCell?.(
                                  entry.id,
                                  colMeta.name,
                                  { kind: "null" },
                                );
                                return;
                              }
                              const parsed = parseEditedCellInput(
                                raw,
                                targetKind,
                              );
                              if (parsed.ok) {
                                staging.onUpdateStagedInsertCell?.(
                                  entry.id,
                                  colMeta.name,
                                  parsed.value,
                                );
                              } else {
                                staging.onUpdateStagedInsertCell?.(
                                  entry.id,
                                  colMeta.name,
                                  { kind: "string", value: raw },
                                );
                              }
                            }}
                            className="h-5 w-full rounded border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-1.5 font-mono text-[0.6875rem] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent)] focus:outline-none"
                          />
                        </td>
                      );
                    })}

                    {rightPadding > 0 && (
                      <td
                        aria-hidden="true"
                        style={{ width: `${rightPadding}px` }}
                        className="shrink-0"
                      />
                    )}
                  </tr>
                );
              })}
            </tbody>
          )}

          <tbody
            style={{
              height: `${rowVirtualizer.getTotalSize()}px`,
              width: `${totalTableWidth}px`,
            }}
            className="relative block"
          >
            {virtualRows.map((vRow) => {
              const row = tableRows[vRow.index];
              if (!row) return null;

              const rowSelected =
                selectionBounds !== null &&
                vRow.index >= selectionBounds.minRow &&
                vRow.index <= selectionBounds.maxRow;

              const rowPk = staging
                ? extractRowPrimaryKey(
                    row.original,
                    result.columns,
                    staging.primaryKeyColumns,
                  )
                : null;
              const rowKey = rowPk ? buildRowKey(rowPk) : null;
              const isRowDeleted =
                rowKey !== null && stagedLookups.deletes.has(rowKey);

              return (
                <tr
                  key={row.id}
                  data-index={vRow.index}
                  data-staged-state={isRowDeleted ? "deleted" : undefined}
                  style={{
                    height: `${vRow.size}px`,
                    width: `${totalTableWidth}px`,
                    transform: `translateY(${vRow.start}px)`,
                  }}
                  className={`absolute top-0 left-0 flex border-b border-[var(--border-subtle)] ${
                    isRowDeleted
                      ? "bg-[var(--status-danger-soft)] line-through opacity-80"
                      : rowSelected
                        ? "bg-[var(--bg-elevated)]"
                        : "hover:bg-[var(--bg-elevated)]"
                  }`}
                >
                  <td
                    onClick={(ev) => handleRowGutterClick(vRow.index, ev)}
                    style={{ width: `${ROW_GUTTER_WIDTH}px` }}
                    className="tabular-nums flex h-full shrink-0 cursor-pointer items-center justify-end border-r border-[var(--border-subtle)] bg-[var(--bg-base)] px-2 text-[0.6875rem] text-[var(--text-muted)] select-none"
                  >
                    {vRow.index + 1}
                  </td>

                  {leftPadding > 0 && (
                    <td
                      aria-hidden="true"
                      style={{ width: `${leftPadding}px` }}
                      className="shrink-0"
                    />
                  )}

                  {virtualCols.map((vCol) => {
                    const colMeta = result.columns[vCol.index];
                    if (!colMeta) return null;
                    const originalCell =
                      row.original[vCol.index] ?? ({ kind: "null" } as const);
                    const stagedUpdate = rowKey
                      ? stagedLookups.updates.get(`${rowKey}::${colMeta.name}`)
                      : undefined;
                    const cell =
                      stagedUpdate && stagedUpdate.operation.kind === "sql_update"
                        ? stagedUpdate.operation.new_value
                        : originalCell;

                    const isModified = Boolean(stagedUpdate);
                    const activeDecoder = columnDecoders?.[colMeta.name];
                    const decodedResult =
                      activeDecoder && activeDecoder.kind !== "none"
                        ? decodeCellValue(
                            cell,
                            activeDecoder,
                            decoderScripts,
                            colMeta.name,
                            activeDecoder.kind === "script"
                              ? Object.fromEntries(
                                  result.columns.map((c, idx) => [
                                    c.name,
                                    cellToPlainJsValue(
                                      row.original[idx] ?? { kind: "null" },
                                    ),
                                  ]),
                                )
                              : {},
                          )
                        : null;
                    const numeric = !decodedResult && isNumericCell(cell);
                    const truncatable = decodedResult
                      ? decodedResult.decoded.length > LONG_TEXT_THRESHOLD
                      : isTruncatableCell(cell);
                    const isActive =
                      activeCell?.row === vRow.index &&
                      activeCell?.col === vCol.index;
                    const isEditingThis =
                      editingCell?.rowIndex === vRow.index &&
                      editingCell?.colIndex === vCol.index;
                    const inSelection =
                      selectionBounds !== null &&
                      vRow.index >= selectionBounds.minRow &&
                      vRow.index <= selectionBounds.maxRow &&
                      vCol.index >= selectionBounds.minCol &&
                      vCol.index <= selectionBounds.maxCol;

                    return (
                      <td
                        key={`${row.id}_col_${vCol.index}`}
                        data-row-index={vRow.index}
                        data-col-index={vCol.index}
                        data-staged-state={
                          isRowDeleted
                            ? "deleted"
                            : isModified
                              ? "modified"
                              : undefined
                        }
                        style={{ width: `${vCol.size}px` }}
                        onClick={(ev) => {
                          if (isEditingThis) return;
                          selectCoord(
                            { row: vRow.index, col: vCol.index },
                            ev.shiftKey,
                          );
                          scrollContainerRef.current?.focus();
                        }}
                        onDoubleClick={() => {
                          if (staging?.editable) {
                            beginInlineEdit(vRow.index, vCol.index);
                          } else {
                            onInspectCell?.({
                              rowIndex: vRow.index,
                              colIndex: vCol.index,
                              column: colMeta,
                              value: cell,
                            });
                          }
                        }}
                        onContextMenu={(ev) => {
                          ev.preventDefault();
                          if (!inSelection) {
                            selectCoord(
                              { row: vRow.index, col: vCol.index },
                              false,
                            );
                          }
                          setContextMenu({
                            x: ev.clientX,
                            y: ev.clientY,
                            row: vRow.index,
                            col: vCol.index,
                          });
                        }}
                        className={`relative flex h-full min-w-0 shrink-0 cursor-default items-center gap-1 overflow-hidden border-r border-[var(--border-subtle)] px-2 ${
                          numeric ? "tabular-nums justify-end text-right" : ""
                        } ${
                          isRowDeleted
                            ? "text-[var(--status-danger)]"
                            : isModified
                              ? "bg-[var(--status-warning-soft)] outline outline-1 -outline-offset-2 outline-[var(--status-warning)]"
                              : isActive
                                ? "bg-[var(--accent-soft)] outline outline-1 -outline-offset-2 outline-[var(--accent)]"
                                : inSelection
                                  ? "bg-[var(--accent-soft)]"
                                  : ""
                        } ${
                          cell.kind === "null"
                            ? "text-[var(--text-muted)]"
                            : "text-[var(--text-primary)]"
                        }`}
                      >
                        {isEditingThis && editingCell ? (
                          <div
                            onClick={(e) => e.stopPropagation()}
                            className="flex min-w-0 flex-1 items-center gap-1"
                          >
                            {editingCell.targetKind === "bool" ? (
                              <div className="flex flex-1 items-center gap-1">
                                <button
                                  type="button"
                                  onClick={() =>
                                    commitInlineEdit({
                                      kind: "bool",
                                      value: true,
                                    })
                                  }
                                  className="rounded border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-1.5 text-[0.625rem] text-[var(--status-success)] hover:border-[var(--accent)] cursor-pointer"
                                >
                                  true
                                </button>
                                <button
                                  type="button"
                                  onClick={() =>
                                    commitInlineEdit({
                                      kind: "bool",
                                      value: false,
                                    })
                                  }
                                  className="rounded border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-1.5 text-[0.625rem] text-[var(--text-secondary)] hover:border-[var(--accent)] cursor-pointer"
                                >
                                  false
                                </button>
                                {colMeta.nullable && (
                                  <button
                                    type="button"
                                    onClick={() =>
                                      commitInlineEdit({ kind: "null" })
                                    }
                                    className="rounded border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-1 text-[0.625rem] text-[var(--text-muted)] hover:border-[var(--accent)] cursor-pointer"
                                  >
                                    NULL
                                  </button>
                                )}
                              </div>
                            ) : (
                              <>
                                <input
                                  autoFocus
                                  data-testid="inline-cell-editor"
                                  aria-label={`Edit ${colMeta.name} row ${vRow.index + 1}`}
                                  aria-invalid={editError ? "true" : "false"}
                                  aria-describedby={
                                    editError ? editErrorId : undefined
                                  }
                                  value={editingCell.draft}
                                  onChange={(e) => {
                                    setEditingCell({
                                      ...editingCell,
                                      draft: e.target.value,
                                    });
                                    if (editError) setEditError(null);
                                  }}
                                  onKeyDown={(ev) => {
                                    if (ev.key === "Enter" && !ev.shiftKey) {
                                      ev.preventDefault();
                                      if (
                                        ev.nativeEvent.isComposing ||
                                        ev.nativeEvent.keyCode === 229
                                      ) {
                                        return;
                                      }
                                      commitInlineEdit();
                                    } else if (ev.key === "Escape") {
                                      ev.preventDefault();
                                      ev.stopPropagation();
                                      setEditingCell(null);
                                      setEditError(null);
                                      scrollContainerRef.current?.focus();
                                    }
                                  }}
                                  className={`h-5 min-w-0 flex-1 rounded border bg-[var(--bg-surface)] px-1 font-mono text-[0.6875rem] text-[var(--text-primary)] focus:outline-none ${
                                    editError
                                      ? "border-[var(--status-danger)]"
                                      : "border-[var(--accent)]"
                                  }`}
                                />
                                {colMeta.nullable && (
                                  <button
                                    type="button"
                                    aria-label="Set NULL"
                                    onClick={() =>
                                      commitInlineEdit({ kind: "null" })
                                    }
                                    className="shrink-0 rounded border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-1 text-[0.625rem] text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer"
                                  >
                                    NULL
                                  </button>
                                )}
                              </>
                            )}
                          </div>
                        ) : (
                          <>
                            <div className="min-w-0 flex-1 overflow-hidden text-ellipsis whitespace-nowrap">
                              {decodedResult ? (
                                decodedResult.ok ? (
                                  <span
                                    data-decoded-cell={colMeta.name}
                                    className="font-mono-code text-[0.75rem] text-[var(--accent)]"
                                  >
                                    {decodedResult.decoded}
                                  </span>
                                ) : (
                                  <span className="font-mono-code text-[0.6875rem] text-[var(--status-danger)]">
                                    [decode error: {decodedResult.error}]
                                  </span>
                                )
                              ) : (
                                <CellDisplay cell={cell} />
                              )}
                            </div>
                            {truncatable && (
                              <span
                                aria-hidden="true"
                                className="h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--accent)] opacity-70"
                              />
                            )}
                          </>
                        )}
                      </td>
                    );
                  })}

                  {rightPadding > 0 && (
                    <td
                      aria-hidden="true"
                      style={{ width: `${rightPadding}px` }}
                      className="shrink-0"
                    />
                  )}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      {editError && (
        <div
          id={editErrorId}
          data-testid="inline-edit-error"
          className="border-t border-[var(--status-danger)] bg-[var(--status-danger-soft)] px-3 py-1 text-xs text-[var(--status-danger)]"
        >
          {editError}
        </div>
      )}

      {contextMenu && targetContextCell && (
        <div
          role="menu"
          aria-label="Cell actions"
          onPointerDown={(e) => e.stopPropagation()}
          style={{
            left: `${Math.min(contextMenu.x, Math.max(16, window.innerWidth - 220))}px`,
            top: `${Math.min(contextMenu.y, Math.max(16, window.innerHeight - 280))}px`,
          }}
          className="fixed z-50 w-52 rounded-[var(--radius-md)] border border-[var(--border-strong)] bg-[var(--bg-elevated)] p-1 shadow-xl"
        >
          {staging?.editable && (
            <>
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  beginInlineEdit(contextMenu.row, contextMenu.col);
                  setContextMenu(null);
                }}
                className="flex h-7 w-full items-center gap-2 rounded-[var(--radius-sm)] px-2 text-left text-xs text-[var(--text-primary)] hover:bg-[var(--accent-soft)] cursor-pointer"
              >
                <Pencil className="h-3.5 w-3.5 text-[var(--status-warning)]" />
                Edit Cell
              </button>
              {targetContextCell.column.nullable && contextRowPk && (
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    staging.onStageCellUpdate({
                      table: staging.tableName,
                      primaryKey: contextRowPk,
                      column: targetContextCell.column.name,
                      oldValue: targetContextCell.value,
                      newValue: { kind: "null" },
                      rowIndex: targetContextCell.rowIndex,
                    });
                    setContextMenu(null);
                  }}
                  className="flex h-7 w-full items-center gap-2 rounded-[var(--radius-sm)] px-2 text-left text-xs text-[var(--text-primary)] hover:bg-[var(--accent-soft)] cursor-pointer"
                >
                  Set NULL
                </button>
              )}
              {contextModifiedEntry && (
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    staging.onDiscardEntry(contextModifiedEntry.id);
                    setContextMenu(null);
                  }}
                  className="flex h-7 w-full items-center gap-2 rounded-[var(--radius-sm)] px-2 text-left text-xs text-[var(--text-primary)] hover:bg-[var(--accent-soft)] cursor-pointer"
                >
                  <RotateCcw className="h-3.5 w-3.5 text-[var(--text-muted)]" />
                  Revert Cell
                </button>
              )}
              {contextRowPk && (
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    staging.onStageRowDelete({
                      table: staging.tableName,
                      primaryKey: contextRowPk,
                      rowIndex: targetContextCell.rowIndex,
                    });
                    setContextMenu(null);
                  }}
                  className="flex h-7 w-full items-center gap-2 rounded-[var(--radius-sm)] px-2 text-left text-xs text-[var(--status-danger)] hover:bg-[var(--status-danger-soft)] cursor-pointer"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                  {contextIsDeleted ? "Undo Row Delete" : "Stage Row Delete"}
                </button>
              )}
              <div className="my-1 h-px bg-[var(--border-subtle)]" />
            </>
          )}

          <button
            type="button"
            role="menuitem"
            onClick={() => {
              onInspectCell?.(targetContextCell);
              setContextMenu(null);
            }}
            className="flex h-7 w-full items-center gap-2 rounded-[var(--radius-sm)] px-2 text-left text-xs text-[var(--text-primary)] hover:bg-[var(--accent-soft)] cursor-pointer"
          >
            <Eye className="h-3.5 w-3.5 text-[var(--accent)]" />
            Inspect Cell
          </button>
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              void emitCopy(
                "Raw",
                formatCellForClipboard(targetContextCell.value),
              );
              setContextMenu(null);
            }}
            className="flex h-7 w-full items-center gap-2 rounded-[var(--radius-sm)] px-2 text-left text-xs text-[var(--text-primary)] hover:bg-[var(--accent-soft)] cursor-pointer"
          >
            <Copy className="h-3.5 w-3.5 text-[var(--text-muted)]" />
            Copy Cell (Raw)
          </button>
          <div className="my-1 h-px bg-[var(--border-subtle)]" />
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              const { cols, rows } = getSelectionSlice();
              void emitCopy("CSV", serializeRowsAsCsv(cols, rows));
              setContextMenu(null);
            }}
            className="flex h-7 w-full items-center gap-2 rounded-[var(--radius-sm)] px-2 text-left text-xs text-[var(--text-primary)] hover:bg-[var(--accent-soft)] cursor-pointer"
          >
            Copy Selection as CSV
          </button>
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              const { cols, rows } = getSelectionSlice();
              void emitCopy("JSON", serializeRowsAsJson(cols, rows));
              setContextMenu(null);
            }}
            className="flex h-7 w-full items-center gap-2 rounded-[var(--radius-sm)] px-2 text-left text-xs text-[var(--text-primary)] hover:bg-[var(--accent-soft)] cursor-pointer"
          >
            Copy Selection as JSON
          </button>
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              const { cols, rows } = getSelectionSlice();
              void emitCopy("Markdown", serializeRowsAsMarkdown(cols, rows));
              setContextMenu(null);
            }}
            className="flex h-7 w-full items-center gap-2 rounded-[var(--radius-sm)] px-2 text-left text-xs text-[var(--text-primary)] hover:bg-[var(--accent-soft)] cursor-pointer"
          >
            Copy Selection as Markdown
          </button>
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              const { cols, rows } = getSelectionSlice();
              void emitCopy(
                "SQL INSERT",
                serializeRowsAsSqlInsert(tableName, cols, rows, engine),
              );
              setContextMenu(null);
            }}
            className="flex h-7 w-full items-center gap-2 rounded-[var(--radius-sm)] px-2 text-left text-xs text-[var(--text-primary)] hover:bg-[var(--accent-soft)] cursor-pointer"
          >
            Copy Selection as SQL INSERT
          </button>
        </div>
      )}
    </div>
  );
}
