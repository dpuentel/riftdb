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

describe("Workspace Git Sync (RiftQL Parity)", () => {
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

  it("supports Settings -> Git Sync tab, migration modes, HTTPS credentials, automation options, and Git CLI actions", async () => {
    const pickDirSpy = vi
      .spyOn(tauri, "pickOpenDirectory")
      .mockResolvedValue("/tmp/team-riftdb-sync");

    render(
      <TooltipProvider>
        <SettingsModal open onOpenChange={() => {}} initialTab="git-sync" />
      </TooltipProvider>,
    );

    expect(await screen.findByTestId("git-sync-badge")).toHaveTextContent(
      "SQLite Only",
    );

    // Pick folder & inspect
    fireEvent.click(screen.getByRole("button", { name: /Browse/i }));
    await waitFor(() =>
      expect(
        (screen.getByLabelText("Git sync workspace folder") as HTMLInputElement)
          .value,
      ).toBe("/tmp/team-riftdb-sync"),
    );

    // Typing a remote URL on an empty folder auto-selects Clone Repo mode
    fireEvent.change(screen.getByLabelText("Git repository URL"), {
      target: { value: "https://github.com/org/db-workspace.git" },
    });
    await waitFor(() =>
      expect(
        screen.getByRole("button", { name: "Clone Repo & Enable Sync" }),
      ).toBeInTheDocument(),
    );
    expect(
      screen.getByLabelText("Git HTTPS username"),
    ).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText("Git HTTPS username"), {
      target: { value: "alice" },
    });
    fireEvent.change(screen.getByLabelText("Git HTTPS password or token"), {
      target: { value: "pat_super_secret" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save Credentials" }));
    await waitFor(() =>
      expect(screen.getByText("Saved in Keychain/Vault")).toBeInTheDocument(),
    );

    // Switch explicitly to Migrate SQLite -> Folder & Enable
    fireEvent.click(
      screen.getByRole("button", {
        name: /Export current workspace into this folder/i,
      }),
    );
    fireEvent.click(
      screen.getByRole("button", { name: "Migrate SQLite → Folder & Enable" }),
    );

    await waitFor(() =>
      expect(screen.getByTestId("git-sync-badge")).toHaveTextContent(
        "Enabled",
      ),
    );

    // Toggle Auto-Commit & Push + Auto-Fetch and verify delay/interval controls
    fireEvent.click(screen.getByLabelText("Auto-commit and push changes to Git"));
    const delaySelect = await screen.findByLabelText("Auto-push delay");
    fireEvent.change(delaySelect, { target: { value: "30" } });

    fireEvent.click(screen.getByLabelText("Auto-fetch remote Git updates"));
    const intervalSelect = await screen.findByLabelText("Auto-fetch interval");
    fireEvent.change(intervalSelect, { target: { value: "15" } });
    const snoozeSelect = await screen.findByLabelText(
      "Remote update snooze duration",
    );
    fireEvent.change(snoozeSelect, { target: { value: "60" } });

    const wsId = useWorkspaceStore.getState().activeWorkspaceId!;
    await waitFor(() => {
      const s = useGitSyncStore.getState().statusByWorkspace[wsId];
      expect(s?.auto_push).toBe(true);
      expect(s?.auto_push_delay_secs).toBe(30);
      expect(s?.auto_fetch).toBe(true);
      expect(s?.auto_fetch_interval_mins).toBe(15);
      expect(s?.fetch_snooze_mins).toBe(60);
    });

    // Git commit & push
    fireEvent.change(screen.getByLabelText("Git commit message"), {
      target: { value: "chore: share workspace" },
    });
    const commitBtn = screen.getByRole("button", { name: "Commit" });
    await waitFor(() => expect(commitBtn).toBeEnabled());
    fireEvent.click(commitBtn);
    await waitFor(() =>
      expect(
        useToastStore
          .getState()
          .toasts.some((t) => t.title === "Git commit complete"),
      ).toBe(true),
    );

    const commitPushBtn = screen.getByRole("button", { name: "Commit & Push" });
    await waitFor(() => expect(commitPushBtn).toBeEnabled());
    fireEvent.click(commitPushBtn);
    await waitFor(() =>
      expect(
        useToastStore
          .getState()
          .toasts.some((t) => t.title === "Git commit & push complete"),
      ).toBe(true),
    );

    // Disable keeps SQLite intact and switches badge to SQLite Only
    const masterSwitch = screen.getByLabelText(
      "Enable Git-friendly workspace sync",
    );
    await waitFor(() => expect(masterSwitch).toBeEnabled());
    fireEvent.click(masterSwitch);
    await waitFor(() =>
      expect(screen.getByTestId("git-sync-badge")).toHaveTextContent(
        "SQLite Only",
      ),
    );
    expect(useWorkspaceStore.getState().connections.length).toBeGreaterThan(0);

    // Clear credentials
    const clearCredsBtn = screen.getByRole("button", {
      name: "Clear Credentials",
    });
    await waitFor(() => expect(clearCredsBtn).toBeEnabled());
    fireEvent.click(clearCredsBtn);
    await waitFor(() =>
      expect(
        screen.queryByText("Saved in Keychain/Vault"),
      ).not.toBeInTheDocument(),
    );

    pickDirSpy.mockRestore();
  });

  it("reloads external git pull edits safely and handles StatusBar Pushing/↓N badge and Remote Update Modal", async () => {
    const wsId = useWorkspaceStore.getState().activeWorkspaceId!;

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

    // Simulate external disk update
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

    expect(cleanTab?.query).toBe("SELECT 100;");
    expect(cleanTab?.title).toBe("Clean Query v2");
    expect(dirtyTab?.query).toBe("SELECT 222; -- local unsaved edit");
    expect(dirtyTab?.dirty).toBe(true);
    expect(deletedTab).toBeDefined();
    expect(deletedTab?.savedQueryId).toBeNull();
    expect(deletedTab?.dirty).toBe(true);

    // StatusBar shows branch name
    expect(screen.getByTestId("statusbar-git-sync")).toHaveTextContent("main");

    // Simulate Pushing... state in StatusBar
    act(() => {
      tauri.__emitMockGitSyncStatus(wsId, { is_pushing: true });
    });
    expect(screen.getByTestId("statusbar-git-sync")).toHaveTextContent(
      "Pushing…",
    );

    act(() => {
      tauri.__emitMockGitSyncStatus(wsId, { is_pushing: false });
    });
    expect(screen.getByTestId("statusbar-git-sync")).toHaveTextContent("main");

    // Simulate incoming remote updates -> persistent toast + ↓2 badge -> GitRemoteUpdateModal
    act(() => {
      tauri.__emitMockGitRemoteUpdates(wsId, {
        repo_name: "team-db",
        branch: "main",
        remote_url: "https://github.com/org/team-db.git",
        behind: 2,
        ahead: 1,
        changed_files: 1,
        remote_head: "abc1234",
        commits: [
          {
            hash: "abc1234",
            author: "Bob",
            message: "feat: add replica connection",
            date: "2 minutes ago",
          },
        ],
      });
    });

    expect(await screen.findByText("Updates available in team-db")).toBeInTheDocument();
    expect(screen.getByTestId("statusbar-git-behind")).toHaveTextContent("↓2");

    // Open modal from toast View & Pull… button
    fireEvent.click(screen.getByRole("button", { name: "View & Pull…" }));
    expect(
      await screen.findByTestId("git-remote-update-modal"),
    ).toBeInTheDocument();
    expect(
      screen.getByText("feat: add replica connection"),
    ).toBeInTheDocument();

    // Since ahead > 0 and changed_files > 0, primary action is Pull (Rebase & Autostash)
    fireEvent.click(
      screen.getByRole("button", { name: /Pull \(Rebase & Autostash\)/i }),
    );
    await waitFor(() =>
      expect(
        screen.queryByTestId("git-remote-update-modal"),
      ).not.toBeInTheDocument(),
    );
    expect(
      screen.queryByTestId("statusbar-git-behind"),
    ).not.toBeInTheDocument();
  });

  it("supports CloneRepo & ImportFromFolder modes", async () => {
    const wsId = useWorkspaceStore.getState().activeWorkspaceId!;

    tauri.__seedMockGitDiskSnapshot("/tmp/cloned-repo", {
      workspace_name: "Cloned Team Workspace",
      folders: {},
      connections: {
        "conn-cloned": {
          id: "conn-cloned",
          folder_id: null,
          name: "Cloned Analytics",
          engine: "postgres",
          environment: "staging",
          host: "analytics.cloned.internal",
          port: 5432,
          database_name: "dw",
          username: "bi",
          tls: {
            mode: "disable",
            ca_cert_path: null,
            client_cert_path: null,
          },
          ssh: {
            enabled: false,
            host: null,
            port: 22,
            username: null,
            auth_method: "agent",
            private_key_path: null,
            known_host_fingerprint: null,
          },
          read_only: true,
          options: {},
          sort_order: 0,
        },
      },
      saved_queries: {},
    });

    const res = await useGitSyncStore.getState().configureAndEnable({
      workspaceId: wsId,
      folderPath: "/tmp/cloned-repo",
      remoteUrl: "git@github.com:org/cloned-repo.git",
      branch: "main",
      migrationMode: "clone-repo",
      initGit: false,
      autoSync: true,
      username: null,
      password: null,
    });

    expect(res.workspace_reloaded).toBe(true);
    expect(
      useWorkspaceStore
        .getState()
        .connections.some((c) => c.id === "conn-cloned"),
    ).toBe(true);
  });

  it("surfaces 3-way merge conflicts and resolves them from the Settings Git Sync tab", async () => {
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
        <SettingsModal open onOpenChange={() => {}} initialTab="git-sync" />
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
      expect(screen.getByTestId("git-sync-badge")).toHaveTextContent(
        "Enabled",
      ),
    );
    const resolved = useWorkspaceStore
      .getState()
      .savedQueries.find((q) => q.id === "sq-conflict");
    expect(resolved?.body).toBe("SELECT 'disk-version';");
  });
});
