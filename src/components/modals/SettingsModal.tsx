import {
  Copy,
  Download,
  ExternalLink,
  FileUp,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
  Upload,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Input";
import { ResizableDialog } from "@/components/ui/ResizableDialog";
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
  isTauriRuntime,
  pickOpenPath,
  pickSavePath,
  RiftIpcError,
} from "@/lib/tauri";
import {
  useSettingsStore,
  useToastStore,
  useUpdaterStore,
  useWorkspaceStore,
  type ThemePreference,
} from "@/stores";

export type SettingsTab =
  | "appearance"
  | "execution"
  | "shortcuts"
  | "workspaces"
  | "updates";

export interface SettingsModalProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  initialTab?: SettingsTab;
}

export function SettingsModal({
  open,
  onOpenChange,
  initialTab = "appearance",
}: SettingsModalProps) {
  const [activeTab, setActiveTab] = useState<SettingsTab>(initialTab);
  const [recordingId, setRecordingId] = useState<ShortcutActionId | null>(null);

  const theme = useSettingsStore((s) => s.theme);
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
  const pushToast = useToastStore((s) => s.pushToast);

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
  const importWorkspace = useWorkspaceStore((s) => s.importWorkspace);

  const [exportWorkspaceId, setExportWorkspaceId] = useState<string>("");
  const [importMode, setImportMode] = useState<"new" | "merge">("new");
  const [nameOverride, setNameOverride] = useState<string>("");
  const [importJsonText, setImportJsonText] = useState<string>("");
  const [importPath, setImportPath] = useState<string | null>(null);
  const [portabilityBusy, setPortabilityBusy] = useState<boolean>(false);
  const fileInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (open) {
      setActiveTab(initialTab);
      setExportWorkspaceId(activeWorkspaceId ?? workspaces[0]?.id ?? "");
    }
  }, [open, initialTab, activeWorkspaceId, workspaces]);

  useEffect(() => {
    if (open && activeTab === "updates" && !runtimeInfo) {
      void loadRuntimeInfo();
    }
  }, [open, activeTab, runtimeInfo, loadRuntimeInfo]);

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

  return (
    <ResizableDialog
      modalId="settings-modal"
      open={open}
      onOpenChange={onOpenChange}
      heading="Settings"
      description="Customize RiftDB appearance, execution safety limits, keyboard shortcuts, and workspace portability."
      defaultWidth={640}
      defaultHeight={480}
    >
      <div className="flex h-full flex-col gap-4">
        <div className="flex gap-1 border-b border-[var(--border-subtle)] pb-2">
          {(
            [
              ["appearance", "Appearance"],
              ["execution", "Execution"],
              ["shortcuts", "Shortcuts"],
              ["workspaces", "Workspaces"],
              ["updates", "Updates"],
            ] as const
          ).map(([id, label]) => (
            <Button
              key={id}
              variant={activeTab === id ? "primary" : "ghost"}
              size="xs"
              onClick={() => setActiveTab(id)}
            >
              {label}
            </Button>
          ))}
        </div>

        {activeTab === "appearance" && (
          <div className="space-y-4 text-xs">
            <div className="flex items-center justify-between">
              <div>
                <div className="font-medium text-[var(--text-primary)]">
                  Theme
                </div>
                <div className="text-[0.6875rem] text-[var(--text-secondary)]">
                  Dark-first slate palette with full Light mode parity.
                </div>
              </div>
              <div className="flex gap-1">
                {(["dark", "light", "system"] as ThemePreference[]).map(
                  (mode) => (
                    <Button
                      key={mode}
                      variant={theme === mode ? "primary" : "default"}
                      size="xs"
                      onClick={() => setTheme(mode)}
                    >
                      {mode.charAt(0).toUpperCase() + mode.slice(1)}
                    </Button>
                  ),
                )}
              </div>
            </div>

            <div className="flex items-center justify-between">
              <div>
                <label
                  htmlFor="ui-font-size-input"
                  className="font-medium text-[var(--text-primary)]"
                >
                  UI Font Size ({uiFontSize}px)
                </label>
                <div className="text-[0.6875rem] text-[var(--text-secondary)]">
                  Scales chrome controls and labels proportionally (13–22px).
                </div>
              </div>
              <Input
                id="ui-font-size-input"
                type="number"
                min={13}
                max={22}
                value={uiFontSize}
                onChange={(e) => setUiFontSize(Number(e.target.value))}
                className="w-20 tabular-nums font-mono"
              />
            </div>

            <div className="flex items-center justify-between">
              <div>
                <label
                  htmlFor="code-font-size-input"
                  className="font-medium text-[var(--text-primary)]"
                >
                  Code & Grid Font Size ({codeFontSize}px)
                </label>
                <div className="text-[0.6875rem] text-[var(--text-secondary)]">
                  Applies to query editor, DataGrid cells, and JSON trees (11–22px).
                </div>
              </div>
              <Input
                id="code-font-size-input"
                type="number"
                min={11}
                max={22}
                value={codeFontSize}
                onChange={(e) => setCodeFontSize(Number(e.target.value))}
                className="w-20 tabular-nums font-mono"
              />
            </div>
          </div>
        )}

        {activeTab === "execution" && (
          <div className="space-y-4 text-xs">
            <div className="flex items-center justify-between">
              <div>
                <label
                  htmlFor="explorer-limit-input"
                  className="font-medium text-[var(--text-primary)]"
                >
                  Explorer Page Size
                </label>
                <div className="text-[0.6875rem] text-[var(--text-secondary)]">
                  Rows fetched per page when browsing tables or collections.
                </div>
              </div>
              <Input
                id="explorer-limit-input"
                type="number"
                min={50}
                max={5000}
                value={defaultExplorerLimit}
                onChange={(e) =>
                  setDefaultLimits(Number(e.target.value), defaultEditorLimit)
                }
                className="w-24 tabular-nums font-mono"
              />
            </div>

            <div className="flex items-center justify-between">
              <div>
                <label
                  htmlFor="editor-limit-input"
                  className="font-medium text-[var(--text-primary)]"
                >
                  Editor Safety Row Cap
                </label>
                <div className="text-[0.6875rem] text-[var(--text-secondary)]">
                  Maximum rows returned per ad-hoc query before truncating.
                </div>
              </div>
              <Input
                id="editor-limit-input"
                type="number"
                min={100}
                max={100000}
                value={defaultEditorLimit}
                onChange={(e) =>
                  setDefaultLimits(defaultExplorerLimit, Number(e.target.value))
                }
                className="w-24 tabular-nums font-mono"
              />
            </div>
          </div>
        )}

        {activeTab === "shortcuts" && (
          <div className="space-y-2 text-xs">
            <div className="flex items-center justify-between pb-1">
              <span className="text-[0.6875rem] text-[var(--text-secondary)]">
                Click any binding and press your new key combination.
              </span>
              <Button variant="ghost" size="xs" onClick={resetShortcuts}>
                <RotateCcw className="h-3 w-3" />
                Reset Defaults
              </Button>
            </div>

            <div className="divide-y divide-[var(--border-subtle)] rounded-[var(--radius-md)] border border-[var(--border-subtle)]">
              {SHORTCUT_DEFINITIONS.map((def) => {
                const isRecording = recordingId === def.id;
                const chord = shortcuts[def.id];
                return (
                  <div
                    key={def.id}
                    className="flex items-center justify-between px-3 py-2"
                  >
                    <div>
                      <div className="font-medium text-[var(--text-primary)]">
                        {def.label}
                      </div>
                      <div className="text-[0.625rem] text-[var(--text-muted)]">
                        {def.category} · {def.scope}
                      </div>
                    </div>
                    <button
                      type="button"
                      data-testid={`shortcut-btn-${def.id}`}
                      onClick={() => setRecordingId(def.id)}
                      onKeyDown={(e) => {
                        if (isRecording) {
                          handleShortcutRecord(def.id, e);
                        }
                      }}
                      className={`h-6 min-w-24 rounded-[var(--radius-sm)] border px-2 font-mono text-[0.6875rem] cursor-pointer ${
                        isRecording
                          ? "border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]"
                          : "border-[var(--border-subtle)] bg-[var(--bg-elevated)] text-[var(--text-primary)] hover:border-[var(--border-strong)]"
                      }`}
                    >
                      {isRecording
                        ? "Press keys..."
                        : formatShortcutForDisplay(chord)}
                    </button>
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {activeTab === "workspaces" && (
          <div className="space-y-4 text-xs">
            <div className="flex items-start gap-2 rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-base)] p-2.5 text-[0.6875rem] text-[var(--text-secondary)]">
              <ShieldCheck className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--status-success)]" />
              <span>
                Sanitized portability (
                <code className="font-mono">riftdb.workspace.v1</code>): exports
                omit all passwords, SSH keys, passphrases, TLS client keys, and
                secret references.
              </span>
            </div>

            {/* Export Workspace */}
            <div className="space-y-2.5 rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-base)] p-3">
              <div className="font-medium text-[var(--text-primary)]">
                Export Workspace JSON
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <select
                  aria-label="Workspace to export"
                  value={exportWorkspaceId}
                  onChange={(e) => setExportWorkspaceId(e.target.value)}
                  className="h-7 min-w-48 flex-1 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 text-xs text-[var(--text-primary)]"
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
                  Copy Sanitized JSON
                </Button>

                <Button
                  type="button"
                  variant="primary"
                  size="xs"
                  disabled={portabilityBusy}
                  onClick={() => void handleExportWorkspaceFile()}
                >
                  <Download className="h-3 w-3" />
                  Export JSON File
                </Button>
              </div>
            </div>

            {/* Import Workspace */}
            <div className="space-y-2.5 rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-base)] p-3">
              <div className="flex items-center justify-between">
                <span className="font-medium text-[var(--text-primary)]">
                  Import Workspace JSON
                </span>
                <div className="flex items-center gap-1">
                  <Button
                    type="button"
                    variant={importMode === "new" ? "primary" : "default"}
                    size="xs"
                    onClick={() => setImportMode("new")}
                  >
                    New Workspace
                  </Button>
                  <Button
                    type="button"
                    variant={importMode === "merge" ? "primary" : "default"}
                    size="xs"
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
                  Load JSON File
                </Button>
                {importPath && (
                  <span className="truncate font-mono text-[0.6875rem] text-[var(--text-secondary)]">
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
                rows={5}
                placeholder='Paste "riftdb.workspace.v1" JSON here or load a file above...'
                className="w-full rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-2 font-mono text-[0.6875rem] text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none"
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
                  Import Workspace
                </Button>
              </div>
            </div>
          </div>
        )}

        {activeTab === "updates" && (
          <div className="space-y-4 text-xs">
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-elevated)] p-3">
              <div>
                <div className="font-medium text-[var(--text-primary)]">
                  RiftDB v{runtimeInfo?.version ?? updateInfo?.currentVersion ?? "0.1.0"}
                </div>
                <div className="mt-0.5 text-[0.6875rem] text-[var(--text-secondary)]">
                  {runtimeInfo
                    ? `${runtimeInfo.platform} (${runtimeInfo.arch}) · package: ${runtimeInfo.packageFormat}`
                    : "Inspect runtime update channel and installed version"}
                </div>
              </div>
              <div className="flex items-center gap-2">
                <Button
                  type="button"
                  variant="default"
                  size="xs"
                  disabled={updaterStatus === "checking" || updaterStatus === "downloading" || updaterStatus === "installing"}
                  onClick={() => void checkForUpdates()}
                >
                  <RefreshCw
                    className={`h-3 w-3 ${updaterStatus === "checking" ? "animate-spin" : ""}`}
                  />
                  {updaterStatus === "checking" ? "Checking..." : "Check for Updates"}
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="xs"
                  onClick={() => void openReleasesPage()}
                >
                  <ExternalLink className="h-3 w-3" />
                  GitHub Releases
                </Button>
              </div>
            </div>

            <div className="flex items-center justify-between gap-4 rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-elevated)] p-3">
              <div>
                <div className="font-medium text-[var(--text-primary)]">
                  Auto-check for updates on startup
                </div>
                <div className="text-[0.6875rem] text-[var(--text-secondary)]">
                  Checks GitHub Releases in the background when the desktop app starts.
                </div>
              </div>
              <Button
                type="button"
                role="switch"
                aria-checked={autoCheckUpdates}
                variant={autoCheckUpdates ? "primary" : "default"}
                size="xs"
                onClick={() => setAutoCheckUpdates(!autoCheckUpdates)}
              >
                {autoCheckUpdates ? "Enabled" : "Disabled"}
              </Button>
            </div>

            {updaterError && (
              <div className="rounded-[var(--radius-md)] border border-[var(--status-danger)] bg-[var(--status-danger-soft)] px-3 py-2 text-[0.6875rem] text-[var(--status-danger)]">
                {updaterError}
              </div>
            )}

            {updateInfo && (
              <div className="space-y-3 rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-elevated)] p-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <div className="font-medium text-[var(--text-primary)]">
                      {updateInfo.available
                        ? `Update available: v${updateInfo.latestVersion ?? ""}`
                        : "Up to date"}
                    </div>
                    <div className="text-[0.6875rem] text-[var(--text-secondary)]">
                      {updateInfo.statusMessage}
                    </div>
                  </div>
                  {updateInfo.available && updateInfo.autoInstallSupported && (
                    <Button
                      type="button"
                      variant="primary"
                      size="xs"
                      disabled={updaterStatus === "downloading" || updaterStatus === "installing"}
                      onClick={() => void installUpdate()}
                    >
                      <Download className="h-3 w-3" />
                      {updaterStatus === "installing"
                        ? "Installing..."
                        : updaterStatus === "downloading"
                          ? "Downloading..."
                          : "Download & Install"}
                    </Button>
                  )}
                </div>

                {updaterProgress && updaterStatus === "downloading" && (
                  <div className="space-y-1">
                    <div className="flex justify-between font-mono text-[0.6875rem] text-[var(--text-secondary)] tabular-nums">
                      <span>Downloading update package...</span>
                      <span>
                        {updaterProgress.totalBytes && updaterProgress.totalBytes > 0
                          ? `${Math.min(
                              100,
                              Math.round(
                                (updaterProgress.downloadedBytes / updaterProgress.totalBytes) *
                                  100,
                              ),
                            )}%`
                          : `${Math.round(updaterProgress.downloadedBytes / 1024)} KB`}
                      </span>
                    </div>
                    <div className="h-1.5 w-full overflow-hidden rounded-full bg-[var(--bg-surface)]">
                      <div
                        className="h-full bg-[var(--accent)] transition-all"
                        style={{
                          width:
                            updaterProgress.totalBytes && updaterProgress.totalBytes > 0
                              ? `${Math.min(
                                  100,
                                  Math.round(
                                    (updaterProgress.downloadedBytes /
                                      updaterProgress.totalBytes) *
                                      100,
                                  ),
                                )}%`
                              : "45%",
                        }}
                      />
                    </div>
                  </div>
                )}

                {updateInfo.releaseNotes && (
                  <div className="max-h-36 overflow-auto rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-2 font-mono text-[0.6875rem] whitespace-pre-wrap text-[var(--text-secondary)]">
                    {updateInfo.releaseNotes}
                  </div>
                )}
              </div>
            )}

            {lastCheckedAt && (
              <div className="text-[0.6875rem] text-[var(--text-muted)]">
                Last checked: {new Date(lastCheckedAt).toLocaleString()}
              </div>
            )}
          </div>
        )}
      </div>
    </ResizableDialog>
  );
}
