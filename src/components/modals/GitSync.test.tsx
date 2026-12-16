import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { App } from "@/App";
import { SettingsModal } from "./SettingsModal";
import { TooltipProvider } from "@/components/ui";
import * as tauri from "@/lib/tauri";
import {
  useGitSyncStore,
  useTabsStore,
  useToastStore,
  useWorkspaceStore,
} from "@/stores";

describe("Workspace Git Sync (V2-01)", () => {
  beforeEach(async () => {
    tauri.__resetMockBackend();
    useToastStore.getState().clearToasts();
    useTabsStore.getState().resetTabs();
    useGitSyncStore.setState({
      statusByWorkspace: {},
      repoStatusByWorkspace: {},
      busy: false,
      error: null,
    });
    await useWorkspaceStore.getState().hydrateWorkspace();
  });

  it("binds a workspace folder, runs git commit/pull/push, and unbinds safely", async () => {
    const pickDirSpy = vi
      .spyOn(tauri, "pickOpenDirectory")
      .mockResolvedValue("/tmp/team-riftdb-sync");

    render(
      <TooltipProvider>
        <SettingsModal open onOpenChange={() => {}} initialTab="data" />
      </TooltipProvider>,
    );

    expect(await screen.findByTestId("git-sync-badge")).toHaveTextContent(
      "Not Bound",
    );

    fireEvent.click(screen.getByRole("button", { name: /Browse/i }));
    await waitFor(() =>
      expect(
        (screen.getByLabelText("Git Sync folder path") as HTMLInputElement)
          .value,
      ).toBe("/tmp/team-riftdb-sync"),
    );

    fireEvent.click(screen.getByRole("button", { name: "Bind Folder" }));

    await waitFor(() =>
      expect(screen.getByTestId("git-sync-badge")).toHaveTextContent("Synced"),
    );
    expect(screen.getByTestId("git-sync-bound-dir")).toHaveTextContent(
      "/tmp/team-riftdb-sync",
    );

    // Git CLI commit + push
    fireEvent.change(screen.getByLabelText("Git commit message"), {
      target: { value: "chore: share workspace" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Commit" }));
    await waitFor(() =>
      expect(
        useToastStore
          .getState()
          .toasts.some((t) => t.title === "Git commit complete"),
      ).toBe(true),
    );

    fireEvent.click(screen.getByRole("button", { name: "Push" }));
    await waitFor(() =>
      expect(
        useToastStore
          .getState()
          .toasts.some((t) => t.title === "Git push complete"),
      ).toBe(true),
    );

    // Unbind preserves local workspace connections
    fireEvent.click(screen.getByRole("button", { name: "Unbind" }));
    await waitFor(() =>
      expect(screen.getByTestId("git-sync-badge")).toHaveTextContent(
        "Not Bound",
      ),
    );
    expect(useWorkspaceStore.getState().connections.length).toBeGreaterThan(0);

    pickDirSpy.mockRestore();
  });

  it("reloads external git pull edits safely without crashing open clean, dirty, or orphaned tabs", async () => {
    const wsId = useWorkspaceStore.getState().activeWorkspaceId!;

    // Seed two saved queries in mock workspace
    const cleanQuery = await useWorkspaceStore.getState().saveWorkspaceQuery({
      id: "sq-clean",
      workspace_id: wsId,
      connection_id: "conn-pg-local",
      folder_name: "Ops",
      title: "Clean Query",
      engine: "postgres",
      body: "SELECT 1;",
      created_at: "",
      updated_at: "",
    });
    const dirtyQuery = await useWorkspaceStore.getState().saveWorkspaceQuery({
      id: "sq-dirty",
      workspace_id: wsId,
      connection_id: "conn-pg-local",
      folder_name: "Ops",
      title: "Dirty Query",
      engine: "postgres",
      body: "SELECT 2;",
      created_at: "",
      updated_at: "",
    });
    const deletedQuery = await useWorkspaceStore.getState().saveWorkspaceQuery({
      id: "sq-deleted",
      workspace_id: wsId,
      connection_id: "conn-pg-local",
      folder_name: "Ops",
      title: "Removed Query",
      engine: "postgres",
      body: "SELECT 3;",
      created_at: "",
      updated_at: "",
    });

    render(<App />);

    await waitFor(() =>
      expect(useTabsStore.getState().tabs.length).toBeGreaterThanOrEqual(1),
    );

    const conn = useWorkspaceStore
      .getState()
      .connections.find((c) => c.id === "conn-pg-local")!;

    let cleanTabId = "";
    let dirtyTabId = "";
    let deletedTabId = "";
    act(() => {
      cleanTabId = useTabsStore
        .getState()
        .openSavedQueryTab(cleanQuery, conn).id;
      dirtyTabId = useTabsStore
        .getState()
        .openSavedQueryTab(dirtyQuery, conn).id;
      useTabsStore
        .getState()
        .updateTabQuery(dirtyTabId, "SELECT 222; -- local unsaved edit");
      deletedTabId = useTabsStore
        .getState()
        .openSavedQueryTab(deletedQuery, conn).id;
    });

    await useGitSyncStore
      .getState()
      .bindFolder(wsId, "/tmp/pull-sync-repo", true, "merge");

    // Simulate an external `git pull` changing connection host, cleanQuery, dirtyQuery, and deleting deletedQuery
    await act(async () => {
      await tauri.__simulateExternalGitSyncChange(wsId, (disk) => {
        if (disk.connections["conn-pg-local"]) {
          disk.connections["conn-pg-local"].host = "db.pulled.internal";
        }
        if (disk.saved_queries["sq-clean"]) {
          disk.saved_queries["sq-clean"].body = "SELECT 100;";
          disk.saved_queries["sq-clean"].title = "Clean Query v2";
        }
        if (disk.saved_queries["sq-dirty"]) {
          disk.saved_queries["sq-dirty"].body = "SELECT 200;";
        }
        delete disk.saved_queries["sq-deleted"];
      });
    });

    await waitFor(() => {
      const updatedConn = useWorkspaceStore
        .getState()
        .connections.find((c) => c.id === "conn-pg-local");
      expect(updatedConn?.host).toBe("db.pulled.internal");
    });

    const tabs = useTabsStore.getState().tabs;
    const cleanTab = tabs.find((t) => t.id === cleanTabId);
    const dirtyTab = tabs.find((t) => t.id === dirtyTabId);
    const deletedTab = tabs.find((t) => t.id === deletedTabId);

    // Clean tab picked up remote update
    expect(cleanTab?.query).toBe("SELECT 100;");
    expect(cleanTab?.title).toBe("Clean Query v2");
    // Dirty tab kept unsaved user edits intact
    expect(dirtyTab?.query).toBe("SELECT 222; -- local unsaved edit");
    expect(dirtyTab?.dirty).toBe(true);
    // Deleted query tab remained open as an unsaved scratchpad
    expect(deletedTab).toBeDefined();
    expect(deletedTab?.savedQueryId).toBeNull();
    expect(deletedTab?.dirty).toBe(true);

    expect(screen.getByTestId("statusbar-git-sync")).toHaveTextContent(
      "Git: main",
    );
  });

  it("surfaces 3-way merge conflicts and resolves them from the Settings Data panel", async () => {
    const wsId = useWorkspaceStore.getState().activeWorkspaceId!;

    await useWorkspaceStore.getState().saveWorkspaceQuery({
      id: "sq-conflict",
      workspace_id: wsId,
      connection_id: "conn-pg-local",
      folder_name: null,
      title: "Revenue Report",
      engine: "postgres",
      body: "SELECT 1;",
      created_at: "",
      updated_at: "",
    });

    await useGitSyncStore
      .getState()
      .bindFolder(wsId, "/tmp/conflict-repo", false, "merge");

    // Local edit + external disk edit on the same saved query
    await useWorkspaceStore.getState().saveWorkspaceQuery({
      id: "sq-conflict",
      workspace_id: wsId,
      connection_id: "conn-pg-local",
      folder_name: null,
      title: "Revenue Report",
      engine: "postgres",
      body: "SELECT 'local-version';",
      created_at: "",
      updated_at: "",
    });

    await tauri.__simulateExternalGitSyncChange(wsId, (disk) => {
      if (disk.saved_queries["sq-conflict"]) {
        disk.saved_queries["sq-conflict"].body = "SELECT 'disk-version';";
      }
    });
    await useGitSyncStore.getState().loadStatus(wsId);

    render(
      <TooltipProvider>
        <SettingsModal open onOpenChange={() => {}} initialTab="data" />
      </TooltipProvider>,
    );

    expect(
      await screen.findByTestId("git-sync-conflict-sq-conflict"),
    ).toBeInTheDocument();
    expect(screen.getByTestId("git-sync-badge")).toHaveTextContent(
      "1 Conflict",
    );

    fireEvent.click(screen.getByRole("button", { name: "Take Disk" }));

    await waitFor(() =>
      expect(screen.getByTestId("git-sync-badge")).toHaveTextContent("Synced"),
    );
    const resolved = useWorkspaceStore
      .getState()
      .savedQueries.find((q) => q.id === "sq-conflict");
    expect(resolved?.body).toBe("SELECT 'disk-version';");
  });
});
