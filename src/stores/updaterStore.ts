import { create } from "zustand";
import {
  checkAppUpdate,
  getAppRuntimeInfo,
  installAppUpdate,
  onAppUpdateProgress,
  openExternalUrl,
} from "@/lib/tauri";
import type {
  AppRuntimeInfo,
  AppUpdateInfo,
  AppUpdateProgress,
} from "@/types";

export type UpdaterStatus =
  | "idle"
  | "checking"
  | "available"
  | "up_to_date"
  | "downloading"
  | "installing"
  | "error";

export interface UpdaterState {
  runtimeInfo: AppRuntimeInfo | null;
  updateInfo: AppUpdateInfo | null;
  status: UpdaterStatus;
  progress: AppUpdateProgress | null;
  error: string | null;
  lastCheckedAt: string | null;

  loadRuntimeInfo: () => Promise<AppRuntimeInfo | null>;
  checkForUpdates: () => Promise<AppUpdateInfo | null>;
  installUpdate: () => Promise<void>;
  openReleasesPage: (url?: string) => Promise<void>;
  reset: () => void;
}

const DEFAULT_RELEASES_URL = "https://github.com/dpuentel/riftdb/releases";

export const useUpdaterStore = create<UpdaterState>((set, get) => ({
  runtimeInfo: null,
  updateInfo: null,
  status: "idle",
  progress: null,
  error: null,
  lastCheckedAt: null,

  loadRuntimeInfo: async () => {
    try {
      const info = await getAppRuntimeInfo();
      set({ runtimeInfo: info });
      return info;
    } catch (err) {
      set({
        error: err instanceof Error ? err.message : "Failed to load runtime info.",
      });
      return null;
    }
  },

  checkForUpdates: async () => {
    set({ status: "checking", error: null });
    try {
      if (!get().runtimeInfo) {
        try {
          const info = await getAppRuntimeInfo();
          set({ runtimeInfo: info });
        } catch {
          // Best-effort runtime metadata lookup.
        }
      }
      const result = await checkAppUpdate();
      set({
        updateInfo: result,
        status: result.available ? "available" : "up_to_date",
        lastCheckedAt: new Date().toISOString(),
        error: null,
      });
      return result;
    } catch (err) {
      set({
        status: "error",
        error: err instanceof Error ? err.message : "Failed to check for updates.",
      });
      return null;
    }
  },

  installUpdate: async () => {
    set({ status: "downloading", error: null, progress: null });
    const unlisten = await onAppUpdateProgress((progress) => {
      const isInstalling =
        progress.stage === "installing" ||
        progress.stage === "restarting" ||
        progress.event === "finished";
      set({
        progress,
        status: isInstalling ? "installing" : "downloading",
      });
    });

    try {
      await installAppUpdate();
    } catch (err) {
      set({
        status: "error",
        error: err instanceof Error ? err.message : "Failed to install update.",
      });
    } finally {
      unlisten();
    }
  },

  openReleasesPage: async (url) => {
    const target =
      url ??
      get().updateInfo?.releaseUrl ??
      get().runtimeInfo?.releasesUrl ??
      DEFAULT_RELEASES_URL;
    await openExternalUrl(target);
  },

  reset: () =>
    set({
      runtimeInfo: null,
      updateInfo: null,
      status: "idle",
      progress: null,
      error: null,
      lastCheckedAt: null,
    }),
}));
