import * as DropdownMenu from "@radix-ui/react-dropdown-menu";
import {
  Activity,
  ChevronDown,
  Command,
  Copy,
  GitCompareArrows,
  Minus,
  Moon,
  Network,
  PanelLeft,
  Plus,
  Settings,
  Square,
  Sun,
  X,
} from "lucide-react";
import { useEffect, useState, type MouseEvent as ReactMouseEvent } from "react";
import { ENGINE_META, ENV_META } from "@/components/ui/Badges";
import { Button } from "@/components/ui/Button";
import { Tooltip } from "@/components/ui/Tooltip";
import { formatShortcutForDisplay } from "@/lib/shortcuts";
import {
  closeWindow,
  minimizeWindow,
  startWindowDragging,
  toggleMaximizeWindow,
} from "@/lib/tauri";
import {
  useSettingsStore,
  useTabsStore,
  useToastStore,
  useUpdaterStore,
  useWorkspaceStore,
} from "@/stores";

export interface TopBarProps {
  onOpenCommandPalette: () => void;
  onOpenSettings: () => void;
  onOpenWorkspacePortability?: () => void;
  onOpenCreateWorkspace?: () => void;
  onOpenManageWorkspaces?: () => void;
  customTitlebar?: boolean;
  isMaximized?: boolean;
  onMaximizedChange?: (maximized: boolean) => void;
}

export function TopBar({
  onOpenCommandPalette,
  onOpenSettings,
  onOpenWorkspacePortability,
  onOpenCreateWorkspace,
  onOpenManageWorkspaces,
  customTitlebar = false,
  isMaximized = false,
  onMaximizedChange,
}: TopBarProps) {
  const workspaces = useWorkspaceStore((s) => s.workspaces);
  const activeWorkspaceId = useWorkspaceStore((s) => s.activeWorkspaceId);
  const selectWorkspace = useWorkspaceStore((s) => s.selectWorkspace);
  const connections = useWorkspaceStore((s) => s.connections);

  const tabs = useTabsStore((s) => s.tabs);
  const activeTabId = useTabsStore((s) => s.activeTabId);
  const setActiveTab = useTabsStore((s) => s.setActiveTab);
  const closeTab = useTabsStore((s) => s.closeTab);
  const closeOtherTabs = useTabsStore((s) => s.closeOtherTabs);
  const duplicateTab = useTabsStore((s) => s.duplicateTab);
  const openNewQueryTab = useTabsStore((s) => s.openNewQueryTab);
  const openSchemaDiffTab = useTabsStore((s) => s.openSchemaDiffTab);
  const openErDiagramTab = useTabsStore((s) => s.openErDiagramTab);
  const openMonitorTab = useTabsStore((s) => s.openMonitorTab);
  const reorderTabs = useTabsStore((s) => s.reorderTabs);

  const resolvedTheme = useSettingsStore((s) => s.resolvedTheme);
  const toggleTheme = useSettingsStore((s) => s.toggleTheme);
  const toggleSidebar = useSettingsStore((s) => s.toggleSidebar);
  const paletteChord = useSettingsStore((s) => s.shortcuts["palette.open"]);
  const pushToast = useToastStore((s) => s.pushToast);
  const updateAvailable = useUpdaterStore(
    (s) => Boolean(s.updateInfo?.available),
  );

  const [dragIndex, setDragIndex] = useState<number | null>(null);
  const [contextMenu, setContextMenu] = useState<{
    tabId: string;
    x: number;
    y: number;
  } | null>(null);

  useEffect(() => {
    if (!contextMenu) return;
    const dismiss = () => setContextMenu(null);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setContextMenu(null);
    };
    window.addEventListener("pointerdown", dismiss);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("pointerdown", dismiss);
      window.removeEventListener("keydown", onKey);
    };
  }, [contextMenu]);

  const activeWorkspace = workspaces.find((w) => w.id === activeWorkspaceId);

  const handleNewTab = () => {
    const activeTab = tabs.find((t) => t.id === activeTabId);
    const conn =
      connections.find((c) => c.id === activeTab?.connectionId) ??
      connections[0] ??
      null;
    openNewQueryTab(conn);
  };

  const handleHeaderMouseDown = (e: ReactMouseEvent<HTMLElement>) => {
    if (!customTitlebar || e.button !== 0) return;
    const target = e.target as HTMLElement | null;
    if (
      target?.closest(
        'button, a, input, select, textarea, [role="tab"], [role="menuitem"], [data-no-drag]',
      )
    ) {
      return;
    }
    if (e.detail === 2) {
      void toggleMaximizeWindow().then((next) => onMaximizedChange?.(next));
    } else if (e.detail === 1) {
      void startWindowDragging();
    }
  };

  return (
    <header
      data-tauri-drag-region={customTitlebar ? "" : undefined}
      onMouseDown={handleHeaderMouseDown}
      className="flex h-9 shrink-0 items-center justify-between border-b border-[var(--border-subtle)] bg-[var(--bg-base)] px-2 select-none"
    >
      {/* Left: Brand mark + Sidebar toggle + Workspace switcher */}
      <div className="flex shrink-0 items-center gap-1.5">
        <div className="flex items-center gap-1.5 pr-1">
          <img
            src="/riftdb.svg"
            alt="RiftDB"
            className="h-4 w-4 shrink-0"
          />
          <span className="text-xs font-semibold tracking-tight text-[var(--text-primary)]">
            RiftDB
          </span>
        </div>

        <Tooltip content="Toggle Sidebar" shortcutAction="sidebar.toggle">
          <Button
            variant="ghost"
            size="xs"
            aria-label="Toggle Sidebar"
            onClick={toggleSidebar}
          >
            <PanelLeft className="h-3.5 w-3.5" />
          </Button>
        </Tooltip>

        <DropdownMenu.Root>
          <DropdownMenu.Trigger asChild>
            <button
              type="button"
              data-testid="workspace-switcher"
              className="inline-flex h-6 items-center gap-1 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 text-xs text-[var(--text-primary)] hover:border-[var(--border-strong)] hover:bg-[var(--bg-elevated)] cursor-pointer"
            >
              <span className="max-w-32 truncate">
                {activeWorkspace?.name ?? "Workspace"}
              </span>
              <ChevronDown className="h-3 w-3 text-[var(--text-muted)]" />
            </button>
          </DropdownMenu.Trigger>
          <DropdownMenu.Portal>
            <DropdownMenu.Content
              align="start"
              sideOffset={4}
              className="z-50 min-w-44 rounded-[var(--radius-md)] border border-[var(--border-strong)] bg-[var(--bg-elevated)] p-1 text-xs text-[var(--text-primary)]"
            >
              {workspaces.map((ws) => (
                <DropdownMenu.Item
                  key={ws.id}
                  onSelect={() => {
                    void selectWorkspace(ws.id).catch((err: unknown) => {
                      pushToast({
                        variant: "error",
                        title: "Failed switching workspace",
                        description:
                          err instanceof Error ? err.message : String(err),
                      });
                    });
                  }}
                  className={`flex cursor-pointer items-center justify-between rounded-[var(--radius-sm)] px-2 py-1.5 outline-none data-[highlighted]:bg-[var(--bg-surface)] ${
                    ws.id === activeWorkspaceId
                      ? "text-[var(--accent)] font-medium"
                      : ""
                  }`}
                >
                  <span className="truncate">{ws.name}</span>
                  {ws.id === activeWorkspaceId && (
                    <span className="h-1.5 w-1.5 rounded-full bg-[var(--accent)]" />
                  )}
                </DropdownMenu.Item>
              ))}
              {(onOpenCreateWorkspace ||
                onOpenManageWorkspaces ||
                onOpenWorkspacePortability) && (
                <>
                  <DropdownMenu.Separator className="my-1 h-px bg-[var(--border-subtle)]" />
                  {onOpenCreateWorkspace && (
                    <DropdownMenu.Item
                      onSelect={onOpenCreateWorkspace}
                      className="flex cursor-pointer items-center gap-1.5 rounded-[var(--radius-sm)] px-2 py-1.5 text-[var(--accent)] font-medium outline-none data-[highlighted]:bg-[var(--bg-surface)]"
                    >
                      <Plus className="h-3 w-3" />
                      New Workspace…
                    </DropdownMenu.Item>
                  )}
                  {onOpenManageWorkspaces && (
                    <DropdownMenu.Item
                      onSelect={onOpenManageWorkspaces}
                      className="flex cursor-pointer items-center gap-1.5 rounded-[var(--radius-sm)] px-2 py-1.5 text-[var(--text-secondary)] outline-none data-[highlighted]:bg-[var(--bg-surface)] data-[highlighted]:text-[var(--text-primary)]"
                    >
                      <Settings className="h-3 w-3" />
                      Manage Workspaces…
                    </DropdownMenu.Item>
                  )}
                  {onOpenWorkspacePortability && (
                    <DropdownMenu.Item
                      onSelect={onOpenWorkspacePortability}
                      className="flex cursor-pointer items-center rounded-[var(--radius-sm)] px-2 py-1.5 text-[var(--text-secondary)] outline-none data-[highlighted]:bg-[var(--bg-surface)] data-[highlighted]:text-[var(--text-primary)]"
                    >
                      Export / Import Workspace...
                    </DropdownMenu.Item>
                  )}
                </>
              )}
            </DropdownMenu.Content>
          </DropdownMenu.Portal>
        </DropdownMenu.Root>
      </div>

      {/* Center: Draggable Multi-Session TabStrip */}
      <nav
        role="tablist"
        aria-label="Workspace tabs"
        className="mx-2 flex min-w-0 flex-1 items-center gap-0.5 overflow-x-auto rift-scroll px-1"
      >
        {tabs.map((tab, index) => {
          const isActive = tab.id === activeTabId;
          const engineMeta = tab.engine ? ENGINE_META[tab.engine] : null;
          const engineColor =
            tab.kind === "schema_diff" ||
            tab.kind === "er_diagram" ||
            tab.kind === "monitor"
              ? "var(--accent)"
              : (engineMeta?.colorVar ?? "var(--text-muted)");
          const engineLabel =
            tab.kind === "schema_diff"
              ? "DIFF"
              : tab.kind === "er_diagram"
                ? "ER"
                : tab.kind === "monitor"
                  ? "MON"
                  : (engineMeta?.code ?? "SQL");
          const showEnvStripe =
            tab.environment === "prod" || tab.environment === "staging";
          const envColor = tab.environment
            ? ENV_META[tab.environment].colorVar
            : "var(--accent)";
          const hasDirty = tab.dirty || tab.stagedCount > 0;

          return (
            <div
              key={tab.id}
              role="tab"
              aria-selected={isActive}
              tabIndex={0}
              draggable
              data-testid={`tab-item-${tab.id}`}
              onDragStart={() => setDragIndex(index)}
              onDragOver={(e) => {
                e.preventDefault();
              }}
              onDrop={(e) => {
                e.preventDefault();
                if (dragIndex !== null && dragIndex !== index) {
                  reorderTabs(dragIndex, index);
                }
                setDragIndex(null);
              }}
              onDragEnd={() => setDragIndex(null)}
              onClick={() => setActiveTab(tab.id)}
              onKeyDown={(e) => {
                if (e.key === "Enter" || e.key === " ") {
                  e.preventDefault();
                  setActiveTab(tab.id);
                }
              }}
              onMouseDown={(e) => {
                if (e.button === 1) {
                  e.preventDefault();
                  closeTab(tab.id);
                }
              }}
              onContextMenu={(e) => {
                e.preventDefault();
                setContextMenu({ tabId: tab.id, x: e.clientX, y: e.clientY });
              }}
              className={`group relative flex h-7 max-w-[190px] min-w-[110px] shrink-0 cursor-pointer items-center gap-1.5 rounded-md border px-2 text-xs transition-colors select-none ${
                isActive
                  ? "border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-primary)]"
                  : "border-transparent bg-transparent text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
              }`}
            >
              {(isActive || showEnvStripe) && (
                <span
                  aria-hidden="true"
                  className="absolute inset-x-2 top-0 h-[1.5px] rounded-full"
                  style={{
                    backgroundColor: showEnvStripe ? envColor : "var(--accent)",
                  }}
                />
              )}
              <span
                className="shrink-0 font-mono-code text-[0.6875rem] font-semibold tracking-tight"
                style={{ color: engineColor }}
              >
                {engineLabel}
              </span>
              <span className="truncate font-medium">{tab.title}</span>
              {tab.running ? (
                <span
                  aria-label="Running query"
                  className="ml-auto h-2 w-2 shrink-0 animate-pulse rounded-full bg-[var(--accent)]"
                />
              ) : hasDirty ? (
                <span
                  aria-label="Unsaved or staged changes"
                  className="ml-auto h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--accent)] group-hover:hidden"
                />
              ) : null}
              <button
                type="button"
                aria-label={`Close ${tab.title}`}
                onClick={(e) => {
                  e.stopPropagation();
                  closeTab(tab.id);
                }}
                className={`ml-auto inline-flex h-4 w-4 shrink-0 items-center justify-center rounded text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] cursor-pointer ${
                  hasDirty && !tab.running
                    ? "hidden group-hover:inline-flex"
                    : isActive
                      ? "opacity-70 group-hover:opacity-100"
                      : "opacity-0 group-hover:opacity-100 focus:opacity-100"
                }`}
              >
                <X className="h-3 w-3" />
              </button>
            </div>
          );
        })}

        <Tooltip content="New Query Tab" shortcutAction="tab.new">
          <button
            type="button"
            aria-label="New Query Tab"
            onClick={handleNewTab}
            className="ml-0.5 inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] cursor-pointer"
          >
            <Plus className="h-3.5 w-3.5" />
          </button>
        </Tooltip>
      </nav>

      {/* Right: Schema Tools, Command Palette, Theme Toggle, Settings */}
      <div className="flex shrink-0 items-center gap-1">
        <Tooltip content="Database Health & Activity Monitor">
          <Button
            variant="ghost"
            size="xs"
            aria-label="Open Database Monitor"
            onClick={() => {
              const activeTab = tabs.find((t) => t.id === activeTabId);
              const conn =
                connections.find((c) => c.id === activeTab?.connectionId) ??
                null;
              openMonitorTab(conn);
            }}
          >
            <Activity className="h-3.5 w-3.5 text-[var(--accent)]" />
            <span className="hidden lg:inline">Monitor</span>
          </Button>
        </Tooltip>

        <Tooltip content="Compare SQL Schemas (Schema Diff)">
          <Button
            variant="ghost"
            size="xs"
            aria-label="Open Schema Diff"
            onClick={() => {
              const sqlConns = connections.filter(
                (c) =>
                  c.engine === "postgres" ||
                  c.engine === "mysql" ||
                  c.engine === "mariadb",
              );
              const activeTab = tabs.find((t) => t.id === activeTabId);
              const src =
                sqlConns.find((c) => c.id === activeTab?.connectionId) ??
                sqlConns[0] ??
                null;
              const tgt =
                sqlConns.find((c) => c.id !== src?.id) ?? src ?? null;
              openSchemaDiffTab(src, tgt);
            }}
          >
            <GitCompareArrows className="h-3.5 w-3.5 text-[var(--accent)]" />
            <span className="hidden lg:inline">Diff</span>
          </Button>
        </Tooltip>

        <Tooltip content="Generate ER Diagram for Active SQL Schema">
          <Button
            variant="ghost"
            size="xs"
            aria-label="Open ER Diagram"
            onClick={() => {
              const sqlConns = connections.filter(
                (c) =>
                  c.engine === "postgres" ||
                  c.engine === "mysql" ||
                  c.engine === "mariadb",
              );
              const activeTab = tabs.find((t) => t.id === activeTabId);
              const conn =
                sqlConns.find((c) => c.id === activeTab?.connectionId) ??
                sqlConns[0] ??
                null;
              if (conn) {
                openErDiagramTab(conn);
              } else {
                pushToast({
                  variant: "info",
                  title: "No SQL connection available",
                  description:
                    "Create a PostgreSQL, MySQL, or MariaDB connection first.",
                });
              }
            }}
          >
            <Network className="h-3.5 w-3.5 text-[var(--accent)]" />
            <span className="hidden lg:inline">ER</span>
          </Button>
        </Tooltip>

        <Tooltip content="Command Palette" shortcutAction="palette.open">
          <Button
            variant="default"
            size="xs"
            aria-label="Open Command Palette"
            onClick={onOpenCommandPalette}
          >
            <Command className="h-3 w-3 text-[var(--accent)]" />
            <span className="hidden sm:inline text-[var(--text-secondary)]">
              Commands
            </span>
            <kbd className="rounded border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-1 font-mono text-[0.625rem] text-[var(--text-muted)]">
              {formatShortcutForDisplay(paletteChord)}
            </kbd>
          </Button>
        </Tooltip>

        <Tooltip
          content={
            resolvedTheme === "dark"
              ? "Switch to Light Theme"
              : "Switch to Dark Theme"
          }
        >
          <Button
            variant="ghost"
            size="xs"
            aria-label="Toggle Theme"
            onClick={toggleTheme}
          >
            {resolvedTheme === "dark" ? (
              <Sun className="h-3.5 w-3.5" />
            ) : (
              <Moon className="h-3.5 w-3.5" />
            )}
          </Button>
        </Tooltip>

        <Tooltip content="Settings" shortcutAction="settings.open">
          <Button
            variant="ghost"
            size="xs"
            aria-label="Open Settings"
            onClick={onOpenSettings}
            className="relative"
          >
            <Settings className="h-3.5 w-3.5" />
            {updateAvailable && (
              <span
                aria-label="Update available"
                className="absolute top-1 right-1 h-1.5 w-1.5 rounded-full bg-[var(--accent)]"
              />
            )}
          </Button>
        </Tooltip>

        {customTitlebar && (
          <>
            <span
              aria-hidden="true"
              className="mx-1 h-4 w-px bg-[var(--border-subtle)]"
            />
            <div
              role="group"
              aria-label="Window controls"
              data-testid="window-controls"
              className="flex items-center gap-0.5"
            >
              <Tooltip content="Minimize">
                <Button
                  variant="ghost"
                  size="xs"
                  aria-label="Minimize window"
                  onClick={() => void minimizeWindow()}
                >
                  <Minus className="h-3.5 w-3.5" />
                </Button>
              </Tooltip>
              <Tooltip content={isMaximized ? "Restore" : "Maximize"}>
                <Button
                  variant="ghost"
                  size="xs"
                  aria-label={
                    isMaximized ? "Restore window" : "Maximize window"
                  }
                  onClick={() =>
                    void toggleMaximizeWindow().then((next) =>
                      onMaximizedChange?.(next),
                    )
                  }
                >
                  {isMaximized ? (
                    <Copy className="h-3 w-3 -scale-x-100" />
                  ) : (
                    <Square className="h-3 w-3" />
                  )}
                </Button>
              </Tooltip>
              <Tooltip content="Close">
                <Button
                  variant="ghost"
                  size="xs"
                  aria-label="Close window"
                  onClick={() => void closeWindow()}
                  className="hover:bg-[var(--status-danger)] hover:text-white"
                >
                  <X className="h-3.5 w-3.5" />
                </Button>
              </Tooltip>
            </div>
          </>
        )}
      </div>

      {contextMenu && (
        <div
          role="menu"
          aria-label="Tab context menu"
          onPointerDown={(e) => e.stopPropagation()}
          style={{ left: `${contextMenu.x}px`, top: `${contextMenu.y}px` }}
          className="fixed z-50 min-w-40 rounded-md border border-[var(--border-strong)] bg-[var(--bg-elevated)] p-1 text-xs text-[var(--text-primary)] shadow-xl"
        >
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              duplicateTab(contextMenu.tabId);
              setContextMenu(null);
            }}
            className="flex w-full cursor-pointer items-center gap-2 rounded-[var(--radius-sm)] px-2 py-1.5 text-left hover:bg-[var(--bg-surface)]"
          >
            <Copy className="h-3 w-3 text-[var(--text-secondary)]" />
            <span>Duplicate Tab</span>
          </button>
          <div className="my-1 h-px bg-[var(--border-subtle)]" />
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              closeTab(contextMenu.tabId);
              setContextMenu(null);
            }}
            className="flex w-full cursor-pointer items-center gap-2 rounded-[var(--radius-sm)] px-2 py-1.5 text-left hover:bg-[var(--bg-surface)]"
          >
            <span>Close Tab</span>
          </button>
          <button
            type="button"
            role="menuitem"
            disabled={tabs.length <= 1}
            onClick={() => {
              closeOtherTabs(contextMenu.tabId);
              setContextMenu(null);
            }}
            className="flex w-full cursor-pointer items-center gap-2 rounded-[var(--radius-sm)] px-2 py-1.5 text-left hover:bg-[var(--bg-surface)] disabled:cursor-default disabled:opacity-45 disabled:hover:bg-transparent"
          >
            <span>Close Other Tabs</span>
          </button>
        </div>
      )}
    </header>
  );
}
