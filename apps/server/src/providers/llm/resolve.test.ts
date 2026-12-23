import Fastify from "fastify";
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
