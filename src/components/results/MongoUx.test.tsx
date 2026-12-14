import {
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  buildMongoCatalogFromNodes,
  getMongoCompletionsAt,
} from "@/components/editor";
import { WorkspacePane } from "@/components/layout/WorkspacePane";
import {
  buildMongoEjsonString,
  flattenMongoResultForTable,
  MongoViewer,
} from "@/components/results";
import { StagingDrawer } from "@/components/staging";
import { TooltipProvider } from "@/components/ui";
import * as tauri from "@/lib/tauri";
import {
  useSettingsStore,
  useStagingStore,
  useTabsStore,
  useToastStore,
  useWorkspaceStore,
} from "@/stores";
import type { ConnectionProfile, QueryResult, SchemaNode } from "@/types";

const MONGO_CONN: ConnectionProfile = {
  id: "conn-mg-test",
  workspace_id: "ws-default",
  folder_id: null,
  name: "dev-mongo",
  engine: "mongo",
  environment: "dev",
  host: "127.0.0.1",
  port: 27017,
  database_name: "events",
  username: "riftdb",
  tls: {
    mode: "disable",
    ca_cert_path: null,
    client_cert_path: null,
    has_client_key: false,
  },
  ssh: {
    enabled: false,
    host: null,
    port: 22,
    username: null,
    auth_method: "password",
    private_key_path: null,
    known_host_fingerprint: null,
  },
  read_only: false,
  secret_ref: null,
  options: {},
  sort_order: 0,
  created_at: "",
  updated_at: "",
};

const SAMPLE_MONGO_RESULT: QueryResult = {
  statement_index: 0,
  columns: [
    {
      name: "_id",
      data_type: "object_id",
      nullable: false,
      is_primary_key: true,
      is_foreign_key: false,
      default_value: null,
    },
    {
      name: "type",
      data_type: "string",
      nullable: false,
      is_primary_key: false,
      is_foreign_key: false,
      default_value: null,
    },
    {
      name: "amount",
      data_type: "decimal128",
      nullable: false,
      is_primary_key: false,
      is_foreign_key: false,
      default_value: null,
    },
    {
      name: "created_at",
      data_type: "datetime",
      nullable: false,
      is_primary_key: false,
      is_foreign_key: false,
      default_value: null,
    },
    {
      name: "user",
      data_type: "object",
      nullable: false,
      is_primary_key: false,
      is_foreign_key: false,
      default_value: null,
    },
    {
      name: "tags",
      data_type: "array",
      nullable: true,
      is_primary_key: false,
      is_foreign_key: false,
      default_value: null,
    },
  ],
  rows: [
    [
      { kind: "object_id", value: "65f1a9b2c3d4e5f6a7b8c9d0" },
      { kind: "string", value: "checkout.paid" },
      { kind: "decimal", value: "129.95" },
      { kind: "temporal", value: "2026-12-14T18:00:00Z" },
      {
        kind: "json",
        value: JSON.stringify({
          email: "alice@riftdb.dev",
          address: { zip: "10001" },
        }),
      },
      {
        kind: "array",
        value: [{ kind: "string", value: "billing" }],
      },
    ],
    [
      { kind: "object_id", value: "65f1a9b2c3d4e5f6a7b8c9d1" },
      { kind: "string", value: "order.created" },
      { kind: "decimal", value: "49.00" },
      { kind: "temporal", value: "2026-12-14T19:00:00Z" },
      {
        kind: "json",
        value: JSON.stringify({
          email: "bob@riftdb.dev",
        }),
      },
      {
        kind: "array",
        value: [],
      },
    ],
  ],
  affected_rows: null,
  duration_ms: 9,
  truncated: false,
  notices: [],
};

describe("MongoDB UX: Dual Viewer, MQL Autocomplete & _id Staging", () => {
  beforeEach(async () => {
    tauri.__resetMockBackend();
    useTabsStore.getState().resetTabs();
    useStagingStore.getState().resetStaging();
    useToastStore.getState().clearToasts();
    useSettingsStore.setState({ defaultEditorLimit: 500 });
    await useWorkspaceStore.getState().hydrateWorkspace();
    await useWorkspaceStore
      .getState()
      .saveWorkspaceConnection({ profile: MONGO_CONN });
  });

  it("flattens nested document objects for Table view and formats Extended JSON", () => {
    const flattened = flattenMongoResultForTable(SAMPLE_MONGO_RESULT);
    const colNames = flattened.columns.map((c) => c.name);
    expect(colNames[0]).toBe("_id");
    expect(flattened.columns[0]?.is_primary_key).toBe(true);
    expect(colNames).toContain("user.email");
    expect(colNames).toContain("user.address.zip");

    const zipIdx = colNames.indexOf("user.address.zip");
    expect(flattened.rows[0]?.[zipIdx]).toEqual({
      kind: "string",
      value: "10001",
    });
    expect(flattened.rows[1]?.[zipIdx]).toEqual({ kind: "null" });

    const ejson = buildMongoEjsonString(SAMPLE_MONGO_RESULT, true);
    expect(ejson).toContain('"$oid": "65f1a9b2c3d4e5f6a7b8c9d0"');
    expect(ejson).toContain('"$numberDecimal": "129.95"');
    expect(ejson).toContain('"$date": "2026-12-14T18:00:00Z"');
  });

  it("switches Table / JSON Tree / Raw EJSON without re-querying and supports tree expand/collapse", () => {
    const execSpy = vi.spyOn(tauri, "executeQuery");
    const pageSpy = vi.spyOn(tauri, "fetchTablePage");

    render(
      <TooltipProvider>
        <MongoViewer
          result={SAMPLE_MONGO_RESULT}
          collectionName="events"
          selectedCell={null}
          onSelectCell={() => {}}
          onInspectCell={() => {}}
        />
      </TooltipProvider>,
    );

    // Table view initially shows flattened column header
    expect(screen.getByText("user.address.zip")).toBeInTheDocument();

    // Switch via accessible tab role + ArrowRight keyboard navigation
    const tableTab = screen.getByRole("tab", { name: "Table" });
    fireEvent.keyDown(tableTab, { key: "ArrowRight" });

    const treeContainer = screen.getByTestId("mongo-json-tree");
    expect(treeContainer).toBeInTheDocument();
    expect(screen.getByText("checkout.paid", { exact: false })).toBeInTheDocument();
    expect(
      screen.getByText('ObjectId("65f1a9b2c3d4e5f6a7b8c9d0")'),
    ).toHaveAttribute("data-value-kind", "object_id");

    // Expand nested `user` object inside doc-0
    fireEvent.click(screen.getByLabelText("Expand user"));
    expect(screen.getByText('"alice@riftdb.dev"')).toHaveAttribute(
      "data-value-kind",
      "string",
    );

    // Collapse All hides nested fields
    fireEvent.click(screen.getByRole("button", { name: "Collapse All" }));
    expect(screen.queryByText('"alice@riftdb.dev"')).not.toBeInTheDocument();

    // Switch to Raw EJSON view
    fireEvent.click(screen.getByRole("tab", { name: "Raw EJSON" }));
    const rawPre = screen.getByTestId("mongo-raw-ejson");
    expect(rawPre.textContent).toContain('"$oid": "65f1a9b2c3d4e5f6a7b8c9d0"');

    // Zero extra queries were triggered while switching modes
    expect(execSpy).not.toHaveBeenCalled();
    expect(pageSpy).not.toHaveBeenCalled();

    execSpy.mockRestore();
    pageSpy.mockRestore();
  });

  it("suggests MongoDB collections, methods, cursor chains, $ operators, and sampled fields", () => {
    const colNode: SchemaNode = {
      id: "col:events.orders",
      name: "orders",
      kind: "collection",
      detail: "~500 docs",
      has_children: true,
      metadata: null,
    };
    const fields: SchemaNode[] = [
      {
        id: "field:events.orders._id",
        name: "_id",
        kind: "column",
        detail: "object_id · PK",
        has_children: false,
        metadata: null,
      },
      {
        id: "field:events.orders.customer.email",
        name: "customer.email",
        kind: "column",
        detail: "string",
        has_children: false,
        metadata: null,
      },
    ];
    const nodesByKey: Record<string, SchemaNode[]> = {
      "conn-mg::db:events": [colNode],
      "conn-mg::col:events.orders": fields,
    };
    const catalog = buildMongoCatalogFromNodes("conn-mg", nodesByKey);

    const dbLabels = getMongoCompletionsAt("db.o", 4, catalog).map(
      (c) => c.label,
    );
    expect(dbLabels).toContain("orders");
    expect(dbLabels).toContain("getCollection");

    const methodLabels = getMongoCompletionsAt("db.orders.", 10, catalog).map(
      (c) => c.label,
    );
    expect(methodLabels).toContain("find");
    expect(methodLabels).toContain("aggregate");

    const chainLabels = getMongoCompletionsAt(
      "db.orders.find({}).",
      19,
      catalog,
    ).map((c) => c.label);
    expect(chainLabels).toContain("sort");
    expect(chainLabels).toContain("limit");

    const opLabels = getMongoCompletionsAt(
      "db.orders.aggregate([{ $m",
      25,
      catalog,
    ).map((c) => c.label);
    expect(opLabels).toContain("$match");
    expect(opLabels).toContain("$merge");

    const fieldLabels = getMongoCompletionsAt(
      "db.orders.find({ c",
      18,
      catalog,
    ).map((c) => c.label);
    expect(fieldLabels).toContain("customer.email");
  });

  it("stages _id-anchored document updates/deletes with MQL preview and blocks Read-Only connections", async () => {
    const tab = useTabsStore
      .getState()
      .openTableTab(MONGO_CONN, "col:events.events", "events", "data", 50);

    render(
      <TooltipProvider>
        <div className="flex h-screen">
          <WorkspacePane />
        </div>
      </TooltipProvider>,
    );

    await waitFor(() =>
      expect(screen.getByTestId("mongo-quick-bar")).toBeInTheDocument(),
    );

    // Switch to JSON Tree and stage an edit + delete anchored by _id
    fireEvent.click(screen.getByRole("tab", { name: "JSON Tree" }));
    fireEvent.click(screen.getByLabelText("Edit field type"));

    const editInput = screen.getByLabelText("Edit type") as HTMLInputElement;
    fireEvent.change(editInput, { target: { value: "invoice.settled" } });
    fireEvent.keyDown(editInput, { key: "Enter" });

    // Stage delete on second document
    fireEvent.click(screen.getByLabelText("Stage delete document 1"));

    // Open StagingDrawer and inspect generated MQL preview
    fireEvent.click(screen.getByLabelText("Review Changes"));
    const preview = await screen.findByTestId("staging-sql-preview");
    await waitFor(() =>
      expect(preview.textContent).toContain("db.events.updateOne("),
    );
    expect(preview.textContent).toContain('ObjectId("65f1a9b2c3d4e5f6a7b80001")');
    expect(preview.textContent).toContain('"invoice.settled"');
    expect(preview.textContent).toContain("db.events.deleteOne(");
    expect(preview.textContent).not.toContain("BEGIN;");

    // Read-Only lock prevents applying changes in StagingDrawer
    const roDrawer = render(
      <TooltipProvider>
        <StagingDrawer
          tabId={tab.id}
          connectionId={MONGO_CONN.id}
          engine="mongo"
          environment="prod"
          readOnly
          onClose={() => {}}
        />
      </TooltipProvider>,
    );
    expect(
      roDrawer.getByText(/Connection is Read-Only/i),
    ).toBeInTheDocument();
  });
});
