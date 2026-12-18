import { describe, expect, it } from "vitest";
import {
  computeEffectiveRequestUrl,
  deriveProviderNameFromUrl,
  discoveredToNativeModel,
  isMagpieGatewayUrl,
  parseProviderPaste,
  sanitizeApiKeyInput,
} from "../src/components/workbench/zcode/host/providerPasteParser";

describe("providerPasteParser", () => {
  it("清理粘贴的 API Key（Bearer、变量赋值、引号与换行）", () => {
    expect(sanitizeApiKeyInput("Bearer sk-test-123")).toBe("sk-test-123");
    expect(sanitizeApiKeyInput('OPENAI_API_KEY="sk-quoted-456"')).toBe(
      "sk-quoted-456",
    );
    expect(sanitizeApiKeyInput("Authorization: Bearer sk-auth-789\n")).toBe(
      "sk-auth-789",
    );
  });

  it("解析多行 curl 命令并识别协议、地址、密钥、模型与自定义请求头", () => {
    const parsed =
      parseProviderPaste(`curl https://relay.example.test/v1/chat/completions \\
      -H "Authorization: Bearer sk-curl-key" \\
      -H "X-Title: KenFutWork" \\
      -d '{"model":"deepseek-r1","messages":[]}'`);
    expect(parsed).toEqual({
      baseUrl: "https://relay.example.test/v1",
      protocol: "openai-compatible",
      chatApi: "completions",
      apiKey: "sk-curl-key",
      headers: { "X-Title": "KenFutWork" },
      modelIds: ["deepseek-r1"],
      name: "example.test",
    });

    const anthropic = parseProviderPaste(
      `curl https://claude-proxy.example.test/v1/messages -H "x-api-key: sk-ant-1" -d '{"model":"claude-sonnet-4-5"}'`,
    );
    expect(anthropic?.protocol).toBe("anthropic");
    expect(anthropic?.baseUrl).toBe("https://claude-proxy.example.test");
    expect(anthropic?.apiKey).toBe("sk-ant-1");
    expect(anthropic?.modelIds).toEqual(["claude-sonnet-4-5"]);
  });

  it("解析 .env / export 与 JSON 片段", () => {
    const envParsed = parseProviderPaste(`
      export OPENAI_BASE_URL="http://127.0.0.1:3425/v1"
      export OPENAI_API_KEY=magpie
      OPENAI_MODEL=group/coding
    `);
    expect(envParsed).toEqual({
      baseUrl: "http://127.0.0.1:3425/v1",
      protocol: "openai-compatible",
      apiKey: "magpie",
      modelIds: ["group/coding"],
      name: "Magpie",
    });

    const jsonParsed = parseProviderPaste(
      JSON.stringify({
        base_url: "https://api.deepseek.com/v1",
        api_key: "sk-ds",
        models: ["deepseek-chat", "deepseek-reasoner"],
      }),
    );
    expect(jsonParsed?.name).toBe("DeepSeek");
    expect(jsonParsed?.apiKey).toBe("sk-ds");
    expect(jsonParsed?.modelIds).toEqual([
      "deepseek-chat",
      "deepseek-reasoner",
    ]);
  });

  it("计算实时请求地址并支持 # 跳过自动补 /v1", () => {
    expect(
      computeEffectiveRequestUrl({
        protocol: "openai-compatible",
        chatApi: "completions",
        baseUrl: "https://relay.example.test",
      }),
    ).toBe("https://relay.example.test/v1/chat/completions");
    expect(
      computeEffectiveRequestUrl({
        protocol: "openai-compatible",
        chatApi: "completions",
        baseUrl: "https://relay.example.test/custom#",
      }),
    ).toBe("https://relay.example.test/custom/chat/completions");
    expect(
      computeEffectiveRequestUrl({
        protocol: "openai-compatible",
        chatApi: "responses",
        baseUrl: "https://api.openai.com/v1",
      }),
    ).toBe("https://api.openai.com/v1/responses");
    expect(
      computeEffectiveRequestUrl({
        protocol: "anthropic",
        baseUrl: "http://127.0.0.1:3425",
      }),
    ).toBe("http://127.0.0.1:3425/v1/messages");
  });

  it("识别本机 Magpie 网关并完整转换模型元信息", () => {
    expect(isMagpieGatewayUrl("http://127.0.0.1:3425/v1")).toBe(true);
    expect(isMagpieGatewayUrl("http://localhost:3425")).toBe(true);
    expect(isMagpieGatewayUrl("https://api.openai.com/v1")).toBe(false);
    expect(deriveProviderNameFromUrl("http://127.0.0.1:3425/v1")).toBe(
      "Magpie",
    );

    expect(
      discoveredToNativeModel({
        id: "deepseek/deepseek-reasoner",
        name: "DeepSeek Reasoner",
        capability: "chat",
        contextWindow: 131072,
        maxOutputTokens: 16384,
        vision: true,
        reasoning: true,
        reasoningEfforts: ["low", "medium", "high"],
        ownedBy: "deepseek",
      }),
    ).toEqual({
      id: "deepseek/deepseek-reasoner",
      name: "DeepSeek Reasoner",
      capability: "chat",
      contextWindow: 131072,
      maxOutputTokens: 16384,
      vision: true,
      reasoningEfforts: ["low", "medium", "high"],
      enabled: true,
    });
  });
});
