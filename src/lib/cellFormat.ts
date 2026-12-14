import type { CellValue } from "@/types";

const INT64_MIN = -9223372036854775808n;
const INT64_MAX = 9223372036854775807n;
const DECIMAL_RE = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/;
const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const OBJECT_ID_RE = /^[0-9a-f]{24}$/i;

export type CellParseResult =
  | { ok: true; value: CellValue }
  | { ok: false; error: string };

/** Formats any CellValue into a lossless display string. */
export function formatCellValue(cell: CellValue): string {
  switch (cell.kind) {
    case "null":
      return "NULL";
    case "bool":
      return cell.value ? "true" : "false";
    case "int64":
    case "decimal":
    case "string":
    case "temporal":
    case "uuid":
    case "json":
    case "object_id":
      return cell.value;
    case "float64":
      return Object.is(cell.value, -0) ? "0" : String(cell.value);
    case "bytes":
      return `${cell.value.preview} (${cell.value.byte_len} bytes)`;
    case "array":
      return `[${cell.value.map(formatCellValue).join(", ")}]`;
  }
}

export function getCellTypeBadge(cell: CellValue): string {
  switch (cell.kind) {
    case "null":
      return "NULL";
    case "bool":
      return "BOOL";
    case "int64":
      return "INT64";
    case "float64":
      return "FLOAT";
    case "decimal":
      return "DECIMAL";
    case "string":
      return "TEXT";
    case "bytes":
      return "BYTES";
    case "temporal":
      return "TIME";
    case "uuid":
      return "UUID";
    case "json":
      return "JSON";
    case "object_id":
      return "ObjectId";
    case "array":
      return "ARRAY";
  }
}

export function isNumericCell(cell: CellValue): boolean {
  return (
    cell.kind === "int64" ||
    cell.kind === "float64" ||
    cell.kind === "decimal"
  );
}

export function cellValuesEqual(a: CellValue, b: CellValue): boolean {
  if (a.kind !== b.kind) {
    return false;
  }
  switch (a.kind) {
    case "null":
      return true;
    case "bool":
    case "int64":
    case "decimal":
    case "string":
    case "temporal":
    case "uuid":
    case "json":
    case "object_id":
      return a.value === (b as typeof a).value;
    case "float64": {
      const bVal = (b as typeof a).value;
      return (Number.isNaN(a.value) && Number.isNaN(bVal)) || a.value === bVal;
    }
    case "bytes": {
      const bVal = (b as typeof a).value;
      return (
        a.value.preview === bVal.preview && a.value.byte_len === bVal.byte_len
      );
    }
    case "array": {
      const bArr = (b as typeof a).value;
      if (a.value.length !== bArr.length) {
        return false;
      }
      return a.value.every((item, idx) => {
        const other = bArr[idx];
        return other !== undefined && cellValuesEqual(item, other);
      });
    }
  }
}

/**
 * Validates and converts user-edited text back into a lossless CellValue
 * without coercing 64-bit integers or decimals into JS floats.
 */
export function parseEditedCellInput(
  input: string,
  targetKind: CellValue["kind"],
): CellParseResult {
  const trimmed = input.trim();

  switch (targetKind) {
    case "null":
      return { ok: true, value: { kind: "null" } };

    case "bool": {
      const lower = trimmed.toLowerCase();
      if (lower === "true" || lower === "1" || lower === "t") {
        return { ok: true, value: { kind: "bool", value: true } };
      }
      if (lower === "false" || lower === "0" || lower === "f") {
        return { ok: true, value: { kind: "bool", value: false } };
      }
      return { ok: false, error: "Expected boolean value (true or false)." };
    }

    case "int64": {
      if (!/^[+-]?\d+$/.test(trimmed)) {
        return { ok: false, error: "Expected signed 64-bit integer." };
      }
      try {
        const parsed = BigInt(trimmed);
        if (parsed < INT64_MIN || parsed > INT64_MAX) {
          return {
            ok: false,
            error: "Integer exceeds signed 64-bit range.",
          };
        }
        return { ok: true, value: { kind: "int64", value: parsed.toString() } };
      } catch {
        return { ok: false, error: "Invalid integer value." };
      }
    }

    case "float64": {
      if (trimmed.length === 0) {
        return { ok: false, error: "Expected floating-point number." };
      }
      const parsed = Number(trimmed);
      if (!Number.isFinite(parsed)) {
        return { ok: false, error: "Expected finite floating-point number." };
      }
      return { ok: true, value: { kind: "float64", value: parsed } };
    }

    case "decimal": {
      if (!DECIMAL_RE.test(trimmed)) {
        return { ok: false, error: "Expected valid decimal representation." };
      }
      const normalized = trimmed.startsWith("+") ? trimmed.slice(1) : trimmed;
      return { ok: true, value: { kind: "decimal", value: normalized } };
    }

    case "uuid": {
      if (!UUID_RE.test(trimmed)) {
        return { ok: false, error: "Expected canonical UUID." };
      }
      return {
        ok: true,
        value: { kind: "uuid", value: trimmed.toLowerCase() },
      };
    }

    case "object_id": {
      if (!OBJECT_ID_RE.test(trimmed)) {
        return { ok: false, error: "Expected 24-character hex ObjectId." };
      }
      return {
        ok: true,
        value: { kind: "object_id", value: trimmed.toLowerCase() },
      };
    }

    case "json": {
      try {
        JSON.parse(input);
        return { ok: true, value: { kind: "json", value: input } };
      } catch {
        return { ok: false, error: "Invalid JSON syntax." };
      }
    }

    case "temporal": {
      if (trimmed.length === 0) {
        return { ok: false, error: "Temporal value cannot be empty." };
      }
      return { ok: true, value: { kind: "temporal", value: trimmed } };
    }

    case "string":
      return { ok: true, value: { kind: "string", value: input } };

    case "bytes":
    case "array":
      return {
        ok: false,
        error: `Inline editing is not supported for ${targetKind} values.`,
      };
  }
}
