import { describe, expect, it } from "vitest";
import type {
  LlmClient,
  LlmCompletionResult,
} from "../../providers/llm/types.js";
import type { LocalActor } from "../local-instance/types.js";
import { fetchMediaDriverFromUrl, runMediaDriverAgentChat } from "./agent.js";
import { previewMediaDriverSource } from "./preview.js";

const VALID_DRIVER = `export const manifest = {
  apiVersion: 1,
  id: "relay-gpt-image",
  version: "1.0.0",
  name: "中转 GPT Image",
  origins: ["https://relay.example.test"],
  connectionFields: [{ key: "apiKey", label: "API Key", secret: true, required: true }],
  models: [{ id: "gpt-image-1", name: "GPT Image 1", capability: "image", execution: "sync", parameters: [] }],
};
export async function submit() {
  return { state: "succeeded", outputs: [{ kind: "image", url: "https://relay.example.test/out.png", mimeType: "image/png" }] };
}`;

const ACTOR: LocalActor = {
  instanceId: "11111111-1111-4111-8111-111111111111",
  accessClientId: "22222222-2222-4222-8222-222222222222",
};

describe("media-drivers agent & url fetcher", () => {
  it("从直链下载 .ts 驱动源码，并拦截 HTML 网页与超限文件", async () => {
    const ok = await fetchMediaDriverFromUrl(
      "https://drivers.example.test/custom/relay.ts",
      1024 * 1024,
      async () =>
        new Response(VALID_DRIVER, {
          status: 200,
          headers: { "content-type": "text/plain" },
        }),
    );
    expect(ok.fileName).toBe("relay.ts");
    expect(ok.source).toContain("relay-gpt-image");

    await expect(
      fetchMediaDriverFromUrl(
        "https://relay.example.test/docs",
        1024 * 1024,
        async () =>
          new Response("<!DOCTYPE html><html><body>Login</body></html>", {
            status: 200,
            headers: { "content-type": "text/html" },
          }),
      ),
    ).rejects.toThrow("网页");

    await expect(
      fetchMediaDriverFromUrl(
        "https://drivers.example.test/big.ts",
        10,
        async () => new Response(VALID_DRIVER, { status: 200 }),
      ),
    ).rejects.toThrow("大小限制");
  });

  it("独立 Agent 读取接口文档并在 submitDriver 失败后自动修复重新提交", async () => {
    const responses: LlmCompletionResult[] = [
      {
        stopReason: "tool_calls",
        usage: { inputTokens: 10, outputTokens: 10 },
        assistantMessage: {
          role: "assistant",
          content: [
            {
              type: "toolCall",
              id: "call-1",
              name: "fetchDocUrl",
              arguments: { url: "https://docs.example.test/gpt-image.md" },
            },
          ],
        },
      },
      {
        stopReason: "tool_calls",
        usage: { inputTokens: 20, outputTokens: 20 },
        assistantMessage: {
          role: "assistant",
          content: [
            {
              type: "toolCall",
              id: "call-2",
              name: "submitDriver",
              arguments: {
                source: "export const manifest = { apiVersion: 2 };",
              },
            },
          ],
        },
      },
      {
        stopReason: "tool_calls",
        usage: { inputTokens: 30, outputTokens: 30 },
        assistantMessage: {
          role: "assistant",
          content: [
            {
              type: "toolCall",
              id: "call-3",
              name: "submitDriver",
              arguments: { source: VALID_DRIVER },
            },
          ],
        },
      },
      {
        stopReason: "stop",
        usage: { inputTokens: 40, outputTokens: 15 },
        assistantMessage: {
          role: "assistant",
          content: [
            {
              type: "text",
              text: "驱动文件已通过静态检查，可在右侧查看并点击使用此代码。",
            },
          ],
        },
      },
    ];
    let turn = 0;
    const fakeLlm: LlmClient = {
      protocol: "openai-compatible",
      model: "gpt-4.1",
      async *stream() {},
      async complete() {
        return responses[turn++]!;
      },
    };

    const result = await runMediaDriverAgentChat({
      actor: ACTOR,
      input: {
        providerId: "33333333-3333-4333-8333-333333333333",
        modelId: "gpt-4.1",
        messages: [
          {
            role: "user",
            content: "帮我接入 https://docs.example.test/gpt-image.md",
          },
        ],
      },
      modelProviders: {
        async resolveCredentials() {
          return {
            instanceId: "33333333-3333-4333-8333-333333333333",
            name: "Test LLM",
            protocol: "openai-compatible",
            baseUrl: "https://llm.example.test/v1",
            apiKey: "TEST_TOKEN",
            models: [{ id: "gpt-4.1", name: "GPT-4.1", capability: "chat" }],
            configRevision: 1,
          };
        },
      },
      mediaDrivers: {
        async preview(_actor, source) {
          return previewMediaDriverSource(source, { maxBytes: 1_048_576 });
        },
      },
      llmFactory: () => fakeLlm,
      fetchFn: async () =>
        new Response(
          "# GPT Image Relay\nPOST https://relay.example.test/v1/images",
          {
            status: 200,
            headers: { "content-type": "text/markdown" },
          },
        ),
    });

    expect(result.reply).toContain("静态检查");
    expect(result.generatedSource).toBe(VALID_DRIVER);
    expect(result.preview?.manifest.id).toBe("relay-gpt-image");
    expect(
      result.toolEvents.map((item) => `${item.name}:${item.status}`),
    ).toEqual([
      "fetchDocUrl:success",
      "submitDriver:error",
      "submitDriver:success",
    ]);
  });

  it("修改已有驱动时拒绝篡改 manifest.id 并支持 readDriverSource", async () => {
    const responses: LlmCompletionResult[] = [
      {
        stopReason: "tool_calls",
        usage: { inputTokens: 10, outputTokens: 10 },
        assistantMessage: {
          role: "assistant",
          content: [
            {
              type: "toolCall",
              id: "call-read",
              name: "readDriverSource",
              arguments: {},
            },
            {
              type: "toolCall",
              id: "call-submit",
              name: "submitDriver",
              arguments: { source: VALID_DRIVER },
            },
          ],
        },
      },
      {
        stopReason: "stop",
        usage: { inputTokens: 15, outputTokens: 10 },
        assistantMessage: {
          role: "assistant",
          content: [{ type: "text", text: "ID 不一致，已停止提交。" }],
        },
      },
    ];
    let turn = 0;
    const result = await runMediaDriverAgentChat({
      actor: ACTOR,
      input: {
        providerId: "33333333-3333-4333-8333-333333333333",
        modelId: "gpt-4.1",
        messages: [{ role: "user", content: "把名字改一下" }],
        editingDriverId: "original-driver-id",
        currentSource: VALID_DRIVER.replace(
          "relay-gpt-image",
          "original-driver-id",
        ),
      },
      modelProviders: {
        async resolveCredentials() {
          return {
            instanceId: "33333333-3333-4333-8333-333333333333",
            name: "Test LLM",
            protocol: "openai-compatible",
            baseUrl: "https://llm.example.test/v1",
            apiKey: "TEST_TOKEN",
            models: [{ id: "gpt-4.1", name: "GPT-4.1", capability: "chat" }],
            configRevision: 1,
          };
        },
      },
      mediaDrivers: {
        async preview(_actor, source) {
          return previewMediaDriverSource(source, { maxBytes: 1_048_576 });
        },
      },
      llmFactory: () => ({
        protocol: "openai-compatible",
        model: "gpt-4.1",
        async *stream() {},
        async complete() {
          return responses[turn++]!;
        },
      }),
    });

    expect(result.generatedSource).toBeUndefined();
    expect(result.toolEvents).toEqual([
      {
        name: "readDriverSource",
        status: "success",
        summary: "已读取当前驱动源码",
      },
      {
        name: "submitDriver",
        status: "error",
        summary: expect.stringContaining("original-driver-id"),
      },
    ]);
  });
});
