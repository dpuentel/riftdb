import { describe, expect, it } from "vitest";
import {
  buildLatestJson,
  resolvePublishedDownloadUrl,
} from "./generate-latest-json.mjs";
import {
  computeNextVersion,
  parseArgs,
  resolvePnpmInvocation,
  updateCargoLockVersion,
  updateCargoTomlVersion,
  updateJsonVersion,
} from "./release.mjs";

describe("release.mjs helpers", () => {
  it("parses release arguments including standalone -- separator", () => {
    expect(
      parseArgs(["--", "minor", "--dry-run", "--no-push", "--skip-checks"]),
    ).toEqual({
      target: "minor",
      dryRun: true,
      noPush: true,
      skipChecks: true,
      allowDirty: false,
      help: false,
    });

    expect(() => parseArgs(["--unknown"])).toThrow(/Unknown flag/);
  });

  it("computes next semver versions and prereleases accurately", () => {
    expect(computeNextVersion("0.1.0", "patch")).toBe("0.1.1");
    expect(computeNextVersion("0.1.0", "minor")).toBe("0.2.0");
    expect(computeNextVersion("0.1.0", "major")).toBe("1.0.0");
    expect(computeNextVersion("0.1.0", "v0.3.0-rc.1")).toBe("0.3.0-rc.1");
    expect(() => computeNextVersion("0.2.0", "0.2.0")).toThrow(/matches/);
    expect(() => computeNextVersion("0.2.0", "bad")).toThrow(/Invalid/);
  });

  it("updates package.json, Cargo.toml, and Cargo.lock preserving layout", () => {
    const sampleJson = `{\n  "name": "riftdb",\n  "version": "0.1.0",\n  "private": true\n}\n`;
    expect(updateJsonVersion(sampleJson, "0.2.0")).toContain(
      '  "version": "0.2.0",',
    );

    const sampleToml = `[package]\r\nname = "riftdb"\r\nversion = "0.1.0"\r\nedition = "2021"\r\n\r\n[dependencies]\r\nserde = "1.0"\r\n`;
    const updatedToml = updateCargoTomlVersion(sampleToml, "0.2.0");
    expect(updatedToml).toContain('version = "0.2.0"\r\n');

    const sampleLock = `[[package]]\nname = "other"\nversion = "1.0.0"\n\n[[package]]\nname = "riftdb"\nversion = "0.1.0"\n`;
    const updatedLock = updateCargoLockVersion(sampleLock, "0.2.0");
    expect(updatedLock).toContain('name = "other"\nversion = "1.0.0"');
    expect(updatedLock).toContain('name = "riftdb"\nversion = "0.2.0"');
  });

  it("resolves pnpm invocation safely across Windows and POSIX", () => {
    expect(
      resolvePnpmInvocation(["test"], {
        platform: "win32",
        env: { npm_execpath: "C:\\tools\\pnpm.cjs" },
        execPath: "C:\\Program Files\\nodejs\\node.exe",
      }),
    ).toEqual({
      cmd: "C:\\Program Files\\nodejs\\node.exe",
      args: ["C:\\tools\\pnpm.cjs", "test"],
    });

    expect(
      resolvePnpmInvocation(["test"], {
        platform: "linux",
        env: {},
      }),
    ).toEqual({
      cmd: "pnpm",
      args: ["test"],
    });
  });
});

describe("generate-latest-json.mjs helpers", () => {
  it("rewrites untagged draft asset URLs to permanent tag download URLs", () => {
    expect(
      resolvePublishedDownloadUrl({
        repo: "dpuentel/riftdb",
        tag: "v0.2.0",
        assetName: "RiftDB_0.2.0_x64-setup.exe",
        browserDownloadUrl:
          "https://github.com/dpuentel/riftdb/releases/download/untagged-abc123/RiftDB_0.2.0_x64-setup.exe",
      }),
    ).toBe(
      "https://github.com/dpuentel/riftdb/releases/download/v0.2.0/RiftDB_0.2.0_x64-setup.exe",
    );
  });

  it("builds latest.json preferring NSIS exe, AppImage, and Apple Silicon/Intel archives", () => {
    const manifest = buildLatestJson({
      version: "v0.2.0",
      tag: "v0.2.0",
      notes: "Test release notes",
      pubDate: "2026-12-15T00:00:00Z",
      assets: [
        {
          name: "RiftDB_0.2.0_x64_en-US.msi",
          downloadUrl:
            "https://github.com/dpuentel/riftdb/releases/download/v0.2.0/RiftDB_0.2.0_x64_en-US.msi",
          signature: "msi-sig",
        },
        {
          name: "RiftDB_0.2.0_x64-setup.exe",
          downloadUrl:
            "https://github.com/dpuentel/riftdb/releases/download/v0.2.0/RiftDB_0.2.0_x64-setup.exe",
          signature: "exe-sig",
        },
        {
          name: "RiftDB_0.2.0_amd64.AppImage",
          downloadUrl:
            "https://github.com/dpuentel/riftdb/releases/download/v0.2.0/RiftDB_0.2.0_amd64.AppImage",
          signature: "appimage-sig",
        },
        {
          name: "RiftDB_aarch64.app.tar.gz",
          downloadUrl:
            "https://github.com/dpuentel/riftdb/releases/download/v0.2.0/RiftDB_aarch64.app.tar.gz",
          signature: "mac-arm-sig",
        },
      ],
    });

    expect(manifest).not.toBeNull();
    expect(manifest?.version).toBe("0.2.0");
    expect(manifest?.platforms["windows-x86_64"]?.signature).toBe("exe-sig");
    expect(manifest?.platforms["linux-x86_64"]?.signature).toBe("appimage-sig");
    expect(manifest?.platforms["darwin-aarch64"]?.signature).toBe("mac-arm-sig");

    expect(
      buildLatestJson({
        version: "0.2.0",
        tag: "v0.2.0",
        notes: "",
        pubDate: "2026-12-15T00:00:00Z",
        assets: [],
      }),
    ).toBeNull();
  });
});
