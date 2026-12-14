import type { Completion, CompletionContext, CompletionSource } from "@codemirror/autocomplete";
import type { SchemaNode } from "@/types";

export interface SqlColumnSuggestion {
  name: string;
  dataType: string;
}

export interface SqlTableSuggestion {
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

function extractColumnType(detail: string | null): string {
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
        if (columns.length > 0 && existing.columns.length === 0) {
          existing.columns = columns;
        }
      } else {
        tableMap.set(mapKey, {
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

export function getSqlCompletionsAt(
  sqlText: string,
  pos: number,
  catalog: SqlSchemaCatalog,
): Completion[] {
  const before = sqlText.slice(0, pos);

  // 1. Dot-qualified completion: "u." or "public.users."
  const dotMatch =
    /(?:^|[\s,(=(])([A-Za-z_"`][A-Za-z0-9_"`$.]*)\.([A-Za-z0-9_]*)$/.exec(
      before,
    );
  if (dotMatch) {
    const rawPrefix = (dotMatch[1] ?? "").replace(/["`]/g, "").toLowerCase();
    const aliases = extractTableAliases(sqlText);
    const resolvedRef = aliases.get(rawPrefix);

    if (resolvedRef) {
      const table = findMatchingTable(catalog, resolvedRef);
      if (table && table.columns.length > 0) {
        return table.columns.map((col) => ({
          label: col.name,
          type: "property",
          detail: col.dataType,
          boost: 25,
        }));
      }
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
  const tablePosMatch = /\b(?:FROM|JOIN|INTO|UPDATE|TABLE)\s+([A-Za-z0-9_."`]*)$/i.exec(
    before,
  );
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
  const referencedRefs = extractTableAliases(sqlText);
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
): CompletionSource {
  return (context: CompletionContext) => {
    const word = context.matchBefore(/[A-Za-z_][A-Za-z0-9_]*/);
    const dotBefore = context.matchBefore(/[A-Za-z0-9_"`$]+\.[A-Za-z0-9_]*/);

    if (!dotBefore && !word && !context.explicit) {
      return null;
    }

    const from = dotBefore
      ? dotBefore.to - (dotBefore.text.split(".").pop()?.length ?? 0)
      : (word?.from ?? context.pos);

    const options = getSqlCompletionsAt(
      context.state.doc.toString(),
      context.pos,
      catalogRef.current,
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
