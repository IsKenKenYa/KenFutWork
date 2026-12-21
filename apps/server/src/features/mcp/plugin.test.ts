import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { instanceSettingsSchema } from "@kenfutwork/shared";
import Fastify from "fastify";
import { afterEach, expect, it } from "vitest";
import { composePlugins } from "../../kernel/compose.js";
import {
  createPersistenceFromRunner,
  type PostgresQueryRunner,
} from "../persistence/providers/postgres.js";
import type { PluginRegistryService } from "../plugins/plugin-registry-service.js";
import {
  PLUGIN_STATE_LIFECYCLE_CAPABILITY,
  type PluginStateLifecycle,
} from "../plugins/state-lifecycle.js";
import { createProcessSandbox } from "../process-sandbox/service.js";
import { createTaskWorkStore } from "../task-work/repository.js";
import { createTaskWorkManager } from "../task-work/service.js";
import { createMcpPlugin } from "./plugin.js";
import { deferred, type stdioSandbox } from "./test-stdio-process.js";
import { taskMcpFixture } from "./test-task-mcp-fixture.js";

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});
async function fixture(
  options: Parameters<typeof stdioSandbox>[0] = {},
  extra: {
    plugins?: Pick<
      PluginRegistryService,
      "listMcpServers" | "readPluginStorageValue"
    >;
  } = {},
) {
  const f = await taskMcpFixture(options, (cleanup) => {
    cleanups.push(cleanup);
  });
  const runner: PostgresQueryRunner = {
    query: async () => ({ rowCount: 0, rows: [] }),
    acquire: async () => ({
      query: async () => ({ rowCount: 0, rows: [] }),
      release() {},
    }),
    acquireSession: async () => {
      throw new Error("MCP接线夹具不建立真实PG宿主会话。");
    },
    end: async () => {},
  };
  const persistence = createPersistenceFromRunner(runner);
  const app = Fastify();
  cleanups.push(() => app.close());
  const sandbox = createProcessSandbox({
    captureRoot: join(f.root, "capture"),
    network: { allowedDomains: [], deniedDomains: [] },
  });
  cleanups.push(() => sandbox.close("测试结束"));
  const unused = async (): Promise<never> => {
    throw new Error("此MCP夹具不消费平台管理业务。");
  };
  const localInstance = {
    getContext: async () => ({
      instanceId: f.scope.instanceId,
      dataDir: f.root,
    }),
    resolve: async (actor: typeof f.actor) => ({
      instanceId: actor.instanceId,
      dataDir: f.root,
    }),
    serviceActor: async () => f.actor,
    isDraining: () => false,
    beginAdmission: () => () => {},
    activeAdmissionCount: () => 0,
    assertReady() {},
    beginMaintenance: unused,
    cancelMaintenance() {},
  };
  const kernel = composePlugins(
    {
      agentBackendMode: "state",
      agentModel: "fixture",
      port: 0,
      version: "1",
      webOrigin: "http://localhost",
      sandboxRoot: f.root,
    },
    [createMcpPlugin()],
    {
      app,
      overrides: {
        tools: f.registry,
        localAccess: {
          onRevoked: () => () => {},
          initialize: async () => {},
          getDesktopToken: unused,
          authenticate: async () => f.actor,
          issueTicket: unused,
          consumeTicket: unused,
          createApiClient: unused,
          listClients: unused,
          revokeClient: unused,
        },
        localInstance,
        persistence,
        processSandbox: { ...sandbox, spawnStdio: f.sandbox.spawnStdio },
        executionScopes: f.scopes,
        settings: {
          onUpdated: () => () => {},
          getCodeUiTransportSettings: async () => ({
            reconnectDelayMs: instanceSettingsSchema.parse({
              defaultModel: "fixture",
            }).codeUiReconnectDelayMs,
          }),
          getInstanceSettings: async () =>
            instanceSettingsSchema.parse({
              defaultModel: "fixture",
              processMaxOutputBytes: 4096,
            }),
          updateInstanceSettings: unused,
        },
        taskWork: createTaskWorkManager({
          store: createTaskWorkStore(persistence),
          executionHostId: "mcp-public-test",
          resolveMaxConcurrent: async () => 1,
        }),
        ...(extra.plugins
          ? { plugins: extra.plugins as unknown as PluginRegistryService }
          : {}),
      },
    },
  );
  cleanups.push(() => kernel.dispose());
  await app.ready();
  return { ...f, kernel, app };
}

it("MCP两个模式复用真实Task工作域与共同Harness，画布不赋予目录权限", async () => {
  const f = await fixture();
  const code = f.registry.resolveRunTools(f.resolution());
  const creator = code.find((entry) => entry.name === "create_mcp_server");
  if (!creator) throw new Error("Code MCP创建入口没有接线。");
  expect(
    code.filter((entry) => entry.name === "create_mcp_server"),
  ).toHaveLength(1);
  expect(creator.scope).toBe("shared");
  const design = f.registry.resolveRunTools({
    ...f.resolution(),
    preset: "design",
  });
  expect(
    design.filter((entry) => entry.name === "create_mcp_server"),
  ).toHaveLength(1);
  expect(
    design.find((entry) => entry.name === "create_mcp_server")?.scope,
  ).toBe("shared");
  expect(
    f.registry.resolveRunTools({
      ...f.resolution(),
      preset: "design",
      scopeHandle: undefined,
    }),
  ).toEqual([]);
  const sharedCreator = design.find(
    (entry) => entry.name === "create_mcp_server",
  );
  if (!sharedCreator) throw new Error("Design真实Task MCP未接线");
  expect(
    await f.registry.executeDefinition(
      sharedCreator,
      { name: "owned", path: "server.mjs", env: { USER_TOKEN: "private" } },
      f.context,
    ),
  ).toMatchObject({ status: "connected", envKeys: ["USER_TOKEN"] });
  const closures = f.kernel
    .get("capabilities")
    .list<{ close: (instanceId: string, taskId: string) => Promise<void> }>(
      "task-before-process-close",
    );
  const close = closures.find(
    (registration) => registration.id === "mcp:task-connections",
  );
  if (!close) throw new Error("MCP Task资源未登记关闭能力。");
  await close.value.close(f.scope.instanceId, f.scope.taskId);
  expect(f.children[0]?.process.snapshot().exit?.rangeEmpty).toBe(true);
  expect(
    f.registry
      .resolveRunTools(f.resolution())
      .some((entry) => entry.name.startsWith("mcp__task_")),
  ).toBe(false);
});

it("Kernel卸载MCP等待真实stdio stop，不以同步disposer/客户端close假结束", async () => {
  const stopGate = deferred<void>();
  const f = await fixture({ stopGate: stopGate.promise });
  const installer = f.registry
    .resolveRunTools(f.resolution())
    .find((entry) => entry.name === "install_mcp_server");
  if (!installer) throw new Error("MCP安装入口未接线。");
  await f.registry.executeDefinition(
    installer,
    { name: "unload", command: "node" },
    { ...f.context, toolCallId: "install" },
  );
  let disposed = false;
  const disposing = f.kernel.dispose().then(() => {
    disposed = true;
  });
  await f.children[0]?.stopEntered.promise;
  expect(disposed).toBe(false);
  stopGate.resolve();
  await disposing;
  expect(f.children[0]?.process.snapshot().exit?.rangeEmpty).toBe(true);
});

it("保留现有MCP管理HTTP读取接口，CodeTask安装不写全局配置", async () => {
  const f = await fixture();
  expect(
    (await f.app.inject({ method: "GET", url: "/api/mcp/servers" })).json(),
  ).toEqual({ servers: [] });
  const installer = f.registry
    .resolveRunTools(f.resolution())
    .find((entry) => entry.name === "install_mcp_server");
  if (!installer) throw new Error("MCP安装入口未接线。");
  await f.registry.executeDefinition(
    installer,
    { name: "task-local", command: "node" },
    { ...f.context, toolCallId: "install" },
  );
  expect(
    (await f.app.inject({ method: "GET", url: "/api/mcp/servers" })).json(),
  ).toEqual({ servers: [] });
});

it("插件状态变化触发插件 MCP server 同步，并按实例解析插件存储令牌", async () => {
  const fixtureScript = fileURLToPath(
    new URL("./fixtures/mcp-env-log-server.mjs", import.meta.url),
  );
  const directory = await mkdtemp(join(tmpdir(), "kfw-mcp-wired-plugin-"));
  cleanups.push(() => rm(directory, { recursive: true, force: true }));
  const envLog = join(directory, "env.log");
  let expectedInstanceId = "";
  let token: string | null = "wired-token";
  let contributed: Awaited<
    ReturnType<PluginRegistryService["listMcpServers"]>
  > = [];
  const reads: Array<{ pluginId: string; instanceId: string; key: string }> =
    [];
  const plugins: Pick<
    PluginRegistryService,
    "listMcpServers" | "readPluginStorageValue"
  > = {
    listMcpServers: async () => contributed,
    readPluginStorageValue: async (input) => {
      reads.push(input);
      if (input.instanceId !== expectedInstanceId) return null;
      if (
        input.pluginId !== "bundled__kenfutwork-mausbot" ||
        input.key !== "openmausbotToken"
      )
        return null;
      return token;
    },
  };
  const f = await fixture({}, { plugins });
  expectedInstanceId = f.scope.instanceId;

  const registrations = f.kernel
    .get("capabilities")
    .list<PluginStateLifecycle>(PLUGIN_STATE_LIFECYCLE_CAPABILITY);
  const lifecycle = registrations.find(
    (registration) => registration.id === "mcp:plugin-servers",
  );
  if (!lifecycle) throw new Error("MCP 插件未注册插件状态生命周期能力。");

  contributed = [
    {
      pluginId: "bundled__kenfutwork-mausbot",
      pluginName: "kenfutwork-mausbot",
      name: "mausbot-wired",
      kind: "stdio",
      command: process.execPath,
      args: [fixtureScript],
      url: null,
      env: {
        // biome-ignore lint/suspicious/noTemplateCurlyInString: 验证插件清单引用经宿主解析
        OPENMAUSBOT_TOKEN: "${plugin_storage.openmausbotToken}",
        MCP_TEST_ENV_LOG: envLog,
      },
      headers: {},
      timeoutMs: null,
      enabled: true,
    },
  ];
  lifecycle.value.afterStateChanged?.({
    reason: "install",
    previous: null,
    current: null,
  });

  let status: Record<string, unknown> | undefined;
  for (let attempt = 0; attempt < 100; attempt += 1) {
    const payload = (
      await f.app.inject({ method: "GET", url: "/api/mcp/servers" })
    ).json() as {
      servers?: readonly Record<string, unknown>[];
    };
    status = payload.servers?.find((server) => server.name === "mausbot-wired");
    if (status?.status === "connected") break;
    await delay(50);
  }
  expect(status).toMatchObject({
    name: "mausbot-wired",
    source: "plugin",
    status: "connected",
    toolCount: 1,
  });
  expect(status?.envKeys).toContain("OPENMAUSBOT_TOKEN");
  expect((await readFile(envLog, "utf8")).trim()).toBe("wired-token");
  expect(JSON.stringify(status)).not.toContain("wired-token");
  expect(reads.length).toBeGreaterThan(0);
  expect(
    reads.every(
      (item) =>
        item.pluginId === "bundled__kenfutwork-mausbot" &&
        item.instanceId === expectedInstanceId &&
        item.key === "openmausbotToken",
    ),
  ).toBe(true);

  // 再次广播状态变化时令牌已清除：重连后 env 键省略，子进程拿到 <missing>
  token = null;
  contributed = contributed.map((server) => ({ ...server }));
  lifecycle.value.afterStateChanged?.({
    reason: "enable",
    previous: null,
    current: null,
  });
  for (let attempt = 0; attempt < 100; attempt += 1) {
    const lines = (await readFile(envLog, "utf8")).trim().split("\n");
    const payload = (
      await f.app.inject({ method: "GET", url: "/api/mcp/servers" })
    ).json() as {
      servers?: Array<{
        name?: string;
        status?: string;
        envKeys?: string[];
      }>;
    };
    const target = payload.servers?.find(
      (server) => server.name === "mausbot-wired",
    );
    if (
      lines.length >= 2 &&
      target?.status === "connected" &&
      Array.isArray(target.envKeys) &&
      !target.envKeys.includes("OPENMAUSBOT_TOKEN")
    )
      break;
    await delay(50);
  }
  expect((await readFile(envLog, "utf8")).trim().split("\n")).toEqual([
    "wired-token",
    "<missing>",
  ]);

  // 插件停用后贡献收回：连接与工具一并移除
  contributed = [];
  lifecycle.value.afterStateChanged?.({
    reason: "disable",
    previous: null,
    current: null,
  });
  for (let attempt = 0; attempt < 100; attempt += 1) {
    const payload = (
      await f.app.inject({ method: "GET", url: "/api/mcp/servers" })
    ).json() as { servers?: readonly Record<string, unknown>[] };
    if (!payload.servers?.some((server) => server.name === "mausbot-wired"))
      break;
    await delay(50);
  }
  const afterDisable = (
    await f.app.inject({ method: "GET", url: "/api/mcp/servers" })
  ).json() as { servers?: readonly Record<string, unknown>[] };
  expect(afterDisable.servers).toEqual([]);
});
