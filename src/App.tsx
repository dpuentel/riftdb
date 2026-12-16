import { useEffect, useRef, useState } from "react";
import {
  Sidebar,
  StatusBar,
  TopBar,
  WorkspacePane,
} from "@/components/layout";
import {
  CommandPalette,
  ConnectionModal,
  SettingsModal,
  type SettingsTab,
} from "@/components/modals";
import { ToastContainer, TooltipProvider } from "@/components/ui";
import { matchesChord } from "@/lib/shortcuts";
import { isTauriRuntime, onGitSyncChanged } from "@/lib/tauri";
import {
  useGitSyncStore,
  useSettingsStore,
  useStagingStore,
  useTabsStore,
  useToastStore,
  useUpdaterStore,
  useWorkspaceStore,
} from "@/stores";
import type { ConnectionProfile } from "@/types";

export function App() {
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsTab, setSettingsTab] = useState<SettingsTab>("appearance");
  const [connectionModalOpen, setConnectionModalOpen] = useState(false);
  const [editingConnection, setEditingConnection] =
    useState<ConnectionProfile | null>(null);

  const sidebarFilterRef = useRef<HTMLInputElement>(null);
  const startupUpdateCheckedRef = useRef(false);
  const initialTabOpenedRef = useRef(false);

  const hydrateSettings = useSettingsStore((s) => s.hydrateSettings);
  const settingsHydrated = useSettingsStore((s) => s.hydrated);
  const autoCheckUpdates = useSettingsStore((s) => s.autoCheckUpdates);
  const applyDomTokens = useSettingsStore((s) => s.applyDomTokens);
  const toggleSidebar = useSettingsStore((s) => s.toggleSidebar);
  const setSidebarVisible = useSettingsStore((s) => s.setSidebarVisible);
  const shortcuts = useSettingsStore((s) => s.shortcuts);

  const hydrateWorkspace = useWorkspaceStore((s) => s.hydrateWorkspace);
  const activeWorkspaceId = useWorkspaceStore((s) => s.activeWorkspaceId);
  const connections = useWorkspaceStore((s) => s.connections);
  const connectionEditorDrafts = useWorkspaceStore(
    (s) => s.connectionEditorDrafts,
  );

  const tabs = useTabsStore((s) => s.tabs);
  const activeTabId = useTabsStore((s) => s.activeTabId);
  const openOrFocusConnectionTab = useTabsStore(
    (s) => s.openOrFocusConnectionTab,
  );
  const openNewQueryTab = useTabsStore((s) => s.openNewQueryTab);
  const closeTab = useTabsStore((s) => s.closeTab);
  const nextTab = useTabsStore((s) => s.nextTab);
  const prevTab = useTabsStore((s) => s.prevTab);
  const hydrateSessionTabs = useTabsStore((s) => s.hydrateSessionTabs);

  const pushToast = useToastStore((s) => s.pushToast);

  useEffect(() => {
    applyDomTokens();
    void (async () => {
      try {
        await Promise.all([hydrateSettings(), hydrateWorkspace()]);
        const wsState = useWorkspaceStore.getState();
        const restored = await hydrateSessionTabs(
          wsState.connections,
          wsState.savedQueries,
        );
        if (restored) {
          initialTabOpenedRef.current = true;
        }
      } catch (err) {
        pushToast({
          variant: "error",
          title: "Initialization failed",
          description: err instanceof Error ? err.message : String(err),
        });
      }
    })();
  }, [
    applyDomTokens,
    hydrateSettings,
    hydrateWorkspace,
    hydrateSessionTabs,
    pushToast,
  ]);

  useEffect(() => {
    if (
      !initialTabOpenedRef.current &&
      tabs.length === 0 &&
      connections.length > 0
    ) {
      initialTabOpenedRef.current = true;
      const firstConn = connections[0]!;
      openOrFocusConnectionTab(
        firstConn,
        connectionEditorDrafts[firstConn.id] ?? null,
      );
    }
  }, [
    tabs.length,
    connections,
    connectionEditorDrafts,
    openOrFocusConnectionTab,
  ]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (matchesChord(e, shortcuts["palette.open"])) {
        e.preventDefault();
        setPaletteOpen((prev) => !prev);
      } else if (matchesChord(e, shortcuts["settings.open"])) {
        e.preventDefault();
        setSettingsOpen(true);
      } else if (matchesChord(e, shortcuts["sidebar.toggle"])) {
        e.preventDefault();
        toggleSidebar();
      } else if (matchesChord(e, shortcuts["sidebar.filter"])) {
        e.preventDefault();
        setSidebarVisible(true);
        requestAnimationFrame(() => sidebarFilterRef.current?.focus());
      } else if (matchesChord(e, shortcuts["tab.new"])) {
        e.preventDefault();
        openNewQueryTab(connections[0] ?? null);
      } else if (matchesChord(e, shortcuts["tab.close"])) {
        if (activeTabId) {
          e.preventDefault();
          closeTab(activeTabId);
        }
      } else if (matchesChord(e, shortcuts["tab.next"])) {
        e.preventDefault();
        nextTab();
      } else if (matchesChord(e, shortcuts["tab.prev"])) {
        e.preventDefault();
        prevTab();
      } else if (matchesChord(e, shortcuts["staging.review"])) {
        e.preventDefault();
        useStagingStore.getState().toggleDrawer();
      }
    };

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [
    shortcuts,
    connections,
    activeTabId,
    toggleSidebar,
    setSidebarVisible,
    openNewQueryTab,
    closeTab,
    nextTab,
    prevTab,
  ]);

  useEffect(() => {
    if (
      startupUpdateCheckedRef.current ||
      !settingsHydrated ||
      !autoCheckUpdates ||
      !isTauriRuntime()
    ) {
      return;
    }
    startupUpdateCheckedRef.current = true;
    void (async () => {
      await useUpdaterStore.getState().loadRuntimeInfo();
      const result = await useUpdaterStore.getState().checkForUpdates();
      if (result?.available) {
        pushToast({
          variant: "info",
          title: `Update available: v${result.latestVersion ?? ""}`,
          description: result.autoInstallSupported
            ? `You are running v${result.currentVersion}. Install the update now or open Settings.`
            : result.statusMessage,
          durationMs: 10000,
          action: {
            label: result.autoInstallSupported ? "Update Now" : "View Update",
            onClick: () => {
              setSettingsTab("updates");
              setSettingsOpen(true);
              if (result.autoInstallSupported) {
                void useUpdaterStore.getState().installUpdate();
              }
            },
          },
        });
      }
    })();
  }, [settingsHydrated, autoCheckUpdates, pushToast]);

  useEffect(() => {
    if (activeWorkspaceId) {
      void useGitSyncStore.getState().loadStatus(activeWorkspaceId).catch(() => {});
    }
  }, [activeWorkspaceId]);

  useEffect(() => {
    let active = true;
    let unlisten: (() => void) | undefined;

    void onGitSyncChanged((event) => {
      if (!active) return;
      void useGitSyncStore
        .getState()
        .applyExternalEvent(event)
        .then(() => {
          if (!active) return;
          if (event.report.conflicts.length > 0) {
            pushToast({
              variant: "warning",
              title: `Git Sync conflict (${event.report.conflicts.length})`,
              description:
                "External folder changes conflict with local edits. Review in Settings → Data.",
              durationMs: 8000,
              action: {
                label: "Review",
                onClick: () => {
                  setSettingsTab("data");
                  setSettingsOpen(true);
                },
              },
            });
          } else if (event.report.pulled_count > 0) {
            pushToast({
              variant: "info",
              title: "Workspace synced from disk",
              description: `Reloaded ${event.report.pulled_count} updated item(s) from Git Sync folder.`,
            });
          }
        });
    }).then((fn) => {
      if (active) {
        unlisten = fn;
      } else {
        fn();
      }
    });

    return () => {
      active = false;
      unlisten?.();
    };
  }, [pushToast]);

  return (
    <TooltipProvider delayDuration={300}>
      <div className="flex h-screen w-screen flex-col overflow-hidden bg-[var(--bg-base)] text-[var(--text-primary)]">
        <TopBar
          onOpenCommandPalette={() => setPaletteOpen(true)}
          onOpenSettings={() => {
            setSettingsTab("appearance");
            setSettingsOpen(true);
          }}
          onOpenWorkspacePortability={() => {
            setSettingsTab("data");
            setSettingsOpen(true);
          }}
        />

        <div className="flex min-h-0 flex-1 overflow-hidden">
          <Sidebar
            ref={sidebarFilterRef}
            onNewConnection={() => {
              setEditingConnection(null);
              setConnectionModalOpen(true);
            }}
            onEditConnection={(conn) => {
              setEditingConnection(conn);
              setConnectionModalOpen(true);
            }}
          />
          <WorkspacePane />
        </div>

        <StatusBar
          onOpenGitSync={() => {
            setSettingsTab("data");
            setSettingsOpen(true);
          }}
        />

        <CommandPalette
          open={paletteOpen}
          onOpenChange={setPaletteOpen}
          onOpenSettings={() => {
            setSettingsTab("appearance");
            setSettingsOpen(true);
          }}
          onOpenWorkspacePortability={() => {
            setSettingsTab("data");
            setSettingsOpen(true);
          }}
          onNewConnection={() => {
            setEditingConnection(null);
            setConnectionModalOpen(true);
          }}
        />
        <ConnectionModal
          open={connectionModalOpen}
          onOpenChange={setConnectionModalOpen}
          initialConnection={editingConnection}
        />
        <SettingsModal
          open={settingsOpen}
          onOpenChange={setSettingsOpen}
          initialTab={settingsTab}
        />
        <ToastContainer />
      </div>
    </TooltipProvider>
  );
}
