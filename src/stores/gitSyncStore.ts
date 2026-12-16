import { create } from "zustand";
import {
  bindWorkspaceGitSync,
  getGitSyncStatus,
  gitSyncCommit,
  gitSyncInitRepo,
  gitSyncPull,
  gitSyncPush,
  gitSyncRepoStatus,
  resolveGitSyncConflict,
  setGitSyncAuto,
  syncWorkspaceNow,
  unbindWorkspaceGitSync,
} from "@/lib/tauri";
import type {
  GitRepoStatus,
  GitSyncCliResult,
  GitSyncConflictResolution,
  GitSyncEntityKind,
  GitSyncEvent,
  GitSyncInitialStrategy,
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
  initGitRepo: (workspaceId: string) => Promise<GitRepoStatus>;
  commitChanges: (
    workspaceId: string,
    message: string,
  ) => Promise<GitSyncCliResult>;
  pullChanges: (workspaceId: string) => Promise<GitSyncPullResult>;
  pushChanges: (workspaceId: string) => Promise<GitSyncCliResult>;
  applyExternalEvent: (event: GitSyncEvent) => Promise<void>;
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
    }));
    if (status.bound) {
      void get().refreshRepoStatus(workspaceId).catch(() => {});
    }
    return status;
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
      }));
      await reloadActiveEntitiesIfMatching(workspaceId);
      void get().refreshRepoStatus(workspaceId).catch(() => {});
      return report;
    } catch (err) {
      const message = formatErr(err);
      set({ error: message });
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
          statusByWorkspace: { ...state.statusByWorkspace, [workspaceId]: status },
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
      }));
      if (report.pulled_count > 0) {
        await reloadActiveEntitiesIfMatching(workspaceId);
      }
      void get().refreshRepoStatus(workspaceId).catch(() => {});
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
      }));
      await reloadActiveEntitiesIfMatching(workspaceId);
      void get().refreshRepoStatus(workspaceId).catch(() => {});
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

  initGitRepo: async (workspaceId) => {
    set({ busy: true, error: null });
    try {
      const repo = await gitSyncInitRepo(workspaceId);
      set((state) => ({
        repoStatusByWorkspace: {
          ...state.repoStatusByWorkspace,
          [workspaceId]: repo,
        },
      }));
      return repo;
    } catch (err) {
      set({ error: formatErr(err) });
      throw err;
    } finally {
      set({ busy: false });
    }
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
      }));
      if (res.report.pulled_count > 0) {
        await reloadActiveEntitiesIfMatching(workspaceId);
      }
      await get().refreshRepoStatus(workspaceId).catch(() => {});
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
    }));
    if (event.report.pulled_count > 0) {
      await reloadActiveEntitiesIfMatching(event.workspace_id);
    }
    void get().refreshRepoStatus(event.workspace_id).catch(() => {});
  },

  clearError: () => set({ error: null }),
}));
