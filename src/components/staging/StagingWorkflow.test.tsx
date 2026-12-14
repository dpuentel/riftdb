import {
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ResultsPane } from "@/components/results";
import { StagingDrawer } from "@/components/staging";
import * as tauri from "@/lib/tauri";
import {
  type StagedEntry,
  useStagingStore,
  useTabsStore,
  useToastStore,
  useWorkspaceStore,
} from "@/stores";

const EMPTY_ENTRIES: StagedEntry[] = [];
import type { ConnectionProfile, QueryResult } from "@/types";

const BASE_CONN: ConnectionProfile = {
  id: "conn-pg-local",
  workspace_id: "ws-default",
  folder_id: null,
  name: "local-postgres",
  engine: "postgres",
  environment: "local",
  host: "127.0.0.1",
  port: 5432,
  database_name: "riftdb_dev",
  username: "postgres",
  tls: {
    mode: "prefer",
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

const SAMPLE_RESULT: QueryResult = {
  statement_index: 0,
  columns: [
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
  ],
  rows: [
    [
      { kind: "int64", value: "9007199254740993" },
      { kind: "decimal", value: "100.00" },
      { kind: "string", value: "pending" },
    ],
  ],
  affected_rows: null,
  duration_ms: 6,
  truncated: false,
  notices: [],
};

function Harness({
  tabId,
  editable,
  lockReason,
  onApplied,
}: {
  tabId: string;
  editable: boolean;
  lockReason: string | null;
  onApplied?: () => void;
}) {
  const entries = useStagingStore((s) => s.entriesByTab[tabId] ?? EMPTY_ENTRIES);
  const drawerOpen = useStagingStore((s) => s.drawerOpen);
  const stageCellUpdate = useStagingStore((s) => s.stageCellUpdate);
  const stageRowDelete = useStagingStore((s) => s.stageRowDelete);
  const discardEntry = useStagingStore((s) => s.discardEntry);
  const setDrawerOpen = useStagingStore((s) => s.setDrawerOpen);

  return (
    <div className="flex h-96 w-full">
      <ResultsPane
        results={[SAMPLE_RESULT]}
        engine="postgres"
        tableName="public.ledger"
        staging={{
          editable,
          lockReason,
          tableName: "public.ledger",
          primaryKeyColumns: editable ? ["id"] : [],
          stagedEntries: entries,
          onStageCellUpdate: (input) => stageCellUpdate(tabId, input),
          onStageRowDelete: (input) => stageRowDelete(tabId, input),
          onDiscardEntry: (entryId) => discardEntry(tabId, entryId),
        }}
      />
      {drawerOpen && (
        <StagingDrawer
          tabId={tabId}
          connectionId={BASE_CONN.id}
          engine="postgres"
          environment="local"
          readOnly={false}
          onClose={() => setDrawerOpen(false)}
          onApplied={onApplied}
        />
      )}
    </div>
  );
}

describe("SQL inline editing, StagingDrawer & lock states", () => {
  beforeEach(() => {
    tauri.__resetMockBackend();
    useTabsStore.getState().resetTabs();
    useStagingStore.getState().resetStaging();
    useToastStore.getState().clearToasts();
    useWorkspaceStore.setState({ connections: [BASE_CONN] });
  });

  it("stages inline cell edits with IME-safe Enter, shows accessible validation, previews SQL, and preserves queue on rollback", async () => {
    const tab = useTabsStore
      .getState()
      .openTableTab(BASE_CONN, "table:public.ledger", "ledger", "data", 500);
    useStagingStore.getState().setDrawerOpen(true);

    const onApplied = vi.fn();
    render(<Harness tabId={tab.id} editable={true} lockReason={null} onApplied={onApplied} />);

    // Double-click decimal cell to open inline editor without calling DB
    const amountCell = document.querySelector(
      'td[data-row-index="0"][data-col-index="1"]',
    ) as HTMLElement;
    fireEvent.doubleClick(amountCell);

    const input = screen.getByTestId("inline-cell-editor") as HTMLInputElement;
    expect(input).toHaveAttribute("aria-invalid", "false");

    // Invalid decimal input exposes aria-invalid="true" + aria-describedby error
    fireEvent.change(input, { target: { value: "not-a-decimal" } });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(input).toHaveAttribute("aria-invalid", "true");
    expect(screen.getByTestId("inline-edit-error")).toHaveTextContent(
      "Expected valid decimal representation.",
    );
    expect(useStagingStore.getState().entriesByTab[tab.id] ?? []).toHaveLength(
      0,
    );

    // Valid value with IME composition active (keyCode 229) must NOT prematurely commit
    fireEvent.change(input, {
      target: { value: "12345678901234567890.000000123456" },
    });
    fireEvent.keyDown(input, { key: "Enter", keyCode: 229 });
    expect(useStagingStore.getState().entriesByTab[tab.id] ?? []).toHaveLength(
      0,
    );

    // Real Enter commits staged change with amber modified indicator
    fireEvent.keyDown(input, { key: "Enter" });
    expect(useStagingStore.getState().entriesByTab[tab.id]).toHaveLength(1);
    expect(
      document.querySelector('td[data-row-index="0"][data-col-index="1"]'),
    ).toHaveAttribute("data-staged-state", "modified");

    // StagingDrawer previews exact SQL wrapped in BEGIN/COMMIT
    const sqlPreview = await screen.findByTestId("staging-sql-preview");
    expect(sqlPreview.textContent).toContain("BEGIN;");
    expect(sqlPreview.textContent).toContain(
      'UPDATE "public"."ledger" SET "amount" = 12345678901234567890.000000123456 WHERE "id" = 9007199254740993;',
    );
    expect(sqlPreview.textContent).toContain("COMMIT;");

    // Simulate failed transaction -> queue stays intact for user correction
    const applySpy = vi
      .spyOn(tauri, "applyStagedChanges")
      .mockRejectedValueOnce(new Error("Simulated 2nd-statement rollback"));

    fireEvent.click(screen.getByRole("button", { name: /Apply 1 Change/i }));
    await waitFor(() => {
      expect(screen.getByTestId("staging-apply-error")).toHaveTextContent(
        "Simulated 2nd-statement rollback",
      );
    });
    expect(useStagingStore.getState().entriesByTab[tab.id]).toHaveLength(1);
    expect(onApplied).not.toHaveBeenCalled();

    // Retry succeeds -> clears queue and triggers onApplied
    applySpy.mockResolvedValueOnce(1);
    fireEvent.click(screen.getByRole("button", { name: /Apply 1 Change/i }));
    await waitFor(() => {
      expect(onApplied).toHaveBeenCalledTimes(1);
    });
    expect(useStagingStore.getState().entriesByTab[tab.id]).toBeUndefined();
    applySpy.mockRestore();
  });

  it("displays read-only lock indicator and blocks inline editing when table lacks a Primary Key", () => {
    const tab = useTabsStore
      .getState()
      .openTableTab(BASE_CONN, "table:public.audit_log", "audit_log", "data", 500);

    render(
      <Harness
        tabId={tab.id}
        editable={false}
        lockReason="No Primary Key — inline editing disabled"
      />,
    );

    expect(screen.getByTestId("editing-lock-indicator")).toHaveTextContent(
      "No Primary Key — inline editing disabled",
    );

    const amountCell = document.querySelector(
      'td[data-row-index="0"][data-col-index="1"]',
    ) as HTMLElement;
    fireEvent.doubleClick(amountCell);
    expect(screen.queryByTestId("inline-cell-editor")).not.toBeInTheDocument();
  });
});
