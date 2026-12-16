import { pickSavePath, writeDiagramExport } from "@/lib/tauri";
import type { SchemaGraph } from "@/types";
import type { ErLayoutResult } from "./erLayout";

function escapeXml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function readThemeVar(name: string, fallback: string): string {
  if (typeof window === "undefined" || typeof document === "undefined") {
    return fallback;
  }
  const value = getComputedStyle(document.documentElement)
    .getPropertyValue(name)
    .trim();
  return value || fallback;
}

function encodeUtf8Base64(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let binary = "";
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]!);
  }
  return btoa(binary);
}

function triggerBrowserDownload(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function buildStandaloneErSvg(
  graph: SchemaGraph,
  layout: ErLayoutResult,
  showLabels: boolean,
): string {
  const bgBase = readThemeVar("--bg-base", "rgb(15, 17, 23)");
  const bgSurface = readThemeVar("--bg-surface", "rgb(22, 26, 35)");
  const bgElevated = readThemeVar("--bg-elevated", "rgb(30, 35, 48)");
  const borderSubtle = readThemeVar("--border-subtle", "rgb(45, 52, 70)");
  const borderStrong = readThemeVar("--border-strong", "rgb(72, 82, 108)");
  const textPrimary = readThemeVar("--text-primary", "rgb(236, 240, 248)");
  const textSecondary = readThemeVar("--text-secondary", "rgb(160, 170, 190)");
  const textMuted = readThemeVar("--text-muted", "rgb(112, 122, 144)");
  const accent = readThemeVar("--accent", "rgb(0, 212, 255)");
  const warning = readThemeVar("--status-warning", "rgb(245, 158, 11)");

  const parts: string[] = [];
  parts.push(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${layout.width}" height="${layout.height}" viewBox="0 0 ${layout.width} ${layout.height}" style="font-family: Inter, system-ui, sans-serif; background: ${escapeXml(bgBase)};">`,
  );
  parts.push(
    `<defs>
      <marker id="rift-er-one" viewBox="0 0 12 12" refX="10" refY="6" markerWidth="10" markerHeight="10" orient="auto-start-reverse">
        <path d="M 8 1 L 8 11 M 4 1 L 4 11" stroke="${escapeXml(accent)}" stroke-width="1.6" fill="none" />
      </marker>
      <marker id="rift-er-many" viewBox="0 0 14 12" refX="2" refY="6" markerWidth="12" markerHeight="10" orient="auto-start-reverse">
        <path d="M 12 1 L 2 6 L 12 11 M 2 6 L 12 6" stroke="${escapeXml(borderStrong)}" stroke-width="1.5" fill="none" />
      </marker>
    </defs>`,
  );
  parts.push(
    `<rect x="0" y="0" width="${layout.width}" height="${layout.height}" fill="${escapeXml(bgBase)}" />`,
  );
  parts.push(
    `<text x="16" y="22" font-size="11" font-family="JetBrains Mono, monospace" fill="${escapeXml(textMuted)}">${escapeXml(`${graph.engine.toUpperCase()} · ${graph.schema_name} · ${layout.nodes.length} tables · ${layout.edges.length} relationships`)}</text>`,
  );

  for (const edge of layout.edges) {
    const startMarker =
      edge.cardinality === "one_to_one"
        ? ' marker-start="url(#rift-er-one)"'
        : ' marker-start="url(#rift-er-many)"';
    parts.push(
      `<path d="${escapeXml(edge.path)}" fill="none" stroke="${escapeXml(borderStrong)}" stroke-width="1.5"${startMarker} marker-end="url(#rift-er-one)" />`,
    );
    if (showLabels) {
      parts.push(
        `<text x="${edge.labelX}" y="${edge.labelY}" text-anchor="middle" font-size="10" font-family="JetBrains Mono, monospace" fill="${escapeXml(textSecondary)}">${escapeXml(edge.labelText)}</text>`,
      );
    }
  }

  for (const node of layout.nodes) {
    parts.push(`<g transform="translate(${node.x}, ${node.y})">`);
    parts.push(
      `<rect x="0" y="0" width="${node.width}" height="${node.height}" rx="6" fill="${escapeXml(bgSurface)}" stroke="${escapeXml(borderSubtle)}" stroke-width="1.25" />`,
    );
    parts.push(
      `<rect x="0" y="0" width="${node.width}" height="32" rx="6" fill="${escapeXml(bgElevated)}" />`,
    );
    parts.push(
      `<line x1="0" y1="32" x2="${node.width}" y2="32" stroke="${escapeXml(borderSubtle)}" stroke-width="1" />`,
    );
    parts.push(
      `<text x="10" y="20" font-size="12" font-weight="600" font-family="JetBrains Mono, monospace" fill="${escapeXml(textPrimary)}">${escapeXml(node.table.name)}</text>`,
    );

    for (const col of node.columns) {
      const badge = col.isPrimaryKey ? "PK" : col.isForeignKey ? "FK" : "";
      const badgeColor = col.isPrimaryKey ? accent : warning;
      if (badge) {
        parts.push(
          `<text x="10" y="${col.yOffset + 4}" font-size="9.5" font-weight="700" font-family="JetBrains Mono, monospace" fill="${escapeXml(badgeColor)}">${badge}</text>`,
        );
      }
      parts.push(
        `<text x="32" y="${col.yOffset + 4}" font-size="11" font-family="JetBrains Mono, monospace" fill="${escapeXml(textPrimary)}">${escapeXml(col.name)}</text>`,
      );
      parts.push(
        `<text x="${node.width - 10}" y="${col.yOffset + 4}" text-anchor="end" font-size="10" font-family="JetBrains Mono, monospace" fill="${escapeXml(textMuted)}">${escapeXml(col.dataType)}</text>`,
      );
    }

    if (node.hiddenColumnCount > 0) {
      parts.push(
        `<text x="10" y="${node.height - 10}" font-size="10" fill="${escapeXml(textMuted)}">+${node.hiddenColumnCount} more columns</text>`,
      );
    }
    parts.push("</g>");
  }

  parts.push("</svg>");
  return parts.join("\n");
}

export async function exportErSvg(
  svgString: string,
  defaultFileName: string,
): Promise<{ saved: boolean; pathOrName: string | null }> {
  const picked = await pickSavePath({
    title: "Export ER Diagram as SVG",
    defaultPath: defaultFileName,
    filters: [{ name: "SVG Vector Graphic", extensions: ["svg"] }],
  });
  if (picked) {
    await writeDiagramExport(picked, encodeUtf8Base64(svgString));
    return { saved: true, pathOrName: picked };
  }
  if (typeof window !== "undefined" && !("__TAURI_INTERNALS__" in window)) {
    triggerBrowserDownload(
      new Blob([svgString], { type: "image/svg+xml;charset=utf-8" }),
      defaultFileName,
    );
    return { saved: true, pathOrName: defaultFileName };
  }
  return { saved: false, pathOrName: null };
}

export async function exportErPng(
  svgString: string,
  width: number,
  height: number,
  defaultFileName: string,
): Promise<{ saved: boolean; pathOrName: string | null }> {
  const picked = await pickSavePath({
    title: "Export ER Diagram as PNG",
    defaultPath: defaultFileName,
    filters: [{ name: "PNG Image", extensions: ["png"] }],
  });
  const isBrowser =
    typeof window !== "undefined" && !("__TAURI_INTERNALS__" in window);
  if (!picked && !isBrowser) {
    return { saved: false, pathOrName: null };
  }

  const scale = 2;
  const dataUrl = `data:image/svg+xml;base64,${encodeUtf8Base64(svgString)}`;
  const pngDataUrl = await new Promise<string>((resolve, reject) => {
    const img = new Image();
    img.onload = () => {
      const canvas = document.createElement("canvas");
      canvas.width = Math.max(1, Math.round(width * scale));
      canvas.height = Math.max(1, Math.round(height * scale));
      const ctx = canvas.getContext("2d");
      if (!ctx) {
        reject(new Error("Canvas 2D context is unavailable."));
        return;
      }
      ctx.scale(scale, scale);
      ctx.drawImage(img, 0, 0);
      resolve(canvas.toDataURL("image/png"));
    };
    img.onerror = () => {
      reject(new Error("Failed to rasterize ER diagram SVG into PNG."));
    };
    img.src = dataUrl;
  });

  const base64Payload = pngDataUrl.split(",")[1] ?? "";
  if (picked) {
    await writeDiagramExport(picked, base64Payload);
    return { saved: true, pathOrName: picked };
  }

  const bin = atob(base64Payload);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) {
    bytes[i] = bin.charCodeAt(i);
  }
  triggerBrowserDownload(new Blob([bytes], { type: "image/png" }), defaultFileName);
  return { saved: true, pathOrName: defaultFileName };
}
