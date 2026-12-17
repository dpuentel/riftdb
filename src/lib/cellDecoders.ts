import { transform } from "sucrase";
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
 * Transforms TypeScript decoder scripts into standard JavaScript using `sucrase`
 * so complex type aliases, index signatures, generics, and unions work reliably
 * without corrupting string literals or comments.
 */
export function stripTypeScriptForDecoder(code: string): string {
  const result = transform(code, {
    transforms: ["typescript"],
    disableESTransforms: true,
  });
  return result.code.trim();
}

function skipWsAndComments(
  code: string,
  startPos: number,
  skipSemis = false,
): number {
  let i = startPos;
  while (i < code.length) {
    const ch = code[i]!;
    if (ch === " " || ch === "\t" || ch === "\r" || ch === "\n") {
      i += 1;
      continue;
    }
    if (skipSemis && ch === ";") {
      i += 1;
      continue;
    }
    if (ch === "/" && code[i + 1] === "/") {
      i += 2;
      while (i < code.length && code[i] !== "\n") {
        i += 1;
      }
      continue;
    }
    if (ch === "/" && code[i + 1] === "*") {
      i += 2;
      while (
        i < code.length &&
        !(code[i] === "*" && code[i + 1] === "/")
      ) {
        i += 1;
      }
      i = i < code.length ? i + 2 : code.length;
      continue;
    }
    break;
  }
  return i;
}

function skipQuotedLiteral(code: string, startPos: number): number {
  const quote = code[startPos]!;
  let i = startPos + 1;
  while (i < code.length) {
    const ch = code[i]!;
    if (ch === "\\") {
      i += 2;
      continue;
    }
    if (quote === "`" && ch === "$" && code[i + 1] === "{") {
      const innerEnd = scanBalancedPair(code, i + 1, "{", "}");
      i = innerEnd > i + 1 ? innerEnd : i + 2;
      continue;
    }
    if (ch === quote) {
      return i + 1;
    }
    i += 1;
  }
  return code.length;
}

function skipRegexLiteral(code: string, startPos: number): number {
  let i = startPos + 1;
  let inClass = false;
  while (i < code.length) {
    const ch = code[i]!;
    if (ch === "\\") {
      i += 2;
      continue;
    }
    if (ch === "[" && !inClass) {
      inClass = true;
      i += 1;
      continue;
    }
    if (ch === "]" && inClass) {
      inClass = false;
      i += 1;
      continue;
    }
    if (ch === "\n" || ch === "\r") {
      return startPos + 1;
    }
    if (ch === "/" && !inClass) {
      i += 1;
      while (i < code.length && /[A-Za-z]/.test(code[i]!)) {
        i += 1;
      }
      return i;
    }
    i += 1;
  }
  return code.length;
}

function canSlashStartRegex(prevChar: string | null, prevWord: string): boolean {
  if (prevWord === "return" || prevWord === "throw" || prevWord === "typeof") {
    return true;
  }
  if (!prevChar) return true;
  return "(=[,:;!?&|+-*%^~{}<>".includes(prevChar);
}

function scanBalancedPair(
  code: string,
  openPos: number,
  openChar: "(" | "{",
  closeChar: ")" | "}",
): number {
  let depth = 0;
  let i = openPos;
  let prevNonWs: string | null = null;
  let prevWord = "";

  while (i < code.length) {
    const ch = code[i]!;
    if (ch === " " || ch === "\t" || ch === "\r" || ch === "\n") {
      i += 1;
      continue;
    }
    if (ch === "/" && (code[i + 1] === "/" || code[i + 1] === "*")) {
      i = skipWsAndComments(code, i);
      continue;
    }
    if (ch === "'" || ch === '"' || ch === "`") {
      i = skipQuotedLiteral(code, i);
      prevNonWs = ch;
      prevWord = "";
      continue;
    }
    if (ch === "/" && canSlashStartRegex(prevNonWs, prevWord)) {
      i = skipRegexLiteral(code, i);
      prevNonWs = "/";
      prevWord = "";
      continue;
    }

    if (ch === openChar) {
      depth += 1;
      prevNonWs = ch;
      prevWord = "";
      i += 1;
      continue;
    }
    if (ch === closeChar) {
      depth -= 1;
      prevNonWs = ch;
      prevWord = "";
      i += 1;
      if (depth === 0) {
        return i;
      }
      continue;
    }

    if (/[A-Za-z_$]/.test(ch)) {
      let end = i + 1;
      while (end < code.length && /[\w$]/.test(code[end]!)) {
        end += 1;
      }
      prevWord = code.slice(i, end);
      prevNonWs = prevWord[prevWord.length - 1] ?? null;
      i = end;
      continue;
    }

    prevNonWs = ch;
    prevWord = "";
    i += 1;
  }

  return -1;
}

function scanConciseArrowEnd(code: string, exprStart: number): number {
  let parenDepth = 0;
  let braceDepth = 0;
  let bracketDepth = 0;
  let i = exprStart;
  let prevNonWs: string | null = null;
  let prevWord = "";

  while (i < code.length) {
    const ch = code[i]!;
    if (ch === " " || ch === "\t" || ch === "\r" || ch === "\n") {
      i += 1;
      continue;
    }
    if (ch === "/" && (code[i + 1] === "/" || code[i + 1] === "*")) {
      const afterComment = skipWsAndComments(code, i);
      if (parenDepth === 0 && braceDepth === 0 && bracketDepth === 0) {
        // Trim trailing comment once expression ends if followed only by ws/semis/comments
        const tailCheck = skipWsAndComments(code, afterComment, true);
        if (tailCheck >= code.length) {
          return i;
        }
      }
      i = afterComment;
      continue;
    }
    if (ch === "'" || ch === '"' || ch === "`") {
      i = skipQuotedLiteral(code, i);
      prevNonWs = ch;
      prevWord = "";
      continue;
    }
    if (ch === "/" && canSlashStartRegex(prevNonWs, prevWord)) {
      i = skipRegexLiteral(code, i);
      prevNonWs = "/";
      prevWord = "";
      continue;
    }

    if (ch === "(") parenDepth += 1;
    else if (ch === ")" && parenDepth > 0) parenDepth -= 1;
    else if (ch === "{") braceDepth += 1;
    else if (ch === "}" && braceDepth > 0) braceDepth -= 1;
    else if (ch === "[") bracketDepth += 1;
    else if (ch === "]" && bracketDepth > 0) bracketDepth -= 1;
    else if (
      ch === ";" &&
      parenDepth === 0 &&
      braceDepth === 0 &&
      bracketDepth === 0
    ) {
      return i;
    }

    if (/[A-Za-z_$]/.test(ch)) {
      let end = i + 1;
      while (end < code.length && /[\w$]/.test(code[end]!)) {
        end += 1;
      }
      prevWord = code.slice(i, end);
      prevNonWs = prevWord[prevWord.length - 1] ?? null;
      i = end;
      continue;
    }

    prevNonWs = ch;
    prevWord = "";
    i += 1;
  }

  return code.length;
}

function extractSingleDecoderFunction(code: string): string | null {
  let start = skipWsAndComments(code, 0, true);
  if (start >= code.length) return null;

  const exportMatch = /^export\s+default\s+/.exec(code.slice(start));
  if (exportMatch) {
    start = skipWsAndComments(code, start + exportMatch[0].length, true);
  }
  if (start >= code.length) return null;

  let cursor = start;
  const asyncMatch = /^async\s+/.exec(code.slice(cursor));
  if (asyncMatch) {
    cursor = skipWsAndComments(code, cursor + asyncMatch[0].length);
  }

  // Case 1: function / async function declaration or expression
  const fnKw = /^function\b/.exec(code.slice(cursor));
  if (fnKw) {
    let scan = cursor + fnKw[0].length;
    scan = skipWsAndComments(code, scan);
    if (code[scan] === "*") {
      scan = skipWsAndComments(code, scan + 1);
    }
    const nameMatch = /^[A-Za-z_$][\w$]*/.exec(code.slice(scan));
    if (nameMatch) {
      scan = skipWsAndComments(code, scan + nameMatch[0].length);
    }
    if (code[scan] !== "(") return null;
    const afterParams = scanBalancedPair(code, scan, "(", ")");
    if (afterParams < 0) return null;
    const braceStart = skipWsAndComments(code, afterParams);
    if (code[braceStart] !== "{") return null;
    const afterBody = scanBalancedPair(code, braceStart, "{", "}");
    if (afterBody < 0) return null;
    const tail = skipWsAndComments(code, afterBody, true);
    if (tail < code.length) return null;
    return code.slice(start, afterBody).trimEnd();
  }

  // Case 2: parenthesized arrow function `(params) => body`
  if (code[cursor] === "(") {
    const afterParams = scanBalancedPair(code, cursor, "(", ")");
    if (afterParams < 0) return null;
    const arrowPos = skipWsAndComments(code, afterParams);
    if (code.slice(arrowPos, arrowPos + 2) !== "=>") return null;
    const bodyStart = skipWsAndComments(code, arrowPos + 2);
    if (code[bodyStart] === "{") {
      const afterBody = scanBalancedPair(code, bodyStart, "{", "}");
      if (afterBody < 0) return null;
      const tail = skipWsAndComments(code, afterBody, true);
      if (tail < code.length) return null;
      return code.slice(start, afterBody).trimEnd();
    }
    const exprEnd = scanConciseArrowEnd(code, bodyStart);
    const tail = skipWsAndComments(code, exprEnd, true);
    if (tail < code.length) return null;
    return code.slice(start, exprEnd).trimEnd();
  }

  // Case 3: single-ident arrow function `value => body`
  const identMatch = /^[A-Za-z_$][\w$]*/.exec(code.slice(cursor));
  if (identMatch) {
    const arrowPos = skipWsAndComments(code, cursor + identMatch[0].length);
    if (code.slice(arrowPos, arrowPos + 2) !== "=>") return null;
    const bodyStart = skipWsAndComments(code, arrowPos + 2);
    if (code[bodyStart] === "{") {
      const afterBody = scanBalancedPair(code, bodyStart, "{", "}");
      if (afterBody < 0) return null;
      const tail = skipWsAndComments(code, afterBody, true);
      if (tail < code.length) return null;
      return code.slice(start, afterBody).trimEnd();
    }
    const exprEnd = scanConciseArrowEnd(code, bodyStart);
    const tail = skipWsAndComments(code, exprEnd, true);
    if (tail < code.length) return null;
    return code.slice(start, exprEnd).trimEnd();
  }

  return null;
}

export function buildDecoderBody(transpiledCode: string): string {
  const singleFn = extractSingleDecoderFunction(transpiledCode);
  if (singleFn) {
    return `
      const __decodeFn = (
${singleFn}
      );
      if (typeof __decodeFn !== "function") {
        throw new Error("Decoder script must evaluate to a function (value, row, column) => result.");
      }
      return __decodeFn(value, row, column);
    `;
  }
  return transpiledCode.trim();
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

  const inputVal = cellToPlainJsValue(cell);

  try {
    const transpiled =
      script.language === "ts"
        ? stripTypeScriptForDecoder(script.code)
        : script.code;
    const body = buildDecoderBody(transpiled);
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

  if (typeof Worker === "undefined" || typeof Blob === "undefined") {
    return evaluateCustomDecoderSync(script, cell, rowObj, columnName);
  }

  let blobUrl: string | null = null;
  let worker: Worker;
  try {
    const transpiled =
      script.language === "ts"
        ? stripTypeScriptForDecoder(script.code)
        : script.code;
    const body = buildDecoderBody(transpiled);
    const blockedArgsList = BLOCKED_GLOBALS.join(", ");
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
          var __runDecoder = function (
            value, row, column, decodeBase64, atob, btoa, TextDecoder, TextEncoder,
            ${blockedArgsList}
          ) {
            "use strict";
            ${body}
          };
          var res = __runDecoder(
            data.value, data.row, data.column, decodeBase64, atob, btoa, TextDecoder, TextEncoder
          );
          self.postMessage({ ok: true, result: res });
        } catch (err) {
          self.postMessage({ ok: false, error: err && err.message ? err.message : String(err) });
        }
      };
    `;

    blobUrl = URL.createObjectURL(
      new Blob([workerSource], { type: "application/javascript" }),
    );
    worker = new Worker(blobUrl);
  } catch (err) {
    if (blobUrl) {
      URL.revokeObjectURL(blobUrl);
    }
    return {
      ok: false,
      decoded: formatCellValue(cell),
      isJson: false,
      error: err instanceof Error ? err.message : String(err),
      activeLabel,
    };
  }

  const createdBlobUrl = blobUrl;

  return new Promise<DecoderExecutionResult>((resolve) => {
    const timer = setTimeout(() => {
      worker.terminate();
      URL.revokeObjectURL(createdBlobUrl);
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
      URL.revokeObjectURL(createdBlobUrl);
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
      URL.revokeObjectURL(createdBlobUrl);
      resolve({
        ok: false,
        decoded: formatCellValue(cell),
        isJson: false,
        error: ev.message || "Worker decoder execution error.",
        activeLabel,
      });
    };

    worker.postMessage({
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
