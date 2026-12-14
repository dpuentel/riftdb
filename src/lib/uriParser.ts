import type { EngineKind, TlsMode } from "@/types";

export interface ParsedUriFields {
  engine: EngineKind;
  host: string;
  port: number;
  database_name: string | null;
  username: string | null;
  password: string | null;
  tls_mode: TlsMode;
}

const DEFAULT_PORTS: Record<EngineKind, number> = {
  postgres: 5432,
  mysql: 3306,
  mariadb: 3306,
  mongo: 27017,
  redis: 6379,
};

export function getDefaultPort(engine: EngineKind): number {
  return DEFAULT_PORTS[engine];
}

export function parseConnectionUri(raw: string): ParsedUriFields {
  const trimmed = raw.trim();
  if (!trimmed) {
    throw new Error("Connection URI cannot be empty.");
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error("Invalid connection URI format.");
  }

  const scheme = parsed.protocol.replace(/:$/, "").toLowerCase();
  let engine: EngineKind;
  let implicitTls = false;

  switch (scheme) {
    case "postgres":
    case "postgresql":
      engine = "postgres";
      break;
    case "mysql":
      engine = "mysql";
      break;
    case "mariadb":
      engine = "mariadb";
      break;
    case "mongodb":
      engine = "mongo";
      break;
    case "mongodb+srv":
      engine = "mongo";
      implicitTls = true;
      break;
    case "redis":
      engine = "redis";
      break;
    case "rediss":
      engine = "redis";
      implicitTls = true;
      break;
    default:
      throw new Error(`Unsupported URI scheme '${scheme}'.`);
  }

  if (!parsed.hostname) {
    throw new Error("Connection URI is missing a host.");
  }

  const port = parsed.port ? Number(parsed.port) : DEFAULT_PORTS[engine];
  const username = parsed.username ? decodeURIComponent(parsed.username) : null;
  const password = parsed.password ? decodeURIComponent(parsed.password) : null;
  const rawDb = parsed.pathname.replace(/^\/+/, "").trim();
  const database_name = rawDb ? decodeURIComponent(rawDb) : null;

  let tls_mode: TlsMode = implicitTls ? "verify_full" : "disable";
  for (const [k, v] of parsed.searchParams.entries()) {
    const key = k.toLowerCase();
    const val = v.toLowerCase();
    if (key === "sslmode" || key === "ssl-mode") {
      if (val === "disable") tls_mode = "disable";
      else if (val === "prefer" || val === "allow") tls_mode = "prefer";
      else if (val === "require" || val === "required") tls_mode = "require";
      else if (val === "verify-ca" || val === "verify_ca") tls_mode = "verify_ca";
      else if (
        val === "verify-full" ||
        val === "verify_full" ||
        val === "verify-identity"
      ) {
        tls_mode = "verify_full";
      }
    } else if (
      (key === "tls" || key === "ssl") &&
      (val === "true" || val === "1") &&
      tls_mode === "disable"
    ) {
      tls_mode = "require";
    }
  }

  return {
    engine,
    host: parsed.hostname,
    port,
    database_name,
    username,
    password,
    tls_mode,
  };
}
