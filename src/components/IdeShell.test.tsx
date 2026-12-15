import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { beforeEach, describe, expect, it } from "vitest";
import { App } from "@/App";
import { getDefaultShortcutMap } from "@/lib/shortcuts";
import { __resetMockBackend } from "@/lib/tauri";
import { useSettingsStore, useTabsStore, useToastStore } from "@/stores";

async function waitForHydratedIde() {
  const sidebar = screen.getByLabelText("Database explorer sidebar");
  await waitFor(() => {
    expect(within(sidebar).getByText("local-postgres")).toBeInTheDocument();
  });
}

describe("IDE Shell interactions", () => {
  beforeEach(() => {
    __resetMockBackend();
    useTabsStore.getState().resetTabs();
    useToastStore.getState().clearToasts();
    useSettingsStore.setState({
      theme: "dark",
      resolvedTheme: "dark",
      uiFontSize: 16,
      codeFontSize: 13,
      defaultExplorerLimit: 500,
      defaultEditorLimit: 10000,
      sidebarVisible: true,
      sidebarWidth: 260,
      editorSplitRatio: 0.42,
      shortcuts: getDefaultShortcutMap(),
      modalSizes: {},
      hydrated: false,
    });
  });

  it("toggles dark/light theme and opens Command Palette via Ctrl+K", async () => {
    render(<App />);
    await waitForHydratedIde();

    expect(document.documentElement.dataset.theme).toBe("dark");
    fireEvent.click(screen.getByLabelText("Toggle Theme"));
    expect(document.documentElement.dataset.theme).toBe("light");

    fireEvent.keyDown(window, { key: "k", ctrlKey: true });
    const paletteInput = await screen.findByTestId("command-palette-input");
    fireEvent.change(paletteInput, { target: { value: "New Query Tab" } });
    fireEvent.keyDown(paletteInput, { key: "Enter" });

    expect(useTabsStore.getState().tabs.length).toBeGreaterThanOrEqual(2);
  });

  it("remaps shortcuts in Settings and updates Command Palette display immediately", async () => {
    render(<App />);
    await waitForHydratedIde();

    fireEvent.click(screen.getByLabelText("Open Settings"));
    fireEvent.click(screen.getByRole("button", { name: "Shortcuts" }));

    const paletteBtn = screen.getByTestId("shortcut-btn-palette.open");
    fireEvent.click(paletteBtn);
    fireEvent.keyDown(paletteBtn, {
      key: "P",
      ctrlKey: true,
      shiftKey: true,
    });

    expect(useSettingsStore.getState().shortcuts["palette.open"]).toBe(
      "Mod+Shift+P",
    );

    fireEvent.click(screen.getByLabelText("Close dialog"));
    fireEvent.keyDown(window, { key: "P", ctrlKey: true, shiftKey: true });
    expect(
      await screen.findByTestId("command-palette-input"),
    ).toBeInTheDocument();
  });

  it("persists ResizableDialog dimensions across reopen cycles", async () => {
    render(<App />);
    await waitForHydratedIde();

    fireEvent.click(screen.getByLabelText("Open Settings"));
    const dialog = await screen.findByTestId("resizable-dialog-settings-modal");
    expect(dialog).toHaveStyle({ width: "640px", height: "480px" });

    const corner = screen.getByTestId("resize-corner-settings-modal");
    fireEvent.pointerDown(corner, { clientX: 600, clientY: 500 });
    fireEvent.pointerMove(window, { clientX: 700, clientY: 580 });
    fireEvent.pointerUp(window);

    expect(useSettingsStore.getState().modalSizes["settings-modal"]).toEqual({
      width: 740,
      height: 560,
    });

    fireEvent.click(screen.getByLabelText("Close dialog"));
    fireEvent.click(screen.getByLabelText("Open Settings"));
    const reopened = await screen.findByTestId(
      "resizable-dialog-settings-modal",
    );
    expect(reopened).toHaveStyle({ width: "740px", height: "560px" });
  });

  it("renders non-blocking toasts and supports tab close and reorder", async () => {
    render(<App />);
    await waitForHydratedIde();

    act(() => {
      useToastStore.getState().pushToast({
        variant: "info",
        title: "Connection ready",
        description: "Latency 4 ms",
      });
    });
    expect(await screen.findByText("Connection ready")).toBeInTheDocument();
    fireEvent.click(screen.getByLabelText("Dismiss notification"));
    expect(screen.queryByText("Connection ready")).not.toBeInTheDocument();

    const tabs = await waitFor(() => {
      const current = useTabsStore.getState().tabs;
      expect(current.length).toBe(1);
      return current;
    });
    const firstTabId = tabs[0]!.id;
    fireEvent.click(screen.getByLabelText("New Query Tab"));
    expect(useTabsStore.getState().tabs.length).toBe(2);

    const secondTabId = useTabsStore.getState().tabs[1]!.id;
    act(() => {
      useTabsStore.getState().reorderTabs(1, 0);
    });
    expect(useTabsStore.getState().tabs[0]!.id).toBe(secondTabId);
    expect(useTabsStore.getState().tabs[1]!.id).toBe(firstTabId);

    act(() => {
      useTabsStore.getState().closeTab(secondTabId);
    });
    expect(useTabsStore.getState().tabs).toHaveLength(1);
  });
});
