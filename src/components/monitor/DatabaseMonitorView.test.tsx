import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { beforeEach, describe, expect, it } from "vitest";
import { TooltipProvider } from "@/components/ui";
import { __resetMockBackend } from "@/lib/tauri";
import {
  useMonitorStore,
  useTabsStore,
  useToastStore,
  useWorkspaceStore,
} from "@/stores";
import { DatabaseMonitorView } from "./DatabaseMonitorView";

function renderMonitor(initialConnectionId: string | null = null) {
  return render(
    <TooltipProvider>
      <DatabaseMonitorView initialConnectionId={initialConnectionId} />
    </TooltipProvider>,
  );
}

describe("DatabaseMonitorView (V2-06)", () => {
  beforeEach(async () => {
    __resetMockBackend();
    useTabsStore.getState().resetTabs();
    useToastStore.getState().clearToasts();
    useMonitorStore.getState().resetMonitorPrefs();
    await useWorkspaceStore.getState().hydrateWorkspace();
    await useMonitorStore.getState().hydrateMonitorPrefs();
  });

  it("renders single-connection KPIs, sparklines, databases, and active sessions", async () => {
    renderMonitor("conn-pg-local");

    await waitFor(() => {
      expect(screen.getByText("PostgreSQL 17.2")).toBeInTheDocument();
    });

    expect(screen.getByLabelText("Connections history")).toBeInTheDocument();
    expect(screen.getByLabelText("Throughput history")).toBeInTheDocument();
    expect(screen.getByLabelText("Cache and memory history")).toBeInTheDocument();
    expect(screen.getByLabelText("Latency history")).toBeInTheDocument();

    expect(screen.getByTestId("monitor-db-row-analytics")).toBeInTheDocument();
    expect(screen.getByTestId("monitor-db-row-postgres")).toBeInTheDocument();
    expect(screen.getByTestId("monitor-activity-row-4101")).toBeInTheDocument();
  });

  it("allows excluding and re-including individual databases and system DBs", async () => {
    renderMonitor("conn-pg-local");

    await waitFor(() => {
      expect(screen.getByTestId("monitor-db-row-analytics")).toBeInTheDocument();
    });

    // Exclude analytics inline
    fireEvent.click(screen.getByLabelText("Exclude database analytics"));
    await waitFor(() => {
      expect(
        screen.queryByTestId("monitor-db-row-analytics"),
      ).not.toBeInTheDocument();
    });
    const excludedBar = await screen.findByTestId("monitor-excluded-dbs-bar");
    expect(within(excludedBar).getByText("analytics")).toBeInTheDocument();

    // Also exclude system DBs via store action / menu preset
    await useMonitorStore
      .getState()
      .excludeSystemDatabases("conn-pg-local", "postgres", [
        "app_dev",
        "analytics",
        "postgres",
        "template0",
      ]);

    await waitFor(() => {
      expect(
        screen.queryByTestId("monitor-db-row-postgres"),
      ).not.toBeInTheDocument();
      expect(
        screen.queryByTestId("monitor-db-row-template0"),
      ).not.toBeInTheDocument();
    });

    // Activity scoped to excluded DB `postgres` is filtered out too
    expect(
      screen.queryByTestId("monitor-activity-row-4102"),
    ).not.toBeInTheDocument();

    // Re-include analytics via excluded chip
    fireEvent.click(
      within(screen.getByTestId("monitor-excluded-dbs-bar")).getByRole(
        "button",
        { name: /analytics/i },
      ),
    );
    await waitFor(() => {
      expect(screen.getByTestId("monitor-db-row-analytics")).toBeInTheDocument();
    });
  });

  it("probes included connections in Workspace Overview and lets users exclude/restore connections", async () => {
    renderMonitor(null);

    await waitFor(() => {
      expect(
        screen.getByTestId("monitor-overview-card-conn-pg-local"),
      ).toBeInTheDocument();
      expect(
        screen.getByTestId("monitor-overview-card-conn-my-dev"),
      ).toBeInTheDocument();
    });

    fireEvent.click(
      screen.getByLabelText("Exclude dev-mysql from overview"),
    );

    await waitFor(() => {
      expect(
        screen.queryByTestId("monitor-overview-card-conn-my-dev"),
      ).not.toBeInTheDocument();
    });

    const excludedConnsBar = await screen.findByTestId(
      "monitor-excluded-connections-bar",
    );
    expect(within(excludedConnsBar).getByText("dev-mysql")).toBeInTheDocument();

    fireEvent.click(
      within(excludedConnsBar).getByRole("button", { name: /dev-mysql/i }),
    );
    await waitFor(() => {
      expect(
        screen.getByTestId("monitor-overview-card-conn-my-dev"),
      ).toBeInTheDocument();
    });
  });

  it("blocks session kill on Read-Only connections and requires DestructiveGuardModal on Staging/Prod", async () => {
    const { unmount } = renderMonitor("conn-rd-prod");
    await waitFor(() => {
      expect(screen.getByTestId("monitor-activity-row-410")).toBeInTheDocument();
    });
    expect(screen.getByLabelText("Terminate activity 410")).toBeDisabled();
    unmount();

    renderMonitor("conn-ma-staging");
    await waitFor(() => {
      expect(
        screen.getByTestId("monitor-activity-row-4101"),
      ).toBeInTheDocument();
    });

    fireEvent.click(screen.getByLabelText("Terminate activity 4101"));
    const confirmBtn = await screen.findByTestId("destructive-confirm-btn");
    fireEvent.click(confirmBtn);

    await waitFor(() => {
      expect(
        screen.queryByTestId("monitor-activity-row-4101"),
      ).not.toBeInTheDocument();
    });
  });
});
