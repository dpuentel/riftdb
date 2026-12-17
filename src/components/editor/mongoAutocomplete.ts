import type {
  Completion,
  CompletionContext,
  CompletionResult,
  CompletionSource,
} from "@codemirror/autocomplete";
import type { SchemaNode } from "@/types";

export interface MongoFieldSuggestion {
  path: string;
  dataType: string;
}

export interface MongoCollectionSuggestion {
  nodeId?: string;
  database?: string;
  name: string;
  fields: MongoFieldSuggestion[];
}

export interface MongoSchemaCatalog {
  collections: MongoCollectionSuggestion[];
}

const MQL_DB_COMMANDS: Array<{ label: string; detail: string; apply?: string }> = [
  { label: "getCollection", detail: "Select collection by string", apply: 'getCollection("")' },
  { label: "getCollectionNames", detail: "List collections in DB", apply: "getCollectionNames()" },
  { label: "stats", detail: "Database statistics", apply: "stats()" },
  { label: "runCommand", detail: "Run database command", apply: "runCommand({ ping: 1 })" },
  { label: "dropDatabase", detail: "Drop active database", apply: "dropDatabase()" },
];

const MQL_COLLECTION_METHODS: Array<{
  label: string;
  detail: string;
  apply?: string;
}> = [
  { label: "find", detail: "Query documents", apply: "find({})" },
  { label: "findOne", detail: "Find first matching document", apply: "findOne({})" },
  { label: "aggregate", detail: "Aggregation pipeline", apply: "aggregate([\n  { $match: {} }\n])" },
  { label: "countDocuments", detail: "Count matching documents", apply: "countDocuments({})" },
  { label: "estimatedDocumentCount", detail: "Fast metadata doc count", apply: "estimatedDocumentCount()" },
  { label: "distinct", detail: "Distinct field values", apply: 'distinct("")' },
  { label: "insertOne", detail: "Insert single document", apply: "insertOne({})" },
  { label: "insertMany", detail: "Insert array of documents", apply: "insertMany([{}])" },
  { label: "updateOne", detail: "Update first match", apply: "updateOne({}, { $set: {} })" },
  { label: "updateMany", detail: "Update all matches", apply: "updateMany({}, { $set: {} })" },
  { label: "replaceOne", detail: "Replace first match", apply: "replaceOne({}, {})" },
  { label: "deleteOne", detail: "Delete first match", apply: "deleteOne({})" },
  { label: "deleteMany", detail: "Delete matching documents", apply: "deleteMany({})" },
  { label: "getIndexes", detail: "List collection indexes", apply: "getIndexes()" },
  { label: "drop", detail: "Drop collection", apply: "drop()" },
];

const MQL_CURSOR_CHAINS: Array<{
  label: string;
  detail: string;
  apply?: string;
}> = [
  { label: "sort", detail: "Sort cursor", apply: "sort({ _id: -1 })" },
  { label: "limit", detail: "Limit returned docs", apply: "limit(50)" },
  { label: "skip", detail: "Skip N docs", apply: "skip(0)" },
  { label: "projection", detail: "Field projection", apply: "projection({ _id: 1 })" },
  { label: "count", detail: "Count cursor matches", apply: "count()" },
];

const MQL_OPERATORS: Array<{ label: string; detail: string }> = [
  { label: "$match", detail: "Aggregation filter stage" },
  { label: "$group", detail: "Aggregation group stage" },
  { label: "$project", detail: "Aggregation projection stage" },
  { label: "$sort", detail: "Aggregation sort stage" },
  { label: "$limit", detail: "Aggregation limit stage" },
  { label: "$skip", detail: "Aggregation skip stage" },
  { label: "$lookup", detail: "Left outer join stage" },
  { label: "$unwind", detail: "Deconstruct array field" },
  { label: "$addFields", detail: "Append computed fields" },
  { label: "$count", detail: "Count stage output" },
  { label: "$out", detail: "Write pipeline output (write)" },
  { label: "$merge", detail: "Merge pipeline output (write)" },
  { label: "$set", detail: "Update / pipeline set operator" },
  { label: "$unset", detail: "Remove field operator" },
  { label: "$inc", detail: "Increment numeric field" },
  { label: "$push", detail: "Append to array" },
  { label: "$pull", detail: "Remove from array" },
  { label: "$eq", detail: "Equals comparison" },
  { label: "$ne", detail: "Not equals comparison" },
  { label: "$gt", detail: "Greater than" },
  { label: "$gte", detail: "Greater than or equal" },
  { label: "$lt", detail: "Less than" },
  { label: "$lte", detail: "Less than or equal" },
  { label: "$in", detail: "Matches any array value" },
  { label: "$nin", detail: "Matches none of array values" },
  { label: "$and", detail: "Logical AND array" },
  { label: "$or", detail: "Logical OR array" },
  { label: "$nor", detail: "Logical NOR array" },
  { label: "$not", detail: "Logical negation" },
  { label: "$exists", detail: "Field existence check" },
  { label: "$regex", detail: "Regular expression match" },
  { label: "$elemMatch", detail: "Array element match" },
  { label: "$size", detail: "Array length match" },
  { label: "$sum", detail: "Accumulator sum" },
  { label: "$avg", detail: "Accumulator average" },
  { label: "$min", detail: "Accumulator min" },
  { label: "$max", detail: "Accumulator max" },
];

const EJSON_HELPERS: Array<{ label: string; detail: string; apply: string }> = [
  { label: "ObjectId", detail: "BSON ObjectId constructor", apply: 'ObjectId("")' },
  { label: "ISODate", detail: "ISO-8601 UTC DateTime", apply: 'ISODate("2026-12-14T00:00:00Z")' },
  { label: "NumberLong", detail: "64-bit integer", apply: 'NumberLong("0")' },
  { label: "NumberDecimal", detail: "Decimal128 value", apply: 'NumberDecimal("0.00")' },
  { label: "UUID", detail: "Binary UUID value", apply: 'UUID("")' },
];

function parseMongoNodeName(node: SchemaNode): { database?: string; name: string } {
  const id = node.id.trim();
  const colonParts = id.split(":");
  if (colonParts.length >= 2) {
    const tail = colonParts[colonParts.length - 1] ?? node.name;
    if (tail.includes(".")) {
      const idx = tail.indexOf(".");
      return {
        database: tail.slice(0, idx).trim() || undefined,
        name: tail.slice(idx + 1).trim() || node.name,
      };
    }
  }
  return { name: node.name };
}

export function cleanFieldType(detail: string | null): string {
  if (!detail) return "field";
  const [raw] = detail.split("·");
  return raw?.trim() || detail;
}

export function buildMongoCatalogFromNodes(
  connectionId: string | null,
  schemaNodesByKey: Record<string, SchemaNode[]>,
): MongoSchemaCatalog {
  if (!connectionId) {
    return { collections: [] };
  }

  const keyPrefix = `${connectionId}::`;
  const collectionMap = new Map<string, MongoCollectionSuggestion>();

  for (const [key, nodes] of Object.entries(schemaNodesByKey)) {
    if (!key.startsWith(keyPrefix)) continue;

    for (const node of nodes) {
      if (node.kind !== "collection" && node.kind !== "view") continue;
      const { database, name } = parseMongoNodeName(node);
      const mapKey = `${(database ?? "").toLowerCase()}::${name.toLowerCase()}`;
      const childNodes = schemaNodesByKey[`${keyPrefix}${node.id}`] ?? [];
      const fields: MongoFieldSuggestion[] = childNodes
        .filter((c) => c.kind === "column")
        .map((c) => ({
          path: c.name,
          dataType: cleanFieldType(c.detail),
        }));

      const existing = collectionMap.get(mapKey);
      if (existing) {
        if (!existing.nodeId) {
          existing.nodeId = node.id;
        }
        if (fields.length > 0 && existing.fields.length === 0) {
          existing.fields = fields;
        }
      } else {
        collectionMap.set(mapKey, { nodeId: node.id, database, name, fields });
      }
    }
  }

  return { collections: Array.from(collectionMap.values()) };
}

function extractTargetCollectionName(mqlText: string): string | null {
  const getCol = /\bdb\.getCollection\(\s*['"]([^'"]+)['"]\s*\)/.exec(mqlText);
  if (getCol?.[1]) return getCol[1];

  const bracket = /\bdb\[\s*['"]([^'"]+)['"]\s*\]/.exec(mqlText);
  if (bracket?.[1]) return bracket[1];

  const dotted = /\bdb\.([A-Za-z_$][A-Za-z0-9_$.]*)\.[A-Za-z_$][A-Za-z0-9_$]*\s*\(/.exec(
    mqlText,
  );
  if (dotted?.[1]) return dotted[1];

  return null;
}

export function getMongoCompletionsAt(
  mqlText: string,
  pos: number,
  catalog: MongoSchemaCatalog,
  targetCollection?: string | null,
): Completion[] {
  const before = mqlText.slice(0, pos);

  // 1. Typing a `$` operator (e.g. `{ $m`, `[{ $`, or `"$`)
  if (/\$[A-Za-z0-9_]*$/.test(before)) {
    return MQL_OPERATORS.map((op) => ({
      label: op.label,
      type: "keyword",
      detail: op.detail,
      boost: 30,
    }));
  }

  // 2. Chained cursor method after `.find(...)...`
  if (
    /\.find\s*\([^;]*\)(?:\s*\.[A-Za-z_]+\s*\([^)]*\))*\s*\.[A-Za-z0-9_]*$/.test(
      before,
    )
  ) {
    return MQL_CURSOR_CHAINS.map((m) => ({
      label: m.label,
      type: "method",
      detail: m.detail,
      apply: m.apply,
      boost: 28,
    }));
  }

  // 3. Collection method position: `db.<col>.<method>` or `db.getCollection("x").<method>` or `db["x"].<method>`
  if (
    /\bdb(?:\.getCollection\(\s*['"][^'"]+['"]\s*\)|\[\s*['"][^'"]+['"]\s*\]|\.[A-Za-z_$][A-Za-z0-9_$.]*)\.[A-Za-z0-9_]*$/.test(
      before,
    )
  ) {
    return MQL_COLLECTION_METHODS.map((m) => ({
      label: m.label,
      type: "method",
      detail: m.detail,
      apply: m.apply,
      boost: 25,
    }));
  }

  // 4. Directly after `db.`: suggest collections + db commands
  if (/\bdb\.[A-Za-z0-9_]*$/.test(before)) {
    const out: Completion[] = catalog.collections.map((c) => ({
      label: c.name,
      type: "class",
      detail: c.database ? `${c.database} · collection` : "collection",
      boost: 22,
    }));
    for (const cmd of MQL_DB_COMMANDS) {
      out.push({
        label: cmd.label,
        type: "function",
        detail: cmd.detail,
        apply: cmd.apply,
        boost: 10,
      });
    }
    return out;
  }

  // 5. Inside document/pipeline args: suggest sampled fields + `$` operators + EJSON helpers
  const out: Completion[] = [];
  const activeColName =
    extractTargetCollectionName(mqlText) ??
    targetCollection?.split(".").pop()?.trim() ??
    null;
  const matchedCol = activeColName
    ? catalog.collections.find(
        (c) => c.name.toLowerCase() === activeColName.toLowerCase(),
      )
    : undefined;

  const targetCollections = matchedCol ? [matchedCol] : catalog.collections;
  const seenFields = new Set<string>();
  for (const col of targetCollections) {
    for (const field of col.fields) {
      if (seenFields.has(field.path)) continue;
      seenFields.add(field.path);
      const needsQuotes = field.path.includes(".");
      out.push({
        label: field.path,
        apply: needsQuotes ? `"${field.path}"` : field.path,
        type: "property",
        detail: `${col.name} · ${field.dataType}`,
        boost: matchedCol ? 20 : 12,
      });
    }
  }

  for (const helper of EJSON_HELPERS) {
    out.push({
      label: helper.label,
      type: "function",
      detail: helper.detail,
      apply: helper.apply,
      boost: 6,
    });
  }

  for (const op of MQL_OPERATORS) {
    out.push({
      label: op.label,
      type: "keyword",
      detail: op.detail,
      boost: 2,
    });
  }

  return out;
}

export function createMongoAutocompleteSource(
  catalogRef: { current: MongoSchemaCatalog },
  onLoadCollectionFieldsRef?: {
    current?: (
      collection: MongoCollectionSuggestion,
    ) => Promise<MongoFieldSuggestion[]>;
  },
  targetTableRef?: { current: string | null | undefined },
): CompletionSource {
  return (
    context: CompletionContext,
  ): CompletionResult | null | Promise<CompletionResult | null> => {
    const opMatch = context.matchBefore(/\$[A-Za-z0-9_]*/);
    const wordMatch = context.matchBefore(/[A-Za-z_][A-Za-z0-9_.]*/);
    const dotMatch = context.matchBefore(/\.[A-Za-z0-9_]*/);

    if (!opMatch && !wordMatch && !dotMatch && !context.explicit) {
      return null;
    }

    let from = context.pos;
    if (opMatch) {
      from = opMatch.from;
    } else if (dotMatch) {
      from = dotMatch.from + 1;
    } else if (wordMatch) {
      const parts = wordMatch.text.split(".");
      from = wordMatch.to - (parts[parts.length - 1]?.length ?? 0);
    }

    const docText = context.state.doc.toString();
    const activeTargetTable = targetTableRef?.current ?? null;
    const loader = onLoadCollectionFieldsRef?.current;
    const activeColName =
      extractTargetCollectionName(docText) ??
      activeTargetTable?.split(".").pop()?.trim() ??
      null;
    const targetCol = activeColName
      ? catalogRef.current.collections.find(
          (c) => c.name.toLowerCase() === activeColName.toLowerCase(),
        )
      : undefined;

    if (
      loader &&
      targetCol &&
      targetCol.fields.length === 0 &&
      targetCol.nodeId &&
      !opMatch &&
      !dotMatch
    ) {
      return (async (): Promise<CompletionResult | null> => {
        const fields = await loader(targetCol).catch(
          () => [] as MongoFieldSuggestion[],
        );
        if (context.aborted) {
          return null;
        }
        const latestCatalog = catalogRef.current;
        const effectiveCatalog: MongoSchemaCatalog =
          fields.length > 0
            ? {
                collections: latestCatalog.collections.map((c) =>
                  c.nodeId === targetCol.nodeId && c.fields.length === 0
                    ? { ...c, fields }
                    : c,
                ),
              }
            : latestCatalog;

        const options = getMongoCompletionsAt(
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
          validFor: /^[$A-Za-z0-9_]*$/,
        };
      })();
    }

    const options = getMongoCompletionsAt(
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
      validFor: /^[$A-Za-z0-9_]*$/,
    };
  };
}
