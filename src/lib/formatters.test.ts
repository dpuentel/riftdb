import { describe, expect, it } from "vitest";
import {
  formatCellForClipboard,
  formatJsonPretty,
  serializeRowsAsCsv,
  serializeRowsAsJson,
  serializeRowsAsMarkdown,
  serializeRowsAsSqlInsert,
} from "@/lib/formatters";
import type { CellValue, ColumnMeta } from "@/types";

const SAMPLE_COLUMNS: ColumnMeta[] = [
  {
    name: "id",
    data_type: "bigint",
    nullable: false,
    is_primary_key: true,
    is_foreign_key: false,
    default_value: null,
  },
  {
    name: "amount",
    data_type: "numeric(30,12)",
    nullable: false,
    is_primary_key: false,
    is_foreign_key: false,
    default_value: null,
  },
  {
    name: "note",
    data_type: "text",
    nullable: true,
    is_primary_key: false,
    is_foreign_key: false,
    default_value: null,
  },
  {
    name: "active",
    data_type: "boolean",
    nullable: false,
    is_primary_key: false,
    is_foreign_key: false,
    default_value: null,
  },
];

const SAMPLE_ROWS: CellValue[][] = [
  [
    { kind: "int64", value: "9007199254740993" },
    { kind: "decimal", value: "12345678901234567890.000000123456" },
    { kind: "string", value: 'hello, "O\'Reilly" | pipe\nline2' },
    { kind: "bool", value: true },
  ],
  [
    { kind: "int64", value: "18446744073709551615" },
    { kind: "decimal", value: "42.50" },
    { kind: "null" },
    { kind: "bool", value: false },
  ],
];

describe("result clipboard formatters", () => {
  it("serializes CSV with RFC 4180 quoting and lossless large numbers", () => {
    const csv = serializeRowsAsCsv(SAMPLE_COLUMNS, SAMPLE_ROWS);
    const lines = csv.split("\n");
    expect(lines[0]).toBe("id,amount,note,active");
    expect(csv).toContain("9007199254740993,12345678901234567890.000000123456");
    expect(csv).toContain('"hello, ""O\'Reilly"" | pipe\nline2",true');
    expect(csv).toContain("18446744073709551615,42.50,,false");
    expect(formatCellForClipboard({ kind: "null" })).toBe("NULL");
  });

  it("serializes valid JSON while preserving exact 64-bit integer and decimal digits", () => {
    const json = serializeRowsAsJson(SAMPLE_COLUMNS, SAMPLE_ROWS);
    expect(() => JSON.parse(json)).not.toThrow();
    expect(json).toContain('"id": 9007199254740993');
    expect(json).toContain('"id": 18446744073709551615');
    expect(json).toContain('"amount": 12345678901234567890.000000123456');
    expect(json).toContain('"note": null');
  });

  it("serializes Markdown tables with escaped pipes, newlines, and numeric alignment", () => {
    const md = serializeRowsAsMarkdown(SAMPLE_COLUMNS, SAMPLE_ROWS);
    const lines = md.split("\n");
    expect(lines).toHaveLength(4);
    expect(lines[0]).toBe("| id | amount | note | active |");
    expect(lines[1]).toBe("| ---: | ---: | --- | --- |");
    expect(lines[2]).toContain("hello, \"O'Reilly\" \\| pipe<br>line2");
    expect(lines[3]).toContain("| NULL |");
  });

  it("serializes SQL INSERT with dialect-appropriate identifiers and escaped quotes", () => {
    const pgSql = serializeRowsAsSqlInsert(
      "public.ledger",
      SAMPLE_COLUMNS,
      SAMPLE_ROWS,
      "postgres",
    );
    expect(pgSql).toContain(
      'INSERT INTO "public"."ledger" ("id", "amount", "note", "active") VALUES (9007199254740993, 12345678901234567890.000000123456, \'hello, "O\'\'Reilly" | pipe\nline2\', TRUE);',
    );
    expect(pgSql).toContain(
      'INSERT INTO "public"."ledger" ("id", "amount", "note", "active") VALUES (18446744073709551615, 42.50, NULL, FALSE);',
    );

    const mysqlSql = serializeRowsAsSqlInsert(
      "app.ledger",
      SAMPLE_COLUMNS,
      SAMPLE_ROWS,
      "mysql",
    );
    expect(mysqlSql).toContain(
      "INSERT INTO `app`.`ledger` (`id`, `amount`, `note`, `active`)",
    );
  });

  it("pretty-prints valid JSON and gracefully flags invalid JSON", () => {
    const ok = formatJsonPretty('{"b":2,"a":[1,true]}');
    expect(ok.valid).toBe(true);
    expect(ok.formatted).toBe('{\n  "b": 2,\n  "a": [\n    1,\n    true\n  ]\n}');

    const bad = formatJsonPretty("{not valid");
    expect(bad.valid).toBe(false);
    expect(bad.formatted).toBe("{not valid");
  });
});
