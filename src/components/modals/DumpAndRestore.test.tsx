import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ResultsPane } from "@/components/results/ResultsPane";
import { TooltipProvider } from "@/components/ui";
import * as tauri from "@/lib/tauri";
import {
  useDecoderStore,
  useToastStore,
  useWorkspaceStore,
} from "@/stores";
import type { ConnectionProfile, QueryResult } from "@/types";
import { DumpModal } from "./DumpModal";
import { RestoreDumpModal } from "./RestoreDumpModal";

function renderWithProviders(ui: React.ReactNode) {
  return render(<TooltipProvider>{ui}</TooltipProvider>);
}

describe("Database Dump, Restore & Column Decoders (V2-05)", () => {
  beforeEach(async () => {
    tauri.__resetMockBackend();
    useToastStore.getState().clearToasts();
    useDecoderStore.getState().resetDecoders();
    await useWorkspaceStore.getState().hydrateWorkspace();
  });

  it("creates SQL database dump with gzip compression and renders completion summary", async () => {
    const pgConn = useWorkspaceStore
      .getState()
      .connections.find((c) => c.engine === "postgres")!;

    renderWithProviders(
      <DumpModal open onOpenChange={vi.fn()} connection={pgConn} />,
    );

    const gzipCheckbox = screen.getByLabelText(/Compress with Gzip/i);
    fireEvent.click(gzipCheckbox);
    expect(
      (screen.getByLabelText("Dump output path") as HTMLInputElement).value,
    ).toMatch(/\.sql\.gz$/);

    fireEvent.change(screen.getByLabelText("Dump output path"), {
      target: { value: "/tmp/prod-check.sql.gz" },
    });
    fireEvent.click(screen.getByTestId("dump-start-btn"));

    await waitFor(() => {
      expect(screen.getByTestId("dump-summary-panel")).toBeInTheDocument();
    });
    expect(screen.getByText(/Dump complete/i)).toBeInTheDocument();
    expect(screen.getByText(/\(gzip\)/i)).toBeInTheDocument();
  });

  it("inspects destructive dump, enforces Read-Only lock, Prod confirmation, and Continue on Error", async () => {
    const pgConn = useWorkspaceStore
      .getState()
      .connections.find((c) => c.engine === "postgres")!;

    const readOnlyConn: ConnectionProfile = { ...pgConn, read_only: true };
    const { rerender } = renderWithProviders(
      <RestoreDumpModal open onOpenChange={vi.fn()} connection={readOnlyConn} />,
    );
    expect(
      screen.getByText(/Read-Only Connection: Restore Blocked/i),
    ).toBeInTheDocument();
    expect(screen.getByTestId("restore-start-btn")).toBeDisabled();

    const prodConn = await tauri.saveConnection({
      profile: {
        ...pgConn,
        id: "conn-prod-restore",
        name: "Prod Core",
        environment: "prod",
        read_only: false,
      },
    });

    tauri.__seedMockDumpFile(
      "/tmp/destructive-backup.sql",
      "BEGIN;\nDROP TABLE IF EXISTS public.users;\nINSERT INTO public.users VALUES (1);\nINSERT INTO __FAIL_RESTORE__;\nCOMMIT;\n",
    );

    rerender(
      <TooltipProvider>
        <RestoreDumpModal open onOpenChange={vi.fn()} connection={prodConn} />
      </TooltipProvider>,
    );

    fireEvent.change(screen.getByLabelText("Restore dump file path"), {
      target: { value: "/tmp/destructive-backup.sql" },
    });
    fireEvent.click(screen.getByTestId("restore-inspect-btn"));

    await waitFor(() => {
      expect(screen.getByText(/Pre-Flight Inspection/i)).toBeInTheDocument();
    });
    expect(screen.getAllByText(/DROP TABLE/i).length).toBeGreaterThanOrEqual(2);

    // Switch to Continue on Error so failing line gets captured cleanly after confirmation
    fireEvent.click(screen.getByRole("button", { name: /Continue on Error/i }));
    fireEvent.click(screen.getByTestId("restore-start-btn"));

    await waitFor(() => {
      expect(screen.getByTestId("destructive-confirm-btn")).toBeInTheDocument();
    });
    fireEvent.click(screen.getByTestId("destructive-confirm-btn"));

    await waitFor(() => {
      expect(screen.getByText(/Restore Summary/i)).toBeInTheDocument();
    });
    expect(screen.getByText(/Mock restore statement execution failure/i)).toBeInTheDocument();
  });

  it("decodes Base64 and custom script columns in DataGrid & CellInspector without mutating raw CellValue", async () => {
    const encodedPayload = Buffer.from(
      JSON.stringify({ tenant: "acme", tier: "pro" }),
      "utf8",
    ).toString("base64");

    const result: QueryResult = {
      statement_index: 0,
      columns: [
        {
          name: "id",
          data_type: "bigint",
          nullable: false,
          is_primary_key: true,
          is_foreign_key: false,
          default_value: null,
        },
        {
          name: "payload_b64",
          data_type: "text",
          nullable: true,
          is_primary_key: false,
          is_foreign_key: false,
          default_value: null,
        },
      ],
      rows: [
        [
          { kind: "int64", value: "9007199254740993" },
          { kind: "string", value: encodedPayload },
        ],
      ],
      affected_rows: null,
      duration_ms: 3,
      truncated: false,
      notices: [],
    };

    renderWithProviders(
      <ResultsPane results={[result]} engine="postgres" tableName="public.jobs" />,
    );

    // Assign Base64 -> UTF-8 decoder directly from column header dropdown
    const decoderTrigger = screen.getByLabelText("Column decoder for payload_b64");
    fireEvent.pointerDown(decoderTrigger, { button: 0, ctrlKey: false });
    fireEvent.click(decoderTrigger);

    const utf8Option = await screen.findByText("Base64 → UTF-8");
    fireEvent.click(utf8Option);

    await waitFor(() => {
      expect(screen.getByText('{"tenant":"acme","tier":"pro"}')).toBeInTheDocument();
    });

    // Double click cell to open CellInspector (non-staging mode) and switch to Base64 -> JSON + Raw toggle
    fireEvent.doubleClick(screen.getByText('{"tenant":"acme","tier":"pro"}'));
    await waitFor(() => {
      expect(screen.getByTestId("cell-inspector")).toBeInTheDocument();
    });

    fireEvent.change(screen.getByLabelText("Cell value decoder"), {
      target: { value: "base64_json" },
    });
    expect(screen.getByTestId("cell-inspector-json")).toHaveTextContent(
      '"tenant": "acme"',
    );

    // Toggling back to Raw shows untouched original Base64 payload
    fireEvent.click(screen.getByRole("button", { name: /^Raw$/i }));
    expect(screen.getByTestId("cell-inspector-value")).toHaveTextContent(
      encodedPayload,
    );
  });
});
