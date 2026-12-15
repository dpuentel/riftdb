import { AlertTriangle } from "lucide-react";
import { EngineBadge, EnvBadge } from "@/components/ui/Badges";
import { Button } from "@/components/ui/Button";
import { ResizableDialog } from "@/components/ui/ResizableDialog";
import type { ConnectionProfile } from "@/types";

export interface DestructiveGuardModalProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  connection: ConnectionProfile | null;
  sqlText: string;
  reason: string;
  submitting?: boolean;
  onConfirm: () => void;
}

export function DestructiveGuardModal({
  open,
  onOpenChange,
  connection,
  sqlText,
  reason,
  submitting = false,
  onConfirm,
}: DestructiveGuardModalProps) {
  return (
    <ResizableDialog
      modalId="destructive-guard-modal"
      open={open}
      onOpenChange={onOpenChange}
      heading="Confirm Destructive Statement"
      description="Explicit approval required before executing destructive operations on protected environments."
      defaultWidth={540}
      defaultHeight={340}
      minWidth={420}
      minHeight={260}
      footer={
        <>
          <Button
            variant="danger"
            disabled={submitting}
            onClick={onConfirm}
            data-testid="destructive-confirm-btn"
          >
            {submitting ? "Executing..." : "Execute Destructive Query"}
          </Button>
          <Button
            variant="default"
            autoFocus
            disabled={submitting}
            onClick={() => onOpenChange(false)}
          >
            Cancel
          </Button>
        </>
      }
    >
      <div className="space-y-3">
        <div
          role="alert"
          className="flex items-start gap-2 rounded-[var(--radius-md)] border border-[var(--status-danger)] bg-[var(--status-danger-soft)] p-3 text-xs text-[var(--status-danger)]"
        >
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
          <div className="space-y-1">
            <p className="font-medium">{reason}</p>
            {connection && (
              <div className="flex items-center gap-1.5 pt-0.5">
                <EngineBadge engine={connection.engine} />
                <span className="font-medium text-[var(--text-primary)]">
                  {connection.name}
                </span>
                <EnvBadge environment={connection.environment} />
              </div>
            )}
          </div>
        </div>

        <div>
          <p className="mb-1 text-[0.6875rem] font-medium uppercase tracking-wider text-[var(--text-muted)]">
            Statement Preview
          </p>
          <pre
            data-testid="destructive-guard-sql"
            className="max-h-40 overflow-auto rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-base)] p-2.5 font-mono text-xs whitespace-pre-wrap break-words text-[var(--text-primary)]"
          >
            {sqlText}
          </pre>
        </div>
      </div>
    </ResizableDialog>
  );
}
