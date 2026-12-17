import { useEffect, useMemo, useState, type FormEvent } from "react";
import { TablePicker } from "@/components/editor";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Input";
import { ResizableDialog } from "@/components/ui/ResizableDialog";
import { inferPrimaryTableFromQuery } from "@/lib/tableTarget";
import { useToastStore, useWorkspaceStore } from "@/stores";
import type { ConnectionProfile, EngineKind, SavedQuery } from "@/types";

export interface SaveQueryModalProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  connection?: ConnectionProfile | null;
  connectionId: string | null;
  engine: EngineKind | null;
  defaultTitle: string;
  defaultFolderName?: string | null;
  defaultTargetTable?: string | null;
  queryBody: string;
  onSaved?: (saved: SavedQuery) => void;
}

export function SaveQueryModal({
  open,
  onOpenChange,
  connection = null,
  connectionId,
  engine,
  defaultTitle,
  defaultFolderName = null,
  defaultTargetTable = null,
  queryBody,
  onSaved,
}: SaveQueryModalProps) {
  const activeWorkspaceId = useWorkspaceStore((s) => s.activeWorkspaceId);
  const savedQueries = useWorkspaceStore((s) => s.savedQueries);
  const savedQueryFolders = useWorkspaceStore((s) => s.savedQueryFolders);
  const saveWorkspaceQuery = useWorkspaceStore((s) => s.saveWorkspaceQuery);
  const createSavedQueryFolder = useWorkspaceStore(
    (s) => s.createSavedQueryFolder,
  );
  const pushToast = useToastStore((s) => s.pushToast);

  const [title, setTitle] = useState(defaultTitle);
  const [folderName, setFolderName] = useState(defaultFolderName ?? "");
  const [targetTable, setTargetTable] = useState(defaultTargetTable ?? "");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const folderOptions = useMemo(() => {
    const set = new Set<string>(savedQueryFolders);
    for (const sq of savedQueries) {
      if (sq.folder_name?.trim()) {
        set.add(sq.folder_name.trim());
      }
    }
    return Array.from(set).sort((a, b) => a.localeCompare(b));
  }, [savedQueryFolders, savedQueries]);

  useEffect(() => {
    if (open) {
      setTitle(defaultTitle);
      setFolderName(defaultFolderName ?? "");
      setTargetTable(
        defaultTargetTable ?? inferPrimaryTableFromQuery(queryBody, engine) ?? "",
      );
      setError(null);
    }
  }, [open, defaultTitle, defaultFolderName, defaultTargetTable, queryBody, engine]);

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

    const trimmedFolder = folderName.trim() || null;
    const trimmedTable = targetTable.trim() || null;

    setSaving(true);
    setError(null);
    try {
      const saved = await saveWorkspaceQuery({
        id: "",
        workspace_id: activeWorkspaceId,
        connection_id: connectionId,
        folder_name: trimmedFolder,
        target_table: trimmedTable,
        title: trimmedTitle,
        engine: engine ?? "postgres",
        body: queryBody,
        created_at: "",
        updated_at: "",
      });
      if (trimmedFolder) {
        await createSavedQueryFolder(trimmedFolder);
      }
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
      defaultWidth={460}
      defaultHeight={360}
      minWidth={360}
      minHeight={300}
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

        <div className="space-y-1 text-xs">
          <span className="block font-medium text-[var(--text-secondary)]">
            Target Table (optional)
          </span>
          {connection && connection.engine !== "redis" ? (
            <TablePicker
              connection={connection}
              value={targetTable || null}
              onChange={(val) => setTargetTable(val ?? "")}
              placeholder="Select target table..."
              testIdPrefix="save-query-table-picker"
            />
          ) : (
            <Input
              data-testid="save-query-table-input"
              aria-label="Target Table"
              value={targetTable}
              onChange={(e) => setTargetTable(e.target.value)}
              placeholder="e.g. public.ledger"
              className="font-mono"
            />
          )}
        </div>

        <label className="block space-y-1 text-xs">
          <span className="font-medium text-[var(--text-secondary)]">
            Folder (optional)
          </span>
          <Input
            aria-label="Folder"
            list="save-query-folder-options"
            value={folderName}
            onChange={(e) => setFolderName(e.target.value)}
            placeholder="e.g. Analytics or Analytics/Daily"
          />
          <datalist id="save-query-folder-options">
            {folderOptions.map((opt) => (
              <option key={opt} value={opt} />
            ))}
          </datalist>
        </label>
      </form>
    </ResizableDialog>
  );
}
