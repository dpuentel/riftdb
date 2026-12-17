import * as RadixTooltip from "@radix-ui/react-tooltip";
import type { ReactNode } from "react";
import {
  formatShortcutForDisplay,
  type ShortcutActionId,
} from "@/lib/shortcuts";
import { useSettingsStore } from "@/stores/settingsStore";

export const TooltipProvider = RadixTooltip.Provider;

export interface TooltipProps {
  content: ReactNode;
  shortcutAction?: ShortcutActionId;
  side?: "top" | "right" | "bottom" | "left";
  children: ReactNode;
}

export function Tooltip({
  content,
  shortcutAction,
  side = "bottom",
  children,
}: TooltipProps) {
  const chord = useSettingsStore((state) =>
    shortcutAction ? state.shortcuts[shortcutAction] : undefined,
  );
  const shortcutLabel = chord ? formatShortcutForDisplay(chord) : "";

  return (
    <RadixTooltip.Root>
      <RadixTooltip.Trigger asChild>{children}</RadixTooltip.Trigger>
      <RadixTooltip.Portal>
        <RadixTooltip.Content
          side={side}
          sideOffset={6}
          className="z-50 flex max-w-md items-center gap-2 rounded-[var(--radius-sm)] border border-[var(--border-strong)] bg-[var(--bg-elevated)] px-2 py-1 text-xs text-[var(--text-primary)] shadow-md"
        >
          {typeof content === "string" ? <span>{content}</span> : content}
          {shortcutLabel && (
            <kbd className="rounded border border-[var(--border-subtle)] bg-[var(--bg-base)] px-1 py-0.5 font-mono text-[0.6875rem] text-[var(--text-secondary)]">
              {shortcutLabel}
            </kbd>
          )}
        </RadixTooltip.Content>
      </RadixTooltip.Portal>
    </RadixTooltip.Root>
  );
}
