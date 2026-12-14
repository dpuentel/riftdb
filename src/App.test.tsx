import { render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it } from "vitest";
import { getDefaultShortcutMap } from "@/lib/shortcuts";
import { __resetMockBackend } from "@/lib/tauri";
import { useSettingsStore, useTabsStore, useToastStore } from "@/stores";
import { App } from "./App";

describe("App IDE shell bootstrap", () => {
  beforeEach(() => {
    __resetMockBackend();
    useTabsStore.getState().resetTabs();
    useToastStore.getState().clearToasts();
    useSettingsStore.setState({
      theme: "dark",
      resolvedTheme: "dark",
      uiFontSize: 13,
      codeFontSize: 13,
      shortcuts: getDefaultShortcutMap(),
      modalSizes: {},
      sidebarVisible: true,
      hydrated: false,
    });
  });

  it("hydrates workspace connections and renders the IDE shell", async () => {
    render(<App />);

    expect(screen.getByText("RiftDB")).toBeInTheDocument();
    const sidebar = screen.getByLabelText("Database explorer sidebar");
    await waitFor(() => {
      expect(within(sidebar).getByText("local-postgres")).toBeInTheDocument();
    });

    for (const connName of [
      "local-postgres",
      "dev-mysql",
      "staging-mariadb",
      "dev-mongodb",
      "prod-redis-ro",
    ]) {
      expect(within(sidebar).getByText(connName)).toBeInTheDocument();
    }

    expect(screen.getByTestId("workspace-switcher")).toHaveTextContent(
      "Default Workspace",
    );
    expect(screen.getByLabelText("Query editor")).toBeInTheDocument();
  });
});
