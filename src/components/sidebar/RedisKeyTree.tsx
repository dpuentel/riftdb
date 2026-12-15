import {
  ChevronDown,
  ChevronRight,
  Folder,
  Key,
  RefreshCw,
} from "lucide-react";
import { useCallback, useEffect, useId, useMemo, useState } from "react";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Input";
import { redisScanKeys, RiftIpcError } from "@/lib/tauri";
import { useTabsStore, useToastStore } from "@/stores";
import type { ConnectionProfile, RedisKeyType, RedisScannedKey } from "@/types";

export interface RedisPrefixNode {
  id: string;
  name: string;
  fullPath: string;
  isLeaf: boolean;
  keyCount: number;
  keyInfo?: RedisScannedKey;
  children: RedisPrefixNode[];
}

/**
 * Builds a deterministic hierarchical prefix tree from flat `SCAN` keys
 * grouped by `delimiter` (default `:`). Branches are sorted ahead of leaf keys.
 */
export function buildRedisPrefixTree(
  keys: RedisScannedKey[],
  delimiter = ":",
): RedisPrefixNode[] {
  const delim = delimiter || ":";

  interface MutableBranch {
    name: string;
    fullPath: string;
    branches: Map<string, MutableBranch>;
    leaves: RedisPrefixNode[];
    keyCount: number;
  }

  const root: MutableBranch = {
    name: "",
    fullPath: "",
    branches: new Map(),
    leaves: [],
    keyCount: 0,
  };

  for (const item of keys) {
    const parts = item.key.split(delim);
    if (parts.length <= 1) {
      root.leaves.push({
        id: `leaf:${item.key}`,
        name: item.key,
        fullPath: item.key,
        isLeaf: true,
        keyCount: 1,
        keyInfo: item,
        children: [],
      });
      root.keyCount += 1;
      continue;
    }

    let curr = root;
    for (let i = 0; i < parts.length - 1; i++) {
      const seg = parts[i] || "(empty)";
      const nextPath = curr.fullPath ? `${curr.fullPath}${delim}${seg}` : seg;
      let child = curr.branches.get(seg);
      if (!child) {
        child = {
          name: seg,
          fullPath: nextPath,
          branches: new Map(),
          leaves: [],
          keyCount: 0,
        };
        curr.branches.set(seg, child);
      }
      child.keyCount += 1;
      curr = child;
    }

    const leafName = parts[parts.length - 1] || item.key;
    curr.leaves.push({
      id: `leaf:${item.key}`,
      name: leafName,
      fullPath: item.key,
      isLeaf: true,
      keyCount: 1,
      keyInfo: item,
      children: [],
    });
  }

  const finalize = (branch: MutableBranch): RedisPrefixNode[] => {
    const branchNodes: RedisPrefixNode[] = Array.from(branch.branches.values())
      .sort((a, b) => a.name.localeCompare(b.name))
      .map((child) => ({
        id: `branch:${child.fullPath}`,
        name: child.name,
        fullPath: child.fullPath,
        isLeaf: false,
        keyCount: child.keyCount,
        children: finalize(child),
      }));

    const leafNodes = [...branch.leaves].sort((a, b) =>
      a.fullPath.localeCompare(b.fullPath),
    );
    return [...branchNodes, ...leafNodes];
  };

  return finalize(root);
}

function shortTypeLabel(keyType: RedisKeyType): string {
  switch (keyType) {
    case "string":
      return "STR";
    case "hash":
      return "HASH";
    case "list":
      return "LIST";
    case "set":
      return "SET";
    case "zset":
      return "ZSET";
    case "stream":
      return "STRM";
    default:
      return "KEY";
  }
}

function formatShortTtl(ttlMs: number): string | null {
  if (ttlMs < 0) return null;
  const secs = Math.max(0, Math.round(ttlMs / 1000));
  return `${secs}s`;
}

function PrefixBranchRows({
  nodes,
  depth,
  expandedPrefixes,
  onTogglePrefix,
  onSelectKey,
}: {
  nodes: RedisPrefixNode[];
  depth: number;
  expandedPrefixes: Record<string, boolean>;
  onTogglePrefix: (fullPath: string) => void;
  onSelectKey: (key: string) => void;
}) {
  return (
    <ul role="group" className="flex flex-col">
      {nodes.map((node) => {
        if (node.isLeaf) {
          const ttlText = node.keyInfo
            ? formatShortTtl(node.keyInfo.ttl_ms)
            : null;
          return (
            <li key={node.id} role="treeitem" aria-selected={false}>
              <button
                type="button"
                onClick={() => onSelectKey(node.fullPath)}
                style={{ paddingLeft: `${depth * 12 + 8}px` }}
                className="flex h-6 w-full items-center gap-1.5 rounded-[var(--radius-sm)] pr-1.5 text-left text-xs text-[var(--text-secondary)] hover:bg-[var(--bg-elevated)] hover:text-[var(--text-primary)] cursor-pointer"
              >
                <Key
                  aria-hidden="true"
                  className="h-3 w-3 shrink-0 text-[var(--engine-redis)]"
                />
                <span className="min-w-0 flex-1 truncate font-mono text-[0.6875rem]">
                  {node.name}
                </span>
                {node.keyInfo && (
                  <span className="shrink-0 rounded border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-1 font-mono text-[0.5625rem] uppercase text-[var(--text-muted)]">
                    {shortTypeLabel(node.keyInfo.key_type)}
                  </span>
                )}
                {ttlText && (
                  <span className="tabular-nums shrink-0 font-mono text-[0.5625rem] text-[var(--status-warning)]">
                    {ttlText}
                  </span>
                )}
              </button>
            </li>
          );
        }

        const isExpanded = Boolean(expandedPrefixes[node.fullPath]);
        return (
          <li
            key={node.id}
            role="treeitem"
            aria-expanded={isExpanded}
          >
            <button
              type="button"
              onClick={() => onTogglePrefix(node.fullPath)}
              style={{ paddingLeft: `${depth * 12 + 4}px` }}
              className="flex h-6 w-full items-center gap-1 rounded-[var(--radius-sm)] pr-1.5 text-left text-xs text-[var(--text-secondary)] hover:bg-[var(--bg-elevated)] hover:text-[var(--text-primary)] cursor-pointer"
            >
              {isExpanded ? (
                <ChevronDown aria-hidden="true" className="h-3 w-3 shrink-0" />
              ) : (
                <ChevronRight aria-hidden="true" className="h-3 w-3 shrink-0" />
              )}
              <Folder
                aria-hidden="true"
                className="h-3 w-3 shrink-0 text-[var(--text-muted)]"
              />
              <span className="min-w-0 flex-1 truncate font-mono text-[0.6875rem]">
                {node.name}
              </span>
              <span className="tabular-nums shrink-0 font-mono text-[0.625rem] text-[var(--text-muted)]">
                {node.keyCount}
              </span>
            </button>
            {isExpanded && node.children.length > 0 && (
              <PrefixBranchRows
                nodes={node.children}
                depth={depth + 1}
                expandedPrefixes={expandedPrefixes}
                onTogglePrefix={onTogglePrefix}
                onSelectKey={onSelectKey}
              />
            )}
          </li>
        );
      })}
    </ul>
  );
}

export interface RedisKeyTreeProps {
  connection: ConnectionProfile;
  scanBatchSize?: number;
}

export function RedisKeyTree({
  connection,
  scanBatchSize = 100,
}: RedisKeyTreeProps) {
  const initialDb = (() => {
    const raw = connection.database_name?.replace(/^db/i, "").trim() ?? "0";
    const parsed = Number.parseInt(raw, 10);
    return Number.isInteger(parsed) && parsed >= 0 && parsed < 16 ? parsed : 0;
  })();

  const defaultDelim =
    typeof connection.options?.delimiter === "string" &&
    connection.options.delimiter.length > 0
      ? connection.options.delimiter
      : ":";

  const dbSelectId = useId();
  const patternInputId = useId();
  const delimInputId = useId();

  const [db, setDb] = useState<number>(initialDb);
  const [pattern, setPattern] = useState<string>("*");
  const [delimiter, setDelimiter] = useState<string>(defaultDelim);
  const [keys, setKeys] = useState<RedisScannedKey[]>([]);
  const [cursor, setCursor] = useState<number>(0);
  const [finished, setFinished] = useState<boolean>(true);
  const [loading, setLoading] = useState<boolean>(false);
  const [expandedPrefixes, setExpandedPrefixes] = useState<Record<string, boolean>>({});

  const openRedisKeyTab = useTabsStore((s) => s.openRedisKeyTab);
  const pushToast = useToastStore((s) => s.pushToast);

  const runScan = useCallback(
    async (nextCursor: number, append: boolean, targetDb = db, targetPattern = pattern) => {
      setLoading(true);
      try {
        const resp = await redisScanKeys({
          connection_id: connection.id,
          db: targetDb,
          cursor: nextCursor,
          pattern: targetPattern.trim() || "*",
          count: scanBatchSize,
          delimiter,
        });
        setKeys((prev) => {
          if (!append) return resp.keys;
          const map = new Map(prev.map((k) => [k.key, k]));
          for (const k of resp.keys) map.set(k.key, k);
          return Array.from(map.values());
        });
        setCursor(resp.cursor);
        setFinished(resp.finished);
      } catch (err) {
        const msg =
          err instanceof RiftIpcError
            ? err.payload.message
            : err instanceof Error
              ? err.message
              : String(err);
        pushToast({
          variant: "error",
          title: `Redis SCAN failed on ${connection.name}`,
          description: msg,
        });
      } finally {
        setLoading(false);
      }
    },
    [connection.id, connection.name, db, delimiter, pattern, pushToast, scanBatchSize],
  );

  useEffect(() => {
    void runScan(0, false, db, pattern);
    // Re-scan when DB changes
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [connection.id, db]);

  const treeNodes = useMemo(
    () => buildRedisPrefixTree(keys, delimiter),
    [keys, delimiter],
  );

  const togglePrefix = (fullPath: string) => {
    setExpandedPrefixes((prev) => ({ ...prev, [fullPath]: !prev[fullPath] }));
  };

  return (
    <div
      data-testid={`redis-key-tree-${connection.id}`}
      className="mt-1 space-y-1.5 pl-4 pr-1 pb-2"
    >
      {/* Controls bar */}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void runScan(0, false, db, pattern);
        }}
        className="flex items-center gap-1"
      >
        <label htmlFor={dbSelectId} className="sr-only">
          Redis logical database
        </label>
        <select
          id={dbSelectId}
          aria-label="Redis logical database"
          value={db}
          onChange={(e) => setDb(Number(e.target.value))}
          className="h-6 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-1 font-mono text-[0.625rem] text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none"
        >
          {Array.from({ length: 16 }, (_, i) => (
            <option key={i} value={i}>
              db{i}
            </option>
          ))}
        </select>

        <label htmlFor={patternInputId} className="sr-only">
          SCAN MATCH pattern
        </label>
        <Input
          id={patternInputId}
          aria-label="SCAN MATCH pattern"
          value={pattern}
          onChange={(e) => setPattern(e.target.value)}
          placeholder="user:*"
          className="h-6 min-w-0 flex-1 px-1.5 font-mono text-[0.6875rem]"
        />

        <label htmlFor={delimInputId} className="sr-only">
          Prefix delimiter
        </label>
        <Input
          id={delimInputId}
          aria-label="Prefix delimiter"
          value={delimiter}
          onChange={(e) => setDelimiter(e.target.value || ":")}
          className="h-6 w-7 px-1 text-center font-mono text-[0.6875rem]"
        />

        <Button
          type="submit"
          variant="ghost"
          size="xs"
          aria-label="Refresh SCAN"
          disabled={loading}
          className="h-6 px-1.5"
        >
          <RefreshCw
            aria-hidden="true"
            className={`h-3 w-3 ${loading ? "animate-spin" : ""}`}
          />
        </Button>
      </form>

      {/* Prefix tree */}
      {treeNodes.length === 0 ? (
        <p className="px-2 py-1 text-[0.6875rem] text-[var(--text-muted)]">
          {loading ? "Scanning keys..." : "No keys matched pattern."}
        </p>
      ) : (
        <ul role="tree" aria-label={`Redis keys in db${db}`} className="flex flex-col">
          <PrefixBranchRows
            nodes={treeNodes}
            depth={0}
            expandedPrefixes={expandedPrefixes}
            onTogglePrefix={togglePrefix}
            onSelectKey={(key) => openRedisKeyTab(connection, db, key)}
          />
        </ul>
      )}

      {/* SCAN cursor footer */}
      <div className="flex items-center justify-between px-1 pt-0.5 text-[0.625rem] text-[var(--text-muted)]">
        <span className="tabular-nums font-mono">{keys.length} scanned</span>
        {!finished && (
          <Button
            type="button"
            variant="ghost"
            size="xs"
            disabled={loading}
            onClick={() => void runScan(cursor, true, db, pattern)}
            className="h-5 px-1.5 text-[0.625rem] text-[var(--accent)]"
          >
            Load More (SCAN)
          </Button>
        )}
      </div>
    </div>
  );
}
