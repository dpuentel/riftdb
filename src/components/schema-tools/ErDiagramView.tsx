import {
  Download,
  FileImage,
  KeyRound,
  Maximize2,
  Network,
  RefreshCw,
  RotateCcw,
  Search,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { EngineBadge } from "@/components/ui/Badges";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Input";
import { Tooltip } from "@/components/ui/Tooltip";
import { introspectSchemaGraph, listSchemaNodes } from "@/lib/tauri";
import {
  useSettingsStore,
  useTabsStore,
  useToastStore,
  useWorkspaceStore,
} from "@/stores";
import type { ConnectionProfile, SchemaGraph } from "@/types";
import { buildStandaloneErSvg, exportErPng, exportErSvg } from "./erExport";
import { computeErLayout } from "./erLayout";

export interface ErDiagramViewProps {
  tabId: string;
  initialConnectionId: string | null;
  initialSchemaName: string | null;
}

const SQL_ENGINES = new Set(["postgres", "mysql", "mariadb"]);

function defaultSchemaForConn(conn: ConnectionProfile | null): string {
  if (!conn) return "public";
  return conn.engine === "postgres" ? "public" : conn.database_name || "public";
}

export function ErDiagramView({
  tabId,
  initialConnectionId,
  initialSchemaName,
}: ErDiagramViewProps) {
  const connections = useWorkspaceStore((s) => s.connections);
  const defaultExplorerLimit = useSettingsStore((s) => s.defaultExplorerLimit);
  const openTableTab = useTabsStore((s) => s.openTableTab);
  const setTabExecutionState = useTabsStore((s) => s.setTabExecutionState);
  const pushToast = useToastStore((s) => s.pushToast);

  const sqlConnections = useMemo(
    () => connections.filter((c) => SQL_ENGINES.has(c.engine)),
    [connections],
  );

  const [connectionId, setConnectionId] = useState<string>(
    () =>
      initialConnectionId &&
      sqlConnections.some((c) => c.id === initialConnectionId)
        ? initialConnectionId
        : (sqlConnections[0]?.id ?? ""),
  );

  const activeConnection = useMemo(
    () => sqlConnections.find((c) => c.id === connectionId) ?? null,
    [connectionId, sqlConnections],
  );

  const [schemaName, setSchemaName] = useState<string>(
    () => initialSchemaName || defaultSchemaForConn(activeConnection),
  );
  const [availableSchemas, setAvailableSchemas] = useState<string[]>([]);
  const [graph, setGraph] = useState<SchemaGraph | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [searchQuery, setSearchQuery] = useState("");
  const [keysOnly, setKeysOnly] = useState(false);
  const [showLabelsOverride, setShowLabelsOverride] = useState<boolean | null>(
    null,
  );
  const [selectedTableName, setSelectedTableName] = useState<string | null>(
    null,
  );
  const [hoveredEdgeId, setHoveredEdgeId] = useState<string | null>(null);

  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState<{ x: number; y: number }>({ x: 0, y: 0 });
  const dragRef = useRef<{
    startX: number;
    startY: number;
    origPanX: number;
    origPanY: number;
  } | null>(null);
  const viewportRef = useRef<HTMLDivElement>(null);

  // Sync schema options when connection switches
  useEffect(() => {
    if (!activeConnection) {
      setAvailableSchemas([]);
      return;
    }
    let cancelled = false;
    void listSchemaNodes(activeConnection.id, null)
      .then((nodes) => {
        if (cancelled) return;
        const names = nodes
          .filter((n) => n.kind === "schema" || n.kind === "database")
          .map((n) => n.name);
        setAvailableSchemas(names);
        if (names.length > 0 && !names.includes(schemaName)) {
          const preferred =
            activeConnection.engine === "postgres" && names.includes("public")
              ? "public"
              : (names[0] ?? defaultSchemaForConn(activeConnection));
          setSchemaName(preferred);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setAvailableSchemas([]);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [activeConnection?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const loadGraph = useCallback(async () => {
    if (!activeConnection) return;
    setLoading(true);
    setError(null);
    setTabExecutionState(tabId, { running: true });
    try {
      const next = await introspectSchemaGraph(
        activeConnection.id,
        schemaName.trim() || null,
      );
      setGraph(next);
      setSelectedTableName(null);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setError(msg);
      pushToast({
        variant: "error",
        title: "ER diagram introspection failed",
        description: msg,
      });
    } finally {
      setLoading(false);
      setTabExecutionState(tabId, { running: false });
    }
  }, [activeConnection, pushToast, schemaName, setTabExecutionState, tabId]);

  useEffect(() => {
    if (activeConnection) {
      void loadGraph();
    }
  }, [activeConnection?.id, schemaName]); // eslint-disable-line react-hooks/exhaustive-deps

  const layout = useMemo(() => {
    if (!graph) return null;
    return computeErLayout(graph, {
      compactKeysOnly: keysOnly,
      maxVisibleCols: 14,
    });
  }, [graph, keysOnly]);

  const showLabels = showLabelsOverride ?? layout?.autoShowLabels ?? true;

  const matchedTables = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q || !layout) return new Set<string>();
    const hits = new Set<string>();
    for (const node of layout.nodes) {
      if (
        node.table.name.toLowerCase().includes(q) ||
        node.table.columns.some((c) => c.name.toLowerCase().includes(q))
      ) {
        hits.add(node.id);
      }
    }
    return hits;
  }, [layout, searchQuery]);

  const highlightedNeighborTables = useMemo(() => {
    if (!selectedTableName || !layout) return new Set<string>();
    const neighbors = new Set<string>([selectedTableName]);
    for (const edge of layout.edges) {
      if (edge.fromTable === selectedTableName) neighbors.add(edge.toTable);
      if (edge.toTable === selectedTableName) neighbors.add(edge.fromTable);
    }
    return neighbors;
  }, [layout, selectedTableName]);

  const handleFitToScreen = useCallback(() => {
    if (!layout || !viewportRef.current) {
      setZoom(1);
      setPan({ x: 0, y: 0 });
      return;
    }
    const rect = viewportRef.current.getBoundingClientRect();
    const availW = Math.max(rect.width - 32, 320);
    const availH = Math.max(rect.height - 32, 240);
    const scale = Math.min(
      1,
      Math.max(0.25, Math.min(availW / layout.width, availH / layout.height)),
    );
    setZoom(Number(scale.toFixed(2)));
    setPan({ x: 0, y: 0 });
  }, [layout]);

  const focusNode = useCallback(
    (tableName: string) => {
      setSelectedTableName(tableName);
      if (!layout || !viewportRef.current) return;
      const node = layout.nodes.find((n) => n.id === tableName);
      if (!node) return;
      const rect = viewportRef.current.getBoundingClientRect();
      const targetZoom = Math.max(zoom, 0.9);
      const centerX = rect.width / 2 - (node.x + node.width / 2) * targetZoom;
      const centerY = rect.height / 2 - (node.y + node.height / 2) * targetZoom;
      setZoom(targetZoom);
      setPan({ x: Math.round(centerX), y: Math.round(centerY) });
    },
    [layout, zoom],
  );

  const handleSearchJump = (nextQuery: string) => {
    setSearchQuery(nextQuery);
    const q = nextQuery.trim().toLowerCase();
    if (!q || !layout) return;
    const first = layout.nodes.find((n) =>
      n.table.name.toLowerCase().includes(q),
    );
    if (first) {
      focusNode(first.id);
    }
  };

  const handleExportSvg = async () => {
    if (!graph || !layout) return;
    try {
      const svg = buildStandaloneErSvg(graph, layout, showLabels);
      const base = `${graph.schema_name || "schema"}-er-diagram.svg`;
      const res = await exportErSvg(svg, base);
      if (res.saved) {
        pushToast({
          variant: "success",
          title: "ER diagram exported (SVG)",
          description: res.pathOrName ?? base,
        });
      }
    } catch (err) {
      pushToast({
        variant: "error",
        title: "SVG export failed",
        description: err instanceof Error ? err.message : String(err),
      });
    }
  };

  const handleExportPng = async () => {
    if (!graph || !layout) return;
    try {
      const svg = buildStandaloneErSvg(graph, layout, showLabels);
      const base = `${graph.schema_name || "schema"}-er-diagram.png`;
      const res = await exportErPng(svg, layout.width, layout.height, base);
      if (res.saved) {
        pushToast({
          variant: "success",
          title: "ER diagram exported (PNG)",
          description: res.pathOrName ?? base,
        });
      }
    } catch (err) {
      pushToast({
        variant: "error",
        title: "PNG export failed",
        description: err instanceof Error ? err.message : String(err),
      });
    }
  };

  if (sqlConnections.length === 0) {
    return (
      <div className="flex flex-1 flex-col items-center justify-center gap-2 p-8 text-center text-xs text-[var(--text-muted)]">
        <Network className="h-8 w-8 text-[var(--accent)] opacity-70" />
        <p className="text-sm font-medium text-[var(--text-primary)]">
          No SQL Connections Available
        </p>
        <p className="max-w-md">
          Create a PostgreSQL, MySQL, or MariaDB connection to generate
          interactive Entity-Relationship diagrams.
        </p>
      </div>
    );
  }

  return (
    <section
      aria-label="Entity-Relationship Diagram"
      data-testid="er-diagram-view"
      className="flex min-h-0 flex-1 flex-col bg-[var(--bg-surface)]"
    >
      {/* Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-subtle)] bg-[var(--bg-base)] px-3 py-2">
        <div className="flex flex-wrap items-center gap-2">
          {activeConnection && <EngineBadge engine={activeConnection.engine} />}
          <select
            aria-label="ER diagram connection"
            value={connectionId}
            onChange={(e) => {
              const nextConn =
                sqlConnections.find((c) => c.id === e.target.value) ?? null;
              setConnectionId(e.target.value);
              setSchemaName(defaultSchemaForConn(nextConn));
            }}
            className="h-7 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 text-xs text-[var(--text-primary)]"
          >
            {sqlConnections.map((conn) => (
              <option key={conn.id} value={conn.id}>
                {conn.name} ({conn.engine.toUpperCase()})
              </option>
            ))}
          </select>

          {availableSchemas.length > 0 ? (
            <select
              aria-label="ER diagram schema"
              value={schemaName}
              onChange={(e) => setSchemaName(e.target.value)}
              className="h-7 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 font-mono text-xs text-[var(--text-primary)]"
            >
              {availableSchemas.map((s) => (
                <option key={s} value={s}>
                  {s}
                </option>
              ))}
            </select>
          ) : (
            <Input
              aria-label="ER diagram schema"
              value={schemaName}
              onChange={(e) => setSchemaName(e.target.value)}
              placeholder="public"
              className="h-7 w-32 font-mono text-xs"
            />
          )}

          <div className="relative">
            <Search className="pointer-events-none absolute left-2 top-1/2 h-3 w-3 -translate-y-1/2 text-[var(--text-muted)]" />
            <Input
              aria-label="Search ER tables"
              value={searchQuery}
              onChange={(e) => handleSearchJump(e.target.value)}
              placeholder="Find table or column…"
              className="h-7 w-44 pl-6 text-xs"
            />
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <Tooltip content="Show primary & foreign keys only">
            <Button
              type="button"
              variant={keysOnly ? "primary" : "ghost"}
              size="xs"
              onClick={() => setKeysOnly((v) => !v)}
            >
              <KeyRound className="h-3 w-3" />
              Keys Only
            </Button>
          </Tooltip>

          <Button
            type="button"
            variant={showLabels ? "default" : "ghost"}
            size="xs"
            onClick={() => setShowLabelsOverride(!showLabels)}
          >
            Labels
          </Button>

          <div className="inline-flex items-center rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-surface)]">
            <Tooltip content="Zoom Out">
              <Button
                type="button"
                variant="ghost"
                size="xs"
                aria-label="Zoom out"
                onClick={() =>
                  setZoom((z) => Math.max(0.25, Number((z - 0.15).toFixed(2))))
                }
              >
                <ZoomOut className="h-3 w-3" />
              </Button>
            </Tooltip>
            <span className="min-w-11 text-center font-mono text-[0.6875rem] tabular-nums text-[var(--text-secondary)]">
              {Math.round(zoom * 100)}%
            </span>
            <Tooltip content="Zoom In">
              <Button
                type="button"
                variant="ghost"
                size="xs"
                aria-label="Zoom in"
                onClick={() =>
                  setZoom((z) => Math.min(2.5, Number((z + 0.15).toFixed(2))))
                }
              >
                <ZoomIn className="h-3 w-3" />
              </Button>
            </Tooltip>
          </div>

          <Tooltip content="Fit diagram to viewport">
            <Button
              type="button"
              variant="ghost"
              size="xs"
              aria-label="Fit diagram"
              onClick={handleFitToScreen}
            >
              <Maximize2 className="h-3 w-3" />
            </Button>
          </Tooltip>

          <Tooltip content="Reset pan & zoom">
            <Button
              type="button"
              variant="ghost"
              size="xs"
              aria-label="Reset view"
              onClick={() => {
                setZoom(1);
                setPan({ x: 0, y: 0 });
              }}
            >
              <RotateCcw className="h-3 w-3" />
            </Button>
          </Tooltip>

          <Button
            type="button"
            variant="ghost"
            size="xs"
            disabled={loading}
            onClick={() => void loadGraph()}
          >
            <RefreshCw className={`h-3 w-3 ${loading ? "animate-spin" : ""}`} />
            Refresh
          </Button>

          <Button
            type="button"
            variant="default"
            size="xs"
            disabled={!graph || !layout}
            onClick={() => void handleExportSvg()}
          >
            <Download className="h-3 w-3" />
            Export SVG
          </Button>

          <Button
            type="button"
            variant="default"
            size="xs"
            disabled={!graph || !layout}
            onClick={() => void handleExportPng()}
          >
            <FileImage className="h-3 w-3" />
            PNG
          </Button>
        </div>
      </div>

      {/* Canvas Viewport */}
      {error ? (
        <div className="m-4 rounded-[var(--radius-md)] border border-[var(--status-danger)] bg-[var(--status-danger-soft)] p-3 font-mono text-xs text-[var(--status-danger)]">
          {error}
        </div>
      ) : loading && !graph ? (
        <div className="flex flex-1 items-center justify-center p-6 text-xs text-[var(--text-secondary)]">
          Introspecting schema graph & foreign keys…
        </div>
      ) : !layout || layout.nodes.length === 0 ? (
        <div className="flex flex-1 items-center justify-center p-6 text-xs text-[var(--text-muted)]">
          No base tables found in schema &lsquo;{schemaName}&rsquo;.
        </div>
      ) : (
        <div
          ref={viewportRef}
          className="relative flex-1 overflow-auto bg-[var(--bg-base)] rift-scroll select-none"
          onWheel={(e) => {
            if (e.ctrlKey || e.metaKey) {
              e.preventDefault();
              const delta = e.deltaY > 0 ? -0.1 : 0.1;
              setZoom((z) =>
                Math.min(2.5, Math.max(0.25, Number((z + delta).toFixed(2)))),
              );
            }
          }}
          onPointerDown={(e) => {
            const target = e.target as HTMLElement;
            if (target.closest("[data-er-node]")) return;
            dragRef.current = {
              startX: e.clientX,
              startY: e.clientY,
              origPanX: pan.x,
              origPanY: pan.y,
            };
            setSelectedTableName(null);
          }}
          onPointerMove={(e) => {
            if (!dragRef.current) return;
            setPan({
              x: dragRef.current.origPanX + (e.clientX - dragRef.current.startX),
              y: dragRef.current.origPanY + (e.clientY - dragRef.current.startY),
            });
          }}
          onPointerUp={() => {
            dragRef.current = null;
          }}
        >
          <svg
            data-testid="er-diagram-svg"
            width={Math.round(layout.width * zoom)}
            height={Math.round(layout.height * zoom)}
            viewBox={`0 0 ${layout.width} ${layout.height}`}
            style={{
              transform: `translate(${pan.x}px, ${pan.y}px)`,
              transformOrigin: "top left",
            }}
          >
            <defs>
              <marker
                id="rift-er-one"
                viewBox="0 0 12 12"
                refX="10"
                refY="6"
                markerWidth="10"
                markerHeight="10"
                orient="auto-start-reverse"
              >
                <path
                  d="M 8 1 L 8 11 M 4 1 L 4 11"
                  stroke="var(--accent)"
                  strokeWidth="1.6"
                  fill="none"
                />
              </marker>
              <marker
                id="rift-er-many"
                viewBox="0 0 14 12"
                refX="2"
                refY="6"
                markerWidth="12"
                markerHeight="10"
                orient="auto-start-reverse"
              >
                <path
                  d="M 12 1 L 2 6 L 12 11 M 2 6 L 12 6"
                  stroke="var(--border-strong)"
                  strokeWidth="1.5"
                  fill="none"
                />
              </marker>
            </defs>

            {/* Edges */}
            {layout.edges.map((edge) => {
              const isConnected =
                selectedTableName != null &&
                (edge.fromTable === selectedTableName ||
                  edge.toTable === selectedTableName);
              const isDimmed = selectedTableName != null && !isConnected;
              const isHovered = hoveredEdgeId === edge.id;
              return (
                <g
                  key={edge.id}
                  data-er-edge={edge.id}
                  onMouseEnter={() => setHoveredEdgeId(edge.id)}
                  onMouseLeave={() => setHoveredEdgeId(null)}
                  style={{ opacity: isDimmed ? 0.25 : 1 }}
                >
                  <path
                    d={edge.path}
                    fill="none"
                    stroke={
                      isConnected || isHovered
                        ? "var(--accent)"
                        : "var(--border-strong)"
                    }
                    strokeWidth={isConnected || isHovered ? 2.1 : 1.4}
                    markerStart={
                      edge.cardinality === "one_to_one"
                        ? "url(#rift-er-one)"
                        : "url(#rift-er-many)"
                    }
                    markerEnd="url(#rift-er-one)"
                  />
                  {(showLabels || isConnected || isHovered) && (
                    <g>
                      <rect
                        x={edge.labelX - 48}
                        y={edge.labelY - 10}
                        width={96}
                        height={14}
                        rx={3}
                        fill="var(--bg-base)"
                        stroke="var(--border-subtle)"
                        strokeWidth={0.75}
                      />
                      <text
                        x={edge.labelX}
                        y={edge.labelY}
                        textAnchor="middle"
                        fontSize="9.5"
                        fontFamily="JetBrains Mono, monospace"
                        fill={
                          isConnected || isHovered
                            ? "var(--accent)"
                            : "var(--text-secondary)"
                        }
                      >
                        {edge.labelText.length > 18
                          ? `${edge.labelText.slice(0, 17)}…`
                          : edge.labelText}
                      </text>
                    </g>
                  )}
                </g>
              );
            })}

            {/* Table Cards */}
            {layout.nodes.map((node) => {
              const isSelected = selectedTableName === node.id;
              const isNeighbor = highlightedNeighborTables.has(node.id);
              const isSearchHit = matchedTables.has(node.id);
              const isDimmed =
                (selectedTableName != null && !isNeighbor) ||
                (searchQuery.trim().length > 0 && !isSearchHit);

              return (
                <g
                  key={node.id}
                  data-er-node={node.id}
                  transform={`translate(${node.x}, ${node.y})`}
                  onClick={(e) => {
                    e.stopPropagation();
                    setSelectedTableName((prev) =>
                      prev === node.id ? null : node.id,
                    );
                  }}
                  onDoubleClick={(e) => {
                    e.stopPropagation();
                    if (activeConnection) {
                      openTableTab(
                        activeConnection,
                        node.table.object_id,
                        node.table.name,
                        "data",
                        defaultExplorerLimit,
                      );
                    }
                  }}
                  style={{
                    cursor: "pointer",
                    opacity: isDimmed ? 0.35 : 1,
                  }}
                >
                  <rect
                    x={0}
                    y={0}
                    width={node.width}
                    height={node.height}
                    rx={6}
                    fill="var(--bg-surface)"
                    stroke={
                      isSelected || isSearchHit
                        ? "var(--accent)"
                        : "var(--border-subtle)"
                    }
                    strokeWidth={isSelected || isSearchHit ? 2 : 1.25}
                  />
                  <rect
                    x={0}
                    y={0}
                    width={node.width}
                    height={32}
                    rx={6}
                    fill="var(--bg-elevated)"
                  />
                  <line
                    x1={0}
                    y1={32}
                    x2={node.width}
                    y2={32}
                    stroke="var(--border-subtle)"
                    strokeWidth={1}
                  />
                  <text
                    x={10}
                    y={20}
                    fontSize="11.5"
                    fontWeight="600"
                    fontFamily="JetBrains Mono, monospace"
                    fill="var(--text-primary)"
                  >
                    {node.table.name.length > 24
                      ? `${node.table.name.slice(0, 23)}…`
                      : node.table.name}
                  </text>
                  {node.rowCountEstimate != null && (
                    <text
                      x={node.width - 10}
                      y={20}
                      textAnchor="end"
                      fontSize="9.5"
                      fontFamily="JetBrains Mono, monospace"
                      fill="var(--text-muted)"
                    >
                      ~{node.rowCountEstimate.toLocaleString()}
                    </text>
                  )}

                  {node.columns.map((col) => {
                    const keyBadge = col.isPrimaryKey
                      ? "PK"
                      : col.isForeignKey
                        ? "FK"
                        : "";
                    const badgeFill = col.isPrimaryKey
                      ? "var(--accent)"
                      : "var(--status-warning)";
                    return (
                      <g key={col.name}>
                        {keyBadge && (
                          <text
                            x={10}
                            y={col.yOffset + 3.5}
                            fontSize="9"
                            fontWeight="700"
                            fontFamily="JetBrains Mono, monospace"
                            fill={badgeFill}
                          >
                            {keyBadge}
                          </text>
                        )}
                        <text
                          x={32}
                          y={col.yOffset + 3.5}
                          fontSize="10.5"
                          fontFamily="JetBrains Mono, monospace"
                          fill="var(--text-primary)"
                        >
                          {col.name.length > 18
                            ? `${col.name.slice(0, 17)}…`
                            : col.name}
                        </text>
                        <text
                          x={node.width - 10}
                          y={col.yOffset + 3.5}
                          textAnchor="end"
                          fontSize="9.5"
                          fontFamily="JetBrains Mono, monospace"
                          fill="var(--text-muted)"
                        >
                          {col.dataType.length > 14
                            ? `${col.dataType.slice(0, 13)}…`
                            : col.dataType}
                        </text>
                      </g>
                    );
                  })}

                  {node.hiddenColumnCount > 0 && (
                    <text
                      x={10}
                      y={node.height - 9}
                      fontSize="9.5"
                      fill="var(--text-muted)"
                    >
                      +{node.hiddenColumnCount} more column
                      {node.hiddenColumnCount === 1 ? "" : "s"}
                    </text>
                  )}
                </g>
              );
            })}
          </svg>
        </div>
      )}

      {/* Footer status */}
      <footer className="flex h-7 shrink-0 items-center justify-between border-t border-[var(--border-subtle)] bg-[var(--bg-base)] px-3 text-[0.6875rem] text-[var(--text-muted)]">
        <div className="flex items-center gap-3 tabular-nums">
          <span>{layout?.nodes.length ?? 0} tables</span>
          <span>{layout?.edges.length ?? 0} foreign keys</span>
          {layout && !layout.autoShowLabels && showLabelsOverride === null && (
            <span>Labels auto-hidden (&gt;25 edges); hover or click table to inspect</span>
          )}
        </div>
        <div>
          {selectedTableName
            ? `Focused: ${selectedTableName} (double-click card to open table)`
            : "Click a table to isolate relationships · Drag canvas to pan · Ctrl+Wheel to zoom"}
        </div>
      </footer>
    </section>
  );
}
