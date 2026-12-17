import * as DropdownMenu from "@radix-ui/react-dropdown-menu";
import {
  Activity,
  AlertTriangle,
  Check,
  Copy,
  Database,
  Download,
  EyeOff,
  Filter,
  Lock,
  Pause,
  Play,
  RefreshCw,
  RotateCcw,
  Search,
  Server,
  Shield,
  Square,
  Terminal,
  X,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { DestructiveGuardModal } from "@/components/modals";
import { EngineBadge, EnvBadge } from "@/components/ui/Badges";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Input";
import { Tooltip } from "@/components/ui/Tooltip";
import { copyTextToClipboard } from "@/lib/formatters";
import {
  collectMonitorSnapshot,
  probeConnectionsHealth,
  RiftIpcError,
  terminateMonitorActivity,
} from "@/lib/tauri";
import {
  getSystemDatabasesForEngine,
  useMonitorStore,
  useTabsStore,
  useToastStore,
  useWorkspaceStore,
} from "@/stores";
import type {
  ConnectionHealthProbe,
  ConnectionProfile,
  MonitorActivityEntry,
  MonitorSnapshot,
  MonitorTerminateMode,
} from "@/types";
import { Sparkline } from "./Sparkline";

const OVERVIEW_TARGET = "__overview__";
const MAX_HISTORY_SAMPLES = 60;
const EMPTY_EXCLUDED_DBS: string[] = [];

const REFRESH_OPTIONS = [
  { label: "Manual", value: 0 },
  { label: "2s", value: 2000 },
  { label: "5s", value: 5000 },
  { label: "10s", value: 10000 },
  { label: "30s", value: 30000 },
] as const;

interface HistoryPoint {
  connections: number;
  opsPerSec: number;
  cacheOrMem: number;
  latencyMs: number;
}

export interface DatabaseMonitorViewProps {
  initialConnectionId?: string | null;
}

function formatBytes(bytes: number | null | undefined): string {
  if (bytes == null || !Number.isFinite(bytes)) return "—";
  if (bytes < 1024) return `${bytes} B`;
  const units = ["KB", "MB", "GB", "TB"];
  let value = bytes / 1024;
  let unitIdx = 0;
  while (value >= 1024 && unitIdx < units.length - 1) {
    value /= 1024;
    unitIdx += 1;
  }
  return `${value >= 10 ? value.toFixed(1) : value.toFixed(2)} ${units[unitIdx]}`;
}

function formatUptime(seconds: number | null | undefined): string {
  if (seconds == null || !Number.isFinite(seconds)) return "—";
  const d = Math.floor(seconds / 86_400);
  const h = Math.floor((seconds % 86_400) / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  if (d > 0) return `${d}d ${h}h`;
  if (h > 0) return `${h}h ${m}m`;
  if (m > 0) return `${m}m`;
  return `${seconds}s`;
}

function formatDurationMs(ms: number | null | undefined): string {
  if (ms == null || !Number.isFinite(ms)) return "—";
  if (ms < 1000) return `${ms} ms`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)} s`;
  return `${(ms / 60_000).toFixed(1)} m`;
}

function statusPillClasses(status: "online" | "degraded" | "offline"): string {
  switch (status) {
    case "online":
      return "border-[var(--status-success)] bg-[var(--status-success-soft)] text-[var(--status-success)]";
    case "degraded":
      return "border-[var(--status-warning)] bg-[var(--status-warning-soft)] text-[var(--status-warning)]";
    case "offline":
      return "border-[var(--status-danger)] bg-[var(--status-danger-soft)] text-[var(--status-danger)]";
  }
}

export function DatabaseMonitorView({
  initialConnectionId = null,
}: DatabaseMonitorViewProps) {
  const connections = useWorkspaceStore((s) => s.connections);
  const openNewQueryTab = useTabsStore((s) => s.openNewQueryTab);
  const updateTabQuery = useTabsStore((s) => s.updateTabQuery);
  const openMonitorTab = useTabsStore((s) => s.openMonitorTab);
  const pushToast = useToastStore((s) => s.pushToast);

  const excludedConnectionIds = useMonitorStore((s) => s.excludedConnectionIds);
  const excludedDatabasesByConnection = useMonitorStore(
    (s) => s.excludedDatabasesByConnection,
  );
  const refreshIntervalMs = useMonitorStore((s) => s.refreshIntervalMs);
  const setRefreshIntervalMs = useMonitorStore((s) => s.setRefreshIntervalMs);
  const toggleConnectionIncluded = useMonitorStore(
    (s) => s.toggleConnectionIncluded,
  );
  const includeAllConnections = useMonitorStore(
    (s) => s.includeAllConnections,
  );
  const toggleDatabaseIncluded = useMonitorStore(
    (s) => s.toggleDatabaseIncluded,
  );
  const excludeSystemDatabases = useMonitorStore(
    (s) => s.excludeSystemDatabases,
  );
  const includeAllDatabases = useMonitorStore((s) => s.includeAllDatabases);

  const [selectedTarget, setSelectedTarget] = useState<string>(
    initialConnectionId ?? OVERVIEW_TARGET,
  );
  const [paused, setPaused] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [snapshot, setSnapshot] = useState<MonitorSnapshot | null>(null);
  const [probes, setProbes] = useState<ConnectionHealthProbe[]>([]);
  const [history, setHistory] = useState<HistoryPoint[]>([]);
  const [activityFilter, setActivityFilter] = useState("");
  const [activeOnly, setActiveOnly] = useState(false);
  const [filterSearch, setFilterSearch] = useState("");
  const [pendingConfirm, setPendingConfirm] = useState<{
    connection: ConnectionProfile;
    activity: MonitorActivityEntry;
    mode: MonitorTerminateMode;
    statementHash: string;
    reason: string;
  } | null>(null);
  const [terminatingId, setTerminatingId] = useState<string | null>(null);

  const prevSampleRef = useRef<{
    connId: string;
    totalCmds: number;
    collectedAtMs: number;
  } | null>(null);

  const activeConnection = useMemo(
    () =>
      selectedTarget !== OVERVIEW_TARGET
        ? (connections.find((c) => c.id === selectedTarget) ?? null)
        : null,
    [connections, selectedTarget],
  );

  const isOverview = selectedTarget === OVERVIEW_TARGET || !activeConnection;
  const activeConnId = activeConnection?.id ?? null;

  const excludedDbsForConn = useMemo(
    () =>
      activeConnId
        ? (excludedDatabasesByConnection[activeConnId] ?? EMPTY_EXCLUDED_DBS)
        : EMPTY_EXCLUDED_DBS,
    [activeConnId, excludedDatabasesByConnection],
  );

  const includedConnections = useMemo(
    () =>
      connections.filter((c) => !excludedConnectionIds.includes(c.id)),
    [connections, excludedConnectionIds],
  );

  const excludedConnections = useMemo(
    () =>
      connections.filter((c) => excludedConnectionIds.includes(c.id)),
    [connections, excludedConnectionIds],
  );

  useEffect(() => {
    setHistory([]);
    setSnapshot(null);
    setError(null);
    prevSampleRef.current = null;
  }, [selectedTarget]);

  const runRefresh = useCallback(async () => {
    if (isOverview) {
      if (includedConnections.length === 0) {
        setProbes([]);
        setError(null);
        return;
      }
      setLoading(true);
      try {
        const res = await probeConnectionsHealth(
          includedConnections.map((c) => c.id),
        );
        setProbes(res);
        setError(null);
      } catch (err) {
        setError(
          err instanceof RiftIpcError
            ? err.payload.message
            : err instanceof Error
              ? err.message
              : String(err),
        );
      } finally {
        setLoading(false);
      }
      return;
    }

    if (!activeConnId) return;
    setLoading(true);
    try {
      const next = await collectMonitorSnapshot({
        connection_id: activeConnId,
        excluded_databases: excludedDbsForConn,
      });
      setSnapshot(next);
      setError(null);

      const nowMs = Date.now();
      let opsPerSec = next.throughput.instantaneous_ops_per_sec ?? 0;
      if (
        next.throughput.instantaneous_ops_per_sec == null &&
        next.throughput.total_commands_or_queries != null
      ) {
        const prev = prevSampleRef.current;
        if (prev && prev.connId === activeConnId) {
          const dtSecs = Math.max(0.25, (nowMs - prev.collectedAtMs) / 1000);
          const delta = Math.max(
            0,
            next.throughput.total_commands_or_queries - prev.totalCmds,
          );
          opsPerSec = Math.round((delta / dtSecs) * 10) / 10;
        }
        prevSampleRef.current = {
          connId: activeConnId,
          totalCmds: next.throughput.total_commands_or_queries,
          collectedAtMs: nowMs,
        };
      }

      const cacheOrMem =
        next.memory.cache_hit_ratio ??
        (next.memory.used_bytes && next.memory.max_bytes
          ? Math.round((next.memory.used_bytes / next.memory.max_bytes) * 1000) /
            10
          : (next.memory.used_bytes ?? 0) / (1024 * 1024));

      setHistory((prev) =>
        [
          ...prev,
          {
            connections: next.connections.total,
            opsPerSec,
            cacheOrMem,
            latencyMs: next.latency_ms,
          },
        ].slice(-MAX_HISTORY_SAMPLES),
      );
    } catch (err) {
      setError(
        err instanceof RiftIpcError
          ? err.payload.message
          : err instanceof Error
            ? err.message
            : String(err),
      );
    } finally {
      setLoading(false);
    }
  }, [
    isOverview,
    includedConnections,
    activeConnId,
    excludedDbsForConn,
  ]);

  useEffect(() => {
    void runRefresh();
  }, [runRefresh]);

  useEffect(() => {
    if (paused || refreshIntervalMs <= 0) return;
    const timer = window.setInterval(() => {
      if (
        typeof document !== "undefined" &&
        document.visibilityState !== "visible"
      ) {
        return;
      }
      void runRefresh();
    }, refreshIntervalMs);
    return () => window.clearInterval(timer);
  }, [paused, refreshIntervalMs, runRefresh]);

  const handleTerminateActivity = async (
    activity: MonitorActivityEntry,
    mode: MonitorTerminateMode,
    confirmedHash: string | null = null,
  ) => {
    if (!activeConnection) return;
    setTerminatingId(activity.id);
    try {
      const res = await terminateMonitorActivity({
        connection_id: activeConnection.id,
        activity_id: activity.id,
        mode,
        confirmed_destructive_hash: confirmedHash,
      });
      setPendingConfirm(null);
      pushToast({
        variant: res.succeeded ? "success" : "warning",
        title: res.succeeded
          ? mode === "cancel"
            ? "Activity cancelled"
            : "Session terminated"
          : "Signal not applied",
        description: res.message,
      });
      void runRefresh();
    } catch (err) {
      if (
        err instanceof RiftIpcError &&
        err.payload.code === "DESTRUCTIVE_CONFIRMATION_REQUIRED" &&
        err.payload.statement_hash
      ) {
        setPendingConfirm({
          connection: activeConnection,
          activity,
          mode,
          statementHash: err.payload.statement_hash,
          reason: err.payload.message,
        });
        return;
      }
      pushToast({
        variant: "error",
        title: "Monitor action failed",
        description:
          err instanceof RiftIpcError
            ? err.payload.message
            : err instanceof Error
              ? err.message
              : String(err),
      });
    } finally {
      setTerminatingId(null);
    }
  };

  const handleExportJson = async () => {
    const payload = isOverview
      ? JSON.stringify({ checked_at: new Date().toISOString(), probes }, null, 2)
      : JSON.stringify(snapshot, null, 2);
    if (!payload || payload === "null") return;
    const ok = await copyTextToClipboard(payload);
    pushToast({
      variant: ok ? "success" : "info",
      title: ok ? "Monitor snapshot copied as JSON" : "Snapshot prepared",
      description: `${payload.length.toLocaleString()} bytes`,
    });
  };

  const filteredActivities = useMemo(() => {
    const rows = snapshot?.activities ?? [];
    const q = activityFilter.trim().toLowerCase();
    return rows.filter((act) => {
      if (activeOnly && act.state.toLowerCase().startsWith("idle")) {
        return false;
      }
      if (!q) return true;
      return (
        act.id.toLowerCase().includes(q) ||
        (act.user?.toLowerCase().includes(q) ?? false) ||
        (act.database?.toLowerCase().includes(q) ?? false) ||
        act.command.toLowerCase().includes(q) ||
        act.state.toLowerCase().includes(q)
      );
    });
  }, [snapshot?.activities, activityFilter, activeOnly]);

  const availableDbs = useMemo(
    () => snapshot?.available_databases ?? [],
    [snapshot?.available_databases],
  );
  const includedDbCount = useMemo(() => {
    const excludedLower = new Set(
      excludedDbsForConn.map((d) => d.toLowerCase()),
    );
    return availableDbs.filter((d) => !excludedLower.has(d.toLowerCase()))
      .length;
  }, [availableDbs, excludedDbsForConn]);

  const systemDbsCount = activeConnection
    ? getSystemDatabasesForEngine(activeConnection.engine).length
    : 0;

  const latestOpsPerSec =
    history.length > 0 ? history[history.length - 1]!.opsPerSec : 0;

  const probeById = useMemo(
    () => new Map(probes.map((p) => [p.connection_id, p])),
    [probes],
  );

  return (
    <section
      aria-label="Database Monitor"
      data-testid="database-monitor-view"
      className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-[var(--bg-surface)]"
    >
      {/* Toolbar */}
      <div className="flex min-h-10 shrink-0 flex-wrap items-center justify-between gap-2 border-b border-[var(--border-subtle)] bg-[var(--bg-base)] px-3 py-1.5">
        <div className="flex flex-wrap items-center gap-2">
          <div className="flex items-center gap-1.5">
            <Activity className="h-3.5 w-3.5 text-[var(--accent)]" />
            <span className="text-xs font-semibold text-[var(--text-primary)]">
              Monitor
            </span>
          </div>

          <select
            aria-label="Monitor target connection"
            data-testid="monitor-target-select"
            value={isOverview ? OVERVIEW_TARGET : activeConnection.id}
            onChange={(e) => setSelectedTarget(e.target.value)}
            className="h-7 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 text-xs text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none"
          >
            <option value={OVERVIEW_TARGET}>
              Workspace Overview ({includedConnections.length}/
              {connections.length})
            </option>
            {connections.map((conn) => (
              <option key={conn.id} value={conn.id}>
                {conn.name} ({conn.engine.toUpperCase()})
              </option>
            ))}
          </select>

          {/* Include / Exclude Filter Popover */}
          {isOverview ? (
            <DropdownMenu.Root
              onOpenChange={(open) => {
                if (!open) setFilterSearch("");
              }}
            >
              <DropdownMenu.Trigger asChild>
                <Button
                  variant="default"
                  size="xs"
                  data-testid="monitor-connections-filter-btn"
                >
                  <Filter className="h-3 w-3 text-[var(--accent)]" />
                  Connections ({includedConnections.length}/{connections.length})
                </Button>
              </DropdownMenu.Trigger>
              <DropdownMenu.Portal>
                <DropdownMenu.Content
                  align="start"
                  sideOffset={4}
                  className="z-50 w-72 rounded-[var(--radius-md)] border border-[var(--border-strong)] bg-[var(--bg-elevated)] p-2 text-xs text-[var(--text-primary)] shadow-xl"
                >
                  <div className="mb-1.5 flex items-center justify-between">
                    <span className="text-[0.6875rem] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                      Included Connections
                    </span>
                    <button
                      type="button"
                      onClick={() => void includeAllConnections()}
                      className="text-[0.6875rem] text-[var(--accent)] hover:underline cursor-pointer"
                    >
                      Include All
                    </button>
                  </div>
                  <div className="relative mb-1.5">
                    <Search className="pointer-events-none absolute top-1.5 left-2 h-3 w-3 text-[var(--text-muted)]" />
                    <input
                      aria-label="Filter connections"
                      value={filterSearch}
                      onChange={(e) => setFilterSearch(e.target.value)}
                      onKeyDown={(e) => e.stopPropagation()}
                      placeholder="Filter connections..."
                      className="h-6 w-full rounded border border-[var(--border-subtle)] bg-[var(--bg-surface)] pr-2 pl-6 text-xs text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none"
                    />
                  </div>
                  <div className="max-h-56 space-y-0.5 overflow-y-auto rift-scroll">
                    {connections
                      .filter((c) =>
                        c.name
                          .toLowerCase()
                          .includes(filterSearch.trim().toLowerCase()),
                      )
                      .map((conn) => {
                        const included = !excludedConnectionIds.includes(
                          conn.id,
                        );
                        return (
                          <DropdownMenu.CheckboxItem
                            key={conn.id}
                            checked={included}
                            onSelect={(e) => e.preventDefault()}
                            onCheckedChange={() =>
                              void toggleConnectionIncluded(conn.id)
                            }
                            className="flex h-7 cursor-pointer items-center justify-between gap-2 rounded-[var(--radius-sm)] px-2 outline-none data-[highlighted]:bg-[var(--bg-surface)]"
                          >
                            <span className="flex min-w-0 items-center gap-1.5">
                              <span
                                className={`inline-flex h-3.5 w-3.5 shrink-0 items-center justify-center rounded border ${
                                  included
                                    ? "border-[var(--accent)] bg-[var(--accent)] text-[var(--accent-fg)]"
                                    : "border-[var(--border-strong)] bg-[var(--bg-base)]"
                                }`}
                              >
                                {included && <Check className="h-2.5 w-2.5" />}
                              </span>
                              <span className="truncate">{conn.name}</span>
                            </span>
                            <EngineBadge engine={conn.engine} />
                          </DropdownMenu.CheckboxItem>
                        );
                      })}
                  </div>
                </DropdownMenu.Content>
              </DropdownMenu.Portal>
            </DropdownMenu.Root>
          ) : (
            <DropdownMenu.Root
              onOpenChange={(open) => {
                if (!open) setFilterSearch("");
              }}
            >
              <DropdownMenu.Trigger asChild>
                <Button
                  variant="default"
                  size="xs"
                  data-testid="monitor-databases-filter-btn"
                >
                  <Database className="h-3 w-3 text-[var(--accent)]" />
                  Databases ({includedDbCount}/{availableDbs.length})
                </Button>
              </DropdownMenu.Trigger>
              <DropdownMenu.Portal>
                <DropdownMenu.Content
                  align="start"
                  sideOffset={4}
                  className="z-50 w-72 rounded-[var(--radius-md)] border border-[var(--border-strong)] bg-[var(--bg-elevated)] p-2 text-xs text-[var(--text-primary)] shadow-xl"
                >
                  <div className="mb-1.5 flex items-center justify-between gap-2">
                    <span className="text-[0.6875rem] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                      Databases Filter
                    </span>
                    <div className="flex items-center gap-2">
                      {systemDbsCount > 0 && activeConnection && (
                        <button
                          type="button"
                          data-testid="monitor-hide-system-dbs-btn"
                          onClick={() =>
                            void excludeSystemDatabases(
                              activeConnection.id,
                              activeConnection.engine,
                              availableDbs,
                            )
                          }
                          className="text-[0.6875rem] text-[var(--text-secondary)] hover:text-[var(--accent)] cursor-pointer"
                        >
                          Hide System DBs
                        </button>
                      )}
                      {activeConnection && (
                        <button
                          type="button"
                          data-testid="monitor-include-all-dbs-btn"
                          onClick={() =>
                            void includeAllDatabases(activeConnection.id)
                          }
                          className="text-[0.6875rem] text-[var(--accent)] hover:underline cursor-pointer"
                        >
                          Include All
                        </button>
                      )}
                    </div>
                  </div>
                  <div className="relative mb-1.5">
                    <Search className="pointer-events-none absolute top-1.5 left-2 h-3 w-3 text-[var(--text-muted)]" />
                    <input
                      aria-label="Filter databases"
                      value={filterSearch}
                      onChange={(e) => setFilterSearch(e.target.value)}
                      onKeyDown={(e) => e.stopPropagation()}
                      placeholder="Filter databases..."
                      className="h-6 w-full rounded border border-[var(--border-subtle)] bg-[var(--bg-surface)] pr-2 pl-6 font-mono text-xs text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none"
                    />
                  </div>
                  <div className="max-h-56 space-y-0.5 overflow-y-auto rift-scroll">
                    {availableDbs.length === 0 ? (
                      <div className="px-2 py-2 text-[var(--text-muted)]">
                        No databases reported yet.
                      </div>
                    ) : (
                      availableDbs
                        .filter((dbName) =>
                          dbName
                            .toLowerCase()
                            .includes(filterSearch.trim().toLowerCase()),
                        )
                        .map((dbName) => {
                          const isExcluded = excludedDbsForConn.some(
                            (e) => e.toLowerCase() === dbName.toLowerCase(),
                          );
                          const included = !isExcluded;
                          return (
                            <DropdownMenu.CheckboxItem
                              key={dbName}
                              checked={included}
                              onSelect={(e) => e.preventDefault()}
                              onCheckedChange={() =>
                                activeConnection &&
                                void toggleDatabaseIncluded(
                                  activeConnection.id,
                                  dbName,
                                )
                              }
                              className="flex h-7 cursor-pointer items-center gap-2 rounded-[var(--radius-sm)] px-2 font-mono outline-none data-[highlighted]:bg-[var(--bg-surface)]"
                            >
                              <span
                                className={`inline-flex h-3.5 w-3.5 shrink-0 items-center justify-center rounded border ${
                                  included
                                    ? "border-[var(--accent)] bg-[var(--accent)] text-[var(--accent-fg)]"
                                    : "border-[var(--border-strong)] bg-[var(--bg-base)]"
                                }`}
                              >
                                {included && <Check className="h-2.5 w-2.5" />}
                              </span>
                              <span className="truncate">{dbName}</span>
                            </DropdownMenu.CheckboxItem>
                          );
                        })
                    )}
                  </div>
                </DropdownMenu.Content>
              </DropdownMenu.Portal>
            </DropdownMenu.Root>
          )}
        </div>

        {/* Right polling controls */}
        <div className="flex items-center gap-1.5">
          <label className="flex items-center gap-1.5 text-[0.6875rem] text-[var(--text-secondary)]">
            <span>Interval</span>
            <select
              aria-label="Monitor refresh interval"
              value={refreshIntervalMs}
              onChange={(e) =>
                void setRefreshIntervalMs(Number(e.target.value))
              }
              className="h-7 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-1.5 font-mono text-xs text-[var(--text-primary)]"
            >
              {REFRESH_OPTIONS.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </select>
          </label>

          <Tooltip content={paused ? "Resume auto-refresh" : "Pause auto-refresh"}>
            <Button
              variant={paused ? "primary" : "ghost"}
              size="xs"
              aria-label={paused ? "Resume monitor" : "Pause monitor"}
              onClick={() => setPaused((p) => !p)}
            >
              {paused ? (
                <Play className="h-3 w-3" />
              ) : (
                <Pause className="h-3 w-3" />
              )}
              {paused ? "Paused" : "Live"}
            </Button>
          </Tooltip>

          <Button
            variant="ghost"
            size="xs"
            disabled={loading}
            onClick={() => void runRefresh()}
            aria-label="Refresh monitor"
          >
            <RefreshCw
              className={`h-3 w-3 ${loading ? "animate-spin" : ""}`}
            />
            Refresh
          </Button>

          <Tooltip content="Copy snapshot JSON to clipboard">
            <Button
              variant="ghost"
              size="xs"
              onClick={() => void handleExportJson()}
              aria-label="Export monitor JSON"
            >
              <Download className="h-3 w-3" />
              JSON
            </Button>
          </Tooltip>
        </div>
      </div>

      {/* Main Content */}
      <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-4 rift-scroll">
        {error && (
          <div
            data-testid="monitor-error-banner"
            className="rounded-[var(--radius-md)] border border-[var(--status-danger)] bg-[var(--status-danger-soft)] p-3 font-mono text-xs text-[var(--status-danger)]"
          >
            {error}
          </div>
        )}

        {isOverview ? (
          <>
            {/* Excluded connections bar */}
            {excludedConnections.length > 0 && (
              <div
                data-testid="monitor-excluded-connections-bar"
                className="flex flex-wrap items-center gap-1.5 rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-base)] px-3 py-2 text-xs"
              >
                <span className="text-[0.6875rem] font-medium text-[var(--text-muted)]">
                  Excluded connections ({excludedConnections.length}):
                </span>
                {excludedConnections.map((conn) => (
                  <button
                    key={conn.id}
                    type="button"
                    onClick={() => void toggleConnectionIncluded(conn.id)}
                    className="inline-flex items-center gap-1 rounded border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-0.5 text-[0.6875rem] text-[var(--text-secondary)] hover:border-[var(--accent)] hover:text-[var(--text-primary)] cursor-pointer"
                  >
                    <span>{conn.name}</span>
                    <RotateCcw className="h-2.5 w-2.5 text-[var(--accent)]" />
                  </button>
                ))}
                <button
                  type="button"
                  onClick={() => void includeAllConnections()}
                  className="ml-auto text-[0.6875rem] text-[var(--accent)] hover:underline cursor-pointer"
                >
                  Restore all
                </button>
              </div>
            )}

            {includedConnections.length === 0 ? (
              <div className="flex flex-col items-center justify-center rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-base)] p-8 text-center text-xs text-[var(--text-muted)]">
                <Server className="mb-2 h-6 w-6 opacity-50" />
                <p>All connections are currently excluded from Workspace Overview.</p>
                {connections.length > 0 && (
                  <Button
                    variant="default"
                    size="xs"
                    className="mt-3"
                    onClick={() => void includeAllConnections()}
                  >
                    Include All Connections
                  </Button>
                )}
              </div>
            ) : (
              <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3">
                {includedConnections.map((conn) => {
                  const probe = probeById.get(conn.id);
                  const status = probe?.status ?? "online";
                  return (
                    <div
                      key={conn.id}
                      data-testid={`monitor-overview-card-${conn.id}`}
                      className="flex flex-col justify-between gap-3 rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-base)] p-3"
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <div className="flex items-center gap-1.5">
                            <EngineBadge engine={conn.engine} />
                            <span className="truncate text-xs font-semibold text-[var(--text-primary)]">
                              {conn.name}
                            </span>
                            <EnvBadge environment={conn.environment} />
                          </div>
                          <div className="mt-1 truncate font-mono text-[0.6875rem] text-[var(--text-muted)]">
                            {conn.host}:{conn.port}
                            {conn.database_name ? ` / ${conn.database_name}` : ""}
                          </div>
                        </div>

                        {probe ? (
                          <span
                            className={`shrink-0 rounded border px-1.5 py-0.5 text-[0.625rem] font-medium uppercase ${statusPillClasses(status)}`}
                          >
                            {status}
                          </span>
                        ) : (
                          <span className="shrink-0 rounded border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-1.5 py-0.5 text-[0.625rem] text-[var(--text-muted)]">
                            Probing…
                          </span>
                        )}
                      </div>

                      <div className="flex items-center justify-between text-[0.6875rem] text-[var(--text-secondary)]">
                        <span className="truncate font-mono">
                          {probe?.server_version ??
                            probe?.error ??
                            "Waiting for probe…"}
                        </span>
                        {probe?.latency_ms != null && (
                          <span className="tabular-nums shrink-0 font-mono text-[var(--accent)]">
                            {probe.latency_ms} ms
                          </span>
                        )}
                      </div>

                      <div className="flex items-center justify-between border-t border-[var(--border-subtle)] pt-2">
                        <Button
                          variant="ghost"
                          size="xs"
                          aria-label={`Exclude ${conn.name} from overview`}
                          onClick={() => void toggleConnectionIncluded(conn.id)}
                        >
                          <EyeOff className="h-3 w-3" />
                          Exclude
                        </Button>
                        <Button
                          variant="primary"
                          size="xs"
                          onClick={() => {
                            setSelectedTarget(conn.id);
                            openMonitorTab(conn);
                          }}
                        >
                          <Activity className="h-3 w-3" />
                          Open Monitor
                        </Button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </>
        ) : snapshot ? (
          <>
            {/* Connection Identity & Health Strip */}
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-base)] px-3 py-2 text-xs">
              <div className="flex flex-wrap items-center gap-2">
                <EngineBadge engine={activeConnection.engine} />
                <span className="font-semibold text-[var(--text-primary)]">
                  {activeConnection.name}
                </span>
                <EnvBadge environment={activeConnection.environment} />
                <span
                  className={`rounded border px-1.5 py-0.5 text-[0.625rem] font-medium uppercase ${statusPillClasses(snapshot.status)}`}
                >
                  {snapshot.status}
                </span>
                <span className="font-mono text-[0.6875rem] text-[var(--text-secondary)]">
                  {snapshot.server_version}
                </span>
                {snapshot.replication && (
                  <span className="rounded border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-1.5 py-0.5 font-mono text-[0.625rem] text-[var(--text-secondary)]">
                    Role: {snapshot.replication.role}
                    {snapshot.replication.replica_count != null
                      ? ` · ${snapshot.replication.replica_count} replica(s)`
                      : ""}
                    {snapshot.replication.lag_seconds != null
                      ? ` · lag ${snapshot.replication.lag_seconds.toFixed(2)}s`
                      : ""}
                  </span>
                )}
              </div>

              <div className="tabular-nums flex flex-wrap items-center gap-3 font-mono text-[0.6875rem] text-[var(--text-muted)]">
                {(snapshot.tls_active || snapshot.ssh_tunnel_active) && (
                  <span className="inline-flex items-center gap-1 text-[var(--status-success)]">
                    <Shield className="h-3 w-3" />
                    {snapshot.ssh_tunnel_active ? "SSH+TLS" : "TLS"}
                  </span>
                )}
                {activeConnection.read_only && (
                  <span className="inline-flex items-center gap-1">
                    <Lock className="h-3 w-3" />
                    Read-Only
                  </span>
                )}
                <span>Uptime: {formatUptime(snapshot.uptime_seconds)}</span>
                <span className="text-[var(--accent)]">
                  RTT {snapshot.latency_ms} ms
                </span>
              </div>
            </div>

            {snapshot.warnings.length > 0 && (
              <div className="flex items-start gap-2 rounded-[var(--radius-md)] border border-[var(--status-warning)] bg-[var(--status-warning-soft)] px-3 py-2 text-xs text-[var(--status-warning)]">
                <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                <div className="space-y-0.5">
                  {snapshot.warnings.map((w, idx) => (
                    <p key={idx}>{w}</p>
                  ))}
                </div>
              </div>
            )}

            {/* 4 KPI Cards with Sparklines */}
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4">
              {/* Connections */}
              <div className="rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-base)] p-3">
                <div className="flex items-center justify-between text-[0.6875rem] text-[var(--text-muted)]">
                  <span>Connections</span>
                  <span className="tabular-nums font-mono">
                    {snapshot.connections.active} active
                    {snapshot.connections.waiting
                      ? ` · ${snapshot.connections.waiting} wait`
                      : ""}
                  </span>
                </div>
                <div className="tabular-nums mt-1 font-mono text-lg font-semibold text-[var(--text-primary)]">
                  {snapshot.connections.total}
                  {snapshot.connections.max != null && (
                    <span className="text-xs font-normal text-[var(--text-muted)]">
                      {" "}
                      / {snapshot.connections.max}
                    </span>
                  )}
                </div>
                <div className="mt-2">
                  <Sparkline
                    values={history.map((h) => h.connections)}
                    color="var(--status-info)"
                    ariaLabel="Connections history"
                  />
                </div>
              </div>

              {/* Throughput */}
              <div className="rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-base)] p-3">
                <div className="flex items-center justify-between text-[0.6875rem] text-[var(--text-muted)]">
                  <span>Throughput</span>
                  <span className="tabular-nums font-mono">
                    {snapshot.throughput.slow_queries != null
                      ? `${snapshot.throughput.slow_queries} slow`
                      : snapshot.throughput.deadlocks != null
                        ? `${snapshot.throughput.deadlocks} deadlocks`
                        : "ops/s"}
                  </span>
                </div>
                <div className="tabular-nums mt-1 font-mono text-lg font-semibold text-[var(--text-primary)]">
                  {latestOpsPerSec.toLocaleString()}{" "}
                  <span className="text-xs font-normal text-[var(--text-muted)]">
                    ops/s
                  </span>
                </div>
                <div className="mt-2">
                  <Sparkline
                    values={history.map((h) => h.opsPerSec)}
                    color="var(--accent)"
                    ariaLabel="Throughput history"
                  />
                </div>
              </div>

              {/* Memory / Cache */}
              <div className="rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-base)] p-3">
                <div className="flex items-center justify-between text-[0.6875rem] text-[var(--text-muted)]">
                  <span className="truncate">
                    {snapshot.memory.label ?? "Cache / Memory"}
                  </span>
                  <span className="tabular-nums font-mono">
                    {snapshot.memory.used_bytes != null
                      ? formatBytes(snapshot.memory.used_bytes)
                      : "—"}
                  </span>
                </div>
                <div className="tabular-nums mt-1 font-mono text-lg font-semibold text-[var(--text-primary)]">
                  {snapshot.memory.cache_hit_ratio != null
                    ? `${snapshot.memory.cache_hit_ratio.toFixed(1)}%`
                    : formatBytes(snapshot.memory.used_bytes)}
                  {snapshot.memory.max_bytes != null && (
                    <span className="text-xs font-normal text-[var(--text-muted)]">
                      {" "}
                      / {formatBytes(snapshot.memory.max_bytes)}
                    </span>
                  )}
                </div>
                <div className="mt-2">
                  <Sparkline
                    values={history.map((h) => h.cacheOrMem)}
                    color="var(--status-success)"
                    ariaLabel="Cache and memory history"
                  />
                </div>
              </div>

              {/* Latency */}
              <div className="rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-base)] p-3">
                <div className="flex items-center justify-between text-[0.6875rem] text-[var(--text-muted)]">
                  <span>Latency (RTT)</span>
                  <span className="tabular-nums font-mono">
                    {snapshot.throughput.bytes_in != null
                      ? `↓${formatBytes(snapshot.throughput.bytes_in)}`
                      : ""}
                  </span>
                </div>
                <div className="tabular-nums mt-1 font-mono text-lg font-semibold text-[var(--text-primary)]">
                  {snapshot.latency_ms}{" "}
                  <span className="text-xs font-normal text-[var(--text-muted)]">
                    ms
                  </span>
                </div>
                <div className="mt-2">
                  <Sparkline
                    values={history.map((h) => h.latencyMs)}
                    color="var(--status-warning)"
                    ariaLabel="Latency history"
                  />
                </div>
              </div>
            </div>

            {/* Databases / Storage / Keyspace Panel */}
            <div className="rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-base)]">
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-subtle)] px-3 py-2">
                <div className="flex items-center gap-2">
                  <Database className="h-3.5 w-3.5 text-[var(--accent)]" />
                  <h3 className="text-xs font-semibold text-[var(--text-primary)]">
                    Databases ({snapshot.databases.length} shown /{" "}
                    {availableDbs.length} total)
                  </h3>
                </div>
                {excludedDbsForConn.length > 0 && (
                  <button
                    type="button"
                    onClick={() => void includeAllDatabases(activeConnection.id)}
                    className="text-[0.6875rem] text-[var(--accent)] hover:underline cursor-pointer"
                  >
                    Restore {excludedDbsForConn.length} excluded
                  </button>
                )}
              </div>

              {excludedDbsForConn.length > 0 && (
                <div
                  data-testid="monitor-excluded-dbs-bar"
                  className="flex flex-wrap items-center gap-1.5 border-b border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-1.5 text-[0.6875rem]"
                >
                  <span className="text-[var(--text-muted)]">Excluded:</span>
                  {excludedDbsForConn.map((dbName) => (
                    <button
                      key={dbName}
                      type="button"
                      onClick={() =>
                        void toggleDatabaseIncluded(activeConnection.id, dbName)
                      }
                      className="inline-flex items-center gap-1 rounded border border-[var(--border-subtle)] bg-[var(--bg-base)] px-1.5 py-0.5 font-mono text-[var(--text-secondary)] hover:border-[var(--accent)] hover:text-[var(--text-primary)] cursor-pointer"
                    >
                      <span>{dbName}</span>
                      <X className="h-2.5 w-2.5 text-[var(--accent)]" />
                    </button>
                  ))}
                </div>
              )}

              <div className="overflow-x-auto">
                <table className="w-full border-collapse text-xs">
                  <thead>
                    <tr className="border-b border-[var(--border-subtle)] text-left text-[0.6875rem] text-[var(--text-muted)]">
                      <th className="px-3 py-1.5 font-medium">Database</th>
                      <th className="px-3 py-1.5 font-medium">Size</th>
                      <th className="px-3 py-1.5 font-medium">Connections</th>
                      <th className="px-3 py-1.5 font-medium">Objects / Keys</th>
                      <th className="px-3 py-1.5 font-medium">Details</th>
                      <th className="px-3 py-1.5 text-right font-medium">
                        Filter
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {snapshot.databases.length === 0 ? (
                      <tr>
                        <td
                          colSpan={6}
                          className="px-3 py-4 text-center text-[var(--text-muted)]"
                        >
                          All databases are excluded. Use the filter above to restore them.
                        </td>
                      </tr>
                    ) : (
                      snapshot.databases.map((db) => (
                        <tr
                          key={db.name}
                          data-testid={`monitor-db-row-${db.name}`}
                          className="border-b border-[var(--border-subtle)] last:border-b-0 hover:bg-[var(--bg-elevated)]"
                        >
                          <td className="px-3 py-1.5 font-mono font-medium text-[var(--text-primary)]">
                            {db.name}
                          </td>
                          <td className="tabular-nums px-3 py-1.5 font-mono text-[var(--text-secondary)]">
                            {formatBytes(db.size_bytes)}
                          </td>
                          <td className="tabular-nums px-3 py-1.5 font-mono text-[var(--text-secondary)]">
                            {db.active_connections ?? "—"}
                          </td>
                          <td className="tabular-nums px-3 py-1.5 font-mono text-[var(--text-secondary)]">
                            {db.object_count?.toLocaleString() ?? "—"}
                          </td>
                          <td className="px-3 py-1.5 font-mono text-[0.6875rem] text-[var(--text-muted)]">
                            {db.extra ?? "—"}
                          </td>
                          <td className="px-3 py-1.5 text-right">
                            <Button
                              variant="ghost"
                              size="xs"
                              aria-label={`Exclude database ${db.name}`}
                              onClick={() =>
                                void toggleDatabaseIncluded(
                                  activeConnection.id,
                                  db.name,
                                )
                              }
                            >
                              <EyeOff className="h-3 w-3" />
                              Exclude
                            </Button>
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </div>

            {/* Active Sessions / Operations / Slowlog */}
            <div className="rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-base)]">
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-subtle)] px-3 py-2">
                <h3 className="text-xs font-semibold text-[var(--text-primary)]">
                  Live Activity / Sessions ({filteredActivities.length})
                </h3>
                <div className="flex items-center gap-2">
                  <label className="flex cursor-pointer items-center gap-1.5 text-[0.6875rem] text-[var(--text-secondary)]">
                    <input
                      type="checkbox"
                      checked={activeOnly}
                      onChange={(e) => setActiveOnly(e.target.checked)}
                    />
                    <span>Active only</span>
                  </label>
                  <div className="relative">
                    <Search className="pointer-events-none absolute top-1.5 left-2 h-3 w-3 text-[var(--text-muted)]" />
                    <Input
                      aria-label="Filter sessions"
                      value={activityFilter}
                      onChange={(e) => setActivityFilter(e.target.value)}
                      placeholder="Filter PID, user, query..."
                      className="h-6 w-52 pl-6 text-xs"
                    />
                  </div>
                </div>
              </div>

              <div className="overflow-x-auto">
                <table className="w-full border-collapse text-xs">
                  <thead>
                    <tr className="border-b border-[var(--border-subtle)] text-left text-[0.6875rem] text-[var(--text-muted)]">
                      <th className="px-3 py-1.5 font-medium">ID</th>
                      <th className="px-3 py-1.5 font-medium">User</th>
                      <th className="px-3 py-1.5 font-medium">Database</th>
                      <th className="px-3 py-1.5 font-medium">State</th>
                      <th className="px-3 py-1.5 font-medium">Duration</th>
                      <th className="px-3 py-1.5 font-medium">Command / Query</th>
                      <th className="px-3 py-1.5 text-right font-medium">
                        Actions
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {filteredActivities.length === 0 ? (
                      <tr>
                        <td
                          colSpan={7}
                          className="px-3 py-4 text-center text-[var(--text-muted)]"
                        >
                          No matching active sessions or operations.
                        </td>
                      </tr>
                    ) : (
                      filteredActivities.map((act) => (
                        <tr
                          key={act.id}
                          data-testid={`monitor-activity-row-${act.id}`}
                          className="border-b border-[var(--border-subtle)] last:border-b-0 hover:bg-[var(--bg-elevated)]"
                        >
                          <td className="tabular-nums px-3 py-1.5 font-mono text-[var(--text-secondary)]">
                            {act.id}
                          </td>
                          <td className="px-3 py-1.5 font-mono text-[var(--text-secondary)]">
                            {act.user ?? "—"}
                          </td>
                          <td className="px-3 py-1.5 font-mono text-[var(--accent)]">
                            {act.database ?? "—"}
                          </td>
                          <td className="px-3 py-1.5 font-mono text-[var(--text-primary)]">
                            {act.state}
                            {act.wait_event ? ` (${act.wait_event})` : ""}
                          </td>
                          <td className="tabular-nums px-3 py-1.5 font-mono text-[var(--text-secondary)]">
                            {formatDurationMs(act.duration_ms)}
                          </td>
                          <td className="max-w-md px-3 py-1.5 font-mono text-[var(--text-primary)]">
                            <Tooltip
                              content={
                                <pre className="max-w-md whitespace-pre-wrap break-all font-mono text-[0.6875rem]">
                                  {act.command}
                                </pre>
                              }
                            >
                              <span className="block truncate">
                                {act.command}
                              </span>
                            </Tooltip>
                          </td>
                          <td className="px-3 py-1.5">
                            <div className="flex items-center justify-end gap-1">
                              <Tooltip content="Copy command">
                                <Button
                                  variant="ghost"
                                  size="xs"
                                  aria-label={`Copy command ${act.id}`}
                                  onClick={() =>
                                    void copyTextToClipboard(act.command)
                                  }
                                >
                                  <Copy className="h-3 w-3" />
                                </Button>
                              </Tooltip>
                              <Tooltip content="Open command in Query Tab">
                                <Button
                                  variant="ghost"
                                  size="xs"
                                  aria-label={`Open command ${act.id} in tab`}
                                  onClick={() => {
                                    const tab =
                                      openNewQueryTab(activeConnection);
                                    updateTabQuery(tab.id, act.command);
                                  }}
                                >
                                  <Terminal className="h-3 w-3" />
                                </Button>
                              </Tooltip>
                              {act.cancellable && (
                                <Tooltip
                                  content={
                                    activeConnection.read_only
                                      ? "Blocked on Read-Only connections"
                                      : "Cancel running query"
                                  }
                                >
                                  <span>
                                    <Button
                                      variant="ghost"
                                      size="xs"
                                      disabled={
                                        activeConnection.read_only ||
                                        terminatingId === act.id
                                      }
                                      aria-label={`Cancel activity ${act.id}`}
                                      onClick={() =>
                                        void handleTerminateActivity(
                                          act,
                                          "cancel",
                                        )
                                      }
                                    >
                                      Cancel
                                    </Button>
                                  </span>
                                </Tooltip>
                              )}
                              {act.terminable && (
                                <Tooltip
                                  content={
                                    activeConnection.read_only
                                      ? "Blocked on Read-Only connections"
                                      : "Terminate session"
                                  }
                                >
                                  <span>
                                    <Button
                                      variant="danger"
                                      size="xs"
                                      disabled={
                                        activeConnection.read_only ||
                                        terminatingId === act.id
                                      }
                                      aria-label={`Terminate activity ${act.id}`}
                                      onClick={() =>
                                        void handleTerminateActivity(
                                          act,
                                          "terminate",
                                        )
                                      }
                                    >
                                      <Square className="h-2.5 w-2.5" />
                                      Kill
                                    </Button>
                                  </span>
                                </Tooltip>
                              )}
                            </div>
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </div>

            {/* Locks Panel */}
            {snapshot.locks.length > 0 && (
              <div className="rounded-[var(--radius-md)] border border-[var(--status-warning)] bg-[var(--bg-base)]">
                <div className="flex items-center gap-2 border-b border-[var(--border-subtle)] px-3 py-2 text-xs font-semibold text-[var(--status-warning)]">
                  <AlertTriangle className="h-3.5 w-3.5" />
                  <span>Waiting Locks ({snapshot.locks.length})</span>
                </div>
                <div className="overflow-x-auto">
                  <table className="w-full border-collapse text-xs">
                    <thead>
                      <tr className="border-b border-[var(--border-subtle)] text-left text-[0.6875rem] text-[var(--text-muted)]">
                        <th className="px-3 py-1.5 font-medium">Blocked PID</th>
                        <th className="px-3 py-1.5 font-medium">Blocking PID(s)</th>
                        <th className="px-3 py-1.5 font-medium">Database</th>
                        <th className="px-3 py-1.5 font-medium">Relation</th>
                        <th className="px-3 py-1.5 font-medium">Mode</th>
                        <th className="px-3 py-1.5 font-medium">Wait</th>
                      </tr>
                    </thead>
                    <tbody>
                      {snapshot.locks.map((lock, idx) => (
                        <tr
                          key={`${lock.blocked_pid}-${idx}`}
                          className="border-b border-[var(--border-subtle)] last:border-b-0 font-mono"
                        >
                          <td className="px-3 py-1.5 text-[var(--status-danger)]">
                            {lock.blocked_pid}
                          </td>
                          <td className="px-3 py-1.5 text-[var(--status-warning)]">
                            {lock.blocking_pid ?? "—"}
                          </td>
                          <td className="px-3 py-1.5 text-[var(--text-secondary)]">
                            {lock.database ?? "—"}
                          </td>
                          <td className="px-3 py-1.5 text-[var(--text-primary)]">
                            {lock.relation ?? "—"}
                          </td>
                          <td className="px-3 py-1.5 text-[var(--text-secondary)]">
                            {lock.mode}
                          </td>
                          <td className="tabular-nums px-3 py-1.5 text-[var(--text-secondary)]">
                            {formatDurationMs(lock.wait_duration_ms)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )}
          </>
        ) : (
          <div className="flex flex-1 items-center justify-center p-8 text-xs text-[var(--text-muted)]">
            {loading ? "Collecting database metrics..." : "Select a connection to monitor."}
          </div>
        )}
      </div>

      <DestructiveGuardModal
        open={pendingConfirm !== null}
        onOpenChange={(open) => {
          if (!open) setPendingConfirm(null);
        }}
        connection={pendingConfirm?.connection ?? null}
        sqlText={
          pendingConfirm
            ? `${pendingConfirm.mode.toUpperCase()} activity ${pendingConfirm.activity.id}: ${pendingConfirm.activity.command}`
            : ""
        }
        reason={pendingConfirm?.reason ?? ""}
        submitting={terminatingId !== null}
        onConfirm={() => {
          if (pendingConfirm) {
            void handleTerminateActivity(
              pendingConfirm.activity,
              pendingConfirm.mode,
              pendingConfirm.statementHash,
            );
          }
        }}
      />
    </section>
  );
}
