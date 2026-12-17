import type {
  Completion,
  CompletionContext,
  CompletionResult,
  CompletionSource,
} from "@codemirror/autocomplete";
import type { SchemaNode } from "@/types";

export interface SqlColumnSuggestion {
  name: string;
  dataType: string;
}

export interface SqlTableSuggestion {
  nodeId?: string;
  schema?: string;
  name: string;
  kind: "table" | "view";
  columns: SqlColumnSuggestion[];
}

export interface SqlSchemaCatalog {
  tables: SqlTableSuggestion[];
}

export interface TableReference {
  schema?: string;
  table: string;
}

const RESERVED_ALIAS_KEYWORDS = new Set([
  "WHERE",
  "ON",
  "JOIN",
  "INNER",
  "LEFT",
  "RIGHT",
  "FULL",
  "CROSS",
  "OUTER",
  "NATURAL",
  "USING",
  "GROUP",
  "ORDER",
  "LIMIT",
  "OFFSET",
  "HAVING",
  "UNION",
  "INTERSECT",
  "EXCEPT",
  "SET",
  "VALUES",
  "SELECT",
  "FROM",
  "INTO",
  "AND",
  "OR",
  "AS",
  "FETCH",
  "FOR",
  "RETURNING",
]);

const SQL_KEYWORDS = [
  "SELECT",
  "FROM",
  "WHERE",
  "INSERT INTO",
  "VALUES",
  "UPDATE",
  "SET",
  "DELETE FROM",
  "INNER JOIN",
  "LEFT JOIN",
  "RIGHT JOIN",
  "ON",
  "GROUP BY",
  "HAVING",
  "ORDER BY",
  "LIMIT",
  "OFFSET",
  "DISTINCT",
  "COUNT",
  "SUM",
  "AVG",
  "MIN",
  "MAX",
  "COALESCE",
  "NULL",
  "NOT NULL",
  "IS NULL",
  "IS NOT NULL",
  "AND",
  "OR",
  "NOT",
  "IN",
  "EXISTS",
  "BETWEEN",
  "LIKE",
  "ILIKE",
  "ASC",
  "DESC",
  "RETURNING",
];

function stripQuotes(ident: string): string {
  return ident.replace(/^["`]|["`]$/g, "").trim();
}

function parseSchemaAndTable(node: SchemaNode): {
  schema?: string;
  name: string;
} {
  const id = node.id.trim();
  // Real PG/MySQL node ids look like: "table:public.users" or "view:analytics.orders"
  const colonParts = id.split(":");
  if (colonParts.length >= 2) {
    const tail = colonParts[colonParts.length - 1] ?? node.name;
    if (tail.includes(".")) {
      const [schema, table] = tail.split(".", 2);
      return {
        schema: schema?.trim() || undefined,
        name: table?.trim() || node.name,
      };
    }
    // Check mock pattern: "conn-pg-local:schema:public:table:ledger"
    const schemaTagIdx = colonParts.indexOf("schema");
    if (schemaTagIdx >= 0 && colonParts[schemaTagIdx + 1]) {
      return {
        schema: colonParts[schemaTagIdx + 1],
        name: node.name,
      };
    }
  }
  if (node.name.includes(".")) {
    const [schema, table] = node.name.split(".", 2);
    return {
      schema: schema?.trim() || undefined,
      name: table?.trim() || node.name,
    };
  }
  return { name: node.name };
}

export function extractColumnType(detail: string | null): string {
  if (!detail) return "column";
  const [rawType] = detail.split("·");
  return rawType?.trim() || detail;
}

export function buildSchemaCatalogFromNodes(
  connectionId: string | null,
  schemaNodesByKey: Record<string, SchemaNode[]>,
): SqlSchemaCatalog {
  if (!connectionId) {
    return { tables: [] };
  }

  const keyPrefix = `${connectionId}::`;
  const tableMap = new Map<string, SqlTableSuggestion>();

  for (const [key, nodes] of Object.entries(schemaNodesByKey)) {
    if (!key.startsWith(keyPrefix)) continue;

    for (const node of nodes) {
      if (
        node.kind !== "table" &&
        node.kind !== "view" &&
        node.kind !== "materialized_view"
      ) {
        continue;
      }

      const { schema, name } = parseSchemaAndTable(node);
      const mapKey = `${(schema ?? "").toLowerCase()}::${name.toLowerCase()}`;
      const childNodes = schemaNodesByKey[`${keyPrefix}${node.id}`] ?? [];
      const columns: SqlColumnSuggestion[] = childNodes
        .filter((c) => c.kind === "column")
        .map((c) => ({
          name: c.name,
          dataType: extractColumnType(c.detail),
        }));

      const existing = tableMap.get(mapKey);
      if (existing) {
        if (!existing.nodeId) {
          existing.nodeId = node.id;
        }
        if (columns.length > 0 && existing.columns.length === 0) {
          existing.columns = columns;
        }
      } else {
        tableMap.set(mapKey, {
          nodeId: node.id,
          schema,
          name,
          kind: node.kind === "table" ? "table" : "view",
          columns,
        });
      }
    }
  }

  return { tables: Array.from(tableMap.values()) };
}

export function extractTableAliases(
  sqlText: string,
): Map<string, TableReference> {
  const aliases = new Map<string, TableReference>();
  const identPart = `(?:"[^"]+"|\`[^\`]+\`|[A-Za-z_][A-Za-z0-9_$]*)`;
  const pattern = new RegExp(
    `\\b(?:FROM|JOIN|UPDATE|INTO)\\s+(${identPart})(?:\\s*\\.\\s*(${identPart}))?(?:\\s+(?:AS\\s+)?([A-Za-z_][A-Za-z0-9_$]*))?`,
    "gi",
  );

  for (const match of sqlText.matchAll(pattern)) {
    const first = stripQuotes(match[1] ?? "");
    const second = match[2] ? stripQuotes(match[2]) : undefined;
    const rawAlias = match[3]?.trim();

    if (!first) continue;

    const ref: TableReference = second
      ? { schema: first, table: second }
      : { table: first };

    aliases.set(ref.table.toLowerCase(), ref);
    if (ref.schema) {
      aliases.set(
        `${ref.schema.toLowerCase()}.${ref.table.toLowerCase()}`,
        ref,
      );
    }

    if (rawAlias && !RESERVED_ALIAS_KEYWORDS.has(rawAlias.toUpperCase())) {
      aliases.set(rawAlias.toLowerCase(), ref);
    }
  }

  return aliases;
}

function findMatchingTable(
  catalog: SqlSchemaCatalog,
  ref: TableReference,
): SqlTableSuggestion | undefined {
  const targetName = ref.table.toLowerCase();
  const targetSchema = ref.schema?.toLowerCase();
  return catalog.tables.find((t) => {
    if (t.name.toLowerCase() !== targetName) return false;
    if (targetSchema && t.schema) {
      return t.schema.toLowerCase() === targetSchema;
    }
    return true;
  });
}

const DOT_ACCESS_REGEX =
  /(?:^|[\s,(=<>!+\-*/])([A-Za-z_"`][A-Za-z0-9_"`$.]*)\.([A-Za-z0-9_]*)$/;
const TABLE_POSITION_REGEX =
  /\b(?:FROM|JOIN|INTO|UPDATE|TABLE)\s+([A-Za-z0-9_."`]*)$/i;

function getScopedAliases(
  sqlText: string,
  pos: number,
): Map<string, TableReference> {
  const stmt = extractStatementAtCursor(sqlText, pos, pos, pos);
  const stmtAliases = extractTableAliases(stmt);
  if (stmtAliases.size > 0) {
    return stmtAliases;
  }
  return extractTableAliases(sqlText);
}

function resolveTableForDotPrefix(
  rawPrefix: string,
  aliases: Map<string, TableReference>,
  catalog: SqlSchemaCatalog,
): SqlTableSuggestion | undefined {
  const resolvedRef = aliases.get(rawPrefix);
  if (resolvedRef) {
    return findMatchingTable(catalog, resolvedRef);
  }
  if (rawPrefix.includes(".")) {
    const dotIdx = rawPrefix.indexOf(".");
    const schema = rawPrefix.slice(0, dotIdx);
    const table = rawPrefix.slice(dotIdx + 1);
    if (table) {
      return findMatchingTable(catalog, { schema, table });
    }
  }
  return findMatchingTable(catalog, { table: rawPrefix });
}

function parseTargetTableRef(targetTable?: string | null): TableReference | null {
  const trimmed = targetTable?.trim();
  if (!trimmed) return null;
  const cleaned = trimmed.replace(/["`]/g, "");
  const dotIdx = cleaned.indexOf(".");
  if (dotIdx > 0) {
    return {
      schema: cleaned.slice(0, dotIdx).trim() || undefined,
      table: cleaned.slice(dotIdx + 1).trim(),
    };
  }
  return { table: cleaned };
}

export function findTablesNeedingColumns(
  sqlText: string,
  pos: number,
  catalog: SqlSchemaCatalog,
  targetTable?: string | null,
): SqlTableSuggestion[] {
  const before = sqlText.slice(0, pos);
  const dotMatch = DOT_ACCESS_REGEX.exec(before);
  if (dotMatch) {
    const rawPrefix = (dotMatch[1] ?? "").replace(/["`]/g, "").toLowerCase();
    const aliases = getScopedAliases(sqlText, pos);
    const table = resolveTableForDotPrefix(rawPrefix, aliases, catalog);
    if (table && table.columns.length === 0 && table.nodeId) {
      return [table];
    }
    return [];
  }

  if (TABLE_POSITION_REGEX.test(before)) {
    return [];
  }

  const referencedRefs = new Map(getScopedAliases(sqlText, pos));
  const fallbackRef = parseTargetTableRef(targetTable);
  if (fallbackRef && fallbackRef.table) {
    referencedRefs.set("__target_table__", fallbackRef);
  }

  const seenNodeIds = new Set<string>();
  const missing: SqlTableSuggestion[] = [];
  for (const ref of referencedRefs.values()) {
    const table = findMatchingTable(catalog, ref);
    if (
      table &&
      table.columns.length === 0 &&
      table.nodeId &&
      !seenNodeIds.has(table.nodeId)
    ) {
      seenNodeIds.add(table.nodeId);
      missing.push(table);
    }
  }
  return missing;
}

export function getSqlCompletionsAt(
  sqlText: string,
  pos: number,
  catalog: SqlSchemaCatalog,
  targetTable?: string | null,
): Completion[] {
  const before = sqlText.slice(0, pos);

  // 1. Dot-qualified completion: "u.", "users.", or "public.users."
  const dotMatch = DOT_ACCESS_REGEX.exec(before);
  if (dotMatch) {
    const rawPrefix = (dotMatch[1] ?? "").replace(/["`]/g, "").toLowerCase();
    const aliases = getScopedAliases(sqlText, pos);
    const table = resolveTableForDotPrefix(rawPrefix, aliases, catalog);

    if (table && table.columns.length > 0) {
      return table.columns.map((col) => ({
        label: col.name,
        type: "property",
        detail: col.dataType,
        boost: 25,
      }));
    }

    // Also support schema prefix completion: "public."
    const schemaTables = catalog.tables.filter(
      (t) => t.schema && t.schema.toLowerCase() === rawPrefix,
    );
    if (schemaTables.length > 0) {
      return schemaTables.map((t) => ({
        label: t.name,
        type: "class",
        detail: `${t.schema} · ${t.kind}`,
        boost: 20,
      }));
    }
  }

  // 2. Table reference position: "FROM ..." / "JOIN ..." / "UPDATE ..."
  const tablePosMatch = TABLE_POSITION_REGEX.exec(before);
  if (tablePosMatch) {
    const out: Completion[] = [];
    for (const t of catalog.tables) {
      if (t.schema) {
        out.push({
          label: `${t.schema}.${t.name}`,
          type: "class",
          detail: t.kind,
          boost: 15,
        });
      }
      out.push({
        label: t.name,
        type: "class",
        detail: t.schema ? `${t.schema} · ${t.kind}` : t.kind,
        boost: 12,
      });
    }
    return out;
  }

  // 3. General expression/clause context
  const completions: Completion[] = [];
  const referencedRefs = new Map(getScopedAliases(sqlText, pos));
  const fallbackRef = parseTargetTableRef(targetTable);
  if (fallbackRef && fallbackRef.table) {
    referencedRefs.set("__target_table__", fallbackRef);
  }
  const seenCols = new Set<string>();

  for (const ref of referencedRefs.values()) {
    const table = findMatchingTable(catalog, ref);
    if (!table) continue;
    for (const col of table.columns) {
      if (seenCols.has(col.name)) continue;
      seenCols.add(col.name);
      completions.push({
        label: col.name,
        type: "property",
        detail: `${table.name} · ${col.dataType}`,
        boost: 18,
      });
    }
  }

  for (const t of catalog.tables) {
    completions.push({
      label: t.schema ? `${t.schema}.${t.name}` : t.name,
      type: "class",
      detail: t.kind,
      boost: 6,
    });
  }

  for (const kw of SQL_KEYWORDS) {
    completions.push({
      label: kw,
      type: "keyword",
      boost: 1,
    });
  }

  return completions;
}

export function createSqlAutocompleteSource(
  catalogRef: { current: SqlSchemaCatalog },
  onLoadTableColumnsRef?: {
    current?: (table: SqlTableSuggestion) => Promise<SqlColumnSuggestion[]>;
  },
  targetTableRef?: { current: string | null | undefined },
): CompletionSource {
  return (
    context: CompletionContext,
  ): CompletionResult | null | Promise<CompletionResult | null> => {
    const word = context.matchBefore(/[A-Za-z_][A-Za-z0-9_]*/);
    const dotBefore = context.matchBefore(/[A-Za-z0-9_"`$.]+\.[A-Za-z0-9_]*/);

    if (!dotBefore && !word && !context.explicit) {
      return null;
    }

    const from = dotBefore
      ? dotBefore.to - (dotBefore.text.split(".").pop()?.length ?? 0)
      : (word?.from ?? context.pos);

    const docText = context.state.doc.toString();
    const activeTargetTable = targetTableRef?.current ?? null;
    const loader = onLoadTableColumnsRef?.current;
    const missingTables = loader
      ? findTablesNeedingColumns(
          docText,
          context.pos,
          catalogRef.current,
          activeTargetTable,
        )
      : [];

    if (loader && missingTables.length > 0) {
      return (async (): Promise<CompletionResult | null> => {
        const loadedEntries = await Promise.all(
          missingTables.map(async (table) => ({
            nodeId: table.nodeId!,
            columns: await loader(table).catch(() => [] as SqlColumnSuggestion[]),
          })),
        );
        if (context.aborted) {
          return null;
        }
        const loadedByNodeId = new Map<string, SqlColumnSuggestion[]>();
        for (const entry of loadedEntries) {
          if (entry.columns.length > 0) {
            loadedByNodeId.set(entry.nodeId, entry.columns);
          }
        }
        const latestCatalog = catalogRef.current;
        const effectiveCatalog: SqlSchemaCatalog =
          loadedByNodeId.size > 0
            ? {
                tables: latestCatalog.tables.map((t) =>
                  t.nodeId && t.columns.length === 0 && loadedByNodeId.has(t.nodeId)
                    ? { ...t, columns: loadedByNodeId.get(t.nodeId)! }
                    : t,
                ),
              }
            : latestCatalog;

        const options = getSqlCompletionsAt(
          docText,
          context.pos,
          effectiveCatalog,
          activeTargetTable,
        );
        if (options.length === 0) {
          return null;
        }
        return {
          from,
          options,
          validFor: /^[A-Za-z0-9_]*$/,
        };
      })();
    }

    const options = getSqlCompletionsAt(
      docText,
      context.pos,
      catalogRef.current,
      activeTargetTable,
    );
    if (options.length === 0) {
      return null;
    }

    return {
      from,
      options,
      validFor: /^[A-Za-z0-9_]*$/,
    };
  };
}

/**
 * Extracts either the explicit editor selection or the semicolon-delimited
 * SQL statement enclosing the current cursor position.
 */
export function extractStatementAtCursor(
  docText: string,
  cursorPos: number,
  selectionFrom: number,
  selectionTo: number,
): string {
  if (selectionTo > selectionFrom) {
    return docText.slice(selectionFrom, selectionTo).trim();
  }

  const spans: Array<{ start: number; end: number; text: string }> = [];
  let stmtStart = 0;
  let inSingle = false;
  let inDouble = false;
  let inLineComment = false;
  let inBlockComment = false;

  for (let i = 0; i < docText.length; i++) {
    const ch = docText[i]!;
    const next = docText[i + 1];

    if (inLineComment) {
      if (ch === "\n") inLineComment = false;
      continue;
    }
    if (inBlockComment) {
      if (ch === "*" && next === "/") {
        inBlockComment = false;
        i++;
      }
      continue;
    }
    if (inSingle) {
      if (ch === "'" && next === "'") {
        i++;
      } else if (ch === "'") {
        inSingle = false;
      }
      continue;
    }
    if (inDouble) {
      if (ch === '"' && next === '"') {
        i++;
      } else if (ch === '"') {
        inDouble = false;
      }
      continue;
    }

    if (ch === "-" && next === "-") {
      inLineComment = true;
      i++;
      continue;
    }
    if (ch === "/" && next === "*") {
      inBlockComment = true;
      i++;
      continue;
    }
    if (ch === "'") {
      inSingle = true;
      continue;
    }
    if (ch === '"') {
      inDouble = true;
      continue;
    }

    if (ch === ";") {
      const slice = docText.slice(stmtStart, i).trim();
      if (slice) {
        spans.push({ start: stmtStart, end: i + 1, text: slice });
      }
      stmtStart = i + 1;
    }
  }

  const trailing = docText.slice(stmtStart).trim();
  if (trailing) {
    spans.push({ start: stmtStart, end: docText.length, text: trailing });
  }

  if (spans.length === 0) {
    return docText.trim();
  }

  const clampedPos = Math.max(0, Math.min(docText.length, cursorPos));
  const containing = spans.find(
    (s) => clampedPos >= s.start && clampedPos <= s.end,
  );
  if (containing) {
    return containing.text;
  }

  const preceding = [...spans].reverse().find((s) => s.end <= clampedPos);
  return preceding?.text ?? spans[0]!.text;
}
