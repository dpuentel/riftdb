import { beforeEach, describe, expect, it } from "vitest";
import {
  __resetMockBackend,
  cancelQuery,
  clearQueryHistory,
  createWorkspace,
  deleteConnection,
  deleteFolder,
  deleteSavedQuery,
  deleteWorkspace,
  enableEncryptedVault,
  executeQuery,
  getPreferences,
  getSecretStoreStatus,
  healthCheck,
  isTauriRuntime,
  listConnections,
  listFolders,
  listQueryHistory,
  listSavedQueries,
  listSchemaNodes,
  listWorkspaces,
  lockEncryptedVault,
  renameWorkspace,
  RiftIpcError,
  saveConnection,
  saveFolder,
  saveQuery,
  setPreference,
  testConnection,
  unlockEncryptedVault,
} from "./tauri";

describe("tauri centralized IPC bridge (offline fallback)", () => {
  beforeEach(() => {
    __resetMockBackend();
  });

  it("reports non-Tauri runtime in jsdom and serves healthCheck", async () => {
    expect(isTauriRuntime()).toBe(false);
    const health = await healthCheck();
    expect(health).toEqual({
      app_name: "RiftDB",
      version: "0.1.0",
      status: "ok",
    });
  });

  it("lists all 5 seeded engine connections and supports workspace/connection CRUD", async () => {
    const workspaces = await listWorkspaces();
    expect(workspaces).toHaveLength(1);
    const wsId = workspaces[0]!.id;

    const connections = await listConnections(wsId);
    expect(connections.map((c) => c.engine)).toEqual([
      "postgres",
      "mysql",
      "mariadb",
      "mongo",
      "redis",
    ]);

    const newWs = await createWorkspace("Staging Ops");
    expect(newWs.name).toBe("Staging Ops");

    const saved = await saveConnection({
      profile: {
        ...connections[0]!,
        id: "conn-new",
        workspace_id: newWs.id,
        name: "custom-pg",
        secret_ref: null,
      },
      password: "super-secret-password",
    });
    expect(saved.secret_ref).toBe("sec-conn-new");
    expect(await listConnections(newWs.id)).toHaveLength(1);

    await deleteConnection("conn-new");
    expect(await listConnections(newWs.id)).toHaveLength(0);
  });

  it("returns ServerInfo, SchemaNode tree, and lossless Int64/Decimal query results", async () => {
    const info = await testConnection("conn-pg-local");
    expect(info.engine).toBe("postgres");
    expect(info.server_version).toContain("PostgreSQL");

    const schemas = await listSchemaNodes("conn-pg-local", null);
    expect(schemas[0]?.kind).toBe("schema");

    const response = await executeQuery({
      connection_id: "conn-pg-local",
      database: "riftdb_dev",
      query: "SELECT id, amount, status FROM public.ledger;",
      max_rows: 500,
      query_id: null,
      confirmed_destructive_hash: null,
    });

    expect(response.results[0]?.rows[0]?.[0]).toEqual({
      kind: "int64",
      value: "9007199254740993",
    });
    expect(response.results[0]?.rows[0]?.[1]).toEqual({
      kind: "decimal",
      value: "12345678901234567890.000000123456",
    });

    const history = await listQueryHistory("ws-default");
    expect(history).toHaveLength(1);
    expect(await listSavedQueries("ws-default")).toHaveLength(1);
  });

  it("enforces read_only, destructive confirmation, and cancellation in fallback mode", async () => {
    await expect(
      executeQuery({
        connection_id: "conn-rd-prod",
        database: "0",
        query: "SET foo bar",
        max_rows: null,
        query_id: null,
        confirmed_destructive_hash: null,
      }),
    ).rejects.toMatchObject({
      payload: { code: "READ_ONLY_VIOLATION" },
    });

    let caught: unknown;
    try {
      await executeQuery({
        connection_id: "conn-ma-staging",
        database: "analytics_stg",
        query: "DROP TABLE ledger;",
        max_rows: null,
        query_id: null,
        confirmed_destructive_hash: null,
      });
    } catch (err) {
      caught = err;
    }

    expect(caught).toBeInstanceOf(RiftIpcError);
    const ipcErr = caught as RiftIpcError;
    expect(ipcErr.payload.code).toBe("DESTRUCTIVE_CONFIRMATION_REQUIRED");
    expect(ipcErr.payload.statement_hash).toBeTruthy();

    const confirmed = await executeQuery({
      connection_id: "conn-ma-staging",
      database: "analytics_stg",
      query: "DROP TABLE ledger;",
      max_rows: null,
      query_id: null,
      confirmed_destructive_hash: ipcErr.payload.statement_hash,
    });
    expect(confirmed.safety?.classification).toBe("destructive");

    await cancelQuery("q-cancel-1");
    await expect(
      executeQuery({
        connection_id: "conn-pg-local",
        database: "riftdb_dev",
        query: "SELECT 1;",
        max_rows: null,
        query_id: "q-cancel-1",
        confirmed_destructive_hash: null,
      }),
    ).rejects.toMatchObject({
      payload: { code: "QUERY_CANCELLED" },
    });
  });

  it("supports workspace rename/delete, folders, saved queries, history search/clear, and preferences", async () => {
    const ops = await createWorkspace("Ops");
    const renamed = await renameWorkspace(ops.id, "Platform Ops");
    expect(renamed.name).toBe("Platform Ops");

    const folder = await saveFolder({
      id: "",
      workspace_id: ops.id,
      parent_id: null,
      name: "Cluster A",
      sort_order: 0,
    });
    expect(await listFolders(ops.id)).toHaveLength(1);

    const baseConns = await listConnections("ws-default");
    await saveConnection({
      profile: {
        ...baseConns[0]!,
        id: "conn-ops-1",
        workspace_id: ops.id,
        folder_id: folder.id,
      },
    });
    await deleteFolder(folder.id);
    const afterFolderDelete = await listConnections(ops.id);
    expect(afterFolderDelete[0]?.folder_id).toBeNull();

    const saved = await saveQuery({
      id: "",
      workspace_id: "ws-default",
      connection_id: "conn-pg-local",
      folder_name: null,
      title: "Health Check",
      engine: "postgres",
      body: "SELECT 1;",
      created_at: "",
      updated_at: "",
    });
    expect(await listSavedQueries("ws-default")).toHaveLength(2);
    await deleteSavedQuery(saved.id);
    expect(await listSavedQueries("ws-default")).toHaveLength(1);

    await executeQuery({
      connection_id: "conn-pg-local",
      database: "riftdb_dev",
      query: "SELECT * FROM invoices;",
      max_rows: null,
      query_id: null,
      confirmed_destructive_hash: null,
    });
    await executeQuery({
      connection_id: "conn-pg-local",
      database: "riftdb_dev",
      query: "SELECT * FROM users;",
      max_rows: null,
      query_id: null,
      confirmed_destructive_hash: null,
    });

    const filteredHistory = await listQueryHistory("ws-default", "invoices");
    expect(filteredHistory).toHaveLength(1);
    await clearQueryHistory("ws-default");
    expect(await listQueryHistory("ws-default")).toHaveLength(0);

    await setPreference("theme", "light");
    expect(await getPreferences()).toEqual({ theme: "light" });

    await deleteWorkspace(ops.id);
    await expect(deleteWorkspace("ws-default")).rejects.toMatchObject({
      payload: { code: "VALIDATION_ERROR" },
    });
  });

  it("manages encrypted fallback vault status, lock, and unlock", async () => {
    expect(await getSecretStoreStatus()).toEqual({
      backend: "os_keychain",
      vault_exists: false,
      vault_unlocked: false,
    });

    await expect(enableEncryptedVault("short")).rejects.toMatchObject({
      payload: { code: "VALIDATION_ERROR" },
    });

    const enabled = await enableEncryptedVault("correct-horse-staple");
    expect(enabled).toEqual({
      backend: "encrypted_vault",
      vault_exists: true,
      vault_unlocked: true,
    });

    const locked = await lockEncryptedVault();
    expect(locked.vault_unlocked).toBe(false);

    await expect(unlockEncryptedVault("wrong-passphrase")).rejects.toMatchObject({
      payload: { code: "AUTHENTICATION_FAILED" },
    });

    const unlocked = await unlockEncryptedVault("correct-horse-staple");
    expect(unlocked.vault_unlocked).toBe(true);
  });
});
