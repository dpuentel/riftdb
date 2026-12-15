import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ExportModal } from "./ExportModal";
import { SettingsModal } from "./SettingsModal";
import { TooltipProvider } from "@/components/ui";
import * as tauri from "@/lib/tauri";
import { useToastStore, useWorkspaceStore } from "@/stores";
import type { CellValue, ColumnMeta, ExportSummary } from "@/types";

const COLUMNS: ColumnMeta[] = [
  {
    name: "id",
    data_type: "bigint",
    nullable: false,
    is_primary_key: true,
    is_foreign_key: false,
    default_value: null,
  },
  {
    name: "amount",
    data_type: "numeric",
    nullable: false,
    is_primary_key: false,
    is_foreign_key: false,
    default_value: null,
  },
];

const ROWS: CellValue[][] = [
  [
    { kind: "int64", value: "9007199254740993" },
    { kind: "decimal", value: "42.50" },
  ],
  [
    { kind: "int64", value: "9007199254740994" },
    { kind: "decimal", value: "100.00" },
  ],
];

describe("ExportModal & Workspace JSON Portability", () => {
  beforeEach(async () => {
    tauri.__resetMockBackend();
    useToastStore.getState().clearToasts();
    await useWorkspaceStore.getState().hydrateWorkspace();
  });

  it("switches export format options and streams dataset with progress & toast", async () => {
    const exportSpy = vi.spyOn(tauri, "exportDataset");
    const onOpenChange = vi.fn();

    render(
      <TooltipProvider>
        <ExportModal
          open
          onOpenChange={onOpenChange}
          defaultTableName="public.ledger"
          engine="postgres"
          columns={COLUMNS}
          rows={ROWS}
        />
      </TooltipProvider>,
    );

    const pathInput = screen.getByLabelText(
      "Destination File",
    ) as HTMLInputElement;
    expect(pathInput.value).toBe("public.ledger.csv");
    expect(screen.getByLabelText("CSV delimiter")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "JSON" }));
    expect(pathInput.value).toBe("public.ledger.json");
    expect(
      screen.getByLabelText("64-bit and Decimal encoding"),
    ).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "SQL INSERT" }));
    expect(pathInput.value).toBe("public.ledger.sql");
    expect(screen.getByLabelText("Target SQL table")).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText("SQL batch size"), {
      target: { value: "50" },
    });

    fireEvent.click(screen.getByRole("button", { name: "Export File" }));

    await waitFor(() => expect(exportSpy).toHaveBeenCalledTimes(1));
    expect(exportSpy.mock.calls[0]?.[0].options).toMatchObject({
      format: "sql_insert",
      output_path: "public.ledger.sql",
      sql_table_name: "public.ledger",
      sql_engine: "postgres",
      sql_batch_size: 50,
    });

    await waitFor(() =>
      expect(
        useToastStore
          .getState()
          .toasts.some((t) => t.title === "Export complete"),
      ).toBe(true),
    );
    expect(onOpenChange).toHaveBeenCalledWith(false);
    exportSpy.mockRestore();
  });

  it("renders native progress bar and supports cancelling an active export", async () => {
    let resolveExport!: (summary: ExportSummary) => void;
    const exportSpy = vi.spyOn(tauri, "exportDataset").mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveExport = resolve;
        }),
    );
    const cancelSpy = vi.spyOn(tauri, "cancelExport");

    render(
      <TooltipProvider>
        <ExportModal
          open
          onOpenChange={() => {}}
          defaultTableName="public.ledger"
          engine="postgres"
          columns={COLUMNS}
          rows={ROWS}
        />
      </TooltipProvider>,
    );

    fireEvent.click(screen.getByRole("button", { name: "Export File" }));

    const progressEl = await screen.findByLabelText("Export progress");
    expect(progressEl.tagName.toLowerCase()).toBe("progress");
    expect(screen.getByRole("status")).toHaveTextContent("rows written");

    fireEvent.click(screen.getByRole("button", { name: "Cancel Export" }));
    await waitFor(() => expect(cancelSpy).toHaveBeenCalledTimes(1));

    // Resolve mocked promise inside act to avoid dangling state warnings
    await act(async () => {
      resolveExport({
        export_id: "exp-test",
        output_path: "public.ledger.csv",
        rows_written: 0,
        bytes_written: 0,
        duration_ms: 1,
      });
    });
    exportSpy.mockRestore();
    cancelSpy.mockRestore();
  });

  it("exports sanitized workspace JSON without secrets and imports safely in new & merge modes", async () => {
    const initialWorkspaces = useWorkspaceStore.getState().workspaces;
    expect(initialWorkspaces.length).toBe(1);
    const initialConnIds = useWorkspaceStore
      .getState()
      .connections.map((c) => c.id);

    render(
      <TooltipProvider>
        <SettingsModal open onOpenChange={() => {}} initialTab="workspaces" />
      </TooltipProvider>,
    );

    fireEvent.click(
      screen.getByRole("button", { name: "Copy Sanitized JSON" }),
    );

    const textarea = screen.getByLabelText(
      "Workspace JSON bundle",
    ) as HTMLTextAreaElement;
    await waitFor(() => expect(textarea.value).toContain("riftdb.workspace.v1"));

    // Assert zero secret leakage in exported JSON
    expect(textarea.value).not.toContain("secret_ref");
    expect(textarea.value).not.toContain("sec-pg-local");
    expect(textarea.value).not.toContain('"password":');
    expect(textarea.value).not.toContain('"ssh_password":');
    expect(textarea.value).not.toContain('"ssh_passphrase":');
    expect(textarea.value).not.toContain('"ssh_private_key":');
    expect(textarea.value).not.toContain('"tls_client_key":');
    expect(textarea.value).not.toContain("has_client_key");

    // Import as a brand-new workspace with custom name
    fireEvent.change(
      screen.getByLabelText("Imported workspace name override"),
      {
        target: { value: "Team Shared" },
      },
    );
    fireEvent.click(screen.getByRole("button", { name: "Import Workspace" }));

    await waitFor(() =>
      expect(useWorkspaceStore.getState().workspaces.length).toBe(2),
    );
    const teamWs = useWorkspaceStore
      .getState()
      .workspaces.find((w) => w.name === "Team Shared");
    expect(teamWs).toBeDefined();
    expect(useWorkspaceStore.getState().activeWorkspaceId).toBe(teamWs?.id);

    // Imported connections got fresh IDs & null secret_ref
    const importedConns = useWorkspaceStore.getState().connections;
    expect(importedConns.length).toBe(5);
    for (const c of importedConns) {
      expect(initialConnIds).not.toContain(c.id);
      expect(c.secret_ref).toBeNull();
    }

    // Export Toast + Import Toast check
    expect(
      useToastStore
        .getState()
        .toasts.some((t) => t.title.includes('Imported into "Team Shared"')),
    ).toBe(true);

    // Merge into active workspace preserves existing connections and mints fresh IDs
    const preMergeIds = new Set(importedConns.map((c) => c.id));
    const exportedBundle = textarea.value || (await tauri.exportWorkspaceBundle(teamWs!.id));
    fireEvent.click(screen.getByRole("button", { name: "Merge into Active" }));
    fireEvent.change(screen.getByLabelText("Workspace JSON bundle"), {
      target: { value: exportedBundle },
    });
    fireEvent.click(screen.getByRole("button", { name: "Import Workspace" }));

    await waitFor(() =>
      expect(useWorkspaceStore.getState().connections.length).toBe(10),
    );
    const mergedConns = useWorkspaceStore.getState().connections;
    for (const id of preMergeIds) {
      expect(mergedConns.some((c) => c.id === id)).toBe(true);
    }
    const newlyAdded = mergedConns.filter((c) => !preMergeIds.has(c.id));
    expect(newlyAdded.length).toBe(5);
  });

  it("displays default/active data paths and switches or resets Local Data Directory in Settings Data tab", async () => {
    const pickDirSpy = vi
      .spyOn(tauri, "pickOpenDirectory")
      .mockResolvedValue("D:\\RiftDB-Data");

    render(
      <TooltipProvider>
        <SettingsModal open onOpenChange={() => {}} initialTab="data" />
      </TooltipProvider>,
    );

    await waitFor(() => {
      expect(screen.getByTestId("storage-current-dir")).toHaveTextContent(
        "~/.local/share/com.riftdb.app",
      );
    });
    expect(screen.getByTestId("storage-default-dir")).toHaveTextContent(
      "Default: ~/.local/share/com.riftdb.app",
    );
    expect(screen.getByText("System Default")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /Change Folder/i }));

    await waitFor(() => {
      expect(screen.getByTestId("storage-current-dir")).toHaveTextContent(
        "D:\\RiftDB-Data",
      );
    });
    expect(screen.getByTestId("storage-db-path")).toHaveTextContent(
      "Database: D:\\RiftDB-Data\\riftdb.sqlite",
    );
    expect(screen.getByText("Custom Folder")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /Reset to Default/i }));
    await waitFor(() => {
      expect(screen.getByTestId("storage-current-dir")).toHaveTextContent(
        "~/.local/share/com.riftdb.app",
      );
    });
    expect(screen.getByText("System Default")).toBeInTheDocument();
    pickDirSpy.mockRestore();
  });
});
