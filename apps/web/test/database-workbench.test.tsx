import "@testing-library/jest-dom/vitest";
import {
  createDefaultDatabasePolicy,
  type DatabaseConnectionSummary,
  type DatabaseQueryExecuteResponse,
} from "@kenfutwork/shared";
import { COMPONENT_THEMES, ThemeComponentsContext } from "@kenfutwork/ui";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ConnectionFormDialog } from "@/components/database/ConnectionFormDialog";
import { DatabaseActionDialog } from "@/components/database/DatabaseActionDialog";
import { DatabaseWorkbench } from "@/components/database/DatabaseWorkbench";
import { DataGridPanel } from "@/components/database/DataGridPanel";
import { parseConnectionUri } from "@/components/database/database-api";
import {
  DATABASE_PLACEMENT_EVENT,
  useDatabaseWorkbenchStore,
} from "@/components/database/database-store";
import {
  AuditLogPanel,
  DriverManagerPanel,
  PolicyEditorPanel,
} from "@/components/database/PolicyAndAuditPanel";
import { RedisBrowserPanel } from "@/components/database/RedisBrowserPanel";
import { TableStructureDesigner } from "@/components/database/TableStructureDesigner";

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
    selectedObject: null,
    objectEditSeq: 0,
    objectEditMode: false,
    schemaByConnection: {},
    expandedTreeKeys: [],
    schemaOverviewCache: {},
    tableDetailCache: {},
    objectsCache: {},
    redisDbByConnection: {},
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
    // 展开细项权限并将 DATA_DELETE 改为 deny（自动切到 custom）
    fireEvent.click(screen.getByTestId("policy-toggle-rules"));
    fireEvent.click(screen.getByTestId("policy-DATA_DELETE-deny"));
    expect(screen.getByText("自定义")).toBeTruthy();

    // 开启无人值守写入开关
    fireEvent.click(screen.getByRole("switch", { name: "定时任务允许写入" }));

    fireEvent.click(screen.getByRole("button", { name: "保存" }));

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

  async function glassInputs() {
    const pack = COMPONENT_THEMES.find((item) => item.id === "liquid-glass");
    const Input = (await pack?.load())?.Input;
    if (!Input) throw new Error("未登记液态玻璃输入框");
    return { Input };
  }

  it("单独更换输入框后保留连接字段、类型和连接串操作", async () => {
    const dialog = (
      <ConnectionFormDialog
        open
        editing={null}
        onClose={() => {}}
        onSaved={() => {}}
      />
    );
    const view = render(
      <ThemeComponentsContext value={{}}>{dialog}</ThemeComponentsContext>,
    );
    const name = () => screen.getByLabelText(/连接名称/);
    const port = () => screen.getByRole("spinbutton", { name: /端口/ });
    const password = () => screen.getByLabelText("密码");
    fireEvent.change(name(), { target: { value: "本机项目" } });
    view.rerender(
      <ThemeComponentsContext value={await glassInputs()}>
        {dialog}
      </ThemeComponentsContext>,
    );
    expect(name()).toHaveValue("本机项目");
    for (const input of [name(), port(), password()]) {
      expect(input.parentElement).toHaveAttribute("data-glass-host");
    }
    expect(password()).toHaveAttribute("type", "password");
    fireEvent.click(screen.getByText("从连接串导入"));
    const uri = screen.getByLabelText(/粘贴连接串自动填表/);
    expect(uri.parentElement).toHaveAttribute("data-glass-host");
    fireEvent.change(uri, {
      target: { value: "postgres://demo@127.0.0.1:5433/example" },
    });
    fireEvent.keyDown(uri, { key: "Enter" });
    expect(port()).toHaveValue(5433);
    fireEvent.change(password(), { target: { value: "example" } });
    view.rerender(
      <ThemeComponentsContext value={{}}>{dialog}</ThemeComponentsContext>,
    );
    expect(port().parentElement).not.toHaveAttribute("data-glass-host");
    expect(port()).toHaveValue(5433);
    expect(password()).toHaveValue("example");
  });

  it("确认输入框使用所选主题并仅提交匹配的内容", async () => {
    const submitted: string[] = [];
    render(
      <ThemeComponentsContext value={await glassInputs()}>
        <DatabaseActionDialog
          open
          mode="prompt"
          title="确认连接名称"
          requiredMatch="本机项目"
          onCancel={() => {}}
          onConfirm={(value) => {
            submitted.push(value);
          }}
        />
      </ThemeComponentsContext>,
    );
    const field = screen.getByRole("textbox", { name: "确认连接名称" });
    expect(field.parentElement).toHaveAttribute("data-glass-host");
    expect(field).toHaveFocus();
    fireEvent.keyDown(field, { key: "Enter" });
    expect(submitted).toEqual([]);
    fireEvent.change(field, { target: { value: "本机项目" } });
    fireEvent.keyDown(field, { key: "Enter" });
    await waitFor(() => expect(submitted).toEqual(["本机项目"]));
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
      expect(screen.getByText(/预览 SQL（1 条）/u)).toBeTruthy();
    });

    fireEvent.click(screen.getByText("确认提交"));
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

describe("SQL 草稿持久化、查询取消与应用内弹窗", () => {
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

  it("更新 SQL 草稿时仅持久化标签与文本到 localStorage，不写入结果集或报错", () => {
    useDatabaseWorkbenchStore.getState().updateSqlTab("sql-init", {
      sql: "SELECT now();",
      title: "时间检查",
      error: "临时报错不应落盘",
    });
    const raw = window.localStorage.getItem("kenfutwork.database.sqlTabs.v1");
    expect(raw).not.toBeNull();
    const parsed = JSON.parse(raw ?? "{}") as {
      tabs: Array<Record<string, unknown>>;
      activeId: string;
    };
    expect(parsed.activeId).toBe("sql-init");
    expect(parsed.tabs).toHaveLength(1);
    expect(parsed.tabs[0]?.sql).toBe("SELECT now();");
    expect(parsed.tabs[0]?.title).toBe("时间检查");
    expect("error" in (parsed.tabs[0] ?? {})).toBe(false);
    expect("result" in (parsed.tabs[0] ?? {})).toBe(false);
  });

  it("执行中点击停止会中止 AbortSignal 并提示已取消，收藏与删库使用应用内弹窗而非 window.prompt", async () => {
    const conn = makeConnection();
    const promptSpy = vi.spyOn(window, "prompt").mockImplementation(() => {
      throw new Error("不应调用原生 window.prompt");
    });
    const capturedSignals: AbortSignal[] = [];
    const savedNames: string[] = [];

    globalThis.fetch = vi.fn(async (input, init) => {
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
            tables: [],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (url.includes("/saved-queries") && init?.method === "POST") {
        const body = JSON.parse(String(init.body ?? "{}")) as {
          name: string;
          sql: string;
        };
        savedNames.push(body.name);
        return new Response(
          JSON.stringify({
            id: "33333333-3333-4333-8333-333333333333",
            connectionId: conn.id,
            name: body.name,
            sql: body.sql,
            createdAt: "2026-12-16T00:00:00.000Z",
            updatedAt: "2026-12-16T00:00:00.000Z",
          }),
          { status: 201, headers: { "Content-Type": "application/json" } },
        );
      }
      if (url.includes("/saved-queries")) {
        return new Response(JSON.stringify({ queries: [] }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      if (url.includes("/query")) {
        const sig = init?.signal ?? undefined;
        if (sig) capturedSignals.push(sig);
        return new Promise<Response>((_resolve, reject) => {
          sig?.addEventListener("abort", () => {
            const err = new Error("Aborted");
            err.name = "AbortError";
            reject(err);
          });
        });
      }
      return new Response(JSON.stringify({}), { status: 200 });
    }) as typeof fetch;

    useDatabaseWorkbenchStore
      .getState()
      .updateSqlTab("sql-init", { sql: "SELECT pg_sleep(10);" });
    render(<DatabaseWorkbench surfaceMode="modal" />);

    await waitFor(() => {
      expect(screen.getByTestId("db-run-sql-btn")).toBeTruthy();
    });

    // 运行慢查询并点击「停止」
    fireEvent.click(screen.getByTestId("db-run-sql-btn"));
    await waitFor(() => {
      expect(screen.getByTestId("db-cancel-sql-btn")).toBeTruthy();
    });
    fireEvent.click(screen.getByTestId("db-cancel-sql-btn"));
    await waitFor(() => {
      expect(screen.getByText("已取消执行")).toBeTruthy();
    });
    expect(capturedSignals.at(-1)?.aborted).toBe(true);

    // 点击收藏：走应用内弹窗而非 window.prompt，且经 Portal 挂载到 document.body 避免被侧栏遮挡
    fireEvent.click(screen.getByTitle("收藏当前 SQL"));
    const dialog = screen.getByTestId("database-action-dialog");
    expect(dialog.parentElement).toBe(document.body);
    fireEvent.change(screen.getByRole("textbox", { name: "收藏常用查询" }), {
      target: { value: "慢查询样本" },
    });
    fireEvent.click(screen.getByText("保存"));
    await waitFor(() => {
      expect(savedNames.at(-1)).toBe("慢查询样本");
    });
    expect(promptSpy).not.toHaveBeenCalled();
  });

  it("AuditLogPanel 使用中文操作分类与中文状态标签展示审计记录", async () => {
    globalThis.fetch = vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            entries: [
              {
                id: "44444444-4444-4444-8444-444444444444",
                connectionId: "11111111-1111-4111-8111-111111111111",
                connectionName: "本机内嵌 PG17",
                engine: "postgresql",
                environment: "development",
                actorKind: "human",
                sessionId: null,
                taskId: null,
                toolCallId: null,
                category: "DATA_READ",
                policyDecision: "allow",
                statementText: "SELECT 1;",
                affectedRows: 1,
                durationMs: 6,
                status: "succeeded",
                errorMessage: null,
                createdAt: "2026-12-16T01:00:00.000Z",
              },
              {
                id: "55555555-5555-4555-8555-555555555555",
                connectionId: "11111111-1111-4111-8111-111111111111",
                connectionName: "本机内嵌 PG17",
                engine: "postgresql",
                environment: "development",
                actorKind: "agent",
                sessionId: null,
                taskId: null,
                toolCallId: null,
                category: "DATA_DELETE",
                policyDecision: "allow",
                statementText: "DELETE FROM demo WHERE id = 1;",
                affectedRows: null,
                durationMs: 8,
                status: "dry_run",
                errorMessage: null,
                createdAt: "2026-12-16T01:01:00.000Z",
              },
              {
                id: "66666666-6666-4666-8666-666666666666",
                connectionId: "11111111-1111-4111-8111-111111111111",
                connectionName: "本机内嵌 PG17",
                engine: "postgresql",
                environment: "development",
                actorKind: "human",
                sessionId: null,
                taskId: null,
                toolCallId: null,
                category: "DATA_READ",
                policyDecision: "allow",
                statementText: "SELECT pg_sleep(8) AS s;",
                affectedRows: null,
                durationMs: 289,
                status: "failed",
                errorMessage: "查询已被取消。",
                createdAt: "2026-12-16T01:02:00.000Z",
              },
            ],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        ),
    ) as typeof fetch;

    render(<AuditLogPanel connectionId={null} />);
    await waitFor(() => {
      expect(screen.getAllByText("数据只读").length).toBe(2);
      expect(screen.getByText("数据删除")).toBeTruthy();
      expect(screen.getByText("试跑")).toBeTruthy();
    });
    // 耗时与影响拆分为独立两列
    expect(screen.getByRole("columnheader", { name: "耗时" })).toBeTruthy();
    expect(screen.getByRole("columnheader", { name: "影响" })).toBeTruthy();
    expect(screen.getByText("6 ms")).toBeTruthy();
    expect(screen.getByText("1 行")).toBeTruthy();
    expect(screen.getAllByText("—").length).toBe(2);
    // 错误原因不直接换行堆在「语句」列里，而是收进「详情」弹窗（悬停 title 仍保留）
    expect(screen.queryByText("查询已被取消。")).toBeNull();
    const cancelledStmt = screen.getByText("SELECT pg_sleep(8) AS s;");
    expect(cancelledStmt.getAttribute("title")).toContain("查询已被取消。");

    // 点击「详情」弹出挂在 document.body 的审计详情弹窗
    const detailBtns = screen.getAllByRole("button", { name: "详情" });
    fireEvent.click(detailBtns[1]!);
    const dialog = screen.getByTestId("database-audit-detail-dialog");
    expect(dialog.parentElement).toBe(document.body);
    expect(dialog.textContent).toContain("DELETE FROM demo WHERE id = 1;");
    expect(dialog.textContent).toContain("试跑完成，事务已自动回滚");
    expect(dialog.textContent).toContain(
      "55555555-5555-4555-8555-555555555555",
    );
    // 底部没有关闭按钮，由右上角关闭按钮收起弹窗
    expect(within(dialog).queryByRole("button", { name: "关闭" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "关闭审计详情" }));
    expect(screen.queryByTestId("database-audit-detail-dialog")).toBeNull();

    // 失败记录点「详情」能看到完整错误原因
    fireEvent.click(detailBtns[2]!);
    expect(
      screen.getByTestId("database-audit-detail-dialog").textContent,
    ).toContain("查询已被取消。");
    fireEvent.click(screen.getByRole("button", { name: "关闭审计详情" }));
    expect(screen.queryByTestId("database-audit-detail-dialog")).toBeNull();
  });

  it("审计详情：成功失败都展示执行日志且不变色，两个「复制」分别复制语句与日志，底部没有关闭按钮", async () => {
    const statement = 'INSERT INTO public.__kfw_ai_size_tmp ("id") VALUES (1);';
    const blockedReason = "命中禁止访问的 Schema「pgmq」";
    const makeEntry = (
      id: string,
      status: "succeeded" | "failed" | "blocked",
      errorMessage: string | null,
    ) => ({
      id,
      connectionId: "11111111-1111-4111-8111-111111111111",
      connectionName: "本机内嵌 PG17",
      engine: "postgresql",
      environment: "development",
      actorKind: "agent",
      sessionId: null,
      taskId: null,
      toolCallId: null,
      category: "DATA_READ",
      policyDecision: "allow",
      statementText: statement,
      affectedRows: null,
      durationMs: 4,
      status,
      errorMessage,
      createdAt: "2026-12-16T01:00:00.000Z",
    });
    globalThis.fetch = vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            entries: [
              makeEntry(
                "44444444-4444-4444-8444-444444444444",
                "succeeded",
                null,
              ),
              makeEntry(
                "66666666-6666-4666-8666-666666666666",
                "failed",
                "查询已被取消。",
              ),
              makeEntry(
                "77777777-7777-4777-8777-777777777777",
                "blocked",
                blockedReason,
              ),
            ],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        ),
    ) as typeof fetch;
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText },
      configurable: true,
    });

    render(<AuditLogPanel connectionId={null} />);
    await waitFor(() => {
      expect(screen.getAllByRole("button", { name: "详情" })).toHaveLength(3);
    });
    const detailBtns = screen.getAllByRole("button", { name: "详情" });
    // 执行语句区与执行日志区共用同一套样式，仅最大高度不同
    const styleWithoutHeight = (el: HTMLElement) =>
      el.className.replace(/\s*max-h-\S+/, "");
    const expectedLogs = ["执行成功。", "查询已被取消。", blockedReason];

    for (const [index, expectedLog] of expectedLogs.entries()) {
      fireEvent.click(detailBtns[index]!);
      const dialog = screen.getByTestId("database-audit-detail-dialog");
      const logBlock = screen.getByTestId("database-audit-log");
      expect(logBlock.textContent).toBe(expectedLog);
      expect(styleWithoutHeight(logBlock)).toBe(
        styleWithoutHeight(screen.getByTestId("database-audit-sql")),
      );
      expect(logBlock.className).not.toContain("destructive");
      expect(within(dialog).queryByRole("button", { name: "关闭" })).toBeNull();
      expect(within(dialog).queryByText("复制日志")).toBeNull();
      fireEvent.click(screen.getByRole("button", { name: "关闭审计详情" }));
      expect(screen.queryByTestId("database-audit-detail-dialog")).toBeNull();
    }

    // 「执行语句」「执行日志」各有一个「复制」，分别复制各自区域的内容
    fireEvent.click(detailBtns[1]!);
    const dialog = screen.getByTestId("database-audit-detail-dialog");
    expect(
      within(dialog).getAllByRole("button", { name: "复制" }),
    ).toHaveLength(2);
    fireEvent.click(
      within(dialog).getAllByRole("button", { name: "复制" })[0]!,
    );
    expect(writeText).toHaveBeenLastCalledWith(statement);
    fireEvent.click(within(dialog).getByRole("button", { name: "复制" }));
    expect(writeText).toHaveBeenLastCalledWith("查询已被取消。");
    // 只有最近复制的一个显示「已复制」
    expect(
      within(dialog).getAllByRole("button", { name: "已复制" }),
    ).toHaveLength(1);
    expect(
      within(dialog).getAllByRole("button", { name: "复制" }),
    ).toHaveLength(1);
    Reflect.deleteProperty(navigator, "clipboard");
  });

  it("DriverManagerPanel 排除 JDBC 运行时计数、展示待绑定 JAR 状态并支持卸载/移除确认", async () => {
    const calls: Array<{ url: string; body?: string }> = [];
    let state = {
      driversDir: "C:\\secret-user\\drivers",
      builtins: [
        {
          id: "pg",
          name: "PostgreSQL / 人大金仓",
          packageName: "pg",
          version: "8.23.1",
          engines: "PostgreSQL、人大金仓（标准认证）",
        },
      ],
      drivers: [
        {
          id: "dameng",
          title: "达梦 DM8 驱动",
          installed: true,
          version: "1.0.52452" as string | null,
          path: "C:\\secret-user\\drivers\\dameng\\index.js" as string | null,
          installSource: "managed" as const,
          guidance: "已就绪，可直接连接达梦 DM8。",
        },
        {
          id: "kingbase-external",
          title: "人大金仓国密驱动",
          installed: true,
          version: "2.0.0" as string | null,
          path: "C:\\secret-user\\ext-kb" as string | null,
          installSource: "linked" as const,
          guidance: "已绑定本地驱动目录。",
        },
        {
          id: "jdbc-bridge",
          title: "JDBC 桥接",
          installed: true,
          version: "JDK 21.0.13.1" as string | null,
          path: "D:\\runtime\\jdk\\bin\\java.exe" as string | null,
          javaAvailable: true,
          guidance: "运行环境已就绪，绑定官方 JDBC JAR 后即可使用。",
        },
      ],
      jdbcJars: [
        {
          name: "kingbase8.jar",
          path: "C:\\secret-user\\jdbc\\kingbase8.jar",
          source: "registered" as const,
          exists: true,
        },
      ],
    };
    globalThis.fetch = vi.fn(async (input, init) => {
      const url = String(input);
      const bodyStr = init?.body ? String(init.body) : undefined;
      calls.push({ url, ...(bodyStr ? { body: bodyStr } : {}) });
      if (url.endsWith("/api/database/drivers")) {
        return new Response(JSON.stringify(state), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      if (url.endsWith("/api/database/drivers/jdbc-jars/remove")) {
        state = { ...state, jdbcJars: [] };
        return new Response(JSON.stringify(state), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      if (url.endsWith("/api/database/drivers/uninstall")) {
        const { id } = JSON.parse(bodyStr ?? "{}") as { id: string };
        state = {
          ...state,
          drivers: state.drivers.map((d) => {
            if (d.id !== id) return d;
            return { ...d, installed: false, version: null, path: null };
          }),
        };
        return new Response(JSON.stringify(state), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      if (url.endsWith("/api/database/drivers/open-dir")) {
        return new Response(
          JSON.stringify({ opened: true, path: "C:\\secret-user\\drivers" }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      return new Response(JSON.stringify({}), { status: 200 });
    }) as typeof fetch;

    const { container } = render(<DriverManagerPanel />);
    await waitFor(() => {
      expect(screen.getByText("已安装驱动")).toBeTruthy();
    });

    // 不暴露内部编号与裸绝对路径；JDBC 桥接（运行时）不出现在「已安装驱动」且不计入总数（1 内置 + 2 外置 + 1 JAR = 4）
    expect(container.textContent).not.toContain("DB-3");
    expect(container.textContent).not.toContain("C:\\secret-user");
    const installedSection = screen.getByText("已安装驱动").closest("section")!;
    expect(installedSection.textContent).toContain("4");
    expect(installedSection.textContent).not.toContain("JDBC 桥接");
    expect(installedSection.textContent).not.toContain("运行时");
    expect(screen.getByText("pg 8.23.1")).toBeTruthy();
    expect(screen.getByText("kingbase8.jar")).toBeTruthy();
    // 有可用 JAR 时显示「已就绪 · 1 个 JAR」与运行环境版本
    expect(screen.getByText("已就绪 · 1 个 JAR")).toBeTruthy();
    expect(screen.getByText("运行环境 JDK 21.0.13.1")).toBeTruthy();

    // 仅保留顶部 1 个打开驱动目录图标按钮，卡片内无重复「打开目录」
    expect(screen.queryByRole("button", { name: "打开目录" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "打开驱动目录" }));
    await waitFor(() => {
      expect(
        calls.some(
          (c) =>
            c.url.endsWith("/api/database/drivers/open-dir") &&
            c.body === '{"id":"root"}',
        ),
      ).toBe(true);
    });

    // 移除 JDBC JAR 需经确认弹窗，移除后 JDBC 桥接徽章变为「待绑定 JAR」
    fireEvent.click(screen.getByRole("button", { name: "移除 kingbase8.jar" }));
    const jarDialog = screen.getByTestId("database-action-dialog");
    expect(jarDialog.textContent).toContain("不会删除磁盘上的原始 JAR 文件");
    fireEvent.click(screen.getByRole("button", { name: "取消" }));
    expect(screen.queryByTestId("database-action-dialog")).toBeNull();
    expect(screen.getByText("kingbase8.jar")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "移除 kingbase8.jar" }));
    fireEvent.click(screen.getByRole("button", { name: "确认移除" }));
    await waitFor(() => {
      expect(screen.queryByText("kingbase8.jar")).toBeNull();
    });
    expect(screen.getByText("待绑定 JAR")).toBeTruthy();

    // 外部绑定的人大金仓国密驱动显示「移除」，确认后调用 /uninstall 且提示不删原文件
    fireEvent.click(
      screen.getByRole("button", { name: "移除 人大金仓国密驱动" }),
    );
    expect(screen.getByTestId("database-action-dialog").textContent).toContain(
      "不会删除磁盘上的原始驱动文件",
    );
    fireEvent.click(screen.getByRole("button", { name: "确认移除" }));
    await waitFor(() => {
      expect(
        calls.some(
          (c) =>
            c.url.endsWith("/api/database/drivers/uninstall") &&
            c.body === '{"id":"kingbase-external"}',
        ),
      ).toBe(true);
    });

    // 托管安装的达梦驱动显示「卸载」，确认后调用 /uninstall
    fireEvent.click(screen.getByRole("button", { name: "卸载 达梦 DM8 驱动" }));
    expect(screen.getByTestId("database-action-dialog").textContent).toContain(
      "删除应用驱动目录中已安装",
    );
    fireEvent.click(screen.getByRole("button", { name: "确认卸载" }));
    await waitFor(() => {
      expect(
        calls.some(
          (c) =>
            c.url.endsWith("/api/database/drivers/uninstall") &&
            c.body === '{"id":"dameng"}',
        ),
      ).toBe(true);
    });

    // 金仓留空时「绑定目录」禁用，填路径后启用；JDBC 留空显示「重新检测」
    const bindBtn = screen.getByRole("button", { name: "绑定目录" });
    expect((bindBtn as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(screen.getByLabelText("人大金仓国密驱动路径"), {
      target: { value: "D:\\kb-driver" },
    });
    expect((bindBtn as HTMLButtonElement).disabled).toBe(false);
    expect(screen.getByRole("button", { name: "重新检测" })).toBeTruthy();
  });

  it("DriverManagerPanel 未安装 JDK 时展示「如何启用」折叠说明", async () => {
    globalThis.fetch = vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            driversDir: "C:\\secret-user\\drivers",
            builtins: [],
            drivers: [
              {
                id: "jdbc-bridge",
                title: "JDBC 桥接",
                installed: false,
                version: "需安装 JDK",
                path: "D:\\runtime\\jdk\\bin\\java.exe",
                javaAvailable: true,
                guidance:
                  "仅用于国密认证或老版 Oracle 的 JAR 驱动，常规连接无需配置。",
              },
            ],
            jdbcJars: [],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        ),
    ) as typeof fetch;

    render(<DriverManagerPanel />);
    await waitFor(() => {
      expect(screen.getByText("需安装 JDK")).toBeTruthy();
    });
    expect(screen.queryByText(/JdbcBridgeRunner\.class/u)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "如何启用" }));
    expect(screen.getByText(/JdbcBridgeRunner\.class/u)).toBeTruthy();
  });
});

describe("统一多连接对象树、表结构设计器与数据编辑工具栏", () => {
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

  it("支持同时展开多个连接且各自缓存互不覆盖，未展开连接与扩展对象按需懒加载", async () => {
    const connA = makeConnection({
      id: "11111111-1111-4111-8111-111111111111",
      name: "主库 PG",
      host: "10.0.0.1",
      port: 5432,
    });
    const connB = makeConnection({
      id: "22222222-2222-4222-8222-222222222222",
      name: "从库 PG",
      host: "10.0.0.2",
      port: 5433,
    });
    const fetchedUrls: string[] = [];
    const queryBodies: Array<Record<string, unknown>> = [];

    globalThis.fetch = vi.fn(async (input, init) => {
      const url = String(input);
      fetchedUrls.push(url);
      if (url.endsWith("/query") && init?.method === "POST") {
        const body = JSON.parse(String(init.body ?? "{}")) as Record<
          string,
          unknown
        >;
        queryBodies.push(body);
        return new Response(
          JSON.stringify({
            executionId: "exec-object-def",
            columns: [],
            rows: [],
            rowCount: 0,
            totalCount: null,
            affectedRows: 1,
            durationMs: 1,
            truncated: false,
            truncatedReason: null,
            dryRun: false,
            dryRunRolledBack: false,
            classification: {
              category: "DDL",
              riskLevel: "medium",
              statementCount: 1,
              statements: [],
              warnings: [],
              failClosed: false,
            },
            warnings: [],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (url.endsWith("/api/database/connections")) {
        return new Response(JSON.stringify({ connections: [connA, connB] }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      if (url.includes(`${connA.id}/schema`)) {
        return new Response(
          JSON.stringify({
            engine: "postgresql",
            currentDatabase: "a",
            currentSchema: "public",
            databases: ["a"],
            schemas: ["public"],
            tables: [
              {
                schema: "public",
                name: "alpha_orders",
                kind: "table",
                estimatedRows: 10,
                comment: null,
              },
            ],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (url.includes(`${connB.id}/schema`)) {
        return new Response(
          JSON.stringify({
            engine: "postgresql",
            currentDatabase: "b",
            currentSchema: "public",
            databases: ["b"],
            schemas: ["public"],
            tables: [
              {
                schema: "public",
                name: "beta_users",
                kind: "table",
                estimatedRows: 20,
                comment: null,
              },
            ],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (url.includes(`${connA.id}/objects`)) {
        const objects = url.includes("kind=sequence")
          ? [
              {
                kind: "sequence",
                schema: "public",
                name: "seq_order_id",
                detail: "bigint",
                tableName: null,
              },
            ]
          : [];
        return new Response(JSON.stringify({ objects }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      if (url.includes(`${connB.id}/objects`)) {
        return new Response(JSON.stringify({ objects: [] }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      if (url.includes("/object-definition")) {
        return new Response(
          JSON.stringify({
            kind: "sequence",
            schema: "public",
            name: "seq_order_id",
            tableName: null,
            language: "sql",
            definition: 'CREATE SEQUENCE "public"."seq_order_id";',
            note: null,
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

    render(<DatabaseWorkbench surfaceMode="modal" />);
    await waitFor(() => {
      expect(screen.getByText("alpha_orders")).toBeTruthy();
    });

    // 初始只加载第一个活动连接；该连接默认模式的扩展对象目录随概览一起加载，数量直接可见
    expect(fetchedUrls.some((u) => u.includes(`${connB.id}/schema`))).toBe(
      false,
    );
    expect(
      fetchedUrls.some(
        (u) => u.includes(`${connA.id}/objects`) && u.includes("kind=sequence"),
      ),
    ).toBe(true);
    expect(
      fetchedUrls.some(
        (u) => u.includes(`${connA.id}/objects`) && u.includes("kind=index"),
      ),
    ).toBe(true);
    const seqFolderBefore = screen.getAllByRole("button", {
      name: /^序列/u,
    })[0];
    await waitFor(() => {
      expect(seqFolderBefore?.textContent).toMatch(/序列\s*\(1\)/u);
    });
    expect(
      screen.getAllByRole("button", { name: /^索引/u })[0]?.textContent,
    ).toMatch(/索引\s*\(0\)/u);

    // 展开第二个连接后，两个连接的表同时可见
    fireEvent.click(screen.getByTestId(`db-tree-toggle-conn-${connB.id}`));
    await waitFor(() => {
      expect(screen.getByText("beta_users")).toBeTruthy();
    });
    expect(screen.getByText("alpha_orders")).toBeTruthy();

    // 展开第一个连接的「序列」直接显示已加载的条目
    const seqButtons = screen.getAllByRole("button", { name: /^序列/u });
    fireEvent.click(seqButtons[0]!);
    await waitFor(() => {
      expect(screen.getByText("seq_order_id")).toBeTruthy();
    });

    // 存储过程与函数使用不同目录图标
    const procedureFolder = screen.getAllByRole("button", {
      name: /^存储过程/u,
    })[0];
    const functionFolder = screen.getAllByRole("button", { name: /^函数/u })[0];
    expect(procedureFolder?.querySelector("svg.lucide-braces")).toBeTruthy();
    expect(
      functionFolder?.querySelector("svg.lucide-function-square"),
    ).toBeTruthy();

    // 扩展对象条目带类型图标，单击打开「对象定义」页并读取定义
    const seqItem = screen.getByText("seq_order_id");
    expect(
      seqItem.closest("button")?.querySelector("svg.lucide-hash"),
    ).toBeTruthy();
    expect(seqItem.closest("button")?.getAttribute("aria-current")).toBeNull();
    fireEvent.click(seqItem);
    await waitFor(() => {
      const editor = screen.getByTestId("database-object-definition-editor");
      expect(editor.textContent).toContain("CREATE SEQUENCE");
    });
    expect(seqItem.closest("button")?.getAttribute("aria-current")).toBe(
      "true",
    );
    expect(
      fetchedUrls.some(
        (u) =>
          u.includes(`${connA.id}/object-definition`) &&
          u.includes("kind=sequence") &&
          u.includes("name=seq_order_id"),
      ),
    ).toBe(true);
    // 对象定义页不再显示「所属表」「定义」这类说明行
    expect(screen.queryByText(/所属表/u)).toBeNull();
    expect(screen.queryByText(/^定义\s+CREATE SEQUENCE/u)).toBeNull();
    // 查看态没有执行按钮，需先点编辑
    expect(screen.queryByTestId("database-object-definition-run")).toBeNull();
    fireEvent.click(screen.getByTestId("database-object-definition-edit"));
    await waitFor(() => {
      expect(screen.getByTestId("database-object-definition-run")).toBeTruthy();
    });
    expect(screen.queryByTestId("database-object-definition-edit")).toBeNull();

    // 编辑态点执行提交定义，成功后回到查看态
    fireEvent.click(screen.getByTestId("database-object-definition-run"));
    await waitFor(() => {
      expect(queryBodies.length).toBe(1);
    });
    expect(queryBodies[0]).toMatchObject({
      sql: 'CREATE SEQUENCE "public"."seq_order_id";',
      schema: "public",
      dryRun: false,
      readOnly: false,
    });
    await waitFor(() => {
      expect(
        screen.getByTestId("database-object-definition-notice").textContent,
      ).toContain("已执行");
      expect(screen.queryByTestId("database-object-definition-run")).toBeNull();
      expect(
        screen.getByTestId("database-object-definition-edit"),
      ).toBeTruthy();
    });

    // 条目更多操作包含编辑、查看定义、新建查询与删除
    fireEvent.click(
      screen.getByRole("button", { name: "序列 seq_order_id 更多操作" }),
    );
    expect(screen.getByRole("menuitem", { name: "编辑" })).toBeTruthy();
    expect(screen.getByRole("menuitem", { name: "查看定义" })).toBeTruthy();
    expect(screen.getByRole("menuitem", { name: "新建查询" })).toBeTruthy();
    expect(screen.getByRole("menuitem", { name: "删除序列" })).toBeTruthy();
    fireEvent.click(screen.getByRole("menuitem", { name: "编辑" }));
    await waitFor(() => {
      expect(useDatabaseWorkbenchStore.getState().objectEditSeq).toBe(1);
      expect(screen.getByTestId("database-object-definition-run")).toBeTruthy();
    });
    fireEvent.click(screen.getByTestId("database-object-definition-cancel"));
    await waitFor(() => {
      expect(screen.queryByTestId("database-object-definition-run")).toBeNull();
    });

    // 删除表弹窗需输入精确表名才启用确认按钮
    fireEvent.click(
      screen.getByRole("button", { name: "表 alpha_orders 更多操作" }),
    );
    fireEvent.click(screen.getByRole("menuitem", { name: "删除表" }));
    const confirmBtn = screen.getByRole("button", {
      name: "确认删除",
    }) as HTMLButtonElement;
    expect(confirmBtn.disabled).toBe(true);
    const dropInput = screen.getByPlaceholderText("alpha_orders");
    fireEvent.change(dropInput, {
      target: { value: "wrong_name" },
    });
    expect(confirmBtn.disabled).toBe(true);
    fireEvent.change(dropInput, {
      target: { value: "alpha_orders" },
    });
    expect(confirmBtn.disabled).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: "取消" }));

    // 侧栏收起按钮位于左侧「连接」顶栏内（刷新按钮旁），收起后在导航栏显示展开钮
    const tree = screen.getByTestId("database-object-tree");
    const collapseBtn = screen.getByTestId("db-sidebar-collapse-btn");
    expect(tree.contains(collapseBtn)).toBe(true);
    fireEvent.click(collapseBtn);
    expect(screen.queryByTestId("database-object-tree")).toBeNull();
    fireEvent.click(screen.getByTestId("db-sidebar-expand-btn"));
    expect(screen.getByTestId("database-object-tree")).toBeTruthy();
  });

  it("执行改结构的 SQL 后对象树自动刷新，目录数量不用再点开", async () => {
    const conn = makeConnection();
    let indexCreated = false;
    let schemaCalls = 0;
    globalThis.fetch = vi.fn(async (input, init) => {
      const url = String(input);
      if (url.endsWith("/api/database/connections")) {
        return new Response(JSON.stringify({ connections: [conn] }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      if (url.includes(`${conn.id}/schema`)) {
        schemaCalls += 1;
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
                estimatedRows: 1,
                comment: null,
              },
            ],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (url.includes(`${conn.id}/objects`)) {
        const objects =
          indexCreated && url.includes("kind=index")
            ? [
                {
                  kind: "index",
                  schema: "public",
                  name: "idx_orders_created",
                  detail: "btree (created_at)",
                  tableName: "orders",
                },
              ]
            : [];
        return new Response(JSON.stringify({ objects }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      if (url.endsWith("/query") && init?.method === "POST") {
        indexCreated = true;
        return new Response(
          JSON.stringify({
            executionId: "exec-ddl",
            columns: [],
            rows: [],
            rowCount: 0,
            totalCount: null,
            affectedRows: 0,
            durationMs: 2,
            truncated: false,
            truncatedReason: null,
            dryRun: false,
            dryRunRolledBack: false,
            classification: {
              category: "SCHEMA_CREATE",
              riskLevel: "medium",
              statementCount: 1,
              statements: [
                {
                  index: 0,
                  category: "SCHEMA_CREATE",
                  command: "CREATE",
                  reason: "",
                  warnings: [],
                },
              ],
              warnings: [],
              failClosed: false,
            },
            warnings: [],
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

    useDatabaseWorkbenchStore.getState().updateSqlTab("sql-init", {
      sql: "CREATE INDEX idx_orders_created ON public.orders (created_at);",
    });
    render(<DatabaseWorkbench surfaceMode="modal" />);
    const indexFolder = () =>
      screen.getAllByRole("button", { name: /^索引/u })[0];
    await waitFor(() => {
      expect(indexFolder()?.textContent).toMatch(/索引\s*\(0\)/u);
    });
    const before = schemaCalls;

    fireEvent.click(screen.getByTestId("db-run-sql-btn"));
    await waitFor(() => {
      expect(schemaCalls).toBeGreaterThan(before);
      expect(indexFolder()?.textContent).toMatch(/索引\s*\(1\)/u);
    });
  });

  it("TableStructureDesigner 支持修改表名、新增列/索引/外键并打开可编辑 DDL 预览弹窗执行", async () => {
    const conn = makeConnection();
    const executedSqls: string[] = [];
    globalThis.fetch = vi.fn(async (input, init) => {
      if (String(input).includes("/query")) {
        const body = JSON.parse(String(init?.body ?? "{}")) as { sql: string };
        executedSqls.push(body.sql);
        const resp: DatabaseQueryExecuteResponse = {
          executionId: "exec-1",
          columns: [],
          rows: [],
          rowCount: 0,
          totalCount: null,
          affectedRows: 0,
          durationMs: 4,
          truncated: false,
          truncatedReason: null,
          dryRun: false,
          dryRunRolledBack: false,
          classification: {
            category: "SCHEMA_CREATE",
            riskLevel: "medium",
            statementCount: 1,
            statements: [],
            warnings: [],
            failClosed: false,
          },
          warnings: [],
        };
        return new Response(JSON.stringify(resp), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      return new Response(JSON.stringify({}), { status: 200 });
    }) as typeof fetch;

    const onApplied = vi.fn();
    render(
      <TableStructureDesigner
        connection={conn}
        mode="edit"
        targetSchema="public"
        detail={{
          schema: "public",
          table: "users",
          tableComment: "用户",
          columns: [
            {
              name: "id",
              dataType: "bigint",
              nullable: false,
              defaultValue: null,
              isPrimaryKey: true,
              comment: null,
              maxLength: null,
            },
          ],
          indexes: [],
          foreignKeys: [],
          ddl: 'CREATE TABLE "public"."users" ("id" bigint NOT NULL);',
        }}
        loading={false}
        error={null}
        availableSchemas={["public"]}
        onStartCreateTable={vi.fn()}
        onCancelCreate={vi.fn()}
        onOpenTableData={vi.fn()}
        onApplied={onApplied}
      />,
    );

    const saveBtn = screen.getByTestId(
      "designer-save-btn",
    ) as HTMLButtonElement;
    expect(saveBtn.disabled).toBe(true);

    // 重命名表 + 添加列
    fireEvent.change(screen.getByTestId("designer-table-name-input"), {
      target: { value: "accounts" },
    });
    fireEvent.click(screen.getByTestId("designer-add-column-btn"));
    fireEvent.change(screen.getByLabelText("列名 2"), {
      target: { value: "email" },
    });

    // 添加索引
    fireEvent.click(screen.getByRole("button", { name: /^索引/u }));
    fireEvent.click(screen.getByTestId("designer-add-index-btn"));
    fireEvent.change(screen.getByLabelText("索引列 1"), {
      target: { value: "email" },
    });

    // 添加外键
    fireEvent.click(screen.getByRole("button", { name: /^外键/u }));
    fireEvent.click(screen.getByTestId("designer-add-fk-btn"));
    fireEvent.change(screen.getByLabelText("外键本表列 1"), {
      target: { value: "id" },
    });
    fireEvent.change(screen.getByLabelText("外键引用表 1"), {
      target: { value: "orgs" },
    });

    expect(saveBtn.disabled).toBe(false);
    fireEvent.click(saveBtn);

    const textarea = screen.getByTestId(
      "designer-ddl-textarea",
    ) as HTMLTextAreaElement;
    expect(textarea.value).toContain(
      'ALTER TABLE "public"."users" RENAME TO "accounts";',
    );
    expect(textarea.value).toContain(
      'ALTER TABLE "public"."accounts" ADD COLUMN "email" text;',
    );
    expect(textarea.value).toContain('CREATE INDEX "idx_accounts_1"');
    expect(textarea.value).toContain(
      'FOREIGN KEY ("id") REFERENCES "public"."orgs"',
    );

    fireEvent.click(screen.getByTestId("designer-ddl-execute-btn"));
    await waitFor(() => {
      expect(onApplied).toHaveBeenCalledWith({
        schema: "public",
        table: "accounts",
      });
    });
    expect(executedSqls.length).toBe(1);
  });

  it("DataGridPanel 工具栏提供新增/复制/设为NULL/删除/撤销，无主键表显示精简只读徽章", async () => {
    const conn = makeConnection();
    globalThis.fetch = vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            executionId: "exec-t1",
            columns: [
              { name: "id", dataType: "bigint" },
              { name: "note", dataType: "text" },
            ],
            rows: [{ id: 1, note: "hello" }],
            rowCount: 1,
            totalCount: 1,
            affectedRows: null,
            durationMs: 2,
            truncated: false,
            truncatedReason: null,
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
          } satisfies DatabaseQueryExecuteResponse),
          { status: 200, headers: { "Content-Type": "application/json" } },
        ),
    ) as typeof fetch;

    const { rerender } = render(
      <DataGridPanel
        mode="table"
        connectionId={conn.id}
        schema="public"
        table="no_pk"
        tableColumns={[
          {
            name: "id",
            dataType: "bigint",
            nullable: true,
            defaultValue: null,
            isPrimaryKey: false,
            comment: null,
            maxLength: null,
          },
        ]}
      />,
    );
    expect(screen.getByText("无主键 · 只读")).toBeTruthy();

    rerender(
      <DataGridPanel
        mode="table"
        connectionId={conn.id}
        schema="public"
        table="with_pk"
        tableColumns={[
          {
            name: "id",
            dataType: "bigint",
            nullable: false,
            defaultValue: null,
            isPrimaryKey: true,
            comment: null,
            maxLength: null,
          },
          {
            name: "note",
            dataType: "text",
            nullable: true,
            defaultValue: null,
            isPrimaryKey: false,
            comment: null,
            maxLength: null,
          },
        ]}
      />,
    );

    const copyBtn = screen.getByRole("button", {
      name: "复制行",
    }) as HTMLButtonElement;
    const nullBtn = screen.getByRole("button", {
      name: "设为 NULL",
    }) as HTMLButtonElement;
    const delBtn = screen.getByRole("button", {
      name: "删除行",
    }) as HTMLButtonElement;
    const undoBtn = screen.getByRole("button", {
      name: "撤销",
    }) as HTMLButtonElement;
    expect(copyBtn.disabled).toBe(true);
    expect(nullBtn.disabled).toBe(true);
    expect(delBtn.disabled).toBe(true);
    expect(undoBtn.disabled).toBe(true);

    // 新增行后选中新行，复制行与撤销可用
    fireEvent.click(screen.getByRole("button", { name: "新增行" }));
    expect(copyBtn.disabled).toBe(false);
    expect(undoBtn.disabled).toBe(false);
    fireEvent.click(copyBtn);
    expect(screen.getByTestId("database-staged-bar").textContent).toContain(
      "新增 2",
    );
    fireEvent.click(delBtn);
    expect(screen.getByTestId("database-staged-bar").textContent).toContain(
      "新增 1",
    );
    fireEvent.click(undoBtn);
    expect(screen.queryByTestId("database-staged-bar")).toBeNull();
  });

  it("DataGridPanel 单击/双击不重建单元格节点，支持行内输入提交且预览弹窗 Esc 不穿透", async () => {
    const conn = makeConnection();
    const origClientWidth = Object.getOwnPropertyDescriptor(
      HTMLElement.prototype,
      "clientWidth",
    );
    const origClientHeight = Object.getOwnPropertyDescriptor(
      HTMLElement.prototype,
      "clientHeight",
    );
    Object.defineProperty(HTMLElement.prototype, "clientWidth", {
      configurable: true,
      value: 800,
    });
    Object.defineProperty(HTMLElement.prototype, "clientHeight", {
      configurable: true,
      value: 400,
    });
    const submittedBodies: Array<Record<string, unknown>> = [];
    globalThis.fetch = vi.fn(async (input, init) => {
      const url = String(input);
      if (url.includes("/table-data")) {
        return new Response(
          JSON.stringify({
            executionId: "exec-edit",
            columns: [
              { name: "id", dataType: "bigint" },
              { name: "title", dataType: "text" },
            ],
            rows: [],
            rowCount: 0,
            totalCount: 0,
            affectedRows: null,
            durationMs: 2,
            truncated: false,
            truncatedReason: null,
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
          } satisfies DatabaseQueryExecuteResponse),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (url.includes("/staged-mutations")) {
        const body = JSON.parse(String(init?.body ?? "{}")) as Record<
          string,
          unknown
        >;
        submittedBodies.push(body);
        return new Response(
          JSON.stringify({
            previewOnly: Boolean(body.previewOnly),
            statements: [
              'INSERT INTO "public"."items" ("id", "title") VALUES (\'1\', \'hello\');',
            ],
            affectedRows: body.previewOnly ? 0 : 1,
            durationMs: 2,
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      return new Response(JSON.stringify({}), { status: 200 });
    }) as typeof fetch;

    try {
      render(
        <DataGridPanel
          mode="table"
          connectionId={conn.id}
          schema="public"
          table="items"
          tableColumns={[
            {
              name: "id",
              dataType: "bigint",
              nullable: false,
              defaultValue: null,
              isPrimaryKey: true,
              comment: null,
              maxLength: null,
            },
            {
              name: "title",
              dataType: "text",
              nullable: true,
              defaultValue: null,
              isPrimaryKey: false,
              comment: null,
              maxLength: null,
            },
          ]}
        />,
      );

      await waitFor(() => {
        expect(screen.getByRole("button", { name: "新增行" })).toBeTruthy();
      });
      // 等待表头列加载完成
      await waitFor(() => {
        expect(screen.getByText("title")).toBeTruthy();
      });

      fireEvent.click(screen.getByRole("button", { name: "新增行" }));
      const nullSpans = await waitFor(() => {
        const list = screen.getAllByText("NULL");
        expect(list.length).toBeGreaterThanOrEqual(2);
        return list;
      });
      const idCellBefore = nullSpans[0]!.parentElement!;

      // 单击不应销毁 DOM 节点
      fireEvent.click(idCellBefore);
      expect(idCellBefore.isConnected).toBe(true);

      // 双击打开行内输入框，连续输入保持同一 input 实例
      fireEvent.doubleClick(idCellBefore);
      const idInput = screen.getByTestId(
        "database-cell-inline-input",
      ) as HTMLInputElement;
      expect(idInput.value).toBe("NULL");
      fireEvent.change(idInput, { target: { value: "1" } });
      expect(screen.getByTestId("database-cell-inline-input")).toBe(idInput);
      fireEvent.keyDown(idInput, { key: "Enter" });
      expect(screen.queryByTestId("database-cell-inline-input")).toBeNull();

      // 编辑 title 列
      const titleCell = screen.getByText("NULL").parentElement!;
      fireEvent.doubleClick(titleCell);
      const titleInput = screen.getByTestId(
        "database-cell-inline-input",
      ) as HTMLInputElement;
      fireEvent.change(titleInput, { target: { value: "h" } });
      fireEvent.change(titleInput, { target: { value: "hello" } });
      expect(screen.getByTestId("database-cell-inline-input")).toBe(titleInput);
      fireEvent.keyDown(titleInput, { key: "Enter" });

      // 预览 SQL 弹窗按 Esc 只关闭自身，不触发外层冒泡监听
      const outerEsc = vi.fn();
      window.addEventListener("keydown", outerEsc);
      fireEvent.click(screen.getByRole("button", { name: "预览 SQL" }));
      await waitFor(() => {
        expect(screen.getByTestId("database-grid-preview-dialog")).toBeTruthy();
      });
      // 无双分号
      expect(
        screen.getByTestId("database-grid-preview-dialog").textContent,
      ).not.toContain(";;");
      fireEvent.keyDown(window, { key: "Escape" });
      await waitFor(() => {
        expect(screen.queryByTestId("database-grid-preview-dialog")).toBeNull();
      });
      expect(outerEsc).not.toHaveBeenCalled();
      window.removeEventListener("keydown", outerEsc);

      // 提交确认发送了真实修改后的值
      fireEvent.click(screen.getByRole("button", { name: "提交更改" }));
      await waitFor(() => {
        expect(submittedBodies.some((b) => b.previewOnly === false)).toBe(true);
      });
      const commitBody = submittedBodies.find((b) => b.previewOnly === false);
      expect(commitBody?.changes).toEqual([
        { kind: "insert", values: { id: "1", title: "hello" } },
      ]);
    } finally {
      if (origClientWidth) {
        Object.defineProperty(
          HTMLElement.prototype,
          "clientWidth",
          origClientWidth,
        );
      }
      if (origClientHeight) {
        Object.defineProperty(
          HTMLElement.prototype,
          "clientHeight",
          origClientHeight,
        );
      }
    }
  });

  it("窄宽度下 DataGridPanel 与 TableStructureDesigner 工具栏不换行，溢出按钮收入「···」菜单", async () => {
    const conn = makeConnection();
    const origClientWidth = Object.getOwnPropertyDescriptor(
      HTMLElement.prototype,
      "clientWidth",
    );
    Object.defineProperty(HTMLElement.prototype, "clientWidth", {
      configurable: true,
      value: 560,
    });
    globalThis.fetch = vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            executionId: "exec-narrow",
            columns: [{ name: "id", dataType: "bigint" }],
            rows: [{ id: 1 }],
            rowCount: 1,
            totalCount: 1,
            affectedRows: null,
            durationMs: 1,
            truncated: false,
            truncatedReason: null,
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
          } satisfies DatabaseQueryExecuteResponse),
          { status: 200, headers: { "Content-Type": "application/json" } },
        ),
    ) as typeof fetch;

    try {
      const { unmount } = render(
        <DataGridPanel
          mode="table"
          connectionId={conn.id}
          schema="public"
          table="items"
          tableColumns={[
            {
              name: "id",
              dataType: "bigint",
              nullable: false,
              defaultValue: null,
              isPrimaryKey: true,
              comment: null,
              maxLength: null,
            },
          ]}
        />,
      );

      // 560px 下保留「新增行」，其余编辑与导出钮收入「···」
      expect(screen.getByRole("button", { name: "新增行" })).toBeTruthy();
      expect(screen.queryByRole("button", { name: "复制行" })).toBeNull();
      const overflowBtn = screen.getByTestId("database-toolbar-overflow-btn");
      fireEvent.click(overflowBtn);
      const menu = screen.getByTestId("database-toolbar-overflow-menu");
      expect(menu.textContent).toContain("复制行");
      expect(menu.textContent).toContain("设为 NULL");
      expect(menu.textContent).toContain("删除行");
      expect(menu.textContent).toContain("撤销");

      const outerEsc = vi.fn();
      window.addEventListener("keydown", outerEsc);
      fireEvent.keyDown(window, { key: "Escape" });
      expect(screen.queryByTestId("database-toolbar-overflow-menu")).toBeNull();
      expect(outerEsc).not.toHaveBeenCalled();
      window.removeEventListener("keydown", outerEsc);
      unmount();

      // TableStructureDesigner 同样折叠次要操作进「···」
      render(
        <TableStructureDesigner
          connection={conn}
          mode="edit"
          targetSchema="public"
          detail={{
            schema: "public",
            table: "items",
            tableComment: null,
            columns: [
              {
                name: "id",
                dataType: "bigint",
                nullable: false,
                defaultValue: null,
                isPrimaryKey: true,
                comment: null,
                maxLength: null,
              },
            ],
            indexes: [],
            foreignKeys: [],
            ddl: null,
          }}
          loading={false}
          error={null}
          availableSchemas={["public"]}
          onStartCreateTable={vi.fn()}
          onCancelCreate={vi.fn()}
          onOpenTableData={vi.fn()}
          onApplied={vi.fn()}
        />,
      );
      expect(screen.getByTestId("designer-save-btn")).toBeTruthy();
      expect(screen.queryByRole("button", { name: "新建表" })).toBeNull();
      fireEvent.click(screen.getByTestId("database-toolbar-overflow-btn"));
      const dMenu = screen.getByTestId("database-toolbar-overflow-menu");
      expect(dMenu.textContent).toContain("查看表数据");
      expect(dMenu.textContent).toContain("新建表");
      expect(dMenu.textContent).toContain("丢弃更改");
      expect(dMenu.textContent).toContain("预览 SQL");
    } finally {
      if (origClientWidth) {
        Object.defineProperty(
          HTMLElement.prototype,
          "clientWidth",
          origClientWidth,
        );
      }
    }
  });
});
