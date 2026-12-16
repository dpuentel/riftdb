import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ImportModal } from "./ImportModal";
import { TooltipProvider } from "@/components/ui";
import * as tauri from "@/lib/tauri";
import { useToastStore, useWorkspaceStore } from "@/stores";
import type { ConnectionProfile } from "@/types";

function renderWithProviders(ui: React.ReactNode) {
  return render(<TooltipProvider>{ui}</TooltipProvider>);
}

describe("ImportModal", () => {
  beforeEach(async () => {
    tauri.__resetMockBackend();
    useToastStore.getState().clearToasts();
    await useWorkspaceStore.getState().hydrateWorkspace();
  });

  it("completes 3-step CSV import with column remapping and Auto-Map", async () => {
    const connections = useWorkspaceStore.getState().connections;
    const pgConn = connections.find((c) => c.engine === "postgres")!;
    const onImported = vi.fn();

    tauri.__seedMockImportFile(
      "/tmp/import-users.csv",
      "user_id,Email,active\n10,alice@riftdb.dev,true\n11,bob@riftdb.dev,false\n",
    );

    renderWithProviders(
      <ImportModal
        open
        onOpenChange={vi.fn()}
        connection={pgConn}
        database="appdb"
        defaultTargetObject="public.users"
        targetColumns={["id", "email", "active"]}
        onImported={onImported}
      />,
    );

    const fileInput = screen.getByLabelText("Import file path");
    fireEvent.change(fileInput, { target: { value: "/tmp/import-users.csv" } });
    fireEvent.click(screen.getByTestId("import-preview-btn"));

    await waitFor(() => {
      expect(screen.getByText("Column Mapping (3/3 selected)")).toBeInTheDocument();
    });
    expect(screen.getByText("alice@riftdb.dev")).toBeInTheDocument();

    const firstTarget = screen.getByLabelText("Target column for user_id");
    fireEvent.change(firstTarget, { target: { value: "id" } });
    expect((firstTarget as HTMLInputElement).value).toBe("id");

    // Re-running Auto-Map matches case-insensitively ("Email" -> "email")
    fireEvent.click(screen.getByRole("button", { name: /Auto-Map/i }));
    expect(
      (screen.getByLabelText("Target column for Email") as HTMLInputElement).value,
    ).toBe("email");

    fireEvent.change(screen.getByLabelText("Target column for user_id"), {
      target: { value: "id" },
    });

    fireEvent.click(screen.getByTestId("import-next-step3-btn"));
    fireEvent.click(screen.getByTestId("import-start-btn"));

    await waitFor(() => {
      expect(screen.getByText("Import Summary")).toBeInTheDocument();
    });
    expect(onImported).toHaveBeenCalledTimes(1);
    expect(onImported.mock.calls[0]?.[0].rows_inserted).toBe(2);
    expect(onImported.mock.calls[0]?.[0].rows_skipped).toBe(0);
  });

  it("handles Skip Failed Rows error table and Stop & Rollback failure for NDJSON", async () => {
    const connections = useWorkspaceStore.getState().connections;
    const pgConn = connections.find((c) => c.engine === "postgres")!;

    tauri.__seedMockImportFile(
      "/tmp/orders.ndjson",
      '{"id":1,"status":"ok"}\n{"id":2,"status":"__FAIL_IMPORT__"}\n{"id":3,"status":"ok"}\n',
    );

    renderWithProviders(
      <ImportModal
        open
        onOpenChange={vi.fn()}
        connection={pgConn}
        database="appdb"
        defaultTargetObject="public.orders"
      />,
    );

    fireEvent.change(screen.getByLabelText("Import file path"), {
      target: { value: "/tmp/orders.ndjson" },
    });
    fireEvent.click(screen.getByTestId("import-preview-btn"));

    await waitFor(() => {
      expect(screen.getByTestId("import-next-step3-btn")).toBeInTheDocument();
    });
    fireEvent.click(screen.getByTestId("import-next-step3-btn"));

    // Default Stop & Rollback fails on error line
    fireEvent.click(screen.getByTestId("import-start-btn"));
    await waitFor(() => {
      expect(screen.getByRole("alert")).toHaveTextContent(/Line 2/i);
    });

    // Switch to Skip Failed Rows and verify summary + line error table
    fireEvent.click(screen.getByRole("button", { name: /Skip Failed Rows/i }));
    fireEvent.click(screen.getByTestId("import-start-btn"));

    await waitFor(() => {
      expect(screen.getByText(/Line-Level Errors/i)).toBeInTheDocument();
    });
    expect(
      screen.getByText(/constraint violation or invalid value/i),
    ).toBeInTheDocument();
  });

  it("previews SQL dumps on SQL engines and disables SQL format on MongoDB", async () => {
    const connections = useWorkspaceStore.getState().connections;
    const pgConn = connections.find((c) => c.engine === "postgres")!;
    const mongoConn = connections.find((c) => c.engine === "mongo")!;

    const { rerender } = renderWithProviders(
      <ImportModal
        open
        onOpenChange={vi.fn()}
        connection={mongoConn}
        defaultTargetObject="events"
      />,
    );

    expect(
      screen.getByRole("button", { name: /SQL Dump/i }),
    ).toBeDisabled();

    tauri.__seedMockImportFile(
      "/tmp/seed.sql",
      "INSERT INTO public.items VALUES (1, 'one');\nINSERT INTO public.items VALUES (2, 'two');\n",
    );

    rerender(
      <TooltipProvider>
        <ImportModal
          open
          onOpenChange={vi.fn()}
          connection={pgConn}
          defaultTargetObject=""
        />
      </TooltipProvider>,
    );

    fireEvent.change(screen.getByLabelText("Import file path"), {
      target: { value: "/tmp/seed.sql" },
    });
    fireEvent.click(screen.getByTestId("import-preview-btn"));

    await waitFor(() => {
      expect(
        screen.getByText(/Detected SQL Statements \(first 2\)/i),
      ).toBeInTheDocument();
    });

    fireEvent.click(screen.getByTestId("import-next-step3-btn"));
    fireEvent.click(screen.getByTestId("import-start-btn"));

    await waitFor(() => {
      expect(screen.getByText("Import Summary")).toBeInTheDocument();
    });
  });

  it("blocks bulk import when connection is Read-Only", () => {
    const pgConn = useWorkspaceStore
      .getState()
      .connections.find((c) => c.engine === "postgres")!;
    const readOnlyConn: ConnectionProfile = { ...pgConn, read_only: true };

    renderWithProviders(
      <ImportModal
        open
        onOpenChange={vi.fn()}
        connection={readOnlyConn}
        defaultTargetObject="public.users"
      />,
    );

    expect(
      screen.getByText(/Read-Only Connection: Bulk Import Disabled/i),
    ).toBeInTheDocument();
    expect(screen.getByTestId("import-preview-btn")).toBeDisabled();
  });

  it("requires DestructiveGuardModal confirmation on Prod connections", async () => {
    const pgConn = useWorkspaceStore
      .getState()
      .connections.find((c) => c.engine === "postgres")!;
    const prodConn = await tauri.saveConnection({
      profile: {
        ...pgConn,
        id: "conn-prod-pg",
        name: "Prod Billing",
        environment: "prod",
      },
    });

    renderWithProviders(
      <ImportModal
        open
        onOpenChange={vi.fn()}
        connection={prodConn}
        defaultTargetObject="public.users"
      />,
    );

    fireEvent.change(screen.getByLabelText("Import file path"), {
      target: { value: "/tmp/sample-users.csv" },
    });
    fireEvent.click(screen.getByTestId("import-preview-btn"));

    await waitFor(() => {
      expect(screen.getByTestId("import-next-step3-btn")).toBeInTheDocument();
    });
    fireEvent.click(screen.getByTestId("import-next-step3-btn"));

    expect(
      screen.getByText(/Protected environment \(PROD\)/i),
    ).toBeInTheDocument();

    fireEvent.click(screen.getByTestId("import-start-btn"));

    await waitFor(() => {
      expect(screen.getByTestId("destructive-confirm-btn")).toBeInTheDocument();
    });

    fireEvent.click(screen.getByTestId("destructive-confirm-btn"));

    await waitFor(() => {
      expect(screen.getByText("Import Summary")).toBeInTheDocument();
    });
  });
});
