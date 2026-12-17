import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { beforeEach, describe, expect, it } from "vitest";
import { App } from "@/App";
import { getDefaultShortcutMap } from "@/lib/shortcuts";
import { __resetMockBackend, __setMockWindowChromeState } from "@/lib/tauri";
import {
  useSettingsStore,
  useTabsStore,
  useToastStore,
  useWorkspaceStore,
} from "@/stores";

async function waitForHydratedIde() {
  const sidebar = screen.getByLabelText("Database explorer sidebar");
  await waitFor(() => {
    expect(within(sidebar).getByText("local-postgres")).toBeInTheDocument();
  });
}

describe("IDE Shell interactions", () => {
  beforeEach(() => {
    __resetMockBackend();
    useTabsStore.getState().resetTabs();
    useToastStore.getState().clearToasts();
    useSettingsStore.setState({
      theme: "dark",
      resolvedTheme: "dark",
      uiFontSize: 16,
      codeFontSize: 13,
      defaultExplorerLimit: 500,
      defaultEditorLimit: 10000,
      sidebarVisible: true,
      sidebarWidth: 260,
      editorSplitRatio: 0.42,
      shortcuts: getDefaultShortcutMap(),
      modalSizes: {},
      hydrated: false,
    });
  });

  it("toggles dark/light theme and opens Command Palette via Ctrl+K", async () => {
    render(<App />);
    await waitForHydratedIde();

    expect(document.documentElement.dataset.theme).toBe("dark");
    fireEvent.click(screen.getByLabelText("Toggle Theme"));
    expect(document.documentElement.dataset.theme).toBe("light");

    fireEvent.keyDown(window, { key: "k", ctrlKey: true });
    const paletteInput = await screen.findByTestId("command-palette-input");
    fireEvent.change(paletteInput, { target: { value: "New Query Tab" } });
    fireEvent.keyDown(paletteInput, { key: "Enter" });

    expect(useTabsStore.getState().tabs.length).toBeGreaterThanOrEqual(2);
  });

  it("remaps shortcuts in Settings and updates Command Palette display immediately", async () => {
    render(<App />);
    await waitForHydratedIde();

    fireEvent.click(screen.getByLabelText("Open Settings"));
    fireEvent.click(screen.getByRole("button", { name: "Shortcuts" }));

    const paletteBtn = screen.getByTestId("shortcut-btn-palette.open");
    fireEvent.click(paletteBtn);
    fireEvent.keyDown(paletteBtn, {
      key: "P",
      ctrlKey: true,
      shiftKey: true,
    });

    expect(useSettingsStore.getState().shortcuts["palette.open"]).toBe(
      "Mod+Shift+P",
    );

    fireEvent.click(screen.getByLabelText("Close dialog"));
    fireEvent.keyDown(window, { key: "P", ctrlKey: true, shiftKey: true });
    expect(
      await screen.findByTestId("command-palette-input"),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("dialog", { name: "Command Palette" }),
    ).not.toHaveClass("-translate-x-1/2");
  });

  it("persists ResizableDialog dimensions across reopen cycles", async () => {
    render(<App />);
    await waitForHydratedIde();

    fireEvent.click(screen.getByLabelText("Open Settings"));
    const dialog = await screen.findByTestId("resizable-dialog-settings-modal");
    expect(dialog).toHaveStyle({ width: "640px", height: "480px" });
    expect(dialog).toHaveClass("inset-0", "m-auto");
    expect(dialog).not.toHaveClass("-translate-x-1/2", "-translate-y-1/2");

    const corner = screen.getByTestId("resize-corner-settings-modal");
    fireEvent.pointerDown(corner, { clientX: 600, clientY: 500 });
    fireEvent.pointerMove(window, { clientX: 650.4, clientY: 540.6 });
    expect(dialog).toHaveStyle({ width: "690px", height: "521px" });
    fireEvent.pointerMove(window, { clientX: 700.4, clientY: 579.6 });
    fireEvent.pointerUp(window);

    expect(useSettingsStore.getState().modalSizes["settings-modal"]).toEqual({
      width: 740,
      height: 560,
    });

    fireEvent.click(screen.getByLabelText("Close dialog"));
    fireEvent.click(screen.getByLabelText("Open Settings"));
    const reopened = await screen.findByTestId(
      "resizable-dialog-settings-modal",
    );
    expect(reopened).toHaveStyle({ width: "740px", height: "560px" });
  });

  it("renders non-blocking toasts and supports tab close and reorder", async () => {
    render(<App />);
    await waitForHydratedIde();

    act(() => {
      useToastStore.getState().pushToast({
        variant: "info",
        title: "Connection ready",
        description: "Latency 4 ms",
      });
    });
    expect(await screen.findByText("Connection ready")).toBeInTheDocument();
    fireEvent.click(screen.getByLabelText("Dismiss notification"));
    expect(screen.queryByText("Connection ready")).not.toBeInTheDocument();

    const tabs = await waitFor(() => {
      const current = useTabsStore.getState().tabs;
      expect(current.length).toBe(1);
      return current;
    });
    const firstTabId = tabs[0]!.id;
    fireEvent.click(screen.getByLabelText("New Query Tab"));
    expect(useTabsStore.getState().tabs.length).toBe(2);

    const secondTabId = useTabsStore.getState().tabs[1]!.id;
    act(() => {
      useTabsStore.getState().reorderTabs(1, 0);
    });
    expect(useTabsStore.getState().tabs[0]!.id).toBe(secondTabId);
    expect(useTabsStore.getState().tabs[1]!.id).toBe(firstTabId);

    act(() => {
      useTabsStore.getState().closeTab(secondTabId);
    });
    expect(useTabsStore.getState().tabs).toHaveLength(1);
  });

  it("reuses connection tab, closes tabs on middle-click, and restores saved per-connection editor drafts", async () => {
    render(<App />);
    await waitForHydratedIde();

    const sidebar = screen.getByLabelText("Database explorer sidebar");
    const tablist = screen.getByRole("tablist", { name: "Workspace tabs" });

    // Initial tab is local-postgres with RiftQL-style PG badge + connection name
    await waitFor(() => {
      expect(useTabsStore.getState().tabs).toHaveLength(1);
    });
    const initialTabEl = screen.getByTestId(
      `tab-item-${useTabsStore.getState().tabs[0]!.id}`,
    );
    expect(within(initialTabEl).getByText("PG")).toBeInTheDocument();
    expect(within(initialTabEl).getByText("local-postgres")).toBeInTheDocument();

    // Clicking local-postgres repeatedly reuses the existing tab instead of opening duplicates
    fireEvent.click(within(sidebar).getByText("local-postgres"));
    fireEvent.click(within(sidebar).getByText("local-postgres"));
    expect(useTabsStore.getState().tabs).toHaveLength(1);

    // Clicking dev-mysql opens/focuses its own tab, and clicking again reuses it
    fireEvent.click(within(sidebar).getByText("dev-mysql"));
    expect(useTabsStore.getState().tabs).toHaveLength(2);
    const mysqlTab = useTabsStore
      .getState()
      .tabs.find((t) => t.connectionId === "conn-my-dev")!;
    expect(useTabsStore.getState().activeTabId).toBe(mysqlTab.id);

    const mysqlTabEl = within(tablist).getByTestId(`tab-item-${mysqlTab.id}`);
    expect(within(mysqlTabEl).getByText("MY")).toBeInTheDocument();

    // Edit MySQL editor and save draft for this connection
    act(() => {
      useTabsStore
        .getState()
        .updateTabQuery(mysqlTab.id, "SELECT * FROM mysql_saved_table LIMIT 10;");
    });
    fireEvent.click(screen.getByRole("button", { name: /^Save$/i }));
    await waitFor(() => {
      expect(
        useWorkspaceStore.getState().connectionEditorDrafts["conn-my-dev"],
      ).toBe("SELECT * FROM mysql_saved_table LIMIT 10;");
    });

    // Middle-click closes the MySQL tab
    fireEvent.mouseDown(mysqlTabEl, { button: 1 });
    expect(
      useTabsStore.getState().tabs.some((t) => t.id === mysqlTab.id),
    ).toBe(false);

    // Clicking dev-mysql again restores the saved editor content
    fireEvent.click(within(sidebar).getByText("dev-mysql"));
    const reopenedTab = useTabsStore
      .getState()
      .tabs.find((t) => t.connectionId === "conn-my-dev")!;
    expect(reopenedTab.query).toBe(
      "SELECT * FROM mysql_saved_table LIMIT 10;",
    );
    expect(reopenedTab.dirty).toBe(false);
  });

  it("reorders connections and saved queries manually and alphabetically", async () => {
    render(<App />);
    await waitForHydratedIde();

    // Seed a second saved query for sort/reorder tests
    await act(async () => {
      await useWorkspaceStore.getState().saveWorkspaceQuery({
        id: "",
        workspace_id: "ws-default",
        connection_id: "conn-pg-local",
        folder_name: null,
        title: "Alpha Query",
        engine: "postgres",
        body: "SELECT 1;",
        created_at: "",
        updated_at: "",
      });
    });

    // Alphabetical sort on Connections
    fireEvent.click(screen.getByLabelText("Sort Connections A-Z"));
    await waitFor(() => {
      expect(
        useWorkspaceStore.getState().connections.map((c) => c.name),
      ).toEqual([
        "dev-mongodb",
        "dev-mysql",
        "local-postgres",
        "prod-redis-ro",
        "staging-mariadb",
      ]);
    });

    // Manual drag-and-drop connection reorder
    const sourceConn = screen.getByTestId("sidebar-connection-conn-pg-local");
    const targetConn = screen.getByTestId("sidebar-connection-conn-mg-dev");
    fireEvent.dragStart(sourceConn);
    fireEvent.dragOver(targetConn);
    fireEvent.drop(targetConn);
    await waitFor(() => {
      expect(useWorkspaceStore.getState().connections[0]!.id).toBe(
        "conn-pg-local",
      );
    });

    // Alphabetical sort on Saved Queries ("Alpha Query" before "Recent Ledger Entries")
    fireEvent.click(screen.getByLabelText("Sort Saved Queries A-Z"));
    await waitFor(() => {
      expect(
        useWorkspaceStore.getState().savedQueries.map((q) => q.title),
      ).toEqual(["Alpha Query", "Recent Ledger Entries"]);
    });

    // Manual drag-and-drop saved query reorder
    const sqRows = useWorkspaceStore.getState().savedQueries;
    const secondSq = screen.getByTestId(`sidebar-saved-query-${sqRows[1]!.id}`);
    const firstSq = screen.getByTestId(`sidebar-saved-query-${sqRows[0]!.id}`);
    fireEvent.dragStart(secondSq);
    fireEvent.dragOver(firstSq);
    fireEvent.drop(firstSq);
    await waitFor(() => {
      expect(useWorkspaceStore.getState().savedQueries[0]!.id).toBe(
        sqRows[1]!.id,
      );
    });
  });

  it("supports deleting individual history entries and clearing all history from Sidebar", async () => {
    render(<App />);
    await waitForHydratedIde();

    fireEvent.click(screen.getByRole("button", { name: /^Run$/i }));
    await waitFor(() => {
      expect(useWorkspaceStore.getState().history).toHaveLength(1);
    });

    act(() => {
      useTabsStore
        .getState()
        .updateTabQuery(useTabsStore.getState().tabs[0]!.id, "SELECT 42;");
    });
    fireEvent.click(screen.getByRole("button", { name: /^Run$/i }));
    await waitFor(() => {
      expect(useWorkspaceStore.getState().history).toHaveLength(2);
    });

    const firstId = useWorkspaceStore.getState().history[0]!.id;
    const sidebar = screen.getByLabelText("Database explorer sidebar");
    fireEvent.click(
      within(sidebar).getByLabelText(`Delete history entry ${firstId}`),
    );
    await waitFor(() => {
      expect(useWorkspaceStore.getState().history).toHaveLength(1);
    });

    fireEvent.click(within(sidebar).getByLabelText("Clear query history"));
    await waitFor(() => {
      expect(useWorkspaceStore.getState().history).toHaveLength(0);
    });
  });

  it("supports tab context menu (Duplicate / Close Other Tabs), Ctrl+Tab cycling, and session tab restore", async () => {
    render(<App />);
    await waitForHydratedIde();

    const sidebar = screen.getByLabelText("Database explorer sidebar");
    await waitFor(() => {
      expect(useTabsStore.getState().tabs).toHaveLength(1);
    });

    // Open context menu on first tab and duplicate it
    const firstTab = useTabsStore.getState().tabs[0]!;
    const firstTabEl = screen.getByTestId(`tab-item-${firstTab.id}`);
    fireEvent.contextMenu(firstTabEl);

    const menu = await screen.findByRole("menu", { name: "Tab context menu" });
    fireEvent.click(within(menu).getByRole("menuitem", { name: "Duplicate Tab" }));
    expect(useTabsStore.getState().tabs).toHaveLength(2);

    // Cycle active tab forward & backward via nextTab / prevTab shortcuts
    const secondTabId = useTabsStore.getState().tabs[1]!.id;
    expect(useTabsStore.getState().activeTabId).toBe(secondTabId);
    fireEvent.keyDown(window, { key: "Tab", ctrlKey: true });
    expect(useTabsStore.getState().activeTabId).toBe(firstTab.id);
    fireEvent.keyDown(window, { key: "Tab", ctrlKey: true, shiftKey: true });
    expect(useTabsStore.getState().activeTabId).toBe(secondTabId);

    // Close Other Tabs via context menu
    const secondTabEl = screen.getByTestId(`tab-item-${secondTabId}`);
    fireEvent.contextMenu(secondTabEl);
    const menu2 = await screen.findByRole("menu", { name: "Tab context menu" });
    fireEvent.click(
      within(menu2).getByRole("menuitem", { name: "Close Other Tabs" }),
    );
    expect(useTabsStore.getState().tabs).toHaveLength(1);
    expect(useTabsStore.getState().tabs[0]!.id).toBe(secondTabId);

    // Verify persisted session tabs hydrate cleanly
    const { setPreference } = await import("@/lib/tauri");
    const conns = useWorkspaceStore.getState().connections;
    const savedQueries = useWorkspaceStore.getState().savedQueries;
    await setPreference("session.open_tabs", {
      activeTabId: "tab-99",
      tabs: [
        {
          id: "tab-99",
          title: "dev-mysql",
          kind: "query",
          isConnectionEditor: true,
          savedQueryId: null,
          connectionId: "conn-my-dev",
          engine: "mysql",
          environment: "dev",
          database: "app_dev",
          query: "SELECT NOW();",
          dirty: true,
          objectId: null,
          tableViewMode: "data",
          redisDb: 0,
          redisKey: null,
        },
      ],
    });
    const restored = await act(async () =>
      useTabsStore.getState().hydrateSessionTabs(conns, savedQueries),
    );
    expect(restored).toBe(true);
    expect(useTabsStore.getState().tabs).toHaveLength(1);
    expect(useTabsStore.getState().tabs[0]!.query).toBe("SELECT NOW();");
    expect(within(sidebar).getByText("dev-mysql")).toBeInTheDocument();
  });

  it("hides custom window controls when native decorations are active and toggles Linux custom titlebar controls & resize handles", async () => {
    const { unmount } = render(<App />);
    await waitForHydratedIde();
    expect(screen.queryByTestId("window-controls")).not.toBeInTheDocument();
    expect(
      screen.queryByTestId("window-resize-handles"),
    ).not.toBeInTheDocument();
    unmount();

    __resetMockBackend();
    __setMockWindowChromeState({ customTitlebar: true, maximized: false });

    render(<App />);
    await waitForHydratedIde();

    const controls = await screen.findByTestId("window-controls");
    const minBtn = within(controls).getByRole("button", {
      name: "Minimize window",
    });
    const maxBtn = within(controls).getByRole("button", {
      name: "Maximize window",
    });
    const closeBtn = within(controls).getByRole("button", {
      name: "Close window",
    });

    expect(minBtn).not.toHaveAttribute("title");
    expect(maxBtn).not.toHaveAttribute("title");
    expect(closeBtn).not.toHaveAttribute("title");

    const resizeHandles = screen.getByTestId("window-resize-handles");
    expect(
      resizeHandles.querySelectorAll("[data-resize-direction]").length,
    ).toBe(8);

    fireEvent.click(maxBtn);
    const restoreBtn = await within(controls).findByRole("button", {
      name: "Restore window",
    });
    expect(
      screen.queryByTestId("window-resize-handles"),
    ).not.toBeInTheDocument();

    fireEvent.click(restoreBtn);
    await within(controls).findByRole("button", {
      name: "Maximize window",
    });
    expect(screen.getByTestId("window-resize-handles")).toBeInTheDocument();

    // Double-clicking empty space in the TopBar toggles maximize
    const header = document.querySelector("header")!;
    fireEvent.mouseDown(header, { button: 0, detail: 2 });
    await within(controls).findByRole("button", {
      name: "Restore window",
    });
  });

  it("highlights the active table node in the sidebar tree and reveals collapsed/filtered tables with Locate", async () => {
    render(<App />);
    await waitForHydratedIde();

    const sidebar = screen.getByLabelText("Database explorer sidebar");
    const pgRow = within(sidebar).getByTestId("sidebar-connection-conn-pg-local");
    fireEvent.click(within(pgRow).getByLabelText("Expand local-postgres"));

    const publicBtn = await within(sidebar).findByText("public");
    fireEvent.click(publicBtn);

    const ledgerBtn = await within(sidebar).findByText("ledger");
    const ledgerButtonEl = ledgerBtn.closest("button");
    expect(ledgerButtonEl).not.toBeNull();
    expect(ledgerButtonEl).not.toHaveAttribute("title");
    fireEvent.focus(ledgerButtonEl!);
    const treeTooltip = await screen.findByRole("tooltip");
    expect(treeTooltip).toHaveTextContent("ledger");
    expect(treeTooltip).toHaveTextContent("1,240 rows");

    fireEvent.click(ledgerBtn);

    // Highlighted in the left tree when table tab is active
    await waitFor(() => {
      const nodeEl = sidebar.querySelector(
        '[data-schema-node-id="conn-pg-local:schema:public:table:ledger"]',
      );
      expect(nodeEl).toHaveAttribute("data-active-table", "true");
    });

    // Collapse the connection and filter sidebar to something else
    fireEvent.click(within(pgRow).getByLabelText("Expand local-postgres"));
    expect(within(sidebar).queryByText("ledger")).not.toBeInTheDocument();

    const filterInput = within(sidebar).getByTestId("sidebar-filter");
    fireEvent.change(filterInput, { target: { value: "dev-mysql" } });
    expect(
      within(sidebar).queryByTestId("sidebar-connection-conn-pg-local"),
    ).not.toBeInTheDocument();

    const scrolledNodes: string[] = [];
    const origScrollIntoView = Element.prototype.scrollIntoView;
    Element.prototype.scrollIntoView = function (this: Element) {
      const nodeId = (this as HTMLElement).dataset?.schemaNodeId;
      if (nodeId) scrolledNodes.push(nodeId);
    };

    try {
      const locateBtn = screen.getByTestId("table-locate-in-sidebar");
      fireEvent.click(locateBtn);

      await waitFor(() => {
        const revealed = sidebar.querySelector(
          '[data-schema-node-id="conn-pg-local:schema:public:table:ledger"]',
        );
        expect(revealed).not.toBeNull();
        expect(revealed).toHaveAttribute("data-active-table", "true");
      });

      await waitFor(() => {
        expect(scrolledNodes).toContain(
          "conn-pg-local:schema:public:table:ledger",
        );
      });
    } finally {
      Element.prototype.scrollIntoView = origScrollIntoView;
    }

    // Switching to a non-table tab clears the highlight
    fireEvent.click(screen.getByLabelText("New Query Tab"));
    await waitFor(() => {
      const nodeEl = sidebar.querySelector(
        '[data-schema-node-id="conn-pg-local:schema:public:table:ledger"]',
      );
      expect(nodeEl).not.toHaveAttribute("data-active-table", "true");
    });
  });

  it("indexes tables in Command Palette (Ctrl+K) and opens the selected table tab", async () => {
    render(<App />);
    await waitForHydratedIde();

    fireEvent.keyDown(window, { key: "k", ctrlKey: true });
    const paletteInput = await screen.findByTestId("command-palette-input");

    fireEvent.change(paletteInput, { target: { value: "ledger" } });

    const dialog = screen.getByRole("dialog", { name: "Command Palette" });
    const ledgerResult = await within(dialog).findByRole("button", {
      name: /ledger.*local-postgres/i,
    });
    expect(ledgerResult).toBeInTheDocument();

    fireEvent.click(ledgerResult);

    await waitFor(() => {
      const activeId = useTabsStore.getState().activeTabId;
      const activeTab = useTabsStore
        .getState()
        .tabs.find((t) => t.id === activeId);
      expect(activeTab?.kind).toBe("table");
      expect(activeTab?.title).toBe("ledger");
    });
  });

  it("creates connection and saved-query folders with subfolders and collapses all trees from Sidebar", async () => {
    render(<App />);
    await waitForHydratedIde();

    const sidebar = screen.getByLabelText("Database explorer sidebar");

    // Create Connection Folder + nested Subfolder
    fireEvent.click(within(sidebar).getByTestId("sidebar-new-connection-folder"));
    const connFolderInput = await screen.findByTestId("folder-name-input");
    fireEvent.change(connFolderInput, { target: { value: "Production" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));

    const prodFolderRow = await within(sidebar).findByText("Production");
    expect(prodFolderRow).toBeInTheDocument();

    const newConnSubBtn = await within(sidebar).findByLabelText(
      "New Subfolder in Production",
    );
    fireEvent.click(newConnSubBtn);
    const connSubInput = await screen.findByTestId("folder-name-input");
    fireEvent.change(connSubInput, { target: { value: "EU-West" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));

    expect(await within(sidebar).findByText("EU-West")).toBeInTheDocument();

    // Create Saved Query Folder + nested Subfolder
    fireEvent.click(within(sidebar).getByTestId("sidebar-new-query-folder"));
    const sqFolderInput = await screen.findByTestId("folder-name-input");
    fireEvent.change(sqFolderInput, { target: { value: "Finance" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));

    expect(await within(sidebar).findByText("Finance")).toBeInTheDocument();

    const newSqSubBtn = await within(sidebar).findByLabelText(
      "New Subfolder in Finance",
    );
    fireEvent.click(newSqSubBtn);
    const sqSubInput = await screen.findByTestId("folder-name-input");
    fireEvent.change(sqSubInput, { target: { value: "Audits" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));

    expect(await within(sidebar).findByText("Audits")).toBeInTheDocument();

    // Expand a connection schema tree so we can verify Collapse All collapses everything
    const pgRow = within(sidebar).getByTestId("sidebar-connection-conn-pg-local");
    fireEvent.click(within(pgRow).getByLabelText("Expand local-postgres"));
    expect(await within(sidebar).findByText("public")).toBeInTheDocument();

    // Collapse All Trees
    fireEvent.click(within(sidebar).getByTestId("sidebar-collapse-all-trees"));

    await waitFor(() => {
      expect(within(sidebar).queryByText("public")).not.toBeInTheDocument();
      expect(within(sidebar).queryByText("EU-West")).not.toBeInTheDocument();
      expect(within(sidebar).queryByText("Audits")).not.toBeInTheDocument();
    });
  });

  it("visually picks a target table in the editor and persists/restores target_table in Saved Queries", async () => {
    render(<App />);
    await waitForHydratedIde();

    fireEvent.click(screen.getByLabelText("New Query Tab"));

    const trigger = await screen.findByTestId("editor-table-picker-trigger");
    fireEvent.click(trigger);

    const ledgerOption = await screen.findByTestId(
      "editor-table-picker-option-public.ledger",
    );
    fireEvent.click(ledgerOption);

    await waitFor(() => {
      const activeId = useTabsStore.getState().activeTabId;
      const activeTab = useTabsStore
        .getState()
        .tabs.find((t) => t.id === activeId);
      expect(activeTab?.targetTable).toBe("public.ledger");
    });

    // Save query and confirm target_table is pre-filled and stored
    fireEvent.click(screen.getByRole("button", { name: /^Save$/i }));
    const titleInput = await screen.findByTestId("save-query-title-input");
    fireEvent.change(titleInput, { target: { value: "Ledger Summary" } });

    const modalPickerTrigger = await screen.findByTestId(
      "save-query-table-picker-trigger",
    );
    expect(modalPickerTrigger).toHaveTextContent("public.ledger");

    fireEvent.click(screen.getByRole("button", { name: "Save Query" }));

    await waitFor(() => {
      const saved = useWorkspaceStore
        .getState()
        .savedQueries.find((q) => q.title === "Ledger Summary");
      expect(saved).toBeDefined();
      expect(saved?.target_table).toBe("public.ledger");
    });

    // Close active tab and reopen from Saved Queries in Sidebar
    const savedId = useWorkspaceStore
      .getState()
      .savedQueries.find((q) => q.title === "Ledger Summary")!.id;
    const savedTabId = useTabsStore.getState().activeTabId!;
    act(() => {
      useTabsStore.getState().closeTab(savedTabId);
    });

    const sidebar = screen.getByLabelText("Database explorer sidebar");
    const savedRow = within(sidebar).getByTestId(`sidebar-saved-query-${savedId}`);
    fireEvent.click(within(savedRow).getByText("Ledger Summary"));

    await waitFor(() => {
      const reopenedId = useTabsStore.getState().activeTabId;
      const reopenedTab = useTabsStore
        .getState()
        .tabs.find((t) => t.id === reopenedId);
      expect(reopenedTab?.title).toBe("Ledger Summary");
      expect(reopenedTab?.targetTable).toBe("public.ledger");
    });
  });

  it("supports pointer drag-and-drop to reorder connections/queries and move items or folders between folders and root", async () => {
    render(<App />);
    await waitForHydratedIde();

    const sidebar = screen.getByLabelText("Database explorer sidebar");

    // Seed folders and an extra saved query
    let prodFolderId = "";
    let euFolderId = "";
    let rootQueryId = "";
    await act(async () => {
      const prod = await useWorkspaceStore
        .getState()
        .saveWorkspaceFolder({ name: "Production", parent_id: null });
      const eu = await useWorkspaceStore
        .getState()
        .saveWorkspaceFolder({ name: "EU-West", parent_id: null });
      prodFolderId = prod.id;
      euFolderId = eu.id;
      await useWorkspaceStore.getState().createSavedQueryFolder("Finance");
      const q2 = await useWorkspaceStore.getState().saveWorkspaceQuery({
        id: "",
        workspace_id: "ws-default",
        connection_id: "conn-pg-local",
        folder_name: null,
        target_table: "public.ledger",
        title: "Root Billing Query",
        engine: "postgres",
        body: "SELECT 100;",
        created_at: "",
        updated_at: "",
      });
      rootQueryId = q2.id;
    });

    const assignDropRects = () => {
      const dropEls = Array.from(
        sidebar.querySelectorAll<HTMLElement>("[data-drop-kind]"),
      );
      dropEls.forEach((el, idx) => {
        const top = idx * 30;
        el.getBoundingClientRect = () =>
          ({
            left: 0,
            right: 260,
            top,
            bottom: top + 28,
            width: 260,
            height: 28,
            x: 0,
            y: top,
            toJSON: () => ({}),
          }) as DOMRect;
      });
    };

    const pointerDrag = (
      sourceEl: HTMLElement,
      targetEl: HTMLElement,
      position: "before" | "center" | "after" = "center",
    ) => {
      assignDropRects();
      const sRect = sourceEl.getBoundingClientRect();
      const tRect = targetEl.getBoundingClientRect();
      const targetY =
        position === "before"
          ? tRect.top + 4
          : position === "after"
            ? tRect.bottom - 4
            : tRect.top + 14;

      fireEvent.pointerDown(sourceEl, {
        button: 0,
        clientX: 40,
        clientY: sRect.top + 14,
      });
      fireEvent.pointerMove(window, {
        clientX: 40,
        clientY: sRect.top + 22,
      });
      fireEvent.pointerMove(window, {
        clientX: 40,
        clientY: targetY,
      });
      fireEvent.pointerUp(window, {
        button: 0,
        clientX: 40,
        clientY: targetY,
      });
    };

    // 1. Pointer reorder: move conn-my-dev BEFORE conn-pg-local
    const myDropEl = sidebar.querySelector<HTMLElement>(
      '[data-drop-kind="conn-item"][data-drop-id="conn-my-dev"]',
    )!;
    const pgDropEl = sidebar.querySelector<HTMLElement>(
      '[data-drop-kind="conn-item"][data-drop-id="conn-pg-local"]',
    )!;
    pointerDrag(myDropEl, pgDropEl, "before");

    await waitFor(() => {
      expect(useWorkspaceStore.getState().connections[0]!.id).toBe("conn-my-dev");
    });

    // 2. Pointer move connection into Connection Folder ("Production"), then back to root
    const prodFolderDrop = sidebar.querySelector<HTMLElement>(
      `[data-drop-kind="conn-folder"][data-drop-id="${prodFolderId}"]`,
    )!;
    const myDropAfterReorder = sidebar.querySelector<HTMLElement>(
      '[data-drop-kind="conn-item"][data-drop-id="conn-my-dev"]',
    )!;
    pointerDrag(myDropAfterReorder, prodFolderDrop, "center");

    await waitFor(() => {
      const moved = useWorkspaceStore
        .getState()
        .connections.find((c) => c.id === "conn-my-dev");
      expect(moved?.folder_id).toBe(prodFolderId);
    });

    const connRootDrop = sidebar.querySelector<HTMLElement>(
      '[data-drop-kind="conn-root"]',
    )!;
    const myInsideFolder = sidebar.querySelector<HTMLElement>(
      '[data-drop-kind="conn-item"][data-drop-id="conn-my-dev"]',
    )!;
    pointerDrag(myInsideFolder, connRootDrop, "center");

    await waitFor(() => {
      const movedBack = useWorkspaceStore
        .getState()
        .connections.find((c) => c.id === "conn-my-dev");
      expect(movedBack?.folder_id).toBeNull();
    });

    // 3. Pointer nest EU-West folder inside Production folder
    const euFolderDrop = sidebar.querySelector<HTMLElement>(
      `[data-drop-kind="conn-folder"][data-drop-id="${euFolderId}"]`,
    )!;
    const prodFolderDrop2 = sidebar.querySelector<HTMLElement>(
      `[data-drop-kind="conn-folder"][data-drop-id="${prodFolderId}"]`,
    )!;
    pointerDrag(euFolderDrop, prodFolderDrop2, "center");

    await waitFor(() => {
      const nestedFolder = useWorkspaceStore
        .getState()
        .folders.find((f) => f.id === euFolderId);
      expect(nestedFolder?.parent_id).toBe(prodFolderId);
    });

    // 4. Pointer move Saved Query into "Finance" folder, drag sq-1 onto it (inherits folder + reorders), then move sq-1 back to root
    const rootQueryEl = sidebar.querySelector<HTMLElement>(
      `[data-drop-kind="query-item"][data-drop-id="${rootQueryId}"]`,
    )!;
    const financeFolderEl = sidebar.querySelector<HTMLElement>(
      '[data-drop-kind="query-folder"][data-drop-id="Finance"]',
    )!;
    pointerDrag(rootQueryEl, financeFolderEl, "center");

    await waitFor(() => {
      const movedQuery = useWorkspaceStore
        .getState()
        .savedQueries.find((q) => q.id === rootQueryId);
      expect(movedQuery?.folder_name).toBe("Finance");
    });

    const sq1El = sidebar.querySelector<HTMLElement>(
      '[data-drop-kind="query-item"][data-drop-id="sq-1"]',
    )!;
    const rootQueryInFinanceEl = sidebar.querySelector<HTMLElement>(
      `[data-drop-kind="query-item"][data-drop-id="${rootQueryId}"]`,
    )!;
    pointerDrag(sq1El, rootQueryInFinanceEl, "before");

    await waitFor(() => {
      const queries = useWorkspaceStore.getState().savedQueries;
      const movedSq1 = queries.find((q) => q.id === "sq-1");
      expect(movedSq1?.folder_name).toBe("Finance");
      expect(queries.findIndex((q) => q.id === "sq-1")).toBeLessThan(
        queries.findIndex((q) => q.id === rootQueryId),
      );
    });

    const queryRootDrop = sidebar.querySelector<HTMLElement>(
      '[data-drop-kind="query-root"]',
    )!;
    const sq1InFinance = sidebar.querySelector<HTMLElement>(
      '[data-drop-kind="query-item"][data-drop-id="sq-1"]',
    )!;
    pointerDrag(sq1InFinance, queryRootDrop, "center");

    await waitFor(() => {
      const movedSq1Root = useWorkspaceStore
        .getState()
        .savedQueries.find((q) => q.id === "sq-1");
      expect(movedSq1Root?.folder_name).toBeNull();
    });
  });
});
