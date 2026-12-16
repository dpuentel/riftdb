import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { WorkspacePane } from "@/components/layout/WorkspacePane";
import { TooltipProvider } from "@/components/ui";
import * as tauri from "@/lib/tauri";
import {
  useTabsStore,
  useToastStore,
  useWorkspaceStore,
} from "@/stores";
import type { ExplainPlanResponse } from "@/types";
import { ExplainPlanViewer } from "./ExplainPlanViewer";

const SAMPLE_PLAN: ExplainPlanResponse = {
  query_id: "exp-test-1",
  engine: "postgres",
  analyzed: true,
  rolled_back: true,
  planning_time_ms: 0.42,
  execution_time_ms: 65.1,
  total_cost: 450.25,
  warnings: [],
  safety: null,
  raw_json: '[{"Plan":{"Node Type":"Hash Join"}}]',
  root: {
    id: "pg-node-1",
    node_type: "Hash Join",
    relation: null,
    alias: null,
    index_name: null,
    scan_type: "Hash Join",
    filter: "Hash Cond: (o.user_id = u.id)",
    startup_cost: 38.5,
    total_cost: 450.25,
    plan_rows: 120,
    actual_rows: 115,
    actual_time_ms: 64.5,
    self_time_ms: 5.6,
    actual_loops: 1,
    keys_examined: null,
    docs_examined: null,
    buffers: {
      shared_hit: 412,
      shared_read: 25,
      shared_dirtied: 0,
      shared_written: 0,
      temp_read: null,
      temp_written: null,
    },
    hotspots: [],
    extra: ["Join Type: Inner"],
    children: [
      {
        id: "pg-node-2",
        node_type: "Seq Scan",
        relation: "public.orders",
        alias: "o",
        index_name: null,
        scan_type: "Seq Scan",
        filter: "Filter: (status = 'paid')",
        startup_cost: 0,
        total_cost: 360,
        plan_rows: 50,
        actual_rows: 5200,
        actual_time_ms: 58.1,
        self_time_ms: 58.1,
        actual_loops: 1,
        keys_examined: null,
        docs_examined: null,
        buffers: {
          shared_hit: 300,
          shared_read: 25,
          shared_dirtied: null,
          shared_written: null,
          temp_read: null,
          temp_written: null,
        },
        hotspots: ["seq_scan", "row_estimate_skew", "slow_stage", "high_cost"],
        extra: ["Rows Removed by Filter: 310"],
        children: [],
      },
    ],
  },
};

describe("ExplainPlanViewer & WorkspacePane EXPLAIN flow (V2-02)", () => {
  beforeEach(async () => {
    tauri.__resetMockBackend();
    useTabsStore.getState().resetTabs();
    useToastStore.getState().clearToasts();
    await useWorkspaceStore.getState().hydrateWorkspace();
  });

  it("renders collapsible plan tree with tabular-nums, hotspots, node details, and raw JSON toggle", () => {
    render(
      <TooltipProvider>
        <ExplainPlanViewer plan={SAMPLE_PLAN} />
      </TooltipProvider>,
    );

    expect(screen.getByTestId("explain-plan-viewer")).toBeInTheDocument();
    expect(screen.getByText("EXPLAIN ANALYZE")).toBeInTheDocument();
    expect(screen.getByText("Rolled Back Dry Run")).toBeInTheDocument();
    expect(screen.getByTestId("explain-hotspot-summary")).toHaveTextContent(
      "1 hotspot node",
    );
    expect(
      screen.getByTestId("hotspot-pg-node-2-seq_scan"),
    ).toHaveTextContent("Seq Scan");
    expect(
      screen.getByTestId("hotspot-pg-node-2-row_estimate_skew"),
    ).toHaveTextContent("Row Skew");

    // Select child node to inspect its filter & buffers
    fireEvent.click(screen.getByTestId("explain-node-pg-node-2"));
    expect(screen.getByTestId("explain-node-details")).toHaveTextContent(
      "Filter: (status = 'paid')",
    );
    expect(screen.getByTestId("explain-node-details")).toHaveTextContent(
      "hit=300",
    );

    // Collapse root node hides child
    fireEvent.click(screen.getByLabelText("Collapse Hash Join"));
    expect(
      screen.queryByTestId("explain-node-pg-node-2"),
    ).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Expand All" }));
    expect(screen.getByTestId("explain-node-pg-node-2")).toBeInTheDocument();

    // Switch to Raw JSON
    fireEvent.click(screen.getByRole("button", { name: "Raw JSON" }));
    expect(screen.getByTestId("explain-raw-json")).toHaveTextContent(
      '"Node Type":"Hash Join"',
    );
  });

  it("runs one-click Explain for PG/MySQL/Mongo and enforces Read-Only & Prod guardrails on Analyze", async () => {
    const explainSpy = vi.spyOn(tauri, "explainQuery");
    const conns = useWorkspaceStore.getState().connections;
    const pgConn = conns.find((c) => c.engine === "postgres")!;
    const mongoConn = conns.find((c) => c.engine === "mongo")!;

    useTabsStore.getState().openNewQueryTab(pgConn);

    render(
      <TooltipProvider>
        <WorkspacePane />
      </TooltipProvider>,
    );

    fireEvent.click(screen.getByLabelText("Explain query"));
    await waitFor(() =>
      expect(screen.getByTestId("explain-plan-viewer")).toBeInTheDocument(),
    );
    expect(screen.getByTestId("result-tab-explain")).toHaveAttribute(
      "aria-selected",
      "true",
    );
    expect(explainSpy).toHaveBeenCalledTimes(1);

    // Switch to MongoDB connection and explain a query
    act(() => {
      const mgTab = useTabsStore.getState().openNewQueryTab(mongoConn);
      useTabsStore
        .getState()
        .updateTabQuery(mgTab.id, 'db.events.find({ status: "active" })');
    });

    fireEvent.click(screen.getByLabelText("Explain query"));
    await waitFor(() =>
      expect(screen.getByText("COLLSCAN")).toBeInTheDocument(),
    );

    // Read-Only connection blocks EXPLAIN ANALYZE on mutating SQL
    const roConn = await useWorkspaceStore.getState().saveWorkspaceConnection({
      profile: {
        ...pgConn,
        id: "conn-ro-pg",
        name: "ro-prod-pg",
        environment: "prod",
        read_only: true,
      },
    });
    const roTab = useTabsStore.getState().openNewQueryTab(roConn);
    useTabsStore
      .getState()
      .updateTabQuery(roTab.id, "DELETE FROM public.ledger WHERE id = 1;");

    // Direct call through explainQuery verifies Read-Only violation on analyze=true
    await expect(
      tauri.explainQuery({
        connection_id: roConn.id,
        database: roConn.database_name,
        query: "DELETE FROM public.ledger WHERE id = 1;",
        analyze: true,
        rollback_dry_run: true,
        query_id: null,
        confirmed_destructive_hash: null,
      }),
    ).rejects.toMatchObject({
      payload: { code: "READ_ONLY_VIOLATION" },
    });

    // Destructive EXPLAIN ANALYZE on non-read-only Prod connection requires confirmation
    const rwProd = await useWorkspaceStore.getState().saveWorkspaceConnection({
      profile: {
        ...pgConn,
        id: "conn-rw-prod",
        name: "rw-prod-pg",
        environment: "prod",
        read_only: false,
      },
    });
    const prodTab = useTabsStore.getState().openNewQueryTab(rwProd);
    useTabsStore.getState().updateTabQuery(prodTab.id, "DELETE FROM public.ledger;");

    await expect(
      tauri.explainQuery({
        connection_id: rwProd.id,
        database: rwProd.database_name,
        query: "DELETE FROM public.ledger;",
        analyze: true,
        rollback_dry_run: false,
        query_id: null,
        confirmed_destructive_hash: null,
      }),
    ).rejects.toMatchObject({
      payload: { code: "DESTRUCTIVE_CONFIRMATION_REQUIRED" },
    });

    explainSpy.mockRestore();
  });
});
