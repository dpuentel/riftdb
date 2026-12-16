import { Code2, Play, Plus, Save, ShieldCheck, Trash2 } from "lucide-react";
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Input";
import { ResizableDialog } from "@/components/ui/ResizableDialog";
import {
  evaluateCustomDecoderIsolated,
  type DecoderExecutionResult,
} from "@/lib/cellDecoders";
import {
  DEFAULT_DECODER_TEMPLATE,
  useDecoderStore,
  useToastStore,
} from "@/stores";
import type { CustomDecoderScript } from "@/types";

export interface DecoderScriptModalProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  initialSampleValue?: string;
}

export function DecoderScriptModal({
  open,
  onOpenChange,
  initialSampleValue = "eyJ1c2VyIjoiYWxpY2UiLCJyb2xlIjoiYWRtaW4ifQ==",
}: DecoderScriptModalProps) {
  const scripts = useDecoderStore((s) => s.scripts);
  const saveScript = useDecoderStore((s) => s.saveScript);
  const deleteScript = useDecoderStore((s) => s.deleteScript);
  const pushToast = useToastStore((s) => s.pushToast);

  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [name, setName] = useState("Custom Decoder");
  const [language, setLanguage] = useState<"ts" | "js">("ts");
  const [code, setCode] = useState(DEFAULT_DECODER_TEMPLATE);
  const [sampleInput, setSampleInput] = useState(initialSampleValue);
  const [testOutput, setTestOutput] = useState<DecoderExecutionResult | null>(
    null,
  );
  const [testing, setTesting] = useState(false);

  const loadScriptIntoForm = (script: CustomDecoderScript | null) => {
    if (!script) {
      setSelectedId(null);
      setName("New Decoder");
      setLanguage("ts");
      setCode(DEFAULT_DECODER_TEMPLATE);
      setTestOutput(null);
      return;
    }
    setSelectedId(script.id);
    setName(script.name);
    setLanguage(script.language);
    setCode(script.code);
    setTestOutput(null);
  };

  useEffect(() => {
    if (!open) return;
    setSampleInput(initialSampleValue);
    loadScriptIntoForm(scripts[0] ?? null);
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps

  const handleSave = async () => {
    const saved = await saveScript({
      id: selectedId ?? undefined,
      name,
      language,
      code,
    });
    setSelectedId(saved.id);
    pushToast({
      variant: "success",
      title: "Decoder script saved",
      description: `${saved.name} (${saved.language.toUpperCase()})`,
    });
  };

  const handleDelete = async () => {
    if (!selectedId) return;
    await deleteScript(selectedId);
    const remaining = useDecoderStore.getState().scripts;
    loadScriptIntoForm(remaining[0] ?? null);
    pushToast({
      variant: "info",
      title: "Decoder script deleted",
    });
  };

  const handleTest = async () => {
    setTesting(true);
    try {
      const draft: CustomDecoderScript = {
        id: selectedId ?? "preview",
        name: name.trim() || "Preview",
        language,
        code,
        created_at: "",
        updated_at: "",
      };
      const res = await evaluateCustomDecoderIsolated(
        draft,
        { kind: "string", value: sampleInput },
        { sample: sampleInput },
        "payload",
      );
      setTestOutput(res);
    } finally {
      setTesting(false);
    }
  };

  return (
    <ResizableDialog
      modalId="decoder-script-modal"
      open={open}
      onOpenChange={onOpenChange}
      heading="Column Value Decoders (JS / TS)"
      description="Create sandboxed TypeScript or JavaScript transform scripts to decode encoded column values."
      defaultWidth={760}
      defaultHeight={560}
      minWidth={560}
      minHeight={420}
      footer={
        <div className="flex w-full items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 text-[0.6875rem] text-[var(--text-muted)]">
            <ShieldCheck className="h-3.5 w-3.5 text-[var(--status-success)]" />
            <span>
              Isolated sandbox: zero DOM, network, storage, or IPC access; 250ms
              timeout.
            </span>
          </div>
          <div className="flex items-center gap-2">
            <Button
              type="button"
              variant="ghost"
              onClick={() => onOpenChange(false)}
            >
              Close
            </Button>
            <Button
              type="button"
              variant="primary"
              onClick={() => void handleSave()}
              data-testid="save-decoder-script-btn"
            >
              <Save className="h-3.5 w-3.5" />
              Save Script
            </Button>
          </div>
        </div>
      }
    >
      <div className="flex min-h-0 flex-1 gap-3 text-xs">
        {/* Left: Saved scripts list */}
        <aside className="w-48 shrink-0 space-y-2 border-r border-[var(--border-subtle)] pr-3">
          <Button
            type="button"
            variant="default"
            size="xs"
            className="w-full"
            onClick={() => loadScriptIntoForm(null)}
            data-testid="new-decoder-script-btn"
          >
            <Plus className="h-3 w-3" />
            New Script
          </Button>

          <div className="space-y-1">
            {scripts.map((s) => (
              <button
                key={s.id}
                type="button"
                onClick={() => loadScriptIntoForm(s)}
                className={`flex w-full items-center justify-between gap-1.5 rounded-[var(--radius-sm)] border px-2 py-1.5 text-left transition-colors cursor-pointer ${
                  selectedId === s.id
                    ? "border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)] font-medium"
                    : "border-transparent bg-[var(--bg-base)] text-[var(--text-secondary)] hover:bg-[var(--bg-elevated)]"
                }`}
              >
                <span className="truncate">{s.name}</span>
                <span className="shrink-0 font-mono text-[0.625rem] uppercase opacity-80">
                  {s.language}
                </span>
              </button>
            ))}
          </div>
        </aside>

        {/* Right: Editor & Playground */}
        <div className="flex min-w-0 flex-1 flex-col gap-3">
          <div className="flex flex-wrap items-center gap-2">
            <Input
              aria-label="Decoder script name"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="Decoder name"
              className="flex-1"
            />
            <div className="inline-flex rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-base)] p-0.5">
              {(["ts", "js"] as const).map((lang) => (
                <button
                  key={lang}
                  type="button"
                  onClick={() => setLanguage(lang)}
                  className={`rounded-[var(--radius-sm)] px-2.5 py-0.5 font-mono text-[0.6875rem] uppercase cursor-pointer ${
                    language === lang
                      ? "bg-[var(--accent-soft)] font-semibold text-[var(--accent)]"
                      : "text-[var(--text-muted)]"
                  }`}
                >
                  {lang}
                </button>
              ))}
            </div>
            {selectedId && (
              <Button
                type="button"
                variant="danger"
                size="xs"
                onClick={() => void handleDelete()}
                aria-label="Delete decoder script"
              >
                <Trash2 className="h-3 w-3" />
              </Button>
            )}
          </div>

          <div className="space-y-1">
            <label
              htmlFor="decoder-script-code"
              className="flex items-center gap-1.5 font-medium text-[var(--text-primary)]"
            >
              <Code2 className="h-3.5 w-3.5 text-[var(--accent)]" />
              <span>
                Transform Function{" "}
                <code className="font-mono text-[0.6875rem] text-[var(--text-muted)]">
                  (value, row, column) =&gt; decoded
                </code>
              </span>
            </label>
            <textarea
              id="decoder-script-code"
              aria-label="Decoder script code"
              value={code}
              onChange={(e) => setCode(e.target.value)}
              rows={8}
              spellCheck={false}
              className="w-full rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-base)] p-2.5 font-mono text-[0.75rem] text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none"
            />
          </div>

          {/* Playground */}
          <div className="space-y-2 rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-base)] p-2.5">
            <div className="flex items-center justify-between gap-2">
              <span className="font-medium text-[var(--text-primary)]">
                Sandbox Test Playground
              </span>
              <Button
                type="button"
                variant="default"
                size="xs"
                disabled={testing}
                onClick={() => void handleTest()}
                data-testid="test-decoder-script-btn"
              >
                <Play className="h-3 w-3 text-[var(--accent)]" />
                {testing ? "Running…" : "Test Script"}
              </Button>
            </div>
            <Input
              aria-label="Sample input value"
              value={sampleInput}
              onChange={(e) => setSampleInput(e.target.value)}
              placeholder="Sample encoded string..."
              className="font-mono"
            />
            {testOutput && (
              <pre
                data-testid="decoder-test-output"
                className={`max-h-28 overflow-auto rounded-[var(--radius-sm)] border p-2 font-mono text-[0.6875rem] ${
                  testOutput.ok
                    ? "border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-primary)]"
                    : "border-[var(--status-danger)] bg-[var(--status-danger-soft)] text-[var(--status-danger)]"
                }`}
              >
                {testOutput.ok ? testOutput.decoded : `Error: ${testOutput.error}`}
              </pre>
            )}
          </div>
        </div>
      </div>
    </ResizableDialog>
  );
}
