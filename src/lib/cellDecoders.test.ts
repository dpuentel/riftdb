import fs from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import {
  buildDecoderBody,
  clearDecoderCache,
  decodeBuiltIn,
  decodeCellValue,
  DEFAULT_DECODER_TEMPLATE,
  evaluateCustomDecoderIsolated,
  evaluateCustomDecoderSync,
  stripTypeScriptForDecoder,
} from "./cellDecoders";
import type { CustomDecoderScript } from "@/types";

describe("cellDecoders (V2-05)", () => {
  it("decodes Base64 and Base64URL UTF-8, JSON, and Hex payloads cleanly", () => {
    const utf8Encoded = Buffer.from("Hola RiftDB 🚀", "utf8").toString("base64");
    const resUtf8 = decodeBuiltIn(
      { kind: "string", value: utf8Encoded },
      "base64_utf8",
    );
    expect(resUtf8.ok).toBe(true);
    expect(resUtf8.decoded).toBe("Hola RiftDB 🚀");

    const urlJson = Buffer.from(
      '{"user":"alice","role":"admin"}',
      "utf8",
    )
      .toString("base64")
      .replace(/\+/g, "-")
      .replace(/\//g, "_")
      .replace(/=+$/, "");
    const resJson = decodeBuiltIn(
      { kind: "string", value: urlJson },
      "base64_json",
    );
    expect(resJson.ok).toBe(true);
    expect(resJson.isJson).toBe(true);
    expect(resJson.decoded).toContain('"user": "alice"');

    const resHex = decodeBuiltIn(
      { kind: "string", value: "AQID" },
      "base64_hex",
    );
    expect(resHex.ok).toBe(true);
    expect(resHex.decoded).toBe("01 02 03 (3 bytes)");
  });

  it("reports malformed Base64 and invalid JSON errors without throwing", () => {
    const badB64 = decodeBuiltIn(
      { kind: "string", value: "!!!not_base64!!!" },
      "base64_utf8",
    );
    expect(badB64.ok).toBe(false);
    expect(badB64.error).toMatch(/invalid Base64/i);

    const notJson = decodeBuiltIn(
      { kind: "string", value: Buffer.from("plain text", "utf8").toString("base64") },
      "base64_json",
    );
    expect(notJson.ok).toBe(false);
    expect(notJson.error).toMatch(/not valid JSON/i);
  });

  it("strips TypeScript syntax and evaluates custom TS/JS scripts safely inside sandbox", () => {
    clearDecoderCache();
    const tsScript: CustomDecoderScript = {
      id: "ts-1",
      name: "JWT Decoder",
      language: "ts",
      code: `
        interface JwtPayload { sub: string; }
        (value: string, row: Record<string, unknown>, col: string): JwtPayload => {
          const idHint: string = String(row.id ?? "");
          const decoded = JSON.parse(decodeBase64(value)) as JwtPayload;
          return { sub: decoded.sub + ":" + idHint + ":" + col };
        }
      `,
      created_at: "",
      updated_at: "",
    };

    const stripped = stripTypeScriptForDecoder(tsScript.code);
    expect(stripped).not.toContain("interface JwtPayload");
    expect(stripped).not.toContain("as JwtPayload");

    const encoded = Buffer.from(JSON.stringify({ sub: "u-99" })).toString("base64");
    const out = decodeCellValue(
      { kind: "string", value: encoded },
      { kind: "script", scriptId: "ts-1" },
      [tsScript],
      "token_payload",
      { id: 7 },
    );
    expect(out.ok).toBe(true);
    expect(out.isJson).toBe(true);
    expect(out.decoded).toContain("u-99:7:token_payload");
  });

  it("blocks access to window, fetch, globalThis, localStorage, and Tauri internals", () => {
    const hostileScript: CustomDecoderScript = {
      id: "hostile-1",
      name: "Probe Sandbox",
      language: "js",
      code: `(value) => ({
        win: typeof window,
        doc: typeof document,
        ft: typeof fetch,
        gt: typeof globalThis,
        ls: typeof localStorage,
        tauri: typeof __TAURI_INTERNALS__,
        val: value,
      })`,
      created_at: "",
      updated_at: "",
    };

    const res = evaluateCustomDecoderSync(
      hostileScript,
      { kind: "string", value: "abc" },
      {},
      "col",
    );
    expect(res.ok).toBe(true);
    const parsed = JSON.parse(res.decoded) as Record<string, unknown>;
    expect(parsed.win).toBe("undefined");
    expect(parsed.doc).toBe("undefined");
    expect(parsed.ft).toBe("undefined");
    expect(parsed.gt).toBe("undefined");
    expect(parsed.ls).toBe("undefined");
    expect(parsed.tauri).toBe("undefined");
    expect(parsed.val).toBe("abc");
  });

  it("executes DEFAULT_DECODER_TEMPLATE even with its leading comment", () => {
    const script: CustomDecoderScript = {
      id: "default-tpl",
      name: "Default Template",
      language: "ts",
      code: DEFAULT_DECODER_TEMPLATE,
      created_at: "",
      updated_at: "",
    };
    const encoded = Buffer.from("hello world", "utf8").toString("base64");
    const res = evaluateCustomDecoderSync(
      script,
      { kind: "string", value: encoded },
      {},
      "payload",
    );
    expect(res.ok).toBe(true);
    expect(res.decoded).toBe("hello world");
  });

  it("handles recursive multiline TS types, generics, index signatures, string literals, leading comments, and trailing semicolons", () => {
    clearDecoderCache();
    const phpScript: CustomDecoderScript = {
      id: "php-ts",
      name: "PHP Unserialize",
      language: "ts",
      code: `
        // Leading single-line comment
        /* Multiline
           block comment */
        type PhpScalar = null | boolean | number | string;
        type PhpValue =
          | PhpScalar
          | PhpValue[]
          | { [key: string]: PhpValue };
        type TokenKind = "N" | "b" | "i" | "s" | "a";

        export default (
          value: string = String(""),
          _row: Record<string, unknown> = {},
          _col: string = "a: string, x as number",
        ): PhpValue => {
          const seenTypes: Array<TokenKind> = ["N", "b", "i", "s", "a"];
          const tagHints = new Map<TokenKind, string>([
            ["a", "array: (x as string)"],
          ]);
          void seenTypes;
          void tagHints;

          let offset = 0;
          const readUntil = (sep: string): string => {
            const idx = value.indexOf(sep, offset);
            if (idx < 0) throw new Error("Unexpected EOF");
            const part = value.slice(offset, idx);
            offset = idx + sep.length;
            return part;
          };

          const parseNext = (): PhpValue => {
            const tag = value[offset] as TokenKind;
            offset += 2; // skip tag + ':'
            if (tag === "i") {
              return Number(readUntil(";"));
            }
            if (tag === "s") {
              const len = Number(readUntil(":"));
              offset += 1; // opening quote
              const str = value.slice(offset, offset + len);
              offset += len + 2; // closing quote + ';'
              return str;
            }
            if (tag === "a") {
              const count = Number(readUntil(":"));
              offset += 1; // '{'
              const obj: { [key: string]: PhpValue } = {};
              for (let i = 0; i < count; i += 1) {
                const k = String(parseNext());
                const v = parseNext();
                obj[k] = v;
              }
              offset += 1; // '}'
              return obj;
            }
            return null;
          };

          return parseNext();
        }; // trailing comment
      `,
      created_at: "",
      updated_at: "",
    };

    const stripped = stripTypeScriptForDecoder(phpScript.code);
    expect(stripped).not.toContain("type PhpValue");
    expect(stripped).toContain('"a: string, x as number"');
    expect(stripped).toContain('"array: (x as string)"');

    const payload = 'a:2:{s:4:"user";s:5:"alice";s:3:"age";i:30;}';
    const res = evaluateCustomDecoderSync(
      phpScript,
      { kind: "string", value: payload },
      {},
      "php_data",
    );
    expect(res.ok).toBe(true);
    expect(res.isJson).toBe(true);
    expect(JSON.parse(res.decoded)).toEqual({ user: "alice", age: 30 });
  });

  it("supports multi-statement scripts with helper functions and returns clean errors on invalid syntax", async () => {
    const helperScript: CustomDecoderScript = {
      id: "helper-ts",
      name: "Helper + Return",
      language: "ts",
      code: `
        // Helper script
        function normalize(input: string): string {
          return input.trim().toUpperCase();
        }
        return normalize(value);
      `,
      created_at: "",
      updated_at: "",
    };

    const okRes = evaluateCustomDecoderSync(
      helperScript,
      { kind: "string", value: "  riftdb  " },
      {},
      "col",
    );
    expect(okRes.ok).toBe(true);
    expect(okRes.decoded).toBe("RIFTDB");

    // Trailing regex literal check inside buildDecoderBody
    const bodyWithRegex = buildDecoderBody(
      stripTypeScriptForDecoder(`
        // strip slashes
        (value: string) => value.replace(/\\/\\//g, "/");
      `),
    );
    expect(bodyWithRegex).toContain("__decodeFn(value, row, column)");

    const brokenScript: CustomDecoderScript = {
      id: "broken-ts",
      name: "Broken TS",
      language: "ts",
      code: `(value: string => { return value;`,
      created_at: "",
      updated_at: "",
    };

    const syncErr = evaluateCustomDecoderSync(
      brokenScript,
      { kind: "string", value: "orig" },
      {},
      "col",
    );
    expect(syncErr.ok).toBe(false);
    expect(syncErr.decoded).toBe("orig");
    expect(syncErr.error).toBeTruthy();

    const isoErr = await evaluateCustomDecoderIsolated(
      brokenScript,
      { kind: "string", value: "orig" },
      {},
      "col",
    );
    expect(isoErr.ok).toBe(false);
    expect(isoErr.decoded).toBe("orig");
    expect(isoErr.error).toBeTruthy();
  });

  it("handles isolated Worker CSP/blob failures gracefully and verifies tauri.conf.json CSP", async () => {
    const tauriConfPath = path.resolve(
      __dirname,
      "../../src-tauri/tauri.conf.json",
    );
    const tauriConf = JSON.parse(fs.readFileSync(tauriConfPath, "utf8")) as {
      app: { security: { csp: string } };
    };
    const csp = tauriConf.app.security.csp;
    expect(csp).toContain("script-src 'self' 'unsafe-eval'");
    expect(csp).toContain("worker-src 'self' blob:");

    const origWorker = globalThis.Worker;
    const origCreateObjectURL = URL.createObjectURL;
    const origRevokeObjectURL = URL.revokeObjectURL;

    try {
      URL.createObjectURL = vi.fn(() => "blob:mock-worker");
      URL.revokeObjectURL = vi.fn();
      globalThis.Worker = vi.fn(() => {
        throw new Error("Blocked by test CSP");
      }) as unknown as typeof Worker;

      const script: CustomDecoderScript = {
        id: "iso-csp",
        name: "Worker CSP Test",
        language: "ts",
        code: `(v: string) => v`,
        created_at: "",
        updated_at: "",
      };

      const res = await evaluateCustomDecoderIsolated(
        script,
        { kind: "string", value: "keep-original" },
        {},
        "col",
      );
      expect(res.ok).toBe(false);
      expect(res.decoded).toBe("keep-original");
      expect(res.error).toContain("Blocked by test CSP");
      expect(URL.revokeObjectURL).toHaveBeenCalledWith("blob:mock-worker");
    } finally {
      globalThis.Worker = origWorker;
      URL.createObjectURL = origCreateObjectURL;
      URL.revokeObjectURL = origRevokeObjectURL;
    }
  });
});
