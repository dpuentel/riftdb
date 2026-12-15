import * as Dialog from "@radix-ui/react-dialog";
import { X } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { useSettingsStore } from "@/stores/settingsStore";

export interface ResizableDialogProps {
  modalId: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  heading: string;
  description?: string;
  defaultWidth?: number;
  defaultHeight?: number;
  minWidth?: number;
  minHeight?: number;
  children: ReactNode;
  footer?: ReactNode;
}

export function ResizableDialog({
  modalId,
  open,
  onOpenChange,
  heading,
  description,
  defaultWidth = 640,
  defaultHeight = 480,
  minWidth = 420,
  minHeight = 320,
  children,
  footer,
}: ResizableDialogProps) {
  const storedSize = useSettingsStore((s) => s.modalSizes[modalId]);
  const setModalSize = useSettingsStore((s) => s.setModalSize);

  const [size, setSize] = useState<{ width: number; height: number }>({
    width: storedSize?.width ?? defaultWidth,
    height: storedSize?.height ?? defaultHeight,
  });

  const latestSizeRef = useRef(size);

  useEffect(() => {
    const next = {
      width: storedSize?.width ?? defaultWidth,
      height: storedSize?.height ?? defaultHeight,
    };
    setSize(next);
    latestSizeRef.current = next;
  }, [storedSize?.width, storedSize?.height, defaultWidth, defaultHeight, open]);

  const startResize = (
    axis: "x" | "y" | "xy",
    e: React.PointerEvent<HTMLDivElement>,
  ) => {
    e.preventDefault();
    e.stopPropagation();

    const startX = e.clientX;
    const startY = e.clientY;
    const startW = latestSizeRef.current.width;
    const startH = latestSizeRef.current.height;
    const maxW = Math.max(minWidth, window.innerWidth - 32);
    const maxH = Math.max(minHeight, window.innerHeight - 32);

    const onMove = (moveEvent: PointerEvent) => {
      if (
        !Number.isFinite(moveEvent.clientX) ||
        !Number.isFinite(moveEvent.clientY)
      ) {
        return;
      }
      const dx = moveEvent.clientX - startX;
      const dy = moveEvent.clientY - startY;
      const next = {
        width:
          axis === "x" || axis === "xy"
            ? Math.min(maxW, Math.max(minWidth, startW + dx))
            : startW,
        height:
          axis === "y" || axis === "xy"
            ? Math.min(maxH, Math.max(minHeight, startH + dy))
            : startH,
      };
      latestSizeRef.current = next;
      setSize(next);
    };

    const onUp = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      setModalSize(modalId, latestSizeRef.current);
    };

    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  };

  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-40 bg-black/55" />
        <Dialog.Content
          data-testid={`resizable-dialog-${modalId}`}
          style={{ width: `${size.width}px`, height: `${size.height}px` }}
          className="fixed top-1/2 left-1/2 z-50 flex max-h-[calc(100vh-2rem)] max-w-[calc(100vw-2rem)] -translate-x-1/2 -translate-y-1/2 flex-col overflow-hidden rounded-[var(--radius-lg)] border border-[var(--border-strong)] bg-[var(--bg-surface)] text-[var(--text-primary)]"
        >
          <div className="flex h-10 shrink-0 items-center justify-between border-b border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-4">
            <div className="min-w-0">
              <Dialog.Title className="truncate text-xs font-semibold text-[var(--text-primary)]">
                {heading}
              </Dialog.Title>
              {description && (
                <Dialog.Description className="truncate text-[0.6875rem] text-[var(--text-secondary)]">
                  {description}
                </Dialog.Description>
              )}
            </div>
            <Dialog.Close asChild>
              <button
                type="button"
                aria-label="Close dialog"
                className="inline-flex h-6 w-6 items-center justify-center rounded-[var(--radius-sm)] text-[var(--text-secondary)] hover:bg-[var(--bg-surface)] hover:text-[var(--text-primary)] cursor-pointer"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </Dialog.Close>
          </div>

          <div className="min-h-0 flex-1 overflow-auto p-4">{children}</div>

          {footer && (
            <div className="flex shrink-0 items-center justify-end gap-2 border-t border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-4 py-2">
              {footer}
            </div>
          )}

          {/* Edge & corner resize handles */}
          <div
            role="separator"
            aria-orientation="vertical"
            data-testid={`resize-east-${modalId}`}
            onPointerDown={(e) => startResize("x", e)}
            className="absolute top-2 right-0 bottom-3 w-1.5 cursor-ew-resize"
          />
          <div
            role="separator"
            aria-orientation="horizontal"
            data-testid={`resize-south-${modalId}`}
            onPointerDown={(e) => startResize("y", e)}
            className="absolute right-3 bottom-0 left-2 h-1.5 cursor-ns-resize"
          />
          <div
            role="separator"
            data-testid={`resize-corner-${modalId}`}
            onPointerDown={(e) => startResize("xy", e)}
            className="absolute right-0 bottom-0 h-3 w-3 cursor-nwse-resize"
          />
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
