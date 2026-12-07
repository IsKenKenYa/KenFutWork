import { expect, it } from "vitest";
import { createFirstPartyLlmClient } from "./resolve.js";
import {
  collect,
  json,
  pdf,
  png,
  request,
  sse,
  stub,
  toolMedia,
} from "./test-http.js";

const usageMetadata = {
  promptTokenCount: 100,
  candidatesTokenCount: 9,
  cachedContentTokenCount: 90,
  thoughtsTokenCount: 3,
};
it("streams Gemini thoughts, tool calls and cached usage using native HTTP options", async () => {
  const server = await stub((_, res) =>
    sse(res, [
      {
        candidates: [
          {
            content: {
              role: "model",
              parts: [
                { text: "think", thought: true, thoughtSignature: "sig" },
              ],
            },
          },
        ],
      },
      {
        candidates: [
          {
            content: {
              role: "model",
              parts: [
                { text: "hi" },
                {
                  functionCall: {
                    id: "call",
                    name: "search",
                    args: { q: "hi" },
                  },
                },
              ],
            },
            finishReason: "STOP",
          },
        ],
        usageMetadata,
      },
    ]),
  );
  const client = createFirstPartyLlmClient({
    protocol: "gemini",
    model: "test",
    credentials: {
      apiKey: "key",
      baseUrl: server.baseUrl,
      headers: { "x-custom": "yes" },
    },
    extraBody: {
      generationConfig: {
        thinkingConfig: { thinkingBudget: 1024 },
        temperature: 0,
      },
    },
  });
  const { done } = await collect(client, request);
  expect(server.hits[0]).toMatchObject({
    url: expect.stringContaining("/models/test:streamGenerateContent"),
    headers: { "x-custom": "yes" },
    body: {
      systemInstruction: { parts: [{ text: "stable" }] },
      contents: [
        { role: "user", parts: [{ text: "ping" }, { text: "dynamic" }] },
      ],
      generationConfig: {
        thinkingConfig: { thinkingBudget: 1024 },
        temperature: 0,
      },
    },
  });
  expect(done).toMatchObject({
    stopReason: "tool_calls",
    nativeFinishReason: "STOP",
    usage: {
      inputTokens: 100,
      outputTokens: 9,
      cachedInputTokens: 90,
      reasoningTokens: 3,
    },
    assistantMessage: {
      content: [
        {
          type: "thinking",
          text: "think",
          signature: "sig",
          protocol: "gemini",
        },
        { type: "text", text: "hi" },
        {
          type: "toolCall",
          id: "call",
          name: "search",
          arguments: { q: "hi" },
        },
      ],
    },
  });
});
it.each([
  {},
  { promptTokenCount: 12 },
  { candidatesTokenCount: 5 },
  { promptTokenCount: -1, candidatesTokenCount: 5 },
  { promptTokenCount: 12, candidatesTokenCount: -1 },
  { promptTokenCount: 1.5, candidatesTokenCount: 5 },
  { promptTokenCount: 12, candidatesTokenCount: 1.5 },
  { promptTokenCount: "12", candidatesTokenCount: 5 },
  { promptTokenCount: 12, candidatesTokenCount: null },
])(
  "does not observe incomplete or invalid Gemini usage %j",
  async (usageMetadata) => {
    const server = await stub((_, res) =>
      sse(res, [{ candidates: [{ finishReason: "STOP" }], usageMetadata }]),
    );
    const client = createFirstPartyLlmClient({
      protocol: "gemini",
      model: "test",
      credentials: { apiKey: "key", baseUrl: server.baseUrl },
    });
    const { events, done } = await collect(client, request);
    expect(events.some((event) => event.type === "usage")).toBe(false);
    expect(done.usageObserved).toBe(false);
  },
);
it("observes explicit zero Gemini usage", async () => {
  const server = await stub((_, res) =>
    sse(res, [
      {
        candidates: [{ finishReason: "STOP" }],
        usageMetadata: { promptTokenCount: 0, candidatesTokenCount: 0 },
      },
    ]),
  );
  const client = createFirstPartyLlmClient({
    protocol: "gemini",
    model: "test",
    credentials: { apiKey: "key", baseUrl: server.baseUrl },
  });
  const { events, done } = await collect(client, request);
  expect(events.filter((event) => event.type === "usage")).toEqual([
    { type: "usage", usage: { inputTokens: 0, outputTokens: 0 } },
  ]);
  expect(done.usageObserved).not.toBe(false);
});
it("keeps ID-less Gemini calls distinct across rounds and links each result to its call", async () => {
  const server = await stub((_, res) =>
    sse(res, [
      {
        candidates: [
          {
            content: {
              role: "model",
              parts: [
                { functionCall: { name: "search", args: { q: "one" } } },
                { functionCall: { name: "search", args: { q: "two" } } },
              ],
            },
            finishReason: "STOP",
          },
        ],
      },
    ]),
  );
  const client = createFirstPartyLlmClient({
    protocol: "gemini",
    model: "test",
    credentials: { apiKey: "key", baseUrl: server.baseUrl },
  });
  const first = (await collect(client, request)).done.assistantMessage;
  const firstCalls = first.content.filter((part) => part.type === "toolCall");
  const second = await collect(client, {
    ...request,
    messages: [
      ...request.messages,
      first,
      ...firstCalls.map(({ id, name }) => ({
        role: "toolResult" as const,
        toolCallId: id,
        name,
        content: "result",
      })),
    ],
  });
  const secondCalls = second.done.assistantMessage.content.filter(
    (part) => part.type === "toolCall",
  );
  const ids = [...firstCalls, ...secondCalls].map(({ id }) => id);
  expect(ids).toHaveLength(4);
  expect(new Set(ids).size).toBe(4);
  expect(server.hits[1]?.body.contents).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        role: "user",
        parts: expect.arrayContaining(
          firstCalls.map(({ id, name }) => ({
            functionResponse: { id, name, response: { output: "result" } },
          })),
        ),
      }),
    ]),
  );
});
it.each([{ text: "partial" }, { functionCall: { name: "search", args: {} } }])(
  "rejects a truncated Gemini stream (%j)",
  async (part) => {
    const server = await stub((_, res) =>
      sse(res, [
        { candidates: [{ content: { role: "model", parts: [part] } }] },
      ]),
    );
    const client = createFirstPartyLlmClient({
      protocol: "gemini",
      model: "test",
      credentials: { apiKey: "key", baseUrl: server.baseUrl },
    });
    await expect(
      client.complete({ ...request, streaming: true }),
    ).rejects.toThrow(/stream truncated/);
  },
);
it("merges parallel tool results and preserves screenshots and PDFs", async () => {
  const server = await stub((_, res) =>
    sse(res, [{ candidates: [{ finishReason: "STOP" }] }]),
  );
  const client = createFirstPartyLlmClient({
    protocol: "gemini",
    model: "test",
    credentials: { apiKey: "key", baseUrl: server.baseUrl },
  });
  await collect(client, {
    ...request,
    messages: [
      ...request.messages,
      {
        role: "assistant",
        content: [
          { type: "toolCall", id: "a", name: "search", arguments: {} },
          { type: "toolCall", id: "b", name: "search", arguments: {} },
        ],
      },
      {
        role: "toolResult",
        toolCallId: "a",
        name: "search",
        content: toolMedia,
      },
      {
        role: "toolResult",
        toolCallId: "b",
        name: "search",
        content: "second",
      },
    ],
  });
  expect(server.hits[0]?.body.contents).toEqual([
    { role: "user", parts: [{ text: "ping" }] },
    {
      role: "model",
      parts: [
        { functionCall: { id: "a", name: "search", args: {} } },
        { functionCall: { id: "b", name: "search", args: {} } },
      ],
    },
    {
      role: "user",
      parts: [
        {
          functionResponse: {
            id: "a",
            name: "search",
            response: { output: "Screenshot and PDF" },
          },
        },
        { inlineData: { mimeType: "image/png", data: png } },
        { inlineData: { mimeType: "application/pdf", data: pdf } },
        {
          functionResponse: {
            id: "b",
            name: "search",
            response: { output: "second" },
          },
        },
        { text: "dynamic" },
      ],
    },
  ]);
});
it("maps a blocked Gemini prompt without candidates to content_filter", async () => {
  const server = await stub((_, res) =>
    sse(res, [{ promptFeedback: { blockReason: "SAFETY" } }]),
  );
  const client = createFirstPartyLlmClient({
    protocol: "gemini",
    model: "test",
    credentials: { apiKey: "key", baseUrl: server.baseUrl },
  });
  expect((await collect(client, request)).done).toMatchObject({
    stopReason: "content_filter",
    assistantMessage: { content: [] },
  });
});
it("pre-aborted signal sends no request and complete uses non-streaming", async () => {
  const server = await stub((_, res) =>
    json(res, {
      candidates: [
        {
          content: { role: "model", parts: [{ text: "ok" }] },
          finishReason: "STOP",
        },
      ],
      usageMetadata,
    }),
  );
  const client = createFirstPartyLlmClient({
    protocol: "gemini",
    model: "test",
    credentials: { apiKey: "key", baseUrl: server.baseUrl },
  });
  await expect(
    collect(client, { ...request, signal: AbortSignal.abort() }),
  ).rejects.toThrow();
  expect(server.hits).toHaveLength(0);
  expect(await client.complete(request)).toMatchObject({
    stopReason: "stop",
    nativeFinishReason: "STOP",
    assistantMessage: { content: [{ type: "text", text: "ok" }] },
  });
  expect(server.hits[0]?.url).toContain(":generateContent");
});
it("drops foreign thinking and signatures when replaying cross-protocol history to Gemini", async () => {
  const server = await stub((_, res) =>
    sse(res, [{ candidates: [{ finishReason: "STOP" }] }]),
  );
  const client = createFirstPartyLlmClient({
    protocol: "gemini",
    model: "test",
    credentials: { apiKey: "key", baseUrl: server.baseUrl },
  });
  const { dynamicSystemContext: _, ...baseRequest } = request;
  await collect(client, {
    ...baseRequest,
    messages: [
      { role: "user", content: "plan" },
      {
        role: "assistant",
        content: [
          {
            type: "thinking",
            text: "claude reasoning",
            signature: "claude-sig",
            protocol: "anthropic",
          },
          {
            type: "thinking",
            text: "gemini reasoning",
            signature: "gemini-sig",
            protocol: "gemini",
          },
          {
            type: "toolCall",
            id: "call-1",
            name: "search",
            arguments: { q: "a" },
            signature: "claude-tool-sig",
            protocol: "anthropic",
          },
          {
            type: "toolCall",
            id: "call-2",
            name: "search",
            arguments: { q: "b" },
            signature: "gemini-tool-sig",
            protocol: "gemini",
          },
        ],
      },
      {
        role: "assistant",
        content: [
          {
            type: "thinking",
            text: "only foreign thinking",
            signature: "claude-sig-2",
            protocol: "anthropic",
          },
        ],
      },
    ],
  });
  expect(server.hits[0]?.body.contents).toEqual([
    { role: "user", parts: [{ text: "plan" }] },
    {
      role: "model",
      parts: [
        {
          text: "gemini reasoning",
          thought: true,
          thoughtSignature: "gemini-sig",
        },
        { functionCall: { id: "call-1", name: "search", args: { q: "a" } } },
        {
          functionCall: { id: "call-2", name: "search", args: { q: "b" } },
          thoughtSignature: "gemini-tool-sig",
        },
      ],
    },
    { role: "model", parts: [{ text: " " }] },
  ]);
});
