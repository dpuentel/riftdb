import { RotateCcw } from "lucide-react";
import { useState } from "react";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Input";
import { ResizableDialog } from "@/components/ui/ResizableDialog";
import {
  eventToChord,
  findShortcutConflict,
  formatShortcutForDisplay,
  SHORTCUT_DEFINITIONS,
  type ShortcutActionId,
} from "@/lib/shortcuts";
import {
  useSettingsStore,
  useToastStore,
  type ThemePreference,
} from "@/stores";

export interface SettingsModalProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

type SettingsTab = "appearance" | "execution" | "shortcuts";

export function SettingsModal({ open, onOpenChange }: SettingsModalProps) {
  const [activeTab, setActiveTab] = useState<SettingsTab>("appearance");
  const [recordingId, setRecordingId] = useState<ShortcutActionId | null>(null);

  const theme = useSettingsStore((s) => s.theme);
  const uiFontSize = useSettingsStore((s) => s.uiFontSize);
  const codeFontSize = useSettingsStore((s) => s.codeFontSize);
  const defaultExplorerLimit = useSettingsStore((s) => s.defaultExplorerLimit);
  const defaultEditorLimit = useSettingsStore((s) => s.defaultEditorLimit);
  const shortcuts = useSettingsStore((s) => s.shortcuts);

  const setTheme = useSettingsStore((s) => s.setTheme);
  const setUiFontSize = useSettingsStore((s) => s.setUiFontSize);
  const setCodeFontSize = useSettingsStore((s) => s.setCodeFontSize);
  const setDefaultLimits = useSettingsStore((s) => s.setDefaultLimits);
  const setShortcut = useSettingsStore((s) => s.setShortcut);
  const resetShortcuts = useSettingsStore((s) => s.resetShortcuts);
  const pushToast = useToastStore((s) => s.pushToast);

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

  return (
    <ResizableDialog
      modalId="settings-modal"
      open={open}
      onOpenChange={onOpenChange}
      heading="Settings"
      description="Customize RiftDB appearance, execution safety limits, and keyboard shortcuts."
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
                <div className="text-[11px] text-[var(--text-secondary)]">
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
                <div className="text-[11px] text-[var(--text-secondary)]">
                  Scales chrome controls and labels proportionally (11–16px).
                </div>
              </div>
              <Input
                id="ui-font-size-input"
                type="number"
                min={11}
                max={16}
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
                <div className="text-[11px] text-[var(--text-secondary)]">
                  Applies to query editor, DataGrid cells, and JSON trees (11–18px).
                </div>
              </div>
              <Input
                id="code-font-size-input"
                type="number"
                min={11}
                max={18}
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
                <div className="text-[11px] text-[var(--text-secondary)]">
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
                <div className="text-[11px] text-[var(--text-secondary)]">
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
              <span className="text-[11px] text-[var(--text-secondary)]">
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
                      <div className="text-[10px] text-[var(--text-muted)]">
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
                      className={`h-6 min-w-24 rounded-[var(--radius-sm)] border px-2 font-mono text-[11px] cursor-pointer ${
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
      </div>
    </ResizableDialog>
  );
}
