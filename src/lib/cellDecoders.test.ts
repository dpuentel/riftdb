import { describe, expect, it } from "vitest";
import {
  clearDecoderCache,
  decodeBuiltIn,
  decodeCellValue,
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
});
