import { describe, expect, it } from "vitest";
import {
  normalizeProviderBaseUrl,
  providerChatTarget,
  providerModelTarget,
} from "./base-url.js";

it.each([
  "v1/messages",
  "v1beta/models/test:generateContent",
  "v1/chat/completions",
])("媒体继承完整对话地址 %s 时保留网关前缀", (path) => {
  const target = providerModelTarget(
    {
      protocol: "anthropic",
      baseUrl: "https://relay.example.test/gateway/" + path,
    },
    {
      id: "draw",
      name: "绘图",
      capability: "image",
      mediaProtocol: "openai-compatible",
    },
  );
  expect(target.baseUrl).toBe("https://relay.example.test/gateway/v1");
});

it("同一网关可用 Gemini 绘图、OpenAI 视频和指定的媒体地址", () => {
  const instance = {
    protocol: "gemini" as const,
    baseUrl: "https://relay.example.test/v1beta",
  };
  const model = { id: "draw", name: "绘图", capability: "image" as const };
  expect(providerModelTarget(instance, model)).toMatchObject({
    protocol: "google-image",
    baseUrl: "https://relay.example.test",
  });
  expect(
    providerModelTarget(instance, { ...model, capability: "video" }),
  ).toMatchObject({
    protocol: "openai-compatible",
    baseUrl: "https://relay.example.test/v1",
  });
  expect(
    providerModelTarget(
      {
        ...instance,
        compat: { mediaBaseUrl: "https://relay.example.test/api/v3" },
      },
      { ...model, mediaProtocol: "volces" },
    ),
  ).toMatchObject({
    protocol: "volces",
    baseUrl: "https://relay.example.test/api/v3",
  });
});

it("同一网关的完整接口地址可用于其他对话协议且保留网关前缀", () => {
  const base = "https://example.test/relay/v1/chat/completions";
  expect(providerChatTarget("anthropic", base)).toEqual({
    protocol: "anthropic",
    baseUrl: "https://example.test/relay",
  });
  expect(providerChatTarget("gemini", base).baseUrl).toBe(
    "https://example.test/relay",
  );
  expect(providerChatTarget("responses", base)).toEqual({
    protocol: "openai-compatible",
    baseUrl: "https://example.test/relay/v1",
    useResponsesApi: true,
  });
  expect(
    providerChatTarget("completions", "https://example.test/v1beta"),
  ).toEqual({
    protocol: "openai-compatible",
    baseUrl: "https://example.test/v1",
    useResponsesApi: false,
  });
});

describe("normalizeProviderBaseUrl", () => {
  it("OpenAI 兼容协议同时兼容根域名、/v1、完整 chat/responses/models 端点与 # 强制原路径", () => {
    expect(
      normalizeProviderBaseUrl(
        "openai-compatible",
        "https://relay.example.test",
        {
          ensureOpenAiV1: true,
        },
      ),
    ).toBe("https://relay.example.test/v1");
    expect(
      normalizeProviderBaseUrl(
        "openai-compatible",
        "https://relay.example.test/v1",
        {
          ensureOpenAiV1: true,
        },
      ),
    ).toBe("https://relay.example.test/v1");
    expect(
      normalizeProviderBaseUrl(
        "openai-compatible",
        "https://relay.example.test/v1/chat/completions",
        { ensureOpenAiV1: true },
      ),
    ).toBe("https://relay.example.test/v1");
    expect(
      normalizeProviderBaseUrl(
        "openai-compatible",
        "https://relay.example.test/chat/completions",
        { ensureOpenAiV1: true },
      ),
    ).toBe("https://relay.example.test/v1");
    expect(
      normalizeProviderBaseUrl(
        "openai-compatible",
        "https://relay.example.test/v1/responses",
        { ensureOpenAiV1: true },
      ),
    ).toBe("https://relay.example.test/v1");
    expect(
      normalizeProviderBaseUrl(
        "openai-compatible",
        "https://open.bigmodel.cn/api/paas/v4/chat/completions",
        { ensureOpenAiV1: true },
      ),
    ).toBe("https://open.bigmodel.cn/api/paas/v4");
    expect(
      normalizeProviderBaseUrl(
        "openai-compatible",
        "https://relay.example.test/custom#",
        {
          ensureOpenAiV1: true,
        },
      ),
    ).toBe("https://relay.example.test/custom");
  });

  it("Anthropic 与 Gemini 兼容根域名、版本前缀及完整端点", () => {
    expect(
      normalizeProviderBaseUrl(
        "anthropic",
        "https://api.anthropic.com/v1/messages",
      ),
    ).toBe("https://api.anthropic.com");
    expect(
      normalizeProviderBaseUrl("anthropic", "https://api.anthropic.com/v1"),
    ).toBe("https://api.anthropic.com");
    expect(
      normalizeProviderBaseUrl("anthropic", "https://api.anthropic.com"),
    ).toBe("https://api.anthropic.com");
    expect(
      normalizeProviderBaseUrl(
        "gemini",
        "https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-pro:generateContent",
      ),
    ).toBe("https://generativelanguage.googleapis.com");
    expect(
      normalizeProviderBaseUrl(
        "gemini",
        "https://generativelanguage.googleapis.com/v1beta",
      ),
    ).toBe("https://generativelanguage.googleapis.com");
  });

  it("创作媒体协议剥离完整生成端点并保留基础路径", () => {
    expect(
      normalizeProviderBaseUrl(
        "apimart",
        "https://api.apimart.ai/v1/images/generations",
      ),
    ).toBe("https://api.apimart.ai");
    expect(
      normalizeProviderBaseUrl(
        "volces",
        "https://ark.cn-beijing.volces.com/api/v3/images/generations",
      ),
    ).toBe("https://ark.cn-beijing.volces.com/api/v3");
    expect(
      normalizeProviderBaseUrl(
        "replicate",
        "https://api.replicate.com/v1/predictions",
      ),
    ).toBe("https://api.replicate.com/v1");
  });
});
