import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { TopBar } from "@/components/layout/TopBar";
import { TooltipProvider } from "@/components/ui";
import * as tauri from "@/lib/tauri";
import { useToastStore, useWorkspaceStore } from "@/stores";
import { WorkspaceModal } from "./WorkspaceModal";

function renderWithProviders(ui: React.ReactNode) {
  return render(<TooltipProvider>{ui}</TooltipProvider>);
}

describe("WorkspaceModal & TopBar Workspace Actions", () => {
  beforeEach(async () => {
    tauri.__resetMockBackend();
    useToastStore.getState().clearToasts();
    await useWorkspaceStore.getState().hydrateWorkspace();
  });

  it("creates, switches, renames, and deletes workspaces while guarding the last remaining workspace", async () => {
    const onOpenChange = vi.fn();

    renderWithProviders(
      <WorkspaceModal open onOpenChange={onOpenChange} initialMode="manage" />,
    );

    expect(screen.getByText("Workspaces (1)")).toBeInTheDocument();
    const deleteSingleBtn = screen.getByLabelText(
      /Delete workspace Default Workspace/i,
    );
    expect(deleteSingleBtn).toBeDisabled();

    // Create a second workspace
    fireEvent.change(screen.getByLabelText("New workspace name"), {
      target: { value: "Production Ops" },
    });
    fireEvent.click(screen.getByTestId("create-workspace-submit-btn"));

    await waitFor(() => {
      expect(screen.getByText("Workspaces (2)")).toBeInTheDocument();
    });
    expect(screen.getByText("Production Ops")).toBeInTheDocument();

    const prodWs = useWorkspaceStore
      .getState()
      .workspaces.find((w) => w.name === "Production Ops")!;
    expect(useWorkspaceStore.getState().activeWorkspaceId).toBe(prodWs.id);

    // Rename the newly created workspace
    fireEvent.click(screen.getByLabelText("Rename workspace Production Ops"));
    const renameInput = screen.getByLabelText("Rename Production Ops");
    fireEvent.change(renameInput, { target: { value: "Platform Ops" } });
    fireEvent.click(screen.getByLabelText("Save workspace name"));

    await waitFor(() => {
      expect(screen.getByText("Platform Ops")).toBeInTheDocument();
    });

    // Delete via inline confirmation
    fireEvent.click(screen.getByLabelText("Delete workspace Platform Ops"));
    fireEvent.click(screen.getByTestId(`confirm-delete-ws-${prodWs.id}`));

    await waitFor(() => {
      expect(screen.getByText("Workspaces (1)")).toBeInTheDocument();
    });
    expect(screen.queryByText("Platform Ops")).not.toBeInTheDocument();
    expect(
      screen.getByLabelText(/Delete workspace Default Workspace/i),
    ).toBeDisabled();
  });

  it("exposes New Workspace and Manage Workspaces in TopBar workspace switcher", async () => {
    const onOpenCreateWorkspace = vi.fn();
    const onOpenManageWorkspaces = vi.fn();

    renderWithProviders(
      <TopBar
        onOpenCommandPalette={vi.fn()}
        onOpenSettings={vi.fn()}
        onOpenCreateWorkspace={onOpenCreateWorkspace}
        onOpenManageWorkspaces={onOpenManageWorkspaces}
      />,
    );

    const switcher = screen.getByTestId("workspace-switcher");
    fireEvent.pointerDown(switcher, { button: 0, ctrlKey: false });
    fireEvent.click(switcher);

    const createItem = await screen.findByText("New Workspace…");
    fireEvent.click(createItem);
    expect(onOpenCreateWorkspace).toHaveBeenCalledTimes(1);

    fireEvent.pointerDown(switcher, { button: 0, ctrlKey: false });
    fireEvent.click(switcher);

    const manageItem = await screen.findByText("Manage Workspaces…");
    fireEvent.click(manageItem);
    expect(onOpenManageWorkspaces).toHaveBeenCalledTimes(1);
  });
});
