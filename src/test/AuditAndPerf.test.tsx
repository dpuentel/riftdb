import fs from "node:fs";
import path from "node:path";
import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { DataGrid, MongoViewer } from "@/components/results";
import type { ColumnMeta, QueryResult } from "@/types";

const PROJECT_ROOT = path.resolve(__dirname, "../..");

function collectFiles(dir: string, exts: string[]): string[] {
  const results: string[] = [];
  if (!fs.existsSync(dir)) return results;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...collectFiles(full, exts));
    } else if (exts.some((ext) => entry.name.endsWith(ext))) {
      results.push(full);
    }
  }
  return results;
}

describe("Performance, Accessibility & Static Hygiene Audit (T019)", () => {
  it("virtualizes 10,000 DataGrid rows cleanly within render budget without mounting full DOM", () => {
    const columns: ColumnMeta[] = Array.from({ length: 8 }, (_, i) => ({
      name: `col_${i}`,
      data_type: i === 0 ? "bigint" : "text",
      nullable: false,
      is_primary_key: i === 0,
      is_foreign_key: false,
      default_value: null,
    }));

    const rows = Array.from({ length: 10_000 }, (_, rowIdx) => [
      { kind: "int64" as const, value: String(9007199254740000n + BigInt(rowIdx)) },
      { kind: "string" as const, value: `alpha-${rowIdx}` },
      { kind: "decimal" as const, value: `${rowIdx}.2500` },
      { kind: "bool" as const, value: rowIdx % 2 === 0 },
      { kind: "string" as const, value: "active" },
      { kind: "temporal" as const, value: "2026-12-14T18:00:00Z" },
      { kind: "json" as const, value: `{"row":${rowIdx}}` },
      { kind: "null" as const },
    ]);

    const result: QueryResult = {
      statement_index: 0,
      columns,
      rows,
      affected_rows: null,
      duration_ms: 12,
      truncated: false,
      notices: [],
    };

    const start = performance.now();
    const { container } = render(
      <DataGrid result={result} engine="postgres" onInspectCell={vi.fn()} />,
    );
    const elapsedMs = performance.now() - start;

    const renderedRowElements = container.querySelectorAll('[data-index]');
    expect(renderedRowElements.length).toBeGreaterThan(0);
    expect(renderedRowElements.length).toBeLessThan(100);
    expect(elapsedMs).toBeLessThan(1500);
  });

  it("exposes ARIA roles and keyboard semantics for MongoViewer tabs and Dark/Light theme tokens", () => {
    const mongoResult: QueryResult = {
      statement_index: 0,
      columns: [
        {
          name: "_id",
          data_type: "object_id",
          nullable: false,
          is_primary_key: true,
          is_foreign_key: false,
          default_value: null,
        },
        {
          name: "name",
          data_type: "string",
          nullable: false,
          is_primary_key: false,
          is_foreign_key: false,
          default_value: null,
        },
      ],
      rows: [[{ kind: "object_id", value: "65f1a9b2c3d4e5f6a7b8c9d0" }, { kind: "string", value: "rift" }]],
      affected_rows: null,
      duration_ms: 4,
      truncated: false,
      notices: [],
    };

    render(
      <MongoViewer
        result={mongoResult}
        collectionName="events"
        selectedCell={null}
        onSelectCell={vi.fn()}
        onInspectCell={vi.fn()}
      />,
    );
    const tablist = screen.getByRole("tablist");
    expect(tablist).toBeInTheDocument();
    const tabs = screen.getAllByRole("tab");
    expect(tabs.some((tab) => tab.getAttribute("aria-selected") === "true")).toBe(true);

    const css = fs.readFileSync(path.join(PROJECT_ROOT, "src/index.css"), "utf8");
    expect(css).toContain('[data-theme="dark"]');
    expect(css).toContain('[data-theme="light"]');
    expect(css).toContain("@fontsource-variable/inter");
    expect(css).toContain("@fontsource-variable/jetbrains-mono");
  });

  it("passes static hygiene checks across frontend, Tauri config, and Redis driver", () => {
    const srcDir = path.join(PROJECT_ROOT, "src");
    const tsFiles = collectFiles(srcDir, [".ts", ".tsx"]);
    const tsxFiles = collectFiles(srcDir, [".tsx"]);

    // 1. Single IPC boundary: zero @tauri-apps/* imports outside src/lib/tauri.ts
    for (const file of tsFiles) {
      const normalized = file.replace(/\\/g, "/");
      if (
        normalized.endsWith("src/lib/tauri.ts") ||
        normalized.endsWith("src/test/AuditAndPerf.test.tsx")
      ) {
        continue;
      }
      const content = fs.readFileSync(file, "utf8");
      expect(content).not.toMatch(/@tauri-apps\//);
    }

    // 2. Zero native HTML title= attributes in TSX
    for (const file of tsxFiles) {
      const normalized = file.replace(/\\/g, "/");
      if (normalized.endsWith("src/test/AuditAndPerf.test.tsx")) continue;
      const content = fs.readFileSync(file, "utf8");
      expect(content).not.toMatch(/\btitle=/);
    }

    // 3. Zero window.alert/confirm/prompt, hardcoded hex colors, or hardcoded px text sizes in TSX
    for (const file of tsxFiles) {
      const normalized = file.replace(/\\/g, "/");
      if (normalized.endsWith("src/test/AuditAndPerf.test.tsx")) continue;
      const content = fs.readFileSync(file, "utf8");
      expect(content).not.toMatch(/\bwindow\.(alert|confirm|prompt)\b/);
      expect(content).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
      expect(content).not.toMatch(/\btext-\[\d+px\]/);
    }

    // 4. Zero external font/CDN URLs in index.html, index.css, or tauri.conf.json
    const indexHtml = fs.readFileSync(path.join(PROJECT_ROOT, "index.html"), "utf8");
    const indexCss = fs.readFileSync(path.join(PROJECT_ROOT, "src/index.css"), "utf8");
    const tauriConfText = fs.readFileSync(
      path.join(PROJECT_ROOT, "src-tauri/tauri.conf.json"),
      "utf8",
    );
    for (const text of [indexHtml, indexCss, tauriConfText]) {
      expect(text).not.toMatch(/fonts\.googleapis\.com|fonts\.gstatic\.com|unpkg\.com|cdn\.jsdelivr\.net/);
    }

    // 5. Tauri config security, Linux desktop integration, & metadata
    const tauriConf = JSON.parse(tauriConfText) as {
      identifier: string;
      app: { enableGTKAppId?: boolean; windows: Array<{ dragDropEnabled: boolean }> };
      bundle?: {
        linux?: {
          deb?: { desktopTemplate?: string };
          rpm?: { desktopTemplate?: string };
        };
      };
    };
    expect(tauriConf.identifier).toBe("com.riftdb.app");
    expect(tauriConf.app.enableGTKAppId).toBe(true);
    expect(tauriConf.app.windows[0]?.dragDropEnabled).toBe(false);
    expect(tauriConf.bundle?.linux?.deb?.desktopTemplate).toBe("linux/riftdb.desktop");
    expect(tauriConf.bundle?.linux?.rpm?.desktopTemplate).toBe("linux/riftdb.desktop");

    const desktopTemplate = fs.readFileSync(
      path.join(PROJECT_ROOT, "src-tauri/linux/riftdb.desktop"),
      "utf8",
    );
    expect(desktopTemplate).toContain("StartupWMClass=com.riftdb.app");

    // 6. Redis driver forbids KEYS command invocations
    const redisFiles = collectFiles(
      path.join(PROJECT_ROOT, "src-tauri/src/drivers/redis"),
      [".rs"],
    );
    expect(redisFiles.length).toBeGreaterThanOrEqual(4);
    for (const rsFile of redisFiles) {
      const content = fs.readFileSync(rsFile, "utf8");
      expect(content).not.toContain('cmd("KEYS"');
    }
  });
});
