import type { PluginMarketEntry } from "@kenfutwork/shared";
import { describe, expect, it } from "vitest";
import { AGENT_HARNESS_PROVIDER_CAPABILITY } from "../../agent/provider-contract.js";
import type { ServerEnv } from "../../config/env.js";
import { composePlugins } from "../../kernel/compose.js";
import type { PluginRegistryService } from "../plugins/plugin-registry-service.js";
import { createMausbotClient } from "./client.js";
import { createMausbotHarnessProvider } from "./provider.js";

/**
 * 真实 MausBot 端到端验收（默认跳过；需本机运行 `openmausbot serve` 且配置了可用模型）。
 * 运行：KENFUTWORK_MAUSBOT_IT=1 pnpm --filter @kenfutwork/server exec vitest run mausbot.integration
 */
const ENABLED = process.env.KENFUTWORK_MAUSBOT_IT === "1";
const INSTANCE_ID = "11111111-1111-4111-8111-111111111111";

function pluginRegistry(): PluginRegistryService {
  const entry: PluginMarketEntry = {
    id: "bundled__kenfutwork-mausbot",
    name: "kenfutwork-mausbot",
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
  };
  return {
    list: async () => [entry],
    readPluginStorageValue: async () => null,
  } as unknown as PluginRegistryService;
}

describe.skipIf(!ENABLED)("MausBot 真实端到端（integration）", () => {
  it("读取真实 Bot 列表并把主输入消息送达 Bot，收到正文回复", async () => {
    const client = createMausbotClient({ plugins: pluginRegistry() });
    const bots = await client.listAgents(INSTANCE_ID);
    expect(bots.length).toBeGreaterThan(0);
    const bot = bots[0];
    if (!bot) throw new Error("MausBot 没有可用 Bot");
    const provider = createMausbotHarnessProvider({
      client,
      pollIntervalMs: 300,
    });
    const session = await provider.open({
      systemPrompt: "",
      instanceId: INSTANCE_ID,
      harnessId: `mausbot:${bot.id}`,
      runId: "run-mausbot-it-0001",
      sessionId: "session-mausbot-it",
      conversationId: "conversation-mausbot-it",
      tools: { catalog: [], execute: async () => ({}) },
    });
    const events: Array<Record<string, unknown>> = [];
    for await (const event of session.stream({
      messages: [{ content: "请用一句话确认已收到这条验收消息" }],
    })) {
      events.push(event as Record<string, unknown>);
    }
    expect(events[0]?.type).toBe("run.started");
    expect(events.some((event) => event.type === "message.delta")).toBe(true);
    expect(events.at(-1)?.type).toBe("run.completed");
    expect(
      events
        .filter((event) => event.type === "message.delta")
        .map((event) => String(event.delta ?? ""))
        .join("\n").length,
    ).toBeGreaterThan(0);
  }, 120_000);

  it("内核注册 MausBot 多智能体驱动并通过列表暴露真实 Bot", async () => {
    const env = {
      agentBackendMode: "state",
      agentModel: "test-model",
      port: 0,
      version: "test",
      webOrigin: "http://localhost:3000",
    } as ServerEnv;
    const { createMausbotPlugin } = await import("./plugin.js");
    const kernel = composePlugins(env, [createMausbotPlugin()], {
      overrides: { plugins: pluginRegistry() },
    });
    try {
      const providers = kernel.get("capabilities").list<{
        id: string;
        listAgents?: (context: {
          instanceId: string;
        }) => Promise<Array<{ id: string; displayName: string }>>;
      }>(AGENT_HARNESS_PROVIDER_CAPABILITY);
      const mausbot = providers.find((entry) => entry.id === "mausbot");
      expect(mausbot).toBeTruthy();
      const agents = await mausbot?.value.listAgents?.({
        instanceId: INSTANCE_ID,
      });
      expect(agents && agents.length > 0).toBe(true);
      expect(agents?.[0]?.id).toBeTruthy();
    } finally {
      kernel.dispose();
    }
  });
});
