const ENGINES = [
  { code: "PG", name: "PostgreSQL", colorVar: "var(--engine-postgres)" },
  { code: "MY", name: "MySQL", colorVar: "var(--engine-mysql)" },
  { code: "MA", name: "MariaDB", colorVar: "var(--engine-mariadb)" },
  { code: "MG", name: "MongoDB", colorVar: "var(--engine-mongo)" },
  { code: "RD", name: "Redis", colorVar: "var(--engine-redis)" },
] as const;

export function App() {
  return (
    <main
      className="flex min-h-screen flex-col items-center justify-center p-6"
      style={{
        backgroundColor: "var(--bg-base)",
        color: "var(--text-primary)",
      }}
    >
      <div
        className="w-full max-w-md rounded-lg border p-6"
        style={{
          backgroundColor: "var(--bg-surface)",
          borderColor: "var(--border-subtle)",
        }}
      >
        <div className="flex items-center gap-3">
          <img
            src="/riftdb.svg"
            alt="RiftDB monogram"
            className="h-8 w-8 shrink-0"
          />
          <div className="flex flex-col">
            <div className="flex items-center gap-2">
              <h1 className="text-sm font-semibold tracking-tight">RiftDB</h1>
              <span
                className="tabular-nums rounded border px-1.5 py-0.5 font-mono text-[11px]"
                style={{
                  borderColor: "var(--border-subtle)",
                  color: "var(--accent)",
                  backgroundColor: "var(--accent-soft)",
                }}
              >
                v0.1.0
              </span>
            </div>
            <p
              className="text-xs"
              style={{ color: "var(--text-secondary)" }}
            >
              Local-first database workbench · Quiet Chrome, Loud Data
            </p>
          </div>
        </div>

        <div
          className="mt-5 grid grid-cols-5 gap-1.5 border-t pt-4"
          style={{ borderColor: "var(--border-subtle)" }}
        >
          {ENGINES.map((engine) => (
            <div
              key={engine.code}
              className="flex flex-col items-center gap-1 rounded border py-2"
              style={{
                backgroundColor: "var(--bg-elevated)",
                borderColor: "var(--border-subtle)",
              }}
            >
              <span
                className="font-mono text-[11px] font-semibold"
                style={{ color: engine.colorVar }}
              >
                {engine.code}
              </span>
              <span
                className="text-[11px]"
                style={{ color: "var(--text-secondary)" }}
              >
                {engine.name}
              </span>
            </div>
          ))}
        </div>
      </div>
    </main>
  );
}
