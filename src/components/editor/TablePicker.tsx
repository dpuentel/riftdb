import { ChevronDown, Layers, Search, Table2, X } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { Input } from "@/components/ui/Input";
import { useWorkspaceStore } from "@/stores";
import type { ConnectionProfile, SchemaNode } from "@/types";

export interface TablePickerOption {
  value: string;
  label: string;
  schema: string | null;
  nodeId: string;
  kind: SchemaNode["kind"];
  detail: string | null;
}

export interface TablePickerProps {
  connection: ConnectionProfile | null;
  value: string | null;
  onChange: (value: string | null, option?: TablePickerOption) => void;
  compact?: boolean;
  placeholder?: string;
  testIdPrefix?: string;
}

function parseQualifiedTableOption(
  node: SchemaNode,
  engine: ConnectionProfile["engine"],
): TablePickerOption {
  const parts = node.id.split(":");
  const schemaIdx = parts.indexOf("schema");
  if (schemaIdx >= 0 && parts[schemaIdx + 1]) {
    const schema = parts[schemaIdx + 1]!;
    return {
      value: engine === "mongo" ? node.name : `${schema}.${node.name}`,
      label: node.name,
      schema,
      nodeId: node.id,
      kind: node.kind,
      detail: node.detail,
    };
  }
  const dbIdx = parts.indexOf("db");
  if (dbIdx >= 0 && parts[dbIdx + 1]) {
    const db = parts[dbIdx + 1]!;
    return {
      value: engine === "mongo" ? node.name : `${db}.${node.name}`,
      label: node.name,
      schema: db,
      nodeId: node.id,
      kind: node.kind,
      detail: node.detail,
    };
  }
  const tail = parts[parts.length - 1] ?? "";
  if (tail.includes(".")) {
    const dotIdx = tail.indexOf(".");
    const prefix = tail.slice(0, dotIdx).trim();
    const table = tail.slice(dotIdx + 1).trim() || node.name;
    return {
      value: engine === "mongo" ? table : `${prefix}.${table}`,
      label: table,
      schema: prefix || null,
      nodeId: node.id,
      kind: node.kind,
      detail: node.detail,
    };
  }
  return {
    value: node.name,
    label: node.name,
    schema: null,
    nodeId: node.id,
    kind: node.kind,
    detail: node.detail,
  };
}

export function TablePicker({
  connection,
  value,
  onChange,
  compact = false,
  placeholder = "Select target table...",
  testIdPrefix = "table-picker",
}: TablePickerProps) {
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState("");
  const [loading, setLoading] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);

  const schemaNodesByKey = useWorkspaceStore((s) => s.schemaNodesByKey);
  const loadSchemaNodes = useWorkspaceStore((s) => s.loadSchemaNodes);

  const connectionId = connection?.id ?? null;
  const engine = connection?.engine ?? null;
  const databaseName = connection?.database_name ?? null;

  useEffect(() => {
    if (!open || !connectionId || !engine || engine === "redis") {
      return;
    }

    let cancelled = false;
    const ensureTablesLoaded = async () => {
      setLoading(true);
      try {
        const rootKey = `${connectionId}::__root__`;
        let rootNodes = useWorkspaceStore.getState().schemaNodesByKey[rootKey];
        if (!rootNodes) {
          rootNodes = await loadSchemaNodes(connectionId, null).catch(() => []);
        }
        if (cancelled) return;

        const containers = rootNodes.filter(
          (n) => n.kind === "schema" || n.kind === "database",
        );
        const preferred = [
          databaseName?.toLowerCase(),
          engine === "postgres" ? "public" : undefined,
        ].filter((v): v is string => Boolean(v));

        const sorted = [...containers].sort((a, b) => {
          const aPref = preferred.includes(a.name.toLowerCase()) ? 0 : 1;
          const bPref = preferred.includes(b.name.toLowerCase()) ? 0 : 1;
          return aPref - bPref;
        });

        for (const container of sorted.slice(0, 12)) {
          if (cancelled) return;
          const key = `${connectionId}::${container.id}`;
          if (!useWorkspaceStore.getState().schemaNodesByKey[key]) {
            await loadSchemaNodes(connectionId, container.id).catch(() => []);
          }
        }
      } finally {
        if (!cancelled) {
          setLoading(false);
        }
      }
    };

    void ensureTablesLoaded();
    return () => {
      cancelled = true;
    };
  }, [open, connectionId, engine, databaseName, loadSchemaNodes]);

  useEffect(() => {
    if (!open) return;
    const handleOutside = (e: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const handleEsc = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setOpen(false);
      }
    };
    window.addEventListener("mousedown", handleOutside);
    window.addEventListener("keydown", handleEsc);
    return () => {
      window.removeEventListener("mousedown", handleOutside);
      window.removeEventListener("keydown", handleEsc);
    };
  }, [open]);

  const options = useMemo<TablePickerOption[]>(() => {
    if (!connection) return [];
    const prefix = `${connection.id}::`;
    const map = new Map<string, TablePickerOption>();
    for (const [key, nodes] of Object.entries(schemaNodesByKey)) {
      if (!key.startsWith(prefix)) continue;
      for (const node of nodes) {
        if (
          node.kind !== "table" &&
          node.kind !== "view" &&
          node.kind !== "materialized_view" &&
          node.kind !== "collection"
        ) {
          continue;
        }
        const opt = parseQualifiedTableOption(node, connection.engine);
        if (!map.has(opt.value)) {
          map.set(opt.value, opt);
        }
      }
    }
    return Array.from(map.values()).sort((a, b) =>
      a.value.localeCompare(b.value, undefined, { sensitivity: "base" }),
    );
  }, [connection, schemaNodesByKey]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return options;
    return options.filter(
      (opt) =>
        opt.value.toLowerCase().includes(q) ||
        opt.label.toLowerCase().includes(q) ||
        (opt.schema?.toLowerCase().includes(q) ?? false),
    );
  }, [options, search]);

  const trimmedSearch = search.trim();
  const canUseCustom =
    trimmedSearch.length > 0 &&
    !options.some(
      (o) => o.value.toLowerCase() === trimmedSearch.toLowerCase(),
    );

  if (!connection || connection.engine === "redis") {
    return null;
  }

  return (
    <div ref={rootRef} className="relative inline-flex items-center">
      <button
        type="button"
        data-testid={`${testIdPrefix}-trigger`}
        aria-haspopup="listbox"
        aria-expanded={open}
        onClick={() => {
          setSearch("");
          setOpen((prev) => !prev);
        }}
        className={`flex items-center gap-1.5 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-left font-mono text-xs hover:border-[var(--accent)] cursor-pointer ${
          compact ? "h-6 max-w-52 px-2" : "h-7 w-full justify-between px-2.5"
        }`}
      >
        {connection.engine === "mongo" ? (
          <Layers className="h-3 w-3 shrink-0 text-[var(--engine-mongo)]" />
        ) : (
          <Table2 className="h-3 w-3 shrink-0 text-[var(--accent)]" />
        )}
        <span
          className={`truncate ${
            value ? "text-[var(--text-primary)]" : "text-[var(--text-muted)]"
          }`}
        >
          {value || placeholder}
        </span>
        <ChevronDown className="ml-auto h-3 w-3 shrink-0 text-[var(--text-muted)]" />
      </button>

      {open && (
        <div
          role="listbox"
          aria-label="Target table options"
          className="absolute left-0 top-full z-50 mt-1 w-72 overflow-hidden rounded-[var(--radius-md)] border border-[var(--border-strong)] bg-[var(--bg-surface)] shadow-xl"
        >
          <div className="flex items-center gap-1.5 border-b border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-2 py-1.5">
            <Search className="h-3 w-3 shrink-0 text-[var(--text-muted)]" />
            <Input
              autoFocus
              data-testid={`${testIdPrefix}-search`}
              aria-label="Search target table"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search tables..."
              className="h-6 border-0 bg-transparent px-1 text-xs focus:ring-0"
            />
            {value && (
              <button
                type="button"
                data-testid={`${testIdPrefix}-clear`}
                aria-label="Clear target table"
                onClick={() => {
                  onChange(null);
                  setOpen(false);
                }}
                className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded text-[var(--text-muted)] hover:bg-[var(--bg-surface)] hover:text-[var(--text-primary)] cursor-pointer"
              >
                <X className="h-3 w-3" />
              </button>
            )}
          </div>

          <div className="max-h-56 overflow-y-auto p-1 rift-scroll">
            {loading && options.length === 0 && (
              <p className="px-2 py-2 text-xs text-[var(--text-muted)]">
                Loading tables...
              </p>
            )}

            {filtered.map((opt) => {
              const selected = opt.value === value;
              return (
                <button
                  key={opt.nodeId}
                  type="button"
                  role="option"
                  aria-selected={selected}
                  data-testid={`${testIdPrefix}-option-${opt.value}`}
                  onClick={() => {
                    onChange(opt.value, opt);
                    setOpen(false);
                  }}
                  className={`flex w-full items-center gap-2 rounded-[var(--radius-sm)] px-2 py-1.5 text-left text-xs cursor-pointer ${
                    selected
                      ? "bg-[var(--accent-soft)] text-[var(--text-primary)] font-medium"
                      : "text-[var(--text-secondary)] hover:bg-[var(--bg-elevated)] hover:text-[var(--text-primary)]"
                  }`}
                >
                  <Table2 className="h-3 w-3 shrink-0 text-[var(--accent)]" />
                  <span className="truncate font-mono">{opt.label}</span>
                  {opt.schema && (
                    <span className="ml-auto shrink-0 font-mono text-[0.625rem] text-[var(--text-muted)]">
                      {opt.schema}
                    </span>
                  )}
                </button>
              );
            })}

            {canUseCustom && (
              <button
                type="button"
                data-testid={`${testIdPrefix}-custom`}
                onClick={() => {
                  onChange(trimmedSearch);
                  setOpen(false);
                }}
                className="flex w-full items-center gap-2 rounded-[var(--radius-sm)] px-2 py-1.5 text-left text-xs text-[var(--accent)] hover:bg-[var(--bg-elevated)] cursor-pointer"
              >
                <span className="truncate font-mono">
                  Use &ldquo;{trimmedSearch}&rdquo;
                </span>
              </button>
            )}

            {!loading && filtered.length === 0 && !canUseCustom && (
              <p className="px-2 py-3 text-center text-xs text-[var(--text-muted)]">
                No tables found.
              </p>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
