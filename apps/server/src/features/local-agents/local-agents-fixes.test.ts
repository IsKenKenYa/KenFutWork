import { existsSync, readFileSync } from "node:fs";
import http from "node:http";
import { LOCAL_AGENTS_PLUGIN_BUNDLE_NAME } from "@kenfutwork/shared";
import Fastify from "fastify";
import { describe, expect, it } from "vitest";
import {
  createAcpHarnessProvider,
  probeAcpDriverStatus,
} from "../../agent/harness/acp-client.js";
import {
  clearCliProbeCache,
  findLocalCli,
} from "../../agent/harness/cli-detection.js";
import { OPENMAUSBOT_ACP_SPECS } from "../../agent/harness/drivers/acp-specs.js";
import {
  AGENT_HARNESS_PROVIDER_CAPABILITY,
  findRegisteredHarnessProvider,
  type RegisteredHarnessProvider,
} from "../../agent/provider-contract.js";
import {
  LOCAL_AGENTS_PLUGIN_DISABLED_MESSAGE,
  registerGroupChatRoutes,
} from "../../http/group-chats.js";
import {
  AgentRunEventBus,
  CapabilityRegistryImpl,
  ToolRegistryImpl,
} from "../../kernel/context.js";
import { createPiRpcHarnessPlugin } from "../pi-harness/plugin.js";
import {
  PLUGIN_STATE_LIFECYCLE_CAPABILITY,
  type PluginStateLifecycle,
} from "../plugins/state-lifecycle.js";
import type { GroupChatService } from "./group-chat-service.js";
import { createLocalAgentsPlugin } from "./plugin.js";

function startLocalProbeServer() {
  const hits: Array<{
    method: string | undefined;
    url: string | undefined;
    authorization: string | null;
    apiKeyHeader: string | null;
    body: string;
  }> = [];
  const server = http.createServer((req, res) => {
    let body = "";
    req.on("data", (chunk: Buffer) => {
      body += chunk.toString("utf8");
    });
    req.on("end", () => {
      hits.push({
        method: req.method,
        url: req.url,
        authorization: req.headers.authorization
          ? String(req.headers.authorization)
          : null,
        apiKeyHeader: req.headers["x-api-key"]
          ? String(req.headers["x-api-key"])
          : null,
        body,
      });
      res.writeHead(400, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: { message: "probe-stop" } }));
    });
  });
  return new Promise<{
    url: string;
    hits: typeof hits;
    close: () => Promise<void>;
  }>((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      if (!address || typeof address === "string") {
        throw new Error("无法获取回环探测端口。");
      }
      resolve({
        url: `http://127.0.0.1:${address.port}/v1`,
        hits,
        close: () =>
          new Promise<void>((done) => {
            server.close(() => done());
          }),
      });
    });
  });
}

function createFakeContext(deps: {
  app: ReturnType<typeof Fastify>;
  capabilities: CapabilityRegistryImpl;
  tools: ToolRegistryImpl;
  pluginsInstalled: boolean;
  pluginsEnabled: boolean;
}) {
  const cleanups: Array<() => void | Promise<void>> = [];
  const state = {
    installed: deps.pluginsInstalled,
    enabled: deps.pluginsEnabled,
  };
  const services: Record<string, unknown> = {
    capabilities: deps.capabilities,
    tools: deps.tools,
    localAccess: {
      authenticate: async () => ({
        instanceId: "inst-1",
        accessClientId: "client-1",
      }),
    },
    localInstance: {
      getContext: async () => ({ instanceId: "inst-1", accessClientId: null }),
    },
    persistence: {
      forInstance: () => ({
        query: async () => [],
        queryOne: async () => null,
        execute: async () => {},
      }),
    },
    settings: {
      getInstanceSettings: async () => ({
        cliDriverPreferences: {},
        cliDriverProbeCacheTtlMs: 0,
        groupChatMaxActiveMembers: 3,
      }),
    },
    modelProviders: {
      resolveCredentials: async () => null,
    },
    plugins: {
      readPackageInventory: async () => ({
        rootPath: "/tmp/plugins",
        bundled: [],
        installed: state.installed
          ? [
              {
                rootPath: "/tmp/plugins/local-agents",
                record: {
                  id: "local__kenfutwork-local-agents",
                  name: LOCAL_AGENTS_PLUGIN_BUNDLE_NAME,
                  enabled: state.enabled,
                },
              },
            ]
          : [],
      }),
    },
  };
  const ctx = {
    app: deps.app,
    get: (key: string) => services[key],
    tryGet: (key: string) => services[key],
    effect: (fn: () => void | (() => void | Promise<void>)) => {
      const result = fn();
      if (typeof result === "function") cleanups.push(result);
    },
  };
  return { ctx, state, cleanups };
}

describe("Pi 与 Copilot shim 探测修复", () => {
  it("Pi 未安装时 listAgents 诚实返回 available: false", async () => {
    clearCliProbeCache();
    const capabilities = new CapabilityRegistryImpl();
    const plugin = createPiRpcHarnessPlugin({
      command: "nonexistent-kfw-pi-binary-12345",
    });
    plugin.apply({
      get: () => capabilities,
    } as never);
    const registered = capabilities.list<RegisteredHarnessProvider>(
      AGENT_HARNESS_PROVIDER_CAPABILITY,
    )[0]?.value;
    expect(registered?.listAgents).toBeTypeOf("function");
    const agents = await registered?.listAgents?.({ instanceId: "inst-1" });
    expect(agents).toHaveLength(1);
    expect(agents?.[0]).toMatchObject({
      id: "pi-rpc",
      agentRef: "pi-rpc",
      providerId: "pi-rpc",
      iconKind: "pi",
      available: false,
      signedIn: false,
      supportsDirectInvocation: false,
      unavailableReason: "未安装 Pi CLI",
    });
  });

  it("Pi 指向真实可执行文件时 listAgents 返回 available: true 与版本号", async () => {
    clearCliProbeCache();
    const capabilities = new CapabilityRegistryImpl();
    const plugin = createPiRpcHarnessPlugin({
      command: process.execPath,
    });
    plugin.apply({
      get: () => capabilities,
    } as never);
    const registered = capabilities.list<RegisteredHarnessProvider>(
      AGENT_HARNESS_PROVIDER_CAPABILITY,
    )[0]?.value;
    const agents = await registered?.listAgents?.({ instanceId: "inst-1" });
    expect(agents?.[0]).toMatchObject({
      id: "pi-rpc",
      available: true,
      signedIn: true,
      supportsDirectInvocation: true,
      binaryPath: process.execPath,
    });
    expect(agents?.[0]?.version).toMatch(/^v?\d+\./u);
  });

  it("Copilot VS Code copilot-shim 占位器被 validateDetected 判定为不可用", () => {
    const copilot = OPENMAUSBOT_ACP_SPECS.find((item) => item.id === "copilot");
    expect(copilot?.validateDetected).toBeTypeOf("function");
    const shimVerdict = copilot?.validateDetected?.(
      {
        binaryPath:
          "D:\\Program Files\\Microsoft VS Code\\bin\\copilot-shim\\copilot.exe",
        command:
          "D:\\Program Files\\Microsoft VS Code\\bin\\copilot-shim\\copilot.exe",
        prefixArgs: [],
      },
      {},
    );
    expect(shimVerdict?.ok).toBe(false);
    expect(shimVerdict?.reason).toContain("VS Code 占位启动器");

    const realVerdict = copilot?.validateDetected?.(
      {
        binaryPath: "C:\\Tools\\copilot.exe",
        command: "C:\\Tools\\copilot.exe",
        prefixArgs: [],
        version: "1.0.0",
      },
      {},
    );
    expect(realVerdict?.ok).toBe(true);
  });

  it("本机若仅存在 VS Code copilot-shim，probeAcpDriverStatus 返回 available: false", async () => {
    clearCliProbeCache();
    const copilot = OPENMAUSBOT_ACP_SPECS.find((item) => item.id === "copilot");
    if (!copilot) throw new Error("缺少 copilot spec");
    const status = await probeAcpDriverStatus(copilot, { cacheTtlMs: 0 });
    if (
      status.detected &&
      /copilot-shim/iu.test(status.detected.binaryPath) &&
      !status.detected.version
    ) {
      expect(status.available).toBe(false);
      expect(status.signedIn).toBe(false);
      expect(status.unavailableReason).toContain("VS Code");
    }
  });
});

describe("host-provider 注入配置与真实 CLI 联调验证", () => {
  it("deepseek 拒绝 anthropic 协议与缺失模型，并生成隔离临时 DSH_HOME", async () => {
    const deepseek = OPENMAUSBOT_ACP_SPECS.find(
      (item) => item.id === "deepseek",
    );
    expect(deepseek?.prepareHostProviderLaunch).toBeTypeOf("function");
    await expect(
      deepseek?.prepareHostProviderLaunch?.({
        protocol: "anthropic",
        baseUrl: "http://127.0.0.1:1/v1",
        apiKey: "kfw-key",
        model: "claude-x",
        env: {},
      }),
    ).rejects.toThrow("OpenAI 兼容");
    await expect(
      deepseek?.prepareHostProviderLaunch?.({
        protocol: "openai-compatible",
        baseUrl: "http://127.0.0.1:1/v1",
        apiKey: "kfw-key",
        env: {},
      }),
    ).rejects.toThrow("模型 ID");

    const prepared = await deepseek?.prepareHostProviderLaunch?.({
      protocol: "openai-compatible",
      baseUrl: "http://127.0.0.1:9999/v1",
      apiKey: "kfw-secret",
      model: "kfw-model",
      env: {},
    });
    const dshHome = prepared?.env?.DSH_HOME;
    expect(dshHome).toBeTruthy();
    expect(prepared?.env?.DEEPSEEK_API_KEY).toBe("kfw-secret");
    const settingsText = readFileSync(`${dshHome}/settings.yaml`, "utf8");
    expect(settingsText).toContain('"http://127.0.0.1:9999/v1"');
    expect(settingsText).toContain('"kfw-model"');
    await prepared?.cleanup?.();
    expect(existsSync(dshHome ?? "")).toBe(false);
  });

  it("opencode 通过 OPENCODE_CONFIG_CONTENT 注入 OpenAI/Anthropic 并清理继承环境变量", async () => {
    const opencode = OPENMAUSBOT_ACP_SPECS.find(
      (item) => item.id === "opencode",
    );
    expect(opencode?.prepareHostProviderLaunch).toBeTypeOf("function");
    const preparedOpenAi = await opencode?.prepareHostProviderLaunch?.({
      protocol: "openai-compatible",
      baseUrl: "http://127.0.0.1:8888/v1",
      apiKey: "kfw-oc-key",
      model: "kfw-oc-model",
      env: {},
    });
    expect(preparedOpenAi?.unsetEnv).toContain("OPENCODE_API_KEY");
    expect(preparedOpenAi?.unsetEnv).toContain("OPENAI_API_KEY");
    const openAiCfg = JSON.parse(
      preparedOpenAi?.env?.OPENCODE_CONFIG_CONTENT ?? "{}",
    );
    expect(openAiCfg.model).toBe("kenfutwork/kfw-oc-model");
    expect(openAiCfg.provider.kenfutwork.npm).toBe("@ai-sdk/openai-compatible");
    expect(openAiCfg.provider.kenfutwork.options.baseURL).toBe(
      "http://127.0.0.1:8888/v1",
    );

    const preparedAnthropic = await opencode?.prepareHostProviderLaunch?.({
      protocol: "anthropic",
      baseUrl: "http://127.0.0.1:7777/v1",
      apiKey: "kfw-anth-key",
      model: "claude-probe",
      env: {},
    });
    const anthCfg = JSON.parse(
      preparedAnthropic?.env?.OPENCODE_CONFIG_CONTENT ?? "{}",
    );
    expect(anthCfg.provider.kenfutwork.npm).toBe("@ai-sdk/anthropic");
    expect(
      opencode?.formatModelWireValue?.("claude-probe", "host-provider"),
    ).toBe("kenfutwork/claude-probe");
    expect(
      opencode?.formatModelWireValue?.("opencode/big-pickle", "native"),
    ).toBe("opencode/big-pickle");
  });

  it("真实 DeepSeek Harness 与 OpenCode 走 host-provider 时确实请求宿主注入端点与模型", {
    timeout: 60_000,
  }, async () => {
    const dshCli = await findLocalCli({ names: ["dsh"], cacheTtlMs: 0 });
    const ocCli = await findLocalCli({ names: ["opencode"], cacheTtlMs: 0 });
    const probe = await startLocalProbeServer();
    try {
      const makeCtx = (id: string) => ({
        systemPrompt: "Test",
        runId: `run-${id}`,
        sessionId: `sess-${id}`,
        conversationId: `conv-${id}`,
        tools: { catalog: [], execute: async () => ({}) },
      });

      if (dshCli) {
        probe.hits.length = 0;
        const spec = OPENMAUSBOT_ACP_SPECS.find(
          (item) => item.id === "deepseek",
        );
        if (!spec) throw new Error("缺少 deepseek spec");
        const provider = createAcpHarnessProvider(spec, () => ({
          authMode: "host-provider",
          hostProvider: {
            baseUrl: probe.url,
            apiKey: "kfw-dsh-token",
            model: "kfw-dsh-model",
            protocol: "openai-compatible",
          },
        }));
        const session = await provider.open(makeCtx("dsh"));
        try {
          for await (const ev of session.stream({
            messages: [{ content: "Reply OK" }],
          })) {
            if (ev.type === "run.failed" || ev.type === "run.completed") break;
          }
        } finally {
          await session.release?.();
        }
        expect(probe.hits.length).toBeGreaterThan(0);
        expect(probe.hits[0]?.url).toBe("/v1/chat/completions");
        expect(probe.hits[0]?.authorization).toBe("Bearer kfw-dsh-token");
        expect(JSON.parse(probe.hits[0]?.body ?? "{}").model).toBe(
          "kfw-dsh-model",
        );
      }

      if (ocCli) {
        probe.hits.length = 0;
        const spec = OPENMAUSBOT_ACP_SPECS.find(
          (item) => item.id === "opencode",
        );
        if (!spec) throw new Error("缺少 opencode spec");
        const provider = createAcpHarnessProvider(spec, () => ({
          authMode: "host-provider",
          hostProvider: {
            baseUrl: probe.url,
            apiKey: "kfw-oc-token",
            model: "kfw-oc-model",
            protocol: "openai-compatible",
          },
        }));
        const session = await provider.open(makeCtx("oc"));
        try {
          for await (const ev of session.stream({
            messages: [{ content: "Reply OK" }],
          })) {
            if (ev.type === "run.failed" || ev.type === "run.completed") break;
          }
        } finally {
          await session.release?.();
        }
        expect(probe.hits.length).toBeGreaterThan(0);
        expect(probe.hits[0]?.url).toBe("/v1/chat/completions");
        expect(probe.hits[0]?.authorization).toBe("Bearer kfw-oc-token");
        expect(JSON.parse(probe.hits[0]?.body ?? "{}").model).toBe(
          "kfw-oc-model",
        );
      }
    } finally {
      await probe.close();
    }
  });
});

describe("kenfutwork-local-agents 插件卸载/停用门控", () => {
  it("卸载或停用后撤销外部驱动与派发工具，保留历史读取并拒绝继续对话", async () => {
    const app = Fastify();
    const capabilities = new CapabilityRegistryImpl();
    const tools = new ToolRegistryImpl(new AgentRunEventBus());
    const { ctx, state } = createFakeContext({
      app,
      capabilities,
      tools,
      pluginsInstalled: true,
      pluginsEnabled: true,
    });
    const plugin = createLocalAgentsPlugin();
    plugin.apply(ctx as never);
    // 等待异步启动库存检查提交。
    await new Promise((resolve) => setTimeout(resolve, 20));

    expect(
      findRegisteredHarnessProvider(
        capabilities
          .list<RegisteredHarnessProvider>(AGENT_HARNESS_PROVIDER_CAPABILITY)
          .map((item) => item.value),
        "deepseek:default",
      ),
    ).toBeDefined();

    const lifecycle = capabilities.list<PluginStateLifecycle>(
      PLUGIN_STATE_LIFECYCLE_CAPABILITY,
    )[0]?.value;
    expect(lifecycle).toBeDefined();

    const previousRecord = {
      id: "local__kenfutwork-local-agents",
      name: LOCAL_AGENTS_PLUGIN_BUNDLE_NAME,
      enabled: true,
    } as never;

    // 模拟卸载
    state.installed = false;
    state.enabled = false;
    await lifecycle?.onStateRevoking?.({
      reason: "uninstall",
      previous: previousRecord,
      current: null,
    });
    lifecycle?.afterStateChanged?.({
      reason: "uninstall",
      previous: previousRecord,
      current: null,
    });

    expect(
      capabilities.list<RegisteredHarnessProvider>(
        AGENT_HARNESS_PROVIDER_CAPABILITY,
      ),
    ).toHaveLength(0);

    // 模拟重新安装启用
    state.installed = true;
    state.enabled = true;
    lifecycle?.afterStateChanged?.({
      reason: "install",
      previous: null,
      current: previousRecord,
    });
    expect(
      findRegisteredHarnessProvider(
        capabilities
          .list<RegisteredHarnessProvider>(AGENT_HARNESS_PROVIDER_CAPABILITY)
          .map((item) => item.value),
        "opencode:default",
      ),
    ).toBeDefined();

    // 模拟停用
    state.enabled = false;
    await lifecycle?.onStateRevoking?.({
      reason: "disable",
      previous: previousRecord,
      current: {
        ...(previousRecord as object),
        enabled: false,
      } as never,
    });
    expect(
      capabilities.list<RegisteredHarnessProvider>(
        AGENT_HARNESS_PROVIDER_CAPABILITY,
      ),
    ).toHaveLength(0);

    await app.close();
  });

  it("群聊路由在插件禁用时保留历史列表、停止与删除，拒绝新建群聊、改绑与发消息", async () => {
    const app = Fastify();
    let enabled = false;
    let dispatched = 0;
    let deleted = false;
    const historyItem = {
      id: "11111111-1111-4111-8111-111111111111",
      projectId: "22222222-2222-4222-8222-222222222222",
      title: "历史群聊",
      conversationKind: "group" as const,
      agentRef: null,
      groupAdminAgentRef: "deepseek:default",
      groupMembers: [
        {
          agentRef: "deepseek:default",
          displayName: "DeepSeek Harness",
          iconKind: "deepseek" as const,
          role: "admin" as const,
        },
        {
          agentRef: "opencode:default",
          displayName: "OpenCode",
          iconKind: "opencode" as const,
          role: "member" as const,
        },
      ],
      updatedAt: "2026-12-24T08:00:00.000Z",
    };
    const service: GroupChatService = {
      listConversations: async () => [historyItem],
      getConversation: async (_actor, id) =>
        id === historyItem.id ? historyItem : null,
      createGroupChat: async () => historyItem,
      setSingleConversationAgent: async () => historyItem,
      recordAndResolveGroupMessage: async () => ({
        id: "msg-1",
        sendId: "send-1",
        targets: ["deepseek:default"],
        replayed: false,
      }),
      deleteGroupChat: async () => {
        deleted = true;
        return true;
      },
      updateGroupChat: async (_actor, id, patch) =>
        id === historyItem.id
          ? {
              ...historyItem,
              ...(patch.title !== undefined ? { title: patch.title } : {}),
              ...(patch.pinned !== undefined ? { pinned: patch.pinned } : {}),
              ...(patch.archived !== undefined
                ? { archived: patch.archived }
                : {}),
              ...(patch.unread !== undefined ? { unread: patch.unread } : {}),
            }
          : null,
    };
    registerGroupChatRoutes(app, {
      localAccess: {
        authenticate: async () => ({
          instanceId: "inst-1",
          accessClientId: "client-1",
        }),
      },
      service,
      ensureEnabled: () => enabled,
      dispatchTargets: async () => {
        dispatched += 1;
        return ["run-1"];
      },
    });

    const listRes = await app.inject({
      method: "GET",
      url: "/api/conversations/agents",
    });
    expect(listRes.statusCode).toBe(200);
    expect(listRes.json().conversations).toHaveLength(1);

    const createRes = await app.inject({
      method: "POST",
      url: "/api/group-chats",
      payload: {
        title: "新群聊",
        adminAgentRef: "deepseek:default",
        members: historyItem.groupMembers,
      },
    });
    expect(createRes.statusCode).toBe(409);
    expect(createRes.json().error.code).toBe("plugin_disabled");
    expect(createRes.json().error.message).toBe(
      LOCAL_AGENTS_PLUGIN_DISABLED_MESSAGE,
    );

    const patchRes = await app.inject({
      method: "PATCH",
      url: `/api/conversations/${historyItem.id}/agent`,
      payload: { agentRef: "opencode:default" },
    });
    expect(patchRes.statusCode).toBe(409);
    expect(patchRes.json().error.code).toBe("plugin_disabled");

    const msgRes = await app.inject({
      method: "POST",
      url: `/api/group-chats/${historyItem.id}/messages`,
      payload: { content: "继续聊" },
    });
    expect(msgRes.statusCode).toBe(409);
    expect(msgRes.json().error.code).toBe("plugin_disabled");
    expect(dispatched).toBe(0);

    const stopRes = await app.inject({
      method: "POST",
      url: `/api/group-chats/${historyItem.id}/stop`,
    });
    expect(stopRes.statusCode).toBe(200);

    const delRes = await app.inject({
      method: "DELETE",
      url: `/api/group-chats/${historyItem.id}`,
    });
    expect(delRes.statusCode).toBe(200);
    expect(deleted).toBe(true);

    // 重新启用后恢复发消息
    enabled = true;
    const enabledMsgRes = await app.inject({
      method: "POST",
      url: `/api/group-chats/${historyItem.id}/messages`,
      payload: { content: "恢复后继续聊" },
    });
    expect(enabledMsgRes.statusCode).toBe(200);
    expect(dispatched).toBe(1);

    await app.close();
  });
});
