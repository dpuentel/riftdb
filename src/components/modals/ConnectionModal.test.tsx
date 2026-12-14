import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it } from "vitest";
import { __resetMockBackend } from "@/lib/tauri";
import { useToastStore, useWorkspaceStore } from "@/stores";
import { ConnectionModal } from "./ConnectionModal";

describe("ConnectionModal", () => {
  beforeEach(async () => {
    __resetMockBackend();
    useToastStore.getState().clearToasts();
    await useWorkspaceStore.getState().hydrateWorkspace();
  });

  it("updates default ports when switching engines", () => {
    render(
      <ConnectionModal
        open={true}
        onOpenChange={() => {}}
        initialConnection={null}
      />,
    );

    const portInput = screen.getByLabelText("Port") as HTMLInputElement;
    expect(portInput.value).toBe("5432");

    fireEvent.click(screen.getByTestId("engine-select-mysql"));
    expect(portInput.value).toBe("3306");

    fireEvent.click(screen.getByTestId("engine-select-mongo"));
    expect(portInput.value).toBe("27017");

    fireEvent.click(screen.getByTestId("engine-select-redis"));
    expect(portInput.value).toBe("6379");
  });

  it("parses pasted URIs, tests draft connection, and saves into workspaceStore", async () => {
    const onOpenChange = vi.fn();
    render(
      <ConnectionModal
        open={true}
        onOpenChange={onOpenChange}
        initialConnection={null}
      />,
    );

    const uriInput = screen.getByTestId("connection-uri-input");
    fireEvent.change(uriInput, {
      target: {
        value:
          "postgres://analyst:topsecret@analytics.internal:5433/metrics?sslmode=verify-full",
      },
    });
    fireEvent.click(screen.getByRole("button", { name: "Parse URI" }));

    expect((screen.getByLabelText("Host") as HTMLInputElement).value).toBe(
      "analytics.internal",
    );
    expect((screen.getByLabelText("Port") as HTMLInputElement).value).toBe(
      "5433",
    );
    expect((screen.getByLabelText("Database") as HTMLInputElement).value).toBe(
      "metrics",
    );
    expect((screen.getByLabelText("Username") as HTMLInputElement).value).toBe(
      "analyst",
    );
    expect((screen.getByLabelText("Password") as HTMLInputElement).value).toBe(
      "topsecret",
    );

    fireEvent.click(screen.getByTestId("env-select-prod"));
    fireEvent.click(screen.getByLabelText("Read-Only"));

    fireEvent.click(screen.getByRole("button", { name: "Test Connection" }));
    const successBanner = await screen.findByTestId("connection-test-success");
    expect(successBanner).toHaveTextContent("PostgreSQL");
    expect(successBanner).toHaveTextContent("TLS");

    fireEvent.click(screen.getByRole("button", { name: "Save Connection" }));
    await waitFor(() => {
      expect(onOpenChange).toHaveBeenCalledWith(false);
    });

    const saved = useWorkspaceStore
      .getState()
      .connections.find((c) => c.host === "analytics.internal");
    expect(saved).toBeDefined();
    expect(saved?.environment).toBe("prod");
    expect(saved?.read_only).toBe(true);
    expect(saved?.secret_ref).toBeTruthy();
  });
});
