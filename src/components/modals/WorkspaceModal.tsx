import { Check, Pencil, Plus, Trash2, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Input";
import { ResizableDialog } from "@/components/ui/ResizableDialog";
import { Tooltip } from "@/components/ui/Tooltip";
import { useToastStore, useWorkspaceStore } from "@/stores";

export interface WorkspaceModalProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  initialMode?: "create" | "manage";
}

export function WorkspaceModal({
  open,
  onOpenChange,
  initialMode = "manage",
}: WorkspaceModalProps) {
  const workspaces = useWorkspaceStore((s) => s.workspaces);
  const activeWorkspaceId = useWorkspaceStore((s) => s.activeWorkspaceId);
  const selectWorkspace = useWorkspaceStore((s) => s.selectWorkspace);
  const createNewWorkspace = useWorkspaceStore((s) => s.createNewWorkspace);
  const renameExistingWorkspace = useWorkspaceStore(
    (s) => s.renameExistingWorkspace,
  );
  const removeWorkspace = useWorkspaceStore((s) => s.removeWorkspace);
  const pushToast = useToastStore((s) => s.pushToast);

  const [newName, setNewName] = useState("");
  const [creating, setCreating] = useState(false);

  const [editingId, setEditingId] = useState<string | null>(null);
  const [editingName, setEditingName] = useState("");
  const [savingId, setSavingId] = useState<string | null>(null);

  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);

  const createInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!open) return;
    setNewName("");
    setEditingId(null);
    setEditingName("");
    setConfirmDeleteId(null);
    if (initialMode === "create") {
      const id = setTimeout(() => createInputRef.current?.focus(), 20);
      return () => clearTimeout(id);
    }
  }, [open, initialMode]);

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = newName.trim();
    if (!trimmed) {
      pushToast({
        variant: "warning",
        title: "Workspace name required",
        description: "Enter a name before creating a workspace.",
      });
      return;
    }

    setCreating(true);
    try {
      const created = await createNewWorkspace(trimmed);
      setNewName("");
      pushToast({
        variant: "success",
        title: "Workspace created",
        description: `Switched to "${created.name}".`,
      });
      if (initialMode === "create") {
        onOpenChange(false);
      }
    } catch (err) {
      pushToast({
        variant: "error",
        title: "Failed creating workspace",
        description: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setCreating(false);
    }
  };

  const handleRenameSubmit = async (workspaceId: string) => {
    const trimmed = editingName.trim();
    if (!trimmed) {
      pushToast({
        variant: "warning",
        title: "Workspace name required",
        description: "Workspace name cannot be empty.",
      });
      return;
    }

    setSavingId(workspaceId);
    try {
      const updated = await renameExistingWorkspace(workspaceId, trimmed);
      setEditingId(null);
      setEditingName("");
      pushToast({
        variant: "success",
        title: "Workspace renamed",
        description: `Renamed to "${updated.name}".`,
      });
    } catch (err) {
      pushToast({
        variant: "error",
        title: "Failed renaming workspace",
        description: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setSavingId(null);
    }
  };

  const handleDeleteConfirm = async (workspaceId: string, name: string) => {
    setDeletingId(workspaceId);
    try {
      await removeWorkspace(workspaceId);
      setConfirmDeleteId(null);
      pushToast({
        variant: "success",
        title: "Workspace deleted",
        description: `Removed "${name}".`,
      });
    } catch (err) {
      pushToast({
        variant: "error",
        title: "Failed deleting workspace",
        description: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setDeletingId(null);
    }
  };

  const canDelete = workspaces.length > 1;

  return (
    <ResizableDialog
      modalId="workspace-modal"
      open={open}
      onOpenChange={onOpenChange}
      heading={initialMode === "create" ? "New Workspace" : "Manage Workspaces"}
      description="Create isolated workspaces or switch, rename, and remove existing ones."
      defaultWidth={520}
      defaultHeight={440}
      minWidth={400}
      minHeight={320}
      footer={
        <Button
          type="button"
          variant="ghost"
          onClick={() => onOpenChange(false)}
        >
          Close
        </Button>
      }
    >
      <div className="space-y-4 text-xs">
        {/* Create New Workspace */}
        <form
          onSubmit={(e) => void handleCreate(e)}
          className="space-y-2 rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-base)] p-3"
        >
          <label
            htmlFor="new-workspace-name"
            className="block font-medium text-[var(--text-primary)]"
          >
            Create New Workspace
          </label>
          <div className="flex items-center gap-2">
            <Input
              ref={createInputRef}
              id="new-workspace-name"
              aria-label="New workspace name"
              value={newName}
              disabled={creating}
              onChange={(e) => setNewName(e.target.value)}
              placeholder="e.g., Production Ops, Analytics, Staging..."
              className="flex-1"
            />
            <Button
              type="submit"
              variant="primary"
              disabled={creating || !newName.trim()}
              data-testid="create-workspace-submit-btn"
            >
              <Plus className="h-3.5 w-3.5" />
              {creating ? "Creating…" : "Create Workspace"}
            </Button>
          </div>
        </form>

        {/* Existing Workspaces List */}
        <div className="space-y-2">
          <div className="flex items-center justify-between">
            <span className="font-medium text-[var(--text-primary)]">
              Workspaces ({workspaces.length})
            </span>
            <span className="text-[0.6875rem] text-[var(--text-muted)]">
              Each workspace isolates connections, folders, queries, and Git Sync.
            </span>
          </div>

          <div className="divide-y divide-[var(--border-subtle)] rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-base)]">
            {workspaces.map((ws) => {
              const isActive = ws.id === activeWorkspaceId;
              const isEditing = editingId === ws.id;
              const isConfirmingDelete = confirmDeleteId === ws.id;

              return (
                <div key={ws.id} className="space-y-2 px-3 py-2.5">
                  <div className="flex items-center justify-between gap-2">
                    {isEditing ? (
                      <div className="flex flex-1 items-center gap-1.5">
                        <Input
                          aria-label={`Rename ${ws.name}`}
                          value={editingName}
                          disabled={savingId === ws.id}
                          onChange={(e) => setEditingName(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === "Enter") {
                              e.preventDefault();
                              void handleRenameSubmit(ws.id);
                            } else if (e.key === "Escape") {
                              setEditingId(null);
                            }
                          }}
                          className="h-7 flex-1"
                        />
                        <Button
                          type="button"
                          variant="primary"
                          size="xs"
                          disabled={savingId === ws.id}
                          onClick={() => void handleRenameSubmit(ws.id)}
                          aria-label="Save workspace name"
                        >
                          <Check className="h-3 w-3" />
                          Save
                        </Button>
                        <Button
                          type="button"
                          variant="ghost"
                          size="xs"
                          onClick={() => setEditingId(null)}
                          aria-label="Cancel rename"
                        >
                          <X className="h-3 w-3" />
                        </Button>
                      </div>
                    ) : (
                      <>
                        <div className="flex min-w-0 items-center gap-2">
                          <span className="truncate font-medium text-[var(--text-primary)]">
                            {ws.name}
                          </span>
                          {isActive && (
                            <span className="rounded-[var(--radius-sm)] border border-[var(--accent)] bg-[var(--accent-soft)] px-1.5 py-0.5 font-mono text-[0.625rem] font-semibold text-[var(--accent)]">
                              Active
                            </span>
                          )}
                        </div>

                        <div className="flex shrink-0 items-center gap-1">
                          {!isActive && (
                            <Button
                              type="button"
                              variant="default"
                              size="xs"
                              onClick={() => {
                                void selectWorkspace(ws.id);
                              }}
                            >
                              Switch
                            </Button>
                          )}

                          <Tooltip content="Rename workspace">
                            <Button
                              type="button"
                              variant="ghost"
                              size="xs"
                              aria-label={`Rename workspace ${ws.name}`}
                              onClick={() => {
                                setConfirmDeleteId(null);
                                setEditingId(ws.id);
                                setEditingName(ws.name);
                              }}
                            >
                              <Pencil className="h-3 w-3" />
                            </Button>
                          </Tooltip>

                          <Tooltip
                            content={
                              canDelete
                                ? "Delete workspace"
                                : "Cannot delete the last remaining workspace"
                            }
                          >
                            <span className="inline-flex">
                              <Button
                                type="button"
                                variant="ghost"
                                size="xs"
                                disabled={!canDelete}
                                aria-label={`Delete workspace ${ws.name}`}
                                onClick={() => {
                                  setEditingId(null);
                                  setConfirmDeleteId(
                                    isConfirmingDelete ? null : ws.id,
                                  );
                                }}
                                className="text-[var(--status-danger)] hover:bg-[var(--status-danger-soft)]"
                              >
                                <Trash2 className="h-3 w-3" />
                              </Button>
                            </span>
                          </Tooltip>
                        </div>
                      </>
                    )}
                  </div>

                  {isConfirmingDelete && (
                    <div
                      role="alert"
                      className="flex flex-wrap items-center justify-between gap-2 rounded-[var(--radius-sm)] border border-[var(--status-danger)] bg-[var(--status-danger-soft)] px-2.5 py-1.5 text-[0.6875rem] text-[var(--status-danger)]"
                    >
                      <span>
                        Delete &ldquo;{ws.name}&rdquo; and all its local
                        connections/queries?
                      </span>
                      <div className="flex items-center gap-1.5">
                        <Button
                          type="button"
                          variant="ghost"
                          size="xs"
                          disabled={deletingId === ws.id}
                          onClick={() => setConfirmDeleteId(null)}
                        >
                          Cancel
                        </Button>
                        <Button
                          type="button"
                          variant="danger"
                          size="xs"
                          disabled={deletingId === ws.id}
                          onClick={() =>
                            void handleDeleteConfirm(ws.id, ws.name)
                          }
                          data-testid={`confirm-delete-ws-${ws.id}`}
                        >
                          {deletingId === ws.id
                            ? "Deleting…"
                            : "Confirm Delete"}
                        </Button>
                      </div>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      </div>
    </ResizableDialog>
  );
}
