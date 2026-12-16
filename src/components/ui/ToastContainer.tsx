import {
  AlertCircle,
  AlertTriangle,
  CheckCircle2,
  Info,
  X,
} from "lucide-react";
import { useEffect, useState } from "react";
import {
  useToastStore,
  type ToastAction,
  type ToastItem,
  type ToastVariant,
} from "@/stores/toastStore";

const VARIANT_META: Record<
  ToastVariant,
  { color: string; border: string; Icon: typeof Info }
> = {
  info: {
    color: "var(--accent)",
    border: "border-l-[var(--accent)]",
    Icon: Info,
  },
  success: {
    color: "var(--status-success)",
    border: "border-l-[var(--status-success)]",
    Icon: CheckCircle2,
  },
  warning: {
    color: "var(--status-warning)",
    border: "border-l-[var(--status-warning)]",
    Icon: AlertTriangle,
  },
  error: {
    color: "var(--status-danger)",
    border: "border-l-[var(--status-danger)]",
    Icon: AlertCircle,
  },
};

function actionClasses(variant: ToastAction["variant"] = "secondary"): string {
  switch (variant) {
    case "primary":
      return "border border-[var(--accent)] bg-[var(--accent)] text-[var(--accent-fg)] hover:bg-[var(--accent-hover)]";
    case "ghost":
      return "border border-transparent bg-transparent text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]";
    default:
      return "border border-[var(--border-subtle)] bg-[var(--bg-elevated)] text-[var(--accent)] hover:border-[var(--accent)]";
  }
}

function ToastCard({ toast }: { toast: ToastItem }) {
  const dismissToast = useToastStore((s) => s.dismissToast);
  const [paused, setPaused] = useState(false);

  useEffect(() => {
    if (paused || toast.durationMs <= 0) return;
    const timer = window.setTimeout(() => {
      dismissToast(toast.id);
    }, toast.durationMs);
    return () => window.clearTimeout(timer);
  }, [paused, toast.id, toast.durationMs, dismissToast]);

  const { color, border, Icon } = VARIANT_META[toast.variant];
  const isAlert = toast.variant === "warning" || toast.variant === "error";
  const allActions: ToastAction[] = toast.actions?.length
    ? toast.actions
    : toast.action
      ? [toast.action]
      : [];

  return (
    <div
      role={isAlert ? "alert" : "status"}
      aria-live={isAlert ? "assertive" : "polite"}
      onMouseEnter={() => setPaused(true)}
      onMouseLeave={() => setPaused(false)}
      className={`pointer-events-auto flex w-[23rem] max-w-[calc(100vw-2rem)] items-start gap-2.5 rounded-lg border border-[var(--border-subtle)] border-l-[3px] bg-[var(--bg-surface)] px-3 py-2.5 text-xs text-[var(--text-primary)] shadow-xl ${border}`}
    >
      <Icon className="mt-0.5 h-4 w-4 shrink-0" style={{ color }} />
      <div className="min-w-0 flex-1">
        <div className="font-medium leading-snug">{toast.title}</div>
        {toast.description && (
          <div className="mt-0.5 break-words text-[0.75rem] leading-snug text-[var(--text-secondary)]">
            {toast.description}
          </div>
        )}
        {allActions.length > 0 && (
          <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
            {allActions.map((act) => (
              <button
                key={act.label}
                type="button"
                onClick={() => {
                  act.onClick();
                  if (!act.keepOpen) {
                    dismissToast(toast.id);
                  }
                }}
                className={`rounded px-2 py-0.5 text-[0.6875rem] font-medium transition-colors cursor-pointer ${actionClasses(act.variant)}`}
              >
                {act.label}
              </button>
            ))}
          </div>
        )}
      </div>
      <button
        type="button"
        aria-label="Dismiss notification"
        onClick={() => dismissToast(toast.id)}
        className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded text-[var(--text-muted)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] cursor-pointer"
      >
        <X className="h-3.5 w-3.5" />
      </button>
    </div>
  );
}

export function ToastContainer() {
  const toasts = useToastStore((s) => s.toasts);
  if (toasts.length === 0) return null;

  return (
    <section
      aria-label="Notifications"
      className="pointer-events-none fixed right-4 bottom-8 z-50 flex flex-col gap-2"
    >
      {toasts.map((toast) => (
        <ToastCard key={toast.id} toast={toast} />
      ))}
    </section>
  );
}
