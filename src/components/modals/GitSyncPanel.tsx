import {
  AlertTriangle,
  ArrowDownToLine,
  ArrowUpFromLine,
  Check,
  Copy,
  FolderGit2,
  FolderOpen,
  GitBranch,
  GitCommitHorizontal,
  Link2,
  RefreshCw,
  ShieldCheck,
  Unlink2,
} from "lucide-react";
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Input";
import { Switch } from "@/components/ui/Switch";
import { Tooltip } from "@/components/ui/Tooltip";
import { copyTextToClipboard } from "@/lib/formatters";
import { pickOpenDirectory, RiftIpcError } from "@/lib/tauri";
import { useGitSyncStore, useToastStore, useWorkspaceStore } from "@/stores";
import type {
  GitSyncConflict,
  GitSyncConflictResolution,
  GitSyncInitialStrategy,
} from "@/types";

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

export function GitSyncPanel() {
  const workspaces = useWorkspaceStore((s) => s.workspaces);
  const activeWorkspaceId = useWorkspaceStore((s) => s.activeWorkspaceId);

  const statusByWorkspace = useGitSyncStore((s) => s.statusByWorkspace);
  const repoStatusByWorkspace = useGitSyncStore((s) => s.repoStatusByWorkspace);
  const busy = useGitSyncStore((s) => s.busy);
  const loadStatus = useGitSyncStore((s) => s.loadStatus);
  const bindFolder = useGitSyncStore((s) => s.bindFolder);
  const unbindFolder = useGitSyncStore((s) => s.unbindFolder);
  const toggleAutoSync = useGitSyncStore((s) => s.toggleAutoSync);
  const syncNow = useGitSyncStore((s) => s.syncNow);
  const resolveConflict = useGitSyncStore((s) => s.resolveConflict);
  const refreshRepoStatus = useGitSyncStore((s) => s.refreshRepoStatus);
  const initGitRepo = useGitSyncStore((s) => s.initGitRepo);
  const commitChanges = useGitSyncStore((s) => s.commitChanges);
  const pullChanges = useGitSyncStore((s) => s.pullChanges);
  const pushChanges = useGitSyncStore((s) => s.pushChanges);
  const pushToast = useToastStore((s) => s.pushToast);

  const targetWorkspaceId = activeWorkspaceId ?? workspaces[0]?.id ?? "";
  const activeWorkspace = workspaces.find((w) => w.id === targetWorkspaceId);
  const status = statusByWorkspace[targetWorkspaceId];
  const repoStatus = repoStatusByWorkspace[targetWorkspaceId];

  const [folderInput, setFolderInput] = useState("");
  const [strategy, setStrategy] = useState<GitSyncInitialStrategy>("merge");
  const [initialAutoSync, setInitialAutoSync] = useState(true);
  const [commitMessage, setCommitMessage] = useState("");
  const [copiedPath, setCopiedPath] = useState(false);

  useEffect(() => {
    if (targetWorkspaceId) {
      void loadStatus(targetWorkspaceId).catch(() => {});
    }
  }, [targetWorkspaceId, loadStatus]);

  if (!targetWorkspaceId) {
    return null;
  }

  const handleBrowseFolder = async () => {
    const picked = await pickOpenDirectory({
      title: "Select Git Sync Folder for Workspace",
      defaultPath: folderInput || status?.sync_dir || undefined,
    });
    if (picked) {
      setFolderInput(picked);
    }
  };

  const handleBind = async () => {
    const dir = folderInput.trim();
    if (!dir) return;
    try {
      const report = await bindFolder(
        targetWorkspaceId,
        dir,
        initialAutoSync,
        strategy,
      );
      setFolderInput("");
      pushToast({
        variant: report.conflicts.length > 0 ? "warning" : "success",
        title: "Git Sync folder bound",
        description:
          report.conflicts.length > 0
            ? `${report.conflicts.length} conflict(s) detected during initial merge.`
            : `Pulled ${report.pulled_count} and pushed ${report.pushed_count} item(s).`,
      });
    } catch (err) {
      pushToast({
        variant: "error",
        title: "Failed binding Git Sync folder",
        description: formatError(err),
      });
    }
  };

  const handleUnbind = async () => {
    try {
      await unbindFolder(targetWorkspaceId);
      pushToast({
        variant: "info",
        title: "Git Sync unbound",
        description:
          "Local SQLite workspace and Keychain/Vault secrets were kept intact.",
      });
    } catch (err) {
      pushToast({
        variant: "error",
        title: "Failed unbinding folder",
        description: formatError(err),
      });
    }
  };

  const handleSyncNow = async () => {
    try {
      const report = await syncNow(targetWorkspaceId);
      pushToast({
        variant: report.conflicts.length > 0 ? "warning" : "success",
        title:
          report.conflicts.length > 0
            ? `Sync paused on ${report.conflicts.length} conflict(s)`
            : "Workspace synced",
        description: `Pulled ${report.pulled_count} · Pushed ${report.pushed_count}`,
      });
    } catch (err) {
      pushToast({
        variant: "error",
        title: "Sync failed",
        description: formatError(err),
      });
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
      pushToast({
        variant: "error",
        title: "Conflict resolution failed",
        description: formatError(err),
      });
    }
  };

  const handleCopyBoundPath = async () => {
    if (!status?.sync_dir) return;
    const copied = await copyTextToClipboard(status.sync_dir);
    if (copied) {
      setCopiedPath(true);
      setTimeout(() => setCopiedPath(false), 1500);
    }
  };

  const handleCommit = async () => {
    const msg = commitMessage.trim();
    if (!msg) return;
    try {
      const res = await commitChanges(targetWorkspaceId, msg);
      setCommitMessage("");
      pushToast({
        variant: "success",
        title: "Git commit complete",
        description: res.summary,
      });
    } catch (err) {
      pushToast({
        variant: "error",
        title: "Git commit failed",
        description: formatError(err),
      });
    }
  };

  const handlePull = async () => {
    try {
      const res = await pullChanges(targetWorkspaceId);
      pushToast({
        variant: res.report.conflicts.length > 0 ? "warning" : "success",
        title: "Git pull complete",
        description: `${res.cli.summary} (pulled ${res.report.pulled_count}, conflicts ${res.report.conflicts.length})`,
      });
    } catch (err) {
      pushToast({
        variant: "error",
        title: "Git pull failed",
        description: formatError(err),
      });
    }
  };

  const handlePush = async () => {
    try {
      const res = await pushChanges(targetWorkspaceId);
      pushToast({
        variant: "success",
        title: "Git push complete",
        description: res.summary,
      });
    } catch (err) {
      pushToast({
        variant: "error",
        title: "Git push failed",
        description: formatError(err),
      });
    }
  };

  const conflicts = status?.conflicts ?? [];

  return (
    <div
      data-testid="git-sync-panel"
      className="flex flex-col gap-2.5 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-base)] p-3"
    >
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 text-xs font-semibold text-[var(--text-primary)]">
          <FolderGit2 className="h-3.5 w-3.5 text-[var(--accent)]" />
          <span>Workspace Git Sync</span>
          {activeWorkspace && (
            <span className="font-normal text-[var(--text-muted)]">
              · {activeWorkspace.name}
            </span>
          )}
        </div>
        {status?.bound ? (
          conflicts.length > 0 ? (
            <span
              data-testid="git-sync-badge"
              className="rounded border border-[var(--status-warning)] bg-[var(--status-warning-soft)] px-1.5 py-0.5 text-[0.6875rem] font-medium text-[var(--status-warning)] tabular-nums"
            >
              {conflicts.length} Conflict{conflicts.length === 1 ? "" : "s"}
            </span>
          ) : (
            <span
              data-testid="git-sync-badge"
              className="rounded border border-[var(--status-success)] bg-[var(--status-success-soft)] px-1.5 py-0.5 text-[0.6875rem] font-medium text-[var(--status-success)]"
            >
              Synced
            </span>
          )
        ) : (
          <span
            data-testid="git-sync-badge"
            className="rounded border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-1.5 py-0.5 text-[0.6875rem] text-[var(--text-secondary)]"
          >
            Not Bound
          </span>
        )}
      </div>

      {!status?.bound ? (
        <div className="flex flex-col gap-2.5">
          <p className="text-[0.6875rem] text-[var(--text-secondary)]">
            Bind this workspace to a local folder tracked by Git. RiftDB writes
            deterministic, diff-friendly JSON and query files (
            <code className="font-mono-code">.sql</code>,{" "}
            <code className="font-mono-code">.mql</code>,{" "}
            <code className="font-mono-code">.redis</code>) with zero secrets or
            execution history.
          </p>

          <div className="flex items-center gap-2">
            <Input
              aria-label="Git Sync folder path"
              value={folderInput}
              onChange={(e) => setFolderInput(e.target.value)}
              placeholder="/path/to/workspace-repo"
              className="flex-1 font-mono-code"
            />
            <Button
              type="button"
              variant="default"
              size="xs"
              disabled={busy}
              onClick={() => void handleBrowseFolder()}
            >
              <FolderOpen className="h-3.5 w-3.5" />
              <span>Browse…</span>
            </Button>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <label
                htmlFor="git-sync-initial-strategy"
                className="text-[0.6875rem] text-[var(--text-secondary)]"
              >
                If folder already has files:
              </label>
              <select
                id="git-sync-initial-strategy"
                aria-label="Initial sync strategy"
                value={strategy}
                onChange={(e) =>
                  setStrategy(e.target.value as GitSyncInitialStrategy)
                }
                className="h-7 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 text-xs text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none"
              >
                <option value="merge">Smart Merge</option>
                <option value="pull_disk">Pull from Disk</option>
                <option value="push_local">Push Local</option>
              </select>
            </div>

            <label className="flex items-center gap-2 text-[0.75rem] text-[var(--text-secondary)]">
              <Switch
                aria-label="Enable auto-sync on bind"
                checked={initialAutoSync}
                onCheckedChange={setInitialAutoSync}
              />
              <span>Auto-sync</span>
            </label>
          </div>

          <div className="flex justify-end">
            <Button
              type="button"
              variant="primary"
              size="xs"
              disabled={busy || !folderInput.trim()}
              onClick={() => void handleBind()}
            >
              <Link2 className="h-3.5 w-3.5" />
              <span>Bind Folder</span>
            </Button>
          </div>
        </div>
      ) : (
        <div className="flex flex-col gap-2.5">
          <div className="flex items-center justify-between gap-2 rounded border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 py-2">
            <div className="min-w-0 flex-1 space-y-0.5">
              <div
                data-testid="git-sync-bound-dir"
                className="truncate font-mono-code text-[0.75rem] text-[var(--text-primary)] select-all"
              >
                {status.sync_dir}
              </div>
              <div className="text-[0.6875rem] text-[var(--text-muted)] tabular-nums">
                {status.last_synced_at
                  ? `Last synced: ${new Date(status.last_synced_at).toLocaleString()}`
                  : "Pending initial sync"}
              </div>
            </div>
            <Tooltip content="Copy Sync Folder Path">
              <Button
                type="button"
                size="icon-sm"
                variant="ghost"
                aria-label="Copy sync folder path"
                onClick={() => void handleCopyBoundPath()}
              >
                {copiedPath ? (
                  <Check className="h-3.5 w-3.5 text-[var(--status-success)]" />
                ) : (
                  <Copy className="h-3.5 w-3.5" />
                )}
              </Button>
            </Tooltip>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2">
            <label className="flex items-center gap-2 text-[0.75rem] text-[var(--text-secondary)]">
              <Switch
                aria-label="Auto-sync workspace folder"
                checked={status.auto_sync}
                disabled={busy}
                onCheckedChange={(checked) =>
                  void toggleAutoSync(targetWorkspaceId, checked)
                }
              />
              <span>Auto-sync changes (2s watcher + local saves)</span>
            </label>

            <div className="flex items-center gap-1.5">
              <Button
                type="button"
                variant="default"
                size="xs"
                disabled={busy}
                onClick={() => void handleSyncNow()}
              >
                <RefreshCw
                  className={`h-3 w-3 ${busy ? "animate-spin" : ""}`}
                />
                <span>Sync Now</span>
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="xs"
                disabled={busy}
                onClick={() => void handleUnbind()}
              >
                <Unlink2 className="h-3 w-3" />
                <span>Unbind</span>
              </Button>
            </div>
          </div>

          <div className="flex items-start gap-2 rounded border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 py-1.5 text-[0.6875rem] text-[var(--text-secondary)]">
            <ShieldCheck className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--status-success)]" />
            <span>
              Zero-secret guarantee: passwords, SSH keys, passphrases, TLS keys,
              and query history never leave your local vault/SQLite.
            </span>
          </div>

          {status.last_error && (
            <div
              role="alert"
              className="flex items-start gap-2 rounded border border-[var(--status-danger)] bg-[var(--status-danger-soft)] px-2.5 py-2 text-[0.75rem] text-[var(--status-danger)]"
            >
              <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
              <span>{status.last_error}</span>
            </div>
          )}

          {conflicts.length > 0 && (
            <div
              data-testid="git-sync-conflicts"
              className="flex flex-col gap-2 rounded border border-[var(--status-warning)] bg-[var(--status-warning-soft)] p-2.5"
            >
              <div className="flex items-center gap-1.5 text-xs font-semibold text-[var(--status-warning)]">
                <AlertTriangle className="h-3.5 w-3.5" />
                <span>
                  3-Way Merge Conflicts ({conflicts.length})
                </span>
              </div>

              {conflicts.map((c) => (
                <div
                  key={`${c.entity_kind}:${c.entity_id}`}
                  data-testid={`git-sync-conflict-${c.entity_id}`}
                  className="flex flex-col gap-1.5 rounded border border-[var(--border-subtle)] bg-[var(--bg-base)] p-2"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-1.5">
                      <span className="rounded border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-1.5 py-0.5 text-[0.625rem] font-medium uppercase text-[var(--text-secondary)]">
                        {entityKindLabel(c.entity_kind)}
                      </span>
                      <span className="text-xs font-medium text-[var(--text-primary)]">
                        {c.label}
                      </span>
                      <span className="text-[0.6875rem] text-[var(--text-muted)]">
                        ({conflictReasonLabel(c.reason)})
                      </span>
                    </div>

                    <div className="flex items-center gap-1.5">
                      <Button
                        type="button"
                        size="xs"
                        variant="default"
                        disabled={busy}
                        onClick={() =>
                          void handleResolveConflict(c, "keep_local")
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
                          void handleResolveConflict(c, "take_remote")
                        }
                      >
                        Take Disk
                      </Button>
                    </div>
                  </div>

                  <div className="grid grid-cols-2 gap-2 text-[0.6875rem]">
                    <div className="rounded border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-1.5">
                      <div className="mb-0.5 font-medium text-[var(--text-muted)]">
                        Local
                      </div>
                      <pre className="truncate font-mono-code text-[var(--text-primary)]">
                        {c.local_preview ?? "(deleted)"}
                      </pre>
                    </div>
                    <div className="rounded border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-1.5">
                      <div className="mb-0.5 font-medium text-[var(--text-muted)]">
                        Disk / Git
                      </div>
                      <pre className="truncate font-mono-code text-[var(--text-primary)]">
                        {c.remote_preview ?? "(deleted)"}
                      </pre>
                    </div>
                  </div>
                </div>
              ))}
            </div>
          )}

          {/* Optional Git CLI Helper */}
          <div className="flex flex-col gap-2 rounded border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 text-[0.75rem] font-medium text-[var(--text-primary)]">
                <GitBranch className="h-3.5 w-3.5 text-[var(--accent)]" />
                <span>Git CLI</span>
                {repoStatus?.is_git_repo && (
                  <span className="rounded border border-[var(--border-subtle)] bg-[var(--bg-base)] px-1.5 py-0.5 font-mono-code text-[0.6875rem] text-[var(--text-secondary)] tabular-nums">
                    {repoStatus.branch ?? "HEAD"}
                    {repoStatus.has_remote
                      ? ` · ↑${repoStatus.ahead} ↓${repoStatus.behind}`
                      : ""}
                    {repoStatus.dirty_files.length > 0
                      ? ` · ${repoStatus.dirty_files.length} changed`
                      : " · clean"}
                  </span>
                )}
              </div>

              <div className="flex items-center gap-1.5">
                <Tooltip content="Refresh Git Status">
                  <Button
                    type="button"
                    size="xs"
                    variant="ghost"
                    disabled={busy}
                    aria-label="Refresh Git status"
                    onClick={() => void refreshRepoStatus(targetWorkspaceId)}
                  >
                    <RefreshCw className="h-3 w-3" />
                  </Button>
                </Tooltip>

                {repoStatus && !repoStatus.is_git_repo && repoStatus.git_available && (
                  <Button
                    type="button"
                    size="xs"
                    variant="default"
                    disabled={busy}
                    onClick={() => void initGitRepo(targetWorkspaceId)}
                  >
                    <span>Init Git Repo</span>
                  </Button>
                )}

                {repoStatus?.is_git_repo && (
                  <>
                    <Button
                      type="button"
                      size="xs"
                      variant="default"
                      disabled={busy || !repoStatus.has_remote}
                      onClick={() => void handlePull()}
                    >
                      <ArrowDownToLine className="h-3 w-3" />
                      <span>Pull</span>
                    </Button>
                    <Button
                      type="button"
                      size="xs"
                      variant="default"
                      disabled={busy || !repoStatus.has_remote}
                      onClick={() => void handlePush()}
                    >
                      <ArrowUpFromLine className="h-3 w-3" />
                      <span>Push</span>
                    </Button>
                  </>
                )}
              </div>
            </div>

            {repoStatus?.is_git_repo && (
              <div className="flex items-center gap-2">
                <Input
                  aria-label="Git commit message"
                  value={commitMessage}
                  onChange={(e) => setCommitMessage(e.target.value)}
                  placeholder="chore: update workspace connections & queries"
                  className="flex-1"
                />
                <Button
                  type="button"
                  size="xs"
                  variant="primary"
                  disabled={busy || !commitMessage.trim()}
                  onClick={() => void handleCommit()}
                >
                  <GitCommitHorizontal className="h-3 w-3" />
                  <span>Commit</span>
                </Button>
              </div>
            )}

            {repoStatus && !repoStatus.git_available && (
              <span className="text-[0.6875rem] text-[var(--text-muted)]">
                Git CLI not found on PATH. You can still sync files using an
                external Git client.
              </span>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
