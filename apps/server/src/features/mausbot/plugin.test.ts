import type { PluginMarketEntry } from "@kenfutwork/shared";
import { describe, expect, it, vi } from "vitest";
import { AGENT_HARNESS_PROVIDER_CAPABILITY } from "../../agent/provider-contract.js";
import type { ServerEnv } from "../../config/env.js";
import { composePlugins } from "../../kernel/compose.js";
import type { PluginRegistryService } from "../plugins/plugin-registry-service.js";
import { createMausbotPlugin } from "./plugin.js";

const INSTANCE_ID = "11111111-1111-4111-8111-111111111111";

function env(): ServerEnv {
  return {
    agentBackendMode: "state",
    agentModel: "test-model",
    port: 0,
    version: "test",
    webOrigin: "http://localhost:3000",
  } as ServerEnv;
}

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

describe("MausBot 智能体宿主适配插件", () => {
  it("注册多智能体驱动，并把真实接口返回的 Bot 映射为可选智能体", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string | URL) => {
        const url = String(input);
        if (url.endsWith("/api/health"))
          return new Response(JSON.stringify({ app: "openmausbot" }), {
            status: 200,
            headers: { "content-type": "application/json" },
          });
        if (url.endsWith("/api/bots?messages=0"))
          return new Response(
            JSON.stringify({
              bots: [
                {
                  id: "bot-1",
                  name: "Lead",
                  title: "负责人",
                  description: "编排工作",
                  threadId: "task-1",
                  busy: false,
                  activity: "idle",
                },
              ],
            }),
            { status: 200, headers: { "content-type": "application/json" } },
          );
        return new Response("{}", { status: 404 });
      }),
    );
    const kernel = composePlugins(env(), [createMausbotPlugin()], {
      overrides: { plugins: pluginRegistry() },
    });
    try {
      const providers = kernel.get("capabilities").list<{
        id: string;
        capabilities: Record<string, unknown>;
        listAgents?: (context: {
          instanceId: string;
        }) => Promise<Array<{ id: string; displayName: string }>>;
      }>(AGENT_HARNESS_PROVIDER_CAPABILITY);
      const mausbot = providers.find((entry) => entry.id === "mausbot");
      expect(mausbot?.value.capabilities).toMatchObject({
        context: "native",
        nativeTools: false,
      });
      expect(
        await mausbot?.value.listAgents?.({ instanceId: INSTANCE_ID }),
      ).toEqual([
        {
          id: "bot-1",
          displayName: "Lead · 负责人",
          description: "编排工作",
        },
      ]);
    } finally {
      kernel.dispose();
      vi.unstubAllGlobals();
    }
  });
});
