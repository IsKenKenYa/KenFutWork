import { describe, expect, it } from "vitest";
import {
  computeEffectiveRequestUrl,
  parsePastedProviderConfig,
  sanitizeApiKeyInput,
} from "../src/components/workbench/zcode/host/providerPasteParser";

describe("providerPasteParser", () => {
  it("从 curl 命令识别 OpenAI Responses 协议、地址、Key 与模型", () => {
    const parsed = parsePastedProviderConfig(`
      curl https://relay.example.test/v1/responses \\
        -H "Authorization: Bearer sk-live-9988776655" \\
        -d '{"model": "gpt-5.4", "input": "hello"}'
    `);
    expect(parsed).toEqual({
      name: "Relay",
      protocol: "openai-compatible",
      apiFormat: "openai-responses",
      baseUrl: "https://relay.example.test/v1",
      apiKey: "sk-live-9988776655",
      modelId: "gpt-5.4",
      sourceKind: "curl",
    });
  });

  it("从环境变量行识别 Anthropic 配置并过滤占位 Key", () => {
    const parsed = parsePastedProviderConfig(`
      export ANTHROPIC_BASE_URL="https://claude-gw.example.test/v1/messages"
      export ANTHROPIC_API_KEY="$YOUR_API_KEY"
      export ANTHROPIC_MODEL="claude-sonnet-4-6"
    `);
    expect(parsed).toEqual({
      name: "Claude-gw",
      protocol: "anthropic",
      apiFormat: "anthropic-messages",
      baseUrl: "https://claude-gw.example.test",
      modelId: "claude-sonnet-4-6",
      sourceKind: "env",
    });
  });

  it("从 JSON 片段识别配置并兼容尾逗号", () => {
    const parsed = parsePastedProviderConfig(`{
      "env": {
        "OPENAI_BASE_URL": "https://oneapi.example.test/v1",
        "OPENAI_API_KEY": "sk-test-1234567890",
      }
    }`);
    expect(parsed?.baseUrl).toBe("https://oneapi.example.test/v1");
    expect(parsed?.apiKey).toBe("sk-test-1234567890");
    expect(parsed?.sourceKind).toBe("json");
  });

  it("自动清理误粘贴的变量名、引号与 Bearer 前缀", () => {
    expect(
      sanitizeApiKeyInput('export OPENAI_API_KEY="Bearer sk-abc123456"'),
    ).toEqual({
      cleaned: "sk-abc123456",
      changed: true,
      reason: "变量名 / 引号 / Bearer 前缀",
    });
  });

  it("计算最终请求路径预览并支持末尾 # 禁用自动 /v1", () => {
    expect(
      computeEffectiveRequestUrl(
        "openai-compatible",
        "openai-chat-completions",
        "https://api.deepseek.com",
      ),
    ).toBe("https://api.deepseek.com/v1/chat/completions");
    expect(
      computeEffectiveRequestUrl(
        "openai-compatible",
        "openai-chat-completions",
        "https://gateway.example.test/custom#",
      ),
    ).toBe("https://gateway.example.test/custom/chat/completions");
    expect(
      computeEffectiveRequestUrl(
        "anthropic",
        "anthropic-messages",
        "https://api.minimaxi.com/anthropic",
      ),
    ).toBe("https://api.minimaxi.com/anthropic/v1/messages");
  });
});
