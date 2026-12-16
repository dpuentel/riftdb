import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { TooltipProvider } from "@/components/ui";
import * as tauri from "@/lib/tauri";
import { useTabsStore, useToastStore, useWorkspaceStore } from "@/stores";
import type { ErRelationship, SchemaGraph, TableStructure } from "@/types";
import { ErDiagramView } from "./ErDiagramView";
import { SchemaDiffView } from "./SchemaDiffView";
import { computeErLayout } from "./erLayout";

function makeLargeErGraph(tableCount: number): SchemaGraph {
  const tables: TableStructure[] = [];
  const relationships: ErRelationship[] = [];

  for (let i = 0; i < tableCount; i += 1) {
    const name = `entity_${String(i).padStart(2, "0")}`;
    const hasParent = i > 0 && i % 6 !== 0;
    const parentIdx = hasParent ? Math.max(0, Math.floor((i - 1) / 3)) : -1;
    const columns = [
      {
        name: "id",
        data_type: "bigint",
        nullable: false,
        is_primary_key: true,
        is_foreign_key: false,
        default_value: null,
      },
      ...(hasParent
        ? [
            {
              name: "parent_id",
              data_type: "bigint",
              nullable: false,
              is_primary_key: false,
              is_foreign_key: true,
              default_value: null,
            },
          ]
        : []),
      {
        name: "label",
        data_type: "text",
        nullable: true,
        is_primary_key: false,
        is_foreign_key: false,
        default_value: null,
      },
    ];

    const foreignKeys =
      hasParent && parentIdx >= 0
        ? [
            {
              name: `fk_${name}_parent`,
              columns: ["parent_id"],
              referenced_table: `public.entity_${String(parentIdx).padStart(2, "0")}`,
              referenced_columns: ["id"],
              on_delete: "CASCADE",
              on_update: null,
            },
          ]
        : [];

    // Also add a secondary parallel FK on every 5th table to test multi-edge separation
    if (i > 4 && i % 5 === 0) {
      const secondaryParent = `entity_${String(i - 2).padStart(2, "0")}`;
      columns.push({
        name: "secondary_ref_id",
        data_type: "bigint",
        nullable: true,
        is_primary_key: false,
        is_foreign_key: true,
        default_value: null,
      });
      foreignKeys.push({
        name: `fk_${name}_secondary`,
        columns: ["secondary_ref_id"],
        referenced_table: `public.${secondaryParent}`,
        referenced_columns: ["id"],
        on_delete: "SET NULL",
        on_update: null,
      });
    }

    tables.push({
      object_id: `table:public.${name}`,
      name,
      schema: "public",
      columns,
      indexes: [
        {
          name: `${name}_pkey`,
          columns: ["id"],
          unique: true,
          is_primary: true,
          method: "btree",
        },
      ],
      foreign_keys: foreignKeys,
      ddl: null,
      row_count_estimate: (i + 1) * 10,
    });

    for (const fk of foreignKeys) {
      const toTable = fk.referenced_table.replace("public.", "");
      relationships.push({
        id: `${name}::${fk.name}::${toTable}`,
        constraint_name: fk.name,
        from_table: name,
        from_columns: fk.columns,
        to_table: toTable,
        to_columns: fk.referenced_columns,
        cardinality: i % 10 === 1 ? "one_to_one" : "many_to_one",
        on_delete: fk.on_delete,
        on_update: fk.on_update,
      });
    }
  }

  return {
    engine: "postgres",
    schema_name: "public",
    tables,
    relationships,
  };
}

describe("Schema Diff & ER Diagram Tools (V2-04)", () => {
  beforeEach(async () => {
    tauri.__resetMockBackend();
    useTabsStore.getState().resetTabs();
    useToastStore.getState().clearToasts();
    await useWorkspaceStore.getState().hydrateWorkspace();
  });

  it("computes overlap-free ER layout for 60 tables and de-clutters labels above 25 edges", () => {
    const graph = makeLargeErGraph(60);
    expect(graph.relationships.length).toBeGreaterThanOrEqual(55);

    const layout = computeErLayout(graph);
    expect(layout.nodes).toHaveLength(60);
    expect(layout.edges).toHaveLength(graph.relationships.length);
    expect(layout.autoShowLabels).toBe(false);

    // Verify zero pairwise bounding-box overlaps across all 60 table cards
    for (let i = 0; i < layout.nodes.length; i += 1) {
      const a = layout.nodes[i]!;
      for (let j = i + 1; j < layout.nodes.length; j += 1) {
        const b = layout.nodes[j]!;
        const overlapsX = a.x < b.x + b.width && a.x + a.width > b.x;
        const overlapsY = a.y < b.y + b.height && a.y + a.height > b.y;
        expect(overlapsX && overlapsY).toBe(false);
      }
    }

    for (const edge of layout.edges) {
      expect(Number.isFinite(edge.startX)).toBe(true);
      expect(Number.isFinite(edge.startY)).toBe(true);
      expect(Number.isFinite(edge.endX)).toBe(true);
      expect(Number.isFinite(edge.endY)).toBe(true);
      expect(edge.path.startsWith("M ")).toBe(true);
    }
  });

  it("compares two SQL schemas, filters diffs, comments destructive DROP DDL, and opens DDL in Query Editor", async () => {
    render(
      <TooltipProvider>
        <SchemaDiffView
          tabId="tab-diff-1"
          initialSourceConnectionId="conn-pg-local"
          initialSourceSchemaName="public"
          initialTargetConnectionId="conn-ma-staging"
          initialTargetSchemaName="analytics_stg"
        />
      </TooltipProvider>,
    );

    await waitFor(() => {
      expect(screen.getByText(/Added \(1\)/i)).toBeInTheDocument();
    });
    expect(screen.getByText(/Removed \(1\)/i)).toBeInTheDocument();
    expect(screen.getByText(/Modified \(1\)/i)).toBeInTheDocument();

    // Inspect modified `users` table differences (type, nullable, default, index, FK)
    fireEvent.click(screen.getByRole("button", { name: /users/i }));
    await waitFor(() => {
      expect(screen.getByText(/type: character varying\(255\) -> character varying\(320\)/i)).toBeInTheDocument();
    });
    expect(screen.getByText(/on_delete: RESTRICT -> CASCADE/i)).toBeInTheDocument();

    // Filter to Removed only -> shows legacy_exports and commented-out DROP TABLE
    fireEvent.click(screen.getByRole("button", { name: /Removed \(1\)/i }));
    fireEvent.click(screen.getByRole("button", { name: /legacy_exports/i }));
    expect(screen.getByTestId("schema-diff-ddl-preview")).toHaveTextContent(
      "-- [DESTRUCTIVE - REVIEW REQUIRED] DROP TABLE",
    );

    // Search filter narrows list cleanly
    fireEvent.click(screen.getByRole("button", { name: /All Changes/i }));
    fireEvent.change(screen.getByLabelText("Filter diff tables"), {
      target: { value: "audit_events" },
    });
    expect(screen.queryByRole("button", { name: /^users/i })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: /audit_events/i })).toBeInTheDocument();

    // Open in Query Editor populates a new query tab with target connection
    fireEvent.click(screen.getByTestId("schema-diff-open-editor-btn"));
    const tabs = useTabsStore.getState().tabs;
    expect(tabs.some((t) => t.kind === "query" && t.query.includes("CREATE TABLE"))).toBe(true);
  });

  it("renders interactive ER diagram, supports Keys Only, zoom, search focus, and SVG export", async () => {
    const pickSpy = vi
      .spyOn(tauri, "pickSavePath")
      .mockResolvedValue("/tmp/public-er.svg");
    const writeSpy = vi.spyOn(tauri, "writeDiagramExport");

    render(
      <TooltipProvider>
        <ErDiagramView
          tabId="tab-er-1"
          initialConnectionId="conn-pg-local"
          initialSchemaName="public"
        />
      </TooltipProvider>,
    );

    await waitFor(() => {
      expect(screen.getByTestId("er-diagram-svg")).toBeInTheDocument();
    });
    expect(screen.getByText("6 tables")).toBeInTheDocument();
    expect(screen.getByText("5 foreign keys")).toBeInTheDocument();

    // Toggle Keys Only
    fireEvent.click(screen.getByRole("button", { name: /Keys Only/i }));
    expect(
      screen.getAllByText(/\+\d+ more column/i).length,
    ).toBeGreaterThan(0);

    // Search and focus table
    fireEvent.change(screen.getByLabelText("Search ER tables"), {
      target: { value: "ledger" },
    });
    expect(
      screen.getByText(/Focused: ledger/i),
    ).toBeInTheDocument();

    // Zoom in
    fireEvent.click(screen.getByLabelText("Zoom in"));
    expect(screen.getByText("115%")).toBeInTheDocument();

    // Export SVG
    fireEvent.click(screen.getByRole("button", { name: /Export SVG/i }));
    await waitFor(() => {
      expect(writeSpy).toHaveBeenCalledTimes(1);
    });
    expect(writeSpy.mock.calls[0]?.[0]).toBe("/tmp/public-er.svg");

    pickSpy.mockRestore();
    writeSpy.mockRestore();
  });
});
