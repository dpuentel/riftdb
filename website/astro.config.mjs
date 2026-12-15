import starlight from "@astrojs/starlight";
import { defineConfig } from "astro/config";

export default defineConfig({
  site: "https://riftdb.dev.dpuentel.com",
  integrations: [
    starlight({
      title: "RiftDB",
      description:
        "Local-first, cross-platform desktop database workbench for PostgreSQL, MySQL, MariaDB, Redis, and MongoDB.",
      logo: {
        src: "./src/assets/riftdb-logo.svg",
      },
      favicon: "/favicon.svg",
      social: [
        {
          icon: "github",
          label: "GitHub",
          href: "https://github.com/dpuentel/riftdb",
        },
      ],
      customCss: ["./src/styles/starlight-custom.css"],
      sidebar: [
        {
          label: "Getting Started",
          items: [
            { label: "Overview", slug: "docs" },
            { label: "Connections, TLS & Security", slug: "docs/connections-and-security" },
          ],
        },
        {
          label: "Database Engines",
          items: [
            { label: "SQL Engines & Staged Edits", slug: "docs/sql-engines-and-staging" },
            { label: "MongoDB Workflow", slug: "docs/mongodb" },
            { label: "Redis Key Browser", slug: "docs/redis" },
          ],
        },
        {
          label: "Workbench & Operations",
          items: [
            { label: "Exports & Workspace Bundles", slug: "docs/export-and-portability" },
            { label: "Shortcuts, Themes & Updates", slug: "docs/shortcuts-and-ux" },
            { label: "Development & Releases", slug: "docs/development-and-releases" },
            { label: "Shared Desktop Standards", slug: "docs/desktop-app-standards" },
          ],
        },
      ],
    }),
  ],
});
