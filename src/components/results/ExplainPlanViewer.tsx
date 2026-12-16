import {
  AlertTriangle,
  ChevronDown,
  ChevronRight,
  ChevronsDownUp,
  ChevronsUpDown,
  Code2,
  Copy,
  Flame,
  GitBranch,
  RotateCcw,
} from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { Button } from "@/components/ui/Button";
import { copyTextToClipboard } from "@/lib/formatters";
import { useToastStore } from "@/stores";
import type {
  ExplainHotspotKind,
  ExplainPlanNode,
  ExplainPlanResponse,
} from "@/types";

export interface ExplainPlanViewerProps {
  plan: ExplainPlanResponse;
}

function collectNodeIds(node: ExplainPlanNode, out: string[] = []): string[] {
  out.push(node.id);
  for (const child of node.children) {
    collectNodeIds(child, out);
  }
  return out;
}

function countHotspots(node: ExplainPlanNode): number {
  let count = node.hotspots.length > 0 ? 1 : 0;
  for (const child of node.children) {
    count += countHotspots(child);
  }
  return count;
}

function findNodeById(
  node: ExplainPlanNode,
  id: string | null,
): ExplainPlanNode | null {
  if (!id) return null;
  if (node.id === id) return node;
  for (const child of node.children) {
    const hit = findNodeById(child, id);
    if (hit) return hit;
  }
  return null;
}

function hotspotBadgeLabel(kind: ExplainHotspotKind): string {
  switch (kind) {
    case "seq_scan":
      return "Seq Scan";
    case "row_estimate_skew":
      return "Row Skew";
    case "slow_stage":
      return "Slow Stage";
    case "high_cost":
      return "High Cost";
  }
}

function hotspotBadgeClass(kind: ExplainHotspotKind): string {
  switch (kind) {
    case "seq_scan":
    case "slow_stage":
      return "border-[var(--status-danger)] bg-[var(--status-danger-soft)] text-[var(--status-danger)]";
    case "row_estimate_skew":
    case "high_cost":
      return "border-[var(--status-warning)] bg-[var(--status-warning-soft)] text-[var(--status-warning)]";
  }
}

function formatMs(val: number | null): string {
  if (val === null || Number.isNaN(val)) return "—";
  if (val < 0.01 && val > 0) return "<0.01 ms";
  return `${val.toFixed(2)} ms`;
}

function formatRows(val: number | null): string {
  if (val === null || Number.isNaN(val)) return "—";
  return Math.round(val).toLocaleString();
}

function formatCost(val: number | null): string {
  if (val === null || Number.isNaN(val)) return "—";
  return val.toFixed(1);
}

function PlanTreeNode({
  node,
  depth,
  rootExecMs,
  rootCost,
  collapsedIds,
  selectedId,
  onToggleCollapse,
  onSelect,
}: {
  node: ExplainPlanNode;
  depth: number;
  rootExecMs: number | null;
  rootCost: number | null;
  collapsedIds: Record<string, boolean>;
  selectedId: string | null;
  onToggleCollapse: (id: string) => void;
  onSelect: (id: string) => void;
}) {
  const hasChildren = node.children.length > 0;
  const isCollapsed = Boolean(collapsedIds[node.id]);
  const isSelected = selectedId === node.id;

  const sharePercent = useMemo(() => {
    if (
      rootExecMs &&
      rootExecMs > 0 &&
      (node.self_time_ms ?? node.actual_time_ms) !== null
    ) {
      const val = node.self_time_ms ?? node.actual_time_ms ?? 0;
      return Math.min(100, Math.max(2, Math.round((val / rootExecMs) * 100)));
    }
    if (rootCost && rootCost > 0 && node.total_cost !== null) {
      return Math.min(
        100,
        Math.max(2, Math.round((node.total_cost / rootCost) * 100)),
      );
    }
    return 0;
  }, [node, rootCost, rootExecMs]);

  const hasDangerHotspot = node.hotspots.some(
    (h) => h === "seq_scan" || h === "slow_stage",
  );
  const hasWarnHotspot = node.hotspots.length > 0 && !hasDangerHotspot;

  return (
    <div>
      <div
        role="button"
        tabIndex={0}
        data-testid={`explain-node-${node.id}`}
        onClick={() => onSelect(node.id)}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            onSelect(node.id);
          }
        }}
        style={{ paddingLeft: `${depth * 18 + 8}px` }}
        className={`group flex flex-col gap-1 border-b border-[var(--border-subtle)] py-1.5 pr-3 transition-colors cursor-pointer ${
          isSelected
            ? "bg-[var(--accent-soft)]"
            : "hover:bg-[var(--bg-elevated)]"
        }`}
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-1.5">
            {hasChildren ? (
              <button
                type="button"
                aria-label={`${isCollapsed ? "Expand" : "Collapse"} ${node.node_type}`}
                onClick={(e) => {
                  e.stopPropagation();
                  onToggleCollapse(node.id);
                }}
                className="inline-flex h-4 w-4 shrink-0 items-center justify-center rounded text-[var(--text-muted)] hover:bg-[var(--bg-surface)] hover:text-[var(--text-primary)] cursor-pointer"
              >
                {isCollapsed ? (
                  <ChevronRight className="h-3.5 w-3.5" />
                ) : (
                  <ChevronDown className="h-3.5 w-3.5" />
                )}
              </button>
            ) : (
              <span className="w-4 shrink-0" />
            )}

            <span className="text-xs font-semibold text-[var(--text-primary)]">
              {node.node_type}
            </span>

            {node.relation && (
              <span className="rounded border border-[var(--border-subtle)] bg-[var(--bg-base)] px-1.5 py-0 font-mono text-[0.6875rem] text-[var(--accent)]">
                {node.relation}
                {node.alias && node.alias !== node.relation
                  ? ` (${node.alias})`
                  : ""}
              </span>
            )}

            {node.index_name && (
              <span className="rounded border border-[var(--border-subtle)] bg-[var(--bg-base)] px-1.5 py-0 font-mono text-[0.6875rem] text-[var(--text-secondary)]">
                idx: {node.index_name}
              </span>
            )}

            {node.hotspots.map((hotspot) => (
              <span
                key={hotspot}
                data-testid={`hotspot-${node.id}-${hotspot}`}
                className={`inline-flex items-center gap-1 rounded border px-1.5 py-0 text-[0.625rem] font-medium ${hotspotBadgeClass(
                  hotspot,
                )}`}
              >
                <Flame className="h-2.5 w-2.5" />
                {hotspotBadgeLabel(hotspot)}
              </span>
            ))}
          </div>

          <div className="tabular-nums flex flex-wrap items-center gap-3 font-mono text-[0.6875rem] text-[var(--text-secondary)]">
            {node.actual_time_ms !== null && (
              <span>
                <span className="text-[var(--text-muted)]">time </span>
                <span className="text-[var(--text-primary)]">
                  {formatMs(node.actual_time_ms)}
                </span>
                {node.self_time_ms !== null && hasChildren && (
                  <span className="text-[var(--text-muted)]">
                    {" "}
                    (self {formatMs(node.self_time_ms)})
                  </span>
                )}
              </span>
            )}

            {(node.plan_rows !== null || node.actual_rows !== null) && (
              <span>
                <span className="text-[var(--text-muted)]">rows </span>
                {node.actual_rows !== null && (
                  <span className="text-[var(--text-primary)]">
                    {formatRows(node.actual_rows)}
                  </span>
                )}
                {node.plan_rows !== null && (
                  <span className="text-[var(--text-muted)]">
                    {node.actual_rows !== null
                      ? ` / est ${formatRows(node.plan_rows)}`
                      : `est ${formatRows(node.plan_rows)}`}
                  </span>
                )}
              </span>
            )}

            {node.total_cost !== null && (
              <span>
                <span className="text-[var(--text-muted)]">cost </span>
                <span>{formatCost(node.total_cost)}</span>
              </span>
            )}

            {node.actual_loops !== null && node.actual_loops > 1 && (
              <span>
                <span className="text-[var(--text-muted)]">loops </span>
                <span>{node.actual_loops.toLocaleString()}</span>
              </span>
            )}

            {node.docs_examined !== null && (
              <span>
                <span className="text-[var(--text-muted)]">docs </span>
                <span>{node.docs_examined.toLocaleString()}</span>
              </span>
            )}

            {node.keys_examined !== null && (
              <span>
                <span className="text-[var(--text-muted)]">keys </span>
                <span>{node.keys_examined.toLocaleString()}</span>
              </span>
            )}
          </div>
        </div>

        {sharePercent > 0 && (
          <div className="ml-5.5 flex items-center gap-2">
            <div className="h-1 flex-1 overflow-hidden rounded-full bg-[var(--bg-base)]">
              <div
                style={{ width: `${sharePercent}%` }}
                className={`h-full rounded-full ${
                  hasDangerHotspot
                    ? "bg-[var(--status-danger)]"
                    : hasWarnHotspot
                      ? "bg-[var(--status-warning)]"
                      : "bg-[var(--accent)]"
                }`}
              />
            </div>
            <span className="tabular-nums w-9 text-right font-mono text-[0.625rem] text-[var(--text-muted)]">
              {sharePercent}%
            </span>
          </div>
        )}
      </div>

      {hasChildren &&
        !isCollapsed &&
        node.children.map((child) => (
          <PlanTreeNode
            key={child.id}
            node={child}
            depth={depth + 1}
            rootExecMs={rootExecMs}
            rootCost={rootCost}
            collapsedIds={collapsedIds}
            selectedId={selectedId}
            onToggleCollapse={onToggleCollapse}
            onSelect={onSelect}
          />
        ))}
    </div>
  );
}

export function ExplainPlanViewer({ plan }: ExplainPlanViewerProps) {
  const pushToast = useToastStore((s) => s.pushToast);
  const [viewMode, setViewMode] = useState<"tree" | "raw">("tree");
  const [collapsedIds, setCollapsedIds] = useState<Record<string, boolean>>({});
  const [selectedId, setSelectedId] = useState<string | null>(plan.root.id);

  useEffect(() => {
    setCollapsedIds({});
    setSelectedId(plan.root.id);
    setViewMode("tree");
  }, [plan]);

  const hotspotTotal = useMemo(() => countHotspots(plan.root), [plan.root]);
  const selectedNode = useMemo(
    () => findNodeById(plan.root, selectedId) ?? plan.root,
    [plan.root, selectedId],
  );
  const rootExecMs = plan.execution_time_ms ?? plan.root.actual_time_ms;
  const rootCost = plan.total_cost ?? plan.root.total_cost;

  const handleToggleCollapse = (id: string) => {
    setCollapsedIds((prev) => ({ ...prev, [id]: !prev[id] }));
  };

  const handleExpandAll = () => {
    setCollapsedIds({});
  };

  const handleCollapseAll = () => {
    const next: Record<string, boolean> = {};
    for (const id of collectNodeIds(plan.root)) {
      if (id !== plan.root.id) {
        next[id] = true;
      }
    }
    setCollapsedIds(next);
  };

  const handleCopyJson = async () => {
    const ok = await copyTextToClipboard(plan.raw_json);
    pushToast({
      variant: ok ? "success" : "info",
      title: ok ? "Copied EXPLAIN JSON" : "Prepared EXPLAIN JSON",
      description: `${plan.engine.toUpperCase()} execution plan copied to clipboard.`,
    });
  };

  return (
    <div
      data-testid="explain-plan-viewer"
      className="flex min-h-0 flex-1 flex-col overflow-hidden bg-[var(--bg-surface)]"
    >
      {/* Summary Header */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-subtle)] bg-[var(--bg-base)] px-3 py-1.5 text-xs">
        <div className="tabular-nums flex flex-wrap items-center gap-2">
          <span className="inline-flex items-center gap-1 rounded border border-[var(--accent)] bg-[var(--accent-soft)] px-1.5 py-0.5 font-mono text-[0.6875rem] font-medium text-[var(--accent)]">
            <GitBranch className="h-3 w-3" />
            {plan.analyzed ? "EXPLAIN ANALYZE" : "EXPLAIN"}
          </span>

          {plan.rolled_back && (
            <span className="inline-flex items-center gap-1 rounded border border-[var(--status-success)] bg-[var(--status-success-soft)] px-1.5 py-0.5 font-mono text-[0.6875rem] text-[var(--status-success)]">
              <RotateCcw className="h-3 w-3" />
              Rolled Back Dry Run
            </span>
          )}

          {plan.planning_time_ms !== null && (
            <span className="font-mono text-[0.6875rem] text-[var(--text-secondary)]">
              Plan: {formatMs(plan.planning_time_ms)}
            </span>
          )}

          {plan.execution_time_ms !== null && (
            <span className="font-mono text-[0.6875rem] font-medium text-[var(--text-primary)]">
              Exec: {formatMs(plan.execution_time_ms)}
            </span>
          )}

          {plan.total_cost !== null && (
            <span className="font-mono text-[0.6875rem] text-[var(--text-secondary)]">
              Cost: {formatCost(plan.total_cost)}
            </span>
          )}

          {hotspotTotal > 0 && (
            <span
              data-testid="explain-hotspot-summary"
              className="inline-flex items-center gap-1 rounded border border-[var(--status-warning)] bg-[var(--status-warning-soft)] px-1.5 py-0.5 font-mono text-[0.6875rem] text-[var(--status-warning)]"
            >
              <Flame className="h-3 w-3" />
              {hotspotTotal} hotspot node{hotspotTotal === 1 ? "" : "s"}
            </span>
          )}
        </div>

        <div className="flex items-center gap-1.5">
          {viewMode === "tree" && (
            <>
              <Button variant="ghost" size="xs" onClick={handleExpandAll}>
                <ChevronsUpDown className="h-3 w-3" />
                Expand All
              </Button>
              <Button variant="ghost" size="xs" onClick={handleCollapseAll}>
                <ChevronsDownUp className="h-3 w-3" />
                Collapse All
              </Button>
            </>
          )}

          <div
            role="group"
            aria-label="Explain view mode"
            className="flex items-center rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-0.5"
          >
            <button
              type="button"
              onClick={() => setViewMode("tree")}
              className={`rounded-[var(--radius-sm)] px-2 py-0.5 text-[0.6875rem] cursor-pointer ${
                viewMode === "tree"
                  ? "bg-[var(--accent-soft)] text-[var(--accent)]"
                  : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
              }`}
            >
              Tree
            </button>
            <button
              type="button"
              onClick={() => setViewMode("raw")}
              className={`inline-flex items-center gap-1 rounded-[var(--radius-sm)] px-2 py-0.5 text-[0.6875rem] cursor-pointer ${
                viewMode === "raw"
                  ? "bg-[var(--accent-soft)] text-[var(--accent)]"
                  : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
              }`}
            >
              <Code2 className="h-3 w-3" />
              Raw JSON
            </button>
          </div>

          <Button
            variant="ghost"
            size="xs"
            onClick={() => void handleCopyJson()}
          >
            <Copy className="h-3 w-3" />
            Copy JSON
          </Button>
        </div>
      </div>

      {/* Warnings */}
      {plan.warnings.length > 0 && (
        <div className="flex flex-col gap-1 border-b border-[var(--border-subtle)] bg-[var(--status-warning-soft)] px-3 py-1.5 text-[0.75rem] text-[var(--status-warning)]">
          {plan.warnings.map((w, i) => (
            <div key={i} className="flex items-center gap-1.5">
              <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
              <span>{w}</span>
            </div>
          ))}
        </div>
      )}

      {/* Main Viewer Body */}
      {viewMode === "raw" ? (
        <pre
          data-testid="explain-raw-json"
          className="min-h-0 flex-1 overflow-auto p-3 font-mono-code text-xs text-[var(--text-primary)] rift-scroll"
        >
          {plan.raw_json}
        </pre>
      ) : (
        <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
          <div className="min-h-0 flex-1 overflow-y-auto rift-scroll">
            <PlanTreeNode
              node={plan.root}
              depth={0}
              rootExecMs={rootExecMs}
              rootCost={rootCost}
              collapsedIds={collapsedIds}
              selectedId={selectedNode.id}
              onToggleCollapse={handleToggleCollapse}
              onSelect={setSelectedId}
            />
          </div>

          {/* Selected Node Detail Bar */}
          <div
            data-testid="explain-node-details"
            className="shrink-0 border-t border-[var(--border-subtle)] bg-[var(--bg-base)] px-3 py-2 text-[0.75rem]"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <span className="font-semibold text-[var(--text-primary)]">
                  {selectedNode.node_type}
                </span>
                {selectedNode.relation && (
                  <span className="font-mono text-[0.6875rem] text-[var(--accent)]">
                    {selectedNode.relation}
                  </span>
                )}
                {selectedNode.scan_type &&
                  selectedNode.scan_type !== selectedNode.node_type && (
                    <span className="font-mono text-[0.6875rem] text-[var(--text-muted)]">
                      [{selectedNode.scan_type}]
                    </span>
                  )}
              </div>

              {selectedNode.buffers && (
                <div className="tabular-nums flex flex-wrap items-center gap-2 font-mono text-[0.6875rem] text-[var(--text-secondary)]">
                  <span>Buffers:</span>
                  {selectedNode.buffers.shared_hit !== null && (
                    <span>hit={selectedNode.buffers.shared_hit}</span>
                  )}
                  {selectedNode.buffers.shared_read !== null && (
                    <span>read={selectedNode.buffers.shared_read}</span>
                  )}
                  {selectedNode.buffers.shared_dirtied !== null && (
                    <span>dirtied={selectedNode.buffers.shared_dirtied}</span>
                  )}
                  {selectedNode.buffers.shared_written !== null && (
                    <span>written={selectedNode.buffers.shared_written}</span>
                  )}
                  {selectedNode.buffers.temp_read !== null && (
                    <span>temp_read={selectedNode.buffers.temp_read}</span>
                  )}
                  {selectedNode.buffers.temp_written !== null && (
                    <span>temp_written={selectedNode.buffers.temp_written}</span>
                  )}
                </div>
              )}
            </div>

            {selectedNode.filter && (
              <div className="mt-1 truncate font-mono-code text-[0.6875rem] text-[var(--text-secondary)]">
                {selectedNode.filter}
              </div>
            )}

            {selectedNode.extra.length > 0 && (
              <div className="mt-1 flex flex-wrap gap-2 font-mono text-[0.6875rem] text-[var(--text-muted)]">
                {selectedNode.extra.map((item, idx) => (
                  <span
                    key={idx}
                    className="rounded border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-1.5 py-0"
                  >
                    {item}
                  </span>
                ))}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
