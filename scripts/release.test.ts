import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  buildLatestManifest,
  classifyUpdaterAsset,
  main as generateMain,
  parseLatestJsonArgs,
} from "./generate-latest-json.mjs";
import {
  parseReleaseArgs,
  resolveNextVersion,
  updateCargoLockVersion,
  updateCargoTomlVersion,
} from "./release.mjs";

describe("release.mjs helpers", () => {
  it("parses release arguments and flags", () => {
    expect(
      parseReleaseArgs(["minor", "--dry-run", "--no-push", "--skip-checks"]),
    ).toEqual({
      target: "minor",
      dryRun: true,
      noPush: true,
      skipChecks: true,
      allowDirty: false,
      help: false,
    });
  });

  it("resolves semver bumps and explicit versions", () => {
    expect(resolveNextVersion("0.1.0", "patch")).toBe("0.1.1");
    expect(resolveNextVersion("0.1.0", "minor")).toBe("0.2.0");
    expect(resolveNextVersion("0.1.0", "major")).toBe("1.0.0");
    expect(resolveNextVersion("0.1.0", "v0.3.2")).toBe("0.3.2");
    expect(() => resolveNextVersion("0.2.0", "0.2.0")).toThrow(/greater than/);
    expect(() => resolveNextVersion("0.2.0", "invalid")).toThrow(/Invalid/);
  });

  it("updates Cargo.toml and Cargo.lock package versions safely", () => {
    const sampleToml = `[package]\nname = "riftdb"\nversion = "0.1.0"\nedition = "2021"\n\n[dependencies]\nserde = "1.0"\n`;
    expect(updateCargoTomlVersion(sampleToml, "0.2.0")).toContain(
      'version = "0.2.0"',
    );

    const sampleLock = `[[package]]\nname = "other"\nversion = "1.0.0"\n\n[[package]]\nname = "riftdb"\nversion = "0.1.0"\n`;
    const updatedLock = updateCargoLockVersion(sampleLock, "riftdb", "0.2.0");
    expect(updatedLock).toContain('name = "other"\nversion = "1.0.0"');
    expect(updatedLock).toContain('name = "riftdb"\nversion = "0.2.0"');
  });
});

describe("generate-latest-json.mjs helpers", () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    for (const dir of tempDirs.splice(0)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("parses CLI arguments and classifies signed bundle assets", () => {
    expect(parseLatestJsonArgs(["--version", "v0.2.0"])).toMatchObject({
      version: "0.2.0",
      tag: "v0.2.0",
      repo: "dpuentel/riftdb",
    });

    expect(classifyUpdaterAsset("RiftDB_0.2.0_x64-setup.exe")?.platform).toBe(
      "windows-x86_64",
    );
    expect(classifyUpdaterAsset("RiftDB_0.2.0_amd64.AppImage")?.platform).toBe(
      "linux-x86_64",
    );
    expect(
      classifyUpdaterAsset("RiftDB_aarch64.app.tar.gz")?.platform,
    ).toBe("darwin-aarch64");
    expect(classifyUpdaterAsset("RiftDB_x64.app.tar.gz")?.platform).toBe(
      "darwin-x86_64",
    );
  });

  it("builds latest.json preferring NSIS exe over msi", () => {
    const manifest = buildLatestManifest({
      version: "0.2.0",
      tag: "v0.2.0",
      repo: "dpuentel/riftdb",
      notes: "Test release",
      pubDate: "2026-12-15T00:00:00.000Z",
      signedAssets: [
        { fileName: "RiftDB_0.2.0_x64_en-US.msi", signature: "msi-sig" },
        { fileName: "RiftDB_0.2.0_x64-setup.exe", signature: "exe-sig" },
        { fileName: "RiftDB_0.2.0_amd64.AppImage", signature: "appimage-sig" },
      ],
    });

    expect(manifest.version).toBe("0.2.0");
    expect(manifest.platforms["windows-x86_64"]).toEqual({
      signature: "exe-sig",
      url: "https://github.com/dpuentel/riftdb/releases/download/v0.2.0/RiftDB_0.2.0_x64-setup.exe",
    });
    expect(manifest.platforms["linux-x86_64"]?.signature).toBe("appimage-sig");
  });

  it("reads .sig files from disk and writes latest.json via CLI main", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "riftdb-latest-"));
    tempDirs.push(tmpDir);
    const assetsDir = path.join(tmpDir, "assets");
    fs.mkdirSync(assetsDir, { recursive: true });
    fs.writeFileSync(
      path.join(assetsDir, "RiftDB_0.2.0_amd64.AppImage.sig"),
      "signed-payload",
      "utf8",
    );
    const outPath = path.join(tmpDir, "out", "latest.json");

    generateMain([
      "--version",
      "0.2.0",
      "--assets-dir",
      assetsDir,
      "--out",
      outPath,
    ]);

    const parsed = JSON.parse(fs.readFileSync(outPath, "utf8")) as {
      version: string;
      platforms: Record<string, { signature: string }>;
    };
    expect(parsed.version).toBe("0.2.0");
    expect(parsed.platforms["linux-x86_64"]?.signature).toBe("signed-payload");
  });
});
