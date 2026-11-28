import { expect, it } from "vitest";
import { createFirstPartyLlmClient } from "./resolve.js";
import { collect, request, sse, stub } from "./test-http.js";

const credentials = { apiKey: "key" };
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

it("explicit false selects Chat even when Responses was probed", async () => {
  const server = await stub((_, res) =>
    sse(res, [
      { choices: [{ delta: { content: "chat" }, finish_reason: "stop" }] },
    ]),
  );
  const client = createFirstPartyLlmClient({
    protocol: "openai-compatible",
    model: "test",
    credentials: {
      ...credentials,
      baseUrl: server.baseUrl,
      responsesApi: true,
      useResponsesApi: false,
    },
  });
  await collect(client, request);
  expect(server.hits[0]?.url).toBe("/chat/completions");
});
