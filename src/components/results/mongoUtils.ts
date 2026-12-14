import type { CellValue, ColumnMeta, QueryResult } from "@/types";

export interface MongoDocEntry {
  rowIndex: number;
  id: CellValue | null;
  cells: Record<string, CellValue>;
}

export interface FlatTreeRow {
  key: string;
  rowIndex: number;
  docId: CellValue | null;
  depth: number;
  label: string;
  path: string;
  fieldPath: string;
  kindLabel: string;
  displayValue: string;
  cellValue?: CellValue;
  expandable: boolean;
  expanded: boolean;
  isDocRoot: boolean;
  ejsonCopyText: string;
  editableScalar: boolean;
}

export function cellValueToExtJson(cell: CellValue): unknown {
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
    case "bytes":
      return cell.value.preview;
    case "json":
      try {
        return JSON.parse(cell.value);
      } catch {
        return cell.value;
      }
    case "array":
      return cell.value.map(cellValueToExtJson);
  }
}

export function extJsonToCellValue(val: unknown): CellValue {
  if (val === null || val === undefined) {
    return { kind: "null" };
  }
  if (typeof val === "boolean") {
    return { kind: "bool", value: val };
  }
  if (typeof val === "number") {
    return Number.isInteger(val)
      ? { kind: "int64", value: String(val) }
      : { kind: "float64", value: val };
  }
  if (typeof val === "string") {
    return { kind: "string", value: val };
  }
  if (Array.isArray(val)) {
    return { kind: "array", value: val.map(extJsonToCellValue) };
  }
  if (typeof val === "object") {
    const obj = val as Record<string, unknown>;
    const keys = Object.keys(obj);
    if (keys.length === 1) {
      if (typeof obj.$oid === "string") {
        return { kind: "object_id", value: obj.$oid };
      }
      if (typeof obj.$date === "string") {
        return { kind: "temporal", value: obj.$date };
      }
      if (typeof obj.$numberLong === "string") {
        return { kind: "int64", value: obj.$numberLong };
      }
      if (typeof obj.$numberDecimal === "string") {
        return { kind: "decimal", value: obj.$numberDecimal };
      }
      if (typeof obj.$uuid === "string") {
        return { kind: "uuid", value: obj.$uuid };
      }
    }
    return { kind: "json", value: JSON.stringify(obj) };
  }
  return { kind: "string", value: String(val) };
}

export function queryResultToMongoDocs(result: QueryResult): MongoDocEntry[] {
  const idIdx = result.columns.findIndex((c) => c.name === "_id");
  return result.rows.map((row, rowIndex) => {
    const cells: Record<string, CellValue> = {};
    for (let i = 0; i < result.columns.length; i++) {
      const col = result.columns[i];
      if (!col) continue;
      cells[col.name] = row[i] ?? { kind: "null" };
    }
    const id = idIdx >= 0 ? (row[idIdx] ?? null) : null;
    return { rowIndex, id, cells };
  });
}

function isPlainRecord(val: unknown): val is Record<string, unknown> {
  return typeof val === "object" && val !== null && !Array.isArray(val);
}

function isExtendedJsonWrapper(obj: Record<string, unknown>): boolean {
  const keys = Object.keys(obj);
  return (
    keys.length === 1 &&
    (typeof obj.$oid === "string" ||
      typeof obj.$date === "string" ||
      typeof obj.$numberLong === "string" ||
      typeof obj.$numberDecimal === "string" ||
      typeof obj.$uuid === "string")
  );
}

function flattenCellIntoMap(
  prefix: string,
  cell: CellValue,
  depth: number,
  maxDepth: number,
  out: Map<string, CellValue>,
): void {
  if (cell.kind === "json" && depth < maxDepth) {
    try {
      const parsed: unknown = JSON.parse(cell.value);
      if (isPlainRecord(parsed) && !isExtendedJsonWrapper(parsed)) {
        const entries = Object.entries(parsed);
        if (entries.length === 0) {
          out.set(prefix, cell);
          return;
        }
        for (const [k, v] of entries) {
          const path = prefix ? `${prefix}.${k}` : k;
          flattenCellIntoMap(
            path,
            extJsonToCellValue(v),
            depth + 1,
            maxDepth,
            out,
          );
        }
        return;
      }
    } catch {
      // Keep raw json cell if parsing fails
    }
  }
  out.set(prefix, cell);
}

export function flattenMongoResultForTable(
  result: QueryResult,
  maxDepth = 4,
): QueryResult {
  if (result.columns.length === 0 || result.rows.length === 0) {
    return result;
  }

  const rowMaps: Array<Map<string, CellValue>> = [];
  const allPaths = new Set<string>();
  const pathTypes = new Map<string, Set<string>>();
  const originalMeta = new Map<string, ColumnMeta>();

  for (const col of result.columns) {
    originalMeta.set(col.name, col);
  }

  for (const row of result.rows) {
    const flatMap = new Map<string, CellValue>();
    for (let i = 0; i < result.columns.length; i++) {
      const col = result.columns[i];
      const cell = row[i];
      if (!col || !cell) continue;
      flattenCellIntoMap(col.name, cell, 0, maxDepth, flatMap);
    }
    for (const [path, val] of flatMap.entries()) {
      allPaths.add(path);
      const set = pathTypes.get(path) ?? new Set<string>();
      set.add(val.kind);
      pathTypes.set(path, set);
    }
    rowMaps.push(flatMap);
  }

  const orderedPaths = Array.from(allPaths).sort((a, b) => {
    if (a === "_id" && b !== "_id") return -1;
    if (b === "_id" && a !== "_id") return 1;
    return a.localeCompare(b);
  });

  const columns: ColumnMeta[] = orderedPaths.map((path) => {
    const orig = originalMeta.get(path);
    const observed = pathTypes.get(path);
    const dataType =
      orig && orig.data_type !== "object"
        ? orig.data_type
        : observed
          ? Array.from(observed).join(" | ")
          : "mixed";
    const nullable = rowMaps.some((m) => {
      const cell = m.get(path);
      return !cell || cell.kind === "null";
    });
    return {
      name: path,
      data_type: dataType,
      nullable,
      is_primary_key: path === "_id",
      is_foreign_key: false,
      default_value: null,
    };
  });

  const rows: CellValue[][] = rowMaps.map((m) =>
    orderedPaths.map((path) => m.get(path) ?? { kind: "null" }),
  );

  return {
    ...result,
    columns,
    rows,
  };
}

export function buildMongoEjsonString(
  result: QueryResult,
  pretty = true,
): string {
  const docs = queryResultToMongoDocs(result);
  const serializedDocs = docs.map((doc) => {
    const out: Record<string, unknown> = {};
    for (const [k, cell] of Object.entries(doc.cells)) {
      out[k] = cellValueToExtJson(cell);
    }
    return out;
  });
  return JSON.stringify(serializedDocs, null, pretty ? 2 : 0);
}

function summarizeContainer(val: unknown): { kindLabel: string; display: string } {
  if (Array.isArray(val)) {
    return { kindLabel: "array", display: `[${val.length} items]` };
  }
  if (isPlainRecord(val)) {
    if (typeof val.$oid === "string") {
      return { kindLabel: "object_id", display: `ObjectId("${val.$oid}")` };
    }
    if (typeof val.$date === "string") {
      return { kindLabel: "temporal", display: `ISODate("${val.$date}")` };
    }
    if (typeof val.$numberLong === "string") {
      return { kindLabel: "int64", display: `NumberLong("${val.$numberLong}")` };
    }
    if (typeof val.$numberDecimal === "string") {
      return {
        kindLabel: "decimal",
        display: `NumberDecimal("${val.$numberDecimal}")`,
      };
    }
    if (typeof val.$uuid === "string") {
      return { kindLabel: "uuid", display: `UUID("${val.$uuid}")` };
    }
    return {
      kindLabel: "object",
      display: `{${Object.keys(val).length} fields}`,
    };
  }
  return { kindLabel: "string", display: String(val) };
}

function formatTreeCellDisplay(cell: CellValue): {
  kindLabel: string;
  display: string;
} {
  switch (cell.kind) {
    case "null":
      return { kindLabel: "null", display: "null" };
    case "bool":
      return { kindLabel: "bool", display: String(cell.value) };
    case "int64":
      return { kindLabel: "int64", display: cell.value };
    case "float64":
      return { kindLabel: "float64", display: String(cell.value) };
    case "decimal":
      return {
        kindLabel: "decimal",
        display: `NumberDecimal("${cell.value}")`,
      };
    case "object_id":
      return { kindLabel: "object_id", display: `ObjectId("${cell.value}")` };
    case "temporal":
      return { kindLabel: "temporal", display: `ISODate("${cell.value}")` };
    case "uuid":
      return { kindLabel: "uuid", display: `UUID("${cell.value}")` };
    case "string":
      return { kindLabel: "string", display: JSON.stringify(cell.value) };
    case "bytes":
      return {
        kindLabel: "bytes",
        display: `${cell.value.preview} (${cell.value.byte_len}B)`,
      };
    case "array":
      return {
        kindLabel: "array",
        display: `[${cell.value.length} items]`,
      };
    case "json":
      try {
        return summarizeContainer(JSON.parse(cell.value));
      } catch {
        return { kindLabel: "json", display: cell.value };
      }
  }
}

export function buildMongoTreeRows(
  docs: MongoDocEntry[],
  expandedKeys: Set<string>,
): FlatTreeRow[] {
  const rows: FlatTreeRow[] = [];

  const pushAnyValue = (
    rowIndex: number,
    docId: CellValue | null,
    depth: number,
    label: string,
    path: string,
    fieldPath: string,
    val: unknown,
  ) => {
    const key = `doc-${rowIndex}:${path}`;
    const cellVal = extJsonToCellValue(val);
    if (Array.isArray(val)) {
      const expandable = val.length > 0;
      const expanded = expandable && expandedKeys.has(key);
      rows.push({
        key,
        rowIndex,
        docId,
        depth,
        label,
        path,
        fieldPath,
        kindLabel: "array",
        displayValue: `[${val.length} items]`,
        cellValue: cellVal,
        expandable,
        expanded,
        isDocRoot: false,
        ejsonCopyText: JSON.stringify(val, null, 2),
        editableScalar: false,
      });
      if (expanded) {
        val.forEach((item, idx) => {
          pushAnyValue(
            rowIndex,
            docId,
            depth + 1,
            `[${idx}]`,
            `${path}[${idx}]`,
            `${fieldPath}.${idx}`,
            item,
          );
        });
      }
      return;
    }

    if (isPlainRecord(val) && !isExtendedJsonWrapper(val)) {
      const entries = Object.entries(val);
      const expandable = entries.length > 0;
      const expanded = expandable && expandedKeys.has(key);
      rows.push({
        key,
        rowIndex,
        docId,
        depth,
        label,
        path,
        fieldPath,
        kindLabel: "object",
        displayValue: `{${entries.length} fields}`,
        cellValue: cellVal,
        expandable,
        expanded,
        isDocRoot: false,
        ejsonCopyText: JSON.stringify(val, null, 2),
        editableScalar: false,
      });
      if (expanded) {
        for (const [k, v] of entries) {
          pushAnyValue(
            rowIndex,
            docId,
            depth + 1,
            k,
            `${path}.${k}`,
            `${fieldPath}.${k}`,
            v,
          );
        }
      }
      return;
    }

    const formatted = formatTreeCellDisplay(cellVal);
    rows.push({
      key,
      rowIndex,
      docId,
      depth,
      label,
      path,
      fieldPath,
      kindLabel: formatted.kindLabel,
      displayValue: formatted.display,
      cellValue: cellVal,
      expandable: false,
      expanded: false,
      isDocRoot: false,
      ejsonCopyText: JSON.stringify(cellValueToExtJson(cellVal), null, 2),
      editableScalar: fieldPath !== "_id" && docId !== null,
    });
  };

  for (const doc of docs) {
    const rootKey = `doc-${doc.rowIndex}`;
    const expanded = expandedKeys.has(rootKey);
    const idDisplay = doc.id ? formatTreeCellDisplay(doc.id).display : `#${doc.rowIndex + 1}`;
    const extObj: Record<string, unknown> = {};
    for (const [k, cell] of Object.entries(doc.cells)) {
      extObj[k] = cellValueToExtJson(cell);
    }

    rows.push({
      key: rootKey,
      rowIndex: doc.rowIndex,
      docId: doc.id,
      depth: 0,
      label: `[${doc.rowIndex}]`,
      path: `$[${doc.rowIndex}]`,
      fieldPath: "",
      kindLabel: "document",
      displayValue: `${idDisplay} · {${Object.keys(doc.cells).length} fields}`,
      expandable: Object.keys(doc.cells).length > 0,
      expanded,
      isDocRoot: true,
      ejsonCopyText: JSON.stringify(extObj, null, 2),
      editableScalar: false,
    });

    if (expanded) {
      for (const [fieldName, cell] of Object.entries(doc.cells)) {
        const key = `doc-${doc.rowIndex}:${fieldName}`;
        if (cell.kind === "json") {
          try {
            const parsed: unknown = JSON.parse(cell.value);
            pushAnyValue(
              doc.rowIndex,
              doc.id,
              1,
              fieldName,
              fieldName,
              fieldName,
              parsed,
            );
            continue;
          } catch {
            // Fall back to scalar rendering
          }
        }
        if (cell.kind === "array") {
          pushAnyValue(
            doc.rowIndex,
            doc.id,
            1,
            fieldName,
            fieldName,
            fieldName,
            cell.value.map(cellValueToExtJson),
          );
          continue;
        }
        const formatted = formatTreeCellDisplay(cell);
        rows.push({
          key,
          rowIndex: doc.rowIndex,
          docId: doc.id,
          depth: 1,
          label: fieldName,
          path: fieldName,
          fieldPath: fieldName,
          kindLabel: formatted.kindLabel,
          displayValue: formatted.display,
          cellValue: cell,
          expandable: false,
          expanded: false,
          isDocRoot: false,
          ejsonCopyText: JSON.stringify(cellValueToExtJson(cell), null, 2),
          editableScalar: fieldName !== "_id" && doc.id !== null,
        });
      }
    }
  }

  return rows;
}

export function collectAllExpandableTreeKeys(docs: MongoDocEntry[]): Set<string> {
  const all = new Set<string>();
  const walk = (rowIndex: number, path: string, val: unknown) => {
    if (Array.isArray(val) && val.length > 0) {
      all.add(`doc-${rowIndex}:${path}`);
      val.forEach((item, idx) => walk(rowIndex, `${path}[${idx}]`, item));
    } else if (isPlainRecord(val) && !isExtendedJsonWrapper(val) && Object.keys(val).length > 0) {
      all.add(`doc-${rowIndex}:${path}`);
      for (const [k, v] of Object.entries(val)) {
        walk(rowIndex, `${path}.${k}`, v);
      }
    }
  };

  for (const doc of docs) {
    all.add(`doc-${doc.rowIndex}`);
    for (const [k, cell] of Object.entries(doc.cells)) {
      if (cell.kind === "json") {
        try {
          walk(doc.rowIndex, k, JSON.parse(cell.value));
        } catch {
          // ignore
        }
      } else if (cell.kind === "array") {
        walk(doc.rowIndex, k, cell.value.map(cellValueToExtJson));
      }
    }
  }
  return all;
}

export function buildMqlFromQuickBar(
  collectionName: string,
  opts: {
    filter?: string;
    projection?: string;
    sort?: string;
    limit?: number;
  },
): string {
  const cleanName = collectionName.replace(/^(?:col|view):/, "").trim();
  const shortName = cleanName.includes(".")
    ? cleanName.slice(cleanName.indexOf(".") + 1)
    : cleanName;
  const target = /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(shortName)
    ? `db.${shortName}`
    : `db.getCollection(${JSON.stringify(shortName)})`;

  const filter = opts.filter?.trim() || "{}";
  const projection = opts.projection?.trim();
  const findArgs = projection ? `${filter}, ${projection}` : filter;
  let query = `${target}.find(${findArgs})`;

  const sort = opts.sort?.trim();
  if (sort && sort !== "{}") {
    query += `.sort(${sort})`;
  }
  if (opts.limit && opts.limit > 0) {
    query += `.limit(${Math.floor(opts.limit)})`;
  }
  return query;
}
