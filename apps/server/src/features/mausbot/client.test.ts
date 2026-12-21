import type { PluginMarketEntry } from "@kenfutwork/shared";
import { describe, expect, it, vi } from "vitest";
import type { PluginRegistryService } from "../plugins/plugin-registry-service.js";
import {
  createMausbotClient,
  MAUSBOT_DEFAULT_ORIGIN,
  MAUSBOT_PLUGIN_NAME,
  MAUSBOT_TOKEN_STORAGE_KEY,
} from "./client.js";

const INSTANCE_ID = "11111111-1111-4111-8111-111111111111";

function pluginEntry(
  overrides: Partial<PluginMarketEntry> = {},
): PluginMarketEntry {
  return {
    id: "bundled__kenfutwork-mausbot",
    name: MAUSBOT_PLUGIN_NAME,
    title: "MausBot 团队",
    description: "",
    source: "builtin",
    repositoryUrl: null,
    headSha: null,
    installability: "verified",
    category: "工具与集成",
    system: false,
    installed: true,
    enabled: true,
    scope: "shared",
    ui: [],
    cards: [],
    ...overrides,
  };
}

function pluginRegistry(options: {
  entries?: PluginMarketEntry[];
  token?: string | null;
}): {
  registry: PluginRegistryService;
  storageCalls: Array<{ pluginId: string; instanceId: string; key: string }>;
} {
  const storageCalls: Array<{
    pluginId: string;
    instanceId: string;
    key: string;
  }> = [];
  const registry = {
    list: async () => options.entries ?? [pluginEntry()],
    readPluginStorageValue: async (input: {
      pluginId: string;
      instanceId: string;
      key: string;
    }) => {
      storageCalls.push(input);
      if (input.key !== MAUSBOT_TOKEN_STORAGE_KEY) return null;
      return options.token ?? null;
    },
  } as unknown as PluginRegistryService;
  return { registry, storageCalls };
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

describe("MausBot 本机 HTTP 客户端", () => {
  it("插件未安装或停用时不暴露 Bot，连接给出可读拒绝", async () => {
    const calls: Array<{ pluginId: string; instanceId: string; key: string }> =
      [];
    const disabled = {
      list: async () => [pluginEntry({ enabled: false })],
      readPluginStorageValue: async (input: {
        pluginId: string;
        instanceId: string;
        key: string;
      }) => {
        calls.push(input);
        return "unused";
      },
    } as unknown as PluginRegistryService;
    const client = createMausbotClient({
      plugins: disabled,
      fetchImpl: vi.fn() as unknown as typeof fetch,
    });
    expect(await client.listAgents(INSTANCE_ID)).toEqual([]);
    await expect(client.connect(INSTANCE_ID)).rejects.toThrow(/未安装或未启用/);
    expect(calls).toEqual([]);
  });

  it("有令牌时按默认端口连接并带 Bearer 头，消息与回复映射完整", async () => {
    const { registry } = pluginRegistry({ token: "  tok-1  " });
    const requests: Array<{
      url: string;
      method: string;
      authorization: string | null;
      body: unknown;
    }> = [];
    const fetchImpl = vi.fn(async (input: string | URL, init?: RequestInit) => {
      const url = String(input);
      const headers = init?.headers as Record<string, string> | undefined;
      requests.push({
        url,
        method: init?.method ?? "GET",
        authorization: headers?.authorization ?? null,
        body:
          typeof init?.body === "string" ? JSON.parse(init.body) : undefined,
      });
      if (url.endsWith("/api/health"))
        return jsonResponse({ app: "openmausbot" });
      if (url.endsWith("/api/bots?messages=0"))
        return jsonResponse({
          bots: [
            {
              id: "bot-1",
              name: "Lead",
              title: "负责人",
              description: "编排任务",
              threadId: "task-1",
              busy: false,
              activity: "idle",
            },
          ],
        });
      if (url.includes("/api/threads/task-1/messages"))
        return jsonResponse({
          messages: [
            {
              id: "m-1",
              role: "user",
              kind: "text",
              text: "做点事",
              at: "2026-12-21T00:00:00.000Z",
            },
            {
              id: "m-2",
              role: "bot",
              kind: "text",
              text: "做完了",
              at: "2026-12-21T00:00:01.000Z",
            },
          ],
        });
      if (url.endsWith("/api/bots/bot-1/messages"))
        return jsonResponse({ message: { id: "m-3" } });
      if (url.endsWith("/api/bots/bot-1/interrupt")) return jsonResponse({});
      return jsonResponse({ error: "not found" }, 404);
    }) as unknown as typeof fetch;
    const client = createMausbotClient({ plugins: registry, fetchImpl });

    const bots = await client.listAgents(INSTANCE_ID);
    expect(bots).toEqual([
      {
        id: "bot-1",
        name: "Lead",
        title: "负责人",
        description: "编排任务",
        threadId: "task-1",
        busy: false,
        activity: "idle",
      },
    ]);
    const session = await client.connect(INSTANCE_ID);
    const messages = await session.getThreadMessages("task-1", 50);
    expect(messages.map((message) => message.key)).toEqual(["m-1", "m-2"]);
    await session.sendBotMessage({
      botId: "bot-1",
      text: "请整理",
      threadId: "task-1",
      sendId: "kfw_run-1",
    });
    expect(
      requests.every((request) => request.authorization === "Bearer tok-1"),
    ).toBe(true);
    expect(
      requests.every((request) =>
        request.url.startsWith(MAUSBOT_DEFAULT_ORIGIN),
      ),
    ).toBe(true);
    expect(requests.find((request) => request.method === "POST")?.body).toEqual(
      {
        text: "请整理",
        threadId: "task-1",
        sendId: "kfw_run-1",
      },
    );
    expect(JSON.stringify(bots)).not.toContain("tok-1");
  });

  it("无令牌时按端口顺序探测，只向已确认的 MausBot 发送请求", async () => {
    const { registry } = pluginRegistry({ token: null });
    const urls: string[] = [];
    const fetchImpl = vi.fn(async (input: string | URL, init?: RequestInit) => {
      const url = String(input);
      urls.push(url);
      if (url.endsWith("/api/health")) {
        return url.startsWith("http://127.0.0.1:18799")
          ? jsonResponse({ app: "openmausbot" })
          : jsonResponse({ app: "other" });
      }
      if (url === "http://127.0.0.1:18799/api/bots?messages=0")
        return jsonResponse({ bots: [] });
      expect(init?.headers).not.toHaveProperty("authorization");
      return jsonResponse({}, 404);
    }) as unknown as typeof fetch;
    const client = createMausbotClient({ plugins: registry, fetchImpl });
    expect(await client.listAgents(INSTANCE_ID)).toEqual([]);
    expect(urls).toEqual([
      "http://127.0.0.1:8799/api/health",
      "http://127.0.0.1:18799/api/health",
      "http://127.0.0.1:18799/api/bots?messages=0",
    ]);
  });

  it("有令牌但未启动时只连默认端口，403 报错不泄漏令牌", async () => {
    const { registry } = pluginRegistry({ token: "secret-token" });
    const urls: string[] = [];
    const fetchImpl = vi.fn(
      async (input: string | URL, _init?: RequestInit) => {
        const url = String(input);
        urls.push(url);
        if (url.endsWith("/api/health"))
          return jsonResponse({ app: "openmausbot" });
        if (url.endsWith("/api/bots?messages=0"))
          return jsonResponse({ error: "forbidden" }, 403);
        return jsonResponse({}, 404);
      },
    ) as unknown as typeof fetch;
    const client = createMausbotClient({ plugins: registry, fetchImpl });
    const error = await client
      .listAgents(INSTANCE_ID)
      .catch((caught) => caught);
    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toContain("检查令牌");
    expect((error as Error).message).not.toContain("secret-token");
    expect(urls.every((url) => url.startsWith(MAUSBOT_DEFAULT_ORIGIN))).toBe(
      true,
    );
    expect(
      urls.every((url) => !url.includes("18799") && !url.includes("28799")),
    ).toBe(true);
  });

  it("无令牌遇到 403 时提示到侧边栏面板填写令牌", async () => {
    const { registry } = pluginRegistry({ token: null });
    const fetchImpl = vi.fn(async (input: string | URL) => {
      const url = String(input);
      if (url.endsWith("/api/health"))
        return jsonResponse({ app: "openmausbot" });
      if (url.endsWith("/api/bots?messages=0"))
        return jsonResponse({ error: "forbidden" }, 403);
      return jsonResponse({}, 404);
    }) as unknown as typeof fetch;
    const client = createMausbotClient({ plugins: registry, fetchImpl });
    await expect(client.listAgents(INSTANCE_ID)).rejects.toThrow(
      /侧边栏.*面板填写令牌/,
    );
  });
});
