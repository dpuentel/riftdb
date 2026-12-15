import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { SettingsModal } from "@/components/modals/SettingsModal";
import * as tauriBridge from "@/lib/tauri";
import { useSettingsStore, useUpdaterStore } from "@/stores";

describe("updaterStore & Settings Updates tab", () => {
  beforeEach(() => {
    useUpdaterStore.getState().reset();
    useSettingsStore.setState({
      autoCheckUpdates: true,
      uiFontSize: 16,
      codeFontSize: 13,
      modalSizes: {},
    });
    vi.restoreAllMocks();
  });

  it("loads runtime info and checks for updates using fallback IPC", async () => {
    const store = useUpdaterStore.getState();
    const runtime = await store.loadRuntimeInfo();
    expect(runtime?.version).toBe("0.1.0");
    expect(runtime?.releasesUrl).toContain("github.com/dpuentel/riftdb");

    const update = await store.checkForUpdates();
    expect(update?.available).toBe(false);
    expect(useUpdaterStore.getState().status).toBe("up_to_date");
  });

  it("handles update check failures cleanly", async () => {
    vi.spyOn(tauriBridge, "checkAppUpdate").mockRejectedValueOnce(
      new Error("Offline network failure"),
    );

    const res = await useUpdaterStore.getState().checkForUpdates();
    expect(res).toBeNull();
    expect(useUpdaterStore.getState().status).toBe("error");
    expect(useUpdaterStore.getState().error).toBe("Offline network failure");
  });

  it("renders Updates tab in SettingsModal and runs update check", async () => {
    vi.spyOn(tauriBridge, "checkAppUpdate").mockResolvedValueOnce({
      currentVersion: "0.1.0",
      latestVersion: "0.2.0",
      available: true,
      autoInstallSupported: true,
      releaseNotes: "Added signed updater.",
      publishedAt: "2026-12-15T00:00:00Z",
      releaseUrl: "https://github.com/dpuentel/riftdb/releases/tag/v0.2.0",
      statusMessage: "RiftDB v0.2.0 is ready to install.",
    });

    render(
      <SettingsModal open onOpenChange={() => {}} initialTab="updates" />,
    );

    expect(screen.getByText(/RiftDB v0\.1\.0/i)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /check for updates/i }));

    expect(
      await screen.findByText(/Update available: v0\.2\.0/i),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: /update now/i }),
    ).toBeInTheDocument();
  });

  it("shows fallback download button and unavailability reason when auto-install is unsupported", async () => {
    vi.spyOn(tauriBridge, "checkAppUpdate").mockResolvedValueOnce({
      currentVersion: "0.1.0",
      latestVersion: "0.2.0",
      available: true,
      autoInstallSupported: false,
      autoInstallUnavailableReason:
        "In-app auto-update is supported for AppImage builds on Linux.",
      releaseNotes: null,
      publishedAt: null,
      releaseUrl: "https://github.com/dpuentel/riftdb/releases/tag/v0.2.0",
      statusMessage: "RiftDB v0.2.0 is available on GitHub Releases.",
    });

    render(
      <SettingsModal open onOpenChange={() => {}} initialTab="updates" />,
    );

    fireEvent.click(screen.getByRole("button", { name: /check for updates/i }));
    expect(
      await screen.findByText(/supported for AppImage builds on Linux/i),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: /download from github/i }),
    ).toBeInTheDocument();
  });
});
