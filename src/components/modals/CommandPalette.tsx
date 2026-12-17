import * as Dialog from "@radix-ui/react-dialog";
import { Command, Database, FileCode2, Search } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { formatShortcutForDisplay, type ShortcutActionId } from "@/lib/shortcuts";
import { useSettingsStore, useTabsStore, useWorkspaceStore } from "@/stores";

export interface CommandPaletteItem {
  id: string;
  group: "Actions" | "Connections" | "Saved Queries";
  label: string;
  detail?: string;
  shortcutAction?: ShortcutActionId;
  onSelect: () => void;
}

export interface CommandPaletteProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onOpenSettings: () => void;
  onOpenWorkspacePortability?: () => void;
  onOpenCreateWorkspace?: () => void;
  onOpenManageWorkspaces?: () => void;
  onOpenDecoderScripts?: () => void;
  onOpenGitSync?: () => void;
  onNewConnection: () => void;
}

export function CommandPalette({
  open,
  onOpenChange,
  onOpenSettings,
  onOpenWorkspacePortability,
  onOpenCreateWorkspace,
  onOpenManageWorkspaces,
  onOpenDecoderScripts,
  onOpenGitSync,
  onNewConnection,
}: CommandPaletteProps) {
  const [query, setQuery] = useState("");
  const [selectedIndex, setSelectedIndex] = useState(0);

  const shortcuts = useSettingsStore((s) => s.shortcuts);
  const toggleTheme = useSettingsStore((s) => s.toggleTheme);
  const toggleSidebar = useSettingsStore((s) => s.toggleSidebar);
  const connections = useWorkspaceStore((s) => s.connections);
  const savedQueries = useWorkspaceStore((s) => s.savedQueries);
  const openNewQueryTab = useTabsStore((s) => s.openNewQueryTab);
  const openSavedQueryTab = useTabsStore((s) => s.openSavedQueryTab);
  const openSchemaDiffTab = useTabsStore((s) => s.openSchemaDiffTab);
  const openErDiagramTab = useTabsStore((s) => s.openErDiagramTab);
  const openMonitorTab = useTabsStore((s) => s.openMonitorTab);

  const items = useMemo<CommandPaletteItem[]>(() => {
    const actionItems: CommandPaletteItem[] = [
      {
        id: "action.new-connection",
        group: "Actions",
        label: "New Connection",
        onSelect: () => onNewConnection(),
      },
      {
        id: "action.new-tab",
        group: "Actions",
        label: "New Query Tab",
        shortcutAction: "tab.new",
        onSelect: () => openNewQueryTab(connections[0] ?? null),
      },
      {
        id: "action.toggle-sidebar",
        group: "Actions",
        label: "Toggle Sidebar",
        shortcutAction: "sidebar.toggle",
        onSelect: () => toggleSidebar(),
      },
      {
        id: "action.toggle-theme",
        group: "Actions",
        label: "Toggle Dark / Light Theme",
        onSelect: () => toggleTheme(),
      },
      {
        id: "action.schema-diff",
        group: "Actions",
        label: "Compare Schemas (Schema Diff)",
        onSelect: () => {
          const sqlConns = connections.filter(
            (c) =>
              c.engine === "postgres" ||
              c.engine === "mysql" ||
              c.engine === "mariadb",
          );
          openSchemaDiffTab(sqlConns[0] ?? null, sqlConns[1] ?? sqlConns[0] ?? null);
        },
      },
      {
        id: "action.er-diagram",
        group: "Actions",
        label: "Open ER Diagram",
        onSelect: () => {
          const sqlConn = connections.find(
            (c) =>
              c.engine === "postgres" ||
              c.engine === "mysql" ||
              c.engine === "mariadb",
          );
          if (sqlConn) openErDiagramTab(sqlConn);
        },
      },
      {
        id: "action.monitor-overview",
        group: "Actions",
        label: "Open Database Monitor (Workspace Overview)",
        onSelect: () => openMonitorTab(null),
      },
      ...(connections.length > 0
        ? [
            {
              id: "action.monitor-first",
              group: "Actions" as const,
              label: `Monitor Connection: ${connections[0]!.name}`,
              onSelect: () => openMonitorTab(connections[0]!),
            },
          ]
        : []),
      {
        id: "action.settings",
        group: "Actions",
        label: "Open Settings",
        shortcutAction: "settings.open",
        onSelect: () => onOpenSettings(),
      },
      ...(onOpenCreateWorkspace
        ? [
            {
              id: "action.workspace-create",
              group: "Actions" as const,
              label: "New Workspace",
              onSelect: () => onOpenCreateWorkspace(),
            },
          ]
        : []),
      ...(onOpenManageWorkspaces
        ? [
            {
              id: "action.workspace-manage",
              group: "Actions" as const,
              label: "Manage Workspaces",
              onSelect: () => onOpenManageWorkspaces(),
            },
          ]
        : []),
      ...(onOpenDecoderScripts
        ? [
            {
              id: "action.decoder-scripts",
              group: "Actions" as const,
              label: "Manage Column Decoders (Base64 / JS / TS)",
              onSelect: () => onOpenDecoderScripts(),
            },
          ]
        : []),
      ...(onOpenWorkspacePortability
        ? [
            {
              id: "action.workspace-portability",
              group: "Actions" as const,
              label: "Export / Import Workspace JSON",
              onSelect: () => onOpenWorkspacePortability(),
            },
          ]
        : []),
      ...(onOpenGitSync
        ? [
            {
              id: "action.workspace-git-sync",
              group: "Actions" as const,
              label: "Workspace Git Sync",
              onSelect: () => onOpenGitSync(),
            },
          ]
        : []),
    ];

    const connItems: CommandPaletteItem[] = connections.map((c) => ({
      id: `conn.${c.id}`,
      group: "Connections",
      label: `Open Query: ${c.name}`,
      detail: `${c.engine.toUpperCase()} · ${c.environment.toUpperCase()}`,
      onSelect: () => openNewQueryTab(c),
    }));

    const queryItems: CommandPaletteItem[] = savedQueries.map((sq) => ({
      id: `sq.${sq.id}`,
      group: "Saved Queries",
      label: sq.title,
      detail: sq.folder_name ?? sq.engine.toUpperCase(),
      onSelect: () => {
        const conn =
          connections.find((c) => c.id === sq.connection_id) ?? null;
        openSavedQueryTab(sq, conn);
      },
    }));

    return [...actionItems, ...connItems, ...queryItems];
  }, [
    connections,
    savedQueries,
    openNewQueryTab,
    openSavedQueryTab,
    openSchemaDiffTab,
    openErDiagramTab,
    openMonitorTab,
    toggleSidebar,
    toggleTheme,
    onOpenSettings,
    onOpenWorkspacePortability,
    onOpenCreateWorkspace,
    onOpenManageWorkspaces,
    onOpenDecoderScripts,
    onOpenGitSync,
    onNewConnection,
  ]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return items;
    return items.filter(
      (item) =>
        item.label.toLowerCase().includes(q) ||
        (item.detail?.toLowerCase().includes(q) ?? false) ||
        item.group.toLowerCase().includes(q),
    );
  }, [items, query]);

  useEffect(() => {
    if (open) {
      setQuery("");
      setSelectedIndex(0);
    }
  }, [open]);

  useEffect(() => {
    setSelectedIndex(0);
  }, [query]);

  const runItem = (item: CommandPaletteItem | undefined) => {
    if (!item) return;
    onOpenChange(false);
    item.onSelect();
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setSelectedIndex((idx) =>
        filtered.length === 0 ? 0 : (idx + 1) % filtered.length,
      );
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setSelectedIndex((idx) =>
        filtered.length === 0
          ? 0
          : (idx - 1 + filtered.length) % filtered.length,
      );
    } else if (e.key === "Enter") {
      e.preventDefault();
      runItem(filtered[selectedIndex]);
    }
  };

  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-40 bg-black/55 backdrop-blur-[1px] overscroll-contain" />
        <Dialog.Content
          aria-label="Command Palette"
          className="fixed inset-x-0 top-[16%] z-50 mx-auto w-[560px] max-w-[calc(100vw-2rem)] overflow-hidden rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-2xl overscroll-contain"
        >
          <Dialog.Title className="sr-only">Command Palette</Dialog.Title>
          <Dialog.Description className="sr-only">
            Search commands, connections, and saved queries.
          </Dialog.Description>

          <div className="flex h-10 items-center gap-2 border-b border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-3">
            <Search className="h-3.5 w-3.5 shrink-0 text-[var(--accent)]" />
            <input
              autoFocus
              data-testid="command-palette-input"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={handleKeyDown}
              placeholder="Type a command, connection, or saved query..."
              className="h-full w-full bg-transparent text-xs text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none"
            />
          </div>

          <div className="max-h-80 overflow-y-auto p-1.5 rift-scroll">
            {filtered.map((item, idx) => {
              const selected = idx === selectedIndex;
              const chord = item.shortcutAction
                ? shortcuts[item.shortcutAction]
                : undefined;

              return (
                <button
                  key={item.id}
                  type="button"
                  data-selected={selected ? "true" : "false"}
                  onMouseEnter={() => setSelectedIndex(idx)}
                  onClick={() => runItem(item)}
                  className={`flex h-8 w-full items-center gap-2 rounded-[var(--radius-sm)] px-2.5 text-left text-xs cursor-pointer ${
                    selected
                      ? "bg-[var(--accent-soft)] text-[var(--text-primary)]"
                      : "text-[var(--text-secondary)] hover:bg-[var(--bg-elevated)]"
                  }`}
                >
                  {item.group === "Connections" ? (
                    <Database className="h-3.5 w-3.5 shrink-0 text-[var(--accent)]" />
                  ) : item.group === "Saved Queries" ? (
                    <FileCode2 className="h-3.5 w-3.5 shrink-0 text-[var(--status-info)]" />
                  ) : (
                    <Command className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" />
                  )}
                  <span className="truncate font-medium">{item.label}</span>
                  {item.detail && (
                    <span className="ml-2 shrink-0 font-mono text-[0.625rem] text-[var(--text-muted)]">
                      {item.detail}
                    </span>
                  )}
                  {chord && (
                    <kbd className="ml-auto shrink-0 rounded border border-[var(--border-subtle)] bg-[var(--bg-base)] px-1.5 py-0.5 font-mono text-[0.625rem] text-[var(--text-secondary)]">
                      {formatShortcutForDisplay(chord)}
                    </kbd>
                  )}
                </button>
              );
            })}

            {filtered.length === 0 && (
              <p className="px-3 py-6 text-center text-xs text-[var(--text-muted)]">
                No matching commands found.
              </p>
            )}
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
