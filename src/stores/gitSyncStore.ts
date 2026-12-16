import { create } from "zustand";
import {
  bindWorkspaceGitSync,
  configureGitSync,
  disableGitSync,
  getGitSyncStatus,
  gitCommitPushWorkspace,
  gitFetchWorkspace,
  gitInitWorkspace,
  gitPullWorkspace,
  gitSyncCommit,
  gitSyncPull,
  gitSyncPush,
  gitSyncRepoStatus,
  inspectGitSyncFolder,
  resolveGitSyncConflict,
  saveGitCredentials,
  setGitSyncAuto,
  syncGitWorkspaceDirection,
  syncWorkspaceNow,
  unbindWorkspaceGitSync,
  updateGitSyncOptions,
} from "@/lib/tauri";
import type {
  FolderInspection,
  GitRemoteUpdateInfo,
  GitRepoStatus,
  GitSyncActionResult,
  GitSyncCliResult,
  GitSyncConflictResolution,
  GitSyncEntityKind,
  GitSyncEvent,
  GitSyncInitialStrategy,
  GitSyncMigrationMode,
  GitSyncPullResult,
  GitSyncReport,
  GitSyncStatus,
} from "@/types";
import { useTabsStore } from "./tabsStore";
import { useWorkspaceStore } from "./workspaceStore";

interface GitSyncState {
  statusByWorkspace: Record<string, GitSyncStatus>;
  repoStatusByWorkspace: Record<string, GitRepoStatus>;
  busy: boolean;
  error: string | null;

  loadStatus: (workspaceId: string) => Promise<GitSyncStatus>;
  inspectFolder: (folderPath: string) => Promise<FolderInspection>;
  configureAndEnable: (params: {
    workspaceId: string;
    folderPath: string;
    remoteUrl: string | null;
    branch: string | null;
    migrationMode: GitSyncMigrationMode;
    initGit: boolean;
    autoSync: boolean;
    username: string | null;
    password: string | null;
  }) => Promise<GitSyncActionResult>;
  disableSync: (workspaceId: string) => Promise<GitSyncStatus>;
  saveCredentials: (params: {
    workspaceId: string;
    username: string | null;
    password: string | null;
    clear: boolean;
  }) => Promise<GitSyncStatus>;
  updateOptions: (params: {
    workspaceId: string;
    autoSync: boolean;
    autoPush: boolean;
    autoPushDelaySecs: number;
    autoFetch: boolean;
    autoFetchIntervalMins: number;
    fetchSnoozeMins: number;
  }) => Promise<GitSyncStatus>;
  syncDirection: (
    workspaceId: string,
    direction: "to-disk" | "from-disk" | "merge",
  ) => Promise<GitSyncActionResult>;
  initGitRepo: (params: {
    workspaceId: string;
    folderPath?: string | null;
    remoteUrl?: string | null;
    branch?: string | null;
  }) => Promise<GitSyncActionResult>;
  fetchRemote: (workspaceId: string) => Promise<GitSyncActionResult>;
  pullRemote: (
    workspaceId: string,
    rebase?: boolean,
  ) => Promise<GitSyncActionResult>;
  commitAndPush: (
    workspaceId: string,
    message: string,
    push: boolean,
  ) => Promise<GitSyncActionResult>;

  // Legacy/compat helpers
  bindFolder: (
    workspaceId: string,
    syncDir: string,
    autoSync: boolean,
    strategy: GitSyncInitialStrategy,
  ) => Promise<GitSyncReport>;
  unbindFolder: (workspaceId: string) => Promise<void>;
  toggleAutoSync: (
    workspaceId: string,
    autoSync: boolean,
  ) => Promise<GitSyncStatus>;
  syncNow: (workspaceId: string) => Promise<GitSyncReport>;
  resolveConflict: (
    workspaceId: string,
    entityKind: GitSyncEntityKind,
    entityId: string,
    resolution: GitSyncConflictResolution,
  ) => Promise<GitSyncReport>;
  refreshRepoStatus: (workspaceId: string) => Promise<GitRepoStatus | null>;
  commitChanges: (
    workspaceId: string,
    message: string,
  ) => Promise<GitSyncCliResult>;
  pullChanges: (workspaceId: string) => Promise<GitSyncPullResult>;
  pushChanges: (workspaceId: string) => Promise<GitSyncCliResult>;

  applyExternalEvent: (event: GitSyncEvent) => Promise<void>;
  applyStatusEvent: (status: GitSyncStatus) => void;
  applyRemoteUpdateEvent: (
    workspaceId: string,
    info: GitRemoteUpdateInfo | null,
  ) => void;
  clearError: () => void;
}

async function reloadActiveEntitiesIfMatching(
  workspaceId: string,
): Promise<void> {
  const wsStore = useWorkspaceStore.getState();
  if (wsStore.activeWorkspaceId !== workspaceId) {
    return;
  }
  const { connections, savedQueries } =
    await wsStore.reloadActiveWorkspaceEntities();
  useTabsStore.getState().reconcileWorkspaceReload(connections, savedQueries);
}

function formatErr(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

export const useGitSyncStore = create<GitSyncState>((set, get) => ({
  statusByWorkspace: {},
  repoStatusByWorkspace: {},
  busy: false,
  error: null,

  loadStatus: async (workspaceId) => {
    const status = await getGitSyncStatus(workspaceId);
    set((state) => ({
      statusByWorkspace: { ...state.statusByWorkspace, [workspaceId]: status },
      repoStatusByWorkspace: {
        ...state.repoStatusByWorkspace,
        [workspaceId]: status.git,
      },
    }));
    return status;
  },

  inspectFolder: async (folderPath) => {
    return inspectGitSyncFolder(folderPath);
  },

  configureAndEnable: async (params) => {
    set({ busy: true, error: null });
    try {
      const result = await configureGitSync(params);
      set((state) => ({
        statusByWorkspace: {
          ...state.statusByWorkspace,
          [params.workspaceId]: result.status,
        },
        repoStatusByWorkspace: {
          ...state.repoStatusByWorkspace,
          [params.workspaceId]: result.status.git,
        },
      }));
      if (result.workspace_reloaded) {
        await reloadActiveEntitiesIfMatching(params.workspaceId);
      }
      return result;
    } catch (err) {
      set({ error: formatErr(err) });
      throw err;
    } finally {
      set({ busy: false });
    }
  },

  disableSync: async (workspaceId) => {
    set({ busy: true, error: null });
    try {
      const status = await disableGitSync(workspaceId);
      set((state) => ({
        statusByWorkspace: { ...state.statusByWorkspace, [workspaceId]: status },
        repoStatusByWorkspace: {
          ...state.repoStatusByWorkspace,
          [workspaceId]: status.git,
        },
      }));
      return status;
    } catch (err) {
      set({ error: formatErr(err) });
      throw err;
    } finally {
      set({ busy: false });
    }
  },

  saveCredentials: async (params) => {
    set({ busy: true, error: null });
    try {
      const status = await saveGitCredentials(params);
      set((state) => ({
        statusByWorkspace: {
          ...state.statusByWorkspace,
          [params.workspaceId]: status,
        },
      }));
      return status;
    } catch (err) {
      set({ error: formatErr(err) });
      throw err;
    } finally {
      set({ busy: false });
    }
  },

  updateOptions: async (params) => {
    set({ error: null });
    try {
      const status = await updateGitSyncOptions(params);
      set((state) => ({
        statusByWorkspace: {
          ...state.statusByWorkspace,
          [params.workspaceId]: status,
        },
      }));
      return status;
    } catch (err) {
      set({ error: formatErr(err) });
      throw err;
    }
  },

  syncDirection: async (workspaceId, direction) => {
    set({ busy: true, error: null });
    try {
      const result = await syncGitWorkspaceDirection(workspaceId, direction);
      set((state) => ({
        statusByWorkspace: {
          ...state.statusByWorkspace,
          [workspaceId]: result.status,
        },
        repoStatusByWorkspace: {
          ...state.repoStatusByWorkspace,
          [workspaceId]: result.status.git,
        },
      }));
      if (result.workspace_reloaded) {
        await reloadActiveEntitiesIfMatching(workspaceId);
      }
      return result;
    } catch (err) {
      set({ error: formatErr(err) });
      throw err;
    } finally {
      set({ busy: false });
    }
  },

  initGitRepo: async (params) => {
    set({ busy: true, error: null });
    try {
      const result = await gitInitWorkspace({
        workspaceId: params.workspaceId,
        folderPath: params.folderPath ?? null,
        remoteUrl: params.remoteUrl ?? null,
        branch: params.branch ?? null,
      });
      set((state) => ({
        statusByWorkspace: {
          ...state.statusByWorkspace,
          [params.workspaceId]: result.status,
        },
        repoStatusByWorkspace: {
          ...state.repoStatusByWorkspace,
          [params.workspaceId]: result.status.git,
        },
      }));
      return result;
    } catch (err) {
      set({ error: formatErr(err) });
      throw err;
    } finally {
      set({ busy: false });
    }
  },

  fetchRemote: async (workspaceId) => {
    set({ busy: true, error: null });
    try {
      const result = await gitFetchWorkspace(workspaceId);
      set((state) => ({
        statusByWorkspace: {
          ...state.statusByWorkspace,
          [workspaceId]: result.status,
        },
        repoStatusByWorkspace: {
          ...state.repoStatusByWorkspace,
          [workspaceId]: result.status.git,
        },
      }));
      return result;
    } catch (err) {
      set({ error: formatErr(err) });
      throw err;
    } finally {
      set({ busy: false });
    }
  },

  pullRemote: async (workspaceId, rebase = false) => {
    set({ busy: true, error: null });
    try {
      const result = await gitPullWorkspace(workspaceId, rebase);
      set((state) => ({
        statusByWorkspace: {
          ...state.statusByWorkspace,
          [workspaceId]: result.status,
        },
        repoStatusByWorkspace: {
          ...state.repoStatusByWorkspace,
          [workspaceId]: result.status.git,
        },
      }));
      if (result.workspace_reloaded) {
        await reloadActiveEntitiesIfMatching(workspaceId);
      }
      return result;
    } catch (err) {
      set({ error: formatErr(err) });
      throw err;
    } finally {
      set({ busy: false });
    }
  },

  commitAndPush: async (workspaceId, message, push) => {
    set({ busy: true, error: null });
    try {
      const result = await gitCommitPushWorkspace(workspaceId, message, push);
      set((state) => ({
        statusByWorkspace: {
          ...state.statusByWorkspace,
          [workspaceId]: result.status,
        },
        repoStatusByWorkspace: {
          ...state.repoStatusByWorkspace,
          [workspaceId]: result.status.git,
        },
      }));
      return result;
    } catch (err) {
      set({ error: formatErr(err) });
      throw err;
    } finally {
      set({ busy: false });
    }
  },

  bindFolder: async (workspaceId, syncDir, autoSync, strategy) => {
    set({ busy: true, error: null });
    try {
      const report = await bindWorkspaceGitSync(
        workspaceId,
        syncDir,
        autoSync,
        strategy,
      );
      const status = await getGitSyncStatus(workspaceId);
      set((state) => ({
        statusByWorkspace: { ...state.statusByWorkspace, [workspaceId]: status },
        repoStatusByWorkspace: {
          ...state.repoStatusByWorkspace,
          [workspaceId]: status.git,
        },
      }));
      await reloadActiveEntitiesIfMatching(workspaceId);
      return report;
    } catch (err) {
      set({ error: formatErr(err) });
      throw err;
    } finally {
      set({ busy: false });
    }
  },

  unbindFolder: async (workspaceId) => {
    set({ busy: true, error: null });
    try {
      await unbindWorkspaceGitSync(workspaceId);
      const status = await getGitSyncStatus(workspaceId);
      set((state) => {
        const nextRepo = { ...state.repoStatusByWorkspace };
        delete nextRepo[workspaceId];
        return {
          statusByWorkspace: {
            ...state.statusByWorkspace,
            [workspaceId]: status,
          },
          repoStatusByWorkspace: nextRepo,
        };
      });
    } catch (err) {
      set({ error: formatErr(err) });
      throw err;
    } finally {
      set({ busy: false });
    }
  },

  toggleAutoSync: async (workspaceId, autoSync) => {
    set({ busy: true, error: null });
    try {
      const status = await setGitSyncAuto(workspaceId, autoSync);
      set((state) => ({
        statusByWorkspace: { ...state.statusByWorkspace, [workspaceId]: status },
      }));
      return status;
    } catch (err) {
      set({ error: formatErr(err) });
      throw err;
    } finally {
      set({ busy: false });
    }
  },

  syncNow: async (workspaceId) => {
    set({ busy: true, error: null });
    try {
      const report = await syncWorkspaceNow(workspaceId);
      const status = await getGitSyncStatus(workspaceId);
      set((state) => ({
        statusByWorkspace: { ...state.statusByWorkspace, [workspaceId]: status },
        repoStatusByWorkspace: {
          ...state.repoStatusByWorkspace,
          [workspaceId]: status.git,
        },
      }));
      if (report.pulled_count > 0) {
        await reloadActiveEntitiesIfMatching(workspaceId);
      }
      return report;
    } catch (err) {
      set({ error: formatErr(err) });
      throw err;
    } finally {
      set({ busy: false });
    }
  },

  resolveConflict: async (workspaceId, entityKind, entityId, resolution) => {
    set({ busy: true, error: null });
    try {
      const report = await resolveGitSyncConflict(
        workspaceId,
        entityKind,
        entityId,
        resolution,
      );
      const status = await getGitSyncStatus(workspaceId);
      set((state) => ({
        statusByWorkspace: { ...state.statusByWorkspace, [workspaceId]: status },
        repoStatusByWorkspace: {
          ...state.repoStatusByWorkspace,
          [workspaceId]: status.git,
        },
      }));
      await reloadActiveEntitiesIfMatching(workspaceId);
      return report;
    } catch (err) {
      set({ error: formatErr(err) });
      throw err;
    } finally {
      set({ busy: false });
    }
  },

  refreshRepoStatus: async (workspaceId) => {
    const status = get().statusByWorkspace[workspaceId];
    if (!status?.bound) {
      return null;
    }
    const repo = await gitSyncRepoStatus(workspaceId);
    set((state) => ({
      repoStatusByWorkspace: {
        ...state.repoStatusByWorkspace,
        [workspaceId]: repo,
      },
    }));
    return repo;
  },

  commitChanges: async (workspaceId, message) => {
    set({ busy: true, error: null });
    try {
      const res = await gitSyncCommit(workspaceId, message);
      await get().refreshRepoStatus(workspaceId).catch(() => {});
      return res;
    } catch (err) {
      set({ error: formatErr(err) });
      throw err;
    } finally {
      set({ busy: false });
    }
  },

  pullChanges: async (workspaceId) => {
    set({ busy: true, error: null });
    try {
      const res = await gitSyncPull(workspaceId);
      set((state) => ({
        statusByWorkspace: {
          ...state.statusByWorkspace,
          [workspaceId]: res.status,
        },
        repoStatusByWorkspace: {
          ...state.repoStatusByWorkspace,
          [workspaceId]: res.status.git,
        },
      }));
      if (res.report.pulled_count > 0) {
        await reloadActiveEntitiesIfMatching(workspaceId);
      }
      return res;
    } catch (err) {
      set({ error: formatErr(err) });
      throw err;
    } finally {
      set({ busy: false });
    }
  },

  pushChanges: async (workspaceId) => {
    set({ busy: true, error: null });
    try {
      const res = await gitSyncPush(workspaceId);
      await get().refreshRepoStatus(workspaceId).catch(() => {});
      return res;
    } catch (err) {
      set({ error: formatErr(err) });
      throw err;
    } finally {
      set({ busy: false });
    }
  },

  applyExternalEvent: async (event) => {
    set((state) => ({
      statusByWorkspace: {
        ...state.statusByWorkspace,
        [event.workspace_id]: event.status,
      },
      repoStatusByWorkspace: {
        ...state.repoStatusByWorkspace,
        [event.workspace_id]: event.status.git,
      },
    }));
    if (event.report.pulled_count > 0) {
      await reloadActiveEntitiesIfMatching(event.workspace_id);
    }
  },

  applyStatusEvent: (status) => {
    set((state) => ({
      statusByWorkspace: {
        ...state.statusByWorkspace,
        [status.workspace_id]: status,
      },
      repoStatusByWorkspace: {
        ...state.repoStatusByWorkspace,
        [status.workspace_id]: status.git,
      },
    }));
  },

  applyRemoteUpdateEvent: (workspaceId, info) => {
    set((state) => {
      const prev = state.statusByWorkspace[workspaceId];
      if (!prev) return state;
      return {
        statusByWorkspace: {
          ...state.statusByWorkspace,
          [workspaceId]: {
            ...prev,
            remote_update: info,
          },
        },
      };
    });
  },

  clearError: () => set({ error: null }),
}));
