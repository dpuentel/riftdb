import { extractTableAliases } from "@/components/editor/sqlAutocomplete";
import type { EngineKind } from "@/types";

/**
 * Infers the primary table or collection targeted by the current query text.
 * Returns `null` for Redis or statements without an identifiable table reference.
 */
export function inferPrimaryTableFromQuery(
  query: string,
  engine: EngineKind | null,
): string | null {
  const trimmed = query.trim();
  if (!trimmed || engine === "redis") {
    return null;
  }

  if (engine === "mongo") {
    const getCol = /\bdb\.getCollection\(\s*['"]([^'"]+)['"]\s*\)/.exec(trimmed);
    if (getCol?.[1]) return getCol[1];

    const bracket = /\bdb\[\s*['"]([^'"]+)['"]\s*\]/.exec(trimmed);
    if (bracket?.[1]) return bracket[1];

    const dotted =
      /\bdb\.([A-Za-z_$][A-Za-z0-9_$.]*)\.[A-Za-z_$][A-Za-z0-9_$]*\s*\(/.exec(
        trimmed,
      );
    if (dotted?.[1]) return dotted[1];

    return null;
  }

  const aliases = extractTableAliases(trimmed);
  for (const ref of aliases.values()) {
    if (!ref.table) continue;
    return ref.schema ? `${ref.schema}.${ref.table}` : ref.table;
  }

  return null;
}

/**
 * Generates a ready-to-run starter query for a visually selected table or collection.
 */
export function buildTemplateQueryForTable(
  tableName: string,
  engine: EngineKind | null,
  limit = 100,
): string {
  const safeLimit = Math.max(1, Math.round(limit));
  if (engine === "mongo") {
    if (/^[A-Za-z_$][A-Za-z0-9_$]*$/.test(tableName)) {
      return `db.${tableName}.find({}).limit(${safeLimit})`;
    }
    return `db.getCollection(${JSON.stringify(tableName)}).find({}).limit(${safeLimit})`;
  }

  return `SELECT *\nFROM ${tableName}\nLIMIT ${safeLimit};`;
}
