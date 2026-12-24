import { inferModelCapability } from "@kenfutwork/shared";
import { describe, expect, it } from "vitest";
import {
  discoverRemoteModels,
  resolveDiscoverModelsEndpoint,
} from "./discover-models.js";

describe("discover-models", () => {
  it("按协议与 # 后缀解析 /models 端点", () => {
    expect(
      resolveDiscoverModelsEndpoint(
        "openai-compatible",
        "https://relay.example.test",
      ),
    ).toBe("https://relay.example.test/v1/models");
    expect(
      resolveDiscoverModelsEndpoint(
        "openai-compatible",
        "https://relay.example.test/v1",
      ),
    ).toBe("https://relay.example.test/v1/models");
    expect(
      resolveDiscoverModelsEndpoint(
        "openai-compatible",
        "https://relay.example.test/custom#",
      ),
    ).toBe("https://relay.example.test/custom/models");
    expect(
      resolveDiscoverModelsEndpoint(
        "openai-compatible",
        "https://relay.example.test/v1/openai",
      ),
    ).toBe("https://relay.example.test/v1/openai/models");
    expect(
      resolveDiscoverModelsEndpoint("anthropic", "https://api.anthropic.com"),
    ).toBe("https://api.anthropic.com/v1/models");
    expect(
      resolveDiscoverModelsEndpoint(
        "gemini",
        "https://generativelanguage.googleapis.com",
      ),
    ).toBe("https://generativelanguage.googleapis.com/v1beta/models");
  });

  it("覆盖全部七类模型能力归类", () => {
    expect(inferModelCapability("deepseek-chat")).toBe("chat");
    expect(inferModelCapability("gpt-image-1")).toBe("image");
    expect(inferModelCapability("gemini-3-pro-image-preview")).toBe("image");
    expect(inferModelCapability("gemini-3-pro-preview")).toBe("chat");
    expect(inferModelCapability("openrouter/auto", ["text", "image"])).toBe(
      "chat",
    );
    expect(
      inferModelCapability("chatgpt-image-latest", ["text", "image"]),
    ).toBe("image");
    expect(inferModelCapability("openai/gpt-5-image", ["text", "image"])).toBe(
      "image",
    );
    expect(inferModelCapability("flux-pro-1.1")).toBe("image");
    expect(inferModelCapability("kling-v2-master")).toBe("video");
    expect(inferModelCapability("sora-2")).toBe("video");
    expect(inferModelCapability("wan3.0-video")).toBe("video");
    expect(inferModelCapability("minimax-h3-g")).toBe("video");
    expect(inferModelCapability("seed-audio-1.5")).toBe("audio");
    expect(inferModelCapability("whisper-1")).toBe("asr");
    expect(inferModelCapability("gpt-4o-mini-tts")).toBe("tts");
    expect(inferModelCapability("text-embedding-3-large")).toBe("embedding");
    expect(inferModelCapability("bge-reranker-v2-m3")).toBe("rerank");
  });

  it("OpenAI 兼容网关拉取模型并透传自定义请求头", async () => {
    let seenUrl = "";
    let seenHeaders: Record<string, string> = {};
    const result = await discoverRemoteModels(
      async (url, init) => {
        seenUrl = url;
        seenHeaders = (init?.headers ?? {}) as Record<string, string>;
        return new Response(
          JSON.stringify({
            data: [
              { id: "gpt-image-1", owned_by: "openai" },
              { id: "text-embedding-3-small", owned_by: "openai" },
              { id: "deepseek-chat", owned_by: "deepseek" },
            ],
          }),
          { status: 200 },
        );
      },
      {
        protocol: "openai-compatible",
        baseUrl: "https://relay.example.test",
        apiKey: "TEST_TOKEN",
        headers: { "x-tenant": "studio" },
      },
    );

    expect(seenUrl).toBe("https://relay.example.test/v1/models");
    expect(seenHeaders.Authorization).toBe("Bearer TEST_TOKEN");
    expect(seenHeaders["x-tenant"]).toBe("studio");
    expect(result.models.map((m) => [m.id, m.capability])).toEqual([
      ["deepseek-chat", "chat"],
      ["gpt-image-1", "image"],
      ["text-embedding-3-small", "embedding"],
    ]);
  });

  it("Gemini 响应剥离 models/ 前缀并报错脱敏", async () => {
    const ok = await discoverRemoteModels(
      async () =>
        new Response(
          JSON.stringify({
            models: [
              { name: "models/gemini-2.5-pro", displayName: "Gemini 2.5 Pro" },
            ],
          }),
          { status: 200 },
        ),
      { protocol: "gemini", apiKey: "TEST_KEY" },
    );
    expect(ok.models[0]?.id).toBe("gemini-2.5-pro");
    expect(ok.models[0]?.name).toBe("Gemini 2.5 Pro");

    await expect(
      discoverRemoteModels(
        async () => new Response("bad key SECRET_TOKEN_123", { status: 401 }),
        {
          protocol: "openai-compatible",
          baseUrl: "https://relay.example.test",
          apiKey: "SECRET_TOKEN_123",
        },
      ),
    ).rejects.toThrow("远端返回 HTTP 401：bad key [已隐藏]");
  });

  it("models.dev 未收录的主流新模型回退规则表补齐基础信息与能力归类", async () => {
    const result = await discoverRemoteModels(
      async () =>
        new Response(
          JSON.stringify({
            data: [
              { id: "gpt-6.1-sol" },
              { id: "seed-2.0-lite" },
              { id: "seed-audio-1.5" },
              { id: "wan3.0-video" },
            ],
          }),
          { status: 200 },
        ),
      {
        protocol: "openai-compatible",
        baseUrl: "https://relay.example.test",
        apiKey: "TEST_TOKEN",
      },
    );

    const byId = new Map(result.models.map((item) => [item.id, item]));
    expect(byId.get("gpt-6.1-sol")).toMatchObject({
      capability: "chat",
      contextWindow: 1_050_000,
      maxOutputTokens: 128_000,
      vision: true,
      reasoning: true,
    });
    expect(byId.get("seed-2.0-lite")).toMatchObject({
      capability: "chat",
      contextWindow: 256_000,
      maxOutputTokens: 32_000,
      vision: true,
      reasoning: true,
    });
    expect(byId.get("seed-audio-1.5")?.capability).toBe("audio");
    expect(byId.get("wan3.0-video")?.capability).toBe("video");
  });
});
