import {
  observeElementRect as defaultObserveElementRect,
  useVirtualizer,
  type Rect,
  type Virtualizer,
} from "@tanstack/react-virtual";
import {
  Braces,
  Check,
  ChevronDown,
  ChevronRight,
  Copy,
  FileCode2,
  FolderTree,
  Pencil,
  Play,
  Table2,
  Terminal,
  Trash2,
  X,
} from "lucide-react";
import { useId, useMemo, useRef, useState } from "react";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Input";
import { parseEditedCellInput } from "@/lib/cellFormat";
import { copyTextToClipboard } from "@/lib/formatters";
import { buildMongoDocKey, buildRowKey, type StagedEntry, useToastStore } from "@/stores";
import type {
  CellValue,
  QueryResult,
  SortDirection,
} from "@/types";
import { DataGrid, type SelectedCellTarget } from "./DataGrid";
import {
  buildMongoEjsonString,
  buildMongoTreeRows,
  collectAllExpandableTreeKeys,
  extJsonToCellValue,
  flattenMongoResultForTable,
  queryResultToMongoDocs,
} from "./mongoUtils";

export type MongoViewMode = "table" | "tree" | "ejson";

export interface MongoQuickBarProps {
  filter: string;
  projection: string;
  sort: string;
  limit: number;
  onApply: (next: {
    filter: string;
    projection: string;
    sort: string;
    limit: number;
  }) => void;
  onOpenMql?: (mql: string) => void;
}

export interface MongoStagingProps {
  editable: boolean;
  collection: string;
  stagedEntries: StagedEntry[];
  onStageMongoUpdate: (input: {
    collection: string;
    documentId: CellValue;
    fieldPath: string;
    oldValue: CellValue;
    newValue: CellValue;
    rowIndex?: number;
  }) => void;
  onStageMongoDelete: (input: {
    collection: string;
    documentId: CellValue;
    rowIndex?: number;
  }) => void;
  onDiscardEntry: (entryId: string) => void;
}

export interface MongoViewerProps {
  result: QueryResult;
  collectionName: string;
  sortColumn?: string | null;
  sortDirection?: SortDirection | null;
  onSort?: (columnName: string) => void;
  selectedCell: SelectedCellTarget | null;
  onSelectCell: (target: SelectedCellTarget) => void;
  onInspectCell: (target: SelectedCellTarget) => void;
  quickBar?: MongoQuickBarProps;
  mongoStaging?: MongoStagingProps;
}

const TREE_ROW_HEIGHT = 26;
const FALLBACK_TREE_VIEWPORT: Rect = { width: 1000, height: 420 };

function observeTreeViewportRect<
  TScrollElement extends Element,
  TItemElement extends Element,
>(
  instance: Virtualizer<TScrollElement, TItemElement>,
  cb: (rect: Rect) => void,
) {
  return defaultObserveElementRect(instance, (rect) => {
    cb(rect.width === 0 && rect.height === 0 ? FALLBACK_TREE_VIEWPORT : rect);
  });
}

function colorForKind(kindLabel: string): string {
  switch (kindLabel) {
    case "object_id":
      return "text-[var(--engine-mongo)]";
    case "temporal":
      return "text-[var(--status-info)]";
    case "int64":
    case "float64":
    case "decimal":
      return "text-[var(--status-warning)]";
    case "string":
    case "uuid":
      return "text-[var(--status-success)]";
    case "bool":
      return "text-[var(--status-alt)]";
    case "null":
      return "text-[var(--text-muted)] italic";
    default:
      return "text-[var(--text-secondary)]";
  }
}

export function MongoViewer({
  result,
  collectionName,
  sortColumn = null,
  sortDirection = null,
  onSort,
  selectedCell,
  onSelectCell,
  onInspectCell,
  quickBar,
  mongoStaging,
}: MongoViewerProps) {
  const pushToast = useToastStore((s) => s.pushToast);
  const [viewMode, setViewMode] = useState<MongoViewMode>("table");
  const [expandedKeys, setExpandedKeys] = useState<Set<string>>(
    () => new Set(["doc-0"]),
  );
  const [editingTreeRow, setEditingTreeRow] = useState<{
    key: string;
    docId: CellValue;
    rowIndex: number;
    fieldPath: string;
    oldValue: CellValue;
    draft: string;
  } | null>(null);

  const [qbFilter, setQbFilter] = useState(quickBar?.filter ?? "{}");
  const [qbProjection, setQbProjection] = useState(quickBar?.projection ?? "");
  const [qbSort, setQbSort] = useState(quickBar?.sort ?? "");
  const [qbLimit, setQbLimit] = useState(String(quickBar?.limit ?? 100));

  const tabRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const treeContainerRef = useRef<HTMLDivElement>(null);
  const tabIdPrefix = useId();

  const docs = useMemo(() => queryResultToMongoDocs(result), [result]);
  const flattenedResult = useMemo(
    () => flattenMongoResultForTable(result),
    [result],
  );
  const treeRows = useMemo(
    () => buildMongoTreeRows(docs, expandedKeys),
    [docs, expandedKeys],
  );
  const rawEjson = useMemo(() => buildMongoEjsonString(result, true), [result]);

  const treeVirtualizer = useVirtualizer({
    count: treeRows.length,
    getScrollElement: () => treeContainerRef.current,
    estimateSize: () => TREE_ROW_HEIGHT,
    observeElementRect: observeTreeViewportRect,
    overscan: 10,
  });

  // Adapt Mongo staging operations into virtual DataGrid StagedEntry rows for Table mode
  const adaptedGridStaging = useMemo(() => {
    if (!mongoStaging) return undefined;
    const adaptedEntries: StagedEntry[] = [];
    for (const entry of mongoStaging.stagedEntries) {
      if (entry.operation.kind === "mongo_delete") {
        const pk = [{ column: "_id", value: entry.operation.document_id }];
        adaptedEntries.push({
          ...entry,
          rowKey: buildRowKey(pk),
          operation: {
            kind: "sql_delete",
            table: entry.operation.collection,
            primary_key: pk,
          },
        });
      } else if (entry.operation.kind === "mongo_update") {
        const pk = [{ column: "_id", value: entry.operation.document_id }];
        const rowKey = buildRowKey(pk);
        try {
          const patch = JSON.parse(entry.operation.patch_ejson) as Record<
            string,
            unknown
          >;
          for (const [fieldPath, val] of Object.entries(patch)) {
            adaptedEntries.push({
              id: entry.id,
              tabId: entry.tabId,
              kind: "update",
              rowKey,
              rowIndex: entry.rowIndex,
              column: fieldPath,
              operation: {
                kind: "sql_update",
                table: entry.operation.collection,
                primary_key: pk,
                column: fieldPath,
                old_value:
                  entry.originalFieldValues?.[fieldPath] ?? { kind: "null" },
                new_value: extJsonToCellValue(val),
              },
            });
          }
        } catch {
          // ignore malformed patch in mock preview
        }
      }
    }

    return {
      editable: mongoStaging.editable,
      lockReason: null,
      tableName: mongoStaging.collection,
      primaryKeyColumns: ["_id"],
      stagedEntries: adaptedEntries,
      onStageCellUpdate: (input: {
        table: string;
        primaryKey: Array<{ column: string; value: CellValue }>;
        column: string;
        oldValue: CellValue;
        newValue: CellValue;
        rowIndex: number;
      }) => {
        const docId = input.primaryKey.find((pk) => pk.column === "_id")?.value;
        if (!docId || docId.kind === "null") return;
        mongoStaging.onStageMongoUpdate({
          collection: mongoStaging.collection,
          documentId: docId,
          fieldPath: input.column,
          oldValue: input.oldValue,
          newValue: input.newValue,
          rowIndex: input.rowIndex,
        });
      },
      onStageRowDelete: (input: {
        table: string;
        primaryKey: Array<{ column: string; value: CellValue }>;
        rowIndex: number;
      }) => {
        const docId = input.primaryKey.find((pk) => pk.column === "_id")?.value;
        if (!docId || docId.kind === "null") return;
        mongoStaging.onStageMongoDelete({
          collection: mongoStaging.collection,
          documentId: docId,
          rowIndex: input.rowIndex,
        });
      },
      onDiscardEntry: mongoStaging.onDiscardEntry,
    };
  }, [mongoStaging]);

  const stagedDeleteKeys = useMemo(() => {
    const keys = new Set<string>();
    for (const entry of mongoStaging?.stagedEntries ?? []) {
      if (entry.operation.kind === "mongo_delete") {
        keys.add(
          buildMongoDocKey(entry.operation.collection, entry.operation.document_id),
        );
      }
    }
    return keys;
  }, [mongoStaging?.stagedEntries]);

  const modes: Array<{ id: MongoViewMode; label: string; icon: typeof Table2 }> = [
    { id: "table", label: "Table", icon: Table2 },
    { id: "tree", label: "JSON Tree", icon: FolderTree },
    { id: "ejson", label: "Raw EJSON", icon: FileCode2 },
  ];

  const handleTabKeyDown = (
    idx: number,
    e: React.KeyboardEvent<HTMLButtonElement>,
  ) => {
    let nextIdx: number | null = null;
    if (e.key === "ArrowRight") {
      nextIdx = (idx + 1) % modes.length;
    } else if (e.key === "ArrowLeft") {
      nextIdx = (idx - 1 + modes.length) % modes.length;
    } else if (e.key === "Home") {
      nextIdx = 0;
    } else if (e.key === "End") {
      nextIdx = modes.length - 1;
    }
    if (nextIdx !== null) {
      e.preventDefault();
      const nextMode = modes[nextIdx];
      if (nextMode) {
        setViewMode(nextMode.id);
        tabRefs.current[nextIdx]?.focus();
      }
    }
  };

  const toggleNode = (key: string) => {
    setExpandedKeys((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const copyPayload = async (label: string, text: string) => {
    const ok = await copyTextToClipboard(text);
    pushToast({
      variant: ok ? "success" : "info",
      title: ok ? `Copied ${label}` : `Prepared ${label}`,
      description: `${text.length.toLocaleString()} chars`,
    });
  };

  const commitTreeEdit = () => {
    if (!editingTreeRow || !mongoStaging) return;
    const parsed = parseEditedCellInput(
      editingTreeRow.draft,
      editingTreeRow.oldValue.kind,
    );
    const nextVal: CellValue = parsed.ok
      ? parsed.value
      : { kind: "string", value: editingTreeRow.draft };
    mongoStaging.onStageMongoUpdate({
      collection: mongoStaging.collection,
      documentId: editingTreeRow.docId,
      fieldPath: editingTreeRow.fieldPath,
      oldValue: editingTreeRow.oldValue,
      newValue: nextVal,
      rowIndex: editingTreeRow.rowIndex,
    });
    setEditingTreeRow(null);
  };

  const activeTabButtonId = `${tabIdPrefix}-tab-${viewMode}`;

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-[var(--bg-surface)]">
      {/* Collection Explorer Quick Bar (Filter / Projection / Sort / Limit) */}
      {quickBar && (
        <form
          data-testid="mongo-quick-bar"
          onSubmit={(e) => {
            e.preventDefault();
            quickBar.onApply({
              filter: qbFilter,
              projection: qbProjection,
              sort: qbSort,
              limit: Math.max(1, Number(qbLimit) || 100),
            });
          }}
          className="flex flex-wrap items-center gap-1.5 border-b border-[var(--border-subtle)] bg-[var(--bg-base)] px-3 py-1.5 text-xs"
        >
          <label className="flex min-w-44 flex-1 items-center gap-1">
            <span className="text-[0.6875rem] font-medium text-[var(--text-secondary)]">
              Filter
            </span>
            <Input
              aria-label="MongoDB Filter"
              value={qbFilter}
              onChange={(e) => setQbFilter(e.target.value)}
              placeholder="{ status: 'active' }"
              className="h-6 font-mono text-[0.6875rem]"
            />
          </label>
          <label className="flex min-w-32 items-center gap-1">
            <span className="text-[0.6875rem] font-medium text-[var(--text-secondary)]">
              Projection
            </span>
            <Input
              aria-label="MongoDB Projection"
              value={qbProjection}
              onChange={(e) => setQbProjection(e.target.value)}
              placeholder="{ _id: 1 }"
              className="h-6 w-28 font-mono text-[0.6875rem]"
            />
          </label>
          <label className="flex min-w-28 items-center gap-1">
            <span className="text-[0.6875rem] font-medium text-[var(--text-secondary)]">
              Sort
            </span>
            <Input
              aria-label="MongoDB Sort"
              value={qbSort}
              onChange={(e) => setQbSort(e.target.value)}
              placeholder="{ _id: -1 }"
              className="h-6 w-24 font-mono text-[0.6875rem]"
            />
          </label>
          <label className="flex items-center gap-1">
            <span className="text-[0.6875rem] font-medium text-[var(--text-secondary)]">
              Limit
            </span>
            <Input
              aria-label="MongoDB Limit"
              type="number"
              min={1}
              max={10000}
              value={qbLimit}
              onChange={(e) => setQbLimit(e.target.value)}
              className="h-6 w-16 tabular-nums font-mono text-[0.6875rem]"
            />
          </label>
          <Button type="submit" variant="primary" size="xs">
            <Play className="h-3 w-3" />
            Find
          </Button>
          {quickBar.onOpenMql && (
            <Button
              type="button"
              variant="ghost"
              size="xs"
              onClick={() =>
                quickBar.onOpenMql?.(
                  `${collectionName}.find(${qbFilter || "{}"}${qbProjection.trim() ? `, ${qbProjection.trim()}` : ""})${qbSort.trim() ? `.sort(${qbSort.trim()})` : ""}.limit(${Math.max(1, Number(qbLimit) || 100)})`,
                )
              }
            >
              <Terminal className="h-3 w-3" />
              MQL
            </Button>
          )}
        </form>
      )}

      {/* View Mode Switcher Bar */}
      <div className="flex h-8 shrink-0 items-center justify-between border-b border-[var(--border-subtle)] bg-[var(--bg-base)] px-3 text-xs">
        <div
          role="tablist"
          aria-label="MongoDB result view"
          className="flex h-full items-center gap-1"
        >
          {modes.map((mode, idx) => {
            const Icon = mode.icon;
            const selected = viewMode === mode.id;
            return (
              <button
                key={mode.id}
                ref={(el) => {
                  tabRefs.current[idx] = el;
                }}
                id={`${tabIdPrefix}-tab-${mode.id}`}
                type="button"
                role="tab"
                aria-selected={selected}
                tabIndex={selected ? 0 : -1}
                onKeyDown={(e) => handleTabKeyDown(idx, e)}
                onClick={() => setViewMode(mode.id)}
                className={`rift-view-tab flex h-full items-center gap-1.5 px-2.5 text-xs whitespace-nowrap cursor-pointer ${
                  selected
                    ? "text-[var(--accent)]"
                    : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                }`}
              >
                <Icon className="h-3 w-3" />
                <span>{mode.label}</span>
              </button>
            );
          })}
        </div>

        <div className="flex items-center gap-1.5">
          {viewMode === "tree" && (
            <>
              <Button
                type="button"
                variant="ghost"
                size="xs"
                onClick={() =>
                  setExpandedKeys(collectAllExpandableTreeKeys(docs))
                }
              >
                Expand All
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="xs"
                onClick={() => setExpandedKeys(new Set())}
              >
                Collapse All
              </Button>
            </>
          )}
          {viewMode === "ejson" && (
            <Button
              type="button"
              variant="ghost"
              size="xs"
              onClick={() => void copyPayload("EJSON", rawEjson)}
            >
              <Copy className="h-3 w-3" />
              Copy EJSON
            </Button>
          )}
        </div>
      </div>

      {/* Tabpanel Content */}
      <div
        role="tabpanel"
        aria-labelledby={activeTabButtonId}
        tabIndex={0}
        className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden"
      >
        {viewMode === "table" && (
          <DataGrid
            result={flattenedResult}
            engine="mongo"
            tableName={collectionName}
            sortColumn={sortColumn}
            sortDirection={sortDirection}
            onSort={onSort}
            selectedCell={selectedCell}
            onSelectCell={onSelectCell}
            onInspectCell={onInspectCell}
            staging={adaptedGridStaging}
          />
        )}

        {viewMode === "tree" && (
          <div
            ref={treeContainerRef}
            data-testid="mongo-json-tree"
            className="min-h-0 flex-1 overflow-auto bg-[var(--bg-surface)] p-2 font-mono text-xs"
          >
            <div
              style={{ height: `${treeVirtualizer.getTotalSize()}px` }}
              className="relative w-full"
            >
              {treeVirtualizer.getVirtualItems().map((vRow) => {
                const item = treeRows[vRow.index];
                if (!item) return null;
                const isDeleted =
                  item.docId !== null &&
                  mongoStaging &&
                  stagedDeleteKeys.has(
                    buildMongoDocKey(mongoStaging.collection, item.docId),
                  );
                const isEditingThis = editingTreeRow?.key === item.key;

                return (
                  <div
                    key={item.key}
                    data-testid={`tree-row-${item.key}`}
                    style={{
                      height: `${vRow.size}px`,
                      transform: `translateY(${vRow.start}px)`,
                      paddingLeft: `${item.depth * 16 + 4}px`,
                    }}
                    className={`group absolute top-0 left-0 right-0 flex items-center gap-1.5 rounded-[var(--radius-sm)] pr-2 hover:bg-[var(--bg-elevated)] ${
                      isDeleted
                        ? "bg-[var(--status-danger-soft)] line-through opacity-75"
                        : ""
                    }`}
                  >
                    {item.expandable ? (
                      <button
                        type="button"
                        aria-label={`${item.expanded ? "Collapse" : "Expand"} ${item.label}`}
                        onClick={() => toggleNode(item.key)}
                        className="inline-flex h-4 w-4 shrink-0 items-center justify-center rounded text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer"
                      >
                        {item.expanded ? (
                          <ChevronDown className="h-3 w-3" />
                        ) : (
                          <ChevronRight className="h-3 w-3" />
                        )}
                      </button>
                    ) : (
                      <span className="w-4 shrink-0" />
                    )}

                    <span className="shrink-0 font-medium text-[var(--text-primary)]">
                      {item.label}:
                    </span>

                    {isEditingThis ? (
                      <div className="flex flex-1 items-center gap-1">
                        <input
                          autoFocus
                          aria-label={`Edit ${item.fieldPath}`}
                          value={editingTreeRow.draft}
                          onChange={(e) =>
                            setEditingTreeRow({
                              ...editingTreeRow,
                              draft: e.target.value,
                            })
                          }
                          onKeyDown={(e) => {
                            if (e.key === "Enter") {
                              e.preventDefault();
                              commitTreeEdit();
                            } else if (e.key === "Escape") {
                              e.preventDefault();
                              setEditingTreeRow(null);
                            }
                          }}
                          className="h-5 flex-1 rounded border border-[var(--accent)] bg-[var(--bg-base)] px-1.5 font-mono text-[0.6875rem] text-[var(--text-primary)] focus:outline-none"
                        />
                        <button
                          type="button"
                          aria-label="Apply field edit"
                          onClick={commitTreeEdit}
                          className="inline-flex h-5 w-5 items-center justify-center rounded text-[var(--status-success)] hover:bg-[var(--bg-base)] cursor-pointer"
                        >
                          <Check className="h-3 w-3" />
                        </button>
                        <button
                          type="button"
                          aria-label="Cancel field edit"
                          onClick={() => setEditingTreeRow(null)}
                          className="inline-flex h-5 w-5 items-center justify-center rounded text-[var(--text-muted)] hover:bg-[var(--bg-base)] cursor-pointer"
                        >
                          <X className="h-3 w-3" />
                        </button>
                      </div>
                    ) : (
                      <span
                        data-value-kind={item.kindLabel}
                        className={`truncate ${colorForKind(item.kindLabel)}`}
                      >
                        {item.displayValue}
                      </span>
                    )}

                    <div className="ml-auto flex shrink-0 items-center gap-1 opacity-0 group-hover:opacity-100 focus-within:opacity-100">
                      {item.editableScalar &&
                        mongoStaging?.editable &&
                        item.docId &&
                        item.cellValue && (
                          <button
                            type="button"
                            aria-label={`Edit field ${item.fieldPath}`}
                            onClick={() =>
                              setEditingTreeRow({
                                key: item.key,
                                docId: item.docId!,
                                rowIndex: item.rowIndex,
                                fieldPath: item.fieldPath,
                                oldValue: item.cellValue!,
                                draft:
                                  item.cellValue!.kind === "null"
                                    ? ""
                                    : "value" in item.cellValue!
                                      ? String(item.cellValue!.value)
                                      : "",
                              })
                            }
                            className="inline-flex h-5 items-center gap-1 rounded px-1 text-[0.625rem] text-[var(--text-muted)] hover:bg-[var(--bg-base)] hover:text-[var(--accent)] cursor-pointer"
                          >
                            <Pencil className="h-2.5 w-2.5" />
                            Edit
                          </button>
                        )}
                      {item.isDocRoot &&
                        mongoStaging?.editable &&
                        item.docId && (
                          <button
                            type="button"
                            aria-label={`Stage delete document ${item.rowIndex}`}
                            onClick={() =>
                              mongoStaging.onStageMongoDelete({
                                collection: mongoStaging.collection,
                                documentId: item.docId!,
                                rowIndex: item.rowIndex,
                              })
                            }
                            className="inline-flex h-5 items-center gap-1 rounded px-1 text-[0.625rem] text-[var(--text-muted)] hover:bg-[var(--bg-base)] hover:text-[var(--status-danger)] cursor-pointer"
                          >
                            <Trash2 className="h-2.5 w-2.5" />
                            Delete
                          </button>
                        )}
                      <button
                        type="button"
                        aria-label={`Copy path ${item.path}`}
                        onClick={() => void copyPayload("path", item.path)}
                        className="inline-flex h-5 items-center gap-1 rounded px-1 text-[0.625rem] text-[var(--text-muted)] hover:bg-[var(--bg-base)] hover:text-[var(--text-primary)] cursor-pointer"
                      >
                        <Braces className="h-2.5 w-2.5" />
                        Path
                      </button>
                      <button
                        type="button"
                        aria-label={`Copy EJSON ${item.path}`}
                        onClick={() =>
                          void copyPayload("EJSON value", item.ejsonCopyText)
                        }
                        className="inline-flex h-5 items-center gap-1 rounded px-1 text-[0.625rem] text-[var(--text-muted)] hover:bg-[var(--bg-base)] hover:text-[var(--text-primary)] cursor-pointer"
                      >
                        <Copy className="h-2.5 w-2.5" />
                        EJSON
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {viewMode === "ejson" && (
          <pre
            data-testid="mongo-raw-ejson"
            className="min-h-0 flex-1 overflow-auto bg-[var(--bg-surface)] p-3 font-mono text-xs leading-relaxed text-[var(--text-primary)]"
          >
            {rawEjson}
          </pre>
        )}
      </div>
    </div>
  );
}
