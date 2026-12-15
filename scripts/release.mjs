#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const SEMVER_RE = /^v?(\d+)\.(\d+)\.(\d+)$/;

export function parseReleaseArgs(argv) {
  let target = null;
  let dryRun = false;
  let noPush = false;
  let skipChecks = false;
  let allowDirty = false;
  let help = false;

  for (const arg of argv) {
    if (arg === "--help" || arg === "-h") {
      help = true;
    } else if (arg === "--dry-run") {
      dryRun = true;
    } else if (arg === "--no-push") {
      noPush = true;
    } else if (arg === "--skip-checks") {
      skipChecks = true;
    } else if (arg === "--allow-dirty") {
      allowDirty = true;
    } else if (arg.startsWith("-")) {
      throw new Error(`Unknown option: ${arg}`);
    } else if (!target) {
      target = arg;
    } else {
      throw new Error(`Unexpected extra argument: ${arg}`);
    }
  }

  return { target, dryRun, noPush, skipChecks, allowDirty, help };
}

export function compareSemver(a, b) {
  const pa = a.split(".").map(Number);
  const pb = b.split(".").map(Number);
  for (let i = 0; i < 3; i += 1) {
    if (pa[i] !== pb[i]) return pa[i] - pb[i];
  }
  return 0;
}

export function resolveNextVersion(currentVersion, target) {
  const currentMatch = SEMVER_RE.exec(String(currentVersion).trim());
  if (!currentMatch) {
    throw new Error(`Invalid current version in package.json: "${currentVersion}"`);
  }
  const major = Number(currentMatch[1]);
  const minor = Number(currentMatch[2]);
  const patch = Number(currentMatch[3]);
  const normalizedCurrent = `${major}.${minor}.${patch}`;

  if (!target) {
    throw new Error("Missing release target (<patch|minor|major|X.Y.Z|vX.Y.Z>).");
  }

  if (target === "patch") return `${major}.${minor}.${patch + 1}`;
  if (target === "minor") return `${major}.${minor + 1}.0`;
  if (target === "major") return `${major + 1}.0.0`;

  const explicitMatch = SEMVER_RE.exec(target.trim());
  if (!explicitMatch) {
    throw new Error(
      `Invalid release target "${target}". Expected patch, minor, major, or X.Y.Z.`,
    );
  }
  const nextVersion = `${Number(explicitMatch[1])}.${Number(explicitMatch[2])}.${Number(explicitMatch[3])}`;
  if (compareSemver(nextVersion, normalizedCurrent) <= 0) {
    throw new Error(
      `Target version v${nextVersion} must be greater than current version v${normalizedCurrent}.`,
    );
  }
  return nextVersion;
}

export function updateCargoTomlVersion(tomlText, nextVersion) {
  const pattern = /(\[package\][\s\S]*?\r?\nversion\s*=\s*")([^"]+)(")/;
  if (!pattern.test(tomlText)) {
    throw new Error("Could not find [package] version in src-tauri/Cargo.toml");
  }
  return tomlText.replace(pattern, `$1${nextVersion}$3`);
}

export function updateCargoLockVersion(lockText, packageName, nextVersion) {
  const escapedName = packageName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const pattern = new RegExp(
    `(\\[\\[package\\]\\]\\r?\\nname\\s*=\\s*"${escapedName}"\\r?\\nversion\\s*=\\s*")([^"]+)(")`,
  );
  if (!pattern.test(lockText)) {
    throw new Error(`Could not find package "${packageName}" version in Cargo.lock`);
  }
  return lockText.replace(pattern, `$1${nextVersion}$3`);
}

function runCommand(cmd, args, cwd) {
  if (process.platform === "win32" && cmd.endsWith(".cmd")) {
    execFileSync("cmd.exe", ["/c", cmd, ...args], { cwd, stdio: "inherit" });
    return;
  }
  execFileSync(cmd, args, { cwd, stdio: "inherit" });
}

function runGitCapture(args, cwd) {
  return execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
}

function printHelp() {
  console.log(`RiftDB Release Script

Usage:
  pnpm release <patch|minor|major|X.Y.Z|vX.Y.Z> [options]

Options:
  --dry-run       Compute the target version and preview changes without writing or pushing
  --no-push       Commit and tag locally without pushing to origin
  --skip-checks   Skip pnpm typecheck / lint / test before tagging
  --allow-dirty   Allow running with uncommitted working tree changes
  -h, --help      Show this help message
`);
}

export function main(argv = process.argv.slice(2), rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")) {
  const opts = parseReleaseArgs(argv);
  if (opts.help) {
    printHelp();
    return;
  }

  const pkgPath = path.join(rootDir, "package.json");
  const tauriConfPath = path.join(rootDir, "src-tauri", "tauri.conf.json");
  const cargoTomlPath = path.join(rootDir, "src-tauri", "Cargo.toml");
  const cargoLockPath = path.join(rootDir, "src-tauri", "Cargo.lock");

  const pkg = JSON.parse(fs.readFileSync(pkgPath, "utf8"));
  const currentVersion = pkg.version;
  const nextVersion = resolveNextVersion(currentVersion, opts.target);
  const tagName = `v${nextVersion}`;

  console.log(`Preparing RiftDB release: v${currentVersion} -> ${tagName}`);

  if (!opts.allowDirty && !opts.dryRun) {
    const status = runGitCapture(["status", "--porcelain"], rootDir);
    if (status.length > 0) {
      throw new Error(
        "Working tree has uncommitted changes. Commit or stash them first (or pass --allow-dirty).",
      );
    }
  }

  const existingTag = runGitCapture(["tag", "-l", tagName], rootDir);
  if (existingTag === tagName) {
    throw new Error(`Git tag ${tagName} already exists.`);
  }

  if (opts.dryRun) {
    console.log("[dry-run] Would update:");
    console.log("  - package.json");
    console.log("  - src-tauri/tauri.conf.json");
    console.log("  - src-tauri/Cargo.toml");
    if (fs.existsSync(cargoLockPath)) {
      console.log("  - src-tauri/Cargo.lock");
    }
    console.log(`[dry-run] Would commit "chore(release): ${tagName}" and create annotated tag ${tagName}`);
    if (!opts.noPush) {
      console.log(`[dry-run] Would push current branch and ${tagName} to origin`);
    }
    return;
  }

  if (!opts.skipChecks) {
    const pnpmBin = process.platform === "win32" ? "pnpm.cmd" : "pnpm";
    runCommand(pnpmBin, ["typecheck"], rootDir);
    runCommand(pnpmBin, ["lint"], rootDir);
    runCommand(pnpmBin, ["test"], rootDir);
  }

  pkg.version = nextVersion;
  fs.writeFileSync(pkgPath, `${JSON.stringify(pkg, null, 2)}\n`, "utf8");

  const tauriConf = JSON.parse(fs.readFileSync(tauriConfPath, "utf8"));
  tauriConf.version = nextVersion;
  fs.writeFileSync(tauriConfPath, `${JSON.stringify(tauriConf, null, 2)}\n`, "utf8");

  const nextCargoToml = updateCargoTomlVersion(
    fs.readFileSync(cargoTomlPath, "utf8"),
    nextVersion,
  );
  fs.writeFileSync(cargoTomlPath, nextCargoToml, "utf8");

  const filesToStage = [
    "package.json",
    "src-tauri/tauri.conf.json",
    "src-tauri/Cargo.toml",
  ];
  if (fs.existsSync(cargoLockPath)) {
    const nextCargoLock = updateCargoLockVersion(
      fs.readFileSync(cargoLockPath, "utf8"),
      "riftdb",
      nextVersion,
    );
    fs.writeFileSync(cargoLockPath, nextCargoLock, "utf8");
    filesToStage.push("src-tauri/Cargo.lock");
  }

  runCommand("git", ["add", ...filesToStage], rootDir);
  runCommand("git", ["commit", "-m", `chore(release): ${tagName}`], rootDir);
  runCommand("git", ["tag", "-a", tagName, "-m", `Release ${tagName}`], rootDir);

  if (!opts.noPush) {
    const branch = runGitCapture(["rev-parse", "--abbrev-ref", "HEAD"], rootDir);
    runCommand("git", ["push", "origin", branch], rootDir);
    runCommand("git", ["push", "origin", tagName], rootDir);
  }

  console.log(`Successfully created release ${tagName}.`);
}

const isEntrypoint =
  process.argv[1] &&
  path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isEntrypoint) {
  try {
    main();
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
}
