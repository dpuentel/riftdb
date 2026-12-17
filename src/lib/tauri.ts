import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { open as openDialog, save as saveDialog } from "@tauri-apps/plugin-dialog";
import type {
  AppHealth,
  AppRuntimeInfo,
  AppUpdateInfo,
  AppUpdateProgress,
  CellValue,
  ColumnDiff,
  ColumnMeta,
  ConnectionFolder,
  ConnectionHealthProbe,
  ConnectionProfile,
  DiffStatus,
  DumpInspectRequest,
  DumpInspectResponse,
  DumpKind,
  DumpProgressEvent,
  DumpRequest,
  DumpSummary,
  EngineKind,
  ErCardinality,
  ErRelationship,
  ExplainPlanResponse,
  ExplainRequest,
  ExportProgressEvent,
  ExportRequest,
  ExportSummary,
  FolderInspection,
  ForeignKeyDiff,
  GitRemoteUpdateEvent,
  GitRemoteUpdateInfo,
  GitRepoStatus,
  GitSyncActionResult,
  GitSyncCliResult,
  GitSyncConflict,
  GitSyncConflictResolution,
  GitSyncEntityKind,
  GitSyncEvent,
  GitSyncInitialStrategy,
  GitSyncMigrationMode,
  GitSyncPullResult,
  GitSyncReport,
  GitSyncStatus,
  ImportFormat,
  ImportLineError,
  ImportPreviewRequest,
  ImportPreviewResponse,
  ImportProgressEvent,
  ImportRequest,
  ImportSourceColumn,
  ImportSummary,
  IndexDiff,
  InferredColumnType,
  MonitorActivityEntry,
  MonitorDatabaseMetric,
  MonitorLockEntry,
  MonitorSnapshot,
  MonitorSnapshotRequest,
  MonitorTerminateRequest,
  MonitorTerminateResponse,
  QueryExecutionRequest,
  SqlPreviewStatement,
  QueryExecutionResponse,
  QueryHistoryEntry,
  QueryResult,
  RedisKeyInspection,
  RedisScanRequest,
  RedisScanResponse,
  RedisScannedKey,
  RestoreDumpRequest,
  RestoreProgressEvent,
  RestoreSummary,
  RiftErrorPayload,
  SaveConnectionPayload,
  SavedQuery,
  SchemaDiffRequest,
  SchemaDiffResult,
  SchemaDiffSummary,
  SchemaGraph,
  SchemaNode,
  SecretStoreStatus,
  ServerInfo,
  StagingOperation,
  StorageInfo,
  TableDiff,
  TablePageRequest,
  TableStructure,
  Workspace,
  WorkspaceImportMode,
  WorkspaceImportSummary,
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

interface MockSyncSnapshot {
  workspace_name: string;
  folders: Record<
    string,
    { id: string; parent_id: string | null; name: string; sort_order: number }
  >;
  connections: Record<
    string,
    {
      id: string;
      folder_id: string | null;
      name: string;
      engine: EngineKind;
      environment: ConnectionProfile["environment"];
      host: string;
      port: number;
      database_name: string | null;
      username: string | null;
      tls: {
        mode: ConnectionProfile["tls"]["mode"];
        ca_cert_path: string | null;
        client_cert_path: string | null;
      };
      ssh: ConnectionProfile["ssh"];
      read_only: boolean;
      options: Record<string, unknown>;
      sort_order: number;
    }
  >;
  saved_queries: Record<
    string,
    {
      id: string;
      connection_id: string | null;
      folder_name: string | null;
      target_table?: string | null;
      title: string;
      engine: EngineKind;
      body: string;
      sort_order: number;
    }
  >;
}

interface MockGitSyncBinding {
  sync_dir: string;
  enabled: boolean;
  remote_url: string | null;
  branch: string | null;
  auto_sync: boolean;
  auto_push: boolean;
  auto_push_delay_secs: number;
  auto_fetch: boolean;
  auto_fetch_interval_mins: number;
  fetch_snooze_mins: number;
  is_pushing: boolean;
  auth_username: string | null;
  auth_password: string | null;
  last_synced_at: string | null;
  last_fetched_at: string | null;
  base: MockSyncSnapshot;
  last_error: string | null;
  last_fetch_error: string | null;
  remote_update: GitRemoteUpdateInfo | null;
}

interface MockState {
  workspaces: Workspace[];
  folders: ConnectionFolder[];
  connections: ConnectionProfile[];
  savedQueries: SavedQuery[];
  history: QueryHistoryEntry[];
  preferences: Record<string, unknown>;
  cancelledQueryIds: Set<string>;
  cancelledExportIds: Set<string>;
  cancelledImportIds: Set<string>;
  cancelledDumpIds: Set<string>;
  cancelledRestoreIds: Set<string>;
  importFiles: Record<string, string>;
  dumpFiles: Record<string, string>;
  schemaGraphs: Record<string, SchemaGraph>;
  redisKeysByDb: Record<number, Record<string, RedisKeyInspection>>;
  storage: StorageInfo;
  vault: {
    backend: "os_keychain" | "encrypted_vault";
    exists: boolean;
    unlocked: boolean;
    passphrase: string | null;
  };
  gitSyncBindings: Record<string, MockGitSyncBinding>;
  gitSyncDiskSnapshots: Record<string, MockSyncSnapshot>;
  gitSyncConflicts: Record<string, GitSyncConflict[]>;
  gitSyncRepos: Record<string, GitRepoStatus>;
  gitSyncRemoteRepos: Record<string, MockSyncSnapshot>;
}

function makeHexPreview(text: string): string {
  const bytes = Array.from(new TextEncoder().encode(text));
  return bytes
    .slice(0, 64)
    .map((b) => b.toString(16).padStart(2, "0"))
    .join(" ");
}

function createInitialRedisDb(): Record<number, Record<string, RedisKeyInspection>> {
  const sessionJson = JSON.stringify({ userId: 1001, role: "admin", active: true });
  return {
    0: {
      "user:1001:session": {
        db: 0,
        key: "user:1001:session",
        key_type: "string",
        ttl_ms: 3540000,
        memory_bytes: 128,
        encoding: "embstr",
        value: {
          kind: "string",
          value: {
            text: sessionJson,
            hex_preview: makeHexPreview(sessionJson),
            byte_len: sessionJson.length,
            is_utf8: true,
          },
        },
      },
      "user:1001:profile": {
        db: 0,
        key: "user:1001:profile",
        key_type: "hash",
        ttl_ms: -1,
        memory_bytes: 256,
        encoding: "listpack",
        value: {
          kind: "hash",
          value: {
            entries: [
              { field: "email", value: "alice@riftdb.dev" },
              { field: "plan", value: "enterprise" },
              { field: "region", value: "eu-west-1" },
            ],
            total_len: 3,
            truncated: false,
          },
        },
      },
      "user:1002:profile": {
        db: 0,
        key: "user:1002:profile",
        key_type: "hash",
        ttl_ms: 7200000,
        memory_bytes: 192,
        encoding: "listpack",
        value: {
          kind: "hash",
          value: {
            entries: [
              { field: "email", value: "bob@riftdb.dev" },
              { field: "plan", value: "pro" },
            ],
            total_len: 2,
            truncated: false,
          },
        },
      },
      "queue:emails": {
        db: 0,
        key: "queue:emails",
        key_type: "list",
        ttl_ms: -1,
        memory_bytes: 312,
        encoding: "quicklist",
        value: {
          kind: "list",
          value: {
            items: ["welcome:1001", "invoice:9001", "digest:weekly"],
            total_len: 3,
            truncated: false,
          },
        },
      },
      "tags:featured": {
        db: 0,
        key: "tags:featured",
        key_type: "set",
        ttl_ms: 86400000,
        memory_bytes: 160,
        encoding: "listpack",
        value: {
          kind: "set",
          value: {
            members: ["rust", "tauri", "postgres", "redis"],
            total_len: 4,
            truncated: false,
          },
        },
      },
      "leaderboard:daily": {
        db: 0,
        key: "leaderboard:daily",
        key_type: "zset",
        ttl_ms: 43200000,
        memory_bytes: 240,
        encoding: "listpack",
        value: {
          kind: "zset",
          value: {
            entries: [
              { member: "alice", score: 1520 },
              { member: "carol", score: 1380.5 },
              { member: "bob", score: 940 },
            ],
            total_len: 3,
            truncated: false,
          },
        },
      },
      "events:audit": {
        db: 0,
        key: "events:audit",
        key_type: "stream",
        ttl_ms: -1,
        memory_bytes: 512,
        encoding: "stream",
        value: {
          kind: "stream",
          value: {
            entries: [
              {
                id: "1734200000000-0",
                fields: [
                  { field: "action", value: "login" },
                  { field: "actor", value: "alice" },
                ],
              },
              {
                id: "1734200005000-0",
                fields: [
                  { field: "action", value: "rotate_key" },
                  { field: "actor", value: "system" },
                ],
              },
            ],
            total_len: 2,
            truncated: false,
          },
        },
      },
      healthcheck: {
        db: 0,
        key: "healthcheck",
        key_type: "string",
        ttl_ms: 60000,
        memory_bytes: 64,
        encoding: "embstr",
        value: {
          kind: "string",
          value: {
            text: "ok",
            hex_preview: makeHexPreview("ok"),
            byte_len: 2,
            is_utf8: true,
          },
        },
      },
    },
    1: {
      "cache:home": {
        db: 1,
        key: "cache:home",
        key_type: "string",
        ttl_ms: 300000,
        memory_bytes: 96,
        encoding: "embstr",
        value: {
          kind: "string",
          value: {
            text: "cached-landing-v2",
            hex_preview: makeHexPreview("cached-landing-v2"),
            byte_len: 17,
            is_utf8: true,
          },
        },
      },
    },
  };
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
    folders: [],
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
        target_table: "public.ledger",
        title: "Recent Ledger Entries",
        engine: "postgres",
        body: "SELECT id, account_id, amount, created_at FROM public.ledger ORDER BY id DESC LIMIT 100;",
        sort_order: 0,
        created_at: NOW,
        updated_at: NOW,
      },
    ],
    history: [],
    preferences: {},
    cancelledQueryIds: new Set<string>(),
    cancelledExportIds: new Set<string>(),
    cancelledImportIds: new Set<string>(),
    cancelledDumpIds: new Set<string>(),
    cancelledRestoreIds: new Set<string>(),
    importFiles: {
      "/tmp/sample-users.csv":
        "id,email,role,active\n1,alice@riftdb.dev,admin,true\n2,bob@riftdb.dev,editor,false\n",
      "/tmp/sample-users.ndjson":
        '{"id":1,"email":"alice@riftdb.dev","role":"admin"}\n{"id":2,"email":"bob@riftdb.dev","role":"viewer"}\n',
      "/tmp/sample-dump.sql":
        "INSERT INTO public.users (id, email) VALUES (1, 'alice@riftdb.dev');\nINSERT INTO public.users (id, email) VALUES (2, 'bob@riftdb.dev');\n",
    },
    dumpFiles: {
      "/tmp/riftdb-backup.sql":
        "BEGIN;\nDROP TABLE IF EXISTS public.users CASCADE;\nCREATE TABLE public.users (id bigint PRIMARY KEY, email text NOT NULL);\nINSERT INTO public.users (id, email) VALUES (1, 'alice@riftdb.dev');\nCOMMIT;\n",
      "/tmp/riftdb-clean.sql":
        "BEGIN;\nCREATE TABLE IF NOT EXISTS public.items (id bigint PRIMARY KEY);\nINSERT INTO public.items (id) VALUES (1);\nCOMMIT;\n",
    },
    schemaGraphs: createInitialMockSchemaGraphs(),
    redisKeysByDb: createInitialRedisDb(),
    storage: {
      currentDataDir: "~/.local/share/com.riftdb.app",
      dbPath: "~/.local/share/com.riftdb.app/riftdb.sqlite",
      defaultDataDir: "~/.local/share/com.riftdb.app",
      isCustom: false,
    },
    vault: {
      backend: "os_keychain",
      exists: false,
      unlocked: false,
      passphrase: null,
    },
    gitSyncBindings: {},
    gitSyncDiskSnapshots: {},
    gitSyncConflicts: {},
    gitSyncRepos: {},
    gitSyncRemoteRepos: {},
  };
}

let mockState: MockState = createInitialMockState();
const mockExportProgressListeners = new Set<(ev: ExportProgressEvent) => void>();
const mockImportProgressListeners = new Set<(ev: ImportProgressEvent) => void>();
const mockDumpProgressListeners = new Set<(ev: DumpProgressEvent) => void>();
const mockRestoreProgressListeners = new Set<(ev: RestoreProgressEvent) => void>();
const mockGitSyncListeners = new Set<(ev: GitSyncEvent) => void>();
const mockGitSyncStatusListeners = new Set<(ev: GitSyncStatus) => void>();
const mockGitRemoteUpdatesListeners = new Set<(ev: GitRemoteUpdateEvent) => void>();
const mockWindowResizeListeners = new Set<(maximized: boolean) => void>();

export type WindowResizeDirection =
  | "East"
  | "North"
  | "NorthEast"
  | "NorthWest"
  | "South"
  | "SouthEast"
  | "SouthWest"
  | "West";

export interface WindowChromeState {
  customTitlebar: boolean;
  maximized: boolean;
}

let mockWindowChromeState: WindowChromeState = {
  customTitlebar: false,
  maximized: false,
};
let mockMonitorTick = 0;
const mockTerminatedActivityIds = new Set<string>();

export function __setMockWindowChromeState(
  next: Partial<WindowChromeState>,
): void {
  const prevMaximized = mockWindowChromeState.maximized;
  mockWindowChromeState = {
    ...mockWindowChromeState,
    ...next,
  };
  if (mockWindowChromeState.maximized !== prevMaximized) {
    for (const listener of mockWindowResizeListeners) {
      listener(mockWindowChromeState.maximized);
    }
  }
}

export function __resetMockBackend(): void {
  mockState = createInitialMockState();
  mockExportProgressListeners.clear();
  mockImportProgressListeners.clear();
  mockDumpProgressListeners.clear();
  mockRestoreProgressListeners.clear();
  mockGitSyncListeners.clear();
  mockGitSyncStatusListeners.clear();
  mockGitRemoteUpdatesListeners.clear();
  mockWindowResizeListeners.clear();
  mockWindowChromeState = { customTitlebar: false, maximized: false };
  mockMonitorTick = 0;
  mockTerminatedActivityIds.clear();
}

export function __seedMockImportFile(filePath: string, content: string): void {
  mockState.importFiles[filePath] = content;
}

export function __seedMockDumpFile(filePath: string, content: string): void {
  mockState.dumpFiles[filePath] = content;
}

export function __seedMockSchemaGraph(
  connectionId: string,
  schemaName: string,
  graph: SchemaGraph,
): void {
  mockState.schemaGraphs[`${connectionId}::${schemaName.toLowerCase()}`] =
    structuredClone(graph);
}

function makeMockColumn(
  name: string,
  dataType: string,
  opts?: {
    nullable?: boolean;
    pk?: boolean;
    fk?: boolean;
    defaultValue?: string | null;
  },
): ColumnMeta {
  return {
    name,
    data_type: dataType,
    nullable: opts?.nullable ?? false,
    is_primary_key: opts?.pk ?? false,
    is_foreign_key: opts?.fk ?? false,
    default_value: opts?.defaultValue ?? null,
  };
}

function buildMockErRelationships(
  schemaName: string,
  tables: TableStructure[],
): ErRelationship[] {
  const out: ErRelationship[] = [];
  for (const tbl of tables) {
    const pkCols = new Set(
      tbl.columns
        .filter((c) => c.is_primary_key)
        .map((c) => c.name.toLowerCase()),
    );
    const uniqueSets = tbl.indexes
      .filter((i) => i.unique)
      .map((i) => new Set(i.columns.map((c) => c.toLowerCase())));

    for (const fk of tbl.foreign_keys) {
      const fkSet = new Set(fk.columns.map((c) => c.toLowerCase()));
      const sameSet = (a: Set<string>, b: Set<string>) =>
        a.size === b.size && a.size > 0 && [...a].every((v) => b.has(v));
      const isOneToOne =
        sameSet(fkSet, pkCols) || uniqueSets.some((u) => sameSet(fkSet, u));
      const prefix = `${schemaName.toLowerCase()}.`;
      const refLower = fk.referenced_table.toLowerCase();
      const toTable = refLower.startsWith(prefix)
        ? fk.referenced_table.slice(prefix.length)
        : fk.referenced_table;
      out.push({
        id: `${tbl.name}::${fk.name}::${toTable}`,
        constraint_name: fk.name,
        from_table: tbl.name,
        from_columns: fk.columns,
        to_table: toTable,
        to_columns: fk.referenced_columns,
        cardinality: (isOneToOne ? "one_to_one" : "many_to_one") as ErCardinality,
        on_delete: fk.on_delete,
        on_update: fk.on_update,
      });
    }
  }
  return out;
}

function createInitialMockSchemaGraphs(): Record<string, SchemaGraph> {
  const pgTables: TableStructure[] = [
    {
      object_id: "table:public.organizations",
      name: "organizations",
      schema: "public",
      columns: [
        makeMockColumn("id", "bigint", { pk: true }),
        makeMockColumn("slug", "character varying(80)"),
        makeMockColumn("plan", "text", { defaultValue: "'starter'::text" }),
      ],
      indexes: [
        { name: "organizations_pkey", columns: ["id"], unique: true, is_primary: true, method: "btree" },
        { name: "idx_orgs_slug", columns: ["slug"], unique: true, is_primary: false, method: "btree" },
      ],
      foreign_keys: [],
      ddl: 'CREATE TABLE "public"."organizations" (\n  "id" bigint NOT NULL,\n  "slug" character varying(80) NOT NULL,\n  PRIMARY KEY ("id")\n);',
      row_count_estimate: 120,
    },
    {
      object_id: "table:public.users",
      name: "users",
      schema: "public",
      columns: [
        makeMockColumn("id", "bigint", { pk: true }),
        makeMockColumn("org_id", "bigint", { fk: true }),
        makeMockColumn("email", "character varying(320)"),
        makeMockColumn("role", "text", { defaultValue: "'member'::text" }),
        makeMockColumn("bio", "text", { nullable: true }),
      ],
      indexes: [
        { name: "users_pkey", columns: ["id"], unique: true, is_primary: true, method: "btree" },
        { name: "idx_users_email", columns: ["email"], unique: true, is_primary: false, method: "btree" },
      ],
      foreign_keys: [
        {
          name: "fk_users_org",
          columns: ["org_id"],
          referenced_table: "public.organizations",
          referenced_columns: ["id"],
          on_delete: "CASCADE",
          on_update: null,
        },
      ],
      ddl: 'CREATE TABLE "public"."users" (\n  "id" bigint NOT NULL,\n  "org_id" bigint NOT NULL,\n  "email" character varying(320) NOT NULL,\n  PRIMARY KEY ("id")\n);',
      row_count_estimate: 1840,
    },
    {
      object_id: "table:public.user_profiles",
      name: "user_profiles",
      schema: "public",
      columns: [
        makeMockColumn("user_id", "bigint", { pk: true, fk: true }),
        makeMockColumn("avatar_url", "text", { nullable: true }),
      ],
      indexes: [
        { name: "user_profiles_pkey", columns: ["user_id"], unique: true, is_primary: true, method: "btree" },
      ],
      foreign_keys: [
        {
          name: "fk_profile_user",
          columns: ["user_id"],
          referenced_table: "public.users",
          referenced_columns: ["id"],
          on_delete: "CASCADE",
          on_update: null,
        },
      ],
      ddl: null,
      row_count_estimate: 1840,
    },
    {
      object_id: "table:public.accounts",
      name: "accounts",
      schema: "public",
      columns: [
        makeMockColumn("id", "bigint", { pk: true }),
        makeMockColumn("owner_user_id", "bigint", { fk: true }),
        makeMockColumn("currency", "character(3)", { defaultValue: "'USD'::bpchar" }),
        makeMockColumn("balance", "numeric(14,2)", { defaultValue: "0" }),
      ],
      indexes: [
        { name: "accounts_pkey", columns: ["id"], unique: true, is_primary: true, method: "btree" },
      ],
      foreign_keys: [
        {
          name: "fk_accounts_owner",
          columns: ["owner_user_id"],
          referenced_table: "public.users",
          referenced_columns: ["id"],
          on_delete: "RESTRICT",
          on_update: null,
        },
      ],
      ddl: null,
      row_count_estimate: 2150,
    },
    {
      object_id: "table:public.ledger",
      name: "ledger",
      schema: "public",
      columns: [
        makeMockColumn("id", "bigint", { pk: true }),
        makeMockColumn("account_id", "bigint", { fk: true }),
        makeMockColumn("amount", "numeric(14,2)"),
        makeMockColumn("status", "text", { defaultValue: "'posted'::text" }),
        makeMockColumn("created_at", "timestamp with time zone"),
      ],
      indexes: [
        { name: "ledger_pkey", columns: ["id"], unique: true, is_primary: true, method: "btree" },
        { name: "idx_ledger_account_created", columns: ["account_id", "created_at"], unique: false, is_primary: false, method: "btree" },
      ],
      foreign_keys: [
        {
          name: "fk_ledger_account",
          columns: ["account_id"],
          referenced_table: "public.accounts",
          referenced_columns: ["id"],
          on_delete: "CASCADE",
          on_update: null,
        },
      ],
      ddl: null,
      row_count_estimate: 42000,
    },
    {
      object_id: "table:public.audit_events",
      name: "audit_events",
      schema: "public",
      columns: [
        makeMockColumn("id", "bigint", { pk: true }),
        makeMockColumn("actor_id", "bigint", { fk: true, nullable: true }),
        makeMockColumn("action", "text"),
      ],
      indexes: [
        { name: "audit_events_pkey", columns: ["id"], unique: true, is_primary: true, method: "btree" },
      ],
      foreign_keys: [
        {
          name: "fk_audit_actor",
          columns: ["actor_id"],
          referenced_table: "public.users",
          referenced_columns: ["id"],
          on_delete: "SET NULL",
          on_update: null,
        },
      ],
      ddl: null,
      row_count_estimate: 8100,
    },
  ];

  const stagingTables: TableStructure[] = [
    pgTables[0]!,
    {
      ...pgTables[1]!,
      object_id: "table:analytics_stg.users",
      schema: "analytics_stg",
      columns: [
        makeMockColumn("id", "bigint", { pk: true }),
        makeMockColumn("org_id", "bigint", { fk: true }),
        makeMockColumn("email", "character varying(255)", { nullable: true }),
        makeMockColumn("role", "text", { defaultValue: "'viewer'::text" }),
        makeMockColumn("legacy_code", "text", { nullable: true }),
      ],
      indexes: [
        { name: "users_pkey", columns: ["id"], unique: true, is_primary: true, method: "btree" },
        { name: "idx_users_email", columns: ["email"], unique: false, is_primary: false, method: "btree" },
      ],
      foreign_keys: [
        {
          name: "fk_users_org",
          columns: ["org_id"],
          referenced_table: "analytics_stg.organizations",
          referenced_columns: ["id"],
          on_delete: "RESTRICT",
          on_update: null,
        },
      ],
    },
    {
      ...pgTables[2]!,
      schema: "analytics_stg",
      foreign_keys: [
        {
          name: "fk_profile_user",
          columns: ["user_id"],
          referenced_table: "analytics_stg.users",
          referenced_columns: ["id"],
          on_delete: "CASCADE",
          on_update: null,
        },
      ],
    },
    {
      ...pgTables[3]!,
      schema: "analytics_stg",
      foreign_keys: [
        {
          name: "fk_accounts_owner",
          columns: ["owner_user_id"],
          referenced_table: "analytics_stg.users",
          referenced_columns: ["id"],
          on_delete: "RESTRICT",
          on_update: null,
        },
      ],
    },
    {
      ...pgTables[4]!,
      schema: "analytics_stg",
      foreign_keys: [
        {
          name: "fk_ledger_account",
          columns: ["account_id"],
          referenced_table: "analytics_stg.accounts",
          referenced_columns: ["id"],
          on_delete: "CASCADE",
          on_update: null,
        },
      ],
    },
    {
      object_id: "table:analytics_stg.legacy_exports",
      name: "legacy_exports",
      schema: "analytics_stg",
      columns: [makeMockColumn("id", "bigint", { pk: true })],
      indexes: [],
      foreign_keys: [],
      ddl: null,
      row_count_estimate: 12,
    },
  ];

  return {
    "conn-pg-local::public": {
      engine: "postgres",
      schema_name: "public",
      tables: pgTables,
      relationships: buildMockErRelationships("public", pgTables),
    },
    "conn-my-dev::app_dev": {
      engine: "mysql",
      schema_name: "app_dev",
      tables: pgTables.slice(0, 4),
      relationships: buildMockErRelationships("app_dev", pgTables.slice(0, 4)),
    },
    "conn-ma-staging::analytics_stg": {
      engine: "mariadb",
      schema_name: "analytics_stg",
      tables: stagingTables,
      relationships: buildMockErRelationships("analytics_stg", stagingTables),
    },
  };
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
    return /^(SET|MSET|HSET|HMSET|HDEL|LPUSH|RPUSH|LSET|LREM|SADD|SREM|ZADD|ZREM|XADD|XDEL|DEL|UNLINK|EXPIRE|PEXPIRE|PERSIST|RENAME|FLUSHDB|FLUSHALL|SWAPDB|CONFIG\s+SET|SCRIPT\s+FLUSH|KEYS)\b/.test(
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
    return /^(FLUSHDB|FLUSHALL|SWAPDB|SHUTDOWN|KEYS|CONFIG\s+SET|SCRIPT\s+FLUSH)\b/.test(
      upper,
    );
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
            has_children: true,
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

  if (parentId.includes(":col:")) {
    return [
      {
        id: `${parentId}:field:_id`,
        name: "_id",
        kind: "column",
        detail: "object_id · PK",
        has_children: false,
        metadata: null,
      },
      {
        id: `${parentId}:field:type`,
        name: "type",
        kind: "column",
        detail: "string",
        has_children: false,
        metadata: null,
      },
      {
        id: `${parentId}:field:user.email`,
        name: "user.email",
        kind: "column",
        detail: "string",
        has_children: false,
        metadata: null,
      },
      {
        id: `${parentId}:field:user.plan`,
        name: "user.plan",
        kind: "column",
        detail: "string",
        has_children: false,
        metadata: null,
      },
      {
        id: `${parentId}:field:user.address.zip`,
        name: "user.address.zip",
        kind: "column",
        detail: "string",
        has_children: false,
        metadata: null,
      },
      {
        id: `${parentId}:field:amount`,
        name: "amount",
        kind: "column",
        detail: "decimal128",
        has_children: false,
        metadata: null,
      },
      {
        id: `${parentId}:field:tags`,
        name: "tags",
        kind: "column",
        detail: "array",
        has_children: false,
        metadata: null,
      },
      {
        id: `${parentId}:field:created_at`,
        name: "created_at",
        kind: "column",
        detail: "datetime",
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

export async function renameWorkspace(
  workspaceId: string,
  name: string,
): Promise<Workspace> {
  if (isTauriRuntime()) {
    return callTauri<Workspace>("rename_workspace", {
      workspace_id: workspaceId,
      name,
    });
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
  const ws = mockState.workspaces.find((w) => w.id === workspaceId);
  if (!ws) {
    throw new RiftIpcError({
      code: "NOT_FOUND",
      message: `Workspace '${workspaceId}' not found.`,
      retryable: false,
      statement_hash: null,
    });
  }
  ws.name = trimmed;
  ws.updated_at = NOW;
  return structuredClone(ws);
}

export async function deleteWorkspace(workspaceId: string): Promise<void> {
  if (isTauriRuntime()) {
    return callTauri<void>("delete_workspace", { workspace_id: workspaceId });
  }
  if (mockState.workspaces.length <= 1) {
    throw new RiftIpcError({
      code: "VALIDATION_ERROR",
      message: "Cannot delete the last remaining workspace.",
      retryable: false,
      statement_hash: null,
    });
  }
  const exists = mockState.workspaces.some((w) => w.id === workspaceId);
  if (!exists) {
    throw new RiftIpcError({
      code: "NOT_FOUND",
      message: `Workspace '${workspaceId}' not found.`,
      retryable: false,
      statement_hash: null,
    });
  }
  mockState.workspaces = mockState.workspaces.filter(
    (w) => w.id !== workspaceId,
  );
  mockState.folders = mockState.folders.filter(
    (f) => f.workspace_id !== workspaceId,
  );
  mockState.connections = mockState.connections.filter(
    (c) => c.workspace_id !== workspaceId,
  );
  mockState.savedQueries = mockState.savedQueries.filter(
    (q) => q.workspace_id !== workspaceId,
  );
  mockState.history = mockState.history.filter(
    (h) => h.workspace_id !== workspaceId,
  );
}

export async function listFolders(
  workspaceId: string,
): Promise<ConnectionFolder[]> {
  if (isTauriRuntime()) {
    return callTauri<ConnectionFolder[]>("list_folders", {
      workspace_id: workspaceId,
    });
  }
  return structuredClone(
    mockState.folders.filter((f) => f.workspace_id === workspaceId),
  );
}

export async function saveFolder(
  folder: ConnectionFolder,
): Promise<ConnectionFolder> {
  if (isTauriRuntime()) {
    return callTauri<ConnectionFolder>("save_folder", { folder });
  }
  const trimmed = folder.name.trim();
  if (!trimmed) {
    throw new RiftIpcError({
      code: "VALIDATION_ERROR",
      message: "Folder name cannot be empty.",
      retryable: false,
      statement_hash: null,
    });
  }
  const saved: ConnectionFolder = {
    ...structuredClone(folder),
    id: folder.id || `folder-${mockState.folders.length + 1}`,
    name: trimmed,
  };
  const idx = mockState.folders.findIndex((f) => f.id === saved.id);
  if (idx >= 0) {
    mockState.folders[idx] = saved;
  } else {
    mockState.folders.push(saved);
  }
  return structuredClone(saved);
}

export async function deleteFolder(folderId: string): Promise<void> {
  if (isTauriRuntime()) {
    return callTauri<void>("delete_folder", { folder_id: folderId });
  }
  const exists = mockState.folders.some((f) => f.id === folderId);
  if (!exists) {
    throw new RiftIpcError({
      code: "NOT_FOUND",
      message: `Folder '${folderId}' not found.`,
      retryable: false,
      statement_hash: null,
    });
  }
  const toDelete = new Set<string>([folderId]);
  let added = true;
  while (added) {
    added = false;
    for (const f of mockState.folders) {
      if (f.parent_id && toDelete.has(f.parent_id) && !toDelete.has(f.id)) {
        toDelete.add(f.id);
        added = true;
      }
    }
  }
  mockState.folders = mockState.folders.filter((f) => !toDelete.has(f.id));
  mockState.connections = mockState.connections.map((c) =>
    c.folder_id && toDelete.has(c.folder_id) ? { ...c, folder_id: null } : c,
  );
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
    mockState.connections
      .filter((c) => c.workspace_id === workspaceId)
      .sort((a, b) => a.sort_order - b.sort_order || a.name.localeCompare(b.name)),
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
  notifyMockGitSyncLocalChange(profile.workspace_id);
  return structuredClone(profile);
}

export async function deleteConnection(connectionId: string): Promise<void> {
  if (isTauriRuntime()) {
    return callTauri<void>("delete_connection", {
      connection_id: connectionId,
    });
  }
  const existing = mockState.connections.find((c) => c.id === connectionId);
  mockState.connections = mockState.connections.filter(
    (c) => c.id !== connectionId,
  );
  if (existing) {
    notifyMockGitSyncLocalChange(existing.workspace_id);
  }
}

export async function reorderConnections(
  workspaceId: string,
  orderedIds: string[],
): Promise<void> {
  if (isTauriRuntime()) {
    return callTauri<void>("reorder_connections", {
      workspace_id: workspaceId,
      ordered_ids: orderedIds,
    });
  }
  const rank = new Map(orderedIds.map((id, idx) => [id, idx]));
  mockState.connections = mockState.connections.map((c) => {
    if (c.workspace_id !== workspaceId) return c;
    const idx = rank.get(c.id);
    return idx !== undefined ? { ...c, sort_order: idx } : c;
  });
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

export async function testConnectionDraft(
  payload: SaveConnectionPayload,
): Promise<ServerInfo> {
  if (isTauriRuntime()) {
    return callTauri<ServerInfo>("test_connection_draft", { payload });
  }
  const { profile } = payload;
  if (!profile.host.trim()) {
    throw new RiftIpcError({
      code: "VALIDATION_ERROR",
      message: "Host cannot be empty.",
      retryable: false,
      statement_hash: null,
    });
  }
  if (profile.ssh.enabled && !profile.ssh.host?.trim()) {
    throw new RiftIpcError({
      code: "VALIDATION_ERROR",
      message: "SSH bastion host is required.",
      retryable: false,
      statement_hash: null,
    });
  }
  return {
    engine: profile.engine,
    server_version: mockEngineVersion(profile.engine),
    latency_ms: profile.ssh.enabled ? 18 : 5,
    tls_active: profile.tls.mode !== "disable",
    ssh_tunnel_active: profile.ssh.enabled,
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

function parseMockObjectName(objectId: string, engine: EngineKind): {
  schema: string;
  name: string;
} {
  const parts = objectId.split(":");
  const raw = parts[parts.length - 1] ?? "ledger";
  if (raw.includes(".")) {
    const [s, n] = raw.split(".", 2);
    return { schema: s || "public", name: n || "ledger" };
  }
  return {
    schema: engine === "postgres" ? "public" : "app_dev",
    name: raw || "ledger",
  };
}

export async function describeObject(
  connectionId: string,
  objectId: string,
): Promise<TableStructure> {
  if (isTauriRuntime()) {
    return callTauri<TableStructure>("describe_object", {
      connection_id: connectionId,
      object_id: objectId,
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
  const { schema, name } = parseMockObjectName(objectId, conn.engine);
  if (conn.engine === "mongo") {
    const dbName = conn.database_name ?? "events";
    return {
      object_id: objectId,
      name,
      schema: dbName,
      columns: [
        {
          name: "_id",
          data_type: "object_id",
          nullable: false,
          is_primary_key: true,
          is_foreign_key: false,
          default_value: null,
        },
        {
          name: "type",
          data_type: "string",
          nullable: false,
          is_primary_key: false,
          is_foreign_key: false,
          default_value: null,
        },
        {
          name: "user.email",
          data_type: "string",
          nullable: true,
          is_primary_key: false,
          is_foreign_key: false,
          default_value: null,
        },
        {
          name: "user.plan",
          data_type: "string",
          nullable: true,
          is_primary_key: false,
          is_foreign_key: false,
          default_value: null,
        },
        {
          name: "amount",
          data_type: "decimal128",
          nullable: false,
          is_primary_key: false,
          is_foreign_key: false,
          default_value: null,
        },
      ],
      indexes: [
        {
          name: "_id_",
          columns: ["_id"],
          unique: true,
          is_primary: true,
          method: "btree",
        },
        {
          name: "idx_type_created_at",
          columns: ["type", "created_at"],
          unique: false,
          is_primary: false,
          method: "btree",
        },
      ],
      foreign_keys: [],
      ddl: `// MongoDB Collection: ${dbName}.${name}\n// Sampled 50 documents (8 field paths, 2 indexes)`,
      row_count_estimate: 1240,
    };
  }

  const q = conn.engine === "postgres" ? '"' : "`";
  const ddl =
    conn.engine === "postgres"
      ? `CREATE TABLE ${q}${schema}${q}.${q}${name}${q} (\n  ${q}id${q} bigint NOT NULL,\n  ${q}amount${q} numeric(30,12) NOT NULL,\n  ${q}status${q} text NOT NULL DEFAULT 'posted',\n  ${q}payload${q} jsonb,\n  ${q}active${q} boolean NOT NULL DEFAULT true,\n  PRIMARY KEY (${q}id${q})\n);`
      : `CREATE TABLE ${q}${schema}${q}.${q}${name}${q} (\n  ${q}id${q} bigint unsigned NOT NULL AUTO_INCREMENT,\n  ${q}amount${q} decimal(30,12) NOT NULL,\n  ${q}status${q} varchar(64) NOT NULL DEFAULT 'posted',\n  ${q}payload${q} json,\n  ${q}active${q} tinyint(1) NOT NULL DEFAULT 1,\n  PRIMARY KEY (${q}id${q})\n) ENGINE=InnoDB;`;

  return {
    object_id: objectId,
    name,
    schema,
    columns: [
      {
        name: "id",
        data_type: conn.engine === "postgres" ? "bigint" : "bigint unsigned",
        nullable: false,
        is_primary_key: true,
        is_foreign_key: false,
        default_value: conn.engine === "postgres" ? null : "AUTO_INCREMENT",
      },
      {
        name: "amount",
        data_type: "decimal(30,12)",
        nullable: false,
        is_primary_key: false,
        is_foreign_key: false,
        default_value: null,
      },
      {
        name: "status",
        data_type: conn.engine === "postgres" ? "text" : "varchar(64)",
        nullable: false,
        is_primary_key: false,
        is_foreign_key: false,
        default_value: "'posted'",
      },
      {
        name: "payload",
        data_type: conn.engine === "postgres" ? "jsonb" : "json",
        nullable: true,
        is_primary_key: false,
        is_foreign_key: false,
        default_value: null,
      },
      {
        name: "account_id",
        data_type: "bigint",
        nullable: false,
        is_primary_key: false,
        is_foreign_key: true,
        default_value: null,
      },
    ],
    indexes: [
      {
        name: "PRIMARY",
        columns: ["id"],
        unique: true,
        is_primary: true,
        method: "btree",
      },
      {
        name: "idx_ledger_status",
        columns: ["status"],
        unique: false,
        is_primary: false,
        method: "btree",
      },
    ],
    foreign_keys: [
      {
        name: "fk_ledger_account",
        columns: ["account_id"],
        referenced_table: `${schema}.accounts`,
        referenced_columns: ["id"],
        on_delete: "CASCADE",
        on_update: null,
      },
    ],
    ddl,
    row_count_estimate: 1250,
  };
}

export async function fetchTablePage(
  request: TablePageRequest,
  tabId: string | null = null,
): Promise<QueryResult> {
  if (isTauriRuntime()) {
    return callTauri<QueryResult>("fetch_table_page", {
      request,
      tab_id: tabId,
    });
  }
  const conn = mockState.connections.find(
    (c) => c.id === request.connection_id,
  );
  if (!conn) {
    throw new RiftIpcError({
      code: "NOT_FOUND",
      message: `Connection '${request.connection_id}' not found.`,
      retryable: false,
      statement_hash: null,
    });
  }

  const pageSize = Math.max(1, Math.min(10000, request.page_size));
  const totalMockRows = 75;
  const start = request.page * pageSize;
  const count = Math.max(0, Math.min(pageSize, totalMockRows - start));

  if (conn.engine === "mongo") {
    const mongoCols = [
      {
        name: "_id",
        data_type: "object_id",
        nullable: false,
        is_primary_key: true,
        is_foreign_key: false,
        default_value: null,
      },
      {
        name: "type",
        data_type: "string",
        nullable: false,
        is_primary_key: false,
        is_foreign_key: false,
        default_value: null,
      },
      {
        name: "amount",
        data_type: "decimal128",
        nullable: false,
        is_primary_key: false,
        is_foreign_key: false,
        default_value: null,
      },
      {
        name: "created_at",
        data_type: "datetime",
        nullable: false,
        is_primary_key: false,
        is_foreign_key: false,
        default_value: null,
      },
      {
        name: "user",
        data_type: "object",
        nullable: false,
        is_primary_key: false,
        is_foreign_key: false,
        default_value: null,
      },
      {
        name: "tags",
        data_type: "array",
        nullable: true,
        is_primary_key: false,
        is_foreign_key: false,
        default_value: null,
      },
    ];
    const mongoRows: CellValue[][] = Array.from({ length: count }, (_, idx) => {
      const seq = start + idx + 1;
      const oidHex = `65f1a9b2c3d4e5f6a7b8${seq.toString(16).padStart(4, "0")}`;
      return [
        { kind: "object_id", value: oidHex },
        { kind: "string", value: seq % 2 === 0 ? "checkout.paid" : "order.created" },
        { kind: "decimal", value: `${seq * 15}.50` },
        { kind: "temporal", value: "2026-12-14T18:00:00Z" },
        {
          kind: "json",
          value: JSON.stringify({
            email: `user${seq}@riftdb.dev`,
            plan: seq % 3 === 0 ? "enterprise" : "pro",
            address: { zip: String(10000 + seq) },
          }),
        },
        {
          kind: "array",
          value: [
            { kind: "string", value: "billing" },
            { kind: "int64", value: String(seq) },
          ],
        },
      ];
    });
    return {
      statement_index: 0,
      columns: mongoCols,
      rows: mongoRows,
      affected_rows: null,
      duration_ms: 9,
      truncated: start + count < totalMockRows,
      notices: [],
    };
  }

  const columns = [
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
      data_type: "decimal(30,12)",
      nullable: false,
      is_primary_key: false,
      is_foreign_key: false,
      default_value: null,
    },
    {
      name: "status",
      data_type: "text",
      nullable: true,
      is_primary_key: false,
      is_foreign_key: false,
      default_value: null,
    },
    {
      name: "active",
      data_type: "boolean",
      nullable: false,
      is_primary_key: false,
      is_foreign_key: false,
      default_value: null,
    },
    {
      name: "payload",
      data_type: "jsonb",
      nullable: true,
      is_primary_key: false,
      is_foreign_key: false,
      default_value: null,
    },
  ];

  const rows: CellValue[][] = Array.from({ length: count }, (_, idx) => {
    const seq = start + idx + 1;
    const idVal = (9007199254740990n + BigInt(seq)).toString();
    return [
      { kind: "int64", value: idVal },
      { kind: "decimal", value: `${seq * 10}.000000123456` },
      seq % 4 === 0
        ? { kind: "null" }
        : { kind: "string", value: seq % 2 === 0 ? "settled" : "pending" },
      { kind: "bool", value: seq % 3 !== 0 },
      {
        kind: "json",
        value: JSON.stringify({ seq, source: conn.engine, verified: seq % 2 === 0 }),
      },
    ];
  });

  if (request.sort_column) {
    const colIdx = columns.findIndex((c) => c.name === request.sort_column);
    if (colIdx >= 0) {
      const dir = request.sort_direction === "desc" ? -1 : 1;
      rows.sort((a, b) => {
        const av = a[colIdx];
        const bv = b[colIdx];
        const as = av && "value" in av ? String(av.value) : "";
        const bs = bv && "value" in bv ? String(bv.value) : "";
        return as.localeCompare(bs, undefined, { numeric: true }) * dir;
      });
    }
  }

  return {
    statement_index: 0,
    columns,
    rows,
    affected_rows: null,
    duration_ms: 8,
    truncated: start + count < totalMockRows,
    notices: [],
  };
}

function mockQuoteIdent(ident: string, engine: EngineKind): string {
  if (engine === "mysql" || engine === "mariadb") {
    return `\`${ident.replace(/`/g, "``")}\``;
  }
  return `"${ident.replace(/"/g, '""')}"`;
}

function mockQuoteTable(table: string, engine: EngineKind): string {
  const clean = table.replace(/^(?:table|view|materialized_view):/, "").trim();
  if (clean.includes(".")) {
    return clean
      .split(".")
      .map((part) => mockQuoteIdent(part.trim(), engine))
      .join(".");
  }
  return mockQuoteIdent(clean, engine);
}

function mockSqlLiteral(cell: CellValue): string {
  switch (cell.kind) {
    case "null":
      return "NULL";
    case "bool":
      return cell.value ? "TRUE" : "FALSE";
    case "int64":
    case "decimal":
      return /^-?\d+(?:\.\d+)?$/.test(cell.value)
        ? cell.value
        : `'${cell.value.replace(/'/g, "''")}'`;
    case "float64":
      return Number.isFinite(cell.value)
        ? String(cell.value)
        : `'${String(cell.value)}'`;
    default: {
      const text =
        cell.kind === "bytes" ? cell.value.preview : String(cell.value);
      return `'${text.replace(/'/g, "''")}'`;
    }
  }
}

function formatMockMongoId(cell: CellValue): string {
  switch (cell.kind) {
    case "object_id":
      return `ObjectId("${cell.value}")`;
    case "int64":
      return `NumberLong("${cell.value}")`;
    case "decimal":
      return `NumberDecimal("${cell.value}")`;
    case "uuid":
      return `UUID("${cell.value}")`;
    case "temporal":
      return `ISODate("${cell.value}")`;
    case "string":
      return JSON.stringify(cell.value);
    default:
      return JSON.stringify("value" in cell ? cell.value : null);
  }
}

function formatMockMongoTarget(collection: string): string {
  const stripped = collection.replace(/^(?:col|view):/, "").trim();
  const coll = stripped.includes(".")
    ? stripped.slice(stripped.indexOf(".") + 1)
    : stripped;
  return /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(coll)
    ? `db.${coll}`
    : `db.getCollection(${JSON.stringify(coll)})`;
}

function mockBuildStagingPreview(
  engine: EngineKind,
  operations: StagingOperation[],
): string[] {
  return operations.map((op) => {
    switch (op.kind) {
      case "sql_update": {
        const tbl = mockQuoteTable(op.table, engine);
        const col = mockQuoteIdent(op.column, engine);
        const val = mockSqlLiteral(op.new_value);
        const where = op.primary_key
          .map((pk) =>
            pk.value.kind === "null"
              ? `${mockQuoteIdent(pk.column, engine)} IS NULL`
              : `${mockQuoteIdent(pk.column, engine)} = ${mockSqlLiteral(pk.value)}`,
          )
          .join(" AND ");
        return `UPDATE ${tbl} SET ${col} = ${val} WHERE ${where};`;
      }
      case "sql_insert": {
        const tbl = mockQuoteTable(op.table, engine);
        const cols = op.values
          .map((v) => mockQuoteIdent(v.column, engine))
          .join(", ");
        const vals = op.values.map((v) => mockSqlLiteral(v.value)).join(", ");
        return `INSERT INTO ${tbl} (${cols}) VALUES (${vals});`;
      }
      case "sql_delete": {
        const tbl = mockQuoteTable(op.table, engine);
        const where = op.primary_key
          .map((pk) =>
            pk.value.kind === "null"
              ? `${mockQuoteIdent(pk.column, engine)} IS NULL`
              : `${mockQuoteIdent(pk.column, engine)} = ${mockSqlLiteral(pk.value)}`,
          )
          .join(" AND ");
        return `DELETE FROM ${tbl} WHERE ${where};`;
      }
      case "mongo_insert": {
        const target = formatMockMongoTarget(op.collection);
        return `${target}.insertOne(${op.document_ejson});`;
      }
      case "mongo_update": {
        const target = formatMockMongoTarget(op.collection);
        const idLit = formatMockMongoId(op.document_id);
        let patchStr = op.patch_ejson;
        try {
          const parsed = JSON.parse(op.patch_ejson) as Record<string, unknown>;
          const hasOp = Object.keys(parsed).some((k) => k.startsWith("$"));
          patchStr = JSON.stringify(hasOp ? parsed : { $set: parsed });
        } catch {
          // Keep raw relaxed string if not strict JSON
        }
        return `${target}.updateOne({ "_id": ${idLit} }, ${patchStr});`;
      }
      case "mongo_delete": {
        const target = formatMockMongoTarget(op.collection);
        const idLit = formatMockMongoId(op.document_id);
        return `${target}.deleteOne({ "_id": ${idLit} });`;
      }
      case "redis_command": {
        const cmdUpper = op.command.trim().toUpperCase();
        const quotedArgs = op.args.map((arg) =>
          arg.length > 0 && /^[A-Za-z0-9:.\-_*/]+$/.test(arg)
            ? arg
            : JSON.stringify(arg),
        );
        const body =
          quotedArgs.length > 0 ? `${cmdUpper} ${quotedArgs.join(" ")}` : cmdUpper;
        return op.db !== undefined && op.db !== null
          ? `SELECT ${op.db} && ${body}`
          : body;
      }
      default:
        return JSON.stringify(op);
    }
  });
}

export async function previewStagedChanges(
  connectionId: string,
  operations: StagingOperation[],
): Promise<string[]> {
  if (isTauriRuntime()) {
    return callTauri<string[]>("preview_staged_changes", {
      connection_id: connectionId,
      operations,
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
  return mockBuildStagingPreview(conn.engine, operations);
}

export async function applyStagedChanges(
  connectionId: string,
  operations: StagingOperation[],
  confirmedDestructiveHash: string | null = null,
  tabId: string | null = null,
): Promise<number> {
  if (isTauriRuntime()) {
    return callTauri<number>("apply_staged_changes", {
      connection_id: connectionId,
      operations,
      confirmed_destructive_hash: confirmedDestructiveHash,
      tab_id: tabId,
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
  if (operations.length === 0) {
    throw new RiftIpcError({
      code: "VALIDATION_ERROR",
      message: "No staged operations to apply.",
      retryable: false,
      statement_hash: null,
    });
  }
  if (conn.read_only) {
    throw new RiftIpcError({
      code: "READ_ONLY_VIOLATION",
      message: `Connection '${conn.name}' is configured as Read-Only; staged writes are blocked.`,
      retryable: false,
      statement_hash: null,
    });
  }

  const preview = mockBuildStagingPreview(conn.engine, operations);
  const hasDelete = operations.some(
    (op) =>
      op.kind === "sql_delete" ||
      op.kind === "mongo_delete" ||
      (op.kind === "redis_command" &&
        /^(DEL|UNLINK|FLUSHDB|FLUSHALL|SWAPDB)$/i.test(op.command.trim())),
  );
  if (
    hasDelete &&
    (conn.environment === "staging" || conn.environment === "prod")
  ) {
    const joined = preview.join("\n");
    const hash = mockHash(joined);
    if (confirmedDestructiveHash !== hash) {
      throw new RiftIpcError({
        code: "DESTRUCTIVE_CONFIRMATION_REQUIRED",
        message: `Staged DELETE operation(s) require confirmation on ${conn.environment.toUpperCase()} connection '${conn.name}'.`,
        retryable: true,
        statement_hash: hash,
      });
    }
  }

  for (const op of operations) {
    if (op.kind === "redis_command") {
      applyMockRedisOp(op.db ?? 0, op.command, op.args);
    }
  }

  mockState.history.unshift({
    id: `hist-${mockState.history.length + 1}`,
    workspace_id: conn.workspace_id,
    connection_id: conn.id,
    engine: conn.engine,
    database_name: conn.database_name,
    body:
      conn.engine === "mongo" || conn.engine === "redis"
        ? preview.join("\n")
        : `BEGIN;\n${preview.join("\n")}\nCOMMIT;`,
    duration_ms: 9,
    row_count: operations.length,
    status: "success",
    error_summary: null,
    executed_at: NOW,
  });

  return operations.length;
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

  const statements = request.query
    .split(";")
    .map((s) => s.trim())
    .filter(Boolean);

  if (statements.length > 1) {
    return {
      query_id: queryId,
      results: statements.map((_, idx) => ({
        statement_index: idx,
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
            name: idx === 0 ? "amount" : "label",
            data_type: idx === 0 ? "numeric(30,12)" : "text",
            nullable: false,
            is_primary_key: false,
            is_foreign_key: false,
            default_value: null,
          },
        ],
        rows: [
          [
            { kind: "int64", value: String(idx + 1) },
            idx === 0
              ? { kind: "decimal", value: "12345678901234567890.000000123456" }
              : { kind: "string", value: `statement-${idx + 1}` },
          ],
        ],
        affected_rows: null,
        duration_ms: 5 + idx * 4,
        truncated: false,
        notices: [],
      })),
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

  if (conn.engine === "mongo") {
    return {
      query_id: queryId,
      results: [
        {
          statement_index: 0,
          columns: [
            {
              name: "_id",
              data_type: "object_id",
              nullable: false,
              is_primary_key: true,
              is_foreign_key: false,
              default_value: null,
            },
            {
              name: "type",
              data_type: "string",
              nullable: false,
              is_primary_key: false,
              is_foreign_key: false,
              default_value: null,
            },
            {
              name: "amount",
              data_type: "decimal128",
              nullable: false,
              is_primary_key: false,
              is_foreign_key: false,
              default_value: null,
            },
            {
              name: "created_at",
              data_type: "datetime",
              nullable: false,
              is_primary_key: false,
              is_foreign_key: false,
              default_value: null,
            },
            {
              name: "user",
              data_type: "object",
              nullable: false,
              is_primary_key: false,
              is_foreign_key: false,
              default_value: null,
            },
            {
              name: "tags",
              data_type: "array",
              nullable: true,
              is_primary_key: false,
              is_foreign_key: false,
              default_value: null,
            },
          ],
          rows: [
            [
              { kind: "object_id", value: "65f1a9b2c3d4e5f6a7b8c9d0" },
              { kind: "string", value: "checkout.paid" },
              { kind: "decimal", value: "129.95" },
              { kind: "temporal", value: "2026-12-14T18:00:00Z" },
              {
                kind: "json",
                value: JSON.stringify({
                  email: "alice@riftdb.dev",
                  plan: "pro",
                  address: { zip: "10001" },
                }),
              },
              {
                kind: "array",
                value: [
                  { kind: "string", value: "billing" },
                  { kind: "int64", value: "1" },
                ],
              },
            ],
          ],
          affected_rows: null,
          duration_ms: 11,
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

  if (conn.engine === "redis") {
    const trimmed = request.query.trim();
    const parts = trimmed.split(/\s+/);
    const cmd = (parts[0] ?? "PING").toUpperCase();
    const replyText =
      cmd === "PING"
        ? "PONG"
        : cmd === "INFO"
          ? "# Server\nredis_version:7.4.1\nconnected_clients:1"
          : cmd === "DBSIZE"
            ? String(Object.keys(mockState.redisKeysByDb[0] ?? {}).length)
            : "OK";
    return {
      query_id: queryId,
      results: [
        {
          statement_index: 0,
          columns: [
            {
              name: "result",
              data_type: "resp",
              nullable: false,
              is_primary_key: false,
              is_foreign_key: false,
              default_value: null,
            },
          ],
          rows: [[{ kind: "string", value: replyText }]],
          affected_rows: null,
          duration_ms: 4,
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

export async function explainQuery(
  request: ExplainRequest,
  tabId: string | null = null,
): Promise<ExplainPlanResponse> {
  if (isTauriRuntime()) {
    return callTauri<ExplainPlanResponse>("explain_query", {
      request,
      tab_id: tabId,
    });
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
  if (conn.engine === "redis") {
    throw new RiftIpcError({
      code: "UNSUPPORTED",
      message:
        "Visual EXPLAIN plans are supported for PostgreSQL, MySQL, MariaDB, and MongoDB.",
      retryable: false,
      statement_hash: null,
    });
  }
  if (!request.query.trim()) {
    throw new RiftIpcError({
      code: "VALIDATION_ERROR",
      message: "Enter a query before requesting an EXPLAIN plan.",
      retryable: false,
      statement_hash: null,
    });
  }

  const strippedSql = request.query
    .trim()
    .replace(/^EXPLAIN\s*(?:\([^)]*\)|ANALYZE|FORMAT\s*=?\s*JSON)?\s*/i, "");
  const mutating = mockIsMutating(strippedSql, conn.engine);
  const destructive = mockIsDestructive(strippedSql, conn.engine);

  if (request.analyze && conn.read_only && mutating) {
    throw new RiftIpcError({
      code: "READ_ONLY_VIOLATION",
      message: `Connection '${conn.name}' is configured as Read-Only; EXPLAIN ANALYZE on mutating statements is blocked.`,
      retryable: false,
      statement_hash: null,
    });
  }

  if (
    request.analyze &&
    destructive &&
    (conn.environment === "staging" || conn.environment === "prod")
  ) {
    const hash = mockHash(strippedSql);
    if (request.confirmed_destructive_hash !== hash) {
      throw new RiftIpcError({
        code: "DESTRUCTIVE_CONFIRMATION_REQUIRED",
        message: `EXPLAIN ANALYZE on a destructive operation requires confirmation on ${conn.environment.toUpperCase()} connection '${conn.name}'.`,
        retryable: true,
        statement_hash: hash,
      });
    }
  }

  const queryId = request.query_id ?? `exp-${Date.now()}`;
  const rolledBack = Boolean(
    request.analyze && request.rollback_dry_run && conn.engine !== "mongo",
  );

  if (conn.engine === "mongo") {
    return {
      query_id: queryId,
      engine: "mongo",
      analyzed: request.analyze,
      rolled_back: false,
      planning_time_ms: null,
      execution_time_ms: request.analyze ? 68.4 : null,
      total_cost: null,
      warnings: [],
      safety: null,
      raw_json: JSON.stringify(
        {
          queryPlanner: { namespace: `${conn.database_name ?? "events"}.events` },
          executionStats: request.analyze
            ? { executionTimeMillis: 68.4, totalDocsExamined: 12500, nReturned: 40 }
            : undefined,
        },
        null,
        2,
      ),
      root: {
        id: "mg-node-1",
        node_type: "SORT",
        relation: `${conn.database_name ?? "events"}.events`,
        alias: null,
        index_name: null,
        scan_type: "SORT",
        filter: null,
        startup_cost: null,
        total_cost: null,
        plan_rows: null,
        actual_rows: request.analyze ? 40 : null,
        actual_time_ms: request.analyze ? 68.4 : null,
        self_time_ms: request.analyze ? 6.4 : null,
        actual_loops: null,
        keys_examined: request.analyze ? 0 : null,
        docs_examined: request.analyze ? 12500 : null,
        buffers: null,
        hotspots: [],
        extra: ["Memory: 16384 B"],
        children: [
          {
            id: "mg-node-2",
            node_type: "COLLSCAN",
            relation: `${conn.database_name ?? "events"}.events`,
            alias: null,
            index_name: null,
            scan_type: "COLLSCAN",
            filter: 'filter: {"status":"active"}',
            startup_cost: null,
            total_cost: null,
            plan_rows: null,
            actual_rows: request.analyze ? 40 : null,
            actual_time_ms: request.analyze ? 62.0 : null,
            self_time_ms: request.analyze ? 62.0 : null,
            actual_loops: null,
            keys_examined: request.analyze ? 0 : null,
            docs_examined: request.analyze ? 12500 : null,
            buffers: null,
            hotspots: request.analyze ? ["seq_scan", "slow_stage"] : ["seq_scan"],
            extra: ["Direction: forward"],
            children: [],
          },
        ],
      },
    };
  }

  if (conn.engine === "mysql" || conn.engine === "mariadb") {
    const isMysql = conn.engine === "mysql";
    return {
      query_id: queryId,
      engine: conn.engine,
      analyzed: isMysql ? false : request.analyze,
      rolled_back: !isMysql && rolledBack,
      planning_time_ms: null,
      execution_time_ms: !isMysql && request.analyze ? 54.2 : null,
      total_cost: 184.5,
      warnings:
        isMysql && request.analyze
          ? [
              "MySQL 8 EXPLAIN ANALYZE outputs TREE text rather than JSON; showing planner cost plan (EXPLAIN FORMAT=JSON) instead.",
            ]
          : [],
      safety: null,
      raw_json: JSON.stringify(
        {
          query_block: {
            select_id: 1,
            cost_info: { query_cost: "184.50" },
          },
        },
        null,
        2,
      ),
      root: {
        id: "my-node-1",
        node_type: "Sort (Filesort)",
        relation: null,
        alias: null,
        index_name: null,
        scan_type: null,
        filter: null,
        startup_cost: null,
        total_cost: 184.5,
        plan_rows: null,
        actual_rows: !isMysql && request.analyze ? 120 : null,
        actual_time_ms: !isMysql && request.analyze ? 54.2 : null,
        self_time_ms: !isMysql && request.analyze ? 3.2 : null,
        actual_loops: !isMysql && request.analyze ? 1 : null,
        keys_examined: null,
        docs_examined: null,
        buffers: null,
        hotspots: [],
        extra: ["Using filesort"],
        children: [
          {
            id: "my-node-2",
            node_type: "Table Scan (ALL)",
            relation: "orders",
            alias: null,
            index_name: null,
            scan_type: "ALL",
            filter: "(`orders`.`status` = 'pending')",
            startup_cost: 10.0,
            total_cost: 130.0,
            plan_rows: 1200,
            actual_rows: !isMysql && request.analyze ? 1200 : null,
            actual_time_ms: !isMysql && request.analyze ? 51.0 : null,
            self_time_ms: !isMysql && request.analyze ? 51.0 : null,
            actual_loops: !isMysql && request.analyze ? 1 : null,
            keys_examined: null,
            docs_examined: null,
            buffers: null,
            hotspots:
              !isMysql && request.analyze
                ? ["seq_scan", "slow_stage", "high_cost"]
                : ["seq_scan", "high_cost"],
            extra: ["Filtered: 10.0%"],
            children: [],
          },
        ],
      },
    };
  }

  return {
    query_id: queryId,
    engine: "postgres",
    analyzed: request.analyze,
    rolled_back: rolledBack,
    planning_time_ms: 0.42,
    execution_time_ms: request.analyze ? 65.1 : null,
    total_cost: 450.25,
    warnings: [],
    safety: null,
    raw_json: JSON.stringify(
      [
        {
          Plan: {
            "Node Type": "Hash Join",
            "Total Cost": 450.25,
          },
          "Planning Time": 0.42,
          ...(request.analyze ? { "Execution Time": 65.1 } : {}),
        },
      ],
      null,
      2,
    ),
    root: {
      id: "pg-node-1",
      node_type: "Hash Join",
      relation: null,
      alias: null,
      index_name: null,
      scan_type: "Hash Join",
      filter: "Hash Cond: (l.account_id = a.id)",
      startup_cost: 38.5,
      total_cost: 450.25,
      plan_rows: 120,
      actual_rows: request.analyze ? 115 : null,
      actual_time_ms: request.analyze ? 64.5 : null,
      self_time_ms: request.analyze ? 5.6 : null,
      actual_loops: request.analyze ? 1 : null,
      keys_examined: null,
      docs_examined: null,
      buffers: request.analyze
        ? {
            shared_hit: 412,
            shared_read: 25,
            shared_dirtied: 0,
            shared_written: 0,
            temp_read: null,
            temp_written: null,
          }
        : null,
      hotspots: [],
      extra: ["Join Type: Inner"],
      children: [
        {
          id: "pg-node-2",
          node_type: "Seq Scan",
          relation: "public.ledger",
          alias: "l",
          index_name: null,
          scan_type: "Seq Scan",
          filter: "Filter: (status = 'settled')",
          startup_cost: 0,
          total_cost: 360.0,
          plan_rows: 50,
          actual_rows: request.analyze ? 5200 : null,
          actual_time_ms: request.analyze ? 58.1 : null,
          self_time_ms: request.analyze ? 58.1 : null,
          actual_loops: request.analyze ? 1 : null,
          keys_examined: null,
          docs_examined: null,
          buffers: request.analyze
            ? {
                shared_hit: 300,
                shared_read: 25,
                shared_dirtied: null,
                shared_written: null,
                temp_read: null,
                temp_written: null,
              }
            : null,
          hotspots: request.analyze
            ? ["seq_scan", "row_estimate_skew", "slow_stage", "high_cost"]
            : ["seq_scan", "high_cost"],
          extra: request.analyze ? ["Rows Removed by Filter: 310"] : [],
          children: [],
        },
        {
          id: "pg-node-3",
          node_type: "Index Scan",
          relation: "public.accounts",
          alias: "a",
          index_name: "accounts_pkey",
          scan_type: "Index Scan (Forward)",
          filter: null,
          startup_cost: 0.28,
          total_cost: 22.0,
          plan_rows: 1000,
          actual_rows: request.analyze ? 1000 : null,
          actual_time_ms: request.analyze ? 0.8 : null,
          self_time_ms: request.analyze ? 0.8 : null,
          actual_loops: request.analyze ? 1 : null,
          keys_examined: null,
          docs_examined: null,
          buffers: request.analyze
            ? {
                shared_hit: 112,
                shared_read: null,
                shared_dirtied: null,
                shared_written: null,
                temp_read: null,
                temp_written: null,
              }
            : null,
          hotspots: [],
          extra: [],
          children: [],
        },
      ],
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
    mockState.savedQueries
      .filter((q) => q.workspace_id === workspaceId)
      .sort(
        (a, b) =>
          (a.sort_order ?? 0) - (b.sort_order ?? 0) ||
          a.title.localeCompare(b.title),
      ),
  );
}

export async function saveQuery(query: SavedQuery): Promise<SavedQuery> {
  if (isTauriRuntime()) {
    return callTauri<SavedQuery>("save_query", { query });
  }
  const trimmed = query.title.trim();
  if (!trimmed) {
    throw new RiftIpcError({
      code: "VALIDATION_ERROR",
      message: "Query title cannot be empty.",
      retryable: false,
      statement_hash: null,
    });
  }
  const saved: SavedQuery = {
    ...structuredClone(query),
    id: query.id || `sq-${mockState.savedQueries.length + 1}`,
    folder_name: query.folder_name?.trim() || null,
    target_table: query.target_table?.trim() || null,
    title: trimmed,
    sort_order: query.sort_order ?? 0,
    created_at: query.created_at || NOW,
    updated_at: NOW,
  };
  const idx = mockState.savedQueries.findIndex((q) => q.id === saved.id);
  if (idx >= 0) {
    mockState.savedQueries[idx] = saved;
  } else {
    mockState.savedQueries.unshift(saved);
  }
  notifyMockGitSyncLocalChange(saved.workspace_id);
  return structuredClone(saved);
}

export async function deleteSavedQuery(queryId: string): Promise<void> {
  if (isTauriRuntime()) {
    return callTauri<void>("delete_saved_query", { query_id: queryId });
  }
  const existing = mockState.savedQueries.find((q) => q.id === queryId);
  if (!existing) {
    throw new RiftIpcError({
      code: "NOT_FOUND",
      message: `Saved query '${queryId}' not found.`,
      retryable: false,
      statement_hash: null,
    });
  }
  mockState.savedQueries = mockState.savedQueries.filter(
    (q) => q.id !== queryId,
  );
  notifyMockGitSyncLocalChange(existing.workspace_id);
}

export async function reorderSavedQueries(
  workspaceId: string,
  orderedIds: string[],
): Promise<void> {
  if (isTauriRuntime()) {
    return callTauri<void>("reorder_saved_queries", {
      workspace_id: workspaceId,
      ordered_ids: orderedIds,
    });
  }
  const rank = new Map(orderedIds.map((id, idx) => [id, idx]));
  mockState.savedQueries = mockState.savedQueries.map((q) => {
    if (q.workspace_id !== workspaceId) return q;
    const idx = rank.get(q.id);
    return idx !== undefined ? { ...q, sort_order: idx } : q;
  });
}

export async function listQueryHistory(
  workspaceId: string,
  search?: string,
  limit = 100,
  offset = 0,
): Promise<QueryHistoryEntry[]> {
  if (isTauriRuntime()) {
    return callTauri<QueryHistoryEntry[]>("list_query_history", {
      workspace_id: workspaceId,
      search: search ?? null,
      limit,
      offset,
    });
  }
  const q = search?.trim().toLowerCase() ?? "";
  const filtered = mockState.history.filter((h) => {
    if (h.workspace_id !== workspaceId) return false;
    if (!q) return true;
    return (
      h.body.toLowerCase().includes(q) ||
      (h.database_name?.toLowerCase().includes(q) ?? false)
    );
  });
  return structuredClone(filtered.slice(offset, offset + limit));
}

export async function clearQueryHistory(workspaceId: string): Promise<void> {
  if (isTauriRuntime()) {
    return callTauri<void>("clear_query_history", {
      workspace_id: workspaceId,
    });
  }
  mockState.history = mockState.history.filter(
    (h) => h.workspace_id !== workspaceId,
  );
}

export async function deleteQueryHistoryEntry(entryId: string): Promise<void> {
  if (isTauriRuntime()) {
    return callTauri<void>("delete_query_history_entry", {
      entry_id: entryId,
    });
  }
  mockState.history = mockState.history.filter((h) => h.id !== entryId);
}

export async function getPreferences(): Promise<Record<string, unknown>> {
  if (isTauriRuntime()) {
    return callTauri<Record<string, unknown>>("get_preferences");
  }
  return structuredClone(mockState.preferences);
}

export async function setPreference(key: string, value: unknown): Promise<void> {
  if (isTauriRuntime()) {
    return callTauri<void>("set_preference", { key, value });
  }
  const trimmed = key.trim();
  if (!trimmed) {
    throw new RiftIpcError({
      code: "VALIDATION_ERROR",
      message: "Preference key cannot be empty.",
      retryable: false,
      statement_hash: null,
    });
  }
  mockState.preferences[trimmed] = structuredClone(value);
}

export async function getSecretStoreStatus(): Promise<SecretStoreStatus> {
  if (isTauriRuntime()) {
    return callTauri<SecretStoreStatus>("get_secret_store_status");
  }
  return {
    backend: mockState.vault.backend,
    vault_exists: mockState.vault.exists,
    vault_unlocked: mockState.vault.unlocked,
  };
}

export async function enableEncryptedVault(
  passphrase: string,
): Promise<SecretStoreStatus> {
  if (isTauriRuntime()) {
    return callTauri<SecretStoreStatus>("enable_encrypted_vault", {
      passphrase,
    });
  }
  if (passphrase.length < 8) {
    throw new RiftIpcError({
      code: "VALIDATION_ERROR",
      message: "Master passphrase must be at least 8 characters.",
      retryable: false,
      statement_hash: null,
    });
  }
  mockState.vault = {
    backend: "encrypted_vault",
    exists: true,
    unlocked: true,
    passphrase,
  };
  return getSecretStoreStatus();
}

export async function unlockEncryptedVault(
  passphrase: string,
): Promise<SecretStoreStatus> {
  if (isTauriRuntime()) {
    return callTauri<SecretStoreStatus>("unlock_encrypted_vault", {
      passphrase,
    });
  }
  if (!mockState.vault.exists) {
    throw new RiftIpcError({
      code: "NOT_FOUND",
      message: "Encrypted local vault has not been initialized.",
      retryable: false,
      statement_hash: null,
    });
  }
  if (mockState.vault.passphrase !== passphrase) {
    throw new RiftIpcError({
      code: "AUTHENTICATION_FAILED",
      message: "Invalid master passphrase or tampered vault.",
      retryable: false,
      statement_hash: null,
    });
  }
  mockState.vault.backend = "encrypted_vault";
  mockState.vault.unlocked = true;
  return getSecretStoreStatus();
}

export async function lockEncryptedVault(): Promise<SecretStoreStatus> {
  if (isTauriRuntime()) {
    return callTauri<SecretStoreStatus>("lock_encrypted_vault");
  }
  mockState.vault.unlocked = false;
  return getSecretStoreStatus();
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

export interface DialogFilter {
  name: string;
  extensions: string[];
}

export async function pickSavePath(options: {
  title?: string;
  defaultPath?: string;
  filters?: DialogFilter[];
}): Promise<string | null> {
  if (isTauriRuntime()) {
    return saveDialog({
      title: options.title,
      defaultPath: options.defaultPath,
      filters: options.filters,
    });
  }
  return options.defaultPath ?? "export.csv";
}

export async function pickOpenPath(options: {
  title?: string;
  filters?: DialogFilter[];
}): Promise<string | null> {
  if (isTauriRuntime()) {
    const selected = await openDialog({
      title: options.title,
      multiple: false,
      directory: false,
      filters: options.filters,
    });
    return typeof selected === "string" ? selected : null;
  }
  return null;
}

export async function pickOpenDirectory(options?: {
  title?: string;
  defaultPath?: string;
}): Promise<string | null> {
  if (isTauriRuntime()) {
    const selected = await openDialog({
      title: options?.title ?? "Select folder",
      defaultPath: options?.defaultPath,
      multiple: false,
      directory: true,
    });
    return typeof selected === "string" ? selected : null;
  }
  return null;
}

export async function getStorageInfo(): Promise<StorageInfo> {
  if (isTauriRuntime()) {
    return callTauri<StorageInfo>("get_storage_info_cmd");
  }
  return structuredClone(mockState.storage);
}

export async function setDataDirectory(
  newDir: string | null,
  migrateExisting = true,
): Promise<StorageInfo> {
  if (isTauriRuntime()) {
    return callTauri<StorageInfo>("set_data_directory_cmd", {
      newDir,
      migrateExisting,
    });
  }
  const trimmed = newDir?.trim() ?? "";
  if (newDir !== null && !trimmed) {
    throw new RiftIpcError({
      code: "VALIDATION_ERROR",
      message: "Data directory path cannot be empty.",
      retryable: false,
      statement_hash: null,
    });
  }
  const targetDir = trimmed || mockState.storage.defaultDataDir;
  const separator = targetDir.includes("\\") ? "\\" : "/";
  const isCustom = targetDir !== mockState.storage.defaultDataDir;
  mockState.storage = {
    ...mockState.storage,
    currentDataDir: targetDir,
    dbPath: `${targetDir.replace(/[\\/]+$/, "")}${separator}riftdb.sqlite`,
    isCustom,
  };
  return structuredClone(mockState.storage);
}

export async function onExportProgress(
  handler: (event: ExportProgressEvent) => void,
): Promise<() => void> {
  if (isTauriRuntime()) {
    return listenToEvent<ExportProgressEvent>("export:progress", handler);
  }
  mockExportProgressListeners.add(handler);
  return () => {
    mockExportProgressListeners.delete(handler);
  };
}

function emitMockExportProgress(ev: ExportProgressEvent): void {
  for (const listener of mockExportProgressListeners) {
    listener(ev);
  }
}

export async function exportDataset(
  request: ExportRequest,
): Promise<ExportSummary> {
  if (isTauriRuntime()) {
    return callTauri<ExportSummary>("export_dataset", { request });
  }

  const outputPath = request.options.output_path.trim();
  if (!outputPath) {
    throw new RiftIpcError({
      code: "VALIDATION_ERROR",
      message: "Output file path cannot be empty.",
      retryable: false,
      statement_hash: null,
    });
  }

  const exportId = request.export_id?.trim() || `exp-${Date.now()}`;
  let rowsCount = 0;

  if (request.source.kind === "rows") {
    rowsCount = request.source.rows.length;
  } else if (request.source.kind === "table") {
    const page = await fetchTablePage({
      connection_id: request.source.connection_id,
      object_id: request.source.object_id,
      page: 0,
      page_size: 1000,
      sort_column: request.source.sort_column,
      sort_direction: request.source.sort_direction,
      filter: request.source.filter,
    });
    rowsCount = page.rows.length;
  } else {
    const resp = await executeQuery({
      connection_id: request.source.connection_id,
      database: request.source.database,
      query: request.source.query,
      max_rows: request.source.max_rows ?? 10000,
      query_id: `export-q-${exportId}`,
      confirmed_destructive_hash: null,
    });
    rowsCount = resp.results[0]?.rows.length ?? 0;
  }

  emitMockExportProgress({
    export_id: exportId,
    rows_written: Math.max(1, Math.floor(rowsCount / 2)),
    bytes_written: Math.max(64, rowsCount * 32),
    done: false,
    cancelled: false,
  });

  if (mockState.cancelledExportIds.has(exportId)) {
    mockState.cancelledExportIds.delete(exportId);
    emitMockExportProgress({
      export_id: exportId,
      rows_written: 0,
      bytes_written: 0,
      done: true,
      cancelled: true,
    });
    throw new RiftIpcError({
      code: "QUERY_CANCELLED",
      message: "Export cancelled by user.",
      retryable: true,
      statement_hash: null,
    });
  }

  const bytesWritten = Math.max(2, rowsCount * 64);
  emitMockExportProgress({
    export_id: exportId,
    rows_written: rowsCount,
    bytes_written: bytesWritten,
    done: true,
    cancelled: false,
  });

  return {
    export_id: exportId,
    output_path: outputPath,
    rows_written: rowsCount,
    bytes_written: bytesWritten,
    duration_ms: 8,
  };
}

export async function cancelExport(exportId: string): Promise<boolean> {
  if (isTauriRuntime()) {
    return callTauri<boolean>("cancel_export", { export_id: exportId });
  }
  mockState.cancelledExportIds.add(exportId);
  return true;
}

function mockDetectImportFormat(
  filePath: string,
  explicitFormat: ImportFormat | null,
): ImportFormat {
  if (explicitFormat) return explicitFormat;
  const lower = filePath.trim().toLowerCase();
  if (lower.endsWith(".ndjson") || lower.endsWith(".jsonl")) return "ndjson";
  if (lower.endsWith(".json")) return "json";
  if (lower.endsWith(".sql")) return "sql";
  return "csv";
}

function mockParseCsvLines(content: string, delimiter: string): string[][] {
  const sep =
    delimiter === "\\t" || delimiter === "tab"
      ? "\t"
      : delimiter.length === 1
        ? delimiter
        : ",";
  const rows: string[][] = [];
  const rawLines = content
    .replace(/^\uFEFF/, "")
    .replace(/\r\n/g, "\n")
    .split("\n");
  for (const line of rawLines) {
    if (!line.trim()) continue;
    const fields: string[] = [];
    let current = "";
    let inQuotes = false;
    for (let i = 0; i < line.length; i += 1) {
      const ch = line[i];
      if (inQuotes) {
        if (ch === '"' && line[i + 1] === '"') {
          current += '"';
          i += 1;
        } else if (ch === '"') {
          inQuotes = false;
        } else {
          current += ch;
        }
      } else if (ch === '"') {
        inQuotes = true;
      } else if (ch === sep) {
        fields.push(current);
        current = "";
      } else {
        current += ch;
      }
    }
    fields.push(current);
    rows.push(fields);
  }
  return rows;
}

function mockInferType(samples: string[]): InferredColumnType {
  const nonEmpty = samples.map((s) => s.trim()).filter((s) => s.length > 0);
  if (nonEmpty.length === 0) return "text";
  if (nonEmpty.every((s) => /^(true|false)$/i.test(s))) return "boolean";
  if (nonEmpty.every((s) => /^-?\d+$/.test(s))) return "integer";
  if (nonEmpty.every((s) => /^-?\d+(\.\d+)?$/.test(s))) return "float";
  if (
    nonEmpty.every(
      (s) =>
        (s.startsWith("{") && s.endsWith("}")) ||
        (s.startsWith("[") && s.endsWith("]")),
    )
  ) {
    return "json";
  }
  if (nonEmpty.every((s) => /^\d{4}-\d{2}-\d{2}/.test(s))) return "temporal";
  return "text";
}

function mockValueToCell(val: unknown): CellValue {
  if (val === null || val === undefined) return { kind: "null" };
  if (typeof val === "boolean") return { kind: "bool", value: val };
  if (typeof val === "number") {
    return Number.isInteger(val)
      ? { kind: "int64", value: String(val) }
      : { kind: "float64", value: val };
  }
  if (typeof val === "object") {
    return { kind: "json", value: JSON.stringify(val) };
  }
  return { kind: "string", value: String(val) };
}

function mockSplitSqlStatements(content: string): SqlPreviewStatement[] {
  return content
    .split(";")
    .map((part) => part.trim())
    .filter((part) => part.length > 0)
    .map((sql, idx) => ({ line_number: idx + 1, sql }));
}

function mockParseImportContent(
  filePath: string,
  format: ImportFormat,
  csvDelimiter: string | null,
  csvHasHeader: boolean | null,
): {
  columns: ImportSourceColumn[];
  rows: CellValue[][];
  sqlStatements: SqlPreviewStatement[];
  rawRows: string[][];
} {
  const content =
    mockState.importFiles[filePath] ??
    (format === "sql"
      ? "INSERT INTO public.users (id, email) VALUES (1, 'alice@riftdb.dev');\n"
      : format === "json"
        ? '[{"id":1,"email":"alice@riftdb.dev"}]'
        : format === "ndjson"
          ? '{"id":1,"email":"alice@riftdb.dev"}\n'
          : "id,email\n1,alice@riftdb.dev\n");

  if (format === "sql") {
    return {
      columns: [],
      rows: [],
      sqlStatements: mockSplitSqlStatements(content),
      rawRows: [],
    };
  }

  if (format === "csv") {
    const parsed = mockParseCsvLines(content, csvDelimiter ?? ",");
    const hasHeader = csvHasHeader ?? true;
    const headerRow = hasHeader
      ? (parsed[0] ?? [])
      : (parsed[0] ?? []).map((_, idx) => `column_${idx + 1}`);
    const dataRows = hasHeader ? parsed.slice(1) : parsed;
    const width = Math.max(
      headerRow.length,
      ...dataRows.map((r) => r.length),
      0,
    );
    const columns: ImportSourceColumn[] = Array.from(
      { length: width },
      (_, idx) => {
        const samples = dataRows
          .slice(0, 10)
          .map((r) => r[idx] ?? "")
          .filter((v) => v.length > 0);
        return {
          index: idx,
          name: headerRow[idx]?.trim() || `column_${idx + 1}`,
          inferred_type: mockInferType(samples),
          sample_values: samples.slice(0, 3),
        };
      },
    );
    const rows: CellValue[][] = dataRows.map((r) =>
      Array.from({ length: width }, (_, idx): CellValue => {
        const raw = r[idx] ?? "";
        return raw === "" ? { kind: "null" } : { kind: "string", value: raw };
      }),
    );
    return { columns, rows, sqlStatements: [], rawRows: dataRows };
  }

  let objects: Record<string, unknown>[] = [];
  if (format === "json") {
    const parsed = JSON.parse(content);
    if (!Array.isArray(parsed)) {
      throw new RiftIpcError({
        code: "VALIDATION_ERROR",
        message: "JSON import expects a top-level array of objects.",
        retryable: false,
        statement_hash: null,
      });
    }
    objects = parsed.filter(
      (item): item is Record<string, unknown> =>
        Boolean(item) && typeof item === "object" && !Array.isArray(item),
    );
  } else {
    objects = content
      .split("\n")
      .map((line) => line.trim())
      .filter((line) => line.length > 0)
      .map((line) => JSON.parse(line) as Record<string, unknown>);
  }

  const keyOrder: string[] = [];
  for (const obj of objects) {
    for (const k of Object.keys(obj)) {
      if (!keyOrder.includes(k)) keyOrder.push(k);
    }
  }
  const rows = objects.map((obj) => keyOrder.map((k) => mockValueToCell(obj[k])));
  const rawRows = objects.map((obj) =>
    keyOrder.map((k) => (obj[k] == null ? "" : String(obj[k]))),
  );
  const columns: ImportSourceColumn[] = keyOrder.map((name, idx) => {
    const samples = rawRows
      .slice(0, 10)
      .map((r) => r[idx] ?? "")
      .filter((v) => v.length > 0);
    return {
      index: idx,
      name,
      inferred_type: mockInferType(samples),
      sample_values: samples.slice(0, 3),
    };
  });
  return { columns, rows, sqlStatements: [], rawRows };
}

export async function onImportProgress(
  handler: (event: ImportProgressEvent) => void,
): Promise<() => void> {
  if (isTauriRuntime()) {
    return listenToEvent<ImportProgressEvent>("import:progress", handler);
  }
  mockImportProgressListeners.add(handler);
  return () => {
    mockImportProgressListeners.delete(handler);
  };
}

function emitMockImportProgress(ev: ImportProgressEvent): void {
  for (const listener of mockImportProgressListeners) {
    listener(ev);
  }
}

export async function previewImportFile(
  request: ImportPreviewRequest,
): Promise<ImportPreviewResponse> {
  if (isTauriRuntime()) {
    return callTauri<ImportPreviewResponse>("preview_import_file", { request });
  }

  const filePath = request.file_path.trim();
  if (!filePath) {
    throw new RiftIpcError({
      code: "VALIDATION_ERROR",
      message: "Import file path cannot be empty.",
      retryable: false,
      statement_hash: null,
    });
  }

  const format = mockDetectImportFormat(filePath, request.format);
  const parsed = mockParseImportContent(
    filePath,
    format,
    request.csv_delimiter,
    request.csv_has_header,
  );
  const maxRows = Math.max(1, request.max_preview_rows ?? 50);
  const rawSize = (mockState.importFiles[filePath] ?? "").length;

  return {
    file_path: filePath,
    file_size_bytes: Math.max(rawSize, 32),
    detected_format: format,
    columns: parsed.columns,
    preview_rows: parsed.rows.slice(0, maxRows),
    preview_sql_statements: parsed.sqlStatements.slice(0, maxRows),
    warnings: [],
  };
}

export async function importDataset(
  request: ImportRequest,
): Promise<ImportSummary> {
  if (isTauriRuntime()) {
    return callTauri<ImportSummary>("import_dataset", { request });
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
  if (conn.engine === "redis") {
    throw new RiftIpcError({
      code: "UNSUPPORTED",
      message:
        "Bulk data import is supported for PostgreSQL, MySQL, MariaDB, and MongoDB.",
      retryable: false,
      statement_hash: null,
    });
  }
  if (conn.engine === "mongo" && request.format === "sql") {
    throw new RiftIpcError({
      code: "UNSUPPORTED",
      message: "SQL dump import is not supported for MongoDB connections.",
      retryable: false,
      statement_hash: null,
    });
  }
  if (conn.read_only) {
    throw new RiftIpcError({
      code: "READ_ONLY_VIOLATION",
      message: `Connection '${conn.name}' is configured as Read-Only; bulk import is blocked.`,
      retryable: false,
      statement_hash: null,
    });
  }

  const target = request.target_object.trim();
  if (request.format !== "sql" && !target) {
    throw new RiftIpcError({
      code: "VALIDATION_ERROR",
      message: "Target table or collection name cannot be empty.",
      retryable: false,
      statement_hash: null,
    });
  }

  const requiresProdGuard =
    conn.environment === "prod" ||
    (conn.environment === "staging" && request.format === "sql");
  if (requiresProdGuard) {
    const fingerprint = `bulk-import:${conn.id}:${request.format}:${target}`;
    const hash = mockHash(fingerprint);
    if (request.confirmed_destructive_hash !== hash) {
      throw new RiftIpcError({
        code: "DESTRUCTIVE_CONFIRMATION_REQUIRED",
        message: `Bulk ${request.format.toUpperCase()} import into ${target || "database"} on ${conn.environment.toUpperCase()} connection '${conn.name}' requires explicit confirmation.`,
        retryable: true,
        statement_hash: hash,
      });
    }
  }

  const importId = request.import_id?.trim() || `imp-${Date.now()}`;
  const parsed = mockParseImportContent(
    request.file_path,
    request.format,
    request.csv_delimiter,
    request.csv_has_header,
  );
  const totalBytes = Math.max(
    (mockState.importFiles[request.file_path] ?? "").length,
    32,
  );

  if (mockState.cancelledImportIds.has(importId)) {
    mockState.cancelledImportIds.delete(importId);
    emitMockImportProgress({
      import_id: importId,
      rows_processed: 0,
      rows_inserted: 0,
      rows_skipped: 0,
      bytes_read: 0,
      total_bytes: totalBytes,
      done: true,
      cancelled: true,
    });
    throw new RiftIpcError({
      code: "QUERY_CANCELLED",
      message: "Import cancelled by user.",
      retryable: true,
      statement_hash: null,
    });
  }

  const errors: ImportLineError[] = [];
  let rowsInserted = 0;
  let rowsSkipped = 0;

  if (request.format === "sql") {
    for (const stmt of parsed.sqlStatements) {
      if (stmt.sql.includes("__FAIL_IMPORT__")) {
        const errMsg = "Mock SQL execution error";
        if (request.error_policy === "stop_rollback") {
          throw new RiftIpcError({
            code: "QUERY_ERROR",
            message: `Line ${stmt.line_number}: ${errMsg}`,
            retryable: false,
            statement_hash: null,
          });
        }
        rowsSkipped += 1;
        errors.push({ line_number: stmt.line_number, message: errMsg });
      } else {
        rowsInserted += 1;
      }
    }
    const total = parsed.sqlStatements.length;
    emitMockImportProgress({
      import_id: importId,
      rows_processed: total,
      rows_inserted: rowsInserted,
      rows_skipped: rowsSkipped,
      bytes_read: totalBytes,
      total_bytes: totalBytes,
      done: true,
      cancelled: false,
    });
    return {
      import_id: importId,
      rows_processed: total,
      rows_inserted: rowsInserted,
      rows_skipped: rowsSkipped,
      duration_ms: 12,
      rolled_back: false,
      errors,
      truncated_errors: 0,
    };
  }

  const enabledMappings = request.mappings.filter(
    (m) => m.enabled && m.target_column.trim().length > 0,
  );
  if (enabledMappings.length === 0) {
    throw new RiftIpcError({
      code: "VALIDATION_ERROR",
      message: "At least one mapped column must be enabled before importing.",
      retryable: false,
      statement_hash: null,
    });
  }

  const offset =
    request.format === "csv" && (request.csv_has_header ?? true) ? 2 : 1;
  for (let i = 0; i < parsed.rawRows.length; i += 1) {
    const rawRow = parsed.rawRows[i] ?? [];
    const lineNum = i + offset;
    const hasError = enabledMappings.some((m) =>
      (rawRow[m.source_index] ?? "").includes("__FAIL_IMPORT__"),
    );
    if (hasError) {
      const msg = "constraint violation or invalid value";
      if (request.error_policy === "stop_rollback") {
        throw new RiftIpcError({
          code: "QUERY_ERROR",
          message: `Line ${lineNum}: ${msg}`,
          retryable: false,
          statement_hash: null,
        });
      }
      rowsSkipped += 1;
      errors.push({ line_number: lineNum, message: msg });
    } else {
      rowsInserted += 1;
    }
  }

  const rowsProcessed = parsed.rawRows.length;
  emitMockImportProgress({
    import_id: importId,
    rows_processed: rowsProcessed,
    rows_inserted: rowsInserted,
    rows_skipped: rowsSkipped,
    bytes_read: totalBytes,
    total_bytes: totalBytes,
    done: true,
    cancelled: false,
  });

  return {
    import_id: importId,
    rows_processed: rowsProcessed,
    rows_inserted: rowsInserted,
    rows_skipped: rowsSkipped,
    duration_ms: 15,
    rolled_back: false,
    errors,
    truncated_errors: 0,
  };
}

export async function cancelImport(importId: string): Promise<boolean> {
  if (isTauriRuntime()) {
    return callTauri<boolean>("cancel_import", { import_id: importId });
  }
  mockState.cancelledImportIds.add(importId);
  return true;
}

const WORKSPACE_BUNDLE_SCHEMA = "riftdb.workspace.v1";
const SENSITIVE_OPTION_KEYS = [
  "password",
  "secret",
  "secret_ref",
  "token",
  "private_key",
  "passphrase",
  "client_key",
];

function sanitizeMockOptions(val: unknown): Record<string, unknown> {
  if (!val || typeof val !== "object" || Array.isArray(val)) return {};
  const clean: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(val)) {
    const lower = k.toLowerCase();
    if (SENSITIVE_OPTION_KEYS.some((s) => lower.includes(s))) continue;
    clean[k] = v;
  }
  return clean;
}

export async function exportWorkspaceBundle(
  workspaceId: string,
  outputPath: string | null = null,
): Promise<string> {
  if (isTauriRuntime()) {
    return callTauri<string>("export_workspace_bundle", {
      workspace_id: workspaceId,
      output_path: outputPath,
    });
  }

  const ws = mockState.workspaces.find((w) => w.id === workspaceId);
  if (!ws) {
    throw new RiftIpcError({
      code: "NOT_FOUND",
      message: `Workspace '${workspaceId}' not found.`,
      retryable: false,
      statement_hash: null,
    });
  }

  const folders = mockState.folders
    .filter((f) => f.workspace_id === workspaceId)
    .map((f) => ({
      id: f.id,
      parent_id: f.parent_id,
      name: f.name,
      sort_order: f.sort_order,
    }));

  const connections = mockState.connections
    .filter((c) => c.workspace_id === workspaceId)
    .map((c) => ({
      id: c.id,
      folder_id: c.folder_id,
      name: c.name,
      engine: c.engine,
      environment: c.environment,
      host: c.host,
      port: c.port,
      database_name: c.database_name,
      username: c.username,
      tls: {
        mode: c.tls.mode,
        ca_cert_path: c.tls.ca_cert_path,
        client_cert_path: c.tls.client_cert_path,
      },
      ssh: {
        enabled: c.ssh.enabled,
        host: c.ssh.host,
        port: c.ssh.port,
        username: c.ssh.username,
        auth_method: c.ssh.auth_method,
        private_key_path: c.ssh.private_key_path,
        known_host_fingerprint: c.ssh.known_host_fingerprint,
      },
      read_only: c.read_only,
      options: sanitizeMockOptions(c.options),
      sort_order: c.sort_order,
    }));

  const saved_queries = mockState.savedQueries
    .filter((q) => q.workspace_id === workspaceId)
    .map((q) => ({
      id: q.id,
      connection_id: q.connection_id,
      folder_name: q.folder_name,
      target_table: q.target_table ?? null,
      title: q.title,
      engine: q.engine,
      body: q.body,
    }));

  return JSON.stringify(
    {
      schema_version: WORKSPACE_BUNDLE_SCHEMA,
      exported_at: NOW,
      workspace: { name: ws.name },
      folders,
      connections,
      saved_queries,
    },
    null,
    2,
  );
}

export async function importWorkspaceBundle(params: {
  jsonContent?: string | null;
  inputPath?: string | null;
  mode: WorkspaceImportMode;
}): Promise<WorkspaceImportSummary> {
  if (isTauriRuntime()) {
    return callTauri<WorkspaceImportSummary>("import_workspace_bundle", {
      json_content: params.jsonContent ?? null,
      input_path: params.inputPath ?? null,
      mode: params.mode,
    });
  }

  if (!params.jsonContent?.trim()) {
    throw new RiftIpcError({
      code: "VALIDATION_ERROR",
      message: "Provide workspace JSON content or an input file path.",
      retryable: false,
      statement_hash: null,
    });
  }

  let parsed: {
    schema_version?: string;
    workspace?: { name?: string };
    folders?: Array<{
      id: string;
      parent_id: string | null;
      name: string;
      sort_order: number;
    }>;
    connections?: Array<{
      id: string;
      folder_id: string | null;
      name: string;
      engine: EngineKind;
      environment: ConnectionProfile["environment"];
      host: string;
      port: number;
      database_name: string | null;
      username: string | null;
      tls: {
        mode: ConnectionProfile["tls"]["mode"];
        ca_cert_path: string | null;
        client_cert_path: string | null;
      };
      ssh: ConnectionProfile["ssh"];
      read_only: boolean;
      options: Record<string, unknown>;
      sort_order: number;
    }>;
    saved_queries?: Array<{
      id: string;
      connection_id: string | null;
      folder_name: string | null;
      target_table?: string | null;
      title: string;
      engine: EngineKind;
      body: string;
    }>;
  };

  try {
    parsed = JSON.parse(params.jsonContent) as typeof parsed;
  } catch (err) {
    throw new RiftIpcError({
      code: "VALIDATION_ERROR",
      message: `Invalid workspace bundle JSON: ${err instanceof Error ? err.message : String(err)}`,
      retryable: false,
      statement_hash: null,
    });
  }

  if (parsed.schema_version !== WORKSPACE_BUNDLE_SCHEMA) {
    throw new RiftIpcError({
      code: "VALIDATION_ERROR",
      message: `Unsupported workspace schema '${parsed.schema_version ?? "unknown"}'. Expected '${WORKSPACE_BUNDLE_SCHEMA}'.`,
      retryable: false,
      statement_hash: null,
    });
  }

  let targetWs: Workspace;
  if (params.mode.kind === "new_workspace") {
    const baseName =
      params.mode.name_override?.trim() ||
      parsed.workspace?.name?.trim() ||
      "Imported Workspace";
    const exists = mockState.workspaces.some(
      (w) => w.name.toLowerCase() === baseName.toLowerCase(),
    );
    const finalName = exists ? `${baseName} (Imported)` : baseName;
    targetWs = {
      id: `ws-imp-${mockState.workspaces.length + 1}-${Date.now()}`,
      name: finalName,
      created_at: NOW,
      updated_at: NOW,
    };
    mockState.workspaces.push(targetWs);
  } else {
    const existing = mockState.workspaces.find(
      (w) =>
        params.mode.kind === "merge_into_workspace" &&
        w.id === params.mode.target_workspace_id,
    );
    if (!existing) {
      throw new RiftIpcError({
        code: "NOT_FOUND",
        message: "Target workspace not found.",
        retryable: false,
        statement_hash: null,
      });
    }
    targetWs = existing;
  }

  const folderIdMap = new Map<string, string>();
  let foldersImported = 0;
  for (const f of parsed.folders ?? []) {
    const newId = `folder-imp-${mockState.folders.length + foldersImported + 1}-${Date.now()}`;
    folderIdMap.set(f.id, newId);
    mockState.folders.push({
      id: newId,
      workspace_id: targetWs.id,
      parent_id: f.parent_id ? (folderIdMap.get(f.parent_id) ?? null) : null,
      name: f.name,
      sort_order: f.sort_order,
    });
    foldersImported += 1;
  }

  const connIdMap = new Map<string, string>();
  let connectionsImported = 0;
  for (const c of parsed.connections ?? []) {
    const newId = `conn-imp-${mockState.connections.length + connectionsImported + 1}-${Date.now()}`;
    connIdMap.set(c.id, newId);
    mockState.connections.push({
      id: newId,
      workspace_id: targetWs.id,
      folder_id: c.folder_id ? (folderIdMap.get(c.folder_id) ?? null) : null,
      name: c.name,
      engine: c.engine,
      environment: c.environment,
      host: c.host,
      port: c.port,
      database_name: c.database_name,
      username: c.username,
      tls: {
        mode: c.tls.mode,
        ca_cert_path: c.tls.ca_cert_path,
        client_cert_path: c.tls.client_cert_path,
        has_client_key: false,
      },
      ssh: structuredClone(c.ssh),
      read_only: c.read_only,
      secret_ref: null,
      options: sanitizeMockOptions(c.options),
      sort_order: c.sort_order,
      created_at: NOW,
      updated_at: NOW,
    });
    connectionsImported += 1;
  }

  let savedQueriesImported = 0;
  for (const sq of parsed.saved_queries ?? []) {
    const newId = `sq-imp-${mockState.savedQueries.length + savedQueriesImported + 1}-${Date.now()}`;
    mockState.savedQueries.unshift({
      id: newId,
      workspace_id: targetWs.id,
      connection_id: sq.connection_id
        ? (connIdMap.get(sq.connection_id) ?? null)
        : null,
      folder_name: sq.folder_name,
      target_table: sq.target_table ?? null,
      title: sq.title,
      engine: sq.engine,
      body: sq.body,
      created_at: NOW,
      updated_at: NOW,
    });
    savedQueriesImported += 1;
  }

  return {
    workspace: structuredClone(targetWs),
    folders_imported: foldersImported,
    connections_imported: connectionsImported,
    saved_queries_imported: savedQueriesImported,
  };
}

function mockGlobMatch(pattern: string, input: string): boolean {
  const escaped = pattern
    .replace(/[.+^${}()|[\]\\]/g, "\\$&")
    .replace(/\*/g, ".*")
    .replace(/\?/g, ".");
  return new RegExp(`^${escaped}$`, "i").test(input);
}

function applyMockRedisOp(db: number, command: string, args: string[]): void {
  const bucket = (mockState.redisKeysByDb[db] ??= {});
  const cmd = command.trim().toUpperCase();
  const key = args[0];
  if (cmd === "FLUSHDB") {
    mockState.redisKeysByDb[db] = {};
    return;
  }
  if (cmd === "FLUSHALL") {
    mockState.redisKeysByDb = {};
    return;
  }
  if (!key) return;
  if (cmd === "DEL" || cmd === "UNLINK") {
    for (const k of args) delete bucket[k];
    return;
  }
  if (cmd === "EXPIRE" || cmd === "PEXPIRE") {
    const entry = bucket[key];
    const amount = Number(args[1] ?? "-1");
    if (entry && Number.isFinite(amount)) {
      entry.ttl_ms = cmd === "EXPIRE" ? amount * 1000 : amount;
    }
    return;
  }
  if (cmd === "PERSIST") {
    const entry = bucket[key];
    if (entry) entry.ttl_ms = -1;
    return;
  }
  if (cmd === "SET") {
    const text = args[1] ?? "";
    bucket[key] = {
      db,
      key,
      key_type: "string",
      ttl_ms: bucket[key]?.ttl_ms ?? -1,
      memory_bytes: Math.max(48, text.length + 32),
      encoding: "embstr",
      value: {
        kind: "string",
        value: {
          text,
          hex_preview: makeHexPreview(text),
          byte_len: text.length,
          is_utf8: true,
        },
      },
    };
    return;
  }
  const existing = bucket[key];
  if (cmd === "HSET" && args.length >= 3) {
    const field = args[1]!;
    const value = args[2]!;
    const entries =
      existing?.value.kind === "hash" ? [...existing.value.value.entries] : [];
    const idx = entries.findIndex((e) => e.field === field);
    if (idx >= 0) entries[idx] = { field, value };
    else entries.push({ field, value });
    bucket[key] = {
      db,
      key,
      key_type: "hash",
      ttl_ms: existing?.ttl_ms ?? -1,
      memory_bytes: existing?.memory_bytes ?? 192,
      encoding: "listpack",
      value: { kind: "hash", value: { entries, total_len: entries.length, truncated: false } },
    };
  } else if (cmd === "HDEL" && args.length >= 2 && existing?.value.kind === "hash") {
    const removeSet = new Set(args.slice(1));
    const entries = existing.value.value.entries.filter((e) => !removeSet.has(e.field));
    existing.value = {
      kind: "hash",
      value: { entries, total_len: entries.length, truncated: false },
    };
  } else if ((cmd === "RPUSH" || cmd === "LPUSH") && args.length >= 2) {
    const items = existing?.value.kind === "list" ? [...existing.value.value.items] : [];
    if (cmd === "RPUSH") items.push(...args.slice(1));
    else items.unshift(...args.slice(1).reverse());
    bucket[key] = {
      db,
      key,
      key_type: "list",
      ttl_ms: existing?.ttl_ms ?? -1,
      memory_bytes: existing?.memory_bytes ?? 192,
      encoding: "quicklist",
      value: { kind: "list", value: { items, total_len: items.length, truncated: false } },
    };
  } else if (cmd === "LSET" && args.length >= 3 && existing?.value.kind === "list") {
    const idx = Number(args[1]);
    const items = [...existing.value.value.items];
    if (Number.isInteger(idx) && idx >= 0 && idx < items.length) {
      items[idx] = args[2]!;
      existing.value = {
        kind: "list",
        value: { items, total_len: items.length, truncated: false },
      };
    }
  } else if (cmd === "LREM" && args.length >= 3 && existing?.value.kind === "list") {
    const targetVal = args[2]!;
    const idx = existing.value.value.items.indexOf(targetVal);
    if (idx >= 0) {
      const items = existing.value.value.items.filter((_, i) => i !== idx);
      existing.value = {
        kind: "list",
        value: { items, total_len: items.length, truncated: false },
      };
    }
  } else if (cmd === "SADD" && args.length >= 2) {
    const set = new Set(existing?.value.kind === "set" ? existing.value.value.members : []);
    for (const m of args.slice(1)) set.add(m);
    const members = Array.from(set);
    bucket[key] = {
      db,
      key,
      key_type: "set",
      ttl_ms: existing?.ttl_ms ?? -1,
      memory_bytes: existing?.memory_bytes ?? 128,
      encoding: "listpack",
      value: { kind: "set", value: { members, total_len: members.length, truncated: false } },
    };
  } else if (cmd === "SREM" && args.length >= 2 && existing?.value.kind === "set") {
    const rm = new Set(args.slice(1));
    const members = existing.value.value.members.filter((m) => !rm.has(m));
    existing.value = {
      kind: "set",
      value: { members, total_len: members.length, truncated: false },
    };
  } else if (cmd === "ZADD" && args.length >= 3) {
    const score = Number(args[1]);
    const member = args[2]!;
    const entries = existing?.value.kind === "zset" ? [...existing.value.value.entries] : [];
    const idx = entries.findIndex((e) => e.member === member);
    if (idx >= 0) entries[idx] = { member, score: Number.isFinite(score) ? score : 0 };
    else entries.push({ member, score: Number.isFinite(score) ? score : 0 });
    entries.sort((a, b) => a.score - b.score || a.member.localeCompare(b.member));
    bucket[key] = {
      db,
      key,
      key_type: "zset",
      ttl_ms: existing?.ttl_ms ?? -1,
      memory_bytes: existing?.memory_bytes ?? 192,
      encoding: "listpack",
      value: { kind: "zset", value: { entries, total_len: entries.length, truncated: false } },
    };
  } else if (cmd === "ZREM" && args.length >= 2 && existing?.value.kind === "zset") {
    const rm = new Set(args.slice(1));
    const entries = existing.value.value.entries.filter((e) => !rm.has(e.member));
    existing.value = {
      kind: "zset",
      value: { entries, total_len: entries.length, truncated: false },
    };
  } else if (cmd === "XADD" && args.length >= 4) {
    const id = args[1] === "*" ? `${Date.now()}-0` : args[1]!;
    const fields: Array<{ field: string; value: string }> = [];
    for (let i = 2; i + 1 < args.length; i += 2) {
      fields.push({ field: args[i]!, value: args[i + 1]! });
    }
    const entries = existing?.value.kind === "stream" ? [...existing.value.value.entries] : [];
    entries.push({ id, fields });
    bucket[key] = {
      db,
      key,
      key_type: "stream",
      ttl_ms: existing?.ttl_ms ?? -1,
      memory_bytes: existing?.memory_bytes ?? 256,
      encoding: "stream",
      value: { kind: "stream", value: { entries, total_len: entries.length, truncated: false } },
    };
  } else if (cmd === "XDEL" && args.length >= 2 && existing?.value.kind === "stream") {
    const rm = new Set(args.slice(1));
    const entries = existing.value.value.entries.filter((e) => !rm.has(e.id));
    existing.value = {
      kind: "stream",
      value: { entries, total_len: entries.length, truncated: false },
    };
  }
}

export async function redisScanKeys(
  request: RedisScanRequest,
): Promise<RedisScanResponse> {
  if (isTauriRuntime()) {
    return callTauri<RedisScanResponse>("redis_scan_keys", { request });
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
  const bucket = mockState.redisKeysByDb[request.db] ?? {};
  const pattern = request.pattern?.trim() || "*";
  const batchSize = Math.max(1, Math.min(1000, request.count ?? 100));
  const matched = Object.values(bucket)
    .filter((entry) => mockGlobMatch(pattern, entry.key))
    .sort((a, b) => a.key.localeCompare(b.key));
  const start = Math.max(0, request.cursor);
  const page = matched.slice(start, start + batchSize);
  const nextCursor = start + page.length < matched.length ? start + page.length : 0;
  const keys: RedisScannedKey[] = page.map((item) => ({
    key: item.key,
    key_type: item.key_type,
    ttl_ms: item.ttl_ms,
  }));
  return {
    db: request.db,
    cursor: nextCursor,
    finished: nextCursor === 0,
    keys,
  };
}

export async function redisInspectKey(
  connectionId: string,
  db: number,
  key: string,
  maxItems = 500,
): Promise<RedisKeyInspection> {
  if (isTauriRuntime()) {
    return callTauri<RedisKeyInspection>("redis_inspect_key", {
      connection_id: connectionId,
      db,
      key,
      max_items: maxItems,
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
  const item = mockState.redisKeysByDb[db]?.[key];
  if (!item) {
    return {
      db,
      key,
      key_type: "none",
      ttl_ms: -2,
      memory_bytes: null,
      encoding: null,
      value: { kind: "empty" },
    };
  }
  return structuredClone(item);
}

const DEFAULT_RELEASES_URL = "https://github.com/dpuentel/riftdb/releases";

export async function getAppRuntimeInfo(): Promise<AppRuntimeInfo> {
  if (isTauriRuntime()) {
    return callTauri<AppRuntimeInfo>("get_app_runtime_info_cmd");
  }
  return {
    version: "0.1.0",
    platform: "browser",
    arch: "web",
    packageFormat: "web",
    updaterConfigured: false,
    autoInstallSupported: false,
    releasesUrl: DEFAULT_RELEASES_URL,
  };
}

export async function checkAppUpdate(): Promise<AppUpdateInfo> {
  if (isTauriRuntime()) {
    return callTauri<AppUpdateInfo>("check_app_update_cmd");
  }
  return {
    currentVersion: "0.1.0",
    latestVersion: "0.1.0",
    available: false,
    autoInstallSupported: false,
    autoInstallUnavailableReason: null,
    releaseNotes: null,
    publishedAt: null,
    releaseUrl: DEFAULT_RELEASES_URL,
    statusMessage:
      "Browser preview running local RiftDB. Check GitHub Releases for desktop installers.",
  };
}

export async function installAppUpdate(): Promise<void> {
  if (isTauriRuntime()) {
    await callTauri<void>("install_app_update_cmd");
    return;
  }
  throw new Error("Automatic in-app updates require the desktop application build.");
}

export async function openExternalUrl(url: string): Promise<void> {
  if (isTauriRuntime()) {
    await callTauri<void>("open_external_url_cmd", { url });
    return;
  }
  if (typeof window !== "undefined") {
    window.open(url, "_blank", "noopener,noreferrer");
  }
}

export async function onAppUpdateProgress(
  handler: (progress: AppUpdateProgress) => void,
): Promise<UnlistenFn> {
  if (isTauriRuntime()) {
    return listenToEvent<AppUpdateProgress>("riftdb://app-update-progress", handler);
  }
  return () => {};
}

// ---------------------------------------------------------------------------
// Git Sync (V2-01)
// ---------------------------------------------------------------------------

function snapshotFromMockWorkspace(workspaceId: string): MockSyncSnapshot {
  const ws = mockState.workspaces.find((w) => w.id === workspaceId);
  if (!ws) {
    throw new RiftIpcError({
      code: "NOT_FOUND",
      message: `Workspace '${workspaceId}' not found.`,
      retryable: false,
      statement_hash: null,
    });
  }

  const folders: MockSyncSnapshot["folders"] = {};
  for (const f of mockState.folders) {
    if (f.workspace_id === workspaceId) {
      folders[f.id] = {
        id: f.id,
        parent_id: f.parent_id,
        name: f.name,
        sort_order: f.sort_order,
      };
    }
  }

  const connections: MockSyncSnapshot["connections"] = {};
  for (const c of mockState.connections) {
    if (c.workspace_id === workspaceId) {
      connections[c.id] = {
        id: c.id,
        folder_id: c.folder_id,
        name: c.name,
        engine: c.engine,
        environment: c.environment,
        host: c.host,
        port: c.port,
        database_name: c.database_name,
        username: c.username,
        tls: {
          mode: c.tls.mode,
          ca_cert_path: c.tls.ca_cert_path,
          client_cert_path: c.tls.client_cert_path,
        },
        ssh: structuredClone(c.ssh),
        read_only: c.read_only,
        options: sanitizeMockOptions(c.options),
        sort_order: c.sort_order,
      };
    }
  }

  const saved_queries: MockSyncSnapshot["saved_queries"] = {};
  for (const q of mockState.savedQueries) {
    if (q.workspace_id === workspaceId) {
      saved_queries[q.id] = {
        id: q.id,
        connection_id: q.connection_id,
        folder_name: q.folder_name,
        target_table: q.target_table ?? null,
        title: q.title,
        engine: q.engine,
        body: q.body.replace(/\r\n/g, "\n").replace(/\n+$/, ""),
        sort_order: q.sort_order ?? 0,
      };
    }
  }

  return {
    workspace_name: ws.name,
    folders,
    connections,
    saved_queries,
  };
}

function applyMockSyncSnapshotToWorkspace(
  workspaceId: string,
  snapshot: MockSyncSnapshot,
): void {
  const existingConns = new Map(
    mockState.connections
      .filter((c) => c.workspace_id === workspaceId)
      .map((c) => [c.id, c]),
  );
  const existingQueries = new Map(
    mockState.savedQueries
      .filter((q) => q.workspace_id === workspaceId)
      .map((q) => [q.id, q]),
  );

  mockState.workspaces = mockState.workspaces.map((w) =>
    w.id === workspaceId ? { ...w, name: snapshot.workspace_name, updated_at: NOW } : w,
  );

  mockState.folders = [
    ...mockState.folders.filter((f) => f.workspace_id !== workspaceId),
    ...Object.values(snapshot.folders).map((f) => ({
      id: f.id,
      workspace_id: workspaceId,
      parent_id: f.parent_id,
      name: f.name,
      sort_order: f.sort_order,
    })),
  ];

  mockState.connections = [
    ...mockState.connections.filter((c) => c.workspace_id !== workspaceId),
    ...Object.values(snapshot.connections).map((c) => {
      const prev = existingConns.get(c.id);
      return {
        id: c.id,
        workspace_id: workspaceId,
        folder_id: c.folder_id && snapshot.folders[c.folder_id] ? c.folder_id : null,
        name: c.name,
        engine: c.engine,
        environment: c.environment,
        host: c.host,
        port: c.port,
        database_name: c.database_name,
        username: c.username,
        tls: {
          mode: c.tls.mode,
          ca_cert_path: c.tls.ca_cert_path,
          client_cert_path: c.tls.client_cert_path,
          has_client_key: prev?.tls.has_client_key ?? false,
        },
        ssh: structuredClone(c.ssh),
        read_only: c.read_only,
        secret_ref: prev?.secret_ref ?? null,
        options: sanitizeMockOptions(c.options),
        sort_order: c.sort_order,
        created_at: prev?.created_at ?? NOW,
        updated_at: NOW,
      };
    }),
  ];

  mockState.savedQueries = [
    ...mockState.savedQueries.filter((q) => q.workspace_id !== workspaceId),
    ...Object.values(snapshot.saved_queries).map((sq) => {
      const prev = existingQueries.get(sq.id);
      return {
        id: sq.id,
        workspace_id: workspaceId,
        connection_id:
          sq.connection_id && snapshot.connections[sq.connection_id]
            ? sq.connection_id
            : null,
        folder_name: sq.folder_name,
        target_table: sq.target_table ?? null,
        title: sq.title,
        engine: sq.engine,
        body: sq.body,
        sort_order: sq.sort_order,
        created_at: prev?.created_at ?? NOW,
        updated_at: NOW,
      };
    }),
  ];
}

function stableEquals(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

function mergeMockSnapshots(
  base: MockSyncSnapshot,
  local: MockSyncSnapshot,
  remote: MockSyncSnapshot,
): {
  targetLocal: MockSyncSnapshot;
  targetRemote: MockSyncSnapshot;
  nextBase: MockSyncSnapshot;
  conflicts: GitSyncConflict[];
  pulledCount: number;
  pushedCount: number;
} {
  const targetLocal: MockSyncSnapshot = {
    workspace_name: local.workspace_name,
    folders: {},
    connections: {},
    saved_queries: {},
  };
  const targetRemote: MockSyncSnapshot = {
    workspace_name: remote.workspace_name,
    folders: {},
    connections: {},
    saved_queries: {},
  };
  const nextBase: MockSyncSnapshot = {
    workspace_name: base.workspace_name,
    folders: {},
    connections: {},
    saved_queries: {},
  };
  const conflicts: GitSyncConflict[] = [];
  let pulledCount = 0;
  let pushedCount = 0;

  if (local.workspace_name === remote.workspace_name) {
    targetLocal.workspace_name = local.workspace_name;
    targetRemote.workspace_name = local.workspace_name;
    nextBase.workspace_name = local.workspace_name;
  } else if (local.workspace_name === base.workspace_name) {
    targetLocal.workspace_name = remote.workspace_name;
    targetRemote.workspace_name = remote.workspace_name;
    nextBase.workspace_name = remote.workspace_name;
    pulledCount += 1;
  } else if (remote.workspace_name === base.workspace_name) {
    targetLocal.workspace_name = local.workspace_name;
    targetRemote.workspace_name = local.workspace_name;
    nextBase.workspace_name = local.workspace_name;
    pushedCount += 1;
  } else {
    conflicts.push({
      entity_kind: "workspace",
      entity_id: "workspace",
      label: local.workspace_name,
      reason: "both_modified",
      local_preview: local.workspace_name,
      remote_preview: remote.workspace_name,
    });
  }

  const mergeMap = <T extends Record<string, unknown>>(
    entityKind: GitSyncEntityKind,
    bMap: Record<string, T>,
    lMap: Record<string, T>,
    rMap: Record<string, T>,
    outL: Record<string, T>,
    outR: Record<string, T>,
    outB: Record<string, T>,
    getLabel: (item: T) => string,
    getPreview: (item: T) => string,
  ) => {
    const keys = new Set([
      ...Object.keys(bMap),
      ...Object.keys(lMap),
      ...Object.keys(rMap),
    ]);
    for (const id of Array.from(keys).sort()) {
      const b = bMap[id];
      const l = lMap[id];
      const r = rMap[id];
      if (stableEquals(l, r)) {
        if (l) {
          outL[id] = structuredClone(l);
          outR[id] = structuredClone(l);
          outB[id] = structuredClone(l);
        }
      } else if (stableEquals(l, b)) {
        pulledCount += 1;
        if (r) {
          outL[id] = structuredClone(r);
          outR[id] = structuredClone(r);
          outB[id] = structuredClone(r);
        }
      } else if (stableEquals(r, b)) {
        pushedCount += 1;
        if (l) {
          outL[id] = structuredClone(l);
          outR[id] = structuredClone(l);
          outB[id] = structuredClone(l);
        }
      } else {
        if (l) outL[id] = structuredClone(l);
        if (r) outR[id] = structuredClone(r);
        if (b) outB[id] = structuredClone(b);
        const ref = l ?? r ?? b;
        conflicts.push({
          entity_kind: entityKind,
          entity_id: id,
          label: ref ? getLabel(ref) : id,
          reason:
            l && r
              ? "both_modified"
              : l
                ? "modified_locally_deleted_remotely"
                : "deleted_locally_modified_remotely",
          local_preview: l ? getPreview(l) : null,
          remote_preview: r ? getPreview(r) : null,
        });
      }
    }
  };

  mergeMap(
    "folder",
    base.folders,
    local.folders,
    remote.folders,
    targetLocal.folders,
    targetRemote.folders,
    nextBase.folders,
    (f) => f.name,
    (f) => `Folder '${f.name}'`,
  );
  mergeMap(
    "connection",
    base.connections,
    local.connections,
    remote.connections,
    targetLocal.connections,
    targetRemote.connections,
    nextBase.connections,
    (c) => c.name,
    (c) => `${c.name} (${c.host}:${c.port})`,
  );
  mergeMap(
    "saved_query",
    base.saved_queries,
    local.saved_queries,
    remote.saved_queries,
    targetLocal.saved_queries,
    targetRemote.saved_queries,
    nextBase.saved_queries,
    (q) => q.title,
    (q) => `${q.title}: ${q.body.slice(0, 60)}`,
  );

  return {
    targetLocal,
    targetRemote,
    nextBase,
    conflicts,
    pulledCount,
    pushedCount,
  };
}

function emptyMockRepoStatus(): GitRepoStatus {
  return {
    git_available: true,
    git_version: "git version 2.43.0",
    is_git_repo: false,
    branch: null,
    remote_url: null,
    ahead: 0,
    behind: 0,
    has_remote: false,
    changed_files: 0,
    dirty_files: [],
  };
}

function buildMockSyncStatus(workspaceId: string): GitSyncStatus {
  const binding = mockState.gitSyncBindings[workspaceId];
  if (!binding) {
    return {
      workspace_id: workspaceId,
      enabled: false,
      bound: false,
      sync_dir: null,
      remote_url: null,
      branch: null,
      auto_sync: false,
      auto_push: false,
      auto_push_delay_secs: 15,
      auto_fetch: false,
      auto_fetch_interval_mins: 5,
      fetch_snooze_mins: 30,
      is_pushing: false,
      auth_username: null,
      has_credentials: false,
      last_synced_at: null,
      last_fetched_at: null,
      conflicts: [],
      last_error: null,
      last_fetch_error: null,
      remote_update: null,
      git: emptyMockRepoStatus(),
    };
  }
  const git = structuredClone(
    mockState.gitSyncRepos[workspaceId] ?? emptyMockRepoStatus(),
  );
  return {
    workspace_id: workspaceId,
    enabled: binding.enabled,
    bound: binding.enabled,
    sync_dir: binding.sync_dir || null,
    remote_url: binding.remote_url ?? git.remote_url,
    branch: binding.branch ?? git.branch,
    auto_sync: binding.auto_sync,
    auto_push: binding.auto_push,
    auto_push_delay_secs: binding.auto_push_delay_secs,
    auto_fetch: binding.auto_fetch,
    auto_fetch_interval_mins: binding.auto_fetch_interval_mins,
    fetch_snooze_mins: binding.fetch_snooze_mins,
    is_pushing: binding.is_pushing,
    auth_username: binding.auth_username,
    has_credentials: Boolean(binding.auth_password),
    last_synced_at: binding.last_synced_at,
    last_fetched_at: binding.last_fetched_at,
    conflicts: structuredClone(mockState.gitSyncConflicts[workspaceId] ?? []),
    last_error: binding.last_error,
    last_fetch_error: binding.last_fetch_error,
    remote_update: structuredClone(binding.remote_update),
    git,
  };
}

function runMockSync(workspaceId: string): GitSyncReport {
  const binding = mockState.gitSyncBindings[workspaceId];
  if (!binding) {
    throw new RiftIpcError({
      code: "NOT_FOUND",
      message: `Workspace '${workspaceId}' is not bound to a Git Sync folder.`,
      retryable: false,
      statement_hash: null,
    });
  }
  const local = snapshotFromMockWorkspace(workspaceId);
  const remote =
    mockState.gitSyncDiskSnapshots[binding.sync_dir] ??
    structuredClone(binding.base);
  const outcome = mergeMockSnapshots(binding.base, local, remote);
  if (!stableEquals(outcome.targetLocal, local)) {
    applyMockSyncSnapshotToWorkspace(workspaceId, outcome.targetLocal);
  }
  mockState.gitSyncDiskSnapshots[binding.sync_dir] = structuredClone(
    outcome.targetRemote,
  );
  const now = new Date().toISOString();
  binding.base = structuredClone(outcome.nextBase);
  binding.last_synced_at = now;
  binding.last_error = null;
  mockState.gitSyncConflicts[workspaceId] = outcome.conflicts;

  return {
    workspace_id: workspaceId,
    pulled_count: outcome.pulledCount,
    pushed_count: outcome.pushedCount,
    conflicts: structuredClone(outcome.conflicts),
    synced_at: now,
  };
}

function notifyMockGitSyncLocalChange(workspaceId: string): void {
  const binding = mockState.gitSyncBindings[workspaceId];
  if (!binding || !binding.enabled || !binding.auto_sync) return;
  runMockSync(workspaceId);
}

export async function __simulateExternalGitSyncChange(
  workspaceId: string,
  mutator: (disk: MockSyncSnapshot) => void,
): Promise<GitSyncEvent> {
  const binding = mockState.gitSyncBindings[workspaceId];
  if (!binding) {
    throw new Error(`Workspace '${workspaceId}' is not bound in mock Git Sync`);
  }
  const currentDisk =
    mockState.gitSyncDiskSnapshots[binding.sync_dir] ??
    snapshotFromMockWorkspace(workspaceId);
  const nextDisk = structuredClone(currentDisk);
  mutator(nextDisk);
  mockState.gitSyncDiskSnapshots[binding.sync_dir] = nextDisk;
  const report = runMockSync(workspaceId);
  const status = buildMockSyncStatus(workspaceId);
  const event: GitSyncEvent = {
    workspace_id: workspaceId,
    report,
    status,
  };
  for (const listener of mockGitSyncListeners) {
    listener(structuredClone(event));
  }
  return event;
}

export function __emitMockGitSyncStatus(
  workspaceId: string,
  patch?: Partial<GitSyncStatus>,
): GitSyncStatus {
  const status = { ...buildMockSyncStatus(workspaceId), ...patch };
  for (const listener of mockGitSyncStatusListeners) {
    listener(structuredClone(status));
  }
  return status;
}

export function __emitMockGitRemoteUpdates(
  workspaceId: string,
  info: GitRemoteUpdateInfo,
): void {
  const binding = mockState.gitSyncBindings[workspaceId];
  if (binding) {
    binding.remote_update = structuredClone(info);
    const repo = mockState.gitSyncRepos[workspaceId];
    if (repo) {
      repo.behind = info.behind;
      repo.ahead = info.ahead;
      repo.changed_files = info.changed_files;
    }
  }
  const payload: GitRemoteUpdateEvent = {
    workspace_id: workspaceId,
    info: structuredClone(info),
  };
  for (const listener of mockGitRemoteUpdatesListeners) {
    listener(structuredClone(payload));
  }
}

export function __setMockRemoteUpdate(
  workspaceId: string,
  info: GitRemoteUpdateInfo | null,
): void {
  const binding = mockState.gitSyncBindings[workspaceId];
  if (binding) {
    binding.remote_update = structuredClone(info);
  }
  const repo = mockState.gitSyncRepos[workspaceId];
  if (repo && info) {
    repo.behind = info.behind;
    repo.ahead = info.ahead;
    repo.changed_files = info.changed_files;
  } else if (repo && !info) {
    repo.behind = 0;
  }
}

export function __seedMockGitDiskSnapshot(
  folderPath: string,
  snapshot: MockSyncSnapshot,
): void {
  mockState.gitSyncDiskSnapshots[folderPath] = structuredClone(snapshot);
}

export async function getGitSyncStatus(
  workspaceId: string,
): Promise<GitSyncStatus> {
  if (isTauriRuntime()) {
    return callTauri<GitSyncStatus>("get_git_sync_status", {
      workspace_id: workspaceId,
    });
  }
  return buildMockSyncStatus(workspaceId);
}

export async function inspectGitSyncFolder(
  folderPath: string,
): Promise<FolderInspection> {
  if (isTauriRuntime()) {
    return callTauri<FolderInspection>("inspect_git_sync_folder", {
      folder_path: folderPath,
    });
  }
  const trimmed = folderPath.trim();
  if (!trimmed) {
    throw new RiftIpcError({
      code: "VALIDATION_ERROR",
      message: "Folder path cannot be empty.",
      retryable: false,
      statement_hash: null,
    });
  }
  const disk = mockState.gitSyncDiskSnapshots[trimmed];
  const matchedWs = Object.entries(mockState.gitSyncBindings).find(
    ([, b]) => b.sync_dir === trimmed,
  )?.[0];
  const git = matchedWs
    ? structuredClone(mockState.gitSyncRepos[matchedWs] ?? emptyMockRepoStatus())
    : emptyMockRepoStatus();
  return {
    exists: Boolean(disk || matchedWs),
    is_empty: !disk,
    has_riftdb_workspace: Boolean(disk),
    folder_count: disk ? Object.keys(disk.folders).length : 0,
    connection_count: disk ? Object.keys(disk.connections).length : 0,
    saved_query_count: disk ? Object.keys(disk.saved_queries).length : 0,
    git,
  };
}

export async function configureGitSync(params: {
  workspaceId: string;
  folderPath: string;
  remoteUrl: string | null;
  branch: string | null;
  migrationMode: GitSyncMigrationMode;
  initGit: boolean;
  autoSync: boolean;
  username: string | null;
  password: string | null;
}): Promise<GitSyncActionResult> {
  if (isTauriRuntime()) {
    return callTauri<GitSyncActionResult>("configure_git_sync", {
      workspace_id: params.workspaceId,
      folder_path: params.folderPath,
      remote_url: params.remoteUrl,
      branch: params.branch,
      migration_mode: params.migrationMode,
      init_git: params.initGit,
      auto_sync: params.autoSync,
      username: params.username,
      password: params.password,
    });
  }
  const trimmed = params.folderPath.trim();
  if (!trimmed) {
    throw new RiftIpcError({
      code: "VALIDATION_ERROR",
      message: "Workspace folder path is required.",
      retryable: false,
      statement_hash: null,
    });
  }
  for (const [otherWs, b] of Object.entries(mockState.gitSyncBindings)) {
    if (otherWs !== params.workspaceId && b.enabled && b.sync_dir === trimmed) {
      throw new RiftIpcError({
        code: "VALIDATION_ERROR",
        message: `Folder '${trimmed}' is already bound to another workspace.`,
        retryable: false,
        statement_hash: null,
      });
    }
  }

  const local = snapshotFromMockWorkspace(params.workspaceId);
  const cleanRemote = params.remoteUrl?.trim() || null;
  const cleanBranch = params.branch?.trim() || null;
  const disk = mockState.gitSyncDiskSnapshots[trimmed];

  if (params.migrationMode === "clone-repo" && !cleanRemote) {
    throw new RiftIpcError({
      code: "VALIDATION_ERROR",
      message: "A Git repository URL is required to clone.",
      retryable: false,
      statement_hash: null,
    });
  }
  if (params.migrationMode === "import-from-folder" && !disk) {
    throw new RiftIpcError({
      code: "VALIDATION_ERROR",
      message: `No RiftDB workspace.json found in '${trimmed}'.`,
      retryable: false,
      statement_hash: null,
    });
  }

  let nextLocal = local;
  let nextRemote = local;
  let nextBase = local;
  let conflicts: GitSyncConflict[] = [];
  let pulledCount = 0;
  let pushedCount = 0;
  let reloaded = false;
  let message = "";

  if (params.migrationMode === "migrate-to-folder") {
    pushedCount =
      1 +
      Object.keys(local.folders).length +
      Object.keys(local.connections).length +
      Object.keys(local.saved_queries).length;
    message = `Migrated SQLite workspace to '${trimmed}' and enabled Git sync.`;
  } else if (params.migrationMode === "import-from-folder" && disk) {
    nextLocal = structuredClone(disk);
    nextRemote = structuredClone(disk);
    nextBase = structuredClone(disk);
    pulledCount =
      1 +
      Object.keys(disk.folders).length +
      Object.keys(disk.connections).length +
      Object.keys(disk.saved_queries).length;
    reloaded = !stableEquals(nextLocal, local);
    message = `Imported workspace from '${trimmed}' and enabled Git sync.`;
  } else if (params.migrationMode === "clone-repo") {
    if (disk) {
      nextLocal = structuredClone(disk);
      nextRemote = structuredClone(disk);
      nextBase = structuredClone(disk);
      pulledCount =
        1 +
        Object.keys(disk.folders).length +
        Object.keys(disk.connections).length +
        Object.keys(disk.saved_queries).length;
      reloaded = !stableEquals(nextLocal, local);
      message = `Cloned repository and imported workspace from '${trimmed}'.`;
    } else {
      pushedCount =
        1 +
        Object.keys(local.folders).length +
        Object.keys(local.connections).length +
        Object.keys(local.saved_queries).length;
      message = `Cloned empty repository and migrated SQLite workspace to '${trimmed}'.`;
    }
  } else if (!disk) {
    pushedCount =
      1 +
      Object.keys(local.folders).length +
      Object.keys(local.connections).length +
      Object.keys(local.saved_queries).length;
    message = `Merged and enabled Git sync for '${trimmed}'.`;
  } else {
    const outcome = mergeMockSnapshots(
      {
        workspace_name: local.workspace_name,
        folders: {},
        connections: {},
        saved_queries: {},
      },
      local,
      disk,
    );
    nextLocal = outcome.targetLocal;
    nextRemote = outcome.targetRemote;
    nextBase = outcome.nextBase;
    conflicts = outcome.conflicts;
    pulledCount = outcome.pulledCount;
    pushedCount = outcome.pushedCount;
    reloaded = !stableEquals(nextLocal, local);
    message = `Merged and enabled Git sync for '${trimmed}'.`;
  }

  if (reloaded) {
    applyMockSyncSnapshotToWorkspace(params.workspaceId, nextLocal);
  }

  const now = new Date().toISOString();
  const prev = mockState.gitSyncBindings[params.workspaceId];
  mockState.gitSyncDiskSnapshots[trimmed] = structuredClone(nextRemote);
  mockState.gitSyncBindings[params.workspaceId] = {
    sync_dir: trimmed,
    enabled: true,
    remote_url: cleanRemote ?? prev?.remote_url ?? null,
    branch: cleanBranch ?? prev?.branch ?? "main",
    auto_sync: params.autoSync,
    auto_push: prev?.auto_push ?? false,
    auto_push_delay_secs: prev?.auto_push_delay_secs ?? 15,
    auto_fetch: prev?.auto_fetch ?? false,
    auto_fetch_interval_mins: prev?.auto_fetch_interval_mins ?? 5,
    fetch_snooze_mins: prev?.fetch_snooze_mins ?? 30,
    is_pushing: false,
    auth_username: params.username?.trim() || prev?.auth_username || null,
    auth_password: params.password || prev?.auth_password || null,
    last_synced_at: now,
    last_fetched_at: prev?.last_fetched_at ?? null,
    base: structuredClone(nextBase),
    last_error: null,
    last_fetch_error: null,
    remote_update: null,
  };
  mockState.gitSyncConflicts[params.workspaceId] = conflicts;
  const shouldBeRepo =
    params.initGit ||
    params.migrationMode === "clone-repo" ||
    Boolean(cleanRemote) ||
    Boolean(mockState.gitSyncRepos[params.workspaceId]?.is_git_repo);
  mockState.gitSyncRepos[params.workspaceId] = {
    git_available: true,
    git_version: "git version 2.43.0",
    is_git_repo: shouldBeRepo,
    branch: shouldBeRepo ? cleanBranch ?? "main" : null,
    remote_url: cleanRemote ?? prev?.remote_url ?? null,
    ahead: 0,
    behind: 0,
    has_remote: Boolean(cleanRemote ?? prev?.remote_url),
    changed_files: 0,
    dirty_files: [],
  };

  return {
    status: buildMockSyncStatus(params.workspaceId),
    message,
    workspace_reloaded: reloaded,
    report: {
      workspace_id: params.workspaceId,
      pulled_count: pulledCount,
      pushed_count: pushedCount,
      conflicts: structuredClone(conflicts),
      synced_at: now,
    },
  };
}

export async function disableGitSync(workspaceId: string): Promise<GitSyncStatus> {
  if (isTauriRuntime()) {
    return callTauri<GitSyncStatus>("disable_git_sync", {
      workspace_id: workspaceId,
    });
  }
  const binding = mockState.gitSyncBindings[workspaceId];
  if (binding) {
    binding.enabled = false;
    binding.remote_update = null;
    binding.last_error = null;
  }
  mockState.gitSyncConflicts[workspaceId] = [];
  return buildMockSyncStatus(workspaceId);
}

export async function saveGitCredentials(params: {
  workspaceId: string;
  username: string | null;
  password: string | null;
  clear: boolean;
}): Promise<GitSyncStatus> {
  if (isTauriRuntime()) {
    return callTauri<GitSyncStatus>("save_git_credentials", {
      workspace_id: params.workspaceId,
      username: params.username,
      password: params.password,
      clear: params.clear,
    });
  }
  let binding = mockState.gitSyncBindings[params.workspaceId];
  if (params.clear) {
    if (binding) {
      binding.auth_username = null;
      binding.auth_password = null;
    }
    return buildMockSyncStatus(params.workspaceId);
  }
  if (!params.password && !binding?.auth_password) {
    throw new RiftIpcError({
      code: "VALIDATION_ERROR",
      message:
        "Enter a Personal Access Token or Password to save HTTPS credentials.",
      retryable: false,
      statement_hash: null,
    });
  }
  if (!binding) {
    binding = {
      sync_dir: "",
      enabled: false,
      remote_url: null,
      branch: null,
      auto_sync: true,
      auto_push: false,
      auto_push_delay_secs: 15,
      auto_fetch: false,
      auto_fetch_interval_mins: 5,
      fetch_snooze_mins: 30,
      is_pushing: false,
      auth_username: null,
      auth_password: null,
      last_synced_at: null,
      last_fetched_at: null,
      base: {
        workspace_name: "",
        folders: {},
        connections: {},
        saved_queries: {},
      },
      last_error: null,
      last_fetch_error: null,
      remote_update: null,
    };
    mockState.gitSyncBindings[params.workspaceId] = binding;
  }
  if (params.username?.trim()) {
    binding.auth_username = params.username.trim();
  }
  if (params.password) {
    binding.auth_password = params.password;
  }
  return buildMockSyncStatus(params.workspaceId);
}

export async function updateGitSyncOptions(params: {
  workspaceId: string;
  autoSync: boolean;
  autoPush: boolean;
  autoPushDelaySecs: number;
  autoFetch: boolean;
  autoFetchIntervalMins: number;
  fetchSnoozeMins: number;
}): Promise<GitSyncStatus> {
  if (isTauriRuntime()) {
    return callTauri<GitSyncStatus>("update_git_sync_options", {
      workspace_id: params.workspaceId,
      auto_sync: params.autoSync,
      auto_push: params.autoPush,
      auto_push_delay_secs: params.autoPushDelaySecs,
      auto_fetch: params.autoFetch,
      auto_fetch_interval_mins: params.autoFetchIntervalMins,
      fetch_snooze_mins: params.fetchSnoozeMins,
    });
  }
  let binding = mockState.gitSyncBindings[params.workspaceId];
  if (!binding) {
    binding = {
      sync_dir: "",
      enabled: false,
      remote_url: null,
      branch: null,
      auto_sync: params.autoSync,
      auto_push: params.autoPush,
      auto_push_delay_secs: params.autoPushDelaySecs,
      auto_fetch: params.autoFetch,
      auto_fetch_interval_mins: params.autoFetchIntervalMins,
      fetch_snooze_mins: params.fetchSnoozeMins,
      is_pushing: false,
      auth_username: null,
      auth_password: null,
      last_synced_at: null,
      last_fetched_at: null,
      base: {
        workspace_name: "",
        folders: {},
        connections: {},
        saved_queries: {},
      },
      last_error: null,
      last_fetch_error: null,
      remote_update: null,
    };
    mockState.gitSyncBindings[params.workspaceId] = binding;
  } else {
    binding.auto_sync = params.autoSync;
    binding.auto_push = params.autoPush;
    binding.auto_push_delay_secs = Math.min(
      300,
      Math.max(5, Math.round(params.autoPushDelaySecs)),
    );
    binding.auto_fetch = params.autoFetch;
    binding.auto_fetch_interval_mins = Math.min(
      240,
      Math.max(1, Math.round(params.autoFetchIntervalMins)),
    );
    binding.fetch_snooze_mins = Math.min(
      240,
      Math.max(5, Math.round(params.fetchSnoozeMins)),
    );
  }
  return buildMockSyncStatus(params.workspaceId);
}

export async function syncGitWorkspaceDirection(
  workspaceId: string,
  direction: "to-disk" | "from-disk" | "merge",
): Promise<GitSyncActionResult> {
  if (isTauriRuntime()) {
    return callTauri<GitSyncActionResult>("sync_git_workspace_direction", {
      workspace_id: workspaceId,
      direction,
    });
  }
  const binding = mockState.gitSyncBindings[workspaceId];
  if (!binding || !binding.sync_dir) {
    throw new RiftIpcError({
      code: "VALIDATION_ERROR",
      message: "No Git sync workspace folder configured.",
      retryable: false,
      statement_hash: null,
    });
  }
  if (direction === "to-disk") {
    const local = snapshotFromMockWorkspace(workspaceId);
    mockState.gitSyncDiskSnapshots[binding.sync_dir] = structuredClone(local);
    binding.base = structuredClone(local);
    binding.last_synced_at = new Date().toISOString();
    mockState.gitSyncConflicts[workspaceId] = [];
    const pushedCount =
      1 +
      Object.keys(local.folders).length +
      Object.keys(local.connections).length +
      Object.keys(local.saved_queries).length;
    return {
      status: buildMockSyncStatus(workspaceId),
      message: `Exported workspace files to '${binding.sync_dir}'.`,
      workspace_reloaded: false,
      report: {
        workspace_id: workspaceId,
        pulled_count: 0,
        pushed_count: pushedCount,
        conflicts: [],
        synced_at: binding.last_synced_at,
      },
    };
  }
  if (direction === "from-disk") {
    const disk = mockState.gitSyncDiskSnapshots[binding.sync_dir];
    if (!disk) {
      throw new RiftIpcError({
        code: "VALIDATION_ERROR",
        message: `No RiftDB workspace.json found in '${binding.sync_dir}'.`,
        retryable: false,
        statement_hash: null,
      });
    }
    const local = snapshotFromMockWorkspace(workspaceId);
    const reloaded = !stableEquals(disk, local);
    if (reloaded) {
      applyMockSyncSnapshotToWorkspace(workspaceId, disk);
    }
    binding.base = structuredClone(disk);
    binding.last_synced_at = new Date().toISOString();
    mockState.gitSyncConflicts[workspaceId] = [];
    const pulledCount =
      1 +
      Object.keys(disk.folders).length +
      Object.keys(disk.connections).length +
      Object.keys(disk.saved_queries).length;
    return {
      status: buildMockSyncStatus(workspaceId),
      message: `Reloaded workspace files from '${binding.sync_dir}'.`,
      workspace_reloaded: reloaded,
      report: {
        workspace_id: workspaceId,
        pulled_count: pulledCount,
        pushed_count: 0,
        conflicts: [],
        synced_at: binding.last_synced_at,
      },
    };
  }
  const report = runMockSync(workspaceId);
  return {
    status: buildMockSyncStatus(workspaceId),
    message:
      report.conflicts.length === 0
        ? `Merged workspace (pulled ${report.pulled_count}, pushed ${report.pushed_count}).`
        : `${report.conflicts.length} conflict(s) require resolution.`,
    workspace_reloaded: report.pulled_count > 0,
    report,
  };
}

export async function gitInitWorkspace(params: {
  workspaceId: string;
  folderPath: string | null;
  remoteUrl: string | null;
  branch: string | null;
}): Promise<GitSyncActionResult> {
  if (isTauriRuntime()) {
    return callTauri<GitSyncActionResult>("git_init_workspace", {
      workspace_id: params.workspaceId,
      folder_path: params.folderPath,
      remote_url: params.remoteUrl,
      branch: params.branch,
    });
  }
  const existing = mockState.gitSyncBindings[params.workspaceId];
  const resolvedFolder =
    params.folderPath?.trim() || existing?.sync_dir || "";
  if (!resolvedFolder) {
    throw new RiftIpcError({
      code: "VALIDATION_ERROR",
      message: "Select a workspace folder before initializing Git.",
      retryable: false,
      statement_hash: null,
    });
  }
  const branch = params.branch?.trim() || existing?.branch || "main";
  const remoteUrl = params.remoteUrl?.trim() || existing?.remote_url || null;
  if (existing) {
    existing.sync_dir = resolvedFolder;
    existing.branch = branch;
    existing.remote_url = remoteUrl;
  }
  mockState.gitSyncRepos[params.workspaceId] = {
    git_available: true,
    git_version: "git version 2.43.0",
    is_git_repo: true,
    branch,
    remote_url: remoteUrl,
    ahead: 0,
    behind: 0,
    has_remote: Boolean(remoteUrl),
    changed_files: 0,
    dirty_files: [],
  };
  return {
    status: buildMockSyncStatus(params.workspaceId),
    message: `Initialized Git repository in '${resolvedFolder}'.`,
    workspace_reloaded: false,
    report: null,
  };
}

export async function gitFetchWorkspace(
  workspaceId: string,
): Promise<GitSyncActionResult> {
  if (isTauriRuntime()) {
    return callTauri<GitSyncActionResult>("git_fetch_workspace", {
      workspace_id: workspaceId,
    });
  }
  const binding = mockState.gitSyncBindings[workspaceId];
  if (!binding) {
    throw new RiftIpcError({
      code: "VALIDATION_ERROR",
      message: "No Git sync workspace folder configured.",
      retryable: false,
      statement_hash: null,
    });
  }
  binding.last_fetched_at = new Date().toISOString();
  binding.last_fetch_error = null;
  const info = binding.remote_update;
  return {
    status: buildMockSyncStatus(workspaceId),
    message: info
      ? `Found ${info.behind} new commit${info.behind === 1 ? "" : "s"} on origin/${info.branch}.`
      : "Up to date with origin.",
    workspace_reloaded: false,
    report: null,
  };
}

export async function gitPullWorkspace(
  workspaceId: string,
  rebase = false,
): Promise<GitSyncActionResult> {
  if (isTauriRuntime()) {
    return callTauri<GitSyncActionResult>("git_pull_workspace", {
      workspace_id: workspaceId,
      rebase,
    });
  }
  const binding = mockState.gitSyncBindings[workspaceId];
  if (!binding) {
    throw new RiftIpcError({
      code: "VALIDATION_ERROR",
      message: "No Git sync workspace folder configured.",
      retryable: false,
      statement_hash: null,
    });
  }
  const report = runMockSync(workspaceId);
  binding.remote_update = null;
  binding.last_fetched_at = new Date().toISOString();
  binding.last_fetch_error = null;
  const repo = mockState.gitSyncRepos[workspaceId];
  if (repo) {
    repo.behind = 0;
    if (rebase) {
      repo.ahead = 0;
      repo.changed_files = 0;
      repo.dirty_files = [];
    }
  }
  return {
    status: buildMockSyncStatus(workspaceId),
    message: rebase
      ? "Pulled and rebased latest changes from origin."
      : "Pulled latest changes from origin.",
    workspace_reloaded: report.pulled_count > 0,
    report,
  };
}

export async function gitCommitPushWorkspace(
  workspaceId: string,
  message: string,
  push: boolean,
): Promise<GitSyncActionResult> {
  if (isTauriRuntime()) {
    return callTauri<GitSyncActionResult>("git_commit_push_workspace", {
      workspace_id: workspaceId,
      message,
      push,
    });
  }
  const binding = mockState.gitSyncBindings[workspaceId];
  if (!binding) {
    throw new RiftIpcError({
      code: "VALIDATION_ERROR",
      message: "No Git sync workspace folder configured.",
      retryable: false,
      statement_hash: null,
    });
  }
  if (binding.enabled) {
    const local = snapshotFromMockWorkspace(workspaceId);
    mockState.gitSyncDiskSnapshots[binding.sync_dir] = structuredClone(local);
    binding.base = structuredClone(local);
    binding.last_synced_at = new Date().toISOString();
  }
  const commitMsg = message.trim() || "chore(riftdb): sync workspace";
  const repo = mockState.gitSyncRepos[workspaceId];
  if (repo) {
    repo.changed_files = 0;
    repo.dirty_files = [];
    repo.ahead = push ? 0 : repo.ahead + 1;
    if (push) {
      repo.behind = 0;
    }
  }
  if (push) {
    binding.remote_update = null;
  }
  return {
    status: buildMockSyncStatus(workspaceId),
    message: push
      ? `Committed changes: "${commitMsg}". Pushed to origin.`
      : `Committed changes: "${commitMsg}".`,
    workspace_reloaded: false,
    report: null,
  };
}

export async function bindWorkspaceGitSync(
  workspaceId: string,
  syncDir: string,
  autoSync: boolean,
  strategy: GitSyncInitialStrategy,
): Promise<GitSyncReport> {
  if (isTauriRuntime()) {
    return callTauri<GitSyncReport>("bind_workspace_git_sync", {
      workspace_id: workspaceId,
      sync_dir: syncDir,
      auto_sync: autoSync,
      strategy,
    });
  }
  const mode: GitSyncMigrationMode =
    strategy === "pull_disk"
      ? "import-from-folder"
      : strategy === "push_local"
        ? "migrate-to-folder"
        : "merge";
  const res = await configureGitSync({
    workspaceId,
    folderPath: syncDir,
    remoteUrl: null,
    branch: null,
    migrationMode: mode,
    initGit: true,
    autoSync,
    username: null,
    password: null,
  });
  return (
    res.report ?? {
      workspace_id: workspaceId,
      pulled_count: 0,
      pushed_count: 0,
      conflicts: [],
      synced_at: new Date().toISOString(),
    }
  );
}

export async function unbindWorkspaceGitSync(
  workspaceId: string,
): Promise<void> {
  if (isTauriRuntime()) {
    return callTauri<void>("unbind_workspace_git_sync", {
      workspace_id: workspaceId,
    });
  }
  delete mockState.gitSyncBindings[workspaceId];
  delete mockState.gitSyncConflicts[workspaceId];
  delete mockState.gitSyncRepos[workspaceId];
}

export async function setGitSyncAuto(
  workspaceId: string,
  autoSync: boolean,
): Promise<GitSyncStatus> {
  if (isTauriRuntime()) {
    return callTauri<GitSyncStatus>("set_git_sync_auto", {
      workspace_id: workspaceId,
      auto_sync: autoSync,
    });
  }
  const binding = mockState.gitSyncBindings[workspaceId];
  if (!binding) {
    throw new RiftIpcError({
      code: "NOT_FOUND",
      message: `Workspace '${workspaceId}' is not bound to a Git Sync folder.`,
      retryable: false,
      statement_hash: null,
    });
  }
  binding.auto_sync = autoSync;
  return buildMockSyncStatus(workspaceId);
}

export async function syncWorkspaceNow(
  workspaceId: string,
): Promise<GitSyncReport> {
  if (isTauriRuntime()) {
    return callTauri<GitSyncReport>("sync_workspace_now", {
      workspace_id: workspaceId,
    });
  }
  return runMockSync(workspaceId);
}

export async function resolveGitSyncConflict(
  workspaceId: string,
  entityKind: GitSyncEntityKind,
  entityId: string,
  resolution: GitSyncConflictResolution,
): Promise<GitSyncReport> {
  if (isTauriRuntime()) {
    return callTauri<GitSyncReport>("resolve_git_sync_conflict", {
      workspace_id: workspaceId,
      entity_kind: entityKind,
      entity_id: entityId,
      resolution,
    });
  }
  const binding = mockState.gitSyncBindings[workspaceId];
  if (!binding) {
    throw new RiftIpcError({
      code: "NOT_FOUND",
      message: `Workspace '${workspaceId}' is not bound to a Git Sync folder.`,
      retryable: false,
      statement_hash: null,
    });
  }
  const local = snapshotFromMockWorkspace(workspaceId);
  const remote =
    mockState.gitSyncDiskSnapshots[binding.sync_dir] ??
    structuredClone(binding.base);
  const nextLocal = structuredClone(local);
  const nextRemote = structuredClone(remote);
  const nextBase = structuredClone(binding.base);

  if (entityKind === "workspace") {
    const val =
      resolution === "keep_local" ? local.workspace_name : remote.workspace_name;
    nextLocal.workspace_name = val;
    nextRemote.workspace_name = val;
    nextBase.workspace_name = val;
  } else if (entityKind === "folder") {
    const val =
      resolution === "keep_local"
        ? local.folders[entityId]
        : remote.folders[entityId];
    for (const target of [nextLocal.folders, nextRemote.folders, nextBase.folders]) {
      if (val) target[entityId] = structuredClone(val);
      else delete target[entityId];
    }
  } else if (entityKind === "connection") {
    const val =
      resolution === "keep_local"
        ? local.connections[entityId]
        : remote.connections[entityId];
    for (const target of [
      nextLocal.connections,
      nextRemote.connections,
      nextBase.connections,
    ]) {
      if (val) target[entityId] = structuredClone(val);
      else delete target[entityId];
    }
  } else if (entityKind === "saved_query") {
    const val =
      resolution === "keep_local"
        ? local.saved_queries[entityId]
        : remote.saved_queries[entityId];
    for (const target of [
      nextLocal.saved_queries,
      nextRemote.saved_queries,
      nextBase.saved_queries,
    ]) {
      if (val) target[entityId] = structuredClone(val);
      else delete target[entityId];
    }
  }

  applyMockSyncSnapshotToWorkspace(workspaceId, nextLocal);
  mockState.gitSyncDiskSnapshots[binding.sync_dir] = nextRemote;
  binding.base = nextBase;
  return runMockSync(workspaceId);
}

export async function gitSyncRepoStatus(
  workspaceId: string,
): Promise<GitRepoStatus> {
  if (isTauriRuntime()) {
    return callTauri<GitRepoStatus>("git_sync_repo_status", {
      workspace_id: workspaceId,
    });
  }
  const binding = mockState.gitSyncBindings[workspaceId];
  if (!binding) {
    throw new RiftIpcError({
      code: "NOT_FOUND",
      message: `Workspace '${workspaceId}' is not bound to a Git Sync folder.`,
      retryable: false,
      statement_hash: null,
    });
  }
  return structuredClone(
    mockState.gitSyncRepos[workspaceId] ?? {
      git_available: true,
      git_version: "git version 2.43.0",
      is_git_repo: true,
      branch: "main",
      remote_url: null,
      ahead: 0,
      behind: 0,
      has_remote: false,
      changed_files: 0,
      dirty_files: [],
    },
  );
}

export async function gitSyncInitRepo(
  workspaceId: string,
): Promise<GitRepoStatus> {
  if (isTauriRuntime()) {
    return callTauri<GitRepoStatus>("git_sync_init_repo", {
      workspace_id: workspaceId,
    });
  }
  const status: GitRepoStatus = {
    git_available: true,
    git_version: "git version 2.43.0",
    is_git_repo: true,
    branch: "main",
    remote_url: null,
    ahead: 0,
    behind: 0,
    has_remote: false,
    changed_files: 1,
    dirty_files: [{ status: "??", path: "workspace.json" }],
  };
  mockState.gitSyncRepos[workspaceId] = status;
  return structuredClone(status);
}

export async function gitSyncCommit(
  workspaceId: string,
  message: string,
): Promise<GitSyncCliResult> {
  if (isTauriRuntime()) {
    return callTauri<GitSyncCliResult>("git_sync_commit", {
      workspace_id: workspaceId,
      message,
    });
  }
  if (!message.trim()) {
    throw new RiftIpcError({
      code: "VALIDATION_ERROR",
      message: "Commit message cannot be empty.",
      retryable: false,
      statement_hash: null,
    });
  }
  const repo = await gitSyncRepoStatus(workspaceId);
  mockState.gitSyncRepos[workspaceId] = {
    ...repo,
    ahead: repo.ahead + 1,
    changed_files: 0,
    dirty_files: [],
  };
  return { ok: true, summary: `[main] ${message.trim()}` };
}

export async function gitSyncPull(
  workspaceId: string,
): Promise<GitSyncPullResult> {
  if (isTauriRuntime()) {
    return callTauri<GitSyncPullResult>("git_sync_pull", {
      workspace_id: workspaceId,
    });
  }
  const report = runMockSync(workspaceId);
  const status = buildMockSyncStatus(workspaceId);
  return {
    cli: { ok: true, summary: "Already up to date." },
    report,
    status,
  };
}

export async function gitSyncPush(
  workspaceId: string,
): Promise<GitSyncCliResult> {
  if (isTauriRuntime()) {
    return callTauri<GitSyncCliResult>("git_sync_push", {
      workspace_id: workspaceId,
    });
  }
  const repo = await gitSyncRepoStatus(workspaceId);
  mockState.gitSyncRepos[workspaceId] = {
    ...repo,
    ahead: 0,
  };
  return { ok: true, summary: "Pushed to origin/main." };
}

export async function onGitSyncChanged(
  handler: (event: GitSyncEvent) => void,
): Promise<UnlistenFn> {
  if (isTauriRuntime()) {
    return listenToEvent<GitSyncEvent>("riftdb://git-sync-changed", handler);
  }
  mockGitSyncListeners.add(handler);
  return () => {
    mockGitSyncListeners.delete(handler);
  };
}

export async function onGitSyncStatus(
  handler: (status: GitSyncStatus) => void,
): Promise<UnlistenFn> {
  if (isTauriRuntime()) {
    return listenToEvent<GitSyncStatus>("riftdb://git-sync-status", handler);
  }
  mockGitSyncStatusListeners.add(handler);
  return () => {
    mockGitSyncStatusListeners.delete(handler);
  };
}

export async function onGitRemoteUpdates(
  handler: (event: GitRemoteUpdateEvent) => void,
): Promise<UnlistenFn> {
  if (isTauriRuntime()) {
    return listenToEvent<GitRemoteUpdateEvent>(
      "riftdb://git-remote-updates",
      handler,
    );
  }
  mockGitRemoteUpdatesListeners.add(handler);
  return () => {
    mockGitRemoteUpdatesListeners.delete(handler);
  };
}

export async function introspectSchemaGraph(
  connectionId: string,
  schemaName?: string | null,
): Promise<SchemaGraph> {
  if (isTauriRuntime()) {
    return callTauri<SchemaGraph>("introspect_schema_graph", {
      connection_id: connectionId,
      schema_name: schemaName ?? null,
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
  if (conn.engine === "mongo" || conn.engine === "redis") {
    throw new RiftIpcError({
      code: "UNSUPPORTED",
      message: `Schema Diff & ER diagrams are only supported for SQL connections (got ${conn.engine}).`,
      retryable: false,
      statement_hash: null,
    });
  }

  const resolvedSchema =
    schemaName?.trim() ||
    (conn.engine === "postgres" ? "public" : conn.database_name ?? "public");
  const key = `${conn.id}::${resolvedSchema.toLowerCase()}`;
  const seeded =
    mockState.schemaGraphs[key] ??
    Object.entries(mockState.schemaGraphs).find(([k]) =>
      k.startsWith(`${conn.id}::`),
    )?.[1];

  if (seeded) {
    return {
      ...structuredClone(seeded),
      schema_name: resolvedSchema,
    };
  }

  const fallback = structuredClone(
    Object.values(mockState.schemaGraphs)[0]!,
  );
  return {
    ...fallback,
    engine: conn.engine,
    schema_name: resolvedSchema,
  };
}

function mockTableRef(dialect: EngineKind, schema: string, table: string): string {
  return schema.trim()
    ? `${mockQuoteIdent(schema, dialect)}.${mockQuoteIdent(table, dialect)}`
    : mockQuoteIdent(table, dialect);
}

function stripSchemaPrefix(tableRef: string, schema: string): string {
  const dot = tableRef.indexOf(".");
  if (dot > 0 && tableRef.slice(0, dot).toLowerCase() === schema.toLowerCase()) {
    return tableRef.slice(dot + 1);
  }
  return tableRef;
}

export async function compareSchemas(
  request: SchemaDiffRequest,
): Promise<SchemaDiffResult> {
  if (isTauriRuntime()) {
    return callTauri<SchemaDiffResult>("compare_schemas", { request });
  }

  const [source, target] = await Promise.all([
    introspectSchemaGraph(request.source.connection_id, request.source.schema_name),
    introspectSchemaGraph(request.target.connection_id, request.target.schema_name),
  ]);

  const dialect: EngineKind =
    request.dialect ??
    (target.engine === "mysql" || target.engine === "mariadb"
      ? target.engine
      : "postgres");
  const warnings: string[] = [];
  if (source.engine !== target.engine) {
    warnings.push(
      `Cross-engine comparison (${source.engine} vs ${target.engine}): data type normalization may differ across dialects.`,
    );
  }

  const srcMap = new Map(source.tables.map((t) => [t.name.toLowerCase(), t]));
  const tgtMap = new Map(target.tables.map((t) => [t.name.toLowerCase(), t]));
  const allKeys = Array.from(new Set([...srcMap.keys(), ...tgtMap.keys()])).sort();

  const summary: SchemaDiffSummary = {
    tables_added: 0,
    tables_removed: 0,
    tables_modified: 0,
    tables_unchanged: 0,
    columns_changed: 0,
    indexes_changed: 0,
    foreign_keys_changed: 0,
  };
  const tableDiffs: TableDiff[] = [];

  for (const key of allKeys) {
    const src = srcMap.get(key);
    const tgt = tgtMap.get(key);

    if (src && !tgt) {
      summary.tables_added += 1;
      summary.columns_changed += src.columns.length;
      summary.indexes_changed += src.indexes.length;
      summary.foreign_keys_changed += src.foreign_keys.length;
      const fq = mockTableRef(dialect, target.schema_name, src.name);
      const colLines = src.columns.map(
        (c) =>
          `  ${mockQuoteIdent(c.name, dialect)} ${c.data_type}${c.nullable ? "" : " NOT NULL"}${c.default_value ? ` DEFAULT ${c.default_value}` : ""}`,
      );
      const ddl = `CREATE TABLE ${fq} (\n${colLines.join(",\n")}\n);`;
      tableDiffs.push({
        table_name: src.name,
        status: "added",
        columns: src.columns.map((c) => ({
          name: c.name,
          status: "added",
          source: c,
          target: null,
          changes: ["column added"],
        })),
        indexes: src.indexes.map((i) => ({
          name: i.name,
          status: "added",
          source: i,
          target: null,
          changes: ["index added"],
        })),
        foreign_keys: src.foreign_keys.map((f) => ({
          name: f.name,
          status: "added",
          source: f,
          target: null,
          changes: ["foreign key added"],
        })),
        preview_ddl: [ddl],
        has_destructive_changes: false,
      });
      continue;
    }

    if (!src && tgt) {
      summary.tables_removed += 1;
      summary.columns_changed += tgt.columns.length;
      summary.indexes_changed += tgt.indexes.length;
      summary.foreign_keys_changed += tgt.foreign_keys.length;
      const fq = mockTableRef(dialect, target.schema_name, tgt.name);
      tableDiffs.push({
        table_name: tgt.name,
        status: "removed",
        columns: tgt.columns.map((c) => ({
          name: c.name,
          status: "removed",
          source: null,
          target: c,
          changes: ["missing from source schema"],
        })),
        indexes: tgt.indexes.map((i) => ({
          name: i.name,
          status: "removed",
          source: null,
          target: i,
          changes: ["missing from source schema"],
        })),
        foreign_keys: tgt.foreign_keys.map((f) => ({
          name: f.name,
          status: "removed",
          source: null,
          target: f,
          changes: ["missing from source schema"],
        })),
        preview_ddl: [`-- [DESTRUCTIVE - REVIEW REQUIRED] DROP TABLE ${fq};`],
        has_destructive_changes: true,
      });
      continue;
    }

    if (!src || !tgt) continue;
    const fq = mockTableRef(dialect, target.schema_name, src.name);
    const previewDdl: string[] = [];
    let hasDestructive = false;

    const srcCols = new Map(src.columns.map((c) => [c.name.toLowerCase(), c]));
    const tgtCols = new Map(tgt.columns.map((c) => [c.name.toLowerCase(), c]));
    const colKeys = Array.from(new Set([...srcCols.keys(), ...tgtCols.keys()])).sort();
    const colDiffs: ColumnDiff[] = [];

    for (const ck of colKeys) {
      const sc = srcCols.get(ck);
      const tc = tgtCols.get(ck);
      if (sc && !tc) {
        summary.columns_changed += 1;
        previewDdl.push(
          `ALTER TABLE ${fq} ADD COLUMN ${mockQuoteIdent(sc.name, dialect)} ${sc.data_type}${sc.nullable ? "" : " NOT NULL"}${sc.default_value ? ` DEFAULT ${sc.default_value}` : ""};`,
        );
        colDiffs.push({ name: sc.name, status: "added", source: sc, target: null, changes: ["column added"] });
      } else if (!sc && tc) {
        summary.columns_changed += 1;
        hasDestructive = true;
        previewDdl.push(
          `-- [DESTRUCTIVE - REVIEW REQUIRED] ALTER TABLE ${fq} DROP COLUMN ${mockQuoteIdent(tc.name, dialect)};`,
        );
        colDiffs.push({ name: tc.name, status: "removed", source: null, target: tc, changes: ["missing from source schema"] });
      } else if (sc && tc) {
        const changes: string[] = [];
        if (sc.data_type.toLowerCase() !== tc.data_type.toLowerCase()) {
          changes.push(`type: ${tc.data_type} -> ${sc.data_type}`);
        }
        if (sc.nullable !== tc.nullable) {
          changes.push(`nullable: ${tc.nullable ? "NULL" : "NOT NULL"} -> ${sc.nullable ? "NULL" : "NOT NULL"}`);
        }
        if ((sc.default_value ?? "") !== (tc.default_value ?? "")) {
          changes.push(`default: ${tc.default_value ?? "<none>"} -> ${sc.default_value ?? "<none>"}`);
        }
        if (sc.is_primary_key !== tc.is_primary_key) {
          changes.push(`primary_key: ${tc.is_primary_key} -> ${sc.is_primary_key}`);
        }
        if (changes.length > 0) {
          summary.columns_changed += 1;
          previewDdl.push(
            dialect === "postgres"
              ? `ALTER TABLE ${fq} ALTER COLUMN ${mockQuoteIdent(sc.name, dialect)} TYPE ${sc.data_type};`
              : `ALTER TABLE ${fq} MODIFY COLUMN ${mockQuoteIdent(sc.name, dialect)} ${sc.data_type}${sc.nullable ? "" : " NOT NULL"};`,
          );
          colDiffs.push({ name: sc.name, status: "modified", source: sc, target: tc, changes });
        } else {
          colDiffs.push({ name: sc.name, status: "unchanged", source: sc, target: tc, changes: [] });
        }
      }
    }

    const srcIdxs = new Map(src.indexes.map((i) => [i.name.toLowerCase(), i]));
    const tgtIdxs = new Map(tgt.indexes.map((i) => [i.name.toLowerCase(), i]));
    const idxKeys = Array.from(new Set([...srcIdxs.keys(), ...tgtIdxs.keys()])).sort();
    const idxDiffs: IndexDiff[] = [];

    for (const ik of idxKeys) {
      const si = srcIdxs.get(ik);
      const ti = tgtIdxs.get(ik);
      if (si && !ti) {
        summary.indexes_changed += 1;
        previewDdl.push(`CREATE ${si.unique ? "UNIQUE " : ""}INDEX ${mockQuoteIdent(si.name, dialect)} ON ${fq} (${si.columns.map((c) => mockQuoteIdent(c, dialect)).join(", ")});`);
        idxDiffs.push({ name: si.name, status: "added", source: si, target: null, changes: ["index added"] });
      } else if (!si && ti) {
        summary.indexes_changed += 1;
        hasDestructive = true;
        previewDdl.push(`-- [DESTRUCTIVE - REVIEW REQUIRED] DROP INDEX ${mockQuoteIdent(ti.name, dialect)};`);
        idxDiffs.push({ name: ti.name, status: "removed", source: null, target: ti, changes: ["missing from source schema"] });
      } else if (si && ti) {
        const changes: string[] = [];
        if (si.columns.join(",").toLowerCase() !== ti.columns.join(",").toLowerCase()) {
          changes.push(`columns: (${ti.columns.join(", ")}) -> (${si.columns.join(", ")})`);
        }
        if (si.unique !== ti.unique) changes.push(`unique: ${ti.unique} -> ${si.unique}`);
        if ((si.method ?? "") !== (ti.method ?? "")) changes.push(`method: ${ti.method ?? "default"} -> ${si.method ?? "default"}`);
        if (changes.length > 0) {
          summary.indexes_changed += 1;
          hasDestructive = true;
          previewDdl.push(`-- [DESTRUCTIVE - REVIEW REQUIRED] DROP INDEX ${mockQuoteIdent(ti.name, dialect)};`);
          previewDdl.push(`CREATE ${si.unique ? "UNIQUE " : ""}INDEX ${mockQuoteIdent(si.name, dialect)} ON ${fq} (${si.columns.map((c) => mockQuoteIdent(c, dialect)).join(", ")});`);
          idxDiffs.push({ name: si.name, status: "modified", source: si, target: ti, changes });
        } else {
          idxDiffs.push({ name: si.name, status: "unchanged", source: si, target: ti, changes: [] });
        }
      }
    }

    const srcFks = new Map(src.foreign_keys.map((f) => [f.name.toLowerCase(), f]));
    const tgtFks = new Map(tgt.foreign_keys.map((f) => [f.name.toLowerCase(), f]));
    const fkKeys = Array.from(new Set([...srcFks.keys(), ...tgtFks.keys()])).sort();
    const fkDiffs: ForeignKeyDiff[] = [];

    for (const fkKey of fkKeys) {
      const sf = srcFks.get(fkKey);
      const tf = tgtFks.get(fkKey);
      if (sf && !tf) {
        summary.foreign_keys_changed += 1;
        fkDiffs.push({ name: sf.name, status: "added", source: sf, target: null, changes: ["foreign key added"] });
      } else if (!sf && tf) {
        summary.foreign_keys_changed += 1;
        hasDestructive = true;
        previewDdl.push(`-- [DESTRUCTIVE - REVIEW REQUIRED] ALTER TABLE ${fq} DROP CONSTRAINT ${mockQuoteIdent(tf.name, dialect)};`);
        fkDiffs.push({ name: tf.name, status: "removed", source: null, target: tf, changes: ["missing from source schema"] });
      } else if (sf && tf) {
        const changes: string[] = [];
        if (sf.columns.join(",").toLowerCase() !== tf.columns.join(",").toLowerCase()) {
          changes.push(`columns: (${tf.columns.join(", ")}) -> (${sf.columns.join(", ")})`);
        }
        const sRef = stripSchemaPrefix(sf.referenced_table, source.schema_name);
        const tRef = stripSchemaPrefix(tf.referenced_table, target.schema_name);
        if (sRef.toLowerCase() !== tRef.toLowerCase()) {
          changes.push(`references: ${tRef} -> ${sRef}`);
        }
        if ((sf.on_delete ?? "RESTRICT") !== (tf.on_delete ?? "RESTRICT")) {
          changes.push(`on_delete: ${tf.on_delete ?? "RESTRICT"} -> ${sf.on_delete ?? "RESTRICT"}`);
        }
        if (changes.length > 0) {
          summary.foreign_keys_changed += 1;
          hasDestructive = true;
          previewDdl.push(`-- [DESTRUCTIVE - REVIEW REQUIRED] ALTER TABLE ${fq} DROP CONSTRAINT ${mockQuoteIdent(tf.name, dialect)};`);
          previewDdl.push(
            `ALTER TABLE ${fq} ADD CONSTRAINT ${mockQuoteIdent(sf.name, dialect)} FOREIGN KEY (${sf.columns.map((c) => mockQuoteIdent(c, dialect)).join(", ")}) REFERENCES ${mockTableRef(dialect, target.schema_name, sRef)} (${sf.referenced_columns.map((c) => mockQuoteIdent(c, dialect)).join(", ")})${sf.on_delete ? ` ON DELETE ${sf.on_delete}` : ""};`,
          );
          fkDiffs.push({ name: sf.name, status: "modified", source: sf, target: tf, changes });
        } else {
          fkDiffs.push({ name: sf.name, status: "unchanged", source: sf, target: tf, changes: [] });
        }
      }
    }

    const anyDiff =
      colDiffs.some((c) => c.status !== "unchanged") ||
      idxDiffs.some((i) => i.status !== "unchanged") ||
      fkDiffs.some((f) => f.status !== "unchanged");
    const status: DiffStatus = anyDiff ? "modified" : "unchanged";
    if (anyDiff) summary.tables_modified += 1;
    else summary.tables_unchanged += 1;

    tableDiffs.push({
      table_name: src.name,
      status,
      columns: colDiffs,
      indexes: idxDiffs,
      foreign_keys: fkDiffs,
      preview_ddl: previewDdl,
      has_destructive_changes: hasDestructive,
    });
  }

  if (tableDiffs.some((t) => t.has_destructive_changes)) {
    warnings.push(
      "Destructive DROP statements are commented out in the preview DDL and require explicit review before execution.",
    );
  }

  const previewDdl = tableDiffs
    .filter((t) => t.preview_ddl.length > 0)
    .map((t) => `-- Table: ${t.table_name}\n${t.preview_ddl.join("\n")}`)
    .join("\n\n");

  return {
    source_engine: source.engine,
    target_engine: target.engine,
    source_schema: source.schema_name,
    target_schema: target.schema_name,
    dialect,
    summary,
    tables: tableDiffs,
    preview_ddl: previewDdl,
    warnings,
  };
}

export async function writeDiagramExport(
  outputPath: string,
  contentBase64: string,
): Promise<number> {
  if (isTauriRuntime()) {
    return callTauri<number>("write_diagram_export", {
      output_path: outputPath,
      content_base64: contentBase64,
    });
  }
  if (!outputPath.trim()) {
    throw new RiftIpcError({
      code: "VALIDATION_ERROR",
      message: "Diagram export output path cannot be empty.",
      retryable: false,
      statement_hash: null,
    });
  }
  return Math.floor((contentBase64.length * 3) / 4);
}

export async function onDumpProgress(
  handler: (event: DumpProgressEvent) => void,
): Promise<() => void> {
  if (isTauriRuntime()) {
    return listenToEvent<DumpProgressEvent>("dump:progress", handler);
  }
  mockDumpProgressListeners.add(handler);
  return () => {
    mockDumpProgressListeners.delete(handler);
  };
}

export async function onRestoreProgress(
  handler: (event: RestoreProgressEvent) => void,
): Promise<() => void> {
  if (isTauriRuntime()) {
    return listenToEvent<RestoreProgressEvent>("restore:progress", handler);
  }
  mockRestoreProgressListeners.add(handler);
  return () => {
    mockRestoreProgressListeners.delete(handler);
  };
}

export async function dumpDatabase(request: DumpRequest): Promise<DumpSummary> {
  if (isTauriRuntime()) {
    return callTauri<DumpSummary>("dump_database", { request });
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
  if (conn.engine === "redis") {
    throw new RiftIpcError({
      code: "UNSUPPORTED",
      message:
        "Database/table dump is supported for PostgreSQL, MySQL, MariaDB, and MongoDB.",
      retryable: false,
      statement_hash: null,
    });
  }
  const outputPath = request.output_path.trim();
  if (!outputPath) {
    throw new RiftIpcError({
      code: "VALIDATION_ERROR",
      message: "Dump output path cannot be empty.",
      retryable: false,
      statement_hash: null,
    });
  }

  const dumpId = request.dump_id?.trim() || `dump-${Date.now()}`;
  const schema =
    request.schema_name?.trim() ||
    (conn.engine === "postgres" ? "public" : conn.database_name ?? "app");

  const tableNames =
    request.tables.length > 0
      ? request.tables
      : conn.engine === "mongo"
        ? ["events", "sessions"]
        : ["organizations", "users", "accounts", "ledger"];

  const emit = (ev: DumpProgressEvent) => {
    for (const listener of mockDumpProgressListeners) listener(ev);
  };

  if (mockState.cancelledDumpIds.has(dumpId)) {
    mockState.cancelledDumpIds.delete(dumpId);
    emit({
      dump_id: dumpId,
      tables_done: 0,
      total_tables: tableNames.length,
      current_table: null,
      rows_written: 0,
      bytes_written: 0,
      done: true,
      cancelled: true,
    });
    throw new RiftIpcError({
      code: "QUERY_CANCELLED",
      message: "Database dump cancelled by user.",
      retryable: true,
      statement_hash: null,
    });
  }

  const lines: string[] = [];
  if (conn.engine === "mongo") {
    for (const col of tableNames) {
      lines.push(JSON.stringify({ collection: col, document: { _id: "65f1a9b2c3d4e5f6a7b8c9d0", sample: true } }));
    }
  } else {
    lines.push(`-- RiftDB SQL Dump (${conn.engine} · ${schema})`);
    if (request.wrap_transaction) lines.push("BEGIN;");
    for (const tbl of tableNames) {
      if (request.content_mode !== "data_only") {
        if (request.include_drop) {
          lines.push(`DROP TABLE IF EXISTS ${mockQuoteIdent(schema, conn.engine)}.${mockQuoteIdent(tbl, conn.engine)};`);
        }
        lines.push(`CREATE TABLE ${mockQuoteIdent(schema, conn.engine)}.${mockQuoteIdent(tbl, conn.engine)} (id bigint PRIMARY KEY);`);
      }
      if (request.content_mode !== "schema_only") {
        lines.push(`INSERT INTO ${mockQuoteIdent(schema, conn.engine)}.${mockQuoteIdent(tbl, conn.engine)} (id) VALUES (1);`);
      }
    }
    if (request.wrap_transaction) lines.push("COMMIT;");
  }

  const dumpContent = `${lines.join("\n")}\n`;
  mockState.dumpFiles[outputPath] = dumpContent;
  const rowsWritten =
    request.content_mode === "schema_only" ? 0 : tableNames.length * 10;
  const bytesWritten = dumpContent.length;

  emit({
    dump_id: dumpId,
    tables_done: tableNames.length,
    total_tables: tableNames.length,
    current_table: null,
    rows_written: rowsWritten,
    bytes_written: bytesWritten,
    done: true,
    cancelled: false,
  });

  return {
    dump_id: dumpId,
    output_path: outputPath,
    tables_dumped: tableNames.length,
    rows_written: rowsWritten,
    bytes_written: bytesWritten,
    compressed: request.compress_gzip,
    duration_ms: 14,
  };
}

export async function cancelDump(dumpId: string): Promise<boolean> {
  if (isTauriRuntime()) {
    return callTauri<boolean>("cancel_dump", { dump_id: dumpId });
  }
  mockState.cancelledDumpIds.add(dumpId);
  return true;
}

export async function inspectDumpFile(
  request: DumpInspectRequest,
): Promise<DumpInspectResponse> {
  if (isTauriRuntime()) {
    return callTauri<DumpInspectResponse>("inspect_dump_file", { request });
  }

  const trimmed = request.file_path.trim();
  if (!trimmed) {
    throw new RiftIpcError({
      code: "VALIDATION_ERROR",
      message: "Select a dump file first.",
      retryable: false,
      statement_hash: null,
    });
  }

  const content =
    mockState.dumpFiles[trimmed] ??
    "BEGIN;\nCREATE TABLE public.users (id bigint PRIMARY KEY);\nINSERT INTO public.users (id) VALUES (1);\nCOMMIT;\n";

  const lower = trimmed.toLowerCase();
  const isGzip = lower.endsWith(".gz");
  const stripped = lower.replace(/\.gz$/, "");
  const detectedKind: DumpKind =
    stripped.endsWith(".ndjson") ||
    stripped.endsWith(".jsonl") ||
    stripped.endsWith(".json")
      ? "mongo_archive"
      : "sql";

  const rawItems =
    detectedKind === "mongo_archive"
      ? content
          .split("\n")
          .map((l) => l.trim())
          .filter(Boolean)
      : content
          .split(";")
          .map((s) => s.trim())
          .filter(Boolean);

  const keywords: string[] = [];
  for (const stmt of rawItems) {
    const upper = stmt.toUpperCase();
    for (const kw of [
      "DROP TABLE",
      "DROP DATABASE",
      "DROP SCHEMA",
      "TRUNCATE",
      "DELETE FROM",
    ]) {
      if (upper.includes(kw) && !keywords.includes(kw)) keywords.push(kw);
    }
  }

  const maxPreview = Math.max(1, request.max_preview_statements ?? 30);
  const previewStatements: SqlPreviewStatement[] = rawItems
    .slice(0, maxPreview)
    .map((sql, idx) => ({ line_number: idx + 1, sql }));

  return {
    file_path: trimmed,
    file_size_bytes: Math.max(content.length, 32),
    is_gzip: isGzip,
    detected_kind: detectedKind,
    statement_count_estimate: rawItems.length,
    has_destructive_statements: keywords.length > 0,
    destructive_keywords: keywords,
    preview_statements: previewStatements,
    warnings:
      rawItems.length === 0
        ? ["No executable statements or archive records were detected."]
        : [],
  };
}

export async function restoreDump(
  request: RestoreDumpRequest,
): Promise<RestoreSummary> {
  if (isTauriRuntime()) {
    return callTauri<RestoreSummary>("restore_dump", { request });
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
  if (conn.engine === "redis") {
    throw new RiftIpcError({
      code: "UNSUPPORTED",
      message:
        "Dump restore is supported for PostgreSQL, MySQL, MariaDB, and MongoDB.",
      retryable: false,
      statement_hash: null,
    });
  }
  if (conn.read_only) {
    throw new RiftIpcError({
      code: "READ_ONLY_VIOLATION",
      message: `Connection '${conn.name}' is configured as Read-Only; dump restore is blocked.`,
      retryable: false,
      statement_hash: null,
    });
  }

  const inspected = await inspectDumpFile({
    file_path: request.file_path,
    max_preview_statements: 200,
  });

  if (conn.engine !== "mongo" && inspected.detected_kind === "mongo_archive") {
    throw new RiftIpcError({
      code: "UNSUPPORTED",
      message:
        "NDJSON/JSON MongoDB archives can only be restored into MongoDB connections.",
      retryable: false,
      statement_hash: null,
    });
  }
  if (conn.engine === "mongo" && inspected.detected_kind === "sql") {
    throw new RiftIpcError({
      code: "UNSUPPORTED",
      message: "SQL dump files cannot be restored into MongoDB connections.",
      retryable: false,
      statement_hash: null,
    });
  }

  if (conn.environment === "prod" || conn.environment === "staging") {
    const fingerprint = `restore-dump:${conn.id}:${request.file_path.trim()}:${inspected.has_destructive_statements}`;
    const hash = mockHash(fingerprint);
    if (request.confirmed_destructive_hash !== hash) {
      throw new RiftIpcError({
        code: "DESTRUCTIVE_CONFIRMATION_REQUIRED",
        message: `Restoring dump '${request.file_path.trim()}' onto ${conn.environment.toUpperCase()} connection '${conn.name}' requires explicit confirmation.`,
        retryable: true,
        statement_hash: hash,
      });
    }
  }

  const restoreId = request.restore_id?.trim() || `res-${Date.now()}`;
  const emit = (ev: RestoreProgressEvent) => {
    for (const listener of mockRestoreProgressListeners) listener(ev);
  };

  if (mockState.cancelledRestoreIds.has(restoreId)) {
    mockState.cancelledRestoreIds.delete(restoreId);
    emit({
      restore_id: restoreId,
      statements_executed: 0,
      statements_failed: 0,
      bytes_read: 0,
      total_bytes: inspected.file_size_bytes,
      done: true,
      cancelled: true,
    });
    throw new RiftIpcError({
      code: "QUERY_CANCELLED",
      message: "Dump restore cancelled by user.",
      retryable: true,
      statement_hash: null,
    });
  }

  const errors: ImportLineError[] = [];
  let executed = 0;
  let failed = 0;

  for (const stmt of inspected.preview_statements) {
    if (stmt.sql.includes("__FAIL_RESTORE__")) {
      const msg = "Mock restore statement execution failure";
      if (request.error_policy === "stop_rollback") {
        throw new RiftIpcError({
          code: "QUERY_ERROR",
          message: `Line ${stmt.line_number}: ${msg}`,
          retryable: false,
          statement_hash: null,
        });
      }
      failed += 1;
      errors.push({ line_number: stmt.line_number, message: msg });
    } else {
      executed += 1;
    }
  }

  emit({
    restore_id: restoreId,
    statements_executed: executed,
    statements_failed: failed,
    bytes_read: inspected.file_size_bytes,
    total_bytes: inspected.file_size_bytes,
    done: true,
    cancelled: false,
  });

  return {
    restore_id: restoreId,
    statements_executed: executed,
    statements_failed: failed,
    duration_ms: 18,
    rolled_back: false,
    errors,
    truncated_errors: 0,
  };
}

export async function cancelRestore(restoreId: string): Promise<boolean> {
  if (isTauriRuntime()) {
    return callTauri<boolean>("cancel_restore", { restore_id: restoreId });
  }
  mockState.cancelledRestoreIds.add(restoreId);
  return true;
}

export async function getWindowChromeState(): Promise<WindowChromeState> {
  if (!isTauriRuntime()) {
    return { ...mockWindowChromeState };
  }
  try {
    const win = getCurrentWindow();
    const [decorated, maximized] = await Promise.all([
      win.isDecorated(),
      win.isMaximized(),
    ]);
    return {
      customTitlebar: !decorated,
      maximized,
    };
  } catch {
    return { customTitlebar: false, maximized: false };
  }
}

export async function minimizeWindow(): Promise<void> {
  if (!isTauriRuntime()) return;
  await getCurrentWindow().minimize();
}

export async function toggleMaximizeWindow(): Promise<boolean> {
  if (!isTauriRuntime()) {
    const next = !mockWindowChromeState.maximized;
    mockWindowChromeState = {
      ...mockWindowChromeState,
      maximized: next,
    };
    for (const listener of mockWindowResizeListeners) {
      listener(next);
    }
    return next;
  }
  const win = getCurrentWindow();
  await win.toggleMaximize();
  return win.isMaximized();
}

export async function closeWindow(): Promise<void> {
  if (!isTauriRuntime()) return;
  await getCurrentWindow().close();
}

export async function startWindowDragging(): Promise<void> {
  if (!isTauriRuntime()) return;
  await getCurrentWindow().startDragging();
}

export async function startWindowResizeDragging(
  direction: WindowResizeDirection,
): Promise<void> {
  if (!isTauriRuntime()) return;
  await getCurrentWindow().startResizeDragging(direction);
}

export async function onWindowResized(
  handler: (maximized: boolean) => void,
): Promise<UnlistenFn> {
  if (!isTauriRuntime()) {
    mockWindowResizeListeners.add(handler);
    return () => {
      mockWindowResizeListeners.delete(handler);
    };
  }
  const win = getCurrentWindow();
  return win.onResized(() => {
    void win
      .isMaximized()
      .then(handler)
      .catch(() => {});
  });
}

function mockMonitorSnapshotForConnection(
  conn: ConnectionProfile,
  excludedDatabases: string[],
): MonitorSnapshot {
  mockMonitorTick += 1;
  const tick = mockMonitorTick;
  const baseDatabases: MonitorDatabaseMetric[] =
    conn.engine === "postgres"
      ? [
          {
            name: conn.database_name || "app_dev",
            size_bytes: 184 * 1024 * 1024,
            active_connections: 6,
            object_count: 42,
            extra: "12840 commits · 12 rollbacks · hit 99.4%",
          },
          {
            name: "analytics",
            size_bytes: 412 * 1024 * 1024,
            active_connections: 2,
            object_count: 18,
            extra: "4210 commits · 4 rollbacks · hit 97.8%",
          },
          {
            name: "postgres",
            size_bytes: 16 * 1024 * 1024,
            active_connections: 1,
            object_count: 5,
            extra: "910 commits · 0 rollbacks · hit 99.9%",
          },
          {
            name: "template0",
            size_bytes: 8 * 1024 * 1024,
            active_connections: 0,
            object_count: 0,
            extra: "0 commits · 0 rollbacks · hit n/a",
          },
        ]
      : conn.engine === "mysql" || conn.engine === "mariadb"
        ? [
            {
              name: conn.database_name || "app_dev",
              size_bytes: 96 * 1024 * 1024,
              active_connections: null,
              object_count: 28,
              extra: null,
            },
            {
              name: "information_schema",
              size_bytes: 2 * 1024 * 1024,
              active_connections: null,
              object_count: 64,
              extra: null,
            },
            {
              name: "performance_schema",
              size_bytes: 4 * 1024 * 1024,
              active_connections: null,
              object_count: 110,
              extra: null,
            },
          ]
        : conn.engine === "mongo"
          ? [
              {
                name: conn.database_name || "app_dev",
                size_bytes: 245 * 1024 * 1024,
                active_connections: null,
                object_count: 14,
                extra: null,
              },
              {
                name: "admin",
                size_bytes: 512 * 1024,
                active_connections: null,
                object_count: 3,
                extra: null,
              },
              {
                name: "local",
                size_bytes: 64 * 1024 * 1024,
                active_connections: null,
                object_count: 6,
                extra: null,
              },
            ]
          : [
              {
                name: "db0",
                size_bytes: null,
                active_connections: null,
                object_count: 1842,
                extra: "215 expires · avg TTL 42000ms",
              },
              {
                name: "db1",
                size_bytes: null,
                active_connections: null,
                object_count: 140,
                extra: "12 expires · avg TTL 8500ms",
              },
            ];

  const availableDatabases = baseDatabases.map((d) => d.name);
  const excludedSet = new Set(
    excludedDatabases.map((d) => d.trim().toLowerCase()).filter(Boolean),
  );

  const primaryDbName = availableDatabases[0] ?? "app_dev";
  const secondaryDbName = availableDatabases[2] ?? availableDatabases[1] ?? primaryDbName;

  const baseActivities: MonitorActivityEntry[] = (
    conn.engine === "redis"
      ? [
          {
            id: "410",
            user: "worker",
            database: "db0",
            client_addr: "127.0.0.1:51204",
            state: "active (N)",
            duration_ms: 4,
            wait_event: null,
            command: "CLIENT hgetall",
            cancellable: false,
            terminable: true,
          },
          {
            id: "slowlog-19",
            user: "reporting",
            database: "db1",
            client_addr: "127.0.0.1:51210",
            state: "slowlog",
            duration_ms: 42,
            wait_event: "42180 µs",
            command: "LRANGE events:queue 0 5000",
            cancellable: false,
            terminable: false,
          },
        ]
      : [
          {
            id: "4101",
            user: conn.username ?? "app",
            database: primaryDbName,
            client_addr: "10.0.2.15",
            state: "active",
            duration_ms: 840 + tick * 25,
            wait_event: conn.engine === "postgres" ? "ClientRead" : null,
            command:
              conn.engine === "mongo"
                ? '{"find":"orders","filter":{"status":"pending"}}'
                : "SELECT id, status, total_cents FROM orders WHERE status = 'pending' ORDER BY created_at DESC LIMIT 100",
            cancellable: conn.engine !== "mongo",
            terminable: true,
          },
          {
            id: "4102",
            user: conn.username ?? "admin",
            database: secondaryDbName,
            client_addr: "10.0.2.19",
            state: "idle in transaction",
            duration_ms: 3200,
            wait_event: null,
            command:
              conn.engine === "mongo"
                ? '{"aggregate":"audit_logs"}'
                : "SELECT count(*) FROM audit_events WHERE created_at > NOW() - INTERVAL '1 day'",
            cancellable: conn.engine !== "mongo",
            terminable: true,
          },
        ]
  ).filter((act) => !mockTerminatedActivityIds.has(`${conn.id}:${act.id}`));

  const baseLocks: MonitorLockEntry[] =
    conn.engine === "postgres"
      ? [
          {
            blocked_pid: "4108",
            blocking_pid: "4101",
            database: primaryDbName,
            relation: "orders",
            mode: "RowExclusiveLock",
            wait_duration_ms: 610,
          },
        ]
      : [];

  return {
    connection_id: conn.id,
    engine: conn.engine,
    collected_at: new Date().toISOString(),
    status: "online",
    latency_ms: 6 + (tick % 5),
    server_version:
      conn.engine === "postgres"
        ? "PostgreSQL 17.2"
        : conn.engine === "mysql"
          ? "8.4.3-MySQL"
          : conn.engine === "mariadb"
            ? "11.4.4-MariaDB"
            : conn.engine === "mongo"
              ? "MongoDB 8.0.4"
              : "Redis 7.4.1",
    uptime_seconds: 129_600 + tick * 5,
    tls_active: conn.tls.mode !== "disable",
    ssh_tunnel_active: conn.ssh.enabled,
    connections: {
      active: 4 + (tick % 4),
      total: 12 + (tick % 3),
      max: 100,
      idle: 8,
      waiting: conn.engine === "postgres" ? 1 : 0,
    },
    memory: {
      used_bytes: conn.engine === "redis" ? 28 * 1024 * 1024 : 512 * 1024 * 1024,
      max_bytes: conn.engine === "redis" ? 256 * 1024 * 1024 : 1024 * 1024 * 1024,
      rss_bytes: 640 * 1024 * 1024,
      cache_hit_ratio: 98.4,
      fragmentation_ratio: conn.engine === "redis" ? 1.18 : null,
      evicted_keys: conn.engine === "redis" ? 0 : null,
      label:
        conn.engine === "mysql" || conn.engine === "mariadb"
          ? "InnoDB Buffer Pool"
          : conn.engine === "mongo"
            ? "WiredTiger Cache"
            : conn.engine === "postgres"
              ? "Shared Buffers Hit Ratio"
              : "Redis Memory",
    },
    throughput: {
      total_commands_or_queries: 10_000 + tick * 180,
      instantaneous_ops_per_sec:
        conn.engine === "redis" ? 245 + (tick % 15) * 8 : null,
      commits:
        conn.engine === "postgres" || conn.engine === "mysql" || conn.engine === "mariadb"
          ? 8500 + tick * 42
          : null,
      rollbacks: conn.engine === "postgres" ? 12 : null,
      slow_queries: conn.engine === "mysql" || conn.engine === "mariadb" ? 2 : null,
      deadlocks: conn.engine === "postgres" ? 0 : null,
      bytes_in: 45_200_000 + tick * 32000,
      bytes_out: 128_400_000 + tick * 64000,
    },
    replication: {
      role: conn.engine === "redis" ? "master" : "primary",
      replica_count: 1,
      lag_seconds: 0.02,
      details: "1 connected replica",
    },
    available_databases: availableDatabases,
    excluded_databases: excludedDatabases,
    databases: baseDatabases.filter(
      (db) => !excludedSet.has(db.name.toLowerCase()),
    ),
    activities: baseActivities.filter((act) =>
      act.database ? !excludedSet.has(act.database.toLowerCase()) : true,
    ),
    locks: baseLocks.filter((lock) =>
      lock.database ? !excludedSet.has(lock.database.toLowerCase()) : true,
    ),
    warnings: [],
  };
}

export async function collectMonitorSnapshot(
  request: MonitorSnapshotRequest,
): Promise<MonitorSnapshot> {
  if (isTauriRuntime()) {
    return callTauri<MonitorSnapshot>("collect_monitor_snapshot", { request });
  }
  const conn = mockState.connections.find(
    (c) => c.id === request.connection_id,
  );
  if (!conn) {
    throw new RiftIpcError({
      code: "NOT_FOUND",
      message: `Connection '${request.connection_id}' not found.`,
      retryable: false,
      statement_hash: null,
    });
  }
  return mockMonitorSnapshotForConnection(conn, request.excluded_databases);
}

export async function terminateMonitorActivity(
  request: MonitorTerminateRequest,
): Promise<MonitorTerminateResponse> {
  if (isTauriRuntime()) {
    return callTauri<MonitorTerminateResponse>("terminate_monitor_activity", {
      request,
    });
  }
  const conn = mockState.connections.find(
    (c) => c.id === request.connection_id,
  );
  if (!conn) {
    throw new RiftIpcError({
      code: "NOT_FOUND",
      message: `Connection '${request.connection_id}' not found.`,
      retryable: false,
      statement_hash: null,
    });
  }
  if (conn.read_only) {
    throw new RiftIpcError({
      code: "READ_ONLY_VIOLATION",
      message: `Connection '${conn.name}' is Read-Only; cancelling or terminating sessions is blocked.`,
      retryable: false,
      statement_hash: null,
    });
  }
  if (conn.environment === "prod" || conn.environment === "staging") {
    const hash = mockHash(
      `monitor:${conn.id}:${request.mode}:${request.activity_id.trim()}`,
    );
    if (request.confirmed_destructive_hash !== hash) {
      throw new RiftIpcError({
        code: "DESTRUCTIVE_CONFIRMATION_REQUIRED",
        message: `Terminating/cancelling activity '${request.activity_id}' on ${conn.environment.toUpperCase()} connection '${conn.name}' requires confirmation.`,
        retryable: true,
        statement_hash: hash,
      });
    }
  }
  mockTerminatedActivityIds.add(`${conn.id}:${request.activity_id.trim()}`);
  return {
    connection_id: conn.id,
    activity_id: request.activity_id,
    mode: request.mode,
    succeeded: true,
    message: `Mock ${request.mode} applied to activity ${request.activity_id}.`,
  };
}

export async function probeConnectionsHealth(
  connectionIds: string[],
): Promise<ConnectionHealthProbe[]> {
  if (isTauriRuntime()) {
    return callTauri<ConnectionHealthProbe[]>("probe_connections_health", {
      connection_ids: connectionIds,
    });
  }
  return connectionIds
    .map((id, idx) => {
      const conn = mockState.connections.find((c) => c.id === id);
      if (!conn) return null;
      return {
        connection_id: conn.id,
        engine: conn.engine,
        status: "online" as const,
        latency_ms: 4 + idx * 3,
        server_version:
          conn.engine === "postgres"
            ? "PostgreSQL 17.2"
            : conn.engine === "mysql"
              ? "8.4.3-MySQL"
              : conn.engine === "mariadb"
                ? "11.4.4-MariaDB"
                : conn.engine === "mongo"
                  ? "MongoDB 8.0.4"
                  : "Redis 7.4.1",
        error: null,
        checked_at: new Date().toISOString(),
      };
    })
    .filter((item): item is NonNullable<typeof item> => item !== null);
}
