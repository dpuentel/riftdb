import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { App } from "./App";

describe("App bootstrap", () => {
  it("renders RiftDB identity and all five supported engines", () => {
    render(<App />);

    expect(screen.getByRole("heading", { name: "RiftDB" })).toBeInTheDocument();
    expect(screen.getByText("v0.1.0")).toBeInTheDocument();

    for (const engine of [
      "PostgreSQL",
      "MySQL",
      "MariaDB",
      "MongoDB",
      "Redis",
    ]) {
      expect(screen.getByText(engine)).toBeInTheDocument();
    }
  });
});
