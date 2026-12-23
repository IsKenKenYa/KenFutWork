import { createServer, type Server } from "node:http";
import { afterEach, beforeEach, expect, it } from "vitest";
import {
  type PluginMarketSourceConfig,
  parsePluginMarketSources,
} from "../../config/env.js";
import {
  createPluginMarketSourceService,
  type RuntimePluginMarketSourceConfig,
} from "./market-source.js";

/**
 * 外部市场源：真实本地 HTTP 服务 + 真实 fetch。
 * 覆盖三种生态识别、仓库地址归一、坏清单如实报错、缓存与显式刷新。
 */

interface Fixture {
  server: Server;
  baseUrl: string;
  requests: Map<string, number>;
  /** 超大分块响应是否被客户端提前断开，以及服务器实际写出多少字节。 */
  bigAborted: boolean;
  bigBytes: number;
}

/** 超大清单：无 Content-Length 的分块响应，总计约 4.8MB。 */
const BIG_CHUNK_SIZE = 8_000;
const BIG_CHUNKS = 600;

async function streamBig(
  response: import("node:http").ServerResponse,
  state: Fixture,
): Promise<void> {
  response.writeHead(200, { "content-type": "application/json" });
  response.on("close", () => {
    if (!response.writableEnded) state.bigAborted = true;
  });
  const chunk = "x".repeat(BIG_CHUNK_SIZE);
  for (let index = 0; index < BIG_CHUNKS; index += 1) {
    if (response.destroyed) return;
    state.bigBytes += chunk.length;
    if (!response.write(chunk)) {
      await new Promise<void>((resolve) => {
        const done = () => resolve();
        response.once("drain", done);
        response.once("close", done);
      });
    }
  }
  response.end();
}

let fixture: Fixture | undefined;

function json(
  response: import("node:http").ServerResponse,
  status: number,
  body: unknown,
) {
  response.writeHead(status, { "content-type": "application/json" });
  response.end(JSON.stringify(body));
}

async function startServer(): Promise<Fixture> {
  const state: Fixture = {
    server: createServer(),
    baseUrl: "",
    requests: new Map(),
    bigAborted: false,
    bigBytes: 0,
  };
  state.server.on("request", (request, response) => {
    const path = request.url ?? "/";
    state.requests.set(path, (state.requests.get(path) ?? 0) + 1);
    switch (path) {
      case "/claude.json":
        json(response, 200, {
          name: "claude-demo",
          owner: { name: "Acme" },
          plugins: [
            {
              name: "demo-plugin",
              displayName: "演示插件",
              description: "Claude 生态演示",
              version: "1.2.0",
              source: { source: "github", repo: "acme/demo-plugin" },
            },
            {
              name: "plain-plugin",
              description: "没有仓库来源",
            },
          ],
        });
        return;
      case "/pi.json":
        json(response, 200, {
          plugins: [
            {
              name: "@acme/pi-demo",
              description: "Pi 包",
              version: "0.3.0",
              pi: { extensions: ["./extensions/demo.mjs"] },
              repository: {
                type: "git",
                url: "https://github.com/acme/pi-demo",
              },
            },
          ],
        });
        return;
      case "/dsh.json":
        json(response, 200, [
          {
            name: "dsh-demo",
            description: "DSH 插件",
            repository: "acme/dsh-demo",
          },
        ]);
        return;
      case "/broken.json":
        json(response, 200, { marketplace: "no-plugins" });
        return;
      case "/not-json.json":
        response.writeHead(200, { "content-type": "text/plain" });
        response.end("not json");
        return;
      case "/big.json":
        void streamBig(response, state);
        return;
      default:
        response.writeHead(404).end("not found");
    }
  });
  await new Promise<void>((resolve) =>
    state.server.listen(0, "127.0.0.1", () => resolve()),
  );
  const address = state.server.address();
  if (!address || typeof address === "string")
    throw new Error("测试服务器没有监听端口。");
  state.baseUrl = `http://127.0.0.1:${address.port}`;
  return state;
}

beforeEach(async () => {
  fixture = await startServer();
});

afterEach(async () => {
  await new Promise<void>((resolve) => {
    fixture?.server.close(() => resolve());
  });
  fixture = undefined;
});

function sourcesOf(entries: PluginMarketSourceConfig[]) {
  const state = fixture;
  if (!state) throw new Error("测试服务器未启动。");
  return entries.map((entry) => ({
    ...entry,
    url: entry.url.replace("{base}", state.baseUrl),
  }));
}

it("按清单形状识别 Claude Code / Pi / DSH 并归一化可安装条目", async () => {
  const service = createPluginMarketSourceService({
    sources: sourcesOf([
      { id: "claude", url: "{base}/claude.json" },
      { id: "pi", url: "{base}/pi.json" },
      { id: "dsh", url: "{base}/dsh.json" },
    ]),
  });
  const snapshots = await service.list();
  expect(snapshots.map((entry) => entry.state)).toEqual([
    "ready",
    "ready",
    "ready",
  ]);
  expect(snapshots.map((entry) => entry.kind)).toEqual(["claude", "pi", "dsh"]);
  const claude = snapshots[0];
  expect(claude?.entries[0]).toEqual({
    name: "demo-plugin",
    description: "Claude 生态演示",
    version: "1.2.0",
    repositoryUrl: "https://github.com/acme/demo-plugin",
    installUrl: "https://github.com/acme/demo-plugin",
  });
  // 没有仓库来源的条目保留，但不可直接安装。
  expect(claude?.entries[1]).toMatchObject({
    name: "plain-plugin",
    installUrl: null,
  });
  expect(snapshots[1]?.entries[0]).toMatchObject({
    name: "@acme/pi-demo",
    repositoryUrl: "https://github.com/acme/pi-demo",
    installUrl: "https://github.com/acme/pi-demo",
  });
  expect(snapshots[2]?.entries[0]).toMatchObject({
    name: "dsh-demo",
    repositoryUrl: "https://github.com/acme/dsh-demo",
  });
});

it("显式声明的生态优先于形状识别", async () => {
  const service = createPluginMarketSourceService({
    sources: sourcesOf([{ id: "forced", url: "{base}/dsh.json", kind: "pi" }]),
  });
  const snapshots = await service.list();
  expect(snapshots[0]?.declaredKind).toBe("pi");
  expect(snapshots[0]?.kind).toBe("pi");
});

it("坏清单与不可达地址如实报错，不静默返回空列表", async () => {
  const service = createPluginMarketSourceService({
    sources: sourcesOf([
      { id: "broken", url: "{base}/broken.json" },
      { id: "not-json", url: "{base}/not-json.json" },
      { id: "missing", url: "{base}/missing.json" },
    ]),
  });
  const snapshots = await service.list();
  expect(snapshots.every((entry) => entry.state === "error")).toBe(true);
  expect(snapshots[0]?.message).toBe(
    "市场清单没有 plugins 数组，无法识别条目。",
  );
  expect(snapshots[1]?.message).toBe("市场清单不是合法 JSON。");
  expect(snapshots[2]?.message).toBe("读取失败（HTTP 404）。");
  expect(snapshots[0]?.entries).toEqual([]);
});

it("无 Content-Length 的超大响应边读边计数，超限立即断流", async () => {
  const state = fixture;
  if (!state) throw new Error("测试服务器未启动。");
  const service = createPluginMarketSourceService({
    sources: sourcesOf([{ id: "big", url: "{base}/big.json" }]),
    limits: { maxBytes: 4_096 },
  });
  const snapshots = await service.list();
  expect(snapshots[0]?.state).toBe("error");
  expect(snapshots[0]?.message).toBe("清单文件超过大小上限。");
  // 客户端在超过上限时立即取消读取：服务器写出远没达到总量就被断开。
  const deadline = Date.now() + 3_000;
  while (!state.bigAborted && Date.now() < deadline)
    await new Promise((resolve) => setTimeout(resolve, 20));
  expect(state.bigAborted).toBe(true);
  expect(state.bigBytes).toBeLessThan(BIG_CHUNKS * BIG_CHUNK_SIZE);
});

it("停用的源只出现在状态里，不发请求", async () => {
  const state = fixture;
  if (!state) throw new Error("测试服务器未启动。");
  const service = createPluginMarketSourceService({
    sources: sourcesOf([
      { id: "off", url: "{base}/claude.json", enabled: false },
      { id: "on", url: "{base}/dsh.json" },
    ]),
  });
  const snapshots = await service.list();
  expect(snapshots[0]).toMatchObject({
    enabled: false,
    state: "disabled",
    kind: null,
    entries: [],
    checkedAt: null,
  });
  expect(state.requests.get("/claude.json")).toBeUndefined();
  expect(state.requests.get("/dsh.json")).toBe(1);
});

it("缓存避免重复拉取；显式刷新会重新读取", async () => {
  const state = fixture;
  if (!state) throw new Error("测试服务器未启动。");
  let clock = 1_000;
  const service = createPluginMarketSourceService({
    sources: sourcesOf([{ id: "claude", url: "{base}/claude.json" }]),
    cacheTtlMs: 60_000,
    now: () => clock,
  });
  await service.list();
  await service.list();
  expect(state.requests.get("/claude.json")).toBe(1);
  clock += 120_000;
  await service.list();
  expect(state.requests.get("/claude.json")).toBe(2);
  await service.list({ refresh: true });
  expect(state.requests.get("/claude.json")).toBe(3);
});

it("配置解析：非法 JSON、缺字段、重复 id、非 http 地址、未知生态都报错", () => {
  expect(parsePluginMarketSources(undefined)).toBeUndefined();
  expect(
    parsePluginMarketSources(
      JSON.stringify([{ id: "a", url: "https://example.com/m.json" }]),
    ),
  ).toEqual([{ id: "a", url: "https://example.com/m.json" }]);
  expect(() => parsePluginMarketSources("not-json")).toThrow(
    /must be a JSON array/,
  );
  expect(() =>
    parsePluginMarketSources(
      JSON.stringify([{ url: "https://example.com/m.json" }]),
    ),
  ).toThrow(/id and url are required/);
  expect(() =>
    parsePluginMarketSources(
      JSON.stringify([{ id: "a", url: "ftp://example.com/m.json" }]),
    ),
  ).toThrow(/url must be http or https/);
  expect(() =>
    parsePluginMarketSources(
      JSON.stringify([
        { id: "a", url: "https://example.com/m.json" },
        { id: "a", url: "https://example.com/n.json" },
      ]),
    ),
  ).toThrow(/duplicate id a/);
  expect(() =>
    parsePluginMarketSources(
      JSON.stringify([
        { id: "a", url: "https://example.com/m.json", kind: "unknown" },
      ]),
    ),
  ).toThrow(/kind must be claude, pi or dsh/);
});

it("支持动态 readSources、probe 校验、invalidate 与 git-subdir 仓库地址归一", async () => {
  const state = fixture;
  if (!state) throw new Error("测试服务器未启动。");
  let dynamicSources: RuntimePluginMarketSourceConfig[] = sourcesOf([
    { id: "claude", url: "{base}/claude.json" },
  ]);
  const service = createPluginMarketSourceService({
    readSources: async () => dynamicSources,
    cacheTtlMs: 60_000,
    fetchText: async (url) => {
      if (url.endsWith("/subdir.json")) {
        return JSON.stringify({
          name: "Subdir Market",
          description: "包含 monorepo 子目录插件",
          owner: { name: "Anthropic" },
          plugins: [
            {
              name: "api-sec",
              description: "API 安全测试",
              source: {
                source: "git-subdir",
                url: "https://github.com/42Crunch-AI/claude-plugins.git",
                path: "plugins/api-security-testing",
                ref: "v1.5.5",
              },
            },
          ],
        });
      }
      const response = await fetch(url);
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      return response.text();
    },
  });

  const probed = await service.probe("https://example.com/subdir.json");
  expect(probed.id.startsWith("ext:example-com-")).toBe(true);
  expect(probed.name).toBe("Subdir Market");
  expect(probed.kind).toBe("claude");
  expect(probed.removable).toBe(true);
  expect(probed.entries[0]?.installUrl).toBe(
    "https://github.com/42Crunch-AI/claude-plugins/tree/v1.5.5/plugins/api-security-testing",
  );
  await expect(service.probe("file:///etc/passwd")).rejects.toThrow(
    /http 或 https/,
  );

  const first = await service.list();
  expect(first).toHaveLength(1);
  expect(first[0]?.name).toBe("claude-demo");
  dynamicSources = [
    ...dynamicSources,
    { id: "dsh", url: `${state.baseUrl}/dsh.json`, removable: true },
  ];
  const second = await service.list();
  expect(second).toHaveLength(2);
  expect(second[1]?.removable).toBe(true);
  service.invalidate();
  const requestsBefore = state.requests.get("/dsh.json") ?? 0;
  await service.list();
  expect((state.requests.get("/dsh.json") ?? 0) > requestsBefore).toBe(true);
});

it("code-ui-host 兼容平铺 workspacePath 与可选 name 参数，避免原协议 400", async () => {
  const { createCodeUiPluginSourceHost } = await import("./code-ui-host.js");
  const addedCalls: Array<{ url: string; name?: string }> = [];
  const removedCalls: string[] = [];
  const updatedCalls: Array<string | undefined> = [];
  const snapshot = {
    id: "ext:team-12345678",
    name: "团队插件源",
    description: null,
    url: "https://team.example.com/marketplace.json",
    declaredKind: null,
    kind: "claude" as const,
    enabled: true,
    removable: true,
    state: "ready" as const,
    entries: [],
    message: null,
    checkedAt: 1_700_000_000_000,
  };
  const handlers = createCodeUiPluginSourceHost({
    localInstance: {
      resolve: async () => ({
        instanceId: "inst-1",
        dataDir: "/tmp/inst-1",
        createdAt: "2026-01-01T00:00:00Z",
      }),
    } as never,
    registry: {} as never,
    marketSources: {
      list: async () => [snapshot],
      add: async (url, name) => {
        addedCalls.push({ url, ...(name ? { name } : {}) });
        return { added: snapshot, sources: [snapshot] };
      },
      remove: async (id) => {
        removedCalls.push(id);
        return { sources: [] };
      },
      update: async (id) => {
        updatedCalls.push(id);
        return { sources: [snapshot] };
      },
    },
  });
  const actor = {
    instanceId: "inst-1",
    accessClientId: "client-1",
    kind: "local" as const,
  };
  const context = {
    instanceId: "inst-1",
    actor,
  };

  // 前端 IPluginManagementService 发送平铺 workspacePath / marketplace 字段
  const updateHandler = handlers["plugin-management.updatePluginMarketplace"];
  const addHandler = handlers["plugin-management.addPluginMarketplace"];
  const removeHandler = handlers["plugin-management.removePluginMarketplace"];
  if (!updateHandler || !addHandler || !removeHandler) {
    throw new Error("市场源 RPC handler 未注册。");
  }
  const updateRes = await updateHandler.call(
    actor,
    [{ workspacePath: "", marketplace: "zcode-plugins-official" }],
    context as never,
  );
  expect(updatedCalls).toEqual(["zcode-plugins-official"]);
  expect(updateRes).toMatchObject({ marketplaces: [{ id: snapshot.id }] });

  await addHandler.call(
    actor,
    [
      {
        workspacePath: "/demo",
        workspaceIdentity: "ws-1",
        source: snapshot.url,
        name: "团队插件源",
      },
    ],
    context as never,
  );
  expect(addedCalls).toEqual([{ url: snapshot.url, name: "团队插件源" }]);

  // 线协议嵌套 workspace 形式同样兼容
  await removeHandler.call(
    actor,
    [
      {
        workspace: { path: "/demo" },
        marketplace: snapshot.id,
      },
    ],
    context as never,
  );
  expect(removedCalls).toEqual([snapshot.id]);
});
