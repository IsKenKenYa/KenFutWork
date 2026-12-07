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

const chunk = (delta: object, finish_reason: string | null = null) => ({
  id: "c",
  object: "chat.completion.chunk",
  choices: [{ index: 0, delta, finish_reason }],
});
const usage = {
  prompt_tokens: 100,
  completion_tokens: 9,
  total_tokens: 109,
  prompt_tokens_details: { cached_tokens: 90 },
  completion_tokens_details: { reasoning_tokens: 3 },
};
it("streams missing-role deltas, reasoning, interleaved tools and cache usage", async () => {
  const server = await stub((_, res) =>
    sse(res, [
      chunk({ reasoning_content: "think" }),
      chunk({ reasoning: " more" }),
      chunk({ content: "hello" }),
      chunk({
        tool_calls: [
          { index: 0, id: "a", function: { name: "sea", arguments: '{"x":' } },
          { index: 1, id: "b", function: { name: "bad", arguments: "{" } },
        ],
      }),
      chunk({
        tool_calls: [{ index: 0, function: { name: "rch", arguments: "1}" } }],
      }),
      chunk({}, "tool_calls"),
      { choices: [], usage },
    ]),
  );
  const client = createFirstPartyLlmClient({
    protocol: "openai-compatible",
    model: "test",
    credentials: {
      apiKey: "key",
      baseUrl: `${server.baseUrl}/v1`,
      headers: { "x-custom": "yes" },
    },
    extraBody: { temperature: 0, nested: { a: 1 } },
  });
  const { events, done } = await collect(client, {
    ...request,
    extraBody: { nested: { b: false } },
  });
  expect(server.hits[0]).toMatchObject({
    url: "/v1/chat/completions",
    headers: { "x-custom": "yes", "x-session-affinity": "thread-1" },
    body: {
      model: "test",
      stream: true,
      stream_options: { include_usage: true },
      prompt_cache_key: "thread-1",
      temperature: 0,
      nested: { a: 1, b: false },
    },
  });
  expect(done).toMatchObject({
    stopReason: "tool_calls",
    nativeFinishReason: "tool_calls",
    usage: {
      inputTokens: 100,
      outputTokens: 9,
      cachedInputTokens: 90,
      reasoningTokens: 3,
    },
    assistantMessage: {
      content: [
        { type: "thinking", text: "think more", protocol: "openai-compatible" },
        { type: "text", text: "hello" },
        { type: "toolCall", id: "a", name: "search", arguments: { x: 1 } },
        { type: "toolCall", id: "b", name: "bad", rawArguments: "{" },
      ],
    },
  });
  expect(events).toContainEqual(
    expect.objectContaining({
      type: "tool_call_done",
      index: 1,
      error: expect.any(String),
    }),
  );
});
it("uses non-streaming completion and respects explicit cache overrides", async () => {
  const server = await stub((_, res) =>
    json(res, {
      choices: [
        {
          message: { role: "assistant", content: "ok" },
          finish_reason: "stop",
        },
      ],
      usage,
    }),
  );
  const client = createFirstPartyLlmClient({
    protocol: "openai-compatible",
    model: "test",
    credentials: { apiKey: "key", baseUrl: server.baseUrl },
  });
  expect(
    await client.complete({
      ...request,
      extraBody: {
        prompt_cache_key: null,
        stream_options: { include_usage: true },
      },
    }),
  ).toMatchObject({
    stopReason: "stop",
    nativeFinishReason: "stop",
    assistantMessage: { content: [{ type: "text", text: "ok" }] },
  });
  expect(server.hits[0]?.body).toMatchObject({
    stream: false,
    prompt_cache_key: null,
  });
  expect(server.hits[0]?.body).not.toHaveProperty("stream_options");
});
it.each([
  [chunk({ content: "partial" })],
  [
    chunk({
      tool_calls: [
        {
          index: 0,
          id: "call",
          function: { name: "search", arguments: '{"q":' },
        },
      ],
    }),
  ],
  [
    chunk({
      tool_calls: [{ index: 0, function: { name: "search", arguments: "{}" } }],
    }),
    chunk({}, "tool_calls"),
  ],
  [
    chunk({}, "stop"),
    chunk({
      tool_calls: [
        { index: 0, id: "call", function: { name: "search", arguments: "{" } },
      ],
    }),
  ],
])("rejects a truncated Chat stream (%j)", async (event, lateEvent?) => {
  const server = await stub((_, res) =>
    sse(res, lateEvent ? [event, lateEvent] : [event]),
  );
  const client = createFirstPartyLlmClient({
    protocol: "openai-compatible",
    model: "test",
    credentials: { apiKey: "key", baseUrl: server.baseUrl },
  });
  await expect(
    client.complete({ ...request, streaming: true }),
  ).rejects.toThrow(/stream truncated/);
});
it("replays reasoning and multimodal tool results in the next request", async () => {
  const server = await stub((_, res) =>
    sse(res, [
      chunk({ reasoning_content: "think" }),
      chunk({ reasoning_content: " more" }),
      chunk({
        tool_calls: [
          {
            index: 0,
            id: "call",
            function: { name: "search", arguments: "{}" },
          },
          {
            index: 1,
            id: "second",
            function: { name: "search", arguments: "{}" },
          },
        ],
      }),
      chunk({}, "tool_calls"),
    ]),
  );
  const client = createFirstPartyLlmClient({
    protocol: "openai-compatible",
    model: "test",
    credentials: { apiKey: "key", baseUrl: server.baseUrl },
  });
  const { done } = await collect(client, request);
  await collect(client, {
    ...request,
    messages: [
      ...request.messages,
      done.assistantMessage,
      {
        role: "toolResult",
        toolCallId: "call",
        name: "search",
        content: toolMedia,
      },
      {
        role: "toolResult",
        toolCallId: "second",
        name: "search",
        content: "second result",
      },
    ],
  });
  expect(server.hits[1]?.body.messages).toEqual([
    { role: "system", content: "stable" },
    { role: "system", content: "dynamic" },
    { role: "user", content: [{ type: "text", text: "ping" }] },
    {
      role: "assistant",
      content: "",
      reasoning_content: "think more",
      tool_calls: [
        {
          type: "function",
          id: "call",
          function: { name: "search", arguments: "{}" },
        },
        {
          type: "function",
          id: "second",
          function: { name: "search", arguments: "{}" },
        },
      ],
    },
    { role: "tool", tool_call_id: "call", content: "Screenshot and PDF" },
    { role: "tool", tool_call_id: "second", content: "second result" },
    {
      role: "user",
      content: [
        {
          type: "image_url",
          image_url: { url: `data:image/png;base64,${png}` },
        },
        {
          type: "file",
          file: {
            filename: "document.pdf",
            file_data: `data:application/pdf;base64,${pdf}`,
          },
        },
      ],
    },
  ]);
});
it("adds the automatic cache key alongside an explicit retention", async () => {
  const server = await stub((_, res) => sse(res, [chunk({}, "stop")]));
  const client = createFirstPartyLlmClient({
    protocol: "openai-compatible",
    model: "test",
    credentials: { apiKey: "key", baseUrl: server.baseUrl },
    extraBody: { prompt_cache_retention: "24h" },
  });
  await collect(client, request);
  expect(server.hits[0]?.body).toMatchObject({
    prompt_cache_retention: "24h",
    prompt_cache_key: "thread-1",
  });
  await collect(client, { ...request, cacheRetention: "none" });
  expect(server.hits[1]?.body).not.toHaveProperty("prompt_cache_key");
  await collect(client, { ...request, extraBody: { prompt_cache_key: false } });
  expect(server.hits[2]?.body.prompt_cache_key).toBe(false);
});
it("aborts the active HTTP stream", async () => {
  const server = await stub((_, res) =>
    sse(res, [chunk({ content: "first" })], false),
  );
  const client = createFirstPartyLlmClient({
    protocol: "openai-compatible",
    model: "test",
    credentials: { apiKey: "key", baseUrl: server.baseUrl },
  });
  const control = new AbortController();
  const run = async () => {
    for await (const event of client.stream({
      ...request,
      signal: control.signal,
    }))
      if (event.type === "text_delta") control.abort();
  };
  await expect(run()).rejects.toThrow();
  expect(server.hits).toHaveLength(1);
});
it("drops foreign-protocol thinking and preserves valid assistant shape on thinking-only turns", async () => {
  const server = await stub((_, res) => sse(res, [chunk({}, "stop")]));
  const client = createFirstPartyLlmClient({
    protocol: "openai-compatible",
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
          { type: "text", text: "done" },
        ],
      },
      {
        role: "assistant",
        content: [
          {
            type: "thinking",
            text: "only thinking",
            protocol: "openai-compatible",
          },
        ],
      },
      {
        role: "assistant",
        content: [
          {
            type: "thinking",
            text: "compatible reasoning",
            protocol: "openai-compatible",
          },
          { type: "text", text: "answer" },
        ],
      },
    ],
  });
  expect(server.hits[0]?.body.messages).toEqual([
    { role: "system", content: "stable" },
    { role: "user", content: [{ type: "text", text: "plan" }] },
    { role: "assistant", content: "done" },
    { role: "assistant", content: " " },
    {
      role: "assistant",
      content: "answer",
      reasoning_content: "compatible reasoning",
    },
  ]);
});
