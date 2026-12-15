import {
  Check,
  Clock,
  Copy,
  GitCommitHorizontal,
  Lock,
  Plus,
  RefreshCw,
  Trash2,
} from "lucide-react";
import { useEffect, useId, useState } from "react";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Input";
import type { StageRedisCommandInput } from "@/stores/stagingStore";
import type { RedisKeyInspection } from "@/types";

export interface RedisInspectorProps {
  tabId: string;
  inspection: RedisKeyInspection | null;
  loading?: boolean;
  error?: string | null;
  readOnly?: boolean;
  stagedCount?: number;
  onRefresh: () => void;
  onOpenStaging: () => void;
  onStageCommand: (input: StageRedisCommandInput) => void;
}

type StringViewMode = "text" | "json" | "hex";

export function formatRedisTtlLabel(ttlMs: number): string {
  if (ttlMs === -1) return "No expiry";
  if (ttlMs < -1) return "Missing";
  const seconds = Math.max(0, Math.round(ttlMs / 1000));
  return `${seconds}s`;
}

function tryPrettyJson(raw: string): { formatted: string; valid: boolean } {
  try {
    return {
      formatted: JSON.stringify(JSON.parse(raw), null, 2),
      valid: true,
    };
  } catch {
    return { formatted: raw, valid: false };
  }
}

export function RedisInspector({
  inspection,
  loading = false,
  error = null,
  readOnly = false,
  stagedCount = 0,
  onRefresh,
  onOpenStaging,
  onStageCommand,
}: RedisInspectorProps) {
  const [copied, setCopied] = useState(false);
  const [ttlDraft, setTtlDraft] = useState<string>("");
  const [stringView, setStringView] = useState<StringViewMode>("text");
  const [stringDraft, setStringDraft] = useState<string>("");

  const [newHashField, setNewHashField] = useState("");
  const [newHashValue, setNewHashValue] = useState("");
  const [editingHashField, setEditingHashField] = useState<string | null>(null);
  const [editingHashVal, setEditingHashVal] = useState("");

  const [newListItem, setNewListItem] = useState("");
  const [editingListIdx, setEditingListIdx] = useState<number | null>(null);
  const [editingListVal, setEditingListVal] = useState("");

  const [newSetMember, setNewSetMember] = useState("");
  const [newZsetMember, setNewZsetMember] = useState("");
  const [newZsetScore, setNewZsetScore] = useState("0");

  const [streamField, setStreamField] = useState("");
  const [streamValue, setStreamValue] = useState("");

  const ttlInputId = useId();
  const stringEditorId = useId();
  const hashFieldId = useId();
  const hashValId = useId();
  const listItemId = useId();
  const setMemberId = useId();
  const zsetMemberId = useId();
  const zsetScoreId = useId();
  const streamFieldId = useId();
  const streamValId = useId();

  useEffect(() => {
    if (!inspection) return;
    setTtlDraft(
      inspection.ttl_ms >= 0
        ? String(Math.max(1, Math.round(inspection.ttl_ms / 1000)))
        : "",
    );
    if (inspection.value.kind === "string") {
      setStringDraft(inspection.value.value.text);
    }
    setEditingHashField(null);
    setEditingListIdx(null);
  }, [inspection]);

  if (loading && !inspection) {
    return (
      <div className="flex flex-1 items-center justify-center p-6 text-xs text-[var(--text-muted)]">
        Inspecting key...
      </div>
    );
  }

  if (error) {
    return (
      <div className="p-4">
        <div
          role="alert"
          className="rounded-[var(--radius-md)] border border-[var(--status-danger)] bg-[var(--status-danger-soft)] p-3 font-mono text-xs text-[var(--status-danger)]"
        >
          {error}
        </div>
      </div>
    );
  }

  if (!inspection) {
    return (
      <div className="flex flex-1 items-center justify-center p-6 text-xs text-[var(--text-muted)]">
        Select a Redis key from the explorer to inspect its value and TTL.
      </div>
    );
  }

  const db = inspection.db;
  const key = inspection.key;

  const handleCopyKey = async () => {
    try {
      await navigator.clipboard.writeText(key);
      setCopied(true);
      setTimeout(() => setCopied(false), 1200);
    } catch {
      // Clipboard may be unavailable in headless tests
    }
  };

  const stageExpire = (e: React.FormEvent) => {
    e.preventDefault();
    if (readOnly) return;
    const secs = Number.parseInt(ttlDraft.trim(), 10);
    if (!Number.isInteger(secs) || secs <= 0) return;
    onStageCommand({
      command: "EXPIRE",
      args: [key, String(secs)],
      db,
      kind: "update",
      column: "TTL",
    });
  };

  const renderValueBody = () => {
    switch (inspection.value.kind) {
      case "empty":
        return (
          <div className="rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-base)] p-4 text-xs text-[var(--text-muted)]">
            Key does not exist or has expired.
          </div>
        );

      case "string": {
        const strVal = inspection.value.value;
        const pretty = tryPrettyJson(strVal.text);
        return (
          <div className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="inline-flex items-center rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-base)] p-0.5">
                {(["text", "json", "hex"] as const).map((mode) => (
                  <button
                    key={mode}
                    type="button"
                    aria-pressed={stringView === mode}
                    onClick={() => setStringView(mode)}
                    className={`rounded-[var(--radius-sm)] px-2 py-0.5 text-[0.6875rem] font-medium cursor-pointer ${
                      stringView === mode
                        ? "bg-[var(--bg-elevated)] text-[var(--accent)]"
                        : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                    }`}
                  >
                    {mode === "text"
                      ? "Text"
                      : mode === "json"
                        ? "Pretty JSON"
                        : "Hex"}
                  </button>
                ))}
              </div>
              <span className="tabular-nums font-mono text-[0.6875rem] text-[var(--text-muted)]">
                {strVal.byte_len} bytes{strVal.is_utf8 ? " · UTF-8" : " · Binary"}
              </span>
            </div>

            {stringView === "hex" ? (
              <pre
                data-testid="redis-string-hex"
                className="overflow-x-auto rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-base)] p-3 font-mono text-xs leading-relaxed text-[var(--text-primary)]"
              >
                {strVal.hex_preview || "(empty)"}
              </pre>
            ) : (
              <div className="space-y-2">
                <label
                  htmlFor={stringEditorId}
                  className="block text-[0.6875rem] font-medium text-[var(--text-secondary)]"
                >
                  String Value {stringView === "json" && !pretty.valid ? "(raw text; invalid JSON)" : ""}
                </label>
                <textarea
                  id={stringEditorId}
                  readOnly={readOnly}
                  rows={10}
                  value={
                    stringView === "json" && pretty.valid && stringDraft === strVal.text
                      ? pretty.formatted
                      : stringDraft
                  }
                  onChange={(e) => setStringDraft(e.target.value)}
                  className="w-full rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-base)] p-3 font-mono text-xs text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none"
                />
                {!readOnly && (
                  <div className="flex justify-end">
                    <Button
                      variant="primary"
                      size="xs"
                      disabled={stringDraft === strVal.text}
                      onClick={() =>
                        onStageCommand({
                          command: "SET",
                          args: [key, stringDraft],
                          db,
                          kind: "update",
                          column: "value",
                        })
                      }
                    >
                      Stage SET
                    </Button>
                  </div>
                )}
              </div>
            )}
          </div>
        );
      }

      case "hash": {
        const hashVal = inspection.value.value;
        return (
          <div className="space-y-3">
            {!readOnly && (
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  if (!newHashField.trim()) return;
                  onStageCommand({
                    command: "HSET",
                    args: [key, newHashField.trim(), newHashValue],
                    db,
                    kind: "insert",
                    column: newHashField.trim(),
                  });
                  setNewHashField("");
                  setNewHashValue("");
                }}
                className="flex flex-wrap items-end gap-2 rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-base)] p-2.5"
              >
                <div className="min-w-36 flex-1 space-y-1">
                  <label htmlFor={hashFieldId} className="block text-[0.625rem] text-[var(--text-muted)]">
                    Field
                  </label>
                  <Input
                    id={hashFieldId}
                    value={newHashField}
                    onChange={(e) => setNewHashField(e.target.value)}
                    placeholder="field_name"
                    className="font-mono text-xs"
                  />
                </div>
                <div className="min-w-44 flex-[2] space-y-1">
                  <label htmlFor={hashValId} className="block text-[0.625rem] text-[var(--text-muted)]">
                    Value
                  </label>
                  <Input
                    id={hashValId}
                    value={newHashValue}
                    onChange={(e) => setNewHashValue(e.target.value)}
                    placeholder="value"
                    className="font-mono text-xs"
                  />
                </div>
                <Button type="submit" variant="primary" size="xs">
                  <Plus aria-hidden="true" className="h-3 w-3" />
                  Stage HSET
                </Button>
              </form>
            )}

            <div className="overflow-hidden rounded-[var(--radius-md)] border border-[var(--border-subtle)]">
              <table className="w-full border-collapse text-left text-xs">
                <thead className="bg-[var(--bg-base)] text-[0.6875rem] text-[var(--text-muted)]">
                  <tr>
                    <th scope="col" className="border-b border-[var(--border-subtle)] px-3 py-1.5 font-medium">
                      Field
                    </th>
                    <th scope="col" className="border-b border-[var(--border-subtle)] px-3 py-1.5 font-medium">
                      Value
                    </th>
                    {!readOnly && (
                      <th scope="col" className="w-28 border-b border-[var(--border-subtle)] px-3 py-1.5 text-right font-medium">
                        Actions
                      </th>
                    )}
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--border-subtle)] font-mono">
                  {hashVal.entries.map((entry) => {
                    const isEditing = editingHashField === entry.field;
                    return (
                      <tr key={entry.field} className="hover:bg-[var(--bg-elevated)]">
                        <td className="px-3 py-1.5 text-[var(--accent)]">{entry.field}</td>
                        <td className="px-3 py-1.5 text-[var(--text-primary)]">
                          {isEditing ? (
                            <div className="flex items-center gap-1.5">
                              <Input
                                aria-label={`Edit value for ${entry.field}`}
                                value={editingHashVal}
                                onChange={(e) => setEditingHashVal(e.target.value)}
                                className="h-6 flex-1 font-mono text-xs"
                              />
                              <Button
                                size="xs"
                                variant="primary"
                                onClick={() => {
                                  onStageCommand({
                                    command: "HSET",
                                    args: [key, entry.field, editingHashVal],
                                    db,
                                    kind: "update",
                                    column: entry.field,
                                  });
                                  setEditingHashField(null);
                                }}
                              >
                                Stage
                              </Button>
                            </div>
                          ) : (
                            <button
                              type="button"
                              disabled={readOnly}
                              onClick={() => {
                                setEditingHashField(entry.field);
                                setEditingHashVal(entry.value);
                              }}
                              className="w-full text-left hover:underline disabled:no-underline cursor-pointer disabled:cursor-default"
                            >
                              {entry.value}
                            </button>
                          )}
                        </td>
                        {!readOnly && (
                          <td className="px-3 py-1.5 text-right">
                            <Button
                              variant="ghost"
                              size="xs"
                              aria-label={`Stage HDEL ${entry.field}`}
                              onClick={() =>
                                onStageCommand({
                                  command: "HDEL",
                                  args: [key, entry.field],
                                  db,
                                  kind: "delete",
                                  column: entry.field,
                                })
                              }
                            >
                              <Trash2 aria-hidden="true" className="h-3 w-3 text-[var(--status-danger)]" />
                            </Button>
                          </td>
                        )}
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        );
      }

      case "list": {
        const listVal = inspection.value.value;
        return (
          <div className="space-y-3">
            {!readOnly && (
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  if (!newListItem) return;
                  onStageCommand({
                    command: "RPUSH",
                    args: [key, newListItem],
                    db,
                    kind: "insert",
                  });
                  setNewListItem("");
                }}
                className="flex items-end gap-2 rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-base)] p-2.5"
              >
                <div className="flex-1 space-y-1">
                  <label htmlFor={listItemId} className="block text-[0.625rem] text-[var(--text-muted)]">
                    Append Item (RPUSH)
                  </label>
                  <Input
                    id={listItemId}
                    value={newListItem}
                    onChange={(e) => setNewListItem(e.target.value)}
                    placeholder="New list item"
                    className="font-mono text-xs"
                  />
                </div>
                <Button type="submit" variant="primary" size="xs">
                  <Plus aria-hidden="true" className="h-3 w-3" />
                  Stage RPUSH
                </Button>
              </form>
            )}

            <div className="overflow-hidden rounded-[var(--radius-md)] border border-[var(--border-subtle)]">
              <table className="w-full border-collapse text-left text-xs">
                <thead className="bg-[var(--bg-base)] text-[0.6875rem] text-[var(--text-muted)]">
                  <tr>
                    <th scope="col" className="w-16 border-b border-[var(--border-subtle)] px-3 py-1.5 font-medium">
                      Index
                    </th>
                    <th scope="col" className="border-b border-[var(--border-subtle)] px-3 py-1.5 font-medium">
                      Value
                    </th>
                    {!readOnly && (
                      <th scope="col" className="w-24 border-b border-[var(--border-subtle)] px-3 py-1.5 text-right font-medium">
                        Actions
                      </th>
                    )}
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--border-subtle)] font-mono">
                  {listVal.items.map((item, idx) => {
                    const isEditing = editingListIdx === idx;
                    return (
                      <tr key={`${idx}-${item}`} className="hover:bg-[var(--bg-elevated)]">
                        <td className="tabular-nums px-3 py-1.5 text-[var(--text-muted)]">
                          {idx}
                        </td>
                        <td className="px-3 py-1.5 text-[var(--text-primary)]">
                          {isEditing ? (
                            <div className="flex items-center gap-1.5">
                              <Input
                                aria-label={`Edit list index ${idx}`}
                                value={editingListVal}
                                onChange={(e) => setEditingListVal(e.target.value)}
                                className="h-6 flex-1 font-mono text-xs"
                              />
                              <Button
                                size="xs"
                                variant="primary"
                                onClick={() => {
                                  onStageCommand({
                                    command: "LSET",
                                    args: [key, String(idx), editingListVal],
                                    db,
                                    kind: "update",
                                  });
                                  setEditingListIdx(null);
                                }}
                              >
                                Stage
                              </Button>
                            </div>
                          ) : (
                            <button
                              type="button"
                              disabled={readOnly}
                              onClick={() => {
                                setEditingListIdx(idx);
                                setEditingListVal(item);
                              }}
                              className="w-full text-left hover:underline disabled:no-underline cursor-pointer disabled:cursor-default"
                            >
                              {item}
                            </button>
                          )}
                        </td>
                        {!readOnly && (
                          <td className="px-3 py-1.5 text-right">
                            <Button
                              variant="ghost"
                              size="xs"
                              aria-label={`Stage LREM index ${idx}`}
                              onClick={() =>
                                onStageCommand({
                                  command: "LREM",
                                  args: [key, "1", item],
                                  db,
                                  kind: "delete",
                                })
                              }
                            >
                              <Trash2 aria-hidden="true" className="h-3 w-3 text-[var(--status-danger)]" />
                            </Button>
                          </td>
                        )}
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        );
      }

      case "set": {
        const setVal = inspection.value.value;
        return (
          <div className="space-y-3">
            {!readOnly && (
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  if (!newSetMember.trim()) return;
                  onStageCommand({
                    command: "SADD",
                    args: [key, newSetMember.trim()],
                    db,
                    kind: "insert",
                  });
                  setNewSetMember("");
                }}
                className="flex items-end gap-2 rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-base)] p-2.5"
              >
                <div className="flex-1 space-y-1">
                  <label htmlFor={setMemberId} className="block text-[0.625rem] text-[var(--text-muted)]">
                    Add Member (SADD)
                  </label>
                  <Input
                    id={setMemberId}
                    value={newSetMember}
                    onChange={(e) => setNewSetMember(e.target.value)}
                    placeholder="member"
                    className="font-mono text-xs"
                  />
                </div>
                <Button type="submit" variant="primary" size="xs">
                  <Plus aria-hidden="true" className="h-3 w-3" />
                  Stage SADD
                </Button>
              </form>
            )}

            <div className="overflow-hidden rounded-[var(--radius-md)] border border-[var(--border-subtle)]">
              <table className="w-full border-collapse text-left text-xs">
                <thead className="bg-[var(--bg-base)] text-[0.6875rem] text-[var(--text-muted)]">
                  <tr>
                    <th scope="col" className="border-b border-[var(--border-subtle)] px-3 py-1.5 font-medium">
                      Member
                    </th>
                    {!readOnly && (
                      <th scope="col" className="w-24 border-b border-[var(--border-subtle)] px-3 py-1.5 text-right font-medium">
                        Actions
                      </th>
                    )}
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--border-subtle)] font-mono">
                  {setVal.members.map((member) => (
                    <tr key={member} className="hover:bg-[var(--bg-elevated)]">
                      <td className="px-3 py-1.5 text-[var(--text-primary)]">{member}</td>
                      {!readOnly && (
                        <td className="px-3 py-1.5 text-right">
                          <Button
                            variant="ghost"
                            size="xs"
                            aria-label={`Stage SREM ${member}`}
                            onClick={() =>
                              onStageCommand({
                                command: "SREM",
                                args: [key, member],
                                db,
                                kind: "delete",
                              })
                            }
                          >
                            <Trash2 aria-hidden="true" className="h-3 w-3 text-[var(--status-danger)]" />
                          </Button>
                        </td>
                      )}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        );
      }

      case "zset": {
        const zsetVal = inspection.value.value;
        return (
          <div className="space-y-3">
            {!readOnly && (
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  if (!newZsetMember.trim()) return;
                  onStageCommand({
                    command: "ZADD",
                    args: [key, newZsetScore.trim() || "0", newZsetMember.trim()],
                    db,
                    kind: "insert",
                  });
                  setNewZsetMember("");
                }}
                className="flex flex-wrap items-end gap-2 rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-base)] p-2.5"
              >
                <div className="min-w-44 flex-[2] space-y-1">
                  <label htmlFor={zsetMemberId} className="block text-[0.625rem] text-[var(--text-muted)]">
                    Member
                  </label>
                  <Input
                    id={zsetMemberId}
                    value={newZsetMember}
                    onChange={(e) => setNewZsetMember(e.target.value)}
                    placeholder="member"
                    className="font-mono text-xs"
                  />
                </div>
                <div className="w-28 space-y-1">
                  <label htmlFor={zsetScoreId} className="block text-[0.625rem] text-[var(--text-muted)]">
                    Score
                  </label>
                  <Input
                    id={zsetScoreId}
                    value={newZsetScore}
                    onChange={(e) => setNewZsetScore(e.target.value)}
                    placeholder="0"
                    className="tabular-nums font-mono text-xs"
                  />
                </div>
                <Button type="submit" variant="primary" size="xs">
                  <Plus aria-hidden="true" className="h-3 w-3" />
                  Stage ZADD
                </Button>
              </form>
            )}

            <div className="overflow-hidden rounded-[var(--radius-md)] border border-[var(--border-subtle)]">
              <table className="w-full border-collapse text-left text-xs">
                <thead className="bg-[var(--bg-base)] text-[0.6875rem] text-[var(--text-muted)]">
                  <tr>
                    <th scope="col" className="border-b border-[var(--border-subtle)] px-3 py-1.5 font-medium">
                      Member
                    </th>
                    <th scope="col" className="w-32 border-b border-[var(--border-subtle)] px-3 py-1.5 text-right font-medium">
                      Score
                    </th>
                    {!readOnly && (
                      <th scope="col" className="w-24 border-b border-[var(--border-subtle)] px-3 py-1.5 text-right font-medium">
                        Actions
                      </th>
                    )}
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--border-subtle)] font-mono">
                  {zsetVal.entries.map((entry) => (
                    <tr key={entry.member} className="hover:bg-[var(--bg-elevated)]">
                      <td className="px-3 py-1.5 text-[var(--text-primary)]">{entry.member}</td>
                      <td className="tabular-nums px-3 py-1.5 text-right text-[var(--accent)]">
                        {entry.score}
                      </td>
                      {!readOnly && (
                        <td className="px-3 py-1.5 text-right">
                          <Button
                            variant="ghost"
                            size="xs"
                            aria-label={`Stage ZREM ${entry.member}`}
                            onClick={() =>
                              onStageCommand({
                                command: "ZREM",
                                args: [key, entry.member],
                                db,
                                kind: "delete",
                              })
                            }
                          >
                            <Trash2 aria-hidden="true" className="h-3 w-3 text-[var(--status-danger)]" />
                          </Button>
                        </td>
                      )}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        );
      }

      case "stream": {
        const streamVal = inspection.value.value;
        return (
          <div className="space-y-3">
            {!readOnly && (
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  if (!streamField.trim()) return;
                  onStageCommand({
                    command: "XADD",
                    args: [key, "*", streamField.trim(), streamValue],
                    db,
                    kind: "insert",
                  });
                  setStreamField("");
                  setStreamValue("");
                }}
                className="flex flex-wrap items-end gap-2 rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-base)] p-2.5"
              >
                <div className="min-w-36 flex-1 space-y-1">
                  <label htmlFor={streamFieldId} className="block text-[0.625rem] text-[var(--text-muted)]">
                    Field
                  </label>
                  <Input
                    id={streamFieldId}
                    value={streamField}
                    onChange={(e) => setStreamField(e.target.value)}
                    placeholder="event"
                    className="font-mono text-xs"
                  />
                </div>
                <div className="min-w-44 flex-[2] space-y-1">
                  <label htmlFor={streamValId} className="block text-[0.625rem] text-[var(--text-muted)]">
                    Value
                  </label>
                  <Input
                    id={streamValId}
                    value={streamValue}
                    onChange={(e) => setStreamValue(e.target.value)}
                    placeholder="payload"
                    className="font-mono text-xs"
                  />
                </div>
                <Button type="submit" variant="primary" size="xs">
                  <Plus aria-hidden="true" className="h-3 w-3" />
                  Stage XADD
                </Button>
              </form>
            )}

            <div className="overflow-hidden rounded-[var(--radius-md)] border border-[var(--border-subtle)]">
              <table className="w-full border-collapse text-left text-xs">
                <thead className="bg-[var(--bg-base)] text-[0.6875rem] text-[var(--text-muted)]">
                  <tr>
                    <th scope="col" className="w-44 border-b border-[var(--border-subtle)] px-3 py-1.5 font-medium">
                      Entry ID
                    </th>
                    <th scope="col" className="border-b border-[var(--border-subtle)] px-3 py-1.5 font-medium">
                      Fields
                    </th>
                    {!readOnly && (
                      <th scope="col" className="w-24 border-b border-[var(--border-subtle)] px-3 py-1.5 text-right font-medium">
                        Actions
                      </th>
                    )}
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--border-subtle)] font-mono">
                  {streamVal.entries.map((entry) => (
                    <tr key={entry.id} className="hover:bg-[var(--bg-elevated)]">
                      <td className="tabular-nums px-3 py-1.5 text-[var(--accent)]">
                        {entry.id}
                      </td>
                      <td className="px-3 py-1.5 text-[var(--text-primary)]">
                        {entry.fields.map((f) => `${f.field}=${f.value}`).join(", ")}
                      </td>
                      {!readOnly && (
                        <td className="px-3 py-1.5 text-right">
                          <Button
                            variant="ghost"
                            size="xs"
                            aria-label={`Stage XDEL ${entry.id}`}
                            onClick={() =>
                              onStageCommand({
                                command: "XDEL",
                                args: [key, entry.id],
                                db,
                                kind: "delete",
                              })
                            }
                          >
                            <Trash2 aria-hidden="true" className="h-3 w-3 text-[var(--status-danger)]" />
                          </Button>
                        </td>
                      )}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        );
      }
    }
  };

  return (
    <div
      data-testid="redis-inspector"
      className="flex min-h-0 flex-1 flex-col overflow-hidden bg-[var(--bg-surface)]"
    >
      {/* Key header */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-subtle)] bg-[var(--bg-base)] px-3 py-2">
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <span className="rounded border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-1.5 py-0.5 font-mono text-[0.625rem] text-[var(--text-muted)]">
            db{db}
          </span>
          <span className="truncate font-mono text-xs font-medium text-[var(--text-primary)]">
            {key}
          </span>
          <Button
            variant="ghost"
            size="xs"
            aria-label="Copy key name"
            onClick={() => void handleCopyKey()}
          >
            {copied ? (
              <Check aria-hidden="true" className="h-3 w-3 text-[var(--status-success)]" />
            ) : (
              <Copy aria-hidden="true" className="h-3 w-3" />
            )}
          </Button>
          <span className="rounded border border-[var(--engine-redis)] bg-[var(--bg-elevated)] px-1.5 py-0.5 font-mono text-[0.625rem] font-medium uppercase text-[var(--engine-redis)]">
            {inspection.key_type}
          </span>
          {inspection.encoding && (
            <span className="rounded border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-1.5 py-0.5 font-mono text-[0.625rem] text-[var(--text-muted)]">
              {inspection.encoding}
            </span>
          )}
          <span className="tabular-nums rounded border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-1.5 py-0.5 font-mono text-[0.625rem] text-[var(--text-secondary)]">
            {inspection.memory_bytes !== null
              ? `${inspection.memory_bytes} B`
              : "Memory N/A"}
          </span>
          <span
            data-testid="redis-ttl-badge"
            className="tabular-nums inline-flex items-center gap-1 rounded border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-1.5 py-0.5 font-mono text-[0.625rem] text-[var(--status-warning)]"
          >
            <Clock aria-hidden="true" className="h-2.5 w-2.5" />
            {formatRedisTtlLabel(inspection.ttl_ms)}
          </span>
          {readOnly && (
            <span className="inline-flex items-center gap-1 rounded border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-1.5 py-0.5 text-[0.625rem] text-[var(--text-secondary)]">
              <Lock aria-hidden="true" className="h-2.5 w-2.5" />
              Read-Only
            </span>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {!readOnly && (
            <form onSubmit={stageExpire} className="flex items-center gap-1">
              <label htmlFor={ttlInputId} className="sr-only">
                TTL in seconds
              </label>
              <Input
                id={ttlInputId}
                aria-label="TTL in seconds"
                value={ttlDraft}
                onChange={(e) => setTtlDraft(e.target.value)}
                placeholder="TTL (s)"
                className="h-6 w-20 tabular-nums font-mono text-[0.6875rem]"
              />
              <Button type="submit" variant="ghost" size="xs">
                Stage EXPIRE
              </Button>
              {inspection.ttl_ms >= 0 && (
                <Button
                  type="button"
                  variant="ghost"
                  size="xs"
                  onClick={() =>
                    onStageCommand({
                      command: "PERSIST",
                      args: [key],
                      db,
                      kind: "update",
                      column: "TTL",
                    })
                  }
                >
                  Stage PERSIST
                </Button>
              )}
            </form>
          )}

          {stagedCount > 0 && (
            <Button variant="primary" size="xs" onClick={onOpenStaging}>
              <GitCommitHorizontal aria-hidden="true" className="h-3 w-3" />
              Review Changes
              <span className="tabular-nums rounded bg-[var(--bg-base)] px-1 font-mono text-[0.625rem] text-[var(--text-primary)]">
                {stagedCount}
              </span>
            </Button>
          )}

          <Button variant="ghost" size="xs" onClick={onRefresh} disabled={loading}>
            <RefreshCw
              aria-hidden="true"
              className={`h-3 w-3 ${loading ? "animate-spin" : ""}`}
            />
            Refresh
          </Button>

          <Button
            variant="danger"
            size="xs"
            disabled={readOnly}
            onClick={() =>
              onStageCommand({
                command: "DEL",
                args: [key],
                db,
                kind: "delete",
              })
            }
          >
            <Trash2 aria-hidden="true" className="h-3 w-3" />
            Delete Key
          </Button>
        </div>
      </div>

      {/* Scrollable typed value body */}
      <div className="min-h-0 flex-1 overflow-y-auto p-4">
        {renderValueBody()}
      </div>
    </div>
  );
}
