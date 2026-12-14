import { format as formatSql } from "sql-formatter";
import { formatCellValue, isNumericCell } from "@/lib/cellFormat";
import type { CellValue, ColumnMeta, EngineKind } from "@/types";

const STRICT_JSON_NUMBER_RE = /^-?(?:0|[1-9]\d*)(?:\.\d+)?$/;

export function formatCellForClipboard(cell: CellValue): string {
  switch (cell.kind) {
    case "null":
      return "NULL";
    case "bool":
      return cell.value ? "true" : "false";
    case "bytes":
      return cell.value.preview;
    default:
      return formatCellValue(cell);
  }
}

function escapeCsvField(raw: string): string {
  if (
    raw.includes(",") ||
    raw.includes('"') ||
    raw.includes("\n") ||
    raw.includes("\r")
  ) {
    return `"${raw.replace(/"/g, '""')}"`;
  }
  return raw;
}

function cellToCsvString(cell: CellValue): string {
  if (cell.kind === "null") {
    return "";
  }
  return formatCellForClipboard(cell);
}

export function serializeRowsAsCsv(
  columns: ColumnMeta[],
  rows: CellValue[][],
): string {
  const header = columns.map((c) => escapeCsvField(c.name)).join(",");
  const lines = rows.map((row) =>
    columns
      .map((_, colIdx) => {
        const cell = row[colIdx] ?? { kind: "null" as const };
        return escapeCsvField(cellToCsvString(cell));
      })
      .join(","),
  );
  return [header, ...lines].join("\n");
}

function cellToJsonLiteral(cell: CellValue): string {
  switch (cell.kind) {
    case "null":
      return "null";
    case "bool":
      return cell.value ? "true" : "false";
    case "int64":
    case "decimal":
      if (STRICT_JSON_NUMBER_RE.test(cell.value)) {
        return cell.value;
      }
      return JSON.stringify(cell.value);
    case "float64":
      return Number.isFinite(cell.value)
        ? String(cell.value)
        : JSON.stringify(String(cell.value));
    case "json":
      try {
        JSON.parse(cell.value);
        return cell.value.trim();
      } catch {
        return JSON.stringify(cell.value);
      }
    case "bytes":
      return JSON.stringify({
        preview: cell.value.preview,
        byte_len: cell.value.byte_len,
      });
    case "array":
      return `[${cell.value.map(cellToJsonLiteral).join(", ")}]`;
    case "string":
    case "temporal":
    case "uuid":
    case "object_id":
      return JSON.stringify(cell.value);
  }
}

export function serializeRowsAsJson(
  columns: ColumnMeta[],
  rows: CellValue[][],
): string {
  if (rows.length === 0) {
    return "[]";
  }
  const items = rows.map((row) => {
    const props = columns.map((col, idx) => {
      const cell = row[idx] ?? { kind: "null" as const };
      return `    ${JSON.stringify(col.name)}: ${cellToJsonLiteral(cell)}`;
    });
    return `  {\n${props.join(",\n")}\n  }`;
  });
  return `[\n${items.join(",\n")}\n]`;
}

function escapeMarkdownCell(raw: string): string {
  return raw.replace(/\|/g, "\\|").replace(/\r?\n/g, "<br>");
}

export function serializeRowsAsMarkdown(
  columns: ColumnMeta[],
  rows: CellValue[][],
): string {
  if (columns.length === 0) {
    return "";
  }
  const header = `| ${columns.map((c) => escapeMarkdownCell(c.name)).join(" | ")} |`;
  const align = columns.map((_, idx) => {
    const firstNonNull = rows
      .map((r) => r[idx])
      .find((c) => c && c.kind !== "null");
    return firstNonNull && isNumericCell(firstNonNull) ? "---:" : "---";
  });
  const divider = `| ${align.join(" | ")} |`;
  const body = rows.map(
    (row) =>
      `| ${columns
        .map((_, idx) => {
          const cell = row[idx] ?? { kind: "null" as const };
          return escapeMarkdownCell(formatCellValue(cell));
        })
        .join(" | ")} |`,
  );
  return [header, divider, ...body].join("\n");
}

function quoteSqlIdentifier(name: string, engine?: EngineKind | null): string {
  if (engine === "mysql" || engine === "mariadb") {
    return `\`${name.replace(/`/g, "``")}\``;
  }
  return `"${name.replace(/"/g, '""')}"`;
}

function quoteQualifiedSqlTable(
  tableName: string,
  engine?: EngineKind | null,
): string {
  const trimmed = tableName.trim() || "results";
  if (trimmed.includes(".")) {
    return trimmed
      .split(".")
      .map((part) => quoteSqlIdentifier(part, engine))
      .join(".");
  }
  return quoteSqlIdentifier(trimmed, engine);
}

function cellToSqlLiteral(cell: CellValue): string {
  switch (cell.kind) {
    case "null":
      return "NULL";
    case "bool":
      return cell.value ? "TRUE" : "FALSE";
    case "int64":
    case "decimal":
      if (STRICT_JSON_NUMBER_RE.test(cell.value)) {
        return cell.value;
      }
      return `'${cell.value.replace(/'/g, "''")}'`;
    case "float64":
      return Number.isFinite(cell.value)
        ? String(cell.value)
        : `'${String(cell.value)}'`;
    case "bytes":
      return `'${cell.value.preview.replace(/'/g, "''")}'`;
    default: {
      const text = formatCellValue(cell);
      return `'${text.replace(/'/g, "''")}'`;
    }
  }
}

export function serializeRowsAsSqlInsert(
  tableName: string,
  columns: ColumnMeta[],
  rows: CellValue[][],
  engine?: EngineKind | null,
): string {
  if (columns.length === 0 || rows.length === 0) {
    return "";
  }
  const target = quoteQualifiedSqlTable(tableName, engine);
  const colList = columns
    .map((c) => quoteSqlIdentifier(c.name, engine))
    .join(", ");

  return rows
    .map((row) => {
      const vals = columns
        .map((_, idx) =>
          cellToSqlLiteral(row[idx] ?? { kind: "null" as const }),
        )
        .join(", ");
      return `INSERT INTO ${target} (${colList}) VALUES (${vals});`;
    })
    .join("\n");
}

export function formatJsonPretty(raw: string): {
  formatted: string;
  valid: boolean;
} {
  try {
    const parsed: unknown = JSON.parse(raw);
    return {
      formatted: JSON.stringify(parsed, null, 2),
      valid: true,
    };
  } catch {
    return {
      formatted: raw,
      valid: false,
    };
  }
}

export async function copyTextToClipboard(text: string): Promise<boolean> {
  if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      return false;
    }
  }
  return false;
}

export function formatSqlQuery(
  sqlText: string,
  engine?: EngineKind | null,
): string {
  const trimmed = sqlText.trim();
  if (!trimmed) return "";
  if (engine === "mongo" || engine === "redis") {
    return trimmed;
  }

  const language =
    engine === "postgres"
      ? "postgresql"
      : engine === "mysql"
        ? "mysql"
        : engine === "mariadb"
          ? "mariadb"
          : "sql";

  try {
    return formatSql(trimmed, {
      language,
      keywordCase: "upper",
      tabWidth: 2,
    });
  } catch {
    return trimmed;
  }
}
