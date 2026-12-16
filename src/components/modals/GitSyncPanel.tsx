import {
  AlertTriangle,
  ArrowDownToLine,
  ArrowUpFromLine,
  Eye,
  EyeOff,
  FolderGit2,
  FolderOpen,
  GitBranch,
  GitCommit,
  KeyRound,
  RefreshCw,
} from "lucide-react";
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Input";
import { Switch } from "@/components/ui/Switch";
import { Tooltip } from "@/components/ui/Tooltip";
import { isTauriRuntime, pickOpenDirectory, RiftIpcError } from "@/lib/tauri";
import { useGitSyncStore, useToastStore, useWorkspaceStore } from "@/stores";
import type {
  FolderInspection,
  GitRemoteUpdateInfo,
  GitSyncConflict,
  GitSyncConflictResolution,
  GitSyncMigrationMode,
} from "@/types";

export interface GitSyncPanelProps {
  onRemoteUpdateFound?: (
    workspaceId: string,
    info: GitRemoteUpdateInfo,
  ) => void;
}

function formatError(err: unknown): string {
  if (err instanceof RiftIpcError) return err.payload.message;
  return err instanceof Error ? err.message : String(err);
}

function conflictReasonLabel(reason: GitSyncConflict["reason"]): string {
  switch (reason) {
    case "both_modified":
      return "Modified locally and on disk";
    case "modified_locally_deleted_remotely":
      return "Modified locally, deleted on disk";
    case "deleted_locally_modified_remotely":
      return "Deleted locally, modified on disk";
  }
}

function entityKindLabel(kind: GitSyncConflict["entity_kind"]): string {
  switch (kind) {
    case "workspace":
      return "Workspace";
    case "folder":
      return "Folder";
    case "connection":
      return "Connection";
    case "saved_query":
      return "Saved Query";
  }
}

export function GitSyncPanel({ onRemoteUpdateFound }: GitSyncPanelProps = {}) {
  const workspaces = useWorkspaceStore((s) => s.workspaces);
  const activeWorkspaceId = useWorkspaceStore((s) => s.activeWorkspaceId);

  const statusByWorkspace = useGitSyncStore((s) => s.statusByWorkspace);
  const busy = useGitSyncStore((s) => s.busy);
  const loadStatus = useGitSyncStore((s) => s.loadStatus);
  const inspectFolder = useGitSyncStore((s) => s.inspectFolder);
  const configureAndEnable = useGitSyncStore((s) => s.configureAndEnable);
  const disableSync = useGitSyncStore((s) => s.disableSync);
  const saveCredentials = useGitSyncStore((s) => s.saveCredentials);
  const updateOptions = useGitSyncStore((s) => s.updateOptions);
  const syncDirection = useGitSyncStore((s) => s.syncDirection);
  const resolveConflict = useGitSyncStore((s) => s.resolveConflict);
  const initGitRepo = useGitSyncStore((s) => s.initGitRepo);
  const fetchRemote = useGitSyncStore((s) => s.fetchRemote);
  const pullRemote = useGitSyncStore((s) => s.pullRemote);
  const commitAndPush = useGitSyncStore((s) => s.commitAndPush);
  const pushToast = useToastStore((s) => s.pushToast);

  const targetWorkspaceId = activeWorkspaceId ?? workspaces[0]?.id ?? "";
  const activeWorkspace = workspaces.find((w) => w.id === targetWorkspaceId);
  const status = statusByWorkspace[targetWorkspaceId];

  const [syncFolderInput, setSyncFolderInput] = useState("");
  const [syncRemoteInput, setSyncRemoteInput] = useState("");
  const [syncBranchInput, setSyncBranchInput] = useState("");
  const [gitUsername, setGitUsername] = useState("");
  const [gitPassword, setGitPassword] = useState("");
  const [showGitPassword, setShowGitPassword] = useState(false);
  const [showAuthFields, setShowAuthFields] = useState(false);

  const [syncAutoSync, setSyncAutoSync] = useState(true);
  const [syncAutoPush, setSyncAutoPush] = useState(false);
  const [syncAutoPushDelaySecs, setSyncAutoPushDelaySecs] = useState(15);
  const [syncAutoFetch, setSyncAutoFetch] = useState(false);
  const [syncAutoFetchIntervalMins, setSyncAutoFetchIntervalMins] =
    useState(5);
  const [syncFetchSnoozeMins, setSyncFetchSnoozeMins] = useState(30);

  const [migrationMode, setMigrationMode] =
    useState<GitSyncMigrationMode>("migrate-to-folder");
  const [initGitOnEnable, setInitGitOnEnable] = useState(true);
  const [folderInspection, setFolderInspection] =
    useState<FolderInspection | null>(null);
  const [commitMessage, setCommitMessage] = useState("");
  const [gitSyncMessage, setGitSyncMessage] = useState<string | null>(null);
  const [gitSyncError, setGitSyncError] = useState<string | null>(null);

  useEffect(() => {
    if (!targetWorkspaceId) return;
    void loadStatus(targetWorkspaceId)
      .then((loaded) => {
        if (loaded.sync_dir) {
          setSyncFolderInput(loaded.sync_dir);
          void inspectFolder(loaded.sync_dir)
            .then(setFolderInspection)
            .catch(() => {});
        }
        setSyncRemoteInput(loaded.remote_url ?? "");
        setSyncBranchInput(loaded.branch ?? "");
        setGitUsername(loaded.auth_username ?? "");
        setSyncAutoSync(loaded.enabled ? loaded.auto_sync : true);
        setSyncAutoPush(loaded.auto_push ?? false);
        setSyncAutoPushDelaySecs(loaded.auto_push_delay_secs ?? 15);
        setSyncAutoFetch(loaded.auto_fetch ?? false);
        setSyncAutoFetchIntervalMins(loaded.auto_fetch_interval_mins ?? 5);
        setSyncFetchSnoozeMins(loaded.fetch_snooze_mins ?? 30);
      })
      .catch(() => {});
  }, [targetWorkspaceId, loadStatus, inspectFolder]);

  if (!targetWorkspaceId) {
    return null;
  }

  const syncFormWithStatus = (next: typeof status) => {
    if (!next) return;
    if (next.sync_dir) {
      setSyncFolderInput(next.sync_dir);
    }
    const nextRemote = next.remote_url ?? next.git.remote_url;
    if (nextRemote) {
      setSyncRemoteInput(nextRemote);
    }
    const nextBranch = next.branch ?? next.git.branch;
    if (nextBranch) {
      setSyncBranchInput(nextBranch);
    }
    if (next.auth_username) {
      setGitUsername(next.auth_username);
    }
    setSyncAutoSync(next.auto_sync);
    setSyncAutoPush(next.auto_push);
    setSyncAutoPushDelaySecs(next.auto_push_delay_secs);
    setSyncAutoFetch(next.auto_fetch);
    setSyncAutoFetchIntervalMins(next.auto_fetch_interval_mins);
    setSyncFetchSnoozeMins(next.fetch_snooze_mins);
  };

  const inspectSyncFolderPath = async (folderPath: string) => {
    const trimmed = folderPath.trim();
    if (!trimmed) {
      setFolderInspection(null);
      return;
    }
    try {
      const info = await inspectFolder(trimmed);
      setFolderInspection(info);
      if (info.has_riftdb_workspace) {
        setMigrationMode("import-from-folder");
      } else if (info.is_empty && syncRemoteInput.trim()) {
        setMigrationMode("clone-repo");
      }
      if (!syncRemoteInput.trim() && info.git.remote_url) {
        setSyncRemoteInput(info.git.remote_url);
      }
      if (!syncBranchInput.trim() && info.git.branch) {
        setSyncBranchInput(info.git.branch);
      }
    } catch {
      setFolderInspection(null);
    }
  };

  const handleBrowseFolder = async () => {
    const picked = await pickOpenDirectory({
      title: "Select Git Sync Folder for Workspace",
      defaultPath: syncFolderInput || status?.sync_dir || undefined,
    });
    if (picked) {
      setSyncFolderInput(picked);
      setGitSyncError(null);
      await inspectSyncFolderPath(picked);
    }
  };

  const handleConfigureAndEnableSync = async () => {
    const folderPath = syncFolderInput.trim();
    if (!folderPath) {
      setGitSyncError("Please select or enter a workspace folder path.");
      return;
    }
    setGitSyncError(null);
    setGitSyncMessage(null);
    try {
      const res = await configureAndEnable({
        workspaceId: targetWorkspaceId,
        folderPath,
        remoteUrl: syncRemoteInput.trim() || null,
        branch: syncBranchInput.trim() || null,
        migrationMode,
        initGit: initGitOnEnable,
        autoSync: syncAutoSync,
        username: gitUsername.trim() || null,
        password: gitPassword.trim() ? gitPassword : null,
      });
      setGitPassword("");
      syncFormWithStatus(res.status);
      setGitSyncMessage(res.message);
      await inspectSyncFolderPath(res.status.sync_dir ?? folderPath);
      pushToast({
        variant:
          res.report && res.report.conflicts.length > 0 ? "warning" : "success",
        title: "Git Sync enabled",
        description: res.message,
      });
    } catch (err) {
      const msg = formatError(err);
      setGitSyncError(msg);
      pushToast({
        variant: "error",
        title: "Failed to enable Git workspace sync",
        description: msg,
      });
    }
  };

  const handleToggleGitSync = async (nextEnabled: boolean) => {
    if (!nextEnabled) {
      setGitSyncError(null);
      setGitSyncMessage(null);
      try {
        await disableSync(targetWorkspaceId);
        setGitSyncMessage(
          "Git workspace sync disabled. RiftDB continues using local SQLite and Keychain/Vault secrets.",
        );
        pushToast({
          variant: "info",
          title: "Git Sync disabled",
          description: "RiftDB continues using local SQLite.",
        });
      } catch (err) {
        setGitSyncError(formatError(err));
      }
      return;
    }
    if (!syncFolderInput.trim()) {
      setGitSyncError(
        "Choose a local folder below first, then enable Git workspace sync.",
      );
      return;
    }
    await handleConfigureAndEnableSync();
  };

  const handleSaveGitCredentials = async (clear = false) => {
    setGitSyncError(null);
    setGitSyncMessage(null);
    try {
      const updated = await saveCredentials({
        workspaceId: targetWorkspaceId,
        username: clear ? null : gitUsername.trim() || null,
        password: clear ? null : gitPassword.trim() ? gitPassword : null,
        clear,
      });
      if (clear) {
        setGitUsername("");
      }
      setGitPassword("");
      syncFormWithStatus(updated);
      const msg = clear
        ? "Cleared saved Git HTTPS credentials."
        : "Saved Git HTTPS credentials in Keychain / Encrypted Vault.";
      setGitSyncMessage(msg);
      pushToast({
        variant: clear ? "info" : "success",
        title: clear ? "Credentials cleared" : "Credentials saved",
        description: msg,
      });
    } catch (err) {
      setGitSyncError(formatError(err));
    }
  };

  const handleSaveAutomationOptions = async (patch: {
    autoSync?: boolean;
    autoPush?: boolean;
    autoPushDelaySecs?: number;
    autoFetch?: boolean;
    autoFetchIntervalMins?: number;
    fetchSnoozeMins?: number;
  }) => {
    const nextAutoSync = patch.autoSync ?? syncAutoSync;
    const nextAutoPush = patch.autoPush ?? syncAutoPush;
    const nextDelay = patch.autoPushDelaySecs ?? syncAutoPushDelaySecs;
    const nextAutoFetch = patch.autoFetch ?? syncAutoFetch;
    const nextFetchInterval =
      patch.autoFetchIntervalMins ?? syncAutoFetchIntervalMins;
    const nextSnooze = patch.fetchSnoozeMins ?? syncFetchSnoozeMins;

    setSyncAutoSync(nextAutoSync);
    setSyncAutoPush(nextAutoPush);
    setSyncAutoPushDelaySecs(nextDelay);
    setSyncAutoFetch(nextAutoFetch);
    setSyncAutoFetchIntervalMins(nextFetchInterval);
    setSyncFetchSnoozeMins(nextSnooze);

    setGitSyncError(null);
    try {
      const updated = await updateOptions({
        workspaceId: targetWorkspaceId,
        autoSync: nextAutoSync,
        autoPush: nextAutoPush,
        autoPushDelaySecs: nextDelay,
        autoFetch: nextAutoFetch,
        autoFetchIntervalMins: nextFetchInterval,
        fetchSnoozeMins: nextSnooze,
      });
      syncFormWithStatus(updated);
      setGitSyncMessage("Saved Git sync automation preferences.");
    } catch (err) {
      setGitSyncError(formatError(err));
    }
  };

  const handleManualSync = async (
    direction: "to-disk" | "from-disk" | "merge",
  ) => {
    setGitSyncError(null);
    setGitSyncMessage(null);
    try {
      const res = await syncDirection(targetWorkspaceId, direction);
      syncFormWithStatus(res.status);
      setGitSyncMessage(res.message);
      pushToast({
        variant:
          res.report && res.report.conflicts.length > 0 ? "warning" : "success",
        title:
          direction === "to-disk"
            ? "Exported SQLite → Folder"
            : direction === "from-disk"
              ? "Reloaded Folder → SQLite"
              : "Workspace merged",
        description: res.message,
      });
    } catch (err) {
      setGitSyncError(formatError(err));
    }
  };

  const handleGitInitRepo = async () => {
    setGitSyncError(null);
    setGitSyncMessage(null);
    try {
      const res = await initGitRepo({
        workspaceId: targetWorkspaceId,
        folderPath: syncFolderInput.trim() || null,
        remoteUrl: syncRemoteInput.trim() || null,
        branch: syncBranchInput.trim() || null,
      });
      syncFormWithStatus(res.status);
      setGitSyncMessage(res.message);
      if (syncFolderInput.trim()) {
        await inspectSyncFolderPath(syncFolderInput);
      }
      pushToast({
        variant: "success",
        title: "Git repository initialized",
        description: res.message,
      });
    } catch (err) {
      setGitSyncError(formatError(err));
    }
  };

  const handleGitFetchNow = async () => {
    setGitSyncError(null);
    setGitSyncMessage(null);
    try {
      const res = await fetchRemote(targetWorkspaceId);
      syncFormWithStatus(res.status);
      setGitSyncMessage(res.message);
      if (res.status.remote_update) {
        onRemoteUpdateFound?.(targetWorkspaceId, res.status.remote_update);
      }
    } catch (err) {
      setGitSyncError(formatError(err));
    }
  };

  const handleGitPull = async () => {
    setGitSyncError(null);
    setGitSyncMessage(null);
    try {
      const res = await pullRemote(targetWorkspaceId, false);
      syncFormWithStatus(res.status);
      setGitSyncMessage(res.message);
      pushToast({
        variant:
          res.report && res.report.conflicts.length > 0 ? "warning" : "success",
        title: "Git pull complete",
        description: res.message,
      });
    } catch (err) {
      const msg = formatError(err);
      setGitSyncError(msg);
      pushToast({
        variant: "error",
        title: "Git pull failed",
        description: msg,
      });
    }
  };

  const handleGitCommitPush = async (push: boolean) => {
    setGitSyncError(null);
    setGitSyncMessage(null);
    try {
      const res = await commitAndPush(
        targetWorkspaceId,
        commitMessage.trim() || "chore(riftdb): sync workspace",
        push,
      );
      setCommitMessage("");
      syncFormWithStatus(res.status);
      setGitSyncMessage(res.message);
      pushToast({
        variant: "success",
        title: push ? "Git commit & push complete" : "Git commit complete",
        description: res.message,
      });
    } catch (err) {
      const msg = formatError(err);
      setGitSyncError(msg);
      pushToast({
        variant: "error",
        title: push ? "Git commit & push failed" : "Git commit failed",
        description: msg,
      });
    }
  };

  const handleRefreshGitStatus = async () => {
    setGitSyncError(null);
    try {
      const updated = await loadStatus(targetWorkspaceId);
      syncFormWithStatus(updated);
      if (syncFolderInput.trim()) {
        await inspectSyncFolderPath(syncFolderInput);
      }
    } catch (err) {
      setGitSyncError(formatError(err));
    }
  };

  const handleResolveConflict = async (
    conflict: GitSyncConflict,
    resolution: GitSyncConflictResolution,
  ) => {
    try {
      const report = await resolveConflict(
        targetWorkspaceId,
        conflict.entity_kind,
        conflict.entity_id,
        resolution,
      );
      pushToast({
        variant: "success",
        title: `Resolved "${conflict.label}"`,
        description:
          report.conflicts.length === 0
            ? "All conflicts resolved."
            : `${report.conflicts.length} conflict(s) remaining.`,
      });
    } catch (err) {
      setGitSyncError(formatError(err));
    }
  };

  const conflicts = status?.conflicts ?? [];
  const repo = folderInspection?.git ?? status?.git;
  const hasRemote = Boolean(
    repo?.remote_url || repo?.has_remote || syncRemoteInput.trim(),
  );

  return (
    <div data-testid="git-sync-panel" className="flex flex-col gap-3 text-xs">
      {!isTauriRuntime() && (
        <div className="rounded-md border border-[var(--border-subtle)] bg-[var(--bg-base)] px-3 py-2 text-[0.6875rem] text-[var(--text-secondary)]">
          Running in browser preview mode — Git Sync actions use the
          deterministic in-memory workspace simulator.
        </div>
      )}

      {/* Master Enable/Disable Toggle */}
      <div className="flex items-center justify-between gap-3 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-base)] px-3 py-2.5">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2 text-xs font-semibold text-[var(--text-primary)]">
            <FolderGit2 className="h-3.5 w-3.5 text-[var(--accent)]" />
            <span>Git-Friendly Workspace Sync</span>
            {activeWorkspace && (
              <span className="font-normal text-[var(--text-muted)]">
                · {activeWorkspace.name}
              </span>
            )}
            <span
              data-testid="git-sync-badge"
              className={`rounded border px-1.5 py-0.5 text-[0.6875rem] font-medium ${
                conflicts.length > 0
                  ? "border-[var(--status-warning)] bg-[var(--status-warning-soft)] text-[var(--status-warning)] tabular-nums"
                  : status?.enabled
                    ? "border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]"
                    : "border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)]"
              }`}
            >
              {conflicts.length > 0
                ? `${conflicts.length} Conflict${conflicts.length === 1 ? "" : "s"}`
                : status?.enabled
                  ? "Enabled"
                  : "SQLite Only"}
            </span>
          </div>
          <p className="mt-0.5 text-[0.75rem] text-[var(--text-secondary)]">
            Store folders, connection profiles &amp; saved queries as clean
            Git-diffable files. Passwords &amp; private keys stay local-only in
            Keychain/Vault.
          </p>
        </div>
        <Switch
          aria-label="Enable Git-friendly workspace sync"
          disabled={busy}
          checked={Boolean(status?.enabled)}
          onCheckedChange={(checked) => void handleToggleGitSync(checked)}
        />
      </div>

      {/* Folder, Repo, Auth & Automation */}
      <div className="flex flex-col gap-2.5 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-base)] p-3">
        <div className="flex flex-col gap-1">
          <label
            htmlFor="git-sync-folder-input"
            className="text-xs font-medium text-[var(--text-primary)]"
          >
            Workspace Folder Path
          </label>
          <div className="flex items-center gap-2">
            <Input
              id="git-sync-folder-input"
              value={syncFolderInput}
              aria-label="Git sync workspace folder"
              placeholder="/path/to/riftdb-workspace"
              onChange={(e) => {
                setSyncFolderInput(e.target.value);
                setGitSyncError(null);
              }}
              onBlur={() => void inspectSyncFolderPath(syncFolderInput)}
              className="flex-1 font-mono-code text-xs"
            />
            <Button
              type="button"
              size="xs"
              variant="default"
              disabled={busy}
              onClick={() => void handleBrowseFolder()}
            >
              <FolderOpen className="h-3.5 w-3.5" />
              <span>Browse…</span>
            </Button>
          </div>
        </div>

        {folderInspection && (
          <div
            data-testid="git-sync-folder-inspection"
            className="flex flex-wrap items-center gap-1.5 rounded border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 py-1.5 text-[0.75rem] text-[var(--text-secondary)]"
          >
            {folderInspection.has_riftdb_workspace ? (
              <span className="text-[var(--text-primary)]">
                Detected RiftDB workspace ({folderInspection.folder_count}{" "}
                {folderInspection.folder_count === 1 ? "folder" : "folders"},{" "}
                {folderInspection.connection_count}{" "}
                {folderInspection.connection_count === 1
                  ? "connection"
                  : "connections"}
                , {folderInspection.saved_query_count}{" "}
                {folderInspection.saved_query_count === 1 ? "query" : "queries"}
                )
              </span>
            ) : folderInspection.is_empty ? (
              <span>
                Folder is empty and ready for migration or Git clone.
              </span>
            ) : (
              <span>
                Existing folder without RiftDB workspace manifest yet.
              </span>
            )}
            {folderInspection.git.is_git_repo && (
              <span className="ml-auto rounded border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-1.5 py-0.5 font-mono-code text-[0.6875rem] text-[var(--text-primary)]">
                git: {folderInspection.git.branch ?? "HEAD"}
              </span>
            )}
          </div>
        )}

        <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
          <div className="flex flex-col gap-1 sm:col-span-2">
            <label
              htmlFor="git-sync-remote-input"
              className="text-[0.75rem] font-medium text-[var(--text-secondary)]"
            >
              Git Repository URL (optional)
            </label>
            <Input
              id="git-sync-remote-input"
              value={syncRemoteInput}
              aria-label="Git repository URL"
              placeholder="https://github.com/org/db-workspace.git"
              onChange={(e) => {
                const next = e.target.value;
                setSyncRemoteInput(next);
                if (
                  next.trim() &&
                  folderInspection &&
                  folderInspection.is_empty &&
                  !folderInspection.has_riftdb_workspace
                ) {
                  setMigrationMode("clone-repo");
                }
              }}
              className="font-mono-code text-xs"
            />
          </div>
          <div className="flex flex-col gap-1">
            <label
              htmlFor="git-sync-branch-input"
              className="text-[0.75rem] font-medium text-[var(--text-secondary)]"
            >
              Branch (optional)
            </label>
            <Input
              id="git-sync-branch-input"
              value={syncBranchInput}
              aria-label="Git branch"
              placeholder="main"
              onChange={(e) => setSyncBranchInput(e.target.value)}
              className="font-mono-code text-xs"
            />
          </div>
        </div>

        {syncRemoteInput.trim().toLowerCase().startsWith("http") ||
        status?.has_credentials ||
        showAuthFields ? (
          <div className="flex flex-col gap-2 rounded border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 text-[0.75rem] font-medium text-[var(--text-primary)]">
                <KeyRound className="h-3.5 w-3.5 text-[var(--accent)]" />
                <span>HTTPS Authentication (Optional)</span>
              </div>
              <div className="flex items-center gap-1.5">
                {status?.has_credentials && (
                  <>
                    <span className="rounded border border-[var(--accent)] bg-[var(--accent-soft)] px-1.5 py-0.5 text-[0.6875rem] font-medium text-[var(--accent)]">
                      Saved in Keychain/Vault
                    </span>
                    <Button
                      type="button"
                      size="xs"
                      variant="ghost"
                      disabled={busy}
                      onClick={() => void handleSaveGitCredentials(true)}
                    >
                      Clear Credentials
                    </Button>
                  </>
                )}
              </div>
            </div>

            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              <Input
                value={gitUsername}
                aria-label="Git HTTPS username"
                placeholder="Username (or git / oauth2)"
                onChange={(e) => setGitUsername(e.target.value)}
                className="font-mono-code text-xs"
              />
              <div className="flex items-center gap-1">
                <Input
                  type={showGitPassword ? "text" : "password"}
                  value={gitPassword}
                  aria-label="Git HTTPS password or token"
                  placeholder={
                    status?.has_credentials
                      ? "•••••••• (saved — leave blank to keep)"
                      : "Personal Access Token or Password"
                  }
                  onChange={(e) => setGitPassword(e.target.value)}
                  className="flex-1 font-mono-code text-xs"
                />
                <Tooltip
                  content={
                    showGitPassword
                      ? "Hide token / password"
                      : "Show token / password"
                  }
                >
                  <Button
                    type="button"
                    size="icon-sm"
                    variant="ghost"
                    aria-label={
                      showGitPassword
                        ? "Hide Git password"
                        : "Show Git password"
                    }
                    onClick={() => setShowGitPassword((v) => !v)}
                  >
                    {showGitPassword ? (
                      <EyeOff className="h-3.5 w-3.5" />
                    ) : (
                      <Eye className="h-3.5 w-3.5" />
                    )}
                  </Button>
                </Tooltip>
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 text-[0.6875rem] text-[var(--text-secondary)]">
              <span>
                Stored encrypted via Keychain/Vault (never inside{" "}
                <code className="font-mono-code">.git/config</code> or workspace
                JSON). SSH URLs (<code className="font-mono-code">git@...</code>
                ) work without this.
              </span>
              {(gitPassword.trim() || status?.has_credentials) && (
                <Button
                  type="button"
                  size="xs"
                  variant="default"
                  disabled={
                    busy || (!gitPassword.trim() && !status?.has_credentials)
                  }
                  onClick={() => void handleSaveGitCredentials(false)}
                >
                  Save Credentials
                </Button>
              )}
            </div>
          </div>
        ) : (
          <div className="flex items-center justify-between text-[0.6875rem] text-[var(--text-secondary)]">
            <span>
              Private HTTPS repositories need a username &amp; token/password.
            </span>
            <button
              type="button"
              onClick={() => setShowAuthFields(true)}
              className="cursor-pointer font-medium text-[var(--accent)] hover:underline"
            >
              HTTPS credentials…
            </button>
          </div>
        )}

        {/* Automation */}
        <div className="flex flex-col gap-2.5 border-t border-[var(--border-subtle)] pt-2.5">
          <div className="flex items-center justify-between gap-2">
            <div>
              <div className="text-xs font-medium text-[var(--text-primary)]">
                Auto-Sync Changes to Folder
              </div>
              <div className="text-[0.75rem] text-[var(--text-secondary)]">
                Write JSON/SQL updates automatically when connections, folders,
                or saved queries change.
              </div>
            </div>
            <Switch
              aria-label="Auto-sync workspace changes to disk"
              checked={syncAutoSync}
              onCheckedChange={(checked) =>
                void handleSaveAutomationOptions({ autoSync: checked })
              }
            />
          </div>

          <div className="flex flex-col gap-2 rounded border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-2.5">
            <div className="flex items-center justify-between gap-2">
              <div>
                <div className="text-xs font-medium text-[var(--text-primary)]">
                  Auto-Commit &amp; Push Changes
                </div>
                <div className="text-[0.75rem] text-[var(--text-secondary)]">
                  Automatically commit &amp; push edits to{" "}
                  <code className="font-mono-code">origin</code> after a quiet
                  delay.
                </div>
              </div>
              <Switch
                aria-label="Auto-commit and push changes to Git"
                disabled={!syncAutoSync}
                checked={syncAutoPush}
                onCheckedChange={(checked) =>
                  void handleSaveAutomationOptions({ autoPush: checked })
                }
              />
            </div>
            {syncAutoPush && (
              <div className="flex items-center justify-between gap-2 pl-0.5 text-[0.75rem] text-[var(--text-secondary)]">
                <span>Quiet delay before committing &amp; pushing</span>
                <select
                  aria-label="Auto-push delay"
                  value={String(syncAutoPushDelaySecs)}
                  onChange={(e) =>
                    void handleSaveAutomationOptions({
                      autoPushDelaySecs: Number(e.target.value),
                    })
                  }
                  className="h-7 w-28 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-base)] px-2 text-xs text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none"
                >
                  <option value="10">10 seconds</option>
                  <option value="15">15 seconds</option>
                  <option value="30">30 seconds</option>
                  <option value="60">60 seconds</option>
                </select>
              </div>
            )}
          </div>

          <div className="flex flex-col gap-2 rounded border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-2.5">
            <div className="flex items-center justify-between gap-2">
              <div>
                <div className="text-xs font-medium text-[var(--text-primary)]">
                  Auto-Fetch Remote Updates
                </div>
                <div className="text-[0.75rem] text-[var(--text-secondary)]">
                  Periodically check{" "}
                  <code className="font-mono-code">origin</code> for new commits
                  and notify before pulling.
                </div>
              </div>
              <Switch
                aria-label="Auto-fetch remote Git updates"
                checked={syncAutoFetch}
                onCheckedChange={(checked) =>
                  void handleSaveAutomationOptions({ autoFetch: checked })
                }
              />
            </div>
            {syncAutoFetch && (
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                <div className="flex items-center justify-between gap-2 text-[0.75rem] text-[var(--text-secondary)]">
                  <span>Check every</span>
                  <select
                    aria-label="Auto-fetch interval"
                    value={String(syncAutoFetchIntervalMins)}
                    onChange={(e) =>
                      void handleSaveAutomationOptions({
                        autoFetchIntervalMins: Number(e.target.value),
                      })
                    }
                    className="h-7 w-28 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-base)] px-2 text-xs text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none"
                  >
                    <option value="1">1 min</option>
                    <option value="5">5 min</option>
                    <option value="15">15 min</option>
                    <option value="30">30 min</option>
                    <option value="60">60 min</option>
                  </select>
                </div>
                <div className="flex items-center justify-between gap-2 text-[0.75rem] text-[var(--text-secondary)]">
                  <span>Snooze duration</span>
                  <select
                    aria-label="Remote update snooze duration"
                    value={String(syncFetchSnoozeMins)}
                    onChange={(e) =>
                      void handleSaveAutomationOptions({
                        fetchSnoozeMins: Number(e.target.value),
                      })
                    }
                    className="h-7 w-28 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-base)] px-2 text-xs text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none"
                  >
                    <option value="15">15 min</option>
                    <option value="30">30 min</option>
                    <option value="60">60 min</option>
                    <option value="120">2 hours</option>
                  </select>
                </div>
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Migration & Activation */}
      <div className="flex flex-col gap-2.5 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-base)] p-3">
        <div className="text-xs font-semibold text-[var(--text-primary)]">
          Migration &amp; Activation
        </div>

        <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-3">
          {(
            [
              {
                id: "migrate-to-folder",
                title: "Migrate SQLite → Folder",
                desc: "Export current workspace into this folder",
              },
              {
                id: "import-from-folder",
                title: "Import Folder → SQLite",
                desc: "Load existing RiftDB files into SQLite",
              },
              {
                id: "clone-repo",
                title: "Clone Git Repo",
                desc: "Clone remote URL into empty folder",
              },
            ] as Array<{
              id: GitSyncMigrationMode;
              title: string;
              desc: string;
            }>
          ).map((opt) => (
            <button
              key={opt.id}
              type="button"
              onClick={() => setMigrationMode(opt.id)}
              className={`flex cursor-pointer flex-col gap-0.5 rounded-md border px-2.5 py-2 text-left transition-colors ${
                migrationMode === opt.id
                  ? "border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--text-primary)]"
                  : "border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
              }`}
            >
              <span className="text-xs font-medium">{opt.title}</span>
              <span className="text-[0.6875rem] opacity-80">{opt.desc}</span>
            </button>
          ))}
        </div>

        {migrationMode !== "clone-repo" && (
          <label className="flex cursor-pointer items-center gap-2 text-[0.75rem] text-[var(--text-secondary)]">
            <input
              type="checkbox"
              checked={initGitOnEnable}
              onChange={(e) => setInitGitOnEnable(e.target.checked)}
              className="h-3.5 w-3.5 accent-[var(--accent)]"
            />
            <span>
              Initialize Git repository (
              <code className="font-mono-code">git init</code>) if folder is not
              a repository yet
            </span>
          </label>
        )}

        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            size="xs"
            variant="primary"
            disabled={busy || !syncFolderInput.trim()}
            onClick={() => void handleConfigureAndEnableSync()}
          >
            {migrationMode === "migrate-to-folder"
              ? status?.enabled
                ? "Migrate & Update Sync Folder"
                : "Migrate SQLite → Folder & Enable"
              : migrationMode === "import-from-folder"
                ? status?.enabled
                  ? "Import Folder & Update Sync"
                  : "Import Folder → SQLite & Enable"
                : "Clone Repo & Enable Sync"}
          </Button>

          {status?.enabled && (
            <>
              <Button
                type="button"
                size="xs"
                variant="default"
                disabled={busy}
                onClick={() => void handleManualSync("to-disk")}
              >
                <ArrowUpFromLine className="h-3 w-3" />
                <span>Export SQLite → Folder</span>
              </Button>
              <Button
                type="button"
                size="xs"
                variant="default"
                disabled={busy}
                onClick={() => void handleManualSync("from-disk")}
              >
                <ArrowDownToLine className="h-3 w-3" />
                <span>Reload Folder → SQLite</span>
              </Button>
              <Button
                type="button"
                size="xs"
                variant="ghost"
                disabled={busy}
                onClick={() => void handleManualSync("merge")}
              >
                <RefreshCw className="h-3 w-3" />
                <span>3-Way Merge</span>
              </Button>
            </>
          )}
        </div>
      </div>

      {/* Conflict resolution */}
      {conflicts.length > 0 && (
        <div
          data-testid="git-sync-conflicts"
          className="flex flex-col gap-1.5 rounded-md border border-[var(--status-warning)] bg-[var(--status-warning-soft)] p-2.5"
        >
          <div className="flex items-center gap-1.5 text-[0.6875rem] font-semibold text-[var(--status-warning)]">
            <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
            <span>{conflicts.length} Sync Conflict(s) Require Resolution</span>
          </div>
          {conflicts.map((conflict) => (
            <div
              key={`${conflict.entity_kind}:${conflict.entity_id}`}
              data-testid={`git-sync-conflict-${conflict.entity_id}`}
              className="flex flex-col gap-1.5 rounded border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-2"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="min-w-0">
                  <span className="text-[0.6875rem] font-semibold text-[var(--text-primary)]">
                    {conflict.label}
                  </span>
                  <span className="ml-1.5 rounded bg-[var(--bg-elevated)] px-1 py-0.5 text-[0.625rem] text-[var(--text-muted)]">
                    {entityKindLabel(conflict.entity_kind)}
                  </span>
                  <div className="text-[0.6875rem] text-[var(--text-secondary)]">
                    {conflictReasonLabel(conflict.reason)}
                  </div>
                </div>
                <div className="flex items-center gap-1">
                  <Button
                    type="button"
                    size="xs"
                    variant="default"
                    disabled={busy}
                    onClick={() =>
                      void handleResolveConflict(conflict, "keep_local")
                    }
                  >
                    Keep Local
                  </Button>
                  <Button
                    type="button"
                    size="xs"
                    variant="primary"
                    disabled={busy}
                    onClick={() =>
                      void handleResolveConflict(conflict, "take_remote")
                    }
                  >
                    Take Disk
                  </Button>
                </div>
              </div>
              {(conflict.local_preview || conflict.remote_preview) && (
                <div className="grid grid-cols-2 gap-1.5 font-mono-code text-[0.625rem]">
                  <div className="truncate rounded bg-[var(--bg-base)] px-1.5 py-1 text-[var(--text-secondary)]">
                    Local: {conflict.local_preview ?? "(deleted)"}
                  </div>
                  <div className="truncate rounded bg-[var(--bg-base)] px-1.5 py-1 text-[var(--text-secondary)]">
                    Disk: {conflict.remote_preview ?? "(deleted)"}
                  </div>
                </div>
              )}
            </div>
          ))}
        </div>
      )}

      {/* Git Repository Actions & Status */}
      {(status?.enabled ||
        folderInspection?.git.is_git_repo ||
        status?.git.is_git_repo) && (
        <div
          data-testid="git-sync-repo-panel"
          className="flex flex-col gap-2.5 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-base)] p-3"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-1.5 text-xs font-semibold text-[var(--text-primary)]">
              <GitBranch className="h-3.5 w-3.5 text-[var(--accent)]" />
              <span>Git Repository</span>
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              {repo &&
                (!repo.git_available ? (
                  <span className="rounded border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-1.5 py-0.5 text-[0.6875rem] text-[var(--text-secondary)]">
                    Git CLI not found (folder-only sync)
                  </span>
                ) : !repo.is_git_repo ? (
                  <span className="rounded border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-1.5 py-0.5 text-[0.6875rem] text-[var(--text-secondary)]">
                    Not initialized
                  </span>
                ) : (
                  <>
                    <span className="rounded border border-[var(--accent)] bg-[var(--accent-soft)] px-1.5 py-0.5 font-mono-code text-[0.6875rem] font-medium text-[var(--accent)]">
                      {repo.branch ?? "HEAD"}
                    </span>
                    <span className="rounded border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-1.5 py-0.5 text-[0.6875rem] text-[var(--text-secondary)] tabular-nums">
                      {repo.changed_files} pending
                    </span>
                    {(repo.ahead > 0 || repo.behind > 0) && (
                      <span className="rounded border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-1.5 py-0.5 font-mono-code text-[0.6875rem] text-[var(--text-primary)] tabular-nums">
                        ↑{repo.ahead} ↓{repo.behind}
                      </span>
                    )}
                  </>
                ))}
              <Tooltip content="Refresh Git & Sync Status">
                <Button
                  type="button"
                  size="icon-sm"
                  variant="ghost"
                  aria-label="Refresh Git status"
                  disabled={busy}
                  onClick={() => void handleRefreshGitStatus()}
                >
                  <RefreshCw
                    className={`h-3.5 w-3.5 ${busy ? "animate-spin" : ""}`}
                  />
                </Button>
              </Tooltip>
            </div>
          </div>

          {!repo?.git_available ? (
            <p className="text-[0.75rem] text-[var(--text-secondary)]">
              Install <code className="font-mono-code">git</code> and add it to
              PATH to commit, pull, or push directly from RiftDB. Folder file
              sync continues to work automatically.
            </p>
          ) : !repo.is_git_repo ? (
            <div className="flex items-center justify-between gap-2">
              <span className="text-[0.75rem] text-[var(--text-secondary)]">
                This folder is currently synced locally without Git version
                control.
              </span>
              <Button
                type="button"
                size="xs"
                variant="default"
                disabled={busy || !syncFolderInput.trim()}
                onClick={() => void handleGitInitRepo()}
              >
                <GitBranch className="h-3 w-3" />
                <span>Init Git Repo</span>
              </Button>
            </div>
          ) : (
            <div className="flex flex-col gap-2">
              <div className="flex flex-wrap items-center gap-2">
                <Button
                  type="button"
                  size="xs"
                  variant="default"
                  disabled={busy || !hasRemote}
                  onClick={() => void handleGitFetchNow()}
                >
                  <RefreshCw
                    className={`h-3 w-3 ${busy ? "animate-spin" : ""}`}
                  />
                  <span>Fetch Now</span>
                </Button>
                <Button
                  type="button"
                  size="xs"
                  variant="default"
                  disabled={busy || !hasRemote}
                  onClick={() => void handleGitPull()}
                >
                  <ArrowDownToLine className="h-3 w-3" />
                  <span>Git Pull</span>
                </Button>
                {repo.remote_url && (
                  <span className="truncate font-mono-code text-[0.6875rem] text-[var(--text-secondary)]">
                    origin: {repo.remote_url}
                  </span>
                )}
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <Input
                  value={commitMessage}
                  onChange={(e) => setCommitMessage(e.target.value)}
                  aria-label="Git commit message"
                  placeholder="chore(riftdb): sync workspace"
                  className="min-w-[12rem] flex-1 font-mono-code text-xs"
                />
                <Button
                  type="button"
                  size="xs"
                  variant="default"
                  disabled={busy}
                  onClick={() => void handleGitCommitPush(false)}
                >
                  <GitCommit className="h-3 w-3" />
                  <span>Commit</span>
                </Button>
                <Button
                  type="button"
                  size="xs"
                  variant="primary"
                  disabled={busy || !hasRemote}
                  onClick={() => void handleGitCommitPush(true)}
                >
                  <ArrowUpFromLine className="h-3 w-3" />
                  <span>Commit &amp; Push</span>
                </Button>
              </div>
            </div>
          )}

          {(status?.last_synced_at ||
            status?.last_fetched_at ||
            status?.last_fetch_error) && (
            <div className="flex flex-wrap gap-3 text-[0.6875rem] text-[var(--text-muted)]">
              {status.last_synced_at && (
                <span>
                  Last synced:{" "}
                  {new Date(status.last_synced_at).toLocaleString()}
                </span>
              )}
              {status.last_fetched_at && (
                <span>
                  Last fetched:{" "}
                  {new Date(status.last_fetched_at).toLocaleString()}
                </span>
              )}
              {status.last_fetch_error && (
                <span className="text-[var(--status-warning)]">
                  Last auto-fetch offline/failed: {status.last_fetch_error}
                </span>
              )}
            </div>
          )}
        </div>
      )}

      {(gitSyncError || status?.last_error) && (
        <div
          role="alert"
          className="flex items-start gap-2 rounded-md border border-[var(--status-danger)] bg-[var(--status-danger-soft)] px-3 py-2 text-xs text-[var(--status-danger)]"
        >
          <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          <span>{gitSyncError ?? status?.last_error}</span>
        </div>
      )}

      {gitSyncMessage && (
        <div
          data-testid="git-sync-message"
          className="text-xs text-[var(--accent)]"
        >
          {gitSyncMessage}
        </div>
      )}
    </div>
  );
}
