import {
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { getRedisCompletionsAt } from "@/components/editor";
import {
  formatRedisTtlLabel,
  RedisInspector,
} from "@/components/results";
import {
  buildRedisPrefixTree,
  RedisKeyTree,
} from "@/components/sidebar/RedisKeyTree";
import { StagingDrawer } from "@/components/staging";
import { __resetMockBackend, redisInspectKey, saveConnection } from "@/lib/tauri";
import {
  useStagingStore,
  useTabsStore,
  useToastStore,
  useWorkspaceStore,
} from "@/stores";
import type { ConnectionProfile, RedisKeyInspection } from "@/types";

const REDIS_DEV_CONN: ConnectionProfile = {
  id: "conn-rd-dev",
  workspace_id: "ws-default",
  folder_id: null,
  name: "dev-redis",
  engine: "redis",
  environment: "dev",
  host: "127.0.0.1",
  port: 6379,
  database_name: "0",
  username: null,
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
  secret_ref: null,
  options: { delimiter: ":" },
  sort_order: 0,
  created_at: "",
  updated_at: "",
};

describe("Redis UX (T018)", () => {
  beforeEach(async () => {
    __resetMockBackend();
    await saveConnection({ profile: REDIS_DEV_CONN });
    useTabsStore.getState().resetTabs();
    useStagingStore.getState().resetStaging();
    useToastStore.getState().clearToasts();
    useWorkspaceStore.setState({ connections: [REDIS_DEV_CONN] });
  });

  it("groups flat SCAN keys into a deterministic hierarchical prefix tree", () => {
    const tree = buildRedisPrefixTree(
      [
        { key: "user:1001:profile", key_type: "hash", ttl_ms: -1 },
        { key: "user:1001:session", key_type: "string", ttl_ms: 120000 },
        { key: "user:1002:profile", key_type: "hash", ttl_ms: -1 },
        { key: "healthcheck", key_type: "string", ttl_ms: 5000 },
      ],
      ":",
    );

    expect(tree).toHaveLength(2);
    expect(tree[0]).toMatchObject({
      name: "user",
      fullPath: "user",
      isLeaf: false,
      keyCount: 3,
    });
    expect(tree[0]?.children).toHaveLength(2);
    expect(tree[0]?.children[0]).toMatchObject({
      name: "1001",
      fullPath: "user:1001",
      keyCount: 2,
    });
    expect(tree[1]).toMatchObject({
      name: "healthcheck",
      fullPath: "healthcheck",
      isLeaf: true,
    });
  });

  it("supports SCAN cursor pagination, DB switching, and opening redis_key tabs in RedisKeyTree", async () => {
    render(<RedisKeyTree connection={REDIS_DEV_CONN} scanBatchSize={3} />);

    await waitFor(() => {
      expect(screen.getByText("3 scanned")).toBeInTheDocument();
    });

    const loadMoreBtn = screen.getByRole("button", { name: "Load More (SCAN)" });
    fireEvent.click(loadMoreBtn);

    await waitFor(() => {
      expect(screen.getByText("6 scanned")).toBeInTheDocument();
    });

    // Switch to db1 containing cache:home
    const dbSelect = screen.getByLabelText("Redis logical database");
    fireEvent.change(dbSelect, { target: { value: "1" } });

    await waitFor(() => {
      expect(screen.getByText("1 scanned")).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole("button", { name: /cache/i }));
    const leafBtn = await screen.findByRole("button", { name: /home/i });
    fireEvent.click(leafBtn);

    const activeTab = useTabsStore
      .getState()
      .tabs.find((t) => t.id === useTabsStore.getState().activeTabId);
    expect(activeTab?.kind).toBe("redis_key");
    expect(activeTab?.redisDb).toBe(1);
    expect(activeTab?.redisKey).toBe("cache:home");
  });

  it("formats TTL labels and renders/stages edits across all 6 Redis data types", async () => {
    expect(formatRedisTtlLabel(-1)).toBe("No expiry");
    expect(formatRedisTtlLabel(3540000)).toBe("3540s");

    const staged: Array<{ command: string; args: string[]; db?: number }> = [];
    const inspectAllTypes = [
      "user:1001:session",
      "user:1001:profile",
      "queue:emails",
      "tags:featured",
      "leaderboard:daily",
      "events:audit",
    ];

    const inspections: RedisKeyInspection[] = [];
    for (const key of inspectAllTypes) {
      inspections.push(await redisInspectKey(REDIS_DEV_CONN.id, 0, key));
    }

    // 1. STRING (Text / Pretty JSON / Hex + Stage SET + EXPIRE + PERSIST)
    const { rerender } = render(
      <RedisInspector
        tabId="t-str"
        inspection={inspections[0]!}
        onRefresh={vi.fn()}
        onOpenStaging={vi.fn()}
        onStageCommand={(op) => staged.push(op)}
      />,
    );
    expect(screen.getByTestId("redis-ttl-badge")).toHaveTextContent("3540s");
    fireEvent.click(screen.getByRole("button", { name: "Hex" }));
    expect(screen.getByTestId("redis-string-hex")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Text" }));
    fireEvent.change(screen.getByLabelText(/String Value/i), {
      target: { value: "updated-session" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Stage SET" }));
    fireEvent.click(screen.getByRole("button", { name: "Stage PERSIST" }));
    fireEvent.change(screen.getByLabelText("TTL in seconds"), {
      target: { value: "120" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Stage EXPIRE" }));
    expect(staged.map((s) => s.command)).toEqual(["SET", "PERSIST", "EXPIRE"]);

    // 2. HASH
    rerender(
      <RedisInspector
        tabId="t-hash"
        inspection={inspections[1]!}
        onRefresh={vi.fn()}
        onOpenStaging={vi.fn()}
        onStageCommand={(op) => staged.push(op)}
      />,
    );
    expect(screen.getByTestId("redis-ttl-badge")).toHaveTextContent("No expiry");
    expect(screen.getByText("alice@riftdb.dev")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Stage HDEL email" }));

    // 3. LIST
    rerender(
      <RedisInspector
        tabId="t-list"
        inspection={inspections[2]!}
        onRefresh={vi.fn()}
        onOpenStaging={vi.fn()}
        onStageCommand={(op) => staged.push(op)}
      />,
    );
    expect(screen.getByText("welcome:1001")).toBeInTheDocument();

    // 4. SET
    rerender(
      <RedisInspector
        tabId="t-set"
        inspection={inspections[3]!}
        onRefresh={vi.fn()}
        onOpenStaging={vi.fn()}
        onStageCommand={(op) => staged.push(op)}
      />,
    );
    expect(screen.getByText("postgres")).toBeInTheDocument();

    // 5. ZSET
    rerender(
      <RedisInspector
        tabId="t-zset"
        inspection={inspections[4]!}
        onRefresh={vi.fn()}
        onOpenStaging={vi.fn()}
        onStageCommand={(op) => staged.push(op)}
      />,
    );
    expect(screen.getByText("1380.5")).toBeInTheDocument();

    // 6. STREAM + Read-Only check
    rerender(
      <RedisInspector
        tabId="t-stream"
        inspection={inspections[5]!}
        readOnly
        onRefresh={vi.fn()}
        onOpenStaging={vi.fn()}
        onStageCommand={(op) => staged.push(op)}
      />,
    );
    expect(screen.getByText("1734200000000-0")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Delete Key" })).toBeDisabled();
  });

  it("autocompletes Redis console commands and flags", () => {
    const cmdRes = getRedisCompletionsAt("HS", 2);
    expect(cmdRes?.options.some((o) => o.label === "HSET")).toBe(true);
    expect(cmdRes?.options.some((o) => o.label === "HSCAN")).toBe(true);

    const flagRes = getRedisCompletionsAt("SCAN 0 MAT", 10);
    expect(flagRes?.options.some((o) => o.label === "MATCH")).toBe(true);
  });

  it("previews staged Redis commands in StagingDrawer without SQL BEGIN/COMMIT", async () => {
    const tabId = "redis-stage-tab";
    useStagingStore.getState().stageRedisCommand(tabId, {
      command: "HSET",
      args: ["user:1001:profile", "plan", "scale"],
      db: 0,
    });
    useStagingStore.getState().stageRedisCommand(tabId, {
      command: "EXPIRE",
      args: ["user:1001:profile", "3600"],
      db: 0,
    });

    const onApplied = vi.fn();
    render(
      <StagingDrawer
        tabId={tabId}
        connectionId={REDIS_DEV_CONN.id}
        engine="redis"
        environment="dev"
        readOnly={false}
        onClose={vi.fn()}
        onApplied={onApplied}
      />,
    );

    expect(screen.getByText("Redis Command Preview")).toBeInTheDocument();
    await waitFor(() => {
      const preview = screen.getByTestId("staging-sql-preview");
      expect(preview).toHaveTextContent(
        "SELECT 0 && HSET user:1001:profile plan scale",
      );
      expect(preview).not.toHaveTextContent("BEGIN;");
    });

    fireEvent.click(screen.getByRole("button", { name: /Apply 2 Changes/i }));
    await waitFor(() => {
      expect(onApplied).toHaveBeenCalledTimes(1);
    });

    const updated = await redisInspectKey(
      REDIS_DEV_CONN.id,
      0,
      "user:1001:profile",
    );
    expect(updated.ttl_ms).toBe(3600000);
    if (updated.value.kind === "hash") {
      expect(
        updated.value.value.entries.find((e) => e.field === "plan")?.value,
      ).toBe("scale");
    } else {
      throw new Error("expected hash key value");
    }
  });
});
