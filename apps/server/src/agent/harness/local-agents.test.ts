import { describe, expect, it } from "vitest";
import { findRegisteredHarnessProvider } from "../provider-contract.js";
import {
  buildDefaultHostProviderEnv,
  parseAcpPromptUsage,
  resolveCliRequestedModel,
} from "./acp-client.js";
import { createOpenMausBotLocalDrivers } from "./drivers/local-agent-registry.js";

describe("local-agent-registry & acp-client", () => {
  it("注册与 OpenMausBot Apache-2.0 一致的全部本机 CLI 驱动", () => {
    const drivers = createOpenMausBotLocalDrivers();
    const ids = drivers.map((entry) => entry.id);
    expect(ids).toContain("deepseek");
    expect(ids).toContain("opencode");
    expect(ids).toContain("command-code");
    expect(ids).toContain("antigravity");
    expect(ids).toContain("claude-code");
    expect(ids).toContain("codex");
    expect(ids).toContain("qoder");
    expect(ids).toContain("grok");
    expect(ids).toContain("gemini");
    expect(ids).toContain("qwen");
    expect(ids).toContain("kimi");
    expect(ids).toContain("hermes");
    expect(ids).toContain("custom-acp");
    expect(ids).toContain("muse-code");
    expect(ids).not.toContain("grok-build");

    const resolved = findRegisteredHarnessProvider(drivers, "opencode:default");
    expect(resolved?.id).toBe("opencode");
    expect(findRegisteredHarnessProvider(drivers, "unknown:x")).toBeUndefined();
  });

  it("正确解析 ACP prompt token 用量（含 exclusive 缓存读口径）", () => {
    expect(
      parseAcpPromptUsage({
        usage: {
          inputTokens: 100,
          outputTokens: 25,
          cachedReadTokens: 40,
          totalTokens: 165,
        },
      }),
    ).toEqual({
      inputTokens: 140,
      outputTokens: 25,
      cachedInputTokens: 40,
    });
    expect(parseAcpPromptUsage({})).toBeNull();
  });

  it("native 模式不拿 KenFutWork 模型覆盖 Agent 自有配置，host-provider 模式按优先级选用模型", () => {
    expect(
      resolveCliRequestedModel({
        authMode: "native",
        hostProviderModel: "gpt-4o",
        routeModel: "deepseek-chat",
      }),
    ).toBeUndefined();
    expect(
      resolveCliRequestedModel({
        authMode: "native",
        preferenceModel: "claude-sonnet-4",
        routeModel: "deepseek-chat",
      }),
    ).toBe("claude-sonnet-4");
    expect(
      resolveCliRequestedModel({
        authMode: "host-provider",
        preferenceModel: "glm-4.5",
        hostProviderModel: "gpt-4o",
        routeModel: "deepseek-chat",
      }),
    ).toBe("glm-4.5");
    expect(
      resolveCliRequestedModel({
        authMode: "host-provider",
        hostProviderModel: "gpt-4o",
        routeModel: "deepseek-chat",
      }),
    ).toBe("gpt-4o");
    expect(
      resolveCliRequestedModel({
        authMode: "host-provider",
        routeModel: "deepseek-chat",
      }),
    ).toBe("deepseek-chat");
  });

  it("通用宿主供应商环境变量映射按协议隔离 Anthropic 与 OpenAI 兼容变量", () => {
    expect(
      buildDefaultHostProviderEnv({
        protocol: "anthropic",
        apiKey: "sk-ant-test",
        baseUrl: "https://api.example.com/anthropic",
      }),
    ).toEqual({
      ANTHROPIC_API_KEY: "sk-ant-test",
      ANTHROPIC_BASE_URL: "https://api.example.com/anthropic",
    });
    expect(
      buildDefaultHostProviderEnv({
        protocol: "openai-compatible",
        apiKey: "sk-oai-test",
        baseUrl: "https://api.example.com/v1",
      }),
    ).toEqual({
      OPENAI_API_KEY: "sk-oai-test",
      OPENAI_BASE_URL: "https://api.example.com/v1",
    });
  });

  it("切换为 KenFutWork 模型但未绑定供应商实例时，探测结果为不可用并给出明确原因", async () => {
    const drivers = createOpenMausBotLocalDrivers({
      readPreference: async () => ({ authMode: "host-provider" }),
      readHostProvider: async () => undefined,
    });
    const customAcp = drivers.find((entry) => entry.id === "custom-acp");
    expect(customAcp?.listAgents).toBeDefined();
    // 指向当前 Node 二进制确保可执行文件存在，只验证缺少供应商时的可用性拦截。
    const withNode = createOpenMausBotLocalDrivers({
      readPreference: async () => ({
        authMode: "host-provider",
        cliPath: process.execPath,
      }),
      readHostProvider: async () => undefined,
    });
    const acp = withNode.find((entry) => entry.id === "custom-acp");
    const list = await acp?.listAgents?.({ instanceId: "inst-1" });
    expect(list?.[0]?.available).toBe(false);
    expect(list?.[0]?.unavailableReason).toContain("KenFutWork 模型");
  });
});
