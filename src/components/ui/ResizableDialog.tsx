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
    width: Math.round(storedSize?.width ?? defaultWidth),
    height: Math.round(storedSize?.height ?? defaultHeight),
  });

  const latestSizeRef = useRef(size);

  useEffect(() => {
    const next = {
      width: Math.round(storedSize?.width ?? defaultWidth),
      height: Math.round(storedSize?.height ?? defaultHeight),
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
            ? Math.round(Math.min(maxW, Math.max(minWidth, startW + dx)))
            : startW,
        height:
          axis === "y" || axis === "xy"
            ? Math.round(Math.min(maxH, Math.max(minHeight, startH + dy)))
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
        <Dialog.Overlay className="fixed inset-0 z-40 bg-black/55 backdrop-blur-[1px] overscroll-contain" />
        <Dialog.Content
          data-testid={`resizable-dialog-${modalId}`}
          style={{
            width: `${Math.round(size.width)}px`,
            height: `${Math.round(size.height)}px`,
          }}
          className="fixed inset-0 z-50 m-auto flex max-h-[calc(100vh-2rem)] max-w-[calc(100vw-2rem)] flex-col overflow-hidden rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-2xl overscroll-contain focus:outline-none"
        >
          <div className="flex min-h-12 shrink-0 items-start justify-between gap-3 border-b border-[var(--border-subtle)] bg-[var(--bg-surface)] px-4 py-3">
            <div className="min-w-0">
              <Dialog.Title className="truncate text-sm font-semibold tracking-tight text-[var(--text-primary)]">
                {heading}
              </Dialog.Title>
              {description && (
                <Dialog.Description className="mt-0.5 truncate text-xs text-[var(--text-secondary)]">
                  {description}
                </Dialog.Description>
              )}
            </div>
            <Dialog.Close asChild>
              <button
                type="button"
                aria-label="Close dialog"
                className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] cursor-pointer"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </Dialog.Close>
          </div>

          <div className="min-h-0 flex-1 overflow-y-auto p-4 rift-scroll">
            {children}
          </div>

          {footer && (
            <div className="flex shrink-0 items-center justify-end gap-2 border-t border-[var(--border-subtle)] bg-[var(--bg-surface)] px-4 py-2.5">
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
            aria-label="Resize dialog"
            data-testid={`resize-corner-${modalId}`}
            onPointerDown={(e) => startResize("xy", e)}
            className="absolute right-0.5 bottom-0.5 flex h-4 w-4 cursor-nwse-resize items-end justify-end p-0.5 text-[var(--text-muted)] transition-colors hover:text-[var(--accent)] select-none"
          >
            <svg
              width="10"
              height="10"
              viewBox="0 0 10 10"
              fill="none"
              aria-hidden="true"
            >
              <path
                d="M9 1L1 9M9 5L5 9"
                stroke="currentColor"
                strokeWidth="1.25"
                strokeLinecap="round"
              />
            </svg>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
