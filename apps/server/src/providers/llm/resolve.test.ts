import Fastify from "fastify";
import { expect, it } from "vitest";
import { createFirstPartyLlmClient } from "./resolve.js";
import { collect, request, sse, stub } from "./test-http.js";

const credentials = { apiKey: "key" };
it.each([
  [
    "openai-compatible",
    false,
    "tools.0.function.name",
    "messages.2.tool_calls.0.function.name",
  ],
  ["openai-compatible", true, "tools.0.name", "input.1.name"],
  ["anthropic", false, "tools.0.name", "messages.1.content.0.name"],
  [
    "gemini",
    false,
    "tools.0.functionDeclarations.0.name",
    "contents.1.parts.0.functionCall.name",
  ],
] as const)(
  "%s（Responses %s）发送的 MCP 工具和历史调用均使用合规名称",
  async (protocol, useResponsesApi, toolPath, historyPath) => {
    const receiver = await stub((_, res) => res.writeHead(400).end());
    const client = createFirstPartyLlmClient({
      protocol,
      model: "test",
      credentials: {
        ...credentials,
        baseUrl: receiver.baseUrl,
        useResponsesApi,
      },
    });
    const name = `mcp__workspace__files.search_${"long_".repeat(10)}`;
    await expect(
      client.complete({
        systemPrompt: "test",
        dynamicTools: [
          { name, description: "查找文件", parameters: { type: "object" } },
        ],
        messages: [
          { role: "user", content: "查找文件" },
          {
            role: "assistant",
            content: [{ type: "toolCall", name, id: "call_a", arguments: {} }],
          },
          { role: "toolResult", name, toolCallId: "call_a", content: "文档" },
          { role: "user", content: "继续" },
        ],
      }),
    ).rejects.toThrow();
    expect(receiver.hits).toHaveLength(1);
    const body = receiver.hits[0]?.body;
    const valid = expect.stringMatching(/^[a-zA-Z0-9_-]{1,64}$/);
    expect(body).toHaveProperty(toolPath, valid);
    expect(body).toHaveProperty(historyPath, valid);
    if (protocol === "gemini")
      expect(body).toHaveProperty(
        "contents.2.parts.0.functionResponse.name",
        valid,
      );
  },
);

it.each(["openai-compatible", "anthropic", "gemini"] as const)(
  "dispatches %s",
  (protocol) => {
    expect(
      createFirstPartyLlmClient({ protocol, model: "test", credentials }),
    ).toMatchObject({
      protocol,
      model: "test",
      stream: expect.any(Function),
      complete: expect.any(Function),
    });
  },
);
it("rejects unsupported protocol, blank key and reserved keys at construction and invocation", async () => {
  expect(() =>
    createFirstPartyLlmClient({
      protocol: "replicate",
      model: "test",
      credentials,
    }),
  ).toThrow(/Unsupported/);
  expect(() =>
    createFirstPartyLlmClient({
      protocol: "gemini",
      model: "test",
      credentials: { apiKey: " " },
    }),
  ).toThrow(/apiKey/);
  expect(() =>
    createFirstPartyLlmClient({
      protocol: "anthropic",
      model: "test",
      credentials,
      extraBody: { Model: "other" },
    }),
  ).toThrow(/Model/);
  const server = await stub((_, res) => sse(res, []));
  const client = createFirstPartyLlmClient({
    protocol: "openai-compatible",
    model: "test",
    credentials: { ...credentials, baseUrl: server.baseUrl },
  });
  await expect(
    collect(client, { ...request, extraBody: { messages: [] } }),
  ).rejects.toThrow(/messages/);
  expect(server.hits).toHaveLength(0);
});

it("defaults to Chat Completions and only uses Responses when explicitly selected", async () => {
  const app = Fastify();
  const hits: string[] = [];
  app.addHook("onRequest", async (req) => {
    hits.push(req.url);
  });
  const baseUrl = `${await app.listen({ host: "127.0.0.1", port: 0 })}/v1`;
  try {
    const probedOnly = { ...credentials, baseUrl, responsesApi: true };
    const cases = [
      { ...credentials, baseUrl },
      probedOnly,
      { ...credentials, baseUrl, useResponsesApi: false },
      { ...credentials, baseUrl, useResponsesApi: true },
    ];
    for (const item of cases) {
      const client = createFirstPartyLlmClient({
        protocol: "openai-compatible",
        model: "test",
        credentials: item,
      });
      await expect(collect(client, request)).rejects.toMatchObject({
        status: 404,
      });
    }
    expect(hits).toEqual([
      "/v1/chat/completions",
      "/v1/chat/completions",
      "/v1/chat/completions",
      "/v1/responses",
    ]);
  } finally {
    await app.close();
  }
});
