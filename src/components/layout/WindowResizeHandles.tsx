import {
  startWindowResizeDragging,
  type WindowResizeDirection,
} from "@/lib/tauri";

export interface WindowResizeHandlesProps {
  enabled: boolean;
}

const RESIZE_HANDLES: ReadonlyArray<{
  direction: WindowResizeDirection;
  className: string;
}> = [
  {
    direction: "North",
    className: "fixed top-0 right-2 left-2 z-50 h-[3px] cursor-n-resize",
  },
  {
    direction: "South",
    className: "fixed right-2 bottom-0 left-2 z-50 h-[4px] cursor-s-resize",
  },
  {
    direction: "West",
    className: "fixed top-2 bottom-2 left-0 z-50 w-[4px] cursor-w-resize",
  },
  {
    direction: "East",
    className: "fixed top-2 right-0 bottom-2 z-50 w-[4px] cursor-e-resize",
  },
  {
    direction: "NorthWest",
    className: "fixed top-0 left-0 z-50 h-2 w-2 cursor-nw-resize",
  },
  {
    direction: "NorthEast",
    className: "fixed top-0 right-0 z-50 h-1.5 w-1.5 cursor-ne-resize",
  },
  {
    direction: "SouthWest",
    className: "fixed bottom-0 left-0 z-50 h-2 w-2 cursor-sw-resize",
  },
  {
    direction: "SouthEast",
    className: "fixed right-0 bottom-0 z-50 h-2 w-2 cursor-se-resize",
  },
];

export function WindowResizeHandles({ enabled }: WindowResizeHandlesProps) {
  if (!enabled) return null;

  return (
    <div data-testid="window-resize-handles" aria-hidden="true">
      {RESIZE_HANDLES.map((handle) => (
        <div
          key={handle.direction}
          data-resize-direction={handle.direction}
          onPointerDown={(e) => {
            if (e.button !== 0) return;
            e.preventDefault();
            void startWindowResizeDragging(handle.direction);
          }}
          className={handle.className}
        />
      ))}
    </div>
  );
}
