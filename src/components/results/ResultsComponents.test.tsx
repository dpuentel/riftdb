import { fireEvent, render, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { CellInspector } from "./CellInspector";
import { DataGrid } from "./DataGrid";
import { ResultsPane } from "./ResultsPane";
import { StructureView } from "./StructureView";
import { useToastStore } from "@/stores";
import type { ColumnMeta, QueryResult, TableStructure } from "@/types";

const COLUMNS: ColumnMeta[] = [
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
    name: "status",
    data_type: "text",
    nullable: true,
    is_primary_key: false,
    is_foreign_key: false,
    default_value: null,
  },
];

function makeLargeResult(count: number): QueryResult {
  const rows = Array.from({ length: count }, (_, idx) => [
    { kind: "int64" as const, value: (9007199254740993n + BigInt(idx)).toString() },
    { kind: "decimal" as const, value: `${idx + 1}.000000123456` },
    idx % 2 === 0
      ? { kind: "null" as const }
      : { kind: "string" as const, value: `row-${idx}` },
  ]);
  return {
    statement_index: 0,
    columns: COLUMNS,
    rows,
    affected_rows: null,
    duration_ms: 14,
    truncated: false,
    notices: [],
  };
}

describe("DataGrid, ResultsPane, CellInspector & StructureView", () => {
  beforeEach(() => {
    useToastStore.getState().clearToasts();
  });

  it("virtualizes 10,000 rows without rendering all DOM nodes and formats NULL/numbers", () => {
    const bigResult = makeLargeResult(10_000);
    const onSort = vi.fn();

    render(
      <DataGrid
        result={bigResult}
        sortColumn="id"
        sortDirection="asc"
        onSort={onSort}
      />,
    );

    const tbody = document.querySelector("tbody");
    expect(tbody).not.toBeNull();
    const renderedRows = tbody!.querySelectorAll("tr");
    expect(renderedRows.length).toBeGreaterThan(0);
    expect(renderedRows.length).toBeLessThan(60);

    // Lossless bigint formatting with tabular-nums right alignment
    const firstIdCell = document.querySelector(
      'td[data-row-index="0"][data-col-index="0"]',
    );
    expect(firstIdCell).toHaveTextContent("9007199254740993");
    expect(firstIdCell).toHaveClass("tabular-nums", "text-right");

    // NULL pill styling
    const nullCell = document.querySelector(
      'td[data-row-index="0"][data-col-index="2"]',
    );
    expect(nullCell).not.toBeNull();
    const nullPill = within(nullCell as HTMLElement).getByText("NULL");
    expect(nullPill).toHaveAttribute("data-cell-kind", "null");

    // Sortable accessible header semantics (per modern-web-guidance sortable-table)
    const idHeader = screen.getByRole("columnheader", { name: /id/i });
    expect(idHeader).toHaveAttribute("aria-sort", "ascending");
    const sortBtn = within(idHeader).getByRole("button");
    expect(sortBtn).toHaveAttribute("aria-description", "Sortable");
    fireEvent.click(sortBtn);
    expect(onSort).toHaveBeenCalledWith("id");

    // Keyboard navigation
    const scroller = screen.getByTestId("datagrid-scroll-container");
    fireEvent.keyDown(scroller, { key: "ArrowDown" });
    fireEvent.keyDown(scroller, { key: "ArrowRight" });
    expect(
      document.querySelector('td[data-row-index="1"][data-col-index="1"]'),
    ).toBeInTheDocument();
  });

  it("switches independently between MultiResultBar tabs", () => {
    const result1: QueryResult = {
      statement_index: 0,
      columns: COLUMNS.slice(0, 2),
      rows: [
        [
          { kind: "int64", value: "9007199254740993" },
          { kind: "decimal", value: "10.25" },
        ],
      ],
      affected_rows: null,
      duration_ms: 9,
      truncated: false,
      notices: [],
    };
    const result2: QueryResult = {
      statement_index: 1,
      columns: [
        {
          name: "label",
          data_type: "text",
          nullable: false,
          is_primary_key: false,
          is_foreign_key: false,
          default_value: null,
        },
      ],
      rows: [
        [{ kind: "string", value: "second-set-alpha" }],
        [{ kind: "string", value: "second-set-beta" }],
      ],
      affected_rows: null,
      duration_ms: 21,
      truncated: false,
      notices: [],
    };

    const handleSelect = vi.fn();
    const { rerender } = render(
      <ResultsPane
        results={[result1, result2]}
        activeResultIndex={0}
        onSelectResultIndex={handleSelect}
      />,
    );

    const tab1 = screen.getByTestId("result-tab-0");
    const tab2 = screen.getByTestId("result-tab-1");
    expect(tab1).toHaveTextContent("1 rows · 9ms");
    expect(tab2).toHaveTextContent("2 rows · 21ms");
    expect(tab1).toHaveAttribute("aria-selected", "true");
    expect(screen.getByText("10.25")).toBeInTheDocument();

    fireEvent.click(tab2);
    expect(handleSelect).toHaveBeenCalledWith(1);

    rerender(
      <ResultsPane
        results={[result1, result2]}
        activeResultIndex={1}
        onSelectResultIndex={handleSelect}
      />,
    );
    expect(screen.getByText("second-set-alpha")).toBeInTheDocument();
    expect(screen.getByText("second-set-beta")).toBeInTheDocument();
  });

  it("pretty-prints JSON, surfaces high-precision Int64 warnings, and inspects Bytes in CellInspector", () => {
    const onClose = vi.fn();
    const { rerender } = render(
      <CellInspector
        target={{
          rowIndex: 0,
          colIndex: 2,
          column: {
            name: "payload",
            data_type: "jsonb",
            nullable: true,
            is_primary_key: false,
            is_foreign_key: false,
            default_value: null,
          },
          value: { kind: "json", value: '{"user":"ada","roles":["admin"]}' },
        }}
        onClose={onClose}
      />,
    );

    const jsonPre = screen.getByTestId("cell-inspector-json");
    expect(jsonPre.textContent).toContain('"user": "ada"');
    expect(jsonPre.textContent).toContain('"roles": [');

    rerender(
      <CellInspector
        target={{
          rowIndex: 1,
          colIndex: 0,
          column: COLUMNS[0]!,
          value: { kind: "int64", value: "9007199254740993" },
        }}
        onClose={onClose}
      />,
    );
    expect(screen.getByTestId("cell-inspector-value")).toHaveTextContent(
      "9007199254740993",
    );
    expect(
      screen.getByText(/exceeds IEEE-754 safe range/i),
    ).toBeInTheDocument();

    rerender(
      <CellInspector
        target={{
          rowIndex: 2,
          colIndex: 0,
          column: {
            name: "digest",
            data_type: "bytea",
            nullable: false,
            is_primary_key: false,
            is_foreign_key: false,
            default_value: null,
          },
          value: { kind: "bytes", value: { preview: "0xdeadbeef", byte_len: 4 } },
        }}
        onClose={onClose}
      />,
    );
    expect(screen.getByTestId("cell-inspector-bytes")).toHaveTextContent(
      "4 bytes",
    );
    expect(screen.getByTestId("cell-inspector-bytes")).toHaveTextContent(
      "0xdeadbeef",
    );
  });

  it("renders StructureView columns, indexes, foreign keys, and copyable DDL", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText },
      configurable: true,
    });

    const structure: TableStructure = {
      object_id: "table:app.orders",
      name: "orders",
      schema: "app",
      columns: [
        {
          name: "id",
          data_type: "bigint unsigned",
          nullable: false,
          is_primary_key: true,
          is_foreign_key: false,
          default_value: "AUTO_INCREMENT",
        },
        {
          name: "user_id",
          data_type: "bigint unsigned",
          nullable: false,
          is_primary_key: false,
          is_foreign_key: true,
          default_value: null,
        },
      ],
      indexes: [
        {
          name: "PRIMARY",
          columns: ["id"],
          unique: true,
          is_primary: true,
          method: "btree",
        },
      ],
      foreign_keys: [
        {
          name: "fk_orders_user",
          columns: ["user_id"],
          referenced_table: "app.users",
          referenced_columns: ["id"],
          on_delete: "CASCADE",
          on_update: null,
        },
      ],
      ddl: "CREATE TABLE `app`.`orders` (`id` bigint unsigned NOT NULL);",
      row_count_estimate: 4200,
    };

    render(<StructureView structure={structure} engine="mariadb" />);

    expect(screen.getByText("app.orders")).toBeInTheDocument();
    expect(screen.getByText("AUTO_INCREMENT")).toBeInTheDocument();
    expect(screen.getByText("fk_orders_user")).toBeInTheDocument();
    expect(screen.getByText("app.users (id)")).toBeInTheDocument();
    expect(screen.getByTestId("structure-ddl")).toHaveTextContent(
      "CREATE TABLE `app`.`orders`",
    );

    fireEvent.click(screen.getByRole("button", { name: /Copy DDL/i }));
    expect(writeText).toHaveBeenCalledWith(structure.ddl);
  });

  it("constrains ResultsPane flex width and supports horizontal scrolling across wide tables", () => {
    const wideColumns: ColumnMeta[] = Array.from({ length: 30 }, (_, idx) => ({
      name: `col_${idx}`,
      data_type: "varchar(255)",
      nullable: true,
      is_primary_key: idx === 0,
      is_foreign_key: false,
      default_value: null,
    }));
    const wideResult: QueryResult = {
      statement_index: 0,
      columns: wideColumns,
      rows: [
        wideColumns.map((_, idx) => ({
          kind: "string" as const,
          value: `val_${idx}`,
        })),
      ],
      affected_rows: null,
      duration_ms: 8,
      truncated: false,
      notices: [],
    };

    render(<ResultsPane results={[wideResult]} activeResultIndex={0} />);

    const resultsPane = screen.getByRole("region", { name: "Results pane" });
    expect(resultsPane).toHaveClass("min-w-0", "overflow-hidden");

    const scroller = screen.getByTestId("datagrid-scroll-container");
    expect(scroller).toHaveClass("min-w-0", "overflow-auto");

    const tableEl = scroller.querySelector("table") as HTMLTableElement;
    expect(tableEl).not.toBeNull();
    const totalTableWidth = Number.parseFloat(tableEl.style.width);
    expect(totalTableWidth).toBeGreaterThan(3600);

    // Initially renders leftmost columns and virtualizes far-right columns away
    expect(screen.getByText("col_0")).toBeInTheDocument();
    expect(screen.queryByText("col_29")).not.toBeInTheDocument();

    // Mock viewport & scroll dimensions in jsdom, then scroll to the right edge
    Object.defineProperty(scroller, "clientWidth", {
      value: 1200,
      configurable: true,
    });
    Object.defineProperty(scroller, "scrollWidth", {
      value: totalTableWidth,
      configurable: true,
    });
    Object.defineProperty(scroller, "scrollLeft", {
      value: totalTableWidth - 1200,
      writable: true,
      configurable: true,
    });
    fireEvent.scroll(scroller);

    expect(screen.getByText("col_29")).toBeInTheDocument();
    expect(
      document.querySelector('td[data-row-index="0"][data-col-index="29"]'),
    ).toHaveTextContent("val_29");

    // Shift + vertical wheel translates to horizontal scroll when horizontally overflowing
    scroller.scrollLeft = 0;
    fireEvent.wheel(scroller, { deltaY: 120, deltaX: 0, shiftKey: true });
    expect(scroller.scrollLeft).toBe(120);
  });

  it("shows a Radix tooltip with the full column name and type on hover for sortable and non-sortable headers", async () => {
    const longColName = "very_long_organization_billing_account_identifier";
    const result: QueryResult = {
      statement_index: 0,
      columns: [
        {
          name: longColName,
          data_type: "varchar(255)",
          nullable: false,
          is_primary_key: true,
          is_foreign_key: false,
          default_value: null,
        },
      ],
      rows: [[{ kind: "string", value: "acct_123" }]],
      affected_rows: null,
      duration_ms: 4,
      truncated: false,
      notices: [],
    };

    const { unmount } = render(<DataGrid result={result} onSort={vi.fn()} />);
    const sortableHeader = screen.getByRole("columnheader", {
      name: new RegExp(longColName),
    });
    expect(sortableHeader).not.toHaveAttribute("title");
    const sortBtn = within(sortableHeader).getByRole("button");
    expect(sortBtn).not.toHaveAttribute("title");

    fireEvent.pointerMove(sortBtn, { pointerType: "mouse" });
    const sortableTooltip = await screen.findByRole("tooltip");
    expect(sortableTooltip).toHaveTextContent(longColName);
    expect(sortableTooltip).toHaveTextContent("varchar(255)");
    unmount();

    render(<DataGrid result={result} />);
    const plainHeader = screen.getByRole("columnheader", {
      name: new RegExp(longColName),
    });
    expect(plainHeader).not.toHaveAttribute("title");
    const labelText = within(plainHeader).getByText(longColName);
    fireEvent.pointerMove(labelText, { pointerType: "mouse" });
    const plainTooltip = await screen.findByRole("tooltip");
    expect(plainTooltip).toHaveTextContent(longColName);
    expect(plainTooltip).toHaveTextContent("varchar(255)");
  });
});
