#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const websiteDir = path.resolve(__dirname, "..");
const repoDir = path.resolve(websiteDir, "..");
const docsSourceDir = path.join(repoDir, "docs");
const contentDocsDir = path.join(websiteDir, "src", "content", "docs", "docs");
const generatedDir = path.join(websiteDir, "src", "generated");

const DOC_META = [
  {
    file: "README.md",
    slug: "index",
    title: "RiftDB Documentation",
    description:
      "Local-first desktop database workbench for PostgreSQL, MySQL, MariaDB, Redis, and MongoDB.",
    order: 1,
  },
  {
    file: "connections-and-security.md",
    slug: "connections-and-security",
    title: "Connections, TLS, SSH & Security",
    description:
      "Connection profiles, URI import, OS Keychain, AES-256-GCM vault, rustls mTLS, russh SSH tunnels, and backend read-only guards.",
    order: 2,
  },
  {
    file: "sql-engines-and-staging.md",
    slug: "sql-engines-and-staging",
    title: "SQL Engines, DataGrid & Staged Edits",
    description:
      "PostgreSQL, MySQL, and MariaDB introspection, schema autocomplete, virtualized 10k DataGrid, lossless CellValue, and transactional staging.",
    order: 3,
  },
  {
    file: "mongodb.md",
    slug: "mongodb",
    title: "MongoDB Workflow",
    description:
      "Native Rust MQL parser, collection schema sampling, Table / JSON Tree / Raw EJSON views, and _id-anchored document staging.",
    order: 4,
  },
  {
    file: "redis.md",
    slug: "redis",
    title: "Redis Key Browser & Typed Inspectors",
    description:
      "Safe SCAN prefix browsing, 6 typed Redis value inspectors, inline EXPIRE/PERSIST controls, and destructive command guards.",
    order: 5,
  },
  {
    file: "export-and-portability.md",
    slug: "export-and-portability",
    title: "Streaming Exports & Workspace Portability",
    description:
      "Disk streaming exports (CSV, JSON, NDJSON, SQL INSERT) and sanitized riftdb.workspace.v1 workspace bundles.",
    order: 6,
  },
  {
    file: "shortcuts-and-ux.md",
    slug: "shortcuts-and-ux",
    title: "Keyboard Shortcuts, Themes & IDE UX",
    description:
      "Command Palette, customizable keybindings, Dark/Light/System palettes, dynamic typography scaling, and in-app updates.",
    order: 7,
  },
  {
    file: "development-and-releases.md",
    slug: "development-and-releases",
    title: "Development, Testing & Release Pipeline",
    description:
      "Tech stack, offline unit test suites, Docker 5-engine testing, pnpm release automation, updater signing, and Dokploy hosting.",
    order: 8,
  },
  {
    file: "desktop-app-standards.md",
    slug: "desktop-app-standards",
    title: "Shared Desktop App Standards",
    description:
      "Cross-app blueprint for Ubuntu dock pinning, no-FOUC theming, rem typography, pure-Rust networking, updater signing, CI/releases, and Astro docs.",
    order: 9,
  },
];

function extractTitle(markdown, fallback) {
  const match = /^#\s+(.+)$/m.exec(markdown);
  return match ? match[1].trim() : fallback;
}

function stripLeadingH1(markdown) {
  return markdown.replace(/^#\s+.+\r?\n+/, "");
}

function rewriteRelativeLinks(markdown) {
  let updated = markdown.replace(/\]\(\.\/README\.md(#[^)]*)?\)/g, "](/docs/$1)");
  updated = updated.replace(
    /\]\(\.\/([a-z0-9-]+)\.md(#[^)]*)?\)/gi,
    "](/docs/$1/$2)",
  );
  updated = updated.replace(
    /\]\(\.\.\/([^)]+)\)/g,
    "](https://github.com/dpuentel/riftdb/blob/main/$1)",
  );
  return updated;
}

function yamlQuote(value) {
  return JSON.stringify(String(value));
}

function syncDocs() {
  fs.rmSync(contentDocsDir, { recursive: true, force: true });
  fs.mkdirSync(contentDocsDir, { recursive: true });
  fs.mkdirSync(generatedDir, { recursive: true });

  for (const item of DOC_META) {
    const srcPath = path.join(docsSourceDir, item.file);
    if (!fs.existsSync(srcPath)) {
      throw new Error(`Missing source documentation file: ${srcPath}`);
    }
    const raw = fs.readFileSync(srcPath, "utf8");
    const title = extractTitle(raw, item.title);
    const body = rewriteRelativeLinks(stripLeadingH1(raw));

    const frontmatter = [
      "---",
      `title: ${yamlQuote(title)}`,
      `description: ${yamlQuote(item.description)}`,
      "sidebar:",
      `  order: ${item.order}`,
      "---",
      "",
    ].join("\n");

    const outPath = path.join(contentDocsDir, `${item.slug}.md`);
    fs.writeFileSync(outPath, `${frontmatter}${body}`, "utf8");
  }

  const rootPkg = JSON.parse(
    fs.readFileSync(path.join(repoDir, "package.json"), "utf8"),
  );
  const meta = {
    name: "RiftDB",
    version: rootPkg.version ?? "0.1.0",
    repo: "dpuentel/riftdb",
    repositoryUrl: "https://github.com/dpuentel/riftdb",
    releasesUrl: "https://github.com/dpuentel/riftdb/releases",
    latestReleaseApi:
      "https://api.github.com/repos/dpuentel/riftdb/releases/latest",
    generatedAt: new Date().toISOString(),
  };

  fs.writeFileSync(
    path.join(generatedDir, "meta.json"),
    `${JSON.stringify(meta, null, 2)}\n`,
    "utf8",
  );

  console.log(`Synced ${DOC_META.length} docs into ${contentDocsDir} (v${meta.version}).`);
}

syncDocs();
