import * as DropdownMenu from "@radix-ui/react-dropdown-menu";
import {
  ChevronDown,
  Command,
  Moon,
  PanelLeft,
  Plus,
  Settings,
  Sun,
  X,
} from "lucide-react";
import { useState } from "react";
import { ENGINE_META, ENV_META } from "@/components/ui/Badges";
import { Button } from "@/components/ui/Button";
import { Tooltip } from "@/components/ui/Tooltip";
import { formatShortcutForDisplay } from "@/lib/shortcuts";
import {
  useSettingsStore,
  useTabsStore,
  useToastStore,
  useWorkspaceStore,
} from "@/stores";

export interface TopBarProps {
  onOpenCommandPalette: () => void;
  onOpenSettings: () => void;
  onOpenWorkspacePortability?: () => void;
}

export function TopBar({
  onOpenCommandPalette,
  onOpenSettings,
  onOpenWorkspacePortability,
}: TopBarProps) {
  const workspaces = useWorkspaceStore((s) => s.workspaces);
  const activeWorkspaceId = useWorkspaceStore((s) => s.activeWorkspaceId);
  const selectWorkspace = useWorkspaceStore((s) => s.selectWorkspace);
  const connections = useWorkspaceStore((s) => s.connections);

  const tabs = useTabsStore((s) => s.tabs);
  const activeTabId = useTabsStore((s) => s.activeTabId);
  const setActiveTab = useTabsStore((s) => s.setActiveTab);
  const closeTab = useTabsStore((s) => s.closeTab);
  const openNewQueryTab = useTabsStore((s) => s.openNewQueryTab);
  const reorderTabs = useTabsStore((s) => s.reorderTabs);

  const resolvedTheme = useSettingsStore((s) => s.resolvedTheme);
  const toggleTheme = useSettingsStore((s) => s.toggleTheme);
  const toggleSidebar = useSettingsStore((s) => s.toggleSidebar);
  const paletteChord = useSettingsStore((s) => s.shortcuts["palette.open"]);
  const pushToast = useToastStore((s) => s.pushToast);

  const [dragIndex, setDragIndex] = useState<number | null>(null);

  const activeWorkspace = workspaces.find((w) => w.id === activeWorkspaceId);

  const handleNewTab = () => {
    const activeTab = tabs.find((t) => t.id === activeTabId);
    const conn =
      connections.find((c) => c.id === activeTab?.connectionId) ??
      connections[0] ??
      null;
    openNewQueryTab(conn);
  };

  return (
    <header className="flex h-9 shrink-0 items-center justify-between border-b border-[var(--border-subtle)] bg-[var(--bg-base)] px-2 select-none">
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
              {onOpenWorkspacePortability && (
                <>
                  <DropdownMenu.Separator className="my-1 h-px bg-[var(--border-subtle)]" />
                  <DropdownMenu.Item
                    onSelect={onOpenWorkspacePortability}
                    className="flex cursor-pointer items-center rounded-[var(--radius-sm)] px-2 py-1.5 text-[var(--text-secondary)] outline-none data-[highlighted]:bg-[var(--bg-surface)] data-[highlighted]:text-[var(--text-primary)]"
                  >
                    Export / Import Workspace...
                  </DropdownMenu.Item>
                </>
              )}
            </DropdownMenu.Content>
          </DropdownMenu.Portal>
        </DropdownMenu.Root>
      </div>

      {/* Center: Draggable Multi-Session TabStrip */}
      <nav
        aria-label="Workspace tabs"
        className="mx-2 flex min-w-0 flex-1 items-center gap-1 overflow-x-auto"
      >
        {tabs.map((tab, index) => {
          const isActive = tab.id === activeTabId;
          const engineColor = tab.engine
            ? ENGINE_META[tab.engine].colorVar
            : "var(--text-muted)";
          const showEnvStripe =
            tab.environment === "prod" || tab.environment === "staging";
          const envColor = tab.environment
            ? ENV_META[tab.environment].colorVar
            : "transparent";

          return (
            <div
              key={tab.id}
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
              className={`group relative flex h-7 max-w-48 min-w-24 shrink-0 cursor-pointer items-center gap-1.5 rounded-[var(--radius-sm)] border px-2 text-xs transition-colors ${
                isActive
                  ? "border-[var(--border-strong)] bg-[var(--bg-surface)] text-[var(--text-primary)]"
                  : "border-transparent bg-transparent text-[var(--text-secondary)] hover:bg-[var(--bg-surface)] hover:text-[var(--text-primary)]"
              }`}
            >
              {showEnvStripe && (
                <span
                  aria-hidden="true"
                  className="absolute top-0 right-1 left-1 h-[2px] rounded-full"
                  style={{ backgroundColor: envColor }}
                />
              )}
              <span
                aria-hidden="true"
                className="h-2 w-2 shrink-0 rounded-full"
                style={{ backgroundColor: engineColor }}
              />
              <span className="truncate">{tab.title}</span>
              {(tab.dirty || tab.stagedCount > 0) && (
                <span
                  aria-label="Unsaved or staged changes"
                  className="h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--status-warning)]"
                />
              )}
              <button
                type="button"
                aria-label={`Close ${tab.title}`}
                onClick={(e) => {
                  e.stopPropagation();
                  closeTab(tab.id);
                }}
                className="ml-auto inline-flex h-4 w-4 shrink-0 items-center justify-center rounded text-[var(--text-muted)] opacity-60 hover:bg-[var(--bg-elevated)] hover:text-[var(--text-primary)] hover:opacity-100 cursor-pointer"
              >
                <X className="h-3 w-3" />
              </button>
            </div>
          );
        })}

        <Tooltip content="New Query Tab" shortcutAction="tab.new">
          <Button
            variant="ghost"
            size="xs"
            aria-label="New Query Tab"
            onClick={handleNewTab}
          >
            <Plus className="h-3.5 w-3.5" />
          </Button>
        </Tooltip>
      </nav>

      {/* Right: Command Palette, Theme Toggle, Settings */}
      <div className="flex shrink-0 items-center gap-1">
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
          >
            <Settings className="h-3.5 w-3.5" />
          </Button>
        </Tooltip>
      </div>
    </header>
  );
}
