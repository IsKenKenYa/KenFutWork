import { describe, expect, it } from "vitest";
import { normalizeProviderBaseUrl } from "./base-url.js";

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
