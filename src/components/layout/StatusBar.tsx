import { GitBranch, Lock, Shield } from "lucide-react";
import { ENGINE_META, EnvBadge } from "@/components/ui/Badges";
import { Tooltip } from "@/components/ui/Tooltip";
import {
  useGitSyncStore,
  useSettingsStore,
  useStagingStore,
  useTabsStore,
  useWorkspaceStore,
} from "@/stores";

export interface StatusBarProps {
  onOpenGitSync?: () => void;
  onOpenRemoteUpdates?: () => void;
}

export function StatusBar({
  onOpenGitSync,
  onOpenRemoteUpdates,
}: StatusBarProps = {}) {
  const tabs = useTabsStore((s) => s.tabs);
  const activeTabId = useTabsStore((s) => s.activeTabId);
  const connections = useWorkspaceStore((s) => s.connections);
  const activeWorkspaceId = useWorkspaceStore((s) => s.activeWorkspaceId);
  const syncStatus = useGitSyncStore((s) =>
    activeWorkspaceId ? s.statusByWorkspace[activeWorkspaceId] : undefined,
  );
  const uiFontSize = useSettingsStore((s) => s.uiFontSize);
  const codeFontSize = useSettingsStore((s) => s.codeFontSize);

  const activeTab = tabs.find((t) => t.id === activeTabId) ?? null;
  const conn =
    connections.find((c) => c.id === activeTab?.connectionId) ?? null;
  const conflictCount = syncStatus?.conflicts.length ?? 0;
  const behindCount =
    syncStatus?.remote_update?.behind ?? syncStatus?.git.behind ?? 0;

  return (
    <footer className="flex h-6 shrink-0 items-center justify-between border-t border-[var(--border-subtle)] bg-[var(--bg-base)] px-3 text-[0.6875rem] text-[var(--text-secondary)] select-none">
      <div className="flex items-center gap-2.5">
        {conn ? (
          <>
            <span
              className="font-mono font-medium"
              style={{ color: ENGINE_META[conn.engine].colorVar }}
            >
              {ENGINE_META[conn.engine].label}
            </span>
            <span className="text-[var(--text-primary)]">{conn.name}</span>
            <EnvBadge environment={conn.environment} />
            {(conn.tls.mode !== "disable" || conn.ssh.enabled) && (
              <span className="inline-flex items-center gap-1 text-[var(--text-muted)]">
                <Shield className="h-3 w-3 text-[var(--status-success)]" />
                {conn.ssh.enabled ? "SSH+TLS" : "TLS"}
              </span>
            )}
            <span className="inline-flex items-center gap-1 text-[var(--text-muted)]">
              <Lock className="h-2.5 w-2.5" />
              {conn.read_only ? "Read-Only" : "Read/Write"}
            </span>
          </>
        ) : (
          <span className="text-[var(--text-muted)]">Ready</span>
        )}
      </div>

      <div className="tabular-nums flex items-center gap-3 font-mono text-[var(--text-muted)]">
        {syncStatus?.enabled && (
          <div className="flex items-center gap-1">
            <Tooltip
              content={
                syncStatus.is_pushing
                  ? "Pushing changes to Git remote…"
                  : syncStatus.last_error
                    ? `Git Sync Error: ${syncStatus.last_error}`
                    : conflictCount > 0
                      ? `${conflictCount} sync conflict(s) require resolution`
                      : `Git Sync Active: ${syncStatus.sync_dir ?? ""}`
              }
            >
              <button
                type="button"
                data-testid="statusbar-git-sync"
                aria-label="Open Git Sync Settings"
                onClick={() => onOpenGitSync?.()}
                className="inline-flex items-center gap-1.5 rounded px-1.5 py-0.5 text-[0.6875rem] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] cursor-pointer"
              >
                <span
                  className={`h-1.5 w-1.5 shrink-0 rounded-full ${
                    syncStatus.is_pushing
                      ? "animate-pulse bg-[var(--status-info)]"
                      : syncStatus.last_error
                        ? "bg-[var(--status-danger)]"
                        : conflictCount > 0
                          ? "bg-[var(--status-warning)]"
                          : "bg-[var(--status-success)]"
                  }`}
                />
                <GitBranch className="h-3 w-3 shrink-0 text-[var(--accent)]" />
                <span className="max-w-[7rem] truncate">
                  {syncStatus.is_pushing
                    ? "Pushing…"
                    : conflictCount > 0
                      ? `Git Sync (${conflictCount} conflict${conflictCount === 1 ? "" : "s"})`
                      : syncStatus.git.branch || syncStatus.branch || "Synced"}
                </span>
              </button>
            </Tooltip>

            {behindCount > 0 && (
              <Tooltip
                content={`${behindCount} incoming commit(s) on remote — click to review & pull`}
              >
                <button
                  type="button"
                  data-testid="statusbar-git-behind"
                  aria-label="Review remote Git updates"
                  onClick={() => (onOpenRemoteUpdates ?? onOpenGitSync)?.()}
                  className="inline-flex h-4 cursor-pointer items-center rounded border border-[var(--status-info)] bg-[var(--status-info-soft)] px-1 font-mono-code text-[0.6875rem] font-semibold text-[var(--status-info)] tabular-nums"
                >
                  ↓{behindCount}
                </button>
              </Tooltip>
            )}
          </div>
        )}
        {activeTab && activeTab.stagedCount > 0 && (
          <button
            type="button"
            onClick={() => useStagingStore.getState().setDrawerOpen(true)}
            className="rounded px-1 text-[var(--status-warning)] hover:bg-[var(--status-warning-soft)] cursor-pointer"
          >
            {activeTab.stagedCount} staged
          </button>
        )}
        <span>
          UI {uiFontSize}px · Code {codeFontSize}px
        </span>
      </div>
    </footer>
  );
}
