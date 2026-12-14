import { create } from "zustand";
import { cellValuesEqual } from "@/lib/cellFormat";
import { useTabsStore } from "@/stores/tabsStore";
import type { CellValue, KeyValuePair, StagingOperation } from "@/types";

export type StagedEntryKind = "update" | "insert" | "delete";

export interface StagedEntry {
  id: string;
  tabId: string;
  kind: StagedEntryKind;
  rowKey: string;
  rowIndex?: number;
  column?: string;
  originalFieldValues?: Record<string, CellValue>;
  operation: StagingOperation;
}

export interface StageCellUpdateInput {
  table: string;
  primaryKey: KeyValuePair[];
  column: string;
  oldValue: CellValue;
  newValue: CellValue;
  rowIndex?: number;
}

export interface StageRowDeleteInput {
  table: string;
  primaryKey: KeyValuePair[];
  rowIndex?: number;
}

export interface StageMongoUpdateInput {
  collection: string;
  documentId: CellValue;
  fieldPath: string;
  oldValue: CellValue;
  newValue: CellValue;
  rowIndex?: number;
}

export interface StageMongoDeleteInput {
  collection: string;
  documentId: CellValue;
  rowIndex?: number;
}

export interface StageRedisCommandInput {
  command: string;
  args: string[];
  db?: number;
  kind?: StagedEntryKind;
  column?: string;
}

interface StagingState {
  entriesByTab: Record<string, StagedEntry[]>;
  drawerOpen: boolean;
  useCtidByTab: Record<string, boolean>;

  stageCellUpdate: (tabId: string, input: StageCellUpdateInput) => void;
  stageRowInsert: (
    tabId: string,
    table: string,
    values: KeyValuePair[],
  ) => string;
  updateStagedInsertCell: (
    tabId: string,
    entryId: string,
    column: string,
    newValue: CellValue,
  ) => void;
  stageRowDelete: (tabId: string, input: StageRowDeleteInput) => void;
  stageMongoUpdate: (tabId: string, input: StageMongoUpdateInput) => void;
  stageMongoInsert: (
    tabId: string,
    collection: string,
    documentEjson: string,
  ) => string;
  stageMongoDelete: (tabId: string, input: StageMongoDeleteInput) => void;
  stageRedisCommand: (tabId: string, input: StageRedisCommandInput) => string;
  discardEntry: (tabId: string, entryId: string) => void;
  discardAll: (tabId: string) => void;
  setDrawerOpen: (open: boolean) => void;
  toggleDrawer: () => void;
  setUseCtid: (tabId: string, enabled: boolean) => void;
  resetStaging: () => void;
}

let stageSeq = 0;

export function buildRowKey(primaryKey: KeyValuePair[]): string {
  return JSON.stringify(
    primaryKey.map((pk) => [pk.column, pk.value]),
  );
}

export function buildMongoDocKey(
  collection: string,
  documentId: CellValue,
): string {
  return JSON.stringify(["mongo", collection, documentId]);
}

function cellValueToEjsonValue(cell: CellValue): unknown {
  switch (cell.kind) {
    case "null":
      return null;
    case "bool":
      return cell.value;
    case "int64": {
      const n = Number(cell.value);
      return Number.isSafeInteger(n) ? n : { $numberLong: cell.value };
    }
    case "float64":
      return cell.value;
    case "decimal":
      return { $numberDecimal: cell.value };
    case "string":
      return cell.value;
    case "object_id":
      return { $oid: cell.value };
    case "uuid":
      return { $uuid: cell.value };
    case "temporal":
      return { $date: cell.value };
    case "json":
      try {
        return JSON.parse(cell.value);
      } catch {
        return cell.value;
      }
    case "array":
      return cell.value.map(cellValueToEjsonValue);
    case "bytes":
      return cell.value.preview;
  }
}

function syncTabStagedCount(tabId: string, count: number): void {
  useTabsStore.getState().setTabExecutionState(tabId, { stagedCount: count });
}

export const useStagingStore = create<StagingState>((set, get) => ({
  entriesByTab: {},
  drawerOpen: false,
  useCtidByTab: {},

  stageCellUpdate: (tabId, input) => {
    const rowKey = buildRowKey(input.primaryKey);
    const current = get().entriesByTab[tabId] ?? [];

    const existingIdx = current.findIndex(
      (e) =>
        e.kind === "update" &&
        e.rowKey === rowKey &&
        e.column === input.column &&
        e.operation.kind === "sql_update",
    );

    let next: StagedEntry[];
    if (existingIdx >= 0) {
      const existing = current[existingIdx]!;
      const originalOld =
        existing.operation.kind === "sql_update"
          ? existing.operation.old_value
          : input.oldValue;

      if (cellValuesEqual(input.newValue, originalOld)) {
        next = current.filter((_, i) => i !== existingIdx);
      } else {
        const updatedOp: StagingOperation = {
          kind: "sql_update",
          table: input.table,
          primary_key: input.primaryKey,
          column: input.column,
          old_value: originalOld,
          new_value: input.newValue,
        };
        next = current.map((e, i) =>
          i === existingIdx ? { ...e, operation: updatedOp } : e,
        );
      }
    } else {
      if (cellValuesEqual(input.newValue, input.oldValue)) {
        return;
      }
      const entry: StagedEntry = {
        id: `stg-${++stageSeq}`,
        tabId,
        kind: "update",
        rowKey,
        rowIndex: input.rowIndex,
        column: input.column,
        operation: {
          kind: "sql_update",
          table: input.table,
          primary_key: input.primaryKey,
          column: input.column,
          old_value: input.oldValue,
          new_value: input.newValue,
        },
      };
      next = [...current, entry];
    }

    set((state) => ({
      entriesByTab: { ...state.entriesByTab, [tabId]: next },
    }));
    syncTabStagedCount(tabId, next.length);
  },

  stageRowInsert: (tabId, table, values) => {
    const id = `stg-${++stageSeq}`;
    const entry: StagedEntry = {
      id,
      tabId,
      kind: "insert",
      rowKey: `insert:${id}`,
      operation: {
        kind: "sql_insert",
        table,
        values,
      },
    };
    const current = get().entriesByTab[tabId] ?? [];
    const next = [...current, entry];
    set((state) => ({
      entriesByTab: { ...state.entriesByTab, [tabId]: next },
    }));
    syncTabStagedCount(tabId, next.length);
    return id;
  },

  updateStagedInsertCell: (tabId, entryId, column, newValue) => {
    const current = get().entriesByTab[tabId] ?? [];
    const next = current.map((e) => {
      if (e.id !== entryId || e.operation.kind !== "sql_insert") {
        return e;
      }
      const hasCol = e.operation.values.some((v) => v.column === column);
      const nextValues = hasCol
        ? e.operation.values.map((v) =>
            v.column === column ? { ...v, value: newValue } : v,
          )
        : [...e.operation.values, { column, value: newValue }];
      return {
        ...e,
        operation: {
          ...e.operation,
          values: nextValues,
        },
      };
    });
    set((state) => ({
      entriesByTab: { ...state.entriesByTab, [tabId]: next },
    }));
  },

  stageRowDelete: (tabId, input) => {
    const rowKey = buildRowKey(input.primaryKey);
    const current = get().entriesByTab[tabId] ?? [];
    const alreadyDeleted = current.some(
      (e) => e.kind === "delete" && e.rowKey === rowKey,
    );

    const next = alreadyDeleted
      ? current.filter((e) => !(e.kind === "delete" && e.rowKey === rowKey))
      : [
          ...current.filter(
            (e) => !(e.kind === "update" && e.rowKey === rowKey),
          ),
          {
            id: `stg-${++stageSeq}`,
            tabId,
            kind: "delete" as const,
            rowKey,
            rowIndex: input.rowIndex,
            operation: {
              kind: "sql_delete" as const,
              table: input.table,
              primary_key: input.primaryKey,
            },
          },
        ];

    set((state) => ({
      entriesByTab: { ...state.entriesByTab, [tabId]: next },
    }));
    syncTabStagedCount(tabId, next.length);
  },

  stageMongoUpdate: (tabId, input) => {
    const rowKey = buildMongoDocKey(input.collection, input.documentId);
    const current = get().entriesByTab[tabId] ?? [];
    const existingIdx = current.findIndex(
      (e) =>
        e.kind === "update" &&
        e.rowKey === rowKey &&
        e.operation.kind === "mongo_update",
    );

    let next: StagedEntry[];
    if (existingIdx >= 0) {
      const existing = current[existingIdx]!;
      const originals = {
        ...(existing.originalFieldValues ?? {}),
      };
      const originalOld =
        originals[input.fieldPath] !== undefined
          ? originals[input.fieldPath]!
          : input.oldValue;
      originals[input.fieldPath] = originalOld;

      let patchObj: Record<string, unknown> = {};
      if (existing.operation.kind === "mongo_update") {
        try {
          const parsed = JSON.parse(existing.operation.patch_ejson);
          if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
            patchObj = parsed as Record<string, unknown>;
          }
        } catch {
          patchObj = {};
        }
      }

      if (cellValuesEqual(input.newValue, originalOld)) {
        delete patchObj[input.fieldPath];
      } else {
        patchObj[input.fieldPath] = cellValueToEjsonValue(input.newValue);
      }

      if (Object.keys(patchObj).length === 0) {
        next = current.filter((_, i) => i !== existingIdx);
      } else {
        const updatedOp: StagingOperation = {
          kind: "mongo_update",
          collection: input.collection,
          document_id: input.documentId,
          patch_ejson: JSON.stringify(patchObj),
        };
        next = current.map((e, i) =>
          i === existingIdx
            ? {
                ...e,
                originalFieldValues: originals,
                operation: updatedOp,
              }
            : e,
        );
      }
    } else {
      if (cellValuesEqual(input.newValue, input.oldValue)) {
        return;
      }
      const entry: StagedEntry = {
        id: `stg-${++stageSeq}`,
        tabId,
        kind: "update",
        rowKey,
        rowIndex: input.rowIndex,
        column: input.fieldPath,
        originalFieldValues: { [input.fieldPath]: input.oldValue },
        operation: {
          kind: "mongo_update",
          collection: input.collection,
          document_id: input.documentId,
          patch_ejson: JSON.stringify({
            [input.fieldPath]: cellValueToEjsonValue(input.newValue),
          }),
        },
      };
      next = [...current, entry];
    }

    set((state) => ({
      entriesByTab: { ...state.entriesByTab, [tabId]: next },
    }));
    syncTabStagedCount(tabId, next.length);
  },

  stageMongoInsert: (tabId, collection, documentEjson) => {
    const id = `stg-${++stageSeq}`;
    const entry: StagedEntry = {
      id,
      tabId,
      kind: "insert",
      rowKey: `mongo-insert:${id}`,
      operation: {
        kind: "mongo_insert",
        collection,
        document_ejson: documentEjson,
      },
    };
    const current = get().entriesByTab[tabId] ?? [];
    const next = [...current, entry];
    set((state) => ({
      entriesByTab: { ...state.entriesByTab, [tabId]: next },
    }));
    syncTabStagedCount(tabId, next.length);
    return id;
  },

  stageMongoDelete: (tabId, input) => {
    const rowKey = buildMongoDocKey(input.collection, input.documentId);
    const current = get().entriesByTab[tabId] ?? [];
    const alreadyDeleted = current.some(
      (e) => e.kind === "delete" && e.rowKey === rowKey,
    );

    const next = alreadyDeleted
      ? current.filter((e) => !(e.kind === "delete" && e.rowKey === rowKey))
      : [
          ...current.filter(
            (e) => !(e.kind === "update" && e.rowKey === rowKey),
          ),
          {
            id: `stg-${++stageSeq}`,
            tabId,
            kind: "delete" as const,
            rowKey,
            rowIndex: input.rowIndex,
            operation: {
              kind: "mongo_delete" as const,
              collection: input.collection,
              document_id: input.documentId,
            },
          },
        ];

    set((state) => ({
      entriesByTab: { ...state.entriesByTab, [tabId]: next },
    }));
    syncTabStagedCount(tabId, next.length);
  },

  stageRedisCommand: (tabId, input) => {
    const id = `stg-${++stageSeq}`;
    const cmdUpper = input.command.trim().toUpperCase();
    const inferredKind: StagedEntryKind =
      input.kind ??
      (cmdUpper === "DEL" ||
      cmdUpper === "UNLINK" ||
      cmdUpper === "HDEL" ||
      cmdUpper === "SREM" ||
      cmdUpper === "ZREM" ||
      cmdUpper === "LREM" ||
      cmdUpper === "XDEL"
        ? "delete"
        : cmdUpper === "RPUSH" ||
            cmdUpper === "LPUSH" ||
            cmdUpper === "SADD" ||
            cmdUpper === "XADD"
          ? "insert"
          : "update");

    const entry: StagedEntry = {
      id,
      tabId,
      kind: inferredKind,
      rowKey: `redis:${input.db ?? 0}:${input.args[0] ?? id}`,
      column: input.column,
      operation: {
        kind: "redis_command",
        command: cmdUpper,
        args: input.args,
        db: input.db ?? null,
      },
    };
    const current = get().entriesByTab[tabId] ?? [];
    const next = [...current, entry];
    set((state) => ({
      entriesByTab: { ...state.entriesByTab, [tabId]: next },
    }));
    syncTabStagedCount(tabId, next.length);
    return id;
  },

  discardEntry: (tabId, entryId) => {
    const current = get().entriesByTab[tabId] ?? [];
    const next = current.filter((e) => e.id !== entryId);
    set((state) => ({
      entriesByTab: { ...state.entriesByTab, [tabId]: next },
    }));
    syncTabStagedCount(tabId, next.length);
  },

  discardAll: (tabId) => {
    set((state) => {
      const rest = { ...state.entriesByTab };
      delete rest[tabId];
      return { entriesByTab: rest };
    });
    syncTabStagedCount(tabId, 0);
  },

  setDrawerOpen: (open) => set({ drawerOpen: open }),

  toggleDrawer: () => set((state) => ({ drawerOpen: !state.drawerOpen })),

  setUseCtid: (tabId, enabled) =>
    set((state) => ({
      useCtidByTab: { ...state.useCtidByTab, [tabId]: enabled },
    })),

  resetStaging: () => {
    const tabIds = Object.keys(get().entriesByTab);
    set({ entriesByTab: {}, drawerOpen: false, useCtidByTab: {} });
    for (const tabId of tabIds) {
      syncTabStagedCount(tabId, 0);
    }
  },
}));
