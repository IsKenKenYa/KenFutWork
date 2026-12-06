import { expect, it } from "vitest";
import { createFirstPartyLlmClient } from "./resolve.js";
import { collect, json, request, sse, stub } from "./test-http.js";

const usage = {
  input_tokens: 10,
  output_tokens: 1,
  cache_read_input_tokens: 80,
  cache_creation_input_tokens: 10,
};
const events = [
  { type: "message_start", message: { content: [], usage } },
  {
    type: "content_block_start",
    index: 0,
    content_block: { type: "thinking", thinking: "", signature: "" },
  },
  {
    type: "content_block_delta",
    index: 0,
    delta: { type: "thinking_delta", thinking: "think" },
  },
  {
    type: "content_block_delta",
    index: 0,
    delta: { type: "signature_delta", signature: "sig" },
  },
  { type: "content_block_stop", index: 0 },
  {
    type: "content_block_start",
    index: 1,
    content_block: { type: "redacted_thinking", data: "secret" },
  },
  { type: "content_block_stop", index: 1 },
  {
    type: "content_block_start",
    index: 2,
    content_block: { type: "text", text: "" },
  },
  {
    type: "content_block_delta",
    index: 2,
    delta: { type: "text_delta", text: "hi" },
  },
  { type: "content_block_stop", index: 2 },
  {
    type: "content_block_start",
    index: 3,
    content_block: { type: "tool_use", id: "call", name: "search", input: {} },
  },
  {
    type: "content_block_delta",
    index: 3,
    delta: { type: "input_json_delta", partial_json: '{"q":' },
  },
  {
    type: "content_block_delta",
    index: 3,
    delta: { type: "input_json_delta", partial_json: '"hi"}' },
  },
  { type: "content_block_stop", index: 3 },
  {
    type: "message_delta",
    delta: { stop_reason: "tool_use" },
    usage: { output_tokens: 9 },
  },
  { type: "message_stop" },
];
const cache = { type: "ephemeral", ttl: "1h" };
it("streams thinking, tools and usage; places three cache breakpoints", async () => {
  const server = await stub((_, res) => sse(res, events));
  const client = createFirstPartyLlmClient({
    protocol: "anthropic",
    model: "test",
    credentials: {
      apiKey: "key",
      baseUrl: server.baseUrl,
      headers: { "x-custom": "yes" },
    },
    extraBody: {
      max_tokens: 5000,
      thinking: { type: "enabled", budget_tokens: 1024 },
    },
  });
  const old = { type: "text" as const, text: "old", cache_control: cache };
  const { done } = await collect(client, {
    ...request,
    cacheRetention: "long",
    tools: [
      ...(request.tools ?? []),
      { name: "other", description: "Other", parameters: { type: "object" } },
    ],
    dynamicTools: [
      {
        name: "activated",
        description: "Activated",
        parameters: { type: "object" },
      },
    ],
    messages: [
      { role: "user", content: [old] },
      { role: "assistant", content: [{ type: "text", text: "answer" }] },
      {
        role: "toolResult",
        toolCallId: "old-call",
        name: "search",
        content: "result",
      },
    ],
  });
  expect(server.hits[0]).toMatchObject({
    url: "/v1/messages",
    headers: { "x-custom": "yes" },
    body: {
      max_tokens: 5000,
      thinking: { type: "enabled", budget_tokens: 1024 },
      system: [
        { type: "text", text: "stable", cache_control: cache },
        { type: "text", text: "dynamic" },
      ],
      tools: [
        { name: "search" },
        { name: "other", cache_control: cache },
        { name: "activated" },
      ],
      messages: [
        { role: "user", content: [{ type: "text", text: "old" }] },
        { role: "assistant", content: [{ type: "text", text: "answer" }] },
        {
          role: "user",
          content: [{ type: "tool_result", cache_control: cache }],
        },
      ],
    },
  });
  expect(
    JSON.stringify(server.hits[0]?.body).match(/cache_control/g),
  ).toHaveLength(3);
  expect(old.cache_control).toEqual(cache);
  expect(done).toMatchObject({
    stopReason: "tool_calls",
    nativeFinishReason: "tool_use",
    usage: {
      inputTokens: 100,
      outputTokens: 9,
      cachedInputTokens: 80,
      cacheWriteTokens: 10,
    },
    assistantMessage: {
      content: [
        {
          type: "thinking",
          text: "think",
          signature: "sig",
          protocol: "anthropic",
        },
        {
          type: "thinking",
          redacted: true,
          signature: "secret",
          protocol: "anthropic",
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
it("filters invalid thinking replay, preserves native signatures and caches dynamic-only tools", async () => {
  const server = await stub((_, res) =>
    json(res, {
      content: [{ type: "text", text: "ok" }],
      usage,
      stop_reason: "end_turn",
    }),
  );
  const client = createFirstPartyLlmClient({
    protocol: "anthropic",
    model: "test",
    credentials: { apiKey: "key", baseUrl: server.baseUrl },
  });
  await client.complete({
    ...request,
    tools: [],
    dynamicTools: request.tools ?? [],
    messages: [
      {
        role: "assistant",
        content: [
          { type: "thinking", text: "invalid", signature: "" },
          {
            type: "thinking",
            text: "cross",
            signature: "gemini-sig",
            protocol: "gemini",
          },
        ],
      },
      {
        role: "assistant",
        content: [
          {
            type: "thinking",
            text: "native",
            signature: "sig",
            protocol: "anthropic",
          },
          { type: "thinking", text: "old", signature: "old-sig" },
          {
            type: "thinking",
            text: "",
            redacted: true,
            signature: "secret",
            protocol: "anthropic",
          },
          {
            type: "thinking",
            text: "cross",
            signature: "chat",
            protocol: "openai-compatible",
          },
          { type: "text", text: "answer" },
        ],
      },
    ],
  });
  expect(server.hits[0]?.body).toMatchObject({
    max_tokens: 16384,
    tools: [{ name: "search", cache_control: { type: "ephemeral" } }],
    messages: [
      { role: "assistant", content: [{ type: "text", text: " " }] },
      {
        role: "assistant",
        content: [
          { type: "thinking", thinking: "native", signature: "sig" },
          { type: "thinking", thinking: "old", signature: "old-sig" },
          { type: "redacted_thinking", data: "secret" },
          { type: "text", text: "answer" },
        ],
      },
    ],
  });
});
it("merges consecutive toolResult messages into a single user message with multiple tool_result blocks", async () => {
  const server = await stub((_, res) =>
    json(res, {
      content: [{ type: "text", text: "done" }],
      usage,
      stop_reason: "end_turn",
    }),
  );
  const client = createFirstPartyLlmClient({
    protocol: "anthropic",
    model: "test",
    credentials: { apiKey: "key", baseUrl: server.baseUrl },
  });
  await client.complete({
    ...request,
    messages: [
      { role: "user", content: "run two tools" },
      {
        role: "assistant",
        content: [
          { type: "toolCall", id: "c1", name: "search", arguments: { q: "a" } },
          { type: "toolCall", id: "c2", name: "search", arguments: { q: "b" } },
        ],
      },
      { role: "toolResult", toolCallId: "c1", name: "search", content: "res1" },
      {
        role: "toolResult",
        toolCallId: "c2",
        name: "search",
        content: "res2",
        isError: true,
      },
    ],
  });
  const body = server.hits[0]?.body as
    | { messages: Array<{ role: string; content: unknown[] }> }
    | undefined;
  const sentMessages = body?.messages ?? [];
  expect(sentMessages).toHaveLength(3);
  expect(sentMessages[2]).toMatchObject({
    role: "user",
    content: [
      { type: "tool_result", tool_use_id: "c1", content: "res1" },
      {
        type: "tool_result",
        tool_use_id: "c2",
        content: "res2",
        is_error: true,
      },
    ],
  });
});
it("retries once without unsupported tool cache breakpoint, then uses non-streaming", async () => {
  let calls = 0;
  const server = await stub((_, res) => {
    if (++calls === 1)
      json(
        res,
        { error: { message: "tool cache_control not supported" } },
        400,
      );
    else
      json(res, {
        content: [{ type: "text", text: "ok" }],
        usage,
        stop_reason: "end_turn",
      });
  });
  const client = createFirstPartyLlmClient({
    protocol: "anthropic",
    model: "test",
    credentials: { apiKey: "key", baseUrl: server.baseUrl },
  });
  expect(await client.complete(request)).toMatchObject({
    stopReason: "stop",
    nativeFinishReason: "end_turn",
    assistantMessage: { content: [{ type: "text", text: "ok" }] },
  });
  expect(server.hits).toHaveLength(2);
  expect(
    JSON.stringify(server.hits[0]?.body).match(/cache_control/g),
  ).toHaveLength(3);
  expect(
    JSON.stringify(server.hits[1]?.body).match(/cache_control/g),
  ).toHaveLength(2);
  expect(server.hits[1]?.body).toMatchObject({
    stream: false,
    system: [{ cache_control: { type: "ephemeral" } }, { text: "dynamic" }],
    messages: [{ content: [{ cache_control: { type: "ephemeral" } }] }],
  });
});
it.each([
  ["message_stop", events.slice(0, -1)],
  ["stop_reason", [...events.slice(0, -2), events.at(-1) ?? {}]],
  ["both terminal events", events.slice(0, 3)],
] as const)(
  "rejects a truncated Anthropic stream missing %s",
  async (_, frames) => {
    const server = await stub((_, res) => sse(res, [...frames]));
    const client = createFirstPartyLlmClient({
      protocol: "anthropic",
      model: "test",
      credentials: { apiKey: "key", baseUrl: server.baseUrl },
    });
    await expect(
      client.complete({ ...request, streaming: true }),
    ).rejects.toThrow(/stream truncated/);
  },
);
it("aborts an in-flight Anthropic stream", async () => {
  const server = await stub((_, res) => sse(res, events.slice(0, 3), false));
  const client = createFirstPartyLlmClient({
    protocol: "anthropic",
    model: "test",
    credentials: { apiKey: "key", baseUrl: server.baseUrl },
  });
  const controller = new AbortController();
  const run = async () => {
    for await (const event of client.stream({
      ...request,
      signal: controller.signal,
    }))
      if (event.type === "thinking_delta") controller.abort();
  };
  await expect(run()).rejects.toThrow();
  expect(server.hits).toHaveLength(1);
});
