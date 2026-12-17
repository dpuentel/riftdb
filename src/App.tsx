import { useCallback, useEffect, useRef, useState } from "react";
import {
  Sidebar,
  StatusBar,
  TopBar,
  WindowResizeHandles,
  WorkspacePane,
} from "@/components/layout";
import {
  CommandPalette,
  ConnectionModal,
  DecoderScriptModal,
  GitRemoteUpdateModal,
  SettingsModal,
  type SettingsTab,
  WorkspaceModal,
} from "@/components/modals";
import { ToastContainer, TooltipProvider } from "@/components/ui";
import { matchesChord } from "@/lib/shortcuts";
import {
  getWindowChromeState,
  isTauriRuntime,
  onGitRemoteUpdates,
  onGitSyncChanged,
  onGitSyncStatus,
  onWindowResized,
  type WindowChromeState,
} from "@/lib/tauri";
import {
  useDecoderStore,
  useGitSyncStore,
  useMonitorStore,
  useSettingsStore,
  useStagingStore,
  useTabsStore,
  useToastStore,
  useUpdaterStore,
  useWorkspaceStore,
} from "@/stores";
import type { ConnectionProfile, GitRemoteUpdateInfo } from "@/types";

const REMOTE_UPDATE_TOAST_ID = "git-remote-update-toast";

export function App() {
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsTab, setSettingsTab] = useState<SettingsTab>("appearance");
  const [connectionModalOpen, setConnectionModalOpen] = useState(false);
  const [editingConnection, setEditingConnection] =
    useState<ConnectionProfile | null>(null);
  const [workspaceModalOpen, setWorkspaceModalOpen] = useState(false);
  const [workspaceModalMode, setWorkspaceModalMode] = useState<
    "create" | "manage"
  >("manage");
  const [decoderModalOpen, setDecoderModalOpen] = useState(false);
  const [windowChrome, setWindowChrome] = useState<WindowChromeState>({
    customTitlebar: false,
    maximized: false,
  });
  const [remoteUpdateState, setRemoteUpdateState] = useState<{
    workspaceId: string;
    info: GitRemoteUpdateInfo;
  } | null>(null);
  const [remoteUpdateModalOpen, setRemoteUpdateModalOpen] = useState(false);

  const sidebarFilterRef = useRef<HTMLInputElement>(null);
  const startupUpdateCheckedRef = useRef(false);
  const initialTabOpenedRef = useRef(false);
  const snoozeUntilMsRef = useRef<number>(0);
  const mutedForSessionRef = useRef<boolean>(false);
  const fetchSnoozeMinsRef = useRef<number>(30);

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
  const dismissToast = useToastStore((s) => s.dismissToast);
  const activeSyncStatus = useGitSyncStore((s) =>
    activeWorkspaceId ? s.statusByWorkspace[activeWorkspaceId] : undefined,
  );
  fetchSnoozeMinsRef.current = activeSyncStatus?.fetch_snooze_mins ?? 30;

  const snoozeRemoteNotifications = useCallback(() => {
    const mins = fetchSnoozeMinsRef.current;
    snoozeUntilMsRef.current = Date.now() + mins * 60_000;
    dismissToast(REMOTE_UPDATE_TOAST_ID);
  }, [dismissToast]);

  const muteRemoteNotificationsForSession = useCallback(() => {
    mutedForSessionRef.current = true;
    dismissToast(REMOTE_UPDATE_TOAST_ID);
  }, [dismissToast]);

  const presentRemoteUpdateNotification = useCallback(
    (workspaceId: string, info: GitRemoteUpdateInfo, force = false) => {
      setRemoteUpdateState({ workspaceId, info });
      if (
        !force &&
        (mutedForSessionRef.current || Date.now() < snoozeUntilMsRef.current)
      ) {
        return;
      }
      const snoozeMins = fetchSnoozeMinsRef.current;
      pushToast({
        id: REMOTE_UPDATE_TOAST_ID,
        variant: "info",
        title: `Updates available in ${info.repo_name}`,
        description: `${info.behind} new commit${info.behind === 1 ? "" : "s"} on branch ${info.branch}.`,
        durationMs: 0,
        actions: [
          {
            label: "View & Pull…",
            variant: "primary",
            onClick: () => {
              setRemoteUpdateModalOpen(true);
            },
          },
          {
            label: `Later (${snoozeMins}m)`,
            variant: "secondary",
            onClick: () => snoozeRemoteNotifications(),
          },
          {
            label: "Mute",
            variant: "ghost",
            onClick: () => muteRemoteNotificationsForSession(),
          },
        ],
      });
    },
    [pushToast, snoozeRemoteNotifications, muteRemoteNotificationsForSession],
  );

  const handlePullRemoteUpdates = useCallback(
    async (rebase: boolean) => {
      const wsId =
        remoteUpdateState?.workspaceId ??
        activeWorkspaceId ??
        useWorkspaceStore.getState().workspaces[0]?.id;
      if (!wsId) return;
      const result = await useGitSyncStore.getState().pullRemote(wsId, rebase);
      setRemoteUpdateState(
        result.status.remote_update
          ? { workspaceId: wsId, info: result.status.remote_update }
          : null,
      );
      snoozeUntilMsRef.current = 0;
      dismissToast(REMOTE_UPDATE_TOAST_ID);
      pushToast({
        variant: "success",
        title: "Pulled latest changes",
        description: result.message || "Pulled latest changes from Git remote.",
      });
    },
    [remoteUpdateState, activeWorkspaceId, dismissToast, pushToast],
  );

  const handleOpenRemoteUpdates = useCallback(async () => {
    const wsId = activeWorkspaceId ?? useWorkspaceStore.getState().workspaces[0]?.id;
    if (remoteUpdateState?.info) {
      setRemoteUpdateModalOpen(true);
      return;
    }
    if (wsId && activeSyncStatus?.remote_update) {
      setRemoteUpdateState({
        workspaceId: wsId,
        info: activeSyncStatus.remote_update,
      });
      setRemoteUpdateModalOpen(true);
      return;
    }
    if (wsId) {
      try {
        const res = await useGitSyncStore.getState().fetchRemote(wsId);
        if (res.status.remote_update) {
          setRemoteUpdateState({
            workspaceId: wsId,
            info: res.status.remote_update,
          });
          setRemoteUpdateModalOpen(true);
          return;
        }
      } catch {
        // Fall through to opening Git Sync settings
      }
    }
    setSettingsTab("git-sync");
    setSettingsOpen(true);
  }, [remoteUpdateState, activeWorkspaceId, activeSyncStatus]);

  useEffect(() => {
    applyDomTokens();
    void (async () => {
      try {
        await Promise.all([
          hydrateSettings(),
          hydrateWorkspace(),
          useDecoderStore.getState().hydrateDecoders(),
          useMonitorStore.getState().hydrateMonitorPrefs(),
        ]);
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
      void useGitSyncStore
        .getState()
        .loadStatus(activeWorkspaceId)
        .then((status) => {
          if (status.remote_update) {
            setRemoteUpdateState({
              workspaceId: activeWorkspaceId,
              info: status.remote_update,
            });
          } else {
            setRemoteUpdateState((prev) =>
              prev?.workspaceId === activeWorkspaceId ? null : prev,
            );
          }
        })
        .catch(() => {});
    }
  }, [activeWorkspaceId]);

  useEffect(() => {
    let active = true;
    const cleanups: Array<() => void> = [];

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
                "External folder changes conflict with local edits. Review in Settings → Git Sync.",
              durationMs: 8000,
              action: {
                label: "Review",
                onClick: () => {
                  setSettingsTab("git-sync");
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
      if (active) cleanups.push(fn);
      else fn();
    });

    void onGitSyncStatus((status) => {
      if (!active) return;
      useGitSyncStore.getState().applyStatusEvent(status);
      const currentWs = useWorkspaceStore.getState().activeWorkspaceId;
      if (status.workspace_id === currentWs) {
        if (!status.remote_update) {
          setRemoteUpdateState(null);
          dismissToast(REMOTE_UPDATE_TOAST_ID);
        } else {
          setRemoteUpdateState({
            workspaceId: status.workspace_id,
            info: status.remote_update,
          });
        }
      }
    }).then((fn) => {
      if (active) cleanups.push(fn);
      else fn();
    });

    void onGitRemoteUpdates((event) => {
      if (!active) return;
      useGitSyncStore
        .getState()
        .applyRemoteUpdateEvent(event.workspace_id, event.info);
      if (event.info.behind > 0) {
        presentRemoteUpdateNotification(event.workspace_id, event.info);
      }
    }).then((fn) => {
      if (active) cleanups.push(fn);
      else fn();
    });

    return () => {
      active = false;
      for (const fn of cleanups) {
        fn();
      }
    };
  }, [pushToast, dismissToast, presentRemoteUpdateNotification]);

  useEffect(() => {
    let active = true;
    let unlistenResize: (() => void) | null = null;

    void getWindowChromeState().then((state) => {
      if (active) setWindowChrome(state);
    });
    void onWindowResized((maximized) => {
      if (active) {
        setWindowChrome((prev) =>
          prev.maximized === maximized ? prev : { ...prev, maximized },
        );
      }
    }).then((fn) => {
      if (active) unlistenResize = fn;
      else fn();
    });

    return () => {
      active = false;
      unlistenResize?.();
    };
  }, []);

  return (
    <TooltipProvider delayDuration={300}>
      <div
        className={`flex h-screen w-screen flex-col overflow-hidden bg-[var(--bg-base)] text-[var(--text-primary)] ${
          windowChrome.customTitlebar && !windowChrome.maximized
            ? "border border-[var(--border-strong)]"
            : ""
        }`}
      >
        <TopBar
          customTitlebar={windowChrome.customTitlebar}
          isMaximized={windowChrome.maximized}
          onMaximizedChange={(maximized) =>
            setWindowChrome((prev) => ({ ...prev, maximized }))
          }
          onOpenCommandPalette={() => setPaletteOpen(true)}
          onOpenSettings={() => {
            setSettingsTab("appearance");
            setSettingsOpen(true);
          }}
          onOpenWorkspacePortability={() => {
            setSettingsTab("data");
            setSettingsOpen(true);
          }}
          onOpenCreateWorkspace={() => {
            setWorkspaceModalMode("create");
            setWorkspaceModalOpen(true);
          }}
          onOpenManageWorkspaces={() => {
            setWorkspaceModalMode("manage");
            setWorkspaceModalOpen(true);
          }}
        />

        <div className="flex min-h-0 min-w-0 flex-1 overflow-hidden">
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
            setSettingsTab("git-sync");
            setSettingsOpen(true);
          }}
          onOpenRemoteUpdates={() => void handleOpenRemoteUpdates()}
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
          onOpenCreateWorkspace={() => {
            setWorkspaceModalMode("create");
            setWorkspaceModalOpen(true);
          }}
          onOpenManageWorkspaces={() => {
            setWorkspaceModalMode("manage");
            setWorkspaceModalOpen(true);
          }}
          onOpenDecoderScripts={() => setDecoderModalOpen(true)}
          onOpenGitSync={() => {
            setSettingsTab("git-sync");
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
          onOpenManageWorkspaces={() => {
            setSettingsOpen(false);
            setWorkspaceModalMode("manage");
            setWorkspaceModalOpen(true);
          }}
          onRemoteUpdateFound={(workspaceId, info) => {
            presentRemoteUpdateNotification(workspaceId, info, true);
          }}
        />
        <WorkspaceModal
          open={workspaceModalOpen}
          onOpenChange={setWorkspaceModalOpen}
          initialMode={workspaceModalMode}
        />
        <DecoderScriptModal
          open={decoderModalOpen}
          onOpenChange={setDecoderModalOpen}
        />
        <GitRemoteUpdateModal
          open={remoteUpdateModalOpen}
          onOpenChange={setRemoteUpdateModalOpen}
          updateInfo={remoteUpdateState?.info ?? null}
          snoozeMins={activeSyncStatus?.fetch_snooze_mins ?? 30}
          onPull={handlePullRemoteUpdates}
          onSnooze={snoozeRemoteNotifications}
          onMuteSession={muteRemoteNotificationsForSession}
          onOpenGitSettings={() => {
            setSettingsTab("git-sync");
            setSettingsOpen(true);
          }}
        />
        <ToastContainer />
        <WindowResizeHandles
          enabled={windowChrome.customTitlebar && !windowChrome.maximized}
        />
      </div>
    </TooltipProvider>
  );
}
