import { beforeEach, describe, expect, it } from "vitest";
import { __resetMockBackend } from "@/lib/tauri";
import { useStagingStore, useTabsStore } from "@/stores";

describe("stagingStore", () => {
  beforeEach(() => {
    __resetMockBackend();
    useTabsStore.getState().resetTabs();
    useStagingStore.getState().resetStaging();
  });

  it("coalesces multiple edits to the same cell, preserves original old_value, and unstages when reverted", () => {
    const tab = useTabsStore.getState().openNewQueryTab();
    const pk = [{ column: "id", value: { kind: "int64" as const, value: "9007199254740993" } }];

    useStagingStore.getState().stageCellUpdate(tab.id, {
      table: "public.ledger",
      primaryKey: pk,
      column: "amount",
      oldValue: { kind: "decimal", value: "10.00" },
      newValue: { kind: "decimal", value: "25.50" },
      rowIndex: 0,
    });

    useStagingStore.getState().stageCellUpdate(tab.id, {
      table: "public.ledger",
      primaryKey: pk,
      column: "amount",
      oldValue: { kind: "decimal", value: "25.50" },
      newValue: { kind: "decimal", value: "99.95" },
      rowIndex: 0,
    });

    let entries = useStagingStore.getState().entriesByTab[tab.id] ?? [];
    expect(entries).toHaveLength(1);
    expect(entries[0]!.operation).toEqual({
      kind: "sql_update",
      table: "public.ledger",
      primary_key: pk,
      column: "amount",
      old_value: { kind: "decimal", value: "10.00" },
      new_value: { kind: "decimal", value: "99.95" },
    });
    expect(
      useTabsStore.getState().tabs.find((t) => t.id === tab.id)?.stagedCount,
    ).toBe(1);

    // Reverting back to the original old_value removes the staged entry cleanly
    useStagingStore.getState().stageCellUpdate(tab.id, {
      table: "public.ledger",
      primaryKey: pk,
      column: "amount",
      oldValue: { kind: "decimal", value: "99.95" },
      newValue: { kind: "decimal", value: "10.00" },
      rowIndex: 0,
    });

    entries = useStagingStore.getState().entriesByTab[tab.id] ?? [];
    expect(entries).toHaveLength(0);
    expect(
      useTabsStore.getState().tabs.find((t) => t.id === tab.id)?.stagedCount,
    ).toBe(0);
  });

  it("supports staging inserts, deletes (with undo toggle), discard single, and discard all", () => {
    const tab = useTabsStore.getState().openNewQueryTab();
    const pk = [{ column: "id", value: { kind: "int64" as const, value: "42" } }];

    useStagingStore.getState().stageCellUpdate(tab.id, {
      table: "public.ledger",
      primaryKey: pk,
      column: "status",
      oldValue: { kind: "string", value: "pending" },
      newValue: { kind: "string", value: "settled" },
      rowIndex: 0,
    });

    // Staging a row delete supersedes cell updates on that same row
    useStagingStore.getState().stageRowDelete(tab.id, {
      table: "public.ledger",
      primaryKey: pk,
      rowIndex: 0,
    });
    let entries = useStagingStore.getState().entriesByTab[tab.id] ?? [];
    expect(entries).toHaveLength(1);
    expect(entries[0]!.kind).toBe("delete");

    // Calling stageRowDelete again toggles delete off
    useStagingStore.getState().stageRowDelete(tab.id, {
      table: "public.ledger",
      primaryKey: pk,
      rowIndex: 0,
    });
    expect(useStagingStore.getState().entriesByTab[tab.id] ?? []).toHaveLength(0);

    const insertId = useStagingStore.getState().stageRowInsert(
      tab.id,
      "public.ledger",
      [
        { column: "id", value: { kind: "int64", value: "100" } },
        { column: "status", value: { kind: "string", value: "draft" } },
      ],
    );
    useStagingStore
      .getState()
      .updateStagedInsertCell(tab.id, insertId, "status", {
        kind: "string",
        value: "posted",
      });

    useStagingStore.getState().stageCellUpdate(tab.id, {
      table: "public.ledger",
      primaryKey: pk,
      column: "status",
      oldValue: { kind: "string", value: "pending" },
      newValue: { kind: "string", value: "void" },
      rowIndex: 0,
    });

    entries = useStagingStore.getState().entriesByTab[tab.id] ?? [];
    expect(entries).toHaveLength(2);
    expect(entries[0]!.operation).toEqual({
      kind: "sql_insert",
      table: "public.ledger",
      values: [
        { column: "id", value: { kind: "int64", value: "100" } },
        { column: "status", value: { kind: "string", value: "posted" } },
      ],
    });

    useStagingStore.getState().discardEntry(tab.id, insertId);
    expect(useStagingStore.getState().entriesByTab[tab.id]).toHaveLength(1);

    useStagingStore.getState().discardAll(tab.id);
    expect(useStagingStore.getState().entriesByTab[tab.id]).toBeUndefined();
    expect(
      useTabsStore.getState().tabs.find((t) => t.id === tab.id)?.stagedCount,
    ).toBe(0);
  });
});
