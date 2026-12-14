import { useEffect, useState, type FormEvent } from "react";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Input";
import { ResizableDialog } from "@/components/ui/ResizableDialog";
import { useToastStore, useWorkspaceStore } from "@/stores";
import type { EngineKind, SavedQuery } from "@/types";

export interface SaveQueryModalProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  connectionId: string | null;
  engine: EngineKind | null;
  defaultTitle: string;
  queryBody: string;
  onSaved?: (saved: SavedQuery) => void;
}

export function SaveQueryModal({
  open,
  onOpenChange,
  connectionId,
  engine,
  defaultTitle,
  queryBody,
  onSaved,
}: SaveQueryModalProps) {
  const activeWorkspaceId = useWorkspaceStore((s) => s.activeWorkspaceId);
  const saveWorkspaceQuery = useWorkspaceStore((s) => s.saveWorkspaceQuery);
  const pushToast = useToastStore((s) => s.pushToast);

  const [title, setTitle] = useState(defaultTitle);
  const [folderName, setFolderName] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (open) {
      setTitle(defaultTitle);
      setFolderName("");
      setError(null);
    }
  }, [open, defaultTitle]);

  const handleSubmit = async (ev: FormEvent) => {
    ev.preventDefault();
    const trimmedTitle = title.trim();
    if (!trimmedTitle) {
      setError("Query title cannot be empty.");
      return;
    }
    if (!activeWorkspaceId) {
      setError("No active workspace selected.");
      return;
    }

    setSaving(true);
    setError(null);
    try {
      const saved = await saveWorkspaceQuery({
        id: "",
        workspace_id: activeWorkspaceId,
        connection_id: connectionId,
        folder_name: folderName.trim() || null,
        title: trimmedTitle,
        engine: engine ?? "postgres",
        body: queryBody,
        created_at: "",
        updated_at: "",
      });
      pushToast({
        variant: "success",
        title: "Query saved",
        description: saved.title,
      });
      onSaved?.(saved);
      onOpenChange(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  };

  return (
    <ResizableDialog
      modalId="save-query-modal"
      open={open}
      onOpenChange={onOpenChange}
      heading="Save Query"
      description="Store this query in the active workspace for quick reuse."
      defaultWidth={440}
      defaultHeight={280}
      minWidth={360}
      minHeight={240}
      footer={
        <>
          <Button
            variant="ghost"
            disabled={saving}
            onClick={() => onOpenChange(false)}
          >
            Cancel
          </Button>
          <Button
            variant="primary"
            type="submit"
            form="save-query-form"
            disabled={saving}
          >
            {saving ? "Saving..." : "Save Query"}
          </Button>
        </>
      }
    >
      <form
        id="save-query-form"
        onSubmit={(e) => void handleSubmit(e)}
        className="space-y-3"
      >
        {error && (
          <div
            role="alert"
            className="rounded-[var(--radius-sm)] border border-[var(--status-danger)] bg-[var(--status-danger-soft)] px-2.5 py-1.5 text-xs text-[var(--status-danger)]"
          >
            {error}
          </div>
        )}

        <label className="block space-y-1 text-xs">
          <span className="font-medium text-[var(--text-secondary)]">
            Query Title
          </span>
          <Input
            autoFocus
            data-testid="save-query-title-input"
            aria-label="Query Title"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            placeholder="e.g. Monthly Ledger Audit"
          />
        </label>

        <label className="block space-y-1 text-xs">
          <span className="font-medium text-[var(--text-secondary)]">
            Folder (optional)
          </span>
          <Input
            aria-label="Folder"
            value={folderName}
            onChange={(e) => setFolderName(e.target.value)}
            placeholder="e.g. Analytics"
          />
        </label>
      </form>
    </ResizableDialog>
  );
}
