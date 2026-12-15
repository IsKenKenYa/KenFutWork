import {
  createDefaultDatabasePolicy,
  type DatabaseConnectionSummary,
  type DatabaseQueryExecuteResponse,
} from "@kenfutwork/shared";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ConnectionFormDialog } from "@/components/database/ConnectionFormDialog";
import { DatabaseWorkbench } from "@/components/database/DatabaseWorkbench";
import { DataGridPanel } from "@/components/database/DataGridPanel";
import { parseConnectionUri } from "@/components/database/database-api";
import {
  DATABASE_PLACEMENT_EVENT,
  useDatabaseWorkbenchStore,
} from "@/components/database/database-store";
import { PolicyEditorPanel } from "@/components/database/PolicyAndAuditPanel";
import { RedisBrowserPanel } from "@/components/database/RedisBrowserPanel";

function makeConnection(
  overrides: Partial<DatabaseConnectionSummary> = {},
): DatabaseConnectionSummary {
  const now = "2026-12-15T00:00:00.000Z";
  return {
    id: "11111111-1111-4111-8111-111111111111",
    name: "本地测试 PG",
    engine: "postgresql",
    environment: "development",
    host: "127.0.0.1",
    port: 5432,
    database: "app_db",
    schema: "public",
    username: "postgres",
    hasPassword: true,
    ssl: {
      enabled: false,
      rejectUnauthorized: false,
      hasCa: false,
      hasCert: false,
      hasKey: false,
    },
    ssh: {
      enabled: false,
      host: "",
      port: 22,
      username: "",
      authType: "password",
      hasPassword: false,
      hasPrivateKey: false,
      hasPassphrase: false,
    },
    options: {
      kingbaseMode: "auto",
      damengCaseSensitive: "auto",
      redisDb: 0,
      redisKeySeparator: ":",
      redisClusterNodes: [],
      driverMode: "native",
    },
    policy: createDefaultDatabasePolicy("production_readonly"),
    notes: "",
    lastTestedAt: null,
    lastServerVersion: null,
    lastDetectedMode: null,
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

function resetStore() {
  useDatabaseWorkbenchStore.setState({
    placement: "closed",
    preferredPlacement: "modal",
    connections: [],
    connectionsLoading: false,
    connectionsError: null,
    activeConnectionId: null,
    activeTab: "sql",
    selectedTable: null,
    schemaByConnection: {},
    sqlTabs: [
      {
        id: "sql-init",
        title: "查询 1",
        connectionId: null,
        sql: "",
        running: false,
        error: null,
        result: null,
      },
    ],
    activeSqlTabId: "sql-init",
  });
}

describe("parseConnectionUri", () => {
  it("解析 PostgreSQL / MySQL / Redis / 达梦 / 人大金仓 / Oracle 连接串", () => {
    const pg = parseConnectionUri(
      "postgresql://admin:s3cr%40et@db.local:5433/orders?sslmode=require",
    );
    expect(pg).toEqual({
      engine: "postgresql",
      host: "db.local",
      port: 5433,
      database: "orders",
      username: "admin",
      password: "s3cr@et",
      sslEnabled: true,
    });

    const mysql = parseConnectionUri("mysql://root:pass@127.0.0.1:3306/shop");
    expect(mysql?.engine).toBe("mysql");
    expect(mysql?.database).toBe("shop");

    const redis = parseConnectionUri("rediss://:pwd@redis.local:6380/3");
    expect(redis).toEqual({
      engine: "redis",
      host: "redis.local",
      port: 6380,
      database: "",
      username: "",
      password: "pwd",
      sslEnabled: true,
      redisDb: 3,
    });

    const dm = parseConnectionUri("jdbc:dm://10.0.0.8:5236/SYSDBA");
    expect(dm?.engine).toBe("dameng");
    expect(dm?.port).toBe(5236);

    const kb = parseConnectionUri("jdbc:kingbase8://10.0.0.9:54321/testdb");
    expect(kb?.engine).toBe("kingbase");
    expect(kb?.port).toBe(54321);
    expect(kb?.database).toBe("testdb");

    const ora = parseConnectionUri(
      "oracle://system:ora@10.0.0.10:1521/ORCLPDB1",
    );
    expect(ora?.engine).toBe("oracle");
    expect(ora?.oracleServiceName).toBe("ORCLPDB1");

    expect(parseConnectionUri("invalid-uri")).toBeNull();
  });
});

describe("DatabaseWorkbench 三态布局切换与状态保留 (DB-4)", () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    window.localStorage.clear();
    resetStore();
  });

  afterEach(() => {
    cleanup();
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  it("在弹窗 / 全屏 / 右侧面板（画布位）/ 占满右侧主区（类 Work）之间切换时 100% 保留 SQL 草稿与连接上下文", async () => {
    const conn = makeConnection();
    globalThis.fetch = vi.fn(async (input) => {
      const url = String(input);
      if (url.endsWith("/api/database/connections")) {
        return new Response(JSON.stringify({ connections: [conn] }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      if (url.includes("/schema")) {
        return new Response(
          JSON.stringify({
            engine: "postgresql",
            currentDatabase: "app_db",
            currentSchema: "public",
            databases: ["app_db"],
            schemas: ["public"],
            tables: [
              {
                schema: "public",
                name: "orders",
                kind: "table",
                estimatedRows: 42,
                comment: "订单表",
              },
            ],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (url.includes("/saved-queries")) {
        return new Response(JSON.stringify({ queries: [] }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      return new Response(JSON.stringify({}), { status: 200 });
    }) as typeof fetch;

    const placements: string[] = [];
    const listener = (e: Event) => {
      const detail = (e as CustomEvent<{ placement: string }>).detail;
      placements.push(detail.placement);
    };
    window.addEventListener(DATABASE_PLACEMENT_EVENT, listener);

    useDatabaseWorkbenchStore.getState().openFromSidebar();
    expect(useDatabaseWorkbenchStore.getState().placement).toBe("modal");

    useDatabaseWorkbenchStore.getState().updateSqlTab("sql-init", {
      sql: "SELECT id, amount FROM public.orders LIMIT 10;",
    });

    const { rerender } = render(<DatabaseWorkbench surfaceMode="modal" />);
    await waitFor(() => {
      expect(screen.getByText("orders")).toBeTruthy();
    });

    // 1. 弹窗 → 全屏弹窗
    fireEvent.click(screen.getByTestId("db-layout-modal"));
    expect(useDatabaseWorkbenchStore.getState().placement).toBe("modal-max");

    // 2. 全屏弹窗 → 右侧面板（画布位置）
    fireEvent.click(screen.getByTestId("db-layout-side-pane"));
    expect(useDatabaseWorkbenchStore.getState().placement).toBe("side-pane");
    expect(useDatabaseWorkbenchStore.getState().preferredPlacement).toBe(
      "side-pane",
    );

    rerender(<DatabaseWorkbench surfaceMode="side-pane" />);
    expect(useDatabaseWorkbenchStore.getState().sqlTabs[0]?.sql).toBe(
      "SELECT id, amount FROM public.orders LIMIT 10;",
    );

    // 3. 右侧面板 → 占满右侧主区（类 Work）
    fireEvent.click(screen.getByTestId("db-layout-main-full"));
    expect(useDatabaseWorkbenchStore.getState().placement).toBe("main-full");
    expect(useDatabaseWorkbenchStore.getState().preferredPlacement).toBe(
      "main-full",
    );

    rerender(<DatabaseWorkbench surfaceMode="main-full" />);
    expect(useDatabaseWorkbenchStore.getState().sqlTabs[0]?.sql).toBe(
      "SELECT id, amount FROM public.orders LIMIT 10;",
    );

    // 4. 壳层同步关闭不重复广播 placement 事件
    const countBeforeSync = placements.length;
    useDatabaseWorkbenchStore.getState().syncPlacementFromShell("closed");
    expect(useDatabaseWorkbenchStore.getState().placement).toBe("closed");
    expect(placements.length).toBe(countBeforeSync);

    window.removeEventListener(DATABASE_PLACEMENT_EVENT, listener);
  });
});

describe("PolicyEditorPanel 3 预设 + 9 细类 × 3 态 + DB-5/DB-6", () => {
  const originalFetch = globalThis.fetch;

  afterEach(() => {
    cleanup();
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  it("支持一键切换预设、单独调整细类为自定义、配置 DB-5 无人值守写入与 DB-6 敏感列脱敏并保存", async () => {
    const conn = makeConnection();
    const savedBodies: Record<string, unknown>[] = [];

    globalThis.fetch = vi.fn(async (_input, init) => {
      const parsed = JSON.parse(String(init?.body ?? "{}")) as Record<
        string,
        unknown
      >;
      savedBodies.push(parsed);
      return new Response(
        JSON.stringify({
          connection: { ...conn, policy: parsed },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }) as typeof fetch;

    const onUpdated = vi.fn();
    render(<PolicyEditorPanel connection={conn} onUpdated={onUpdated} />);

    // 切到「受控读写」预设
    fireEvent.click(screen.getByText("受控读写"));
    // 手动把 DATA_DELETE 改为 deny（自动切到 custom）
    fireEvent.click(screen.getByTestId("policy-DATA_DELETE-deny"));
    expect(screen.getByText("当前：自定义规则")).toBeTruthy();

    // 开启 DB-5 无人值守写入白名单
    fireEvent.click(
      screen.getByLabelText(/允许定时任务 \/ \/goal 无人值守写入白名单/u),
    );

    fireEvent.click(screen.getByText("保存策略"));

    await waitFor(() => {
      expect(onUpdated).toHaveBeenCalledTimes(1);
    });

    const savedBody = savedBodies.at(-1);
    expect(savedBody).toBeDefined();
    expect(savedBody?.preset).toBe("custom");
    expect(savedBody?.automationAllowWrite).toBe(true);
    expect(savedBody?.maskSensitiveColumns).toBe(true);
    expect((savedBody?.rules as Record<string, string>)?.DATA_WRITE_SAFE).toBe(
      "ask",
    );
    expect((savedBody?.rules as Record<string, string>)?.DATA_DELETE).toBe(
      "deny",
    );
  });
});

describe("ConnectionFormDialog URI 一键填表与测试连接", () => {
  const originalFetch = globalThis.fetch;

  afterEach(() => {
    cleanup();
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  it("粘贴连接串自动填充字段并调用测试连接展示版本信息", async () => {
    globalThis.fetch = vi.fn(async (input) => {
      if (String(input).endsWith("/api/database/connections/test")) {
        return new Response(
          JSON.stringify({
            ok: true,
            latencyMs: 12,
            serverVersion: "PostgreSQL 17.2",
            detectedMode: "pg",
            caseSensitive: true,
            charset: "UTF8",
            driverUsed: "pg",
            message: "连接成功",
            guidance: null,
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      return new Response(JSON.stringify({}), { status: 200 });
    }) as typeof fetch;

    render(
      <ConnectionFormDialog
        open
        editing={null}
        onClose={vi.fn()}
        onSaved={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByText("从连接串导入"));
    fireEvent.change(screen.getByLabelText(/粘贴连接串自动填表/u), {
      target: { value: "postgres://demo:pass@127.0.0.1:5432/demo_db" },
    });
    fireEvent.click(screen.getByText("解析填充"));

    expect(
      (screen.getByLabelText(/默认数据库/u) as HTMLInputElement).value,
    ).toBe("demo_db");

    fireEvent.click(screen.getByText("测试连接"));
    await waitFor(() => {
      expect(screen.getByText(/PostgreSQL 17\.2/u)).toBeTruthy();
    });
  });
});

describe("DataGridPanel 暂存编辑预览与事务提交", () => {
  const originalFetch = globalThis.fetch;

  afterEach(() => {
    cleanup();
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  it("支持新增行、预览待提交 SQL 并原子提交", async () => {
    const sampleTableResult: DatabaseQueryExecuteResponse = {
      executionId: "exec-1",
      columns: [
        { name: "id", dataType: "int4" },
        { name: "name", dataType: "text" },
      ],
      rows: [{ id: 1, name: "Alpha" }],
      rowCount: 1,
      totalCount: 1,
      affectedRows: null,
      truncated: false,
      truncatedReason: null,
      durationMs: 4,
      dryRun: false,
      dryRunRolledBack: false,
      classification: {
        category: "DATA_READ",
        riskLevel: "low",
        statementCount: 1,
        statements: [],
        warnings: [],
        failClosed: false,
      },
      warnings: [],
    };

    let commitCalls = 0;
    globalThis.fetch = vi.fn(async (input, init) => {
      const url = String(input);
      if (url.includes("/table-data")) {
        return new Response(JSON.stringify(sampleTableResult), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      if (url.includes("/staged-mutations")) {
        const body = JSON.parse(String(init?.body ?? "{}")) as {
          previewOnly?: boolean;
        };
        if (body.previewOnly) {
          return new Response(
            JSON.stringify({
              previewOnly: true,
              statements: [
                'INSERT INTO "public"."items" ("id", "name") VALUES (NULL, NULL)',
              ],
              affectedRows: 0,
              durationMs: 1,
            }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          );
        }
        commitCalls++;
        return new Response(
          JSON.stringify({
            previewOnly: false,
            statements: [
              'INSERT INTO "public"."items" ("id", "name") VALUES (NULL, NULL)',
            ],
            affectedRows: 1,
            durationMs: 3,
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      return new Response(JSON.stringify({}), { status: 200 });
    }) as typeof fetch;

    render(
      <DataGridPanel
        mode="table"
        connectionId="11111111-1111-4111-8111-111111111111"
        schema="public"
        table="items"
        tableColumns={[
          {
            name: "id",
            dataType: "int4",
            nullable: false,
            defaultValue: null,
            isPrimaryKey: true,
            comment: null,
          },
          {
            name: "name",
            dataType: "text",
            nullable: true,
            defaultValue: null,
            isPrimaryKey: false,
            comment: null,
          },
        ]}
      />,
    );

    await waitFor(() => {
      expect(screen.getByText("新增行")).toBeTruthy();
    });

    fireEvent.click(screen.getByText("新增行"));
    expect(screen.getByTestId("database-staged-bar")).toBeTruthy();

    fireEvent.click(screen.getByText("预览 SQL"));
    await waitFor(() => {
      expect(screen.getByText(/待提交事务 SQL 预览/u)).toBeTruthy();
    });

    fireEvent.click(screen.getByText("确认执行事务"));
    await waitFor(() => {
      expect(commitCalls).toBe(1);
    });
  });
});

describe("RedisBrowserPanel SCAN 浏览与 Key 查看", () => {
  const originalFetch = globalThis.fetch;

  afterEach(() => {
    cleanup();
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  it("自动通过非阻塞 SCAN 加载 Key 并在点击后读取详情", async () => {
    const redisConn = makeConnection({
      id: "22222222-2222-4222-8222-222222222222",
      name: "本地 Redis",
      engine: "redis",
      port: 6379,
      database: "",
      username: "",
    });

    globalThis.fetch = vi.fn(async (input) => {
      const url = String(input);
      if (url.includes("/redis/scan")) {
        return new Response(
          JSON.stringify({
            db: 0,
            dbSize: 2,
            cursor: "0",
            done: true,
            keys: [{ key: "health_check", type: "string", ttl: -1 }],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (url.includes("/redis/key")) {
        return new Response(
          JSON.stringify({
            db: 0,
            key: "health_check",
            type: "string",
            ttl: -1,
            size: 2,
            value: "ok",
            truncated: false,
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      return new Response(JSON.stringify({}), { status: 200 });
    }) as typeof fetch;

    render(<RedisBrowserPanel connection={redisConn} />);

    await waitFor(() => {
      expect(screen.getByText("health_check")).toBeTruthy();
    });

    fireEvent.click(screen.getByText("health_check"));
    await waitFor(() => {
      const textarea = screen.getByDisplayValue("ok");
      expect(textarea).toBeTruthy();
    });
  });
});
