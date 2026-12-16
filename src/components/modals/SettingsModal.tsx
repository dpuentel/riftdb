import {
  AlertTriangle,
  Check,
  Copy,
  Database,
  Download,
  ExternalLink,
  FileUp,
  FolderGit2,
  FolderOpen,
  Gauge,
  Keyboard,
  Minus,
  Palette,
  Plus,
  RefreshCw,
  RotateCcw,
  Search,
  ShieldCheck,
  Type,
  Upload,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Input";
import { ResizableDialog } from "@/components/ui/ResizableDialog";
import { Switch } from "@/components/ui/Switch";
import { Tooltip } from "@/components/ui/Tooltip";
import { GitSyncPanel } from "./GitSyncPanel";
import { copyTextToClipboard } from "@/lib/formatters";
import {
  eventToChord,
  findShortcutConflict,
  formatShortcutForDisplay,
  SHORTCUT_DEFINITIONS,
  type ShortcutActionId,
} from "@/lib/shortcuts";
import {
  exportWorkspaceBundle,
  getStorageInfo,
  isTauriRuntime,
  pickOpenDirectory,
  pickOpenPath,
  pickSavePath,
  RiftIpcError,
  setDataDirectory,
} from "@/lib/tauri";
import {
  MAX_CODE_FONT_SIZE,
  MAX_UI_FONT_SIZE,
  MIN_CODE_FONT_SIZE,
  MIN_UI_FONT_SIZE,
  useGitSyncStore,
  useSettingsStore,
  useTabsStore,
  useToastStore,
  useUpdaterStore,
  useWorkspaceStore,
  type ThemePreference,
} from "@/stores";
import type { GitRemoteUpdateInfo, StorageInfo } from "@/types";

export type SettingsTab =
  | "appearance"
  | "execution"
  | "shortcuts"
  | "data"
  | "git-sync"
  | "workspaces"
  | "updates";

type NormalizedSettingsTab =
  | "appearance"
  | "execution"
  | "shortcuts"
  | "data"
  | "git-sync"
  | "updates";

function normalizeTab(tab: SettingsTab): NormalizedSettingsTab {
  return tab === "workspaces" ? "data" : tab;
}

function formatByteSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${kb.toFixed(1)} KB`;
  return `${(kb / 1024).toFixed(1)} MB`;
}

export interface SettingsModalProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  initialTab?: SettingsTab;
  onOpenManageWorkspaces?: () => void;
  onRemoteUpdateFound?: (
    workspaceId: string,
    info: GitRemoteUpdateInfo,
  ) => void;
}

const UI_FONT_PRESETS = [
  { label: "Compact", size: 14 },
  { label: "Default", size: 16 },
  { label: "Comfortable", size: 18 },
  { label: "Large", size: 20 },
] as const;

export function SettingsModal({
  open,
  onOpenChange,
  initialTab = "appearance",
  onOpenManageWorkspaces,
  onRemoteUpdateFound,
}: SettingsModalProps) {
  const [activeTab, setActiveTab] = useState<NormalizedSettingsTab>(() =>
    normalizeTab(initialTab),
  );
  const [recordingId, setRecordingId] = useState<ShortcutActionId | null>(null);
  const [shortcutFilter, setShortcutFilter] = useState("");
  const [storageInfo, setStorageInfo] = useState<StorageInfo | null>(null);
  const [migrateOnMove, setMigrateOnMove] = useState(true);
  const [changingDir, setChangingDir] = useState(false);
  const [copiedPath, setCopiedPath] = useState(false);

  const theme = useSettingsStore((s) => s.theme);
  const resolvedTheme = useSettingsStore((s) => s.resolvedTheme);
  const uiFontSize = useSettingsStore((s) => s.uiFontSize);
  const codeFontSize = useSettingsStore((s) => s.codeFontSize);
  const defaultExplorerLimit = useSettingsStore((s) => s.defaultExplorerLimit);
  const defaultEditorLimit = useSettingsStore((s) => s.defaultEditorLimit);
  const shortcuts = useSettingsStore((s) => s.shortcuts);
  const autoCheckUpdates = useSettingsStore((s) => s.autoCheckUpdates);

  const setTheme = useSettingsStore((s) => s.setTheme);
  const setUiFontSize = useSettingsStore((s) => s.setUiFontSize);
  const setCodeFontSize = useSettingsStore((s) => s.setCodeFontSize);
  const setDefaultLimits = useSettingsStore((s) => s.setDefaultLimits);
  const setShortcut = useSettingsStore((s) => s.setShortcut);
  const resetShortcuts = useSettingsStore((s) => s.resetShortcuts);
  const setAutoCheckUpdates = useSettingsStore((s) => s.setAutoCheckUpdates);
  const hydrateSettings = useSettingsStore((s) => s.hydrateSettings);
  const pushToast = useToastStore((s) => s.pushToast);

  const hydrateSessionTabs = useTabsStore((s) => s.hydrateSessionTabs);

  const runtimeInfo = useUpdaterStore((s) => s.runtimeInfo);
  const updateInfo = useUpdaterStore((s) => s.updateInfo);
  const updaterStatus = useUpdaterStore((s) => s.status);
  const updaterProgress = useUpdaterStore((s) => s.progress);
  const updaterError = useUpdaterStore((s) => s.error);
  const lastCheckedAt = useUpdaterStore((s) => s.lastCheckedAt);
  const loadRuntimeInfo = useUpdaterStore((s) => s.loadRuntimeInfo);
  const checkForUpdates = useUpdaterStore((s) => s.checkForUpdates);
  const installUpdate = useUpdaterStore((s) => s.installUpdate);
  const openReleasesPage = useUpdaterStore((s) => s.openReleasesPage);

  const workspaces = useWorkspaceStore((s) => s.workspaces);
  const activeWorkspaceId = useWorkspaceStore((s) => s.activeWorkspaceId);
  const hydrateWorkspace = useWorkspaceStore((s) => s.hydrateWorkspace);
  const importWorkspace = useWorkspaceStore((s) => s.importWorkspace);
  const gitSyncStatus = useGitSyncStore((s) =>
    activeWorkspaceId ? s.statusByWorkspace[activeWorkspaceId] : undefined,
  );

  const [exportWorkspaceId, setExportWorkspaceId] = useState<string>("");
  const [importMode, setImportMode] = useState<"new" | "merge">("new");
  const [nameOverride, setNameOverride] = useState<string>("");
  const [importJsonText, setImportJsonText] = useState<string>("");
  const [importPath, setImportPath] = useState<string | null>(null);
  const [portabilityBusy, setPortabilityBusy] = useState<boolean>(false);
  const fileInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (open) {
      setActiveTab(normalizeTab(initialTab));
      setExportWorkspaceId(activeWorkspaceId ?? workspaces[0]?.id ?? "");
      void getStorageInfo()
        .then(setStorageInfo)
        .catch(() => {
          // Ignore when unavailable
        });
    } else {
      setRecordingId(null);
      setShortcutFilter("");
      setCopiedPath(false);
    }
  }, [open, initialTab, activeWorkspaceId, workspaces]);

  useEffect(() => {
    if (open && activeTab === "updates" && !runtimeInfo) {
      void loadRuntimeInfo();
    }
  }, [open, activeTab, runtimeInfo, loadRuntimeInfo]);

  const filteredShortcuts = useMemo(() => {
    const query = shortcutFilter.trim().toLowerCase();
    if (!query) return SHORTCUT_DEFINITIONS;
    return SHORTCUT_DEFINITIONS.filter((def) => {
      const chord = shortcuts[def.id];
      return (
        def.label.toLowerCase().includes(query) ||
        def.category.toLowerCase().includes(query) ||
        formatShortcutForDisplay(chord).toLowerCase().includes(query)
      );
    });
  }, [shortcutFilter, shortcuts]);

  const handleShortcutRecord = (
    actionId: ShortcutActionId,
    e: React.KeyboardEvent<HTMLButtonElement>,
  ) => {
    e.preventDefault();
    e.stopPropagation();
    const chord = eventToChord(e);
    if (!chord) return;

    if (chord === "Escape") {
      setRecordingId(null);
      return;
    }

    const conflict = findShortcutConflict(shortcuts, actionId, chord);
    if (conflict) {
      pushToast({
        variant: "warning",
        title: "Shortcut conflict",
        description: `${formatShortcutForDisplay(chord)} is already assigned to "${conflict.label}".`,
      });
      return;
    }

    setShortcut(actionId, chord);
    setRecordingId(null);
  };

  const handleExportWorkspaceFile = async () => {
    const targetId = exportWorkspaceId || activeWorkspaceId || workspaces[0]?.id;
    if (!targetId) return;
    const ws = workspaces.find((w) => w.id === targetId);
    const defaultFileName = `${
      (ws?.name ?? "workspace")
        .trim()
        .toLowerCase()
        .replace(/[^a-z0-9_-]+/g, "-") || "workspace"
    }.riftdb.json`;

    setPortabilityBusy(true);
    try {
      let outputPath: string | null = null;
      if (isTauriRuntime()) {
        outputPath = await pickSavePath({
          title: "Export Sanitized Workspace JSON",
          defaultPath: defaultFileName,
          filters: [{ name: "RiftDB Workspace JSON", extensions: ["json"] }],
        });
        if (!outputPath) {
          return;
        }
      }

      const json = await exportWorkspaceBundle(targetId, outputPath);
      if (
        !isTauriRuntime() &&
        typeof document !== "undefined" &&
        typeof URL.createObjectURL === "function"
      ) {
        const blob = new Blob([json], { type: "application/json" });
        const url = URL.createObjectURL(blob);
        const anchor = document.createElement("a");
        anchor.href = url;
        anchor.download = defaultFileName;
        anchor.click();
        URL.revokeObjectURL(url);
      }

      pushToast({
        variant: "success",
        title: "Workspace exported",
        description: outputPath
          ? `Sanitized bundle saved to ${outputPath} (zero secrets included).`
          : `Sanitized JSON exported for "${ws?.name ?? targetId}" (zero secrets included).`,
      });
    } catch (err) {
      pushToast({
        variant: "error",
        title: "Workspace export failed",
        description:
          err instanceof RiftIpcError
            ? err.payload.message
            : err instanceof Error
              ? err.message
              : String(err),
      });
    } finally {
      setPortabilityBusy(false);
    }
  };

  const handleCopyWorkspaceJson = async () => {
    const targetId = exportWorkspaceId || activeWorkspaceId || workspaces[0]?.id;
    if (!targetId) return;
    setPortabilityBusy(true);
    try {
      const json = await exportWorkspaceBundle(targetId, null);
      const copied = await copyTextToClipboard(json);
      setImportJsonText(json);
      pushToast({
        variant: copied ? "success" : "info",
        title: copied
          ? "Copied sanitized workspace JSON"
          : "Generated sanitized workspace JSON",
        description:
          "All passwords, SSH keys, passphrases, and secret refs stripped.",
      });
    } catch (err) {
      pushToast({
        variant: "error",
        title: "Workspace export failed",
        description:
          err instanceof RiftIpcError
            ? err.payload.message
            : err instanceof Error
              ? err.message
              : String(err),
      });
    } finally {
      setPortabilityBusy(false);
    }
  };

  const handlePickImportFile = async () => {
    if (isTauriRuntime()) {
      const selected = await pickOpenPath({
        title: "Import Workspace JSON",
        filters: [{ name: "RiftDB Workspace JSON", extensions: ["json"] }],
      });
      if (selected) {
        setImportPath(selected);
      }
      return;
    }
    fileInputRef.current?.click();
  };

  const handleBrowserFileSelected = async (
    e: React.ChangeEvent<HTMLInputElement>,
  ) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const text = await file.text();
    setImportPath(null);
    setImportJsonText(text);
    e.target.value = "";
  };

  const handleImportWorkspace = async () => {
    const mergeTarget = activeWorkspaceId ?? workspaces[0]?.id;
    if (importMode === "merge" && !mergeTarget) {
      pushToast({
        variant: "warning",
        title: "No active workspace",
        description: "Select or create a workspace before merging.",
      });
      return;
    }

    setPortabilityBusy(true);
    try {
      const summary = await importWorkspace({
        jsonContent: importPath ? null : importJsonText,
        inputPath: importPath,
        mode:
          importMode === "new"
            ? {
                kind: "new_workspace",
                name_override: nameOverride.trim() || null,
              }
            : {
                kind: "merge_into_workspace",
                target_workspace_id: mergeTarget ?? "",
              },
      });
      setImportPath(null);
      setImportJsonText("");
      setNameOverride("");
      pushToast({
        variant: "success",
        title: `Imported into "${summary.workspace.name}"`,
        description: `${summary.connections_imported} connection(s), ${summary.folders_imported} folder(s), and ${summary.saved_queries_imported} saved quer${summary.saved_queries_imported === 1 ? "y" : "ies"} added. Credentials must be re-entered on first connect.`,
      });
    } catch (err) {
      pushToast({
        variant: "error",
        title: "Workspace import failed",
        description:
          err instanceof RiftIpcError
            ? err.payload.message
            : err instanceof Error
              ? err.message
              : String(err),
      });
    } finally {
      setPortabilityBusy(false);
    }
  };

  const applyDataDirectoryChange = async (newDir: string | null) => {
    setChangingDir(true);
    try {
      const updated = await setDataDirectory(newDir, migrateOnMove);
      setStorageInfo(updated);
      await Promise.all([hydrateWorkspace(), hydrateSettings()]);
      const ws = useWorkspaceStore.getState();
      await hydrateSessionTabs(ws.connections, ws.savedQueries);
      pushToast({
        variant: "success",
        title: updated.isCustom
          ? "Data folder updated"
          : "Data folder reset to default",
        description: updated.currentDataDir,
      });
    } catch (err) {
      pushToast({
        variant: "error",
        title: "Failed changing data folder",
        description:
          err instanceof RiftIpcError
            ? err.payload.message
            : err instanceof Error
              ? err.message
              : String(err),
      });
    } finally {
      setChangingDir(false);
    }
  };

  const handleChangeDataDir = async () => {
    const picked = await pickOpenDirectory({
      title: "Select RiftDB Data Storage Folder",
      defaultPath: storageInfo?.currentDataDir,
    });
    if (!picked) return;
    await applyDataDirectoryChange(picked);
  };

  const handleCopyDataPath = async () => {
    if (!storageInfo) return;
    const copied = await copyTextToClipboard(storageInfo.currentDataDir);
    if (copied) {
      setCopiedPath(true);
      setTimeout(() => setCopiedPath(false), 1500);
    }
  };

  const downloadPercent =
    typeof updaterProgress?.percent === "number"
      ? updaterProgress.percent
      : updaterProgress?.totalBytes && updaterProgress.totalBytes > 0
        ? Math.min(
            100,
            Math.round(
              (updaterProgress.downloadedBytes / updaterProgress.totalBytes) * 100,
            ),
          )
        : undefined;

  return (
    <ResizableDialog
      modalId="settings-modal"
      open={open}
      onOpenChange={onOpenChange}
      heading="Settings"
      description="Configure appearance, typography, query execution caps, shortcuts, workspaces, and updates."
      defaultWidth={640}
      defaultHeight={480}
      minWidth={520}
      minHeight={380}
      footer={
        <Button variant="primary" size="sm" onClick={() => onOpenChange(false)}>
          Done
        </Button>
      }
    >
      <div className="flex flex-col gap-4">
        <nav
          aria-label="Settings sections"
          className="-mx-4 -mt-1 flex items-center gap-1 border-b border-[var(--border-subtle)] px-4"
        >
          <button
            type="button"
            onClick={() => setActiveTab("appearance")}
            className={`relative inline-flex h-8 cursor-pointer items-center gap-1.5 px-2 text-xs font-medium transition-colors select-none after:absolute after:inset-x-1 after:bottom-0 after:h-[2px] after:rounded-full ${
              activeTab === "appearance"
                ? "text-[var(--text-primary)] after:bg-[var(--accent)]"
                : "text-[var(--text-secondary)] hover:text-[var(--text-primary)] after:bg-transparent"
            }`}
          >
            <Palette className="h-3.5 w-3.5" />
            <span>Appearance</span>
          </button>

          <button
            type="button"
            onClick={() => setActiveTab("execution")}
            className={`relative inline-flex h-8 cursor-pointer items-center gap-1.5 px-2 text-xs font-medium transition-colors select-none after:absolute after:inset-x-1 after:bottom-0 after:h-[2px] after:rounded-full ${
              activeTab === "execution"
                ? "text-[var(--text-primary)] after:bg-[var(--accent)]"
                : "text-[var(--text-secondary)] hover:text-[var(--text-primary)] after:bg-transparent"
            }`}
          >
            <Gauge className="h-3.5 w-3.5" />
            <span>Execution</span>
          </button>

          <button
            type="button"
            onClick={() => setActiveTab("shortcuts")}
            className={`relative inline-flex h-8 cursor-pointer items-center gap-1.5 px-2 text-xs font-medium transition-colors select-none after:absolute after:inset-x-1 after:bottom-0 after:h-[2px] after:rounded-full ${
              activeTab === "shortcuts"
                ? "text-[var(--text-primary)] after:bg-[var(--accent)]"
                : "text-[var(--text-secondary)] hover:text-[var(--text-primary)] after:bg-transparent"
            }`}
          >
            <Keyboard className="h-3.5 w-3.5" />
            <span>Shortcuts</span>
          </button>

          <button
            type="button"
            onClick={() => setActiveTab("data")}
            className={`relative inline-flex h-8 cursor-pointer items-center gap-1.5 px-2 text-xs font-medium transition-colors select-none after:absolute after:inset-x-1 after:bottom-0 after:h-[2px] after:rounded-full ${
              activeTab === "data"
                ? "text-[var(--text-primary)] after:bg-[var(--accent)]"
                : "text-[var(--text-secondary)] hover:text-[var(--text-primary)] after:bg-transparent"
            }`}
          >
            <Database className="h-3.5 w-3.5" />
            <span>Data</span>
          </button>

          <button
            type="button"
            onClick={() => setActiveTab("git-sync")}
            className={`relative inline-flex h-8 cursor-pointer items-center gap-1.5 px-2 text-xs font-medium transition-colors select-none after:absolute after:inset-x-1 after:bottom-0 after:h-[2px] after:rounded-full ${
              activeTab === "git-sync"
                ? "text-[var(--text-primary)] after:bg-[var(--accent)]"
                : "text-[var(--text-secondary)] hover:text-[var(--text-primary)] after:bg-transparent"
            }`}
          >
            <FolderGit2 className="h-3.5 w-3.5" />
            <span>Git Sync</span>
            {(Boolean(gitSyncStatus?.remote_update) ||
              (gitSyncStatus?.conflicts.length ?? 0) > 0) && (
              <span
                aria-hidden="true"
                className={`h-1.5 w-1.5 rounded-full ${
                  (gitSyncStatus?.conflicts.length ?? 0) > 0
                    ? "bg-[var(--status-warning)]"
                    : "bg-[var(--accent)]"
                }`}
              />
            )}
          </button>

          <button
            type="button"
            onClick={() => setActiveTab("updates")}
            className={`relative inline-flex h-8 cursor-pointer items-center gap-1.5 px-2 text-xs font-medium transition-colors select-none after:absolute after:inset-x-1 after:bottom-0 after:h-[2px] after:rounded-full ${
              activeTab === "updates"
                ? "text-[var(--text-primary)] after:bg-[var(--accent)]"
                : "text-[var(--text-secondary)] hover:text-[var(--text-primary)] after:bg-transparent"
            }`}
          >
            <Download className="h-3.5 w-3.5" />
            <span>Updates</span>
            {updateInfo?.available && (
              <span
                aria-hidden="true"
                className="h-1.5 w-1.5 rounded-full bg-[var(--accent)]"
              />
            )}
          </button>
        </nav>

        {activeTab === "appearance" && (
          <div className="flex flex-col gap-4 text-xs">
            <div className="flex flex-col gap-2">
              <span className="text-xs font-medium text-[var(--text-primary)]">
                Theme
              </span>
              <div className="grid grid-cols-3 gap-2">
                {(
                  [
                    { id: "dark", label: "Dark" },
                    { id: "light", label: "Light" },
                    {
                      id: "system",
                      label: `System (${resolvedTheme === "dark" ? "Dark" : "Light"})`,
                    },
                  ] as Array<{ id: ThemePreference; label: string }>
                ).map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => setTheme(opt.id)}
                    className={`cursor-pointer rounded-md border px-3 py-2 text-xs font-medium transition-colors ${
                      theme === opt.id
                        ? "border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--text-primary)]"
                        : "border-[var(--border-subtle)] bg-[var(--bg-base)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>

            <div className="flex flex-col gap-3 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-base)] p-3">
              <div className="flex items-center gap-1.5 text-xs font-semibold text-[var(--text-primary)]">
                <Type className="h-3.5 w-3.5 text-[var(--accent)]" />
                <span>Typography &amp; Font Size</span>
              </div>

              <div className="flex flex-col gap-1.5">
                <div className="flex items-center justify-between">
                  <label
                    htmlFor="ui-font-size-input"
                    className="text-xs font-medium text-[var(--text-primary)]"
                  >
                    Interface Font Size
                  </label>
                  <span className="rounded border border-[var(--border-subtle)] bg-[var(--accent-soft)] px-1.5 py-0.5 font-mono-code text-[0.6875rem] font-medium text-[var(--accent)] tabular-nums">
                    {uiFontSize}px
                  </span>
                </div>

                <div className="grid grid-cols-4 gap-1.5">
                  {UI_FONT_PRESETS.map((preset) => (
                    <button
                      key={preset.size}
                      type="button"
                      onClick={() => setUiFontSize(preset.size)}
                      className={`cursor-pointer rounded border px-2 py-1 text-[0.75rem] font-medium transition-colors ${
                        uiFontSize === preset.size
                          ? "border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--text-primary)]"
                          : "border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                      }`}
                    >
                      {preset.label} ({preset.size}px)
                    </button>
                  ))}
                </div>

                <div className="flex items-center gap-2">
                  <Button
                    size="icon-sm"
                    variant="default"
                    aria-label="Decrease interface font size"
                    disabled={uiFontSize <= MIN_UI_FONT_SIZE}
                    onClick={() => setUiFontSize(uiFontSize - 1)}
                  >
                    <Minus className="h-3 w-3" />
                  </Button>
                  <input
                    id="ui-font-size-input"
                    type="range"
                    min={MIN_UI_FONT_SIZE}
                    max={MAX_UI_FONT_SIZE}
                    step={1}
                    value={uiFontSize}
                    aria-label="Interface font size"
                    onChange={(e) => setUiFontSize(Number(e.target.value))}
                    className="flex-1 cursor-pointer accent-[var(--accent)]"
                  />
                  <Button
                    size="icon-sm"
                    variant="default"
                    aria-label="Increase interface font size"
                    disabled={uiFontSize >= MAX_UI_FONT_SIZE}
                    onClick={() => setUiFontSize(uiFontSize + 1)}
                  >
                    <Plus className="h-3 w-3" />
                  </Button>
                </div>
              </div>

              <div className="flex flex-col gap-1.5 border-t border-[var(--border-subtle)] pt-2.5">
                <div className="flex items-center justify-between">
                  <label
                    htmlFor="code-font-size-input"
                    className="text-xs font-medium text-[var(--text-primary)]"
                  >
                    Code &amp; Grid Font Size
                  </label>
                  <span className="rounded border border-[var(--border-subtle)] bg-[var(--accent-soft)] px-1.5 py-0.5 font-mono-code text-[0.6875rem] font-medium text-[var(--accent)] tabular-nums">
                    {codeFontSize}px
                  </span>
                </div>

                <div className="flex items-center gap-2">
                  <Button
                    size="icon-sm"
                    variant="default"
                    aria-label="Decrease code font size"
                    disabled={codeFontSize <= MIN_CODE_FONT_SIZE}
                    onClick={() => setCodeFontSize(codeFontSize - 1)}
                  >
                    <Minus className="h-3 w-3" />
                  </Button>
                  <input
                    id="code-font-size-input"
                    type="range"
                    min={MIN_CODE_FONT_SIZE}
                    max={MAX_CODE_FONT_SIZE}
                    step={1}
                    value={codeFontSize}
                    aria-label="Code font size"
                    onChange={(e) => setCodeFontSize(Number(e.target.value))}
                    className="flex-1 cursor-pointer accent-[var(--accent)]"
                  />
                  <Button
                    size="icon-sm"
                    variant="default"
                    aria-label="Increase code font size"
                    disabled={codeFontSize >= MAX_CODE_FONT_SIZE}
                    onClick={() => setCodeFontSize(codeFontSize + 1)}
                  >
                    <Plus className="h-3 w-3" />
                  </Button>
                </div>

                <pre
                  style={{ fontSize: `${codeFontSize}px` }}
                  className="overflow-hidden rounded border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 py-1.5 font-mono-code text-[var(--text-primary)]"
                >
                  {"SELECT id, email, status FROM accounts WHERE active = true LIMIT 50;"}
                </pre>
              </div>
            </div>
          </div>
        )}

        {activeTab === "execution" && (
          <div className="flex flex-col gap-3 text-xs">
            <div className="grid grid-cols-2 gap-3 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-base)] p-3">
              <div className="flex flex-col gap-1.5">
                <label
                  htmlFor="explorer-limit-input"
                  className="text-xs font-medium text-[var(--text-primary)]"
                >
                  Explorer Page Size
                </label>
                <Input
                  id="explorer-limit-input"
                  type="number"
                  min={50}
                  max={5000}
                  value={defaultExplorerLimit}
                  onChange={(e) =>
                    setDefaultLimits(Number(e.target.value), defaultEditorLimit)
                  }
                  className="font-mono-code tabular-nums"
                />
                <span className="text-[0.6875rem] text-[var(--text-secondary)]">
                  Rows fetched per page when browsing tables or collections.
                </span>
              </div>

              <div className="flex flex-col gap-1.5">
                <label
                  htmlFor="editor-limit-input"
                  className="text-xs font-medium text-[var(--text-primary)]"
                >
                  Editor Safety Row Cap
                </label>
                <Input
                  id="editor-limit-input"
                  type="number"
                  min={100}
                  max={100000}
                  value={defaultEditorLimit}
                  onChange={(e) =>
                    setDefaultLimits(defaultExplorerLimit, Number(e.target.value))
                  }
                  className="font-mono-code tabular-nums"
                />
                <span className="text-[0.6875rem] text-[var(--text-secondary)]">
                  Maximum rows returned per ad-hoc query before truncating.
                </span>
              </div>
            </div>
          </div>
        )}

        {activeTab === "shortcuts" && (
          <div className="flex flex-col gap-2.5 text-xs">
            <div className="flex items-center justify-between gap-2">
              <div className="relative flex-1">
                <Search className="pointer-events-none absolute top-1.5 left-2.5 h-3.5 w-3.5 text-[var(--text-secondary)]" />
                <Input
                  value={shortcutFilter}
                  onChange={(e) => setShortcutFilter(e.target.value)}
                  placeholder="Filter keyboard shortcuts..."
                  aria-label="Filter shortcuts"
                  className="pl-8"
                />
              </div>
              <Button variant="default" size="xs" onClick={resetShortcuts}>
                <RotateCcw className="h-3 w-3" />
                <span>Reset Defaults</span>
              </Button>
            </div>

            <div className="max-h-72 overflow-auto rounded-md border border-[var(--border-subtle)] bg-[var(--bg-base)] rift-scroll">
              <table className="w-full border-collapse text-left text-xs">
                <thead>
                  <tr className="border-b border-[var(--border-subtle)] bg-[var(--bg-elevated)] text-[0.75rem] text-[var(--text-secondary)]">
                    <th className="px-2.5 py-1.5">Action</th>
                    <th className="px-2.5 py-1.5">Category</th>
                    <th className="px-2.5 py-1.5 text-right">Shortcut</th>
                    <th className="w-9 px-1 py-1.5" />
                  </tr>
                </thead>
                <tbody>
                  {filteredShortcuts.map((def) => {
                    const isRecording = recordingId === def.id;
                    const chord = shortcuts[def.id];
                    const isCustom = chord !== def.defaultChord;
                    return (
                      <tr
                        key={def.id}
                        className="border-b border-[var(--border-subtle)] last:border-b-0 hover:bg-[var(--bg-hover)]"
                      >
                        <td className="px-2.5 py-1.5">
                          <div className="font-medium text-[var(--text-primary)]">
                            {def.label}
                          </div>
                          <div className="text-[0.625rem] text-[var(--text-muted)]">
                            {def.scope}
                          </div>
                        </td>
                        <td className="px-2.5 py-1.5">
                          <span className="rounded border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-1.5 py-0.5 text-[0.625rem] text-[var(--text-secondary)]">
                            {def.category}
                          </span>
                        </td>
                        <td className="px-2.5 py-1.5 text-right">
                          <button
                            type="button"
                            data-testid={`shortcut-btn-${def.id}`}
                            aria-label={`Record shortcut for ${def.label}`}
                            onClick={() =>
                              setRecordingId(isRecording ? null : def.id)
                            }
                            onKeyDown={(e) => {
                              if (isRecording) {
                                handleShortcutRecord(def.id, e);
                              }
                            }}
                            className={`cursor-pointer rounded border px-2 py-0.5 font-mono-code text-[0.6875rem] transition-colors ${
                              isRecording
                                ? "border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]"
                                : isCustom
                                  ? "border-[var(--accent)] bg-[var(--bg-surface)] text-[var(--text-primary)]"
                                  : "border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                            }`}
                          >
                            {isRecording
                              ? "Press keys..."
                              : formatShortcutForDisplay(chord)}
                          </button>
                        </td>
                        <td className="px-1 py-1.5 text-center">
                          {isCustom && (
                            <Button
                              size="icon-sm"
                              variant="ghost"
                              aria-label={`Reset shortcut for ${def.label}`}
                              onClick={() => setShortcut(def.id, def.defaultChord)}
                            >
                              <RotateCcw className="h-3 w-3" />
                            </Button>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {activeTab === "data" && (
          <div className="flex flex-col gap-3 text-xs">
            {/* Local Data Directory */}
            <div className="flex flex-col gap-2.5 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-base)] p-3">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-1.5 text-xs font-semibold text-[var(--text-primary)]">
                  <Database className="h-3.5 w-3.5 text-[var(--accent)]" />
                  <span>Local Data Directory</span>
                </div>
                {storageInfo && (
                  <span
                    className={`rounded border px-1.5 py-0.5 text-[0.6875rem] font-medium ${
                      storageInfo.isCustom
                        ? "border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]"
                        : "border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)]"
                    }`}
                  >
                    {storageInfo.isCustom ? "Custom Folder" : "System Default"}
                  </span>
                )}
              </div>

              {storageInfo && (
                <>
                  <div className="flex items-center justify-between gap-2 rounded border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 py-2">
                    <div className="min-w-0 flex-1 space-y-0.5">
                      <div
                        data-testid="storage-current-dir"
                        className="truncate font-mono-code text-[0.75rem] text-[var(--text-primary)] select-all"
                      >
                        {storageInfo.currentDataDir}
                      </div>
                      <div
                        data-testid="storage-db-path"
                        className="truncate font-mono-code text-[0.6875rem] text-[var(--text-secondary)]"
                      >
                        Database: {storageInfo.dbPath}
                      </div>
                      <div
                        data-testid="storage-default-dir"
                        className="truncate font-mono-code text-[0.6875rem] text-[var(--text-muted)]"
                      >
                        Default: {storageInfo.defaultDataDir}
                      </div>
                    </div>
                    <Tooltip content="Copy Directory Path">
                      <Button
                        type="button"
                        size="icon-sm"
                        variant="ghost"
                        aria-label="Copy data directory path"
                        onClick={() => void handleCopyDataPath()}
                      >
                        {copiedPath ? (
                          <Check className="h-3.5 w-3.5 text-[var(--status-success)]" />
                        ) : (
                          <Copy className="h-3.5 w-3.5" />
                        )}
                      </Button>
                    </Tooltip>
                  </div>

                  <label className="flex cursor-pointer items-center gap-2 text-[0.75rem] text-[var(--text-secondary)]">
                    <input
                      type="checkbox"
                      checked={migrateOnMove}
                      onChange={(e) => setMigrateOnMove(e.target.checked)}
                      className="h-3.5 w-3.5 accent-[var(--accent)]"
                    />
                    <span>
                      Copy current database &amp; vault if destination folder has no riftdb.sqlite yet
                    </span>
                  </label>

                  <div className="flex flex-wrap items-center gap-2">
                    <Button
                      type="button"
                      variant="default"
                      size="xs"
                      disabled={changingDir}
                      onClick={() => void handleChangeDataDir()}
                    >
                      <FolderOpen className="h-3.5 w-3.5" />
                      <span>Change Folder…</span>
                    </Button>
                    {storageInfo.isCustom && (
                      <Button
                        type="button"
                        variant="ghost"
                        size="xs"
                        disabled={changingDir}
                        onClick={() => void applyDataDirectoryChange(null)}
                      >
                        <RotateCcw className="h-3 w-3" />
                        <span>Reset to Default</span>
                      </Button>
                    )}
                  </div>
                </>
              )}

              <div className="text-[0.6875rem] text-[var(--text-muted)]">
                System defaults: <code className="font-mono-code">~/.local/share/com.riftdb.app</code> (Linux) ·{" "}
                <code className="font-mono-code">%APPDATA%\com.riftdb.app</code> (Windows) ·{" "}
                <code className="font-mono-code">~/Library/Application Support/com.riftdb.app</code> (macOS).
              </div>
            </div>

            <div className="flex items-start gap-2 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-base)] p-2.5 text-[0.6875rem] text-[var(--text-secondary)]">
              <ShieldCheck className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--status-success)]" />
              <span>
                Sanitized portability (
                <code className="font-mono-code">riftdb.workspace.v1</code>):
                exports omit all passwords, SSH keys, passphrases, TLS client
                keys, and secret references.
              </span>
            </div>

            {onOpenManageWorkspaces && (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-base)] p-3">
                <div>
                  <div className="font-medium text-[var(--text-primary)]">
                    Workspaces ({workspaces.length})
                  </div>
                  <div className="text-[0.6875rem] text-[var(--text-muted)]">
                    Create, rename, or remove isolated local workspaces.
                  </div>
                </div>
                <Button
                  type="button"
                  variant="default"
                  size="xs"
                  onClick={onOpenManageWorkspaces}
                >
                  <Plus className="h-3 w-3" />
                  <span>Manage / Create Workspaces…</span>
                </Button>
              </div>
            )}

            <div className="flex flex-col gap-2.5 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-base)] p-3">
              <div className="font-medium text-[var(--text-primary)]">
                Export Workspace JSON
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <select
                  aria-label="Workspace to export"
                  value={exportWorkspaceId}
                  onChange={(e) => setExportWorkspaceId(e.target.value)}
                  className="h-7 min-w-48 flex-1 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 text-xs text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none"
                >
                  {workspaces.map((w) => (
                    <option key={w.id} value={w.id}>
                      {w.name}
                    </option>
                  ))}
                </select>

                <Button
                  type="button"
                  variant="default"
                  size="xs"
                  disabled={portabilityBusy}
                  onClick={() => void handleCopyWorkspaceJson()}
                >
                  <Copy className="h-3 w-3" />
                  <span>Copy Sanitized JSON</span>
                </Button>

                <Button
                  type="button"
                  variant="primary"
                  size="xs"
                  disabled={portabilityBusy}
                  onClick={() => void handleExportWorkspaceFile()}
                >
                  <Download className="h-3 w-3" />
                  <span>Export JSON File</span>
                </Button>
              </div>
            </div>

            <div className="flex flex-col gap-2.5 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-base)] p-3">
              <div className="flex items-center justify-between gap-2">
                <span className="font-medium text-[var(--text-primary)]">
                  Import Workspace JSON
                </span>
                <div className="flex gap-1">
                  <Button
                    type="button"
                    size="xs"
                    variant={importMode === "new" ? "primary" : "default"}
                    onClick={() => setImportMode("new")}
                  >
                    Create New
                  </Button>
                  <Button
                    type="button"
                    size="xs"
                    variant={importMode === "merge" ? "primary" : "default"}
                    onClick={() => setImportMode("merge")}
                  >
                    Merge into Active
                  </Button>
                </div>
              </div>

              {importMode === "new" && (
                <Input
                  aria-label="Imported workspace name override"
                  value={nameOverride}
                  onChange={(e) => setNameOverride(e.target.value)}
                  placeholder="Optional workspace name override"
                />
              )}

              <div className="flex items-center gap-2">
                <Button
                  type="button"
                  variant="default"
                  size="xs"
                  disabled={portabilityBusy}
                  onClick={() => void handlePickImportFile()}
                >
                  <FileUp className="h-3 w-3" />
                  <span>Load JSON File</span>
                </Button>
                {importPath && (
                  <span className="truncate font-mono-code text-[0.6875rem] text-[var(--text-secondary)]">
                    {importPath}
                  </span>
                )}
                <input
                  ref={fileInputRef}
                  type="file"
                  accept=".json,application/json"
                  className="hidden"
                  onChange={(e) => void handleBrowserFileSelected(e)}
                />
              </div>

              <textarea
                aria-label="Workspace JSON bundle"
                value={importJsonText}
                onChange={(e) => {
                  setImportPath(null);
                  setImportJsonText(e.target.value);
                }}
                rows={4}
                placeholder='Paste "riftdb.workspace.v1" JSON here or load a file above...'
                className="w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-2 font-mono-code text-[0.6875rem] text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none rift-scroll"
              />

              <div className="flex justify-end">
                <Button
                  type="button"
                  variant="primary"
                  size="xs"
                  disabled={
                    portabilityBusy || (!importPath && !importJsonText.trim())
                  }
                  onClick={() => void handleImportWorkspace()}
                >
                  <Upload className="h-3 w-3" />
                  <span>Import Workspace</span>
                </Button>
              </div>
            </div>
          </div>
        )}

        {activeTab === "git-sync" && (
          <GitSyncPanel onRemoteUpdateFound={onRemoteUpdateFound} />
        )}

        {activeTab === "updates" && (
          <div className="flex flex-col gap-3 text-xs">
            <div className="flex flex-col gap-3 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-base)] p-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-col gap-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-xs font-medium text-[var(--text-primary)]">
                      RiftDB v
                      {runtimeInfo?.version ??
                        updateInfo?.currentVersion ??
                        "0.1.0"}
                    </span>
                    {updaterStatus === "checking" ? (
                      <span className="rounded border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-1.5 py-0.5 text-[0.6875rem] text-[var(--text-secondary)]">
                        Checking...
                      </span>
                    ) : updateInfo?.available ? (
                      <span className="rounded border border-[var(--accent)] bg-[var(--accent-soft)] px-1.5 py-0.5 font-mono-code text-[0.6875rem] text-[var(--accent)] tabular-nums">
                        Update available: v{updateInfo.latestVersion ?? ""}
                      </span>
                    ) : updateInfo ? (
                      <span className="rounded border border-[var(--status-success)] bg-[var(--status-success-soft)] px-1.5 py-0.5 text-[0.6875rem] text-[var(--status-success)]">
                        Up to date
                      </span>
                    ) : null}
                    {runtimeInfo && (
                      <span className="rounded border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-1.5 py-0.5 font-mono-code text-[0.6875rem] text-[var(--text-secondary)]">
                        {runtimeInfo.platform}/{runtimeInfo.arch} (
                        {runtimeInfo.packageFormat})
                      </span>
                    )}
                  </div>
                  <div className="text-[0.75rem] text-[var(--text-secondary)]">
                    {updateInfo?.statusMessage ??
                      (lastCheckedAt
                        ? `Last checked: ${new Date(lastCheckedAt).toLocaleString()}`
                        : "Checks GitHub Releases for newer desktop builds.")}
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <Button
                    type="button"
                    variant="default"
                    size="xs"
                    disabled={
                      updaterStatus === "checking" ||
                      updaterStatus === "downloading" ||
                      updaterStatus === "installing"
                    }
                    onClick={() => void checkForUpdates()}
                  >
                    <RefreshCw
                      className={`h-3.5 w-3.5 ${updaterStatus === "checking" ? "animate-spin" : ""}`}
                    />
                    <span>
                      {updaterStatus === "checking"
                        ? "Checking..."
                        : "Check for Updates"}
                    </span>
                  </Button>

                  {updateInfo?.available && updateInfo.autoInstallSupported && (
                    <Button
                      type="button"
                      variant="primary"
                      size="xs"
                      disabled={
                        updaterStatus === "downloading" ||
                        updaterStatus === "installing"
                      }
                      onClick={() => void installUpdate()}
                    >
                      <Download className="h-3.5 w-3.5" />
                      <span>
                        {updaterStatus === "installing"
                          ? "Updating..."
                          : updaterStatus === "downloading"
                            ? "Updating..."
                            : "Update Now"}
                      </span>
                    </Button>
                  )}

                  {updateInfo?.available && !updateInfo.autoInstallSupported ? (
                    <Button
                      type="button"
                      variant="primary"
                      size="xs"
                      onClick={() => void openReleasesPage()}
                    >
                      <ExternalLink className="h-3.5 w-3.5" />
                      <span>Download from GitHub</span>
                    </Button>
                  ) : (
                    <Button
                      type="button"
                      variant="ghost"
                      size="xs"
                      onClick={() => void openReleasesPage()}
                    >
                      <ExternalLink className="h-3.5 w-3.5" />
                      <span>GitHub Releases</span>
                    </Button>
                  )}
                </div>
              </div>

              {(updaterStatus === "downloading" ||
                updaterStatus === "installing") && (
                <div className="flex flex-col gap-1.5 border-t border-[var(--border-subtle)] pt-2.5">
                  <progress
                    aria-label="Update download progress"
                    className="rift-progress h-2 w-full"
                    max={100}
                    value={downloadPercent}
                  />
                  <div
                    role="status"
                    aria-live="polite"
                    className="flex items-center justify-between text-[0.75rem] text-[var(--text-secondary)] tabular-nums"
                  >
                    <span>
                      {updaterProgress?.stage === "installing"
                        ? "Verifying signature & installing update..."
                        : updaterProgress?.stage === "restarting"
                          ? "Restarting RiftDB..."
                          : updaterStatus === "installing"
                            ? "Verifying signature & installing update..."
                            : "Downloading update package..."}
                    </span>
                    {updaterProgress && (
                      <span className="font-mono-code">
                        {formatByteSize(updaterProgress.downloadedBytes)}
                        {updaterProgress.totalBytes
                          ? ` / ${formatByteSize(updaterProgress.totalBytes)}`
                          : ""}
                        {typeof downloadPercent === "number"
                          ? ` (${downloadPercent}%)`
                          : ""}
                      </span>
                    )}
                  </div>
                </div>
              )}

              {updateInfo?.available &&
                !updateInfo.autoInstallSupported &&
                updateInfo.autoInstallUnavailableReason && (
                  <div className="flex items-start gap-2 rounded-md border border-[var(--status-warning)] bg-[var(--status-warning-soft)] px-2.5 py-2 text-[0.75rem] text-[var(--status-warning)]">
                    <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                    <span>{updateInfo.autoInstallUnavailableReason}</span>
                  </div>
                )}

              {updaterError && (
                <div
                  role="alert"
                  className="flex items-start gap-2 rounded-md border border-[var(--status-danger)] bg-[var(--status-danger-soft)] px-2.5 py-2 text-[0.75rem] text-[var(--status-danger)]"
                >
                  <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                  <span>{updaterError}</span>
                </div>
              )}

              {updateInfo?.available && updateInfo.releaseNotes && (
                <div className="flex flex-col gap-1 border-t border-[var(--border-subtle)] pt-2.5">
                  <span className="text-[0.6875rem] font-semibold uppercase tracking-wider text-[var(--text-secondary)]">
                    Release Notes (v{updateInfo.latestVersion ?? ""})
                  </span>
                  <div className="max-h-40 overflow-y-auto rounded border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-2.5 font-mono-code text-[0.75rem] whitespace-pre-wrap text-[var(--text-secondary)] rift-scroll">
                    {updateInfo.releaseNotes}
                  </div>
                </div>
              )}
            </div>

            <div className="flex items-center justify-between gap-4 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-base)] px-3 py-2.5">
              <div>
                <div className="text-xs font-medium text-[var(--text-primary)]">
                  Auto-check for updates on startup
                </div>
                <div className="text-[0.75rem] text-[var(--text-secondary)]">
                  Silently checks GitHub Releases in the background when the
                  desktop app starts.
                </div>
              </div>
              <Switch
                aria-label="Auto-check for updates on startup"
                checked={autoCheckUpdates}
                onCheckedChange={setAutoCheckUpdates}
              />
            </div>

            {lastCheckedAt && (
              <div className="text-[0.6875rem] text-[var(--text-muted)] tabular-nums">
                Last checked: {new Date(lastCheckedAt).toLocaleString()}
              </div>
            )}
          </div>
        )}
      </div>
    </ResizableDialog>
  );
}
