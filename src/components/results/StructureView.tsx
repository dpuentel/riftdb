import { Copy, KeyRound, Link2, RefreshCw } from "lucide-react";
import { EngineBadge } from "@/components/ui/Badges";
import { Button } from "@/components/ui/Button";
import { copyTextToClipboard } from "@/lib/formatters";
import { useToastStore } from "@/stores";
import type { EngineKind, TableStructure } from "@/types";

export interface StructureViewProps {
  structure: TableStructure | null;
  engine?: EngineKind | null;
  loading?: boolean;
  error?: string | null;
  onRefresh?: () => void;
}

export function StructureView({
  structure,
  engine = null,
  loading = false,
  error = null,
  onRefresh,
}: StructureViewProps) {
  const pushToast = useToastStore((s) => s.pushToast);

  if (error) {
    return (
      <div className="flex-1 overflow-auto p-4">
        <div className="rounded-[var(--radius-md)] border border-[var(--status-danger)] bg-[var(--status-danger-soft)] p-3 font-mono text-xs text-[var(--status-danger)]">
          {error}
        </div>
      </div>
    );
  }

  if (loading && !structure) {
    return (
      <div className="flex flex-1 items-center justify-center p-6 text-xs text-[var(--text-secondary)]">
        Introspecting table structure and DDL...
      </div>
    );
  }

  if (!structure) {
    return (
      <div className="flex flex-1 items-center justify-center p-6 text-xs text-[var(--text-muted)]">
        Select a table or view to inspect its structure, indexes, and DDL.
      </div>
    );
  }

  const qualifiedName = structure.schema
    ? `${structure.schema}.${structure.name}`
    : structure.name;

  const handleCopyDdl = async () => {
    if (!structure.ddl) return;
    const ok = await copyTextToClipboard(structure.ddl);
    pushToast({
      variant: ok ? "success" : "info",
      title: ok ? "DDL copied to clipboard" : "DDL ready",
      description: qualifiedName,
    });
  };

  return (
    <section
      aria-label="Table structure and DDL"
      data-testid="structure-view"
      className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-[var(--bg-surface)]"
    >
      {/* Header */}
      <div className="flex h-9 shrink-0 items-center justify-between border-b border-[var(--border-subtle)] bg-[var(--bg-base)] px-3">
        <div className="flex items-center gap-2">
          {engine && <EngineBadge engine={engine} />}
          <span className="font-mono text-xs font-medium text-[var(--text-primary)]">
            {qualifiedName}
          </span>
          {structure.row_count_estimate != null && (
            <span className="tabular-nums rounded border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-1.5 py-0.5 font-mono text-[0.625rem] text-[var(--text-secondary)]">
              ~{structure.row_count_estimate.toLocaleString()} rows
            </span>
          )}
        </div>

        <div className="flex items-center gap-1.5">
          {onRefresh && (
            <Button variant="ghost" size="xs" onClick={onRefresh}>
              <RefreshCw className="h-3 w-3" />
              Refresh
            </Button>
          )}
          <Button
            variant="default"
            size="xs"
            disabled={!structure.ddl}
            onClick={() => void handleCopyDdl()}
          >
            <Copy className="h-3 w-3" />
            Copy DDL
          </Button>
        </div>
      </div>

      {/* Body */}
      <div className="min-h-0 flex-1 space-y-5 overflow-auto p-4">
        {/* Columns */}
        <div>
          <h3 className="mb-2 text-[0.6875rem] font-medium uppercase tracking-wider text-[var(--text-muted)]">
            Columns ({structure.columns.length})
          </h3>
          <div className="overflow-x-auto rounded-[var(--radius-md)] border border-[var(--border-subtle)]">
            <table className="w-full border-collapse text-xs">
              <thead>
                <tr className="border-b border-[var(--border-subtle)] bg-[var(--bg-base)] text-left text-[0.6875rem] text-[var(--text-secondary)]">
                  <th scope="col" className="px-3 py-1.5 font-medium">
                    Name
                  </th>
                  <th scope="col" className="px-3 py-1.5 font-medium">
                    Type
                  </th>
                  <th scope="col" className="px-3 py-1.5 font-medium">
                    Nullable
                  </th>
                  <th scope="col" className="px-3 py-1.5 font-medium">
                    Default
                  </th>
                  <th scope="col" className="px-3 py-1.5 font-medium">
                    Keys
                  </th>
                </tr>
              </thead>
              <tbody>
                {structure.columns.map((col) => (
                  <tr
                    key={col.name}
                    className="border-b border-[var(--border-subtle)] last:border-b-0 hover:bg-[var(--bg-elevated)]"
                  >
                    <td className="px-3 py-1.5 font-mono text-[var(--text-primary)]">
                      {col.name}
                    </td>
                    <td className="px-3 py-1.5 font-mono text-[var(--accent)]">
                      {col.data_type}
                    </td>
                    <td className="px-3 py-1.5 text-[var(--text-secondary)]">
                      {col.nullable ? "YES" : "NO"}
                    </td>
                    <td className="px-3 py-1.5 font-mono text-[var(--text-muted)]">
                      {col.default_value ?? "—"}
                    </td>
                    <td className="px-3 py-1.5">
                      <div className="flex items-center gap-1">
                        {col.is_primary_key && (
                          <span className="inline-flex items-center gap-0.5 rounded bg-[var(--accent-soft)] px-1.5 py-0 text-[0.625rem] font-medium text-[var(--accent)]">
                            <KeyRound className="h-2.5 w-2.5" />
                            PK
                          </span>
                        )}
                        {col.is_foreign_key && (
                          <span className="inline-flex items-center gap-0.5 rounded bg-[var(--status-info-soft)] px-1.5 py-0 text-[0.625rem] font-medium text-[var(--status-info)]">
                            <Link2 className="h-2.5 w-2.5" />
                            FK
                          </span>
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>

        {/* Indexes */}
        <div>
          <h3 className="mb-2 text-[0.6875rem] font-medium uppercase tracking-wider text-[var(--text-muted)]">
            Indexes ({structure.indexes.length})
          </h3>
          {structure.indexes.length > 0 ? (
            <div className="overflow-x-auto rounded-[var(--radius-md)] border border-[var(--border-subtle)]">
              <table className="w-full border-collapse text-xs">
                <thead>
                  <tr className="border-b border-[var(--border-subtle)] bg-[var(--bg-base)] text-left text-[0.6875rem] text-[var(--text-secondary)]">
                    <th scope="col" className="px-3 py-1.5 font-medium">
                      Name
                    </th>
                    <th scope="col" className="px-3 py-1.5 font-medium">
                      Columns
                    </th>
                    <th scope="col" className="px-3 py-1.5 font-medium">
                      Attributes
                    </th>
                    <th scope="col" className="px-3 py-1.5 font-medium">
                      Method
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {structure.indexes.map((idx) => (
                    <tr
                      key={idx.name}
                      className="border-b border-[var(--border-subtle)] last:border-b-0 hover:bg-[var(--bg-elevated)]"
                    >
                      <td className="px-3 py-1.5 font-mono text-[var(--text-primary)]">
                        {idx.name}
                      </td>
                      <td className="px-3 py-1.5 font-mono text-[var(--text-secondary)]">
                        {idx.columns.join(", ")}
                      </td>
                      <td className="px-3 py-1.5">
                        <div className="flex items-center gap-1">
                          {idx.is_primary && (
                            <span className="rounded bg-[var(--accent-soft)] px-1.5 py-0 text-[0.625rem] text-[var(--accent)]">
                              PRIMARY
                            </span>
                          )}
                          {idx.unique && (
                            <span className="rounded bg-[var(--bg-elevated)] px-1.5 py-0 text-[0.625rem] text-[var(--text-secondary)]">
                              UNIQUE
                            </span>
                          )}
                        </div>
                      </td>
                      <td className="px-3 py-1.5 font-mono text-[var(--text-muted)]">
                        {idx.method ?? "—"}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <p className="text-xs text-[var(--text-muted)]">No indexes found.</p>
          )}
        </div>

        {/* Foreign Keys */}
        <div>
          <h3 className="mb-2 text-[0.6875rem] font-medium uppercase tracking-wider text-[var(--text-muted)]">
            Foreign Keys ({structure.foreign_keys.length})
          </h3>
          {structure.foreign_keys.length > 0 ? (
            <div className="overflow-x-auto rounded-[var(--radius-md)] border border-[var(--border-subtle)]">
              <table className="w-full border-collapse text-xs">
                <thead>
                  <tr className="border-b border-[var(--border-subtle)] bg-[var(--bg-base)] text-left text-[0.6875rem] text-[var(--text-secondary)]">
                    <th scope="col" className="px-3 py-1.5 font-medium">
                      Constraint
                    </th>
                    <th scope="col" className="px-3 py-1.5 font-medium">
                      Columns
                    </th>
                    <th scope="col" className="px-3 py-1.5 font-medium">
                      References
                    </th>
                    <th scope="col" className="px-3 py-1.5 font-medium">
                      Actions
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {structure.foreign_keys.map((fk) => (
                    <tr
                      key={fk.name}
                      className="border-b border-[var(--border-subtle)] last:border-b-0 hover:bg-[var(--bg-elevated)]"
                    >
                      <td className="px-3 py-1.5 font-mono text-[var(--text-primary)]">
                        {fk.name}
                      </td>
                      <td className="px-3 py-1.5 font-mono text-[var(--text-secondary)]">
                        {fk.columns.join(", ")}
                      </td>
                      <td className="px-3 py-1.5 font-mono text-[var(--accent)]">
                        {fk.referenced_table} (
                        {fk.referenced_columns.join(", ")})
                      </td>
                      <td className="px-3 py-1.5 font-mono text-[0.6875rem] text-[var(--text-muted)]">
                        {[
                          fk.on_delete ? `ON DELETE ${fk.on_delete}` : null,
                          fk.on_update ? `ON UPDATE ${fk.on_update}` : null,
                        ]
                          .filter(Boolean)
                          .join(" · ") || "—"}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <p className="text-xs text-[var(--text-muted)]">
              No foreign keys found.
            </p>
          )}
        </div>

        {/* DDL */}
        <div>
          <h3 className="mb-2 text-[0.6875rem] font-medium uppercase tracking-wider text-[var(--text-muted)]">
            DDL
          </h3>
          {structure.ddl ? (
            <pre
              data-testid="structure-ddl"
              className="overflow-x-auto rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-base)] p-3 font-mono text-xs leading-relaxed text-[var(--text-primary)]"
            >
              {structure.ddl}
            </pre>
          ) : (
            <p className="text-xs text-[var(--text-muted)]">
              DDL unavailable for this object.
            </p>
          )}
        </div>
      </div>
    </section>
  );
}
