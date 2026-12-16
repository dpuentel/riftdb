import { formatCellValue } from "@/lib/cellFormat";
import { formatJsonPretty } from "@/lib/formatters";
import type {
  BuiltInDecoderKind,
  CellValue,
  ColumnDecoderAssignment,
  CustomDecoderScript,
} from "@/types";

export interface DecoderExecutionResult {
  ok: boolean;
  decoded: string;
  isJson: boolean;
  error: string | null;
  activeLabel: string;
}

const DECODER_CACHE_LIMIT = 2000;
const decoderResultCache = new Map<string, DecoderExecutionResult>();

export function clearDecoderCache(): void {
  decoderResultCache.clear();
}

export function getDecoderLabel(
  assignment: ColumnDecoderAssignment | null | undefined,
  scripts: CustomDecoderScript[],
): string {
  if (!assignment || assignment.kind === "none") return "Raw";
  switch (assignment.kind) {
    case "base64_utf8":
      return "Base64 → UTF-8";
    case "base64_json":
      return "Base64 → JSON";
    case "base64_hex":
      return "Base64 → Hex";
    case "script": {
      const script = scripts.find((s) => s.id === assignment.scriptId);
      return script ? `Script: ${script.name}` : "Missing Script";
    }
  }
}

export function assignmentKey(assignment: ColumnDecoderAssignment): string {
  return assignment.kind === "script"
    ? `script:${assignment.scriptId}`
    : assignment.kind;
}

/** Extracts raw text candidate for Base64 decoding from String, Bytes, or fallback display. */
function extractBase64Source(cell: CellValue): string | null {
  if (cell.kind === "null") return null;
  if (cell.kind === "string" || cell.kind === "json") {
    return cell.value;
  }
  return formatCellValue(cell);
}

/** Decodes standard or URL-safe Base64 (with optional missing padding) into bytes. */
export function decodeBase64ToBytes(raw: string): Uint8Array {
  const cleaned = raw.replace(/\s+/g, "");
  if (cleaned.length === 0) {
    return new Uint8Array(0);
  }
  let standard = cleaned.replace(/-/g, "+").replace(/_/g, "/");
  const mod = standard.length % 4;
  if (mod === 1) {
    throw new Error("Invalid Base64 length.");
  }
  if (mod === 2) standard += "==";
  else if (mod === 3) standard += "=";

  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(standard)) {
    throw new Error("Input contains invalid Base64 characters.");
  }

  let binary: string;
  if (typeof atob === "function") {
    binary = atob(standard);
  } else {
    binary = Buffer.from(standard, "base64").toString("binary");
  }
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, "0").toUpperCase())
    .join(" ");
}

function looksMostlyPrintableUtf8(text: string): boolean {
  if (text.includes("\uFFFD")) return false;
  let controlCount = 0;
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code < 32 && code !== 9 && code !== 10 && code !== 13) {
      controlCount += 1;
    }
  }
  return controlCount === 0;
}

export function decodeBuiltIn(
  cell: CellValue,
  kind: BuiltInDecoderKind,
): DecoderExecutionResult {
  const activeLabel = getDecoderLabel({ kind }, []);
  if (kind === "none") {
    return {
      ok: true,
      decoded: formatCellValue(cell),
      isJson: cell.kind === "json",
      error: null,
      activeLabel,
    };
  }
  if (cell.kind === "null") {
    return {
      ok: true,
      decoded: "NULL",
      isJson: false,
      error: null,
      activeLabel,
    };
  }

  const raw = extractBase64Source(cell) ?? "";
  try {
    const bytes = decodeBase64ToBytes(raw);
    if (kind === "base64_hex") {
      return {
        ok: true,
        decoded:
          bytes.length === 0
            ? "(0 bytes)"
            : `${bytesToHex(bytes)} (${bytes.length} bytes)`,
        isJson: false,
        error: null,
        activeLabel,
      };
    }

    const utf8 = new TextDecoder("utf-8", { fatal: false }).decode(bytes);
    if (kind === "base64_json") {
      const pretty = formatJsonPretty(utf8);
      if (!pretty.valid) {
        return {
          ok: false,
          decoded: utf8,
          isJson: false,
          error: "Decoded Base64 payload is not valid JSON.",
          activeLabel,
        };
      }
      return {
        ok: true,
        decoded: pretty.formatted,
        isJson: true,
        error: null,
        activeLabel,
      };
    }

    if (!looksMostlyPrintableUtf8(utf8)) {
      return {
        ok: true,
        decoded: `[binary ${bytes.length} bytes] ${bytesToHex(bytes.slice(0, 32))}${bytes.length > 32 ? " …" : ""}`,
        isJson: false,
        error: null,
        activeLabel,
      };
    }
    const prettyCheck = formatJsonPretty(utf8);
    return {
      ok: true,
      decoded: utf8,
      isJson: prettyCheck.valid,
      error: null,
      activeLabel,
    };
  } catch (err) {
    return {
      ok: false,
      decoded: formatCellValue(cell),
      isJson: false,
      error: err instanceof Error ? err.message : String(err),
      activeLabel,
    };
  }
}

/**
 * Strips common TypeScript-only constructs (`interface`, `type` aliases, parameter/return
 * type annotations, simple variable type annotations, and `as Type` assertions) so user-authored
 * TS decoder scripts execute cleanly without external compiler bloat.
 */
export function stripTypeScriptForDecoder(code: string): string {
  let out = code
    .replace(/^\s*(?:export\s+)?interface\s+\w+[^{]*\{[^}]*\}\s*;?/gm, "")
    .replace(/^\s*(?:export\s+)?type\s+\w+\s*=\s*[^;\n]+;?/gm, "");

  // Parameter type annotations: `(a: string, b?: number) =>` or `function decode(a: string)`
  out = out.replace(
    /(\b[A-Za-z_$][\w$]*)\s*\??\s*:\s*(?:Record<[^)>]+>|Array<[^)>]+>|Promise<[^)>]+>|[A-Za-z_$][\w$.[\]| &\s<>]*?)(?=\s*[,)=])/g,
    "$1",
  );

  // Arrow/function return type annotations before `{` or `=>`
  out = out.replace(
    /\)\s*:\s*(?:Record<[^=>{]+>|Array<[^=>{]+>|[A-Za-z_$][\w$.[\]| &\s<>]*?)(?=\s*(?:=>|\{))/g,
    ") ",
  );

  // `const x: Type = ...` or `let x: Type = ...`
  out = out.replace(
    /\b(const|let|var)\s+([A-Za-z_$][\w$]*)\s*:\s*[^=;\n]+=/g,
    "$1 $2 =",
  );

  // Non-null / `as Type` assertions
  out = out.replace(/\s+as\s+(?:const|[A-Za-z_$][\w$.[\]<>| &]*)/g, "");
  return out.trim();
}

function buildDecoderBody(transpiledCode: string): string {
  const trimmed = transpiledCode.trim();
  if (
    /^\s*(?:async\s+)?(?:function\b|\([^)]*\)\s*=>|[A-Za-z_$][\w$]*\s*=>)/.test(
      trimmed,
    )
  ) {
    return `
      const __decodeFn = (${trimmed});
      if (typeof __decodeFn !== "function") {
        throw new Error("Decoder script must evaluate to a function (value, row, column) => result.");
      }
      return __decodeFn(value, row, column);
    `;
  }
  return trimmed;
}

const DEFAULT_DECODER_TEMPLATE = `// Return decoded string or JSON object
(value: string, row: Record<string, unknown>, column: string) => {
  if (!value) return "";
  const raw = atob(value.trim());
  return raw;
}`;

export { DEFAULT_DECODER_TEMPLATE };

const BLOCKED_GLOBALS = [
  "window",
  "document",
  "self",
  "globalThis",
  "fetch",
  "XMLHttpRequest",
  "WebSocket",
  "EventSource",
  "localStorage",
  "sessionStorage",
  "indexedDB",
  "caches",
  "navigator",
  "location",
  "history",
  "process",
  "require",
  "importScripts",
  "__TAURI__",
  "__TAURI_INTERNALS__",
] as const;

export function cellToPlainJsValue(cell: CellValue): unknown {
  switch (cell.kind) {
    case "null":
      return null;
    case "bool":
    case "float64":
      return cell.value;
    case "int64":
    case "decimal":
    case "string":
    case "temporal":
    case "uuid":
    case "object_id":
      return cell.value;
    case "json":
      try {
        return JSON.parse(cell.value);
      } catch {
        return cell.value;
      }
    case "bytes":
      return cell.value;
    case "array":
      return cell.value.map(cellToPlainJsValue);
  }
}

export function evaluateCustomDecoderSync(
  script: CustomDecoderScript,
  cell: CellValue,
  rowObj: Record<string, unknown>,
  columnName: string,
): DecoderExecutionResult {
  const activeLabel = `Script: ${script.name}`;
  if (cell.kind === "null") {
    return {
      ok: true,
      decoded: "NULL",
      isJson: false,
      error: null,
      activeLabel,
    };
  }

  const transpiled =
    script.language === "ts"
      ? stripTypeScriptForDecoder(script.code)
      : script.code;
  const body = buildDecoderBody(transpiled);
  const inputVal = cellToPlainJsValue(cell);

  try {
    // Freeze passed row object to avoid mutating grid state
    const safeRow = Object.freeze({ ...rowObj });
    const argNames = [
      "value",
      "row",
      "column",
      "decodeBase64",
      "atob",
      "btoa",
      "TextDecoder",
      "TextEncoder",
      ...BLOCKED_GLOBALS,
    ];
    const argValues: unknown[] = [
      inputVal,
      safeRow,
      columnName,
      (s: string) => new TextDecoder("utf-8").decode(decodeBase64ToBytes(s)),
      typeof atob === "function"
        ? atob
        : (s: string) => Buffer.from(s, "base64").toString("binary"),
      typeof btoa === "function"
        ? btoa
        : (s: string) => Buffer.from(s, "binary").toString("base64"),
      TextDecoder,
      TextEncoder,
      ...BLOCKED_GLOBALS.map(() => undefined),
    ];

    const fn = new Function(...argNames, `"use strict";\n${body}`);
    const result = fn(...argValues);

    if (result === null || result === undefined) {
      return {
        ok: true,
        decoded: result === null ? "NULL" : "",
        isJson: false,
        error: null,
        activeLabel,
      };
    }
    if (typeof result === "object") {
      return {
        ok: true,
        decoded: JSON.stringify(result, null, 2),
        isJson: true,
        error: null,
        activeLabel,
      };
    }
    const text = String(result);
    const prettyCheck = formatJsonPretty(text);
    return {
      ok: true,
      decoded: text,
      isJson: prettyCheck.valid,
      error: null,
      activeLabel,
    };
  } catch (err) {
    return {
      ok: false,
      decoded: formatCellValue(cell),
      isJson: false,
      error: err instanceof Error ? err.message : String(err),
      activeLabel,
    };
  }
}

/**
 * Isolated Web Worker execution with hard timeout termination for untrusted/user scripts
 * inside interactive panels like CellInspector and DecoderScriptModal playground.
 */
export async function evaluateCustomDecoderIsolated(
  script: CustomDecoderScript,
  cell: CellValue,
  rowObj: Record<string, unknown>,
  columnName: string,
  timeoutMs = 250,
): Promise<DecoderExecutionResult> {
  if (typeof Worker === "undefined" || typeof Blob === "undefined") {
    return evaluateCustomDecoderSync(script, cell, rowObj, columnName);
  }

  const transpiled =
    script.language === "ts"
      ? stripTypeScriptForDecoder(script.code)
      : script.code;
  const body = buildDecoderBody(transpiled);
  const workerSource = `
    self.onmessage = function (ev) {
      var data = ev.data;
      try {
        var decodeBase64 = function (s) {
          var std = String(s || "").replace(/\\s+/g, "").replace(/-/g, "+").replace(/_/g, "/");
          while (std.length % 4) std += "=";
          var bin = atob(std);
          var bytes = new Uint8Array(bin.length);
          for (var i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
          return new TextDecoder("utf-8").decode(bytes);
        };
        var fn = new Function(
          "value", "row", "column", "decodeBase64",
          "window", "document", "self", "globalThis", "fetch", "XMLHttpRequest",
          "WebSocket", "EventSource", "importScripts", "indexedDB", "caches",
          "navigator", "localStorage", "sessionStorage",
          '"use strict";\\n' + data.body
        );
        var res = fn(data.value, data.row, data.column, decodeBase64);
        self.postMessage({ ok: true, result: res });
      } catch (err) {
        self.postMessage({ ok: false, error: err && err.message ? err.message : String(err) });
      }
    };
  `;

  const blobUrl = URL.createObjectURL(
    new Blob([workerSource], { type: "application/javascript" }),
  );
  const worker = new Worker(blobUrl);
  const activeLabel = `Script: ${script.name}`;

  return new Promise<DecoderExecutionResult>((resolve) => {
    const timer = setTimeout(() => {
      worker.terminate();
      URL.revokeObjectURL(blobUrl);
      resolve({
        ok: false,
        decoded: formatCellValue(cell),
        isJson: false,
        error: `Decoder script timed out after ${timeoutMs} ms.`,
        activeLabel,
      });
    }, timeoutMs);

    worker.onmessage = (ev) => {
      clearTimeout(timer);
      worker.terminate();
      URL.revokeObjectURL(blobUrl);
      const payload = ev.data as
        | { ok: true; result: unknown }
        | { ok: false; error: string };
      if (!payload.ok) {
        resolve({
          ok: false,
          decoded: formatCellValue(cell),
          isJson: false,
          error: payload.error,
          activeLabel,
        });
        return;
      }
      if (payload.result === null || payload.result === undefined) {
        resolve({
          ok: true,
          decoded: payload.result === null ? "NULL" : "",
          isJson: false,
          error: null,
          activeLabel,
        });
        return;
      }
      if (typeof payload.result === "object") {
        resolve({
          ok: true,
          decoded: JSON.stringify(payload.result, null, 2),
          isJson: true,
          error: null,
          activeLabel,
        });
        return;
      }
      const text = String(payload.result);
      resolve({
        ok: true,
        decoded: text,
        isJson: formatJsonPretty(text).valid,
        error: null,
        activeLabel,
      });
    };

    worker.onerror = (ev) => {
      clearTimeout(timer);
      worker.terminate();
      URL.revokeObjectURL(blobUrl);
      resolve({
        ok: false,
        decoded: formatCellValue(cell),
        isJson: false,
        error: ev.message || "Worker decoder execution error.",
        activeLabel,
      });
    };

    worker.postMessage({
      body,
      value: cellToPlainJsValue(cell),
      row: rowObj,
      column: columnName,
    });
  });
}

export function decodeCellValue(
  cell: CellValue,
  assignment: ColumnDecoderAssignment | null | undefined,
  scripts: CustomDecoderScript[],
  columnName: string,
  rowObj: Record<string, unknown> = {},
): DecoderExecutionResult {
  if (!assignment || assignment.kind === "none") {
    return decodeBuiltIn(cell, "none");
  }

  const rawKey =
    cell.kind === "string" || cell.kind === "json"
      ? cell.value
      : formatCellValue(cell);
  const scriptStamp =
    assignment.kind === "script"
      ? (scripts.find((s) => s.id === assignment.scriptId)?.updated_at ?? "missing")
      : "";
  const canCache = assignment.kind !== "script" || Object.keys(rowObj).length === 0;
  const cacheKey = `${assignmentKey(assignment)}::${scriptStamp}::${cell.kind}::${rawKey}`;

  if (canCache) {
    const cached = decoderResultCache.get(cacheKey);
    if (cached) return cached;
  }

  let result: DecoderExecutionResult;
  if (assignment.kind === "script") {
    const script = scripts.find((s) => s.id === assignment.scriptId);
    if (!script) {
      result = {
        ok: false,
        decoded: formatCellValue(cell),
        isJson: false,
        error: "Assigned decoder script no longer exists.",
        activeLabel: "Missing Script",
      };
    } else {
      result = evaluateCustomDecoderSync(script, cell, rowObj, columnName);
    }
  } else {
    result = decodeBuiltIn(cell, assignment.kind);
  }

  if (canCache) {
    if (decoderResultCache.size >= DECODER_CACHE_LIMIT) {
      decoderResultCache.clear();
    }
    decoderResultCache.set(cacheKey, result);
  }
  return result;
}
