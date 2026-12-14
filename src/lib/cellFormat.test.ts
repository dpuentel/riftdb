import { describe, expect, it } from "vitest";
import {
  cellValuesEqual,
  formatCellValue,
  getCellTypeBadge,
  isNumericCell,
  parseEditedCellInput,
} from "./cellFormat";
import type { CellValue } from "@/types";

describe("cellFormat lossless handling", () => {
  it("formats all CellValue variants without precision loss", () => {
    const samples: Array<[CellValue, string, string]> = [
      [{ kind: "null" }, "NULL", "NULL"],
      [{ kind: "bool", value: true }, "true", "BOOL"],
      [{ kind: "int64", value: "9007199254740993" }, "9007199254740993", "INT64"],
      [{ kind: "float64", value: 3.25 }, "3.25", "FLOAT"],
      [
        { kind: "decimal", value: "12345678901234567890.000000123456" },
        "12345678901234567890.000000123456",
        "DECIMAL",
      ],
      [{ kind: "string", value: "rift" }, "rift", "TEXT"],
      [
        { kind: "bytes", value: { preview: "0xdeadbeef", byte_len: 4 } },
        "0xdeadbeef (4 bytes)",
        "BYTES",
      ],
      [{ kind: "temporal", value: "2026-12-14T18:00:00Z" }, "2026-12-14T18:00:00Z", "TIME"],
      [
        { kind: "uuid", value: "550e8400-e29b-41d4-a716-446655440000" },
        "550e8400-e29b-41d4-a716-446655440000",
        "UUID",
      ],
      [{ kind: "json", value: '{"ok":true}' }, '{"ok":true}', "JSON"],
      [
        { kind: "object_id", value: "65f1a9b2c3d4e5f6a7b8c9d0" },
        "65f1a9b2c3d4e5f6a7b8c9d0",
        "ObjectId",
      ],
      [
        {
          kind: "array",
          value: [
            { kind: "int64", value: "1" },
            { kind: "null" },
          ],
        },
        "[1, NULL]",
        "ARRAY",
      ],
    ];

    for (const [cell, expectedText, expectedBadge] of samples) {
      expect(formatCellValue(cell)).toBe(expectedText);
      expect(getCellTypeBadge(cell)).toBe(expectedBadge);
    }
  });

  it("identifies numeric cells and checks structural equality", () => {
    const intCell: CellValue = { kind: "int64", value: "9007199254740993" };
    const decCell: CellValue = { kind: "decimal", value: "10.50" };
    const strCell: CellValue = { kind: "string", value: "9007199254740993" };

    expect(isNumericCell(intCell)).toBe(true);
    expect(isNumericCell(decCell)).toBe(true);
    expect(isNumericCell(strCell)).toBe(false);
    expect(cellValuesEqual(intCell, { kind: "int64", value: "9007199254740993" })).toBe(true);
    expect(cellValuesEqual(intCell, strCell)).toBe(false);
  });

  it("validates 64-bit integer and arbitrary-precision decimal edits losslessly", () => {
    const bigInt = parseEditedCellInput("9007199254740993", "int64");
    expect(bigInt).toEqual({
      ok: true,
      value: { kind: "int64", value: "9007199254740993" },
    });

    const overflow = parseEditedCellInput("9223372036854775808", "int64");
    expect(overflow.ok).toBe(false);

    const decimal = parseEditedCellInput(
      "+12345678901234567890.000000123456",
      "decimal",
    );
    expect(decimal).toEqual({
      ok: true,
      value: { kind: "decimal", value: "12345678901234567890.000000123456" },
    });

    const badJson = parseEditedCellInput("{broken", "json");
    expect(badJson.ok).toBe(false);

    const uuid = parseEditedCellInput("550E8400-E29B-41D4-A716-446655440000", "uuid");
    expect(uuid).toEqual({
      ok: true,
      value: { kind: "uuid", value: "550e8400-e29b-41d4-a716-446655440000" },
    });
  });
});
