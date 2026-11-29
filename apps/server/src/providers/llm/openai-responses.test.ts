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

const call = {
  type: "function_call",
  call_id: "call_1",
  name: "search",
  arguments: '{"q":"hi"}',
};
const response = {
  status: "completed",
  output: [call],
  usage: {
    input_tokens: 100,
    output_tokens: 10,
    input_tokens_details: { cached_tokens: 90 },
    output_tokens_details: { reasoning_tokens: 4 },
  },
};
it("streams Responses text, reasoning and function calls", async () => {
  const server = await stub((_, res) =>
    sse(res, [
      { type: "response.reasoning_summary_text.delta", delta: "think" },
      { type: "response.reasoning_text.delta", delta: " more" },
      { type: "response.output_text.delta", delta: "hi" },
      {
        type: "response.output_item.added",
        output_index: 2,
        item: { ...call, arguments: "" },
      },
      {
        type: "response.function_call_arguments.delta",
        output_index: 2,
        delta: '{"q":',
      },
      {
        type: "response.function_call_arguments.delta",
        output_index: 2,
        delta: '"hi"}',
      },
      { type: "response.output_item.done", output_index: 2, item: call },
      { type: "response.completed", response },
    ]),
  );
  const client = createFirstPartyLlmClient({
    protocol: "openai-compatible",
    model: "test",
    credentials: {
      apiKey: "key",
      baseUrl: `${server.baseUrl}/v1`,
      useResponsesApi: true,
      headers: { "x-test": "yes" },
    },
  });
  const { done } = await collect(client, {
    ...request,
    cacheRetention: "long",
    messages: [
      ...request.messages,
      {
        role: "toolResult",
        toolCallId: "old",
        name: "search",
        content: "answer",
      },
    ],
  });
  expect(server.hits[0]).toMatchObject({
    url: "/v1/responses",
    headers: { "x-test": "yes" },
    body: {
      store: false,
      instructions: "stable",
      input: [
        { role: "developer", content: "dynamic" },
        { role: "user", content: [{ type: "input_text", text: "ping" }] },
        { type: "function_call_output", call_id: "old", output: "answer" },
      ],
      prompt_cache_key: "thread-1",
      prompt_cache_retention: "24h",
      stream: true,
    },
  });
  expect(done).toMatchObject({
    stopReason: "tool_calls",
    assistantMessage: {
      content: [
        { type: "thinking", text: "think more" },
        { type: "text", text: "hi" },
        {
          type: "toolCall",
          id: "call_1",
          name: "search",
          arguments: { q: "hi" },
        },
      ],
    },
    usage: {
      inputTokens: 100,
      outputTokens: 10,
      cachedInputTokens: 90,
      reasoningTokens: 4,
    },
  });
});
it.each([404, 405])(
  "falls back only for probed Responses endpoint (%s), then stays on chat",
  async (status) => {
    const server = await stub((hit, res) => {
      if (hit.url.endsWith("/responses"))
        json(
          res,
          { error: { message: "Unknown /responses endpoint" } },
          status,
        );
      else
        sse(res, [
          {
            choices: [
              { delta: { content: "fallback" }, finish_reason: "stop" },
            ],
          },
        ]);
    });
    let count = 0;
    const credentials = {
      apiKey: "key",
      baseUrl: `${server.baseUrl}/v1`,
      responsesApi: true,
    };
    const client = createFirstPartyLlmClient({
      protocol: "openai-compatible",
      model: "test",
      credentials,
      onResponsesFallback: () => {
        count++;
      },
    });
    for (let i = 0; i < 2; i++)
      expect(
        (await collect(client, request)).done.assistantMessage.content,
      ).toEqual([{ type: "text", text: "fallback" }]);
    expect(server.hits.map((hit) => hit.url)).toEqual([
      "/v1/responses",
      "/v1/chat/completions",
      "/v1/chat/completions",
    ]);
    expect(count).toBe(1);
    const explicit = createFirstPartyLlmClient({
      protocol: "openai-compatible",
      model: "test",
      credentials: { ...credentials, useResponsesApi: true },
      onResponsesFallback: () => {
        count++;
      },
    });
    await expect(collect(explicit, request)).rejects.toThrow();
    expect(server.hits).toHaveLength(4);
    expect(count).toBe(1);
  },
);
it("rejects a stream closed before a terminal Responses event", async () => {
  const server = await stub((_, res) =>
    sse(res, [{ type: "response.output_text.delta", delta: "partial" }]),
  );
  const client = createFirstPartyLlmClient({
    protocol: "openai-compatible",
    model: "test",
    credentials: {
      apiKey: "key",
      baseUrl: server.baseUrl,
      useResponsesApi: true,
    },
  });
  await expect(
    client.complete({ ...request, streaming: true }),
  ).rejects.toThrow(/stream truncated/);
});
it.each([
  ["max_output_tokens", "length"],
  ["content_filter", "content_filter"],
])("maps an incomplete Responses event (%s)", async (reason, stopReason) => {
  const server = await stub((_, res) =>
    sse(res, [
      {
        type: "response.incomplete",
        response: {
          ...response,
          status: "incomplete",
          incomplete_details: { reason },
        },
      },
    ]),
  );
  const client = createFirstPartyLlmClient({
    protocol: "openai-compatible",
    model: "test",
    credentials: {
      apiKey: "key",
      baseUrl: server.baseUrl,
      useResponsesApi: true,
    },
  });
  expect((await collect(client, request)).done.stopReason).toBe(stopReason);
});
it("rejects a failed Responses event", async () => {
  const server = await stub((_, res) =>
    sse(res, [
      {
        type: "response.failed",
        response: {
          ...response,
          status: "failed",
          error: { message: "Provider failed" },
        },
      },
    ]),
  );
  const client = createFirstPartyLlmClient({
    protocol: "openai-compatible",
    model: "test",
    credentials: {
      apiKey: "key",
      baseUrl: server.baseUrl,
      useResponsesApi: true,
    },
  });
  await expect(
    client.complete({ ...request, streaming: true }),
  ).rejects.toThrow("Provider failed");
});
it("rejects instructions overrides at both the factory and request entry points", async () => {
  const server = await stub((_, res) => json(res, response));
  const config = {
    protocol: "openai-compatible" as const,
    model: "test",
    credentials: {
      apiKey: "key",
      baseUrl: server.baseUrl,
      useResponsesApi: true,
    },
  };
  expect(() =>
    createFirstPartyLlmClient({
      ...config,
      extraBody: { instructions: "override" },
    }),
  ).toThrow(/instructions/);
  const client = createFirstPartyLlmClient(config);
  await expect(
    client.complete({ ...request, extraBody: { instructions: "override" } }),
  ).rejects.toThrow(/instructions/);
  expect(server.hits).toHaveLength(0);
});
it("sends image and PDF tool output as Responses input parts", async () => {
  const server = await stub((_, res) =>
    sse(res, [{ type: "response.completed", response }]),
  );
  const client = createFirstPartyLlmClient({
    protocol: "openai-compatible",
    model: "test",
    credentials: {
      apiKey: "key",
      baseUrl: server.baseUrl,
      useResponsesApi: true,
    },
  });
  await collect(client, {
    ...request,
    messages: [
      ...request.messages,
      {
        role: "toolResult",
        toolCallId: "call_1",
        name: "search",
        content: toolMedia,
      },
    ],
  });
  expect(server.hits[0]?.body.input).toEqual([
    { role: "developer", content: "dynamic" },
    { role: "user", content: [{ type: "input_text", text: "ping" }] },
    {
      type: "function_call_output",
      call_id: "call_1",
      output: [
        { type: "input_text", text: "Screenshot and PDF" },
        {
          type: "input_image",
          detail: "auto",
          image_url: `data:image/png;base64,${png}`,
        },
        {
          type: "input_file",
          filename: "document.pdf",
          file_data: `data:application/pdf;base64,${pdf}`,
        },
      ],
    },
  ]);
});
it("completes without streaming", async () => {
  const server = await stub((_, res) =>
    json(res, {
      ...response,
      output: [
        { type: "message", content: [{ type: "output_text", text: "hello" }] },
        call,
      ],
    }),
  );
  const client = createFirstPartyLlmClient({
    protocol: "openai-compatible",
    model: "test",
    credentials: {
      apiKey: "key",
      baseUrl: server.baseUrl,
      useResponsesApi: true,
    },
  });
  expect(
    await client.complete({ ...request, cacheRetention: "none" }),
  ).toMatchObject({
    stopReason: "tool_calls",
    assistantMessage: {
      content: [
        { type: "text", text: "hello" },
        { type: "toolCall", arguments: { q: "hi" } },
      ],
    },
  });
  expect(server.hits[0]?.body).toMatchObject({ stream: false });
  expect(server.hits[0]?.body).not.toHaveProperty("prompt_cache_key");
  await client.complete({ ...request, extraBody: { store: true } });
  expect(server.hits[1]?.body.store).toBe(true);
});
