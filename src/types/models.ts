export interface AppHealth {
  app_name: string;
  version: string;
  status: string;
}

export type EngineKind = "postgres" | "mysql" | "mariadb" | "redis" | "mongo";

export type EnvironmentTag = "local" | "dev" | "staging" | "prod";

export type TlsMode =
  | "disable"
  | "prefer"
  | "require"
  | "verify_ca"
  | "verify_full";

export interface TlsConfig {
  mode: TlsMode;
  ca_cert_path: string | null;
  client_cert_path: string | null;
  has_client_key: boolean;
}

export type SshAuthMethod = "password" | "private_key" | "agent";

export interface SshConfig {
  enabled: boolean;
  host: string | null;
  port: number;
  username: string | null;
  auth_method: SshAuthMethod;
  private_key_path: string | null;
  known_host_fingerprint: string | null;
}

export interface ConnectionProfile {
  id: string;
  workspace_id: string;
  folder_id: string | null;
  name: string;
  engine: EngineKind;
  environment: EnvironmentTag;
  host: string;
  port: number;
  database_name: string | null;
  username: string | null;
  tls: TlsConfig;
  ssh: SshConfig;
  read_only: boolean;
  secret_ref: string | null;
  options: Record<string, unknown>;
  sort_order: number;
  created_at: string;
  updated_at: string;
}

export interface SaveConnectionPayload {
  profile: ConnectionProfile;
  password?: string;
  ssh_password?: string;
  ssh_passphrase?: string;
  ssh_private_key?: string;
  tls_client_key?: string;
}

export interface ServerInfo {
  engine: EngineKind;
  server_version: string;
  latency_ms: number;
  tls_active: boolean;
  ssh_tunnel_active: boolean;
}

export interface BytesPreview {
  preview: string;
  byte_len: number;
}

export type CellValue =
  | { kind: "null" }
  | { kind: "bool"; value: boolean }
  | { kind: "int64"; value: string }
  | { kind: "float64"; value: number }
  | { kind: "decimal"; value: string }
  | { kind: "string"; value: string }
  | { kind: "bytes"; value: BytesPreview }
  | { kind: "temporal"; value: string }
  | { kind: "uuid"; value: string }
  | { kind: "json"; value: string }
  | { kind: "object_id"; value: string }
  | { kind: "array"; value: CellValue[] };

export interface ColumnMeta {
  name: string;
  data_type: string;
  nullable: boolean;
  is_primary_key: boolean;
  is_foreign_key: boolean;
  default_value: string | null;
}

export interface QueryResult {
  statement_index: number;
  columns: ColumnMeta[];
  rows: CellValue[][];
  affected_rows: number | null;
  duration_ms: number;
  truncated: boolean;
  notices: string[];
}

export type SafetyClassification = "read_only" | "write" | "destructive";

export interface SafetyAssessment {
  classification: SafetyClassification;
  requires_confirmation: boolean;
  statement_hash: string | null;
  reason: string | null;
  matched_statements: string[];
}

export interface QueryExecutionRequest {
  connection_id: string;
  database: string | null;
  query: string;
  max_rows: number | null;
  query_id: string | null;
  confirmed_destructive_hash: string | null;
}

export interface QueryExecutionResponse {
  query_id: string;
  results: QueryResult[];
  safety: SafetyAssessment | null;
}

export type SchemaNodeKind =
  | "database"
  | "schema"
  | "table"
  | "view"
  | "materialized_view"
  | "function"
  | "collection"
  | "key_prefix"
  | "key"
  | "column"
  | "index"
  | "foreign_key";

export interface SchemaNode {
  id: string;
  name: string;
  kind: SchemaNodeKind;
  detail: string | null;
  has_children: boolean;
  metadata: Record<string, unknown> | null;
}

export interface IndexMeta {
  name: string;
  columns: string[];
  unique: boolean;
  is_primary: boolean;
  method: string | null;
}

export interface ForeignKeyMeta {
  name: string;
  columns: string[];
  referenced_table: string;
  referenced_columns: string[];
  on_delete: string | null;
  on_update: string | null;
}

export interface TableStructure {
  object_id: string;
  name: string;
  schema: string | null;
  columns: ColumnMeta[];
  indexes: IndexMeta[];
  foreign_keys: ForeignKeyMeta[];
  ddl: string | null;
  row_count_estimate: number | null;
}

export type SortDirection = "asc" | "desc";

export interface TablePageRequest {
  connection_id: string;
  object_id: string;
  page: number;
  page_size: number;
  sort_column: string | null;
  sort_direction: SortDirection | null;
  filter: string | null;
}

export interface KeyValuePair {
  column: string;
  value: CellValue;
}

export type StagingOperation =
  | {
      kind: "sql_update";
      table: string;
      primary_key: KeyValuePair[];
      column: string;
      old_value: CellValue;
      new_value: CellValue;
    }
  | {
      kind: "sql_insert";
      table: string;
      values: KeyValuePair[];
    }
  | {
      kind: "sql_delete";
      table: string;
      primary_key: KeyValuePair[];
    }
  | {
      kind: "mongo_update";
      collection: string;
      document_id: CellValue;
      patch_ejson: string;
    }
  | {
      kind: "mongo_insert";
      collection: string;
      document_ejson: string;
    }
  | {
      kind: "mongo_delete";
      collection: string;
      document_id: CellValue;
    }
  | {
      kind: "redis_command";
      command: string;
      args: string[];
      db?: number | null;
    };

export interface Workspace {
  id: string;
  name: string;
  created_at: string;
  updated_at: string;
}

export interface ConnectionFolder {
  id: string;
  workspace_id: string;
  parent_id: string | null;
  name: string;
  sort_order: number;
}

export interface SavedQuery {
  id: string;
  workspace_id: string;
  connection_id: string | null;
  folder_name: string | null;
  target_table?: string | null;
  title: string;
  engine: EngineKind;
  body: string;
  sort_order?: number;
  created_at: string;
  updated_at: string;
}

export type QueryHistoryStatus = "success" | "error" | "cancelled";

export interface QueryHistoryEntry {
  id: string;
  workspace_id: string;
  connection_id: string | null;
  engine: EngineKind;
  database_name: string | null;
  body: string;
  duration_ms: number;
  row_count: number | null;
  status: QueryHistoryStatus;
  error_summary: string | null;
  executed_at: string;
}

export interface RiftErrorPayload {
  code: string;
  message: string;
  retryable: boolean;
  statement_hash: string | null;
}

export type SecretBackendKind = "os_keychain" | "encrypted_vault";

export interface SecretStoreStatus {
  backend: SecretBackendKind;
  vault_exists: boolean;
  vault_unlocked: boolean;
}

export type ExportFormat = "csv" | "json" | "ndjson" | "sql_insert";

export type Int64JsonMode = "string" | "raw_number";

export interface ExportOptions {
  format: ExportFormat;
  output_path: string;
  csv_delimiter: string;
  csv_include_header: boolean;
  json_int64_mode: Int64JsonMode;
  json_pretty: boolean;
  sql_table_name: string;
  sql_engine: EngineKind;
  sql_batch_size: number;
}

export type ExportSource =
  | {
      kind: "table";
      connection_id: string;
      object_id: string;
      sort_column: string | null;
      sort_direction: SortDirection | null;
      filter: string | null;
    }
  | {
      kind: "query";
      connection_id: string;
      database: string | null;
      query: string;
      max_rows: number | null;
    }
  | {
      kind: "rows";
      columns: ColumnMeta[];
      rows: CellValue[][];
    };

export interface ExportRequest {
  export_id: string | null;
  source: ExportSource;
  options: ExportOptions;
}

export interface ExportProgressEvent {
  export_id: string;
  rows_written: number;
  bytes_written: number;
  done: boolean;
  cancelled: boolean;
}

export interface ExportSummary {
  export_id: string;
  output_path: string;
  rows_written: number;
  bytes_written: number;
  duration_ms: number;
}

export type WorkspaceImportMode =
  | {
      kind: "new_workspace";
      name_override: string | null;
    }
  | {
      kind: "merge_into_workspace";
      target_workspace_id: string;
    };

export interface WorkspaceImportSummary {
  workspace: Workspace;
  folders_imported: number;
  connections_imported: number;
  saved_queries_imported: number;
}

export type RedisKeyType =
  | "string"
  | "hash"
  | "list"
  | "set"
  | "zset"
  | "stream"
  | "none"
  | "unknown";

export interface RedisScanRequest {
  connection_id: string;
  db: number;
  cursor: number;
  pattern?: string | null;
  count?: number | null;
  delimiter?: string | null;
}

export interface RedisScannedKey {
  key: string;
  key_type: RedisKeyType;
  ttl_ms: number;
}

export interface RedisScanResponse {
  db: number;
  cursor: number;
  finished: boolean;
  keys: RedisScannedKey[];
}

export interface RedisHashEntry {
  field: string;
  value: string;
}

export interface RedisZSetEntry {
  member: string;
  score: number;
}

export interface RedisStreamEntry {
  id: string;
  fields: RedisHashEntry[];
}

export type RedisKeyValue =
  | {
      kind: "string";
      value: {
        text: string;
        hex_preview: string;
        byte_len: number;
        is_utf8: boolean;
      };
    }
  | {
      kind: "hash";
      value: {
        entries: RedisHashEntry[];
        total_len: number;
        truncated: boolean;
      };
    }
  | {
      kind: "list";
      value: {
        items: string[];
        total_len: number;
        truncated: boolean;
      };
    }
  | {
      kind: "set";
      value: {
        members: string[];
        total_len: number;
        truncated: boolean;
      };
    }
  | {
      kind: "zset";
      value: {
        entries: RedisZSetEntry[];
        total_len: number;
        truncated: boolean;
      };
    }
  | {
      kind: "stream";
      value: {
        entries: RedisStreamEntry[];
        total_len: number;
        truncated: boolean;
      };
    }
  | { kind: "empty" };

export interface RedisKeyInspection {
  db: number;
  key: string;
  key_type: RedisKeyType;
  ttl_ms: number;
  memory_bytes: number | null;
  encoding: string | null;
  value: RedisKeyValue;
}

export interface StorageInfo {
  currentDataDir: string;
  dbPath: string;
  defaultDataDir: string;
  isCustom: boolean;
}

export interface AppRuntimeInfo {
  version: string;
  platform: string;
  arch: string;
  packageFormat: string;
  updaterConfigured: boolean;
  autoInstallSupported: boolean;
  releasesUrl: string;
}

export interface AppUpdateInfo {
  currentVersion: string;
  latestVersion: string | null;
  available: boolean;
  autoInstallSupported: boolean;
  autoInstallUnavailableReason?: string | null;
  releaseNotes: string | null;
  publishedAt: string | null;
  releaseUrl: string;
  statusMessage: string;
}

export interface AppUpdateProgress {
  event: "started" | "progress" | "finished" | string;
  stage?: "downloading" | "installing" | "restarting" | string;
  downloadedBytes: number;
  totalBytes: number | null;
  percent?: number | null;
}

export type GitSyncInitialStrategy = "merge" | "pull_disk" | "push_local";

export type GitSyncMigrationMode =
  | "migrate-to-folder"
  | "import-from-folder"
  | "clone-repo"
  | "merge";

export type GitSyncEntityKind =
  | "workspace"
  | "folder"
  | "connection"
  | "saved_query";

export type GitSyncConflictReason =
  | "both_modified"
  | "modified_locally_deleted_remotely"
  | "deleted_locally_modified_remotely";

export type GitSyncConflictResolution = "keep_local" | "take_remote";

export interface GitSyncConflict {
  entity_kind: GitSyncEntityKind;
  entity_id: string;
  label: string;
  reason: GitSyncConflictReason;
  local_preview: string | null;
  remote_preview: string | null;
}

export interface GitChangedFile {
  status: string;
  path: string;
}

export interface GitRemoteCommitSummary {
  hash: string;
  author: string;
  message: string;
  date: string;
}

export interface GitRemoteUpdateInfo {
  repo_name: string;
  branch: string;
  remote_url: string | null;
  behind: number;
  ahead: number;
  changed_files: number;
  commits: GitRemoteCommitSummary[];
  remote_head: string;
}

export interface GitRepoStatus {
  git_available: boolean;
  git_version: string | null;
  is_git_repo: boolean;
  branch: string | null;
  remote_url: string | null;
  ahead: number;
  behind: number;
  has_remote: boolean;
  changed_files: number;
  dirty_files: GitChangedFile[];
}

export interface FolderInspection {
  exists: boolean;
  is_empty: boolean;
  has_riftdb_workspace: boolean;
  folder_count: number;
  connection_count: number;
  saved_query_count: number;
  git: GitRepoStatus;
}

export interface GitSyncStatus {
  workspace_id: string;
  enabled: boolean;
  bound: boolean;
  sync_dir: string | null;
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
  has_credentials: boolean;
  last_synced_at: string | null;
  last_fetched_at: string | null;
  conflicts: GitSyncConflict[];
  last_error: string | null;
  last_fetch_error: string | null;
  remote_update: GitRemoteUpdateInfo | null;
  git: GitRepoStatus;
}

export interface GitSyncReport {
  workspace_id: string;
  pulled_count: number;
  pushed_count: number;
  conflicts: GitSyncConflict[];
  synced_at: string;
}

export interface GitSyncActionResult {
  status: GitSyncStatus;
  message: string;
  workspace_reloaded: boolean;
  report: GitSyncReport | null;
}

export interface GitSyncEvent {
  workspace_id: string;
  report: GitSyncReport;
  status: GitSyncStatus;
}

export interface GitRemoteUpdateEvent {
  workspace_id: string;
  info: GitRemoteUpdateInfo;
}

export interface GitSyncCliResult {
  ok: boolean;
  summary: string;
}

export interface GitSyncPullResult {
  cli: GitSyncCliResult;
  report: GitSyncReport;
  status: GitSyncStatus;
}

export interface ExplainRequest {
  connection_id: string;
  database: string | null;
  query: string;
  analyze: boolean;
  rollback_dry_run: boolean;
  query_id: string | null;
  confirmed_destructive_hash: string | null;
}

export interface ExplainBuffers {
  shared_hit: number | null;
  shared_read: number | null;
  shared_dirtied: number | null;
  shared_written: number | null;
  temp_read: number | null;
  temp_written: number | null;
}

export type ExplainHotspotKind =
  | "seq_scan"
  | "row_estimate_skew"
  | "slow_stage"
  | "high_cost";

export interface ExplainPlanNode {
  id: string;
  node_type: string;
  relation: string | null;
  alias: string | null;
  index_name: string | null;
  scan_type: string | null;
  filter: string | null;
  startup_cost: number | null;
  total_cost: number | null;
  plan_rows: number | null;
  actual_rows: number | null;
  actual_time_ms: number | null;
  self_time_ms: number | null;
  actual_loops: number | null;
  keys_examined: number | null;
  docs_examined: number | null;
  buffers: ExplainBuffers | null;
  hotspots: ExplainHotspotKind[];
  extra: string[];
  children: ExplainPlanNode[];
}

export interface ExplainPlanResponse {
  query_id: string;
  engine: EngineKind;
  analyzed: boolean;
  rolled_back: boolean;
  planning_time_ms: number | null;
  execution_time_ms: number | null;
  total_cost: number | null;
  root: ExplainPlanNode;
  raw_json: string;
  warnings: string[];
  safety: SafetyAssessment | null;
}

export type ImportFormat = "csv" | "json" | "ndjson" | "sql";

export type ImportErrorPolicy = "stop_rollback" | "skip_failed";

export type InferredColumnType =
  | "integer"
  | "float"
  | "boolean"
  | "temporal"
  | "json"
  | "text";

export interface ImportSourceColumn {
  index: number;
  name: string;
  inferred_type: InferredColumnType;
  sample_values: string[];
}

export interface ImportColumnMapping {
  source_index: number;
  source_name: string;
  target_column: string;
  enabled: boolean;
}

export interface SqlPreviewStatement {
  line_number: number;
  sql: string;
}

export interface ImportPreviewRequest {
  file_path: string;
  format: ImportFormat | null;
  csv_delimiter: string | null;
  csv_has_header: boolean | null;
  max_preview_rows: number | null;
}

export interface ImportPreviewResponse {
  file_path: string;
  file_size_bytes: number;
  detected_format: ImportFormat;
  columns: ImportSourceColumn[];
  preview_rows: CellValue[][];
  preview_sql_statements: SqlPreviewStatement[];
  warnings: string[];
}

export interface ImportRequest {
  import_id: string | null;
  connection_id: string;
  database: string | null;
  target_object: string;
  file_path: string;
  format: ImportFormat;
  csv_delimiter: string | null;
  csv_has_header: boolean | null;
  mappings: ImportColumnMapping[];
  batch_size: number | null;
  error_policy: ImportErrorPolicy;
  confirmed_destructive_hash: string | null;
}

export interface ImportProgressEvent {
  import_id: string;
  rows_processed: number;
  rows_inserted: number;
  rows_skipped: number;
  bytes_read: number;
  total_bytes: number;
  done: boolean;
  cancelled: boolean;
}

export interface ImportLineError {
  line_number: number;
  message: string;
}

export interface ImportSummary {
  import_id: string;
  rows_processed: number;
  rows_inserted: number;
  rows_skipped: number;
  duration_ms: number;
  rolled_back: boolean;
  errors: ImportLineError[];
  truncated_errors: number;
}

export type ErCardinality = "one_to_one" | "one_to_many" | "many_to_one";

export interface ErRelationship {
  id: string;
  constraint_name: string;
  from_table: string;
  from_columns: string[];
  to_table: string;
  to_columns: string[];
  cardinality: ErCardinality;
  on_delete: string | null;
  on_update: string | null;
}

export interface SchemaGraph {
  engine: EngineKind;
  schema_name: string;
  tables: TableStructure[];
  relationships: ErRelationship[];
}

export interface SchemaDiffTarget {
  connection_id: string;
  schema_name: string | null;
}

export interface SchemaDiffRequest {
  source: SchemaDiffTarget;
  target: SchemaDiffTarget;
  dialect: EngineKind | null;
}

export type DiffStatus = "added" | "removed" | "modified" | "unchanged";

export interface ColumnDiff {
  name: string;
  status: DiffStatus;
  source: ColumnMeta | null;
  target: ColumnMeta | null;
  changes: string[];
}

export interface IndexDiff {
  name: string;
  status: DiffStatus;
  source: IndexMeta | null;
  target: IndexMeta | null;
  changes: string[];
}

export interface ForeignKeyDiff {
  name: string;
  status: DiffStatus;
  source: ForeignKeyMeta | null;
  target: ForeignKeyMeta | null;
  changes: string[];
}

export interface TableDiff {
  table_name: string;
  status: DiffStatus;
  columns: ColumnDiff[];
  indexes: IndexDiff[];
  foreign_keys: ForeignKeyDiff[];
  preview_ddl: string[];
  has_destructive_changes: boolean;
}

export interface SchemaDiffSummary {
  tables_added: number;
  tables_removed: number;
  tables_modified: number;
  tables_unchanged: number;
  columns_changed: number;
  indexes_changed: number;
  foreign_keys_changed: number;
}

export interface SchemaDiffResult {
  source_engine: EngineKind;
  target_engine: EngineKind;
  source_schema: string;
  target_schema: string;
  dialect: EngineKind;
  summary: SchemaDiffSummary;
  tables: TableDiff[];
  preview_ddl: string;
  warnings: string[];
}

export type DumpContentMode = "schema_and_data" | "schema_only" | "data_only";

export interface DumpRequest {
  dump_id: string | null;
  connection_id: string;
  schema_name: string | null;
  tables: string[];
  content_mode: DumpContentMode;
  include_drop: boolean;
  wrap_transaction: boolean;
  compress_gzip: boolean;
  batch_size: number | null;
  output_path: string;
}

export interface DumpProgressEvent {
  dump_id: string;
  tables_done: number;
  total_tables: number;
  current_table: string | null;
  rows_written: number;
  bytes_written: number;
  done: boolean;
  cancelled: boolean;
}

export interface DumpSummary {
  dump_id: string;
  output_path: string;
  tables_dumped: number;
  rows_written: number;
  bytes_written: number;
  compressed: boolean;
  duration_ms: number;
}

export type DumpKind = "sql" | "mongo_archive";

export interface DumpInspectRequest {
  file_path: string;
  max_preview_statements: number | null;
}

export interface DumpInspectResponse {
  file_path: string;
  file_size_bytes: number;
  is_gzip: boolean;
  detected_kind: DumpKind;
  statement_count_estimate: number;
  has_destructive_statements: boolean;
  destructive_keywords: string[];
  preview_statements: SqlPreviewStatement[];
  warnings: string[];
}

export interface RestoreDumpRequest {
  restore_id: string | null;
  connection_id: string;
  database: string | null;
  file_path: string;
  error_policy: ImportErrorPolicy;
  confirmed_destructive_hash: string | null;
}

export interface RestoreProgressEvent {
  restore_id: string;
  statements_executed: number;
  statements_failed: number;
  bytes_read: number;
  total_bytes: number;
  done: boolean;
  cancelled: boolean;
}

export interface RestoreSummary {
  restore_id: string;
  statements_executed: number;
  statements_failed: number;
  duration_ms: number;
  rolled_back: boolean;
  errors: ImportLineError[];
  truncated_errors: number;
}

export type BuiltInDecoderKind =
  | "none"
  | "base64_utf8"
  | "base64_json"
  | "base64_hex";

export interface CustomDecoderScript {
  id: string;
  name: string;
  language: "ts" | "js";
  code: string;
  created_at: string;
  updated_at: string;
}

export type ColumnDecoderAssignment =
  | { kind: BuiltInDecoderKind }
  | { kind: "script"; scriptId: string };

export type MonitorHealthStatus = "online" | "degraded" | "offline";

export type MonitorTerminateMode = "cancel" | "terminate";

export interface MonitorSnapshotRequest {
  connection_id: string;
  excluded_databases: string[];
}

export interface MonitorConnectionsSummary {
  active: number;
  total: number;
  max: number | null;
  idle: number | null;
  waiting: number | null;
}

export interface MonitorMemoryMetrics {
  used_bytes: number | null;
  max_bytes: number | null;
  rss_bytes: number | null;
  cache_hit_ratio: number | null;
  fragmentation_ratio: number | null;
  evicted_keys: number | null;
  label: string | null;
}

export interface MonitorThroughputMetrics {
  total_commands_or_queries: number | null;
  instantaneous_ops_per_sec: number | null;
  commits: number | null;
  rollbacks: number | null;
  slow_queries: number | null;
  deadlocks: number | null;
  bytes_in: number | null;
  bytes_out: number | null;
}

export interface MonitorReplicationInfo {
  role: string;
  replica_count: number | null;
  lag_seconds: number | null;
  details: string | null;
}

export interface MonitorDatabaseMetric {
  name: string;
  size_bytes: number | null;
  active_connections: number | null;
  object_count: number | null;
  extra: string | null;
}

export interface MonitorActivityEntry {
  id: string;
  user: string | null;
  database: string | null;
  client_addr: string | null;
  state: string;
  duration_ms: number | null;
  wait_event: string | null;
  command: string;
  cancellable: boolean;
  terminable: boolean;
}

export interface MonitorLockEntry {
  blocked_pid: string;
  blocking_pid: string | null;
  database: string | null;
  relation: string | null;
  mode: string;
  wait_duration_ms: number | null;
}

export interface MonitorSnapshot {
  connection_id: string;
  engine: EngineKind;
  collected_at: string;
  status: MonitorHealthStatus;
  latency_ms: number;
  server_version: string;
  uptime_seconds: number | null;
  tls_active: boolean;
  ssh_tunnel_active: boolean;
  connections: MonitorConnectionsSummary;
  memory: MonitorMemoryMetrics;
  throughput: MonitorThroughputMetrics;
  replication: MonitorReplicationInfo | null;
  available_databases: string[];
  excluded_databases: string[];
  databases: MonitorDatabaseMetric[];
  activities: MonitorActivityEntry[];
  locks: MonitorLockEntry[];
  warnings: string[];
}

export interface MonitorTerminateRequest {
  connection_id: string;
  activity_id: string;
  mode: MonitorTerminateMode;
  confirmed_destructive_hash: string | null;
}

export interface MonitorTerminateResponse {
  connection_id: string;
  activity_id: string;
  mode: MonitorTerminateMode;
  succeeded: boolean;
  message: string;
}

export interface ConnectionHealthProbe {
  connection_id: string;
  engine: EngineKind;
  status: MonitorHealthStatus;
  latency_ms: number | null;
  server_version: string | null;
  error: string | null;
  checked_at: string;
}
