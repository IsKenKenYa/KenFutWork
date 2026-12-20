import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import Fastify from "fastify";
import { afterEach, describe, expect, it } from "vitest";
import type { LocalActor } from "../features/local-instance/types.js";
import { previewMediaDriverSource } from "../features/media-drivers/preview.js";
import { ModelProviderServiceError } from "../features/model-providers/model-provider-service.js";
import { registerCorsHook } from "./cors.js";
import { registerMediaDriverRoutes } from "./media-drivers.js";

const ACTOR: LocalActor = {
  instanceId: "11111111-1111-4111-8111-111111111111",
  accessClientId: "22222222-2222-4222-8222-222222222222",
};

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

describe("media-drivers HTTP SSE route", () => {
  const cleanups: Array<() => Promise<void>> = [];

  afterEach(async () => {
    while (cleanups.length > 0) {
      await cleanups.pop()?.();
    }
  });

  it("跨源 POST SSE 响应保留 CORS 头、不因请求体读完误中止，并按前端约定包装 tool 事件", async () => {
    let llmCallCount = 0;
    const llmServer = createServer(async (req, res) => {
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(Buffer.from(chunk));
      llmCallCount += 1;
      await new Promise((resolve) => setTimeout(resolve, 40));

      res.writeHead(200, {
        "content-type": "text/event-stream; charset=utf-8",
      });
      if (llmCallCount === 1) {
        const toolChunk = {
          id: "chatcmpl-1",
          object: "chat.completion.chunk",
          choices: [
            {
              index: 0,
              delta: {
                role: "assistant",
                tool_calls: [
                  {
                    index: 0,
                    id: "call_1",
                    type: "function",
                    function: {
                      name: "submitDriver",
                      arguments: JSON.stringify({ source: VALID_DRIVER }),
                    },
                  },
                ],
              },
              finish_reason: null,
            },
          ],
        };
        const stopChunk = {
          id: "chatcmpl-1",
          object: "chat.completion.chunk",
          choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }],
        };
        res.write(`data: ${JSON.stringify(toolChunk)}\n\n`);
        res.write(`data: ${JSON.stringify(stopChunk)}\n\n`);
        res.write("data: [DONE]\n\n");
        res.end();
        return;
      }

      const textChunk = {
        id: "chatcmpl-2",
        object: "chat.completion.chunk",
        choices: [
          {
            index: 0,
            delta: { role: "assistant", content: "已生成驱动。" },
            finish_reason: null,
          },
        ],
      };
      const doneChunk = {
        id: "chatcmpl-2",
        object: "chat.completion.chunk",
        choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
      };
      res.write(`data: ${JSON.stringify(textChunk)}\n\n`);
      res.write(`data: ${JSON.stringify(doneChunk)}\n\n`);
      res.write("data: [DONE]\n\n");
      res.end();
    });

    await new Promise<void>((resolve) =>
      llmServer.listen(0, "127.0.0.1", resolve),
    );
    cleanups.push(
      () =>
        new Promise<void>((resolve, reject) => {
          llmServer.closeAllConnections();
          llmServer.close((err) => (err ? reject(err) : resolve()));
        }),
    );
    const llmPort = (llmServer.address() as AddressInfo).port;

    const app = Fastify();
    registerCorsHook(app, "http://localhost:3400");
    registerMediaDriverRoutes(app, {
      localAccess: {
        authenticate: async () => ACTOR,
      } as never,
      mediaDrivers: {
        preview: async (_actor: LocalActor, source: string) =>
          previewMediaDriverSource(source, { maxBytes: 1_048_576 }),
      } as never,
      modelProviders: {
        resolveCredentials: async () => ({
          instanceId: "33333333-3333-4333-8333-333333333333",
          name: "Magpie",
          protocol: "openai-compatible" as const,
          baseUrl: `http://127.0.0.1:${llmPort}/v1`,
          apiKey: "TEST_TOKEN",
          models: [
            {
              id: "deepseek-v4.1-flash",
              name: "DeepSeek V4.1 Flash",
              capability: "chat" as const,
            },
          ],
          configRevision: 1,
        }),
      } as never,
    });

    const address = await app.listen({ port: 0, host: "127.0.0.1" });
    cleanups.push(() => app.close());

    const res = await fetch(`${address}/api/media-drivers/agent/chat`, {
      method: "POST",
      headers: {
        origin: "http://localhost:3400",
        "content-type": "application/json",
        accept: "text/event-stream",
      },
      body: JSON.stringify({
        providerId: "33333333-3333-4333-8333-333333333333",
        modelId: "deepseek-v4.1-flash",
        messages: [{ role: "user", content: "生成示例驱动" }],
      }),
    });

    expect(res.status).toBe(200);
    expect(res.headers.get("access-control-allow-origin")).toBe(
      "http://localhost:3400",
    );
    expect(res.headers.get("access-control-allow-credentials")).toBe("true");
    expect(res.headers.get("content-type")).toContain("text/event-stream");

    const bodyText = await res.text();
    const events = bodyText
      .split(/\r?\n\r?\n/)
      .map((block) => block.trim())
      .filter((block) => block && !block.startsWith(":"))
      .map((block) => {
        let name = "";
        let data = "";
        for (const line of block.split(/\r?\n/)) {
          if (line.startsWith("event:")) name = line.slice(6).trim();
          if (line.startsWith("data:")) data += line.slice(5).trimStart();
        }
        return { name, data: JSON.parse(data) as Record<string, unknown> };
      });

    const toolEvents = events.filter((e) => e.name === "tool");
    expect(toolEvents.length).toBeGreaterThanOrEqual(2);
    expect(toolEvents[0]?.data).toMatchObject({
      event: { name: "submitDriver", status: "running" },
    });
    expect(toolEvents.at(-1)?.data).toMatchObject({
      event: { name: "submitDriver", status: "success" },
    });
    expect(events.some((e) => e.name === "preview")).toBe(true);
    expect(events.some((e) => e.name === "delta")).toBe(true);
    expect(events.at(-1)?.name).toBe("done");
    expect(llmCallCount).toBe(2);
  });

  it("客户端中途断开 SSE 时中止上游模型调用，供应商异常时推送 error 事件，且非 SSE JSON 保持统一错误结构", async () => {
    let upstreamAborted = false;
    let releaseUpstream: (() => void) | null = null;
    const llmServer = createServer(async (req, res) => {
      for await (const _chunk of req) {
        // drain
      }
      res.on("close", () => {
        if (!res.writableEnded) {
          upstreamAborted = true;
        }
      });
      res.writeHead(200, {
        "content-type": "text/event-stream; charset=utf-8",
      });
      res.write(
        `data: ${JSON.stringify({
          id: "chatcmpl-slow",
          object: "chat.completion.chunk",
          choices: [
            {
              index: 0,
              delta: { role: "assistant", content: "第一段" },
              finish_reason: null,
            },
          ],
        })}\n\n`,
      );
      await new Promise<void>((resolve) => {
        releaseUpstream = resolve;
      });
      if (!res.writableEnded) {
        res.end();
      }
    });

    await new Promise<void>((resolve) =>
      llmServer.listen(0, "127.0.0.1", resolve),
    );
    cleanups.push(async () => {
      releaseUpstream?.();
      await new Promise<void>((resolve, reject) => {
        llmServer.closeAllConnections();
        llmServer.close((err) => (err ? reject(err) : resolve()));
      });
    });
    const llmPort = (llmServer.address() as AddressInfo).port;

    const app = Fastify();
    registerCorsHook(app, "http://localhost:3400");
    registerMediaDriverRoutes(app, {
      localAccess: {
        authenticate: async () => ACTOR,
      } as never,
      mediaDrivers: {
        preview: async (_actor: LocalActor, source: string) =>
          previewMediaDriverSource(source, { maxBytes: 1_048_576 }),
      } as never,
      modelProviders: {
        resolveCredentials: async (_actor: LocalActor, providerId: string) => {
          if (providerId === "44444444-4444-4444-8444-444444444444") {
            throw new ModelProviderServiceError(
              "instance_not_found",
              "供应商不存在",
              404,
            );
          }
          return {
            instanceId: providerId,
            name: "Magpie",
            protocol: "openai-compatible" as const,
            baseUrl: `http://127.0.0.1:${llmPort}/v1`,
            apiKey: "TEST_TOKEN",
            models: [
              {
                id: "deepseek-v4.1-flash",
                name: "DeepSeek V4.1 Flash",
                capability: "chat" as const,
              },
            ],
            configRevision: 1,
          };
        },
      } as never,
    });

    const address = await app.listen({ port: 0, host: "127.0.0.1" });
    cleanups.push(() => app.close());

    // 1. 非 SSE JSON 遇到 ModelProviderServiceError 返回统一 applicationErrorResponseSchema。
    const jsonErr = await fetch(`${address}/api/media-drivers/agent/chat`, {
      method: "POST",
      headers: {
        origin: "http://localhost:3400",
        "content-type": "application/json",
        accept: "application/json",
      },
      body: JSON.stringify({
        providerId: "44444444-4444-4444-8444-444444444444",
        modelId: "deepseek-v4.1-flash",
        messages: [{ role: "user", content: "测试" }],
      }),
    });
    expect(jsonErr.status).toBe(404);
    expect(await jsonErr.json()).toEqual({
      error: { code: "instance_not_found", message: "供应商不存在" },
    });

    // 2. SSE 模式遇到供应商异常推送 event: error 并正常结束。
    const sseErr = await fetch(`${address}/api/media-drivers/agent/chat`, {
      method: "POST",
      headers: {
        origin: "http://localhost:3400",
        "content-type": "application/json",
        accept: "text/event-stream",
      },
      body: JSON.stringify({
        providerId: "44444444-4444-4444-8444-444444444444",
        modelId: "deepseek-v4.1-flash",
        messages: [{ role: "user", content: "测试" }],
      }),
    });
    expect(sseErr.status).toBe(200);
    const errText = await sseErr.text();
    expect(errText).toContain("event: error");
    expect(errText).toContain("供应商不存在");
    expect(errText).not.toContain("event: done");

    // 3. 客户端中途 abort SSE，上游模型请求随即被中止。
    const abortController = new AbortController();
    const sseRes = await fetch(`${address}/api/media-drivers/agent/chat`, {
      method: "POST",
      headers: {
        origin: "http://localhost:3400",
        "content-type": "application/json",
        accept: "text/event-stream",
      },
      signal: abortController.signal,
      body: JSON.stringify({
        providerId: "33333333-3333-4333-8333-333333333333",
        modelId: "deepseek-v4.1-flash",
        messages: [{ role: "user", content: "慢速流" }],
      }),
    });
    const reader = sseRes.body?.getReader();
    expect(reader).toBeTruthy();
    await reader?.read();
    abortController.abort();
    await reader?.cancel().catch(() => undefined);

    const deadline = Date.now() + 2000;
    while (!upstreamAborted && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    expect(upstreamAborted).toBe(true);
  });
});
