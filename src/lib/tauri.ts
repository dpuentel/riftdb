import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import type {
  AppHealth,
  ConnectionProfile,
  EngineKind,
  QueryExecutionRequest,
  QueryExecutionResponse,
  QueryHistoryEntry,
  RiftErrorPayload,
  SaveConnectionPayload,
  SavedQuery,
  SchemaNode,
  ServerInfo,
  Workspace,
} from "@/types";

export class RiftIpcError extends Error {
  public readonly payload: RiftErrorPayload;

  constructor(payload: RiftErrorPayload) {
    super(payload.message);
    this.name = "RiftIpcError";
    this.payload = payload;
  }
}

export function isTauriRuntime(): boolean {
  return (
    typeof window !== "undefined" &&
    "__TAURI_INTERNALS__" in window &&
    Boolean((window as unknown as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__)
  );
}

function toRiftIpcError(err: unknown): RiftIpcError {
  if (err instanceof RiftIpcError) {
    return err;
  }
  if (typeof err === "object" && err !== null && "code" in err && "message" in err) {
    const candidate = err as Partial<RiftErrorPayload>;
    return new RiftIpcError({
      code: String(candidate.code ?? "INTERNAL_ERROR"),
      message: String(candidate.message ?? "Unknown IPC error"),
      retryable: Boolean(candidate.retryable ?? false),
      statement_hash:
        typeof candidate.statement_hash === "string"
          ? candidate.statement_hash
          : null,
    });
  }
  return new RiftIpcError({
    code: "INTERNAL_ERROR",
    message: err instanceof Error ? err.message : String(err),
    retryable: false,
    statement_hash: null,
  });
}

async function callTauri<T>(
  command: string,
  args?: Record<string, unknown>,
): Promise<T> {
  try {
    return await invoke<T>(command, args);
  } catch (err) {
    throw toRiftIpcError(err);
  }
}

// ---------------------------------------------------------------------------
// Deterministic in-memory mock backend for browser preview & Vitest
// ---------------------------------------------------------------------------

interface MockState {
  workspaces: Workspace[];
  connections: ConnectionProfile[];
  savedQueries: SavedQuery[];
  history: QueryHistoryEntry[];
  cancelledQueryIds: Set<string>;
}

const NOW = "2026-12-14T18:00:00Z";

function createInitialMockState(): MockState {
  const defaultWorkspaceId = "ws-default";
  return {
    workspaces: [
      {
        id: defaultWorkspaceId,
        name: "Default Workspace",
        created_at: NOW,
        updated_at: NOW,
      },
    ],
    connections: [
      {
        id: "conn-pg-local",
        workspace_id: defaultWorkspaceId,
        folder_id: null,
        name: "local-postgres",
        engine: "postgres",
        environment: "local",
        host: "127.0.0.1",
        port: 5432,
        database_name: "riftdb_dev",
        username: "postgres",
        tls: {
          mode: "prefer",
          ca_cert_path: null,
          client_cert_path: null,
          has_client_key: false,
        },
        ssh: {
          enabled: false,
          host: null,
          port: 22,
          username: null,
          auth_method: "password",
          private_key_path: null,
          known_host_fingerprint: null,
        },
        read_only: false,
        secret_ref: "sec-pg-local",
        options: {},
        sort_order: 0,
        created_at: NOW,
        updated_at: NOW,
      },
      {
        id: "conn-my-dev",
        workspace_id: defaultWorkspaceId,
        folder_id: null,
        name: "dev-mysql",
        engine: "mysql",
        environment: "dev",
        host: "127.0.0.1",
        port: 3306,
        database_name: "app_dev",
        username: "riftdb",
        tls: {
          mode: "prefer",
          ca_cert_path: null,
          client_cert_path: null,
          has_client_key: false,
        },
        ssh: {
          enabled: false,
          host: null,
          port: 22,
          username: null,
          auth_method: "password",
          private_key_path: null,
          known_host_fingerprint: null,
        },
        read_only: false,
        secret_ref: "sec-my-dev",
        options: {},
        sort_order: 1,
        created_at: NOW,
        updated_at: NOW,
      },
      {
        id: "conn-ma-staging",
        workspace_id: defaultWorkspaceId,
        folder_id: null,
        name: "staging-mariadb",
        engine: "mariadb",
        environment: "staging",
        host: "127.0.0.1",
        port: 3307,
        database_name: "analytics_stg",
        username: "riftdb",
        tls: {
          mode: "require",
          ca_cert_path: null,
          client_cert_path: null,
          has_client_key: false,
        },
        ssh: {
          enabled: false,
          host: null,
          port: 22,
          username: null,
          auth_method: "password",
          private_key_path: null,
          known_host_fingerprint: null,
        },
        read_only: false,
        secret_ref: "sec-ma-staging",
        options: {},
        sort_order: 2,
        created_at: NOW,
        updated_at: NOW,
      },
      {
        id: "conn-mg-dev",
        workspace_id: defaultWorkspaceId,
        folder_id: null,
        name: "dev-mongodb",
        engine: "mongo",
        environment: "dev",
        host: "127.0.0.1",
        port: 27017,
        database_name: "events",
        username: "riftdb",
        tls: {
          mode: "disable",
          ca_cert_path: null,
          client_cert_path: null,
          has_client_key: false,
        },
        ssh: {
          enabled: false,
          host: null,
          port: 22,
          username: null,
          auth_method: "password",
          private_key_path: null,
          known_host_fingerprint: null,
        },
        read_only: false,
        secret_ref: "sec-mg-dev",
        options: {},
        sort_order: 3,
        created_at: NOW,
        updated_at: NOW,
      },
      {
        id: "conn-rd-prod",
        workspace_id: defaultWorkspaceId,
        folder_id: null,
        name: "prod-redis-ro",
        engine: "redis",
        environment: "prod",
        host: "127.0.0.1",
        port: 6379,
        database_name: "0",
        username: "readonly",
        tls: {
          mode: "verify_full",
          ca_cert_path: null,
          client_cert_path: null,
          has_client_key: false,
        },
        ssh: {
          enabled: false,
          host: null,
          port: 22,
          username: null,
          auth_method: "agent",
          private_key_path: null,
          known_host_fingerprint: null,
        },
        read_only: true,
        secret_ref: "sec-rd-prod",
        options: { delimiter: ":" },
        sort_order: 4,
        created_at: NOW,
        updated_at: NOW,
      },
    ],
    savedQueries: [
      {
        id: "sq-1",
        workspace_id: defaultWorkspaceId,
        connection_id: "conn-pg-local",
        folder_name: "Diagnostics",
        title: "Recent Ledger Entries",
        engine: "postgres",
        body: "SELECT id, account_id, amount, created_at FROM public.ledger ORDER BY id DESC LIMIT 100;",
        created_at: NOW,
        updated_at: NOW,
      },
    ],
    history: [],
    cancelledQueryIds: new Set<string>(),
  };
}

let mockState: MockState = createInitialMockState();

export function __resetMockBackend(): void {
  mockState = createInitialMockState();
}

function mockEngineVersion(engine: EngineKind): string {
  switch (engine) {
    case "postgres":
      return "PostgreSQL 17.2";
    case "mysql":
      return "MySQL 8.4.3";
    case "mariadb":
      return "MariaDB 11.4.4";
    case "mongo":
      return "MongoDB 8.0.4";
    case "redis":
      return "Redis 7.4.1";
  }
}

function mockIsMutating(query: string, engine: EngineKind): boolean {
  const upper = query.trim().toUpperCase();
  if (engine === "redis") {
    return /^(SET|HSET|LPUSH|RPUSH|ZADD|DEL|EXPIRE|FLUSHDB|FLUSHALL)\b/.test(
      upper,
    );
  }
  if (engine === "mongo") {
    return /\.(insertOne|insertMany|updateOne|updateMany|deleteOne|deleteMany|drop|dropDatabase)\s*\(/i.test(
      query,
    );
  }
  return /^(INSERT|UPDATE|DELETE|DROP|TRUNCATE|ALTER|CREATE|GRANT|REVOKE)\b/.test(
    upper,
  );
}

function mockIsDestructive(query: string, engine: EngineKind): boolean {
  const upper = query.trim().toUpperCase();
  if (engine === "redis") {
    return /^(FLUSHDB|FLUSHALL)\b/.test(upper);
  }
  if (engine === "mongo") {
    return /\.(drop|dropDatabase|deleteMany)\s*\(/i.test(query);
  }
  return /^(DROP|TRUNCATE)\b/.test(upper) || /\b(DELETE|UPDATE)\b(?![\s\S]*\bWHERE\b)/i.test(upper);
}

function mockHash(input: string): string {
  let acc = 2166136261;
  for (let i = 0; i < input.length; i++) {
    acc ^= input.charCodeAt(i);
    acc = Math.imul(acc, 16777619);
  }
  return `mock:${(acc >>> 0).toString(16)}`;
}

function mockSchemaNodes(
  connection: ConnectionProfile,
  parentId: string | null,
): SchemaNode[] {
  if (!parentId) {
    switch (connection.engine) {
      case "postgres":
        return [
          {
            id: `${connection.id}:schema:public`,
            name: "public",
            kind: "schema",
            detail: "default",
            has_children: true,
            metadata: null,
          },
        ];
      case "mysql":
      case "mariadb":
        return [
          {
            id: `${connection.id}:db:${connection.database_name ?? "app"}`,
            name: connection.database_name ?? "app",
            kind: "database",
            detail: null,
            has_children: true,
            metadata: null,
          },
        ];
      case "mongo":
        return [
          {
            id: `${connection.id}:col:events`,
            name: "events",
            kind: "collection",
            detail: "~1,240 docs",
            has_children: false,
            metadata: null,
          },
        ];
      case "redis":
        return [
          {
            id: `${connection.id}:prefix:session`,
            name: "session:",
            kind: "key_prefix",
            detail: "42 keys",
            has_children: true,
            metadata: null,
          },
        ];
    }
  }

  if (parentId.endsWith(":schema:public") || parentId.includes(":db:")) {
    return [
      {
        id: `${parentId}:table:ledger`,
        name: "ledger",
        kind: "table",
        detail: "1,240 rows",
        has_children: true,
        metadata: null,
      },
    ];
  }

  if (parentId.endsWith(":table:ledger")) {
    return [
      {
        id: `${parentId}:col:id`,
        name: "id",
        kind: "column",
        detail: "bigint · PK",
        has_children: false,
        metadata: null,
      },
      {
        id: `${parentId}:col:amount`,
        name: "amount",
        kind: "column",
        detail: "numeric(30,12)",
        has_children: false,
        metadata: null,
      },
    ];
  }

  if (parentId.endsWith(":prefix:session")) {
    return [
      {
        id: `${connection.id}:key:session:1001`,
        name: "session:1001",
        kind: "key",
        detail: "HASH · TTL 3540s",
        has_children: false,
        metadata: null,
      },
    ];
  }

  return [];
}

// ---------------------------------------------------------------------------
// Public IPC Functions (All callers import exclusively from this module)
// ---------------------------------------------------------------------------

export async function healthCheck(): Promise<AppHealth> {
  if (isTauriRuntime()) {
    return callTauri<AppHealth>("health_check");
  }
  return { app_name: "RiftDB", version: "0.1.0", status: "ok" };
}

export async function listWorkspaces(): Promise<Workspace[]> {
  if (isTauriRuntime()) {
    return callTauri<Workspace[]>("list_workspaces");
  }
  return structuredClone(mockState.workspaces);
}

export async function createWorkspace(name: string): Promise<Workspace> {
  if (isTauriRuntime()) {
    return callTauri<Workspace>("create_workspace", { name });
  }
  const trimmed = name.trim();
  if (!trimmed) {
    throw new RiftIpcError({
      code: "VALIDATION_ERROR",
      message: "Workspace name cannot be empty.",
      retryable: false,
      statement_hash: null,
    });
  }
  const ws: Workspace = {
    id: `ws-${mockState.workspaces.length + 1}`,
    name: trimmed,
    created_at: NOW,
    updated_at: NOW,
  };
  mockState.workspaces.push(ws);
  return structuredClone(ws);
}

export async function listConnections(
  workspaceId: string,
): Promise<ConnectionProfile[]> {
  if (isTauriRuntime()) {
    return callTauri<ConnectionProfile[]>("list_connections", {
      workspace_id: workspaceId,
    });
  }
  return structuredClone(
    mockState.connections.filter((c) => c.workspace_id === workspaceId),
  );
}

export async function saveConnection(
  payload: SaveConnectionPayload,
): Promise<ConnectionProfile> {
  if (isTauriRuntime()) {
    return callTauri<ConnectionProfile>("save_connection", { payload });
  }
  const profile: ConnectionProfile = {
    ...structuredClone(payload.profile),
    secret_ref:
      payload.profile.secret_ref ??
      (payload.password ? `sec-${payload.profile.id}` : null),
    updated_at: NOW,
  };
  const existingIdx = mockState.connections.findIndex(
    (c) => c.id === profile.id,
  );
  if (existingIdx >= 0) {
    mockState.connections[existingIdx] = profile;
  } else {
    mockState.connections.push(profile);
  }
  return structuredClone(profile);
}

export async function deleteConnection(connectionId: string): Promise<void> {
  if (isTauriRuntime()) {
    return callTauri<void>("delete_connection", {
      connection_id: connectionId,
    });
  }
  mockState.connections = mockState.connections.filter(
    (c) => c.id !== connectionId,
  );
}

export async function testConnection(
  connectionId: string,
): Promise<ServerInfo> {
  if (isTauriRuntime()) {
    return callTauri<ServerInfo>("test_connection", {
      connection_id: connectionId,
    });
  }
  const conn = mockState.connections.find((c) => c.id === connectionId);
  if (!conn) {
    throw new RiftIpcError({
      code: "NOT_FOUND",
      message: `Connection '${connectionId}' not found.`,
      retryable: false,
      statement_hash: null,
    });
  }
  return {
    engine: conn.engine,
    server_version: mockEngineVersion(conn.engine),
    latency_ms: 4,
    tls_active: conn.tls.mode !== "disable",
    ssh_tunnel_active: conn.ssh.enabled,
  };
}

export async function listSchemaNodes(
  connectionId: string,
  parentId: string | null = null,
): Promise<SchemaNode[]> {
  if (isTauriRuntime()) {
    return callTauri<SchemaNode[]>("list_schema_nodes", {
      connection_id: connectionId,
      parent_id: parentId,
    });
  }
  const conn = mockState.connections.find((c) => c.id === connectionId);
  if (!conn) {
    throw new RiftIpcError({
      code: "NOT_FOUND",
      message: `Connection '${connectionId}' not found.`,
      retryable: false,
      statement_hash: null,
    });
  }
  return mockSchemaNodes(conn, parentId);
}

export async function executeQuery(
  request: QueryExecutionRequest,
): Promise<QueryExecutionResponse> {
  if (isTauriRuntime()) {
    return callTauri<QueryExecutionResponse>("execute_query", { request });
  }

  const conn = mockState.connections.find((c) => c.id === request.connection_id);
  if (!conn) {
    throw new RiftIpcError({
      code: "NOT_FOUND",
      message: `Connection '${request.connection_id}' not found.`,
      retryable: false,
      statement_hash: null,
    });
  }

  const queryId = request.query_id ?? `q-${Date.now()}`;
  if (mockState.cancelledQueryIds.has(queryId)) {
    throw new RiftIpcError({
      code: "QUERY_CANCELLED",
      message: "Query was cancelled.",
      retryable: true,
      statement_hash: null,
    });
  }

  const mutating = mockIsMutating(request.query, conn.engine);
  if (conn.read_only && mutating) {
    throw new RiftIpcError({
      code: "READ_ONLY_VIOLATION",
      message: `Connection '${conn.name}' is configured as Read-Only.`,
      retryable: false,
      statement_hash: null,
    });
  }

  const destructive = mockIsDestructive(request.query, conn.engine);
  if (
    destructive &&
    (conn.environment === "staging" || conn.environment === "prod")
  ) {
    const hash = mockHash(request.query);
    if (request.confirmed_destructive_hash !== hash) {
      throw new RiftIpcError({
        code: "DESTRUCTIVE_CONFIRMATION_REQUIRED",
        message: `Destructive statement blocked on ${conn.environment.toUpperCase()} connection '${conn.name}' until confirmed.`,
        retryable: true,
        statement_hash: hash,
      });
    }
  }

  const entry: QueryHistoryEntry = {
    id: `hist-${mockState.history.length + 1}`,
    workspace_id: conn.workspace_id,
    connection_id: conn.id,
    engine: conn.engine,
    database_name: request.database ?? conn.database_name,
    body: request.query,
    duration_ms: 12,
    row_count: 2,
    status: "success",
    error_summary: null,
    executed_at: NOW,
  };
  mockState.history.unshift(entry);

  return {
    query_id: queryId,
    results: [
      {
        statement_index: 0,
        columns: [
          {
            name: "id",
            data_type: "bigint",
            nullable: false,
            is_primary_key: true,
            is_foreign_key: false,
            default_value: null,
          },
          {
            name: "amount",
            data_type: "numeric(30,12)",
            nullable: false,
            is_primary_key: false,
            is_foreign_key: false,
            default_value: null,
          },
          {
            name: "status",
            data_type: "text",
            nullable: false,
            is_primary_key: false,
            is_foreign_key: false,
            default_value: "'posted'",
          },
        ],
        rows: [
          [
            { kind: "int64", value: "9007199254740993" },
            { kind: "decimal", value: "12345678901234567890.000000123456" },
            { kind: "string", value: "settled" },
          ],
          [
            { kind: "int64", value: "9007199254740994" },
            { kind: "decimal", value: "42.50" },
            { kind: "string", value: "pending" },
          ],
        ],
        affected_rows: null,
        duration_ms: 12,
        truncated: false,
        notices: [],
      },
    ],
    safety: {
      classification: destructive
        ? "destructive"
        : mutating
          ? "write"
          : "read_only",
      requires_confirmation: false,
      statement_hash: null,
      reason: null,
      matched_statements: [],
    },
  };
}

export async function cancelQuery(queryId: string): Promise<void> {
  if (isTauriRuntime()) {
    return callTauri<void>("cancel_query", { query_id: queryId });
  }
  mockState.cancelledQueryIds.add(queryId);
}

export async function listSavedQueries(
  workspaceId: string,
): Promise<SavedQuery[]> {
  if (isTauriRuntime()) {
    return callTauri<SavedQuery[]>("list_saved_queries", {
      workspace_id: workspaceId,
    });
  }
  return structuredClone(
    mockState.savedQueries.filter((q) => q.workspace_id === workspaceId),
  );
}

export async function listQueryHistory(
  workspaceId: string,
): Promise<QueryHistoryEntry[]> {
  if (isTauriRuntime()) {
    return callTauri<QueryHistoryEntry[]>("list_query_history", {
      workspace_id: workspaceId,
    });
  }
  return structuredClone(
    mockState.history.filter((h) => h.workspace_id === workspaceId),
  );
}

export async function listenToEvent<T>(
  event: string,
  handler: (payload: T) => void,
): Promise<() => void> {
  if (isTauriRuntime()) {
    const unlisten: UnlistenFn = await listen<T>(event, (ev) => {
      handler(ev.payload);
    });
    return unlisten;
  }
  return () => {};
}
