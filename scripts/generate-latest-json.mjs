#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export function parseLatestJsonArgs(argv) {
  const opts = {
    version: "",
    tag: "",
    repo: "dpuentel/riftdb",
    assetsDir: "release-assets",
    out: "latest.json",
    notes: "Cross-platform RiftDB release.",
    pubDate: new Date().toISOString(),
  };

  for (let i = 0; i < argv.length; i += 1) {
    const key = argv[i];
    const value = argv[i + 1];
    if (key === "--version" && value) {
      opts.version = value.replace(/^v/, "");
      i += 1;
    } else if (key === "--tag" && value) {
      opts.tag = value;
      i += 1;
    } else if (key === "--repo" && value) {
      opts.repo = value;
      i += 1;
    } else if (key === "--assets-dir" && value) {
      opts.assetsDir = value;
      i += 1;
    } else if (key === "--out" && value) {
      opts.out = value;
      i += 1;
    } else if (key === "--notes" && value) {
      opts.notes = value;
      i += 1;
    } else if (key === "--pub-date" && value) {
      opts.pubDate = value;
      i += 1;
    } else {
      throw new Error(`Invalid or incomplete flag: ${key}`);
    }
  }

  if (!opts.version) {
    throw new Error("--version is required");
  }
  if (!opts.tag) {
    opts.tag = `v${opts.version}`;
  }
  return opts;
}

export function classifyUpdaterAsset(fileName) {
  const lower = fileName.toLowerCase();
  if (lower.endsWith(".exe")) {
    return { platform: "windows-x86_64", priority: 2 };
  }
  if (lower.endsWith(".msi")) {
    return { platform: "windows-x86_64", priority: 1 };
  }
  if (lower.endsWith(".appimage")) {
    return { platform: "linux-x86_64", priority: 2 };
  }
  if (lower.endsWith(".app.tar.gz")) {
    if (lower.includes("aarch64") || lower.includes("arm64")) {
      return { platform: "darwin-aarch64", priority: 2 };
    }
    if (lower.includes("x86_64") || lower.includes("x64")) {
      return { platform: "darwin-x86_64", priority: 2 };
    }
    if (lower.includes("universal")) {
      return { platform: "darwin-universal", priority: 1 };
    }
  }
  return null;
}

export function buildLatestManifest({
  version,
  tag,
  repo,
  notes,
  pubDate,
  signedAssets,
}) {
  const selected = new Map();

  for (const item of signedAssets) {
    const match = classifyUpdaterAsset(item.fileName);
    if (!match) continue;
    if (match.platform === "darwin-universal") {
      for (const archTarget of ["darwin-aarch64", "darwin-x86_64"]) {
        const current = selected.get(archTarget);
        if (!current || match.priority > current.priority) {
          selected.set(archTarget, { ...item, priority: match.priority });
        }
      }
      continue;
    }
    const current = selected.get(match.platform);
    if (!current || match.priority > current.priority) {
      selected.set(match.platform, { ...item, priority: match.priority });
    }
  }

  const platforms = {};
  for (const [platform, entry] of [...selected.entries()].sort(([a], [b]) =>
    a.localeCompare(b),
  )) {
    platforms[platform] = {
      signature: entry.signature.trim(),
      url: `https://github.com/${repo}/releases/download/${tag}/${encodeURIComponent(entry.fileName)}`,
    };
  }

  return {
    version: version.replace(/^v/, ""),
    notes,
    pub_date: pubDate,
    platforms,
  };
}

function collectFilesRecursive(dirPath) {
  if (!fs.existsSync(dirPath)) return [];
  const results = [];
  for (const entry of fs.readdirSync(dirPath, { withFileTypes: true })) {
    const fullPath = path.join(dirPath, entry.name);
    if (entry.isDirectory()) {
      results.push(...collectFilesRecursive(fullPath));
    } else if (entry.isFile()) {
      results.push(fullPath);
    }
  }
  return results;
}

export function main(argv = process.argv.slice(2)) {
  const opts = parseLatestJsonArgs(argv);
  const allFiles = collectFilesRecursive(opts.assetsDir);
  const sigFiles = allFiles.filter((file) => file.endsWith(".sig"));

  const signedAssets = sigFiles.map((sigPath) => {
    const artifactName = path.basename(sigPath).slice(0, -4);
    const signature = fs.readFileSync(sigPath, "utf8");
    return {
      fileName: artifactName,
      signature,
    };
  });

  const manifest = buildLatestManifest({
    version: opts.version,
    tag: opts.tag,
    repo: opts.repo,
    notes: opts.notes,
    pubDate: opts.pubDate,
    signedAssets,
  });

  fs.mkdirSync(path.dirname(path.resolve(opts.out)), { recursive: true });
  fs.writeFileSync(opts.out, `${JSON.stringify(manifest, null, 2)}\n`, "utf8");
  console.log(
    `Generated ${opts.out} with ${Object.keys(manifest.platforms).length} updater platform(s).`,
  );
  return manifest;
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
