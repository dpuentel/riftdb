import { AlertTriangle, GitBranch, Lock, Shield } from "lucide-react";
import { ENGINE_META, EnvBadge } from "@/components/ui/Badges";
import {
  useGitSyncStore,
  useSettingsStore,
  useStagingStore,
  useTabsStore,
  useWorkspaceStore,
} from "@/stores";

export interface StatusBarProps {
  onOpenGitSync?: () => void;
}

export function StatusBar({ onOpenGitSync }: StatusBarProps = {}) {
  const tabs = useTabsStore((s) => s.tabs);
  const activeTabId = useTabsStore((s) => s.activeTabId);
  const connections = useWorkspaceStore((s) => s.connections);
  const activeWorkspaceId = useWorkspaceStore((s) => s.activeWorkspaceId);
  const syncStatus = useGitSyncStore((s) =>
    activeWorkspaceId ? s.statusByWorkspace[activeWorkspaceId] : undefined,
  );
  const repoStatus = useGitSyncStore((s) =>
    activeWorkspaceId ? s.repoStatusByWorkspace[activeWorkspaceId] : undefined,
  );
  const uiFontSize = useSettingsStore((s) => s.uiFontSize);
  const codeFontSize = useSettingsStore((s) => s.codeFontSize);

  const activeTab = tabs.find((t) => t.id === activeTabId) ?? null;
  const conn =
    connections.find((c) => c.id === activeTab?.connectionId) ?? null;
  const conflictCount = syncStatus?.conflicts.length ?? 0;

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
        {syncStatus?.bound && (
          <button
            type="button"
            data-testid="statusbar-git-sync"
            onClick={() => onOpenGitSync?.()}
            className={`inline-flex items-center gap-1 rounded px-1.5 cursor-pointer ${
              conflictCount > 0
                ? "text-[var(--status-warning)] hover:bg-[var(--status-warning-soft)]"
                : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
            }`}
          >
            {conflictCount > 0 ? (
              <AlertTriangle className="h-3 w-3" />
            ) : (
              <GitBranch className="h-3 w-3 text-[var(--accent)]" />
            )}
            <span>
              {conflictCount > 0
                ? `Git Sync (${conflictCount} conflict${conflictCount === 1 ? "" : "s"})`
                : repoStatus?.branch
                  ? `Git: ${repoStatus.branch}`
                  : "Git Synced"}
            </span>
          </button>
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
