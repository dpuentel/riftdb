import type { EngineKind, EnvironmentTag } from "@/types";

export const ENGINE_META: Record<
  EngineKind,
  { code: string; label: string; colorVar: string }
> = {
  postgres: { code: "PG", label: "PostgreSQL", colorVar: "var(--engine-postgres)" },
  mysql: { code: "MY", label: "MySQL", colorVar: "var(--engine-mysql)" },
  mariadb: { code: "MA", label: "MariaDB", colorVar: "var(--engine-mariadb)" },
  mongo: { code: "MG", label: "MongoDB", colorVar: "var(--engine-mongo)" },
  redis: { code: "RD", label: "Redis", colorVar: "var(--engine-redis)" },
};

export const ENV_META: Record<
  EnvironmentTag,
  { label: string; colorVar: string }
> = {
  local: { label: "LOCAL", colorVar: "var(--env-local)" },
  dev: { label: "DEV", colorVar: "var(--env-dev)" },
  staging: { label: "STAGING", colorVar: "var(--env-staging)" },
  prod: { label: "PROD", colorVar: "var(--env-prod)" },
};

export function EngineBadge({ engine }: { engine: EngineKind }) {
  const meta = ENGINE_META[engine];
  return (
    <span
      className="inline-flex shrink-0 items-center rounded border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-1 py-0.5 font-mono text-[0.625rem] font-semibold leading-none"
      style={{ color: meta.colorVar }}
    >
      {meta.code}
    </span>
  );
}

export function EnvBadge({ environment }: { environment: EnvironmentTag }) {
  const meta = ENV_META[environment];
  return (
    <span
      className="inline-flex shrink-0 items-center rounded border px-1.5 py-0.5 font-mono text-[0.625rem] font-medium leading-none"
      style={{
        color: meta.colorVar,
        borderColor: meta.colorVar,
      }}
    >
      {meta.label}
    </span>
  );
}
