import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { createRef } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { QueryEditor, type QueryEditorHandle } from "./QueryEditor";
import { WorkspacePane } from "@/components/layout/WorkspacePane";
import { TooltipProvider } from "@/components/ui";
import * as tauri from "@/lib/tauri";
import {
  useSettingsStore,
  useTabsStore,
  useToastStore,
  useWorkspaceStore,
} from "@/stores";
import type { ConnectionProfile } from "@/types";

const PROD_CONN: ConnectionProfile = {
  id: "conn-pg-prod",
  workspace_id: "ws-default",
  folder_id: null,
  name: "prod-pg",
  engine: "postgres",
  environment: "prod",
  host: "10.0.0.5",
  port: 5432,
  database_name: "app_prod",
  username: "riftdb",
  tls: {
    mode: "verify_full",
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

describe("QueryEditor, DestructiveGuardModal, SavedQueries & HistoryDrawer", () => {
  beforeEach(async () => {
    tauri.__resetMockBackend();
    useTabsStore.getState().resetTabs();
    useToastStore.getState().clearToasts();
    useSettingsStore.setState({
      theme: "dark",
      resolvedTheme: "dark",
      uiFontSize: 13,
      codeFontSize: 14,
      defaultEditorLimit: 10000,
    });
    useSettingsStore.getState().applyDomTokens();
    useWorkspaceStore.setState({
      activeWorkspaceId: "ws-default",
      connections: [],
      savedQueries: [],
      history: [],
      schemaNodesByKey: {},
    });
    await useWorkspaceStore.getState().saveWorkspaceConnection({
      profile: PROD_CONN,
    });
  });

  it("mounts CodeMirror 6 with CSS token scaling and extracts active statement", () => {
    const editorRef = createRef<QueryEditorHandle>();
    const onChange = vi.fn();

    render(
      <QueryEditor
        ref={editorRef}
        value={"SELECT 1;\nSELECT id FROM public.users;"}
        engine="postgres"
        catalog={{ tables: [] }}
        onChange={onChange}
      />,
    );

    const container = screen.getByTestId("query-editor-container");
    expect(container).toHaveStyle({ fontSize: "var(--code-font-size)" });
    expect(container.querySelector(".cm-editor")).not.toBeNull();
    expect(editorRef.current?.getRunTarget(false)).toBe("SELECT 1");

    act(() => {
      useSettingsStore.getState().setCodeFontSize(18);
    });
    expect(document.documentElement.style.getPropertyValue("--code-font-size")).toBe(
      "18px",
    );
  });

  it("opens DestructiveGuardModal on prod destructive query and retries with confirmed hash", async () => {
    const tab = useTabsStore.getState().openNewQueryTab(PROD_CONN);
    useTabsStore.getState().updateTabQuery(tab.id, "DROP TABLE public.users;");

    const execSpy = vi.spyOn(tauri, "executeQuery");

    render(
      <TooltipProvider>
        <WorkspacePane />
      </TooltipProvider>,
    );

    fireEvent.click(screen.getByRole("button", { name: /^Run$/i }));

    // Safe Cancel button should receive initial focus in destructive confirmation dialog
    const confirmBtn = await screen.findByTestId("destructive-confirm-btn");
    expect(screen.getByTestId("destructive-guard-sql")).toHaveTextContent(
      "DROP TABLE public.users",
    );
    const cancelBtn = screen.getByRole("button", { name: /^Cancel$/i });
    expect(document.activeElement).toBe(cancelBtn);

    fireEvent.click(confirmBtn);

    await waitFor(() => {
      expect(execSpy).toHaveBeenCalledTimes(2);
    });
    const secondCallArg = execSpy.mock.calls[1]?.[0];
    expect(secondCallArg?.confirmed_destructive_hash).toMatch(
      /^(?:mock:)?[0-9a-f]+$/i,
    );

    await waitFor(() => {
      expect(
        screen.queryByTestId("destructive-guard-sql"),
      ).not.toBeInTheDocument();
    });
    execSpy.mockRestore();
  });

  it("saves queries via SaveQueryModal, refreshes HistoryDrawer, and loads history entries", async () => {
    const tab = useTabsStore.getState().openNewQueryTab(PROD_CONN);
    useTabsStore
      .getState()
      .updateTabQuery(tab.id, "select id, amount from public.ledger limit 5");

    render(
      <TooltipProvider>
        <WorkspacePane />
      </TooltipProvider>,
    );

    // Format query using sql-formatter
    fireEvent.click(screen.getByRole("button", { name: /^Format$/i }));
    expect(useTabsStore.getState().tabs[0]!.query).toContain("SELECT");

    // Save query via SaveQueryModal
    fireEvent.click(screen.getByRole("button", { name: /^Save$/i }));
    const titleInput = await screen.findByTestId("save-query-title-input");
    fireEvent.change(titleInput, { target: { value: "Ledger Audit 5" } });
    fireEvent.submit(titleInput.closest("form")!);

    await waitFor(() => {
      expect(useWorkspaceStore.getState().savedQueries).toHaveLength(1);
    });
    const saved = useWorkspaceStore.getState().savedQueries[0]!;
    expect(saved.title).toBe("Ledger Audit 5");

    // Reopen saved query cleanly in a new tab
    act(() => {
      useTabsStore.getState().openSavedQueryTab(saved, PROD_CONN);
    });
    expect(useTabsStore.getState().tabs).toHaveLength(2);
    expect(useTabsStore.getState().tabs[1]!.title).toBe("Ledger Audit 5");

    // Run a read-only query to populate history, then inspect HistoryDrawer
    useTabsStore
      .getState()
      .updateTabQuery(tab.id, "SELECT id FROM public.ledger;");
    act(() => {
      useTabsStore.getState().setActiveTab(tab.id);
    });
    fireEvent.click(screen.getByRole("button", { name: /^Run$/i }));

    await waitFor(() => {
      expect(useWorkspaceStore.getState().history.length).toBeGreaterThan(0);
    });

    fireEvent.click(screen.getByRole("button", { name: /Toggle History/i }));
    const historyDrawer = await screen.findByTestId("history-drawer");
    expect(historyDrawer).toHaveTextContent("SELECT id FROM public.ledger");

    // Modify query and load historical entry back into active tab
    act(() => {
      useTabsStore.getState().updateTabQuery(tab.id, "-- empty");
    });
    fireEvent.click(screen.getByRole("button", { name: /^Load$/i }));
    expect(useTabsStore.getState().tabs[0]!.query).toBe(
      "SELECT id FROM public.ledger",
    );

    // Delete individual entry in HistoryDrawer
    const entryId = useWorkspaceStore.getState().history[0]!.id;
    fireEvent.click(
      within(historyDrawer).getByLabelText(`Delete history entry ${entryId}`),
    );
    await waitFor(() => {
      expect(useWorkspaceStore.getState().history).toHaveLength(0);
    });
  });
});
