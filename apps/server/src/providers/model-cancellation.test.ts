import { createServer, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { expect, it, vi } from "vitest";
import { createFirstPartyLlmClient } from "./llm/resolve.js";
import type { LlmClient, LlmRequest } from "./llm/types.js";

function request(text: string, signal?: AbortSignal): LlmRequest {
  return {
    systemPrompt: "",
    messages: [{ role: "user", content: text }],
    ...(signal ? { signal } : {}),
  };
}
async function consume(
  model: LlmClient,
  input: LlmRequest,
  streaming: boolean,
) {
  if (!streaming) return model.complete(input);
  for await (const event of model.stream(input)) {
    if (event.type === "done") return event;
  }
  throw new Error("模型未完成请求");
}

async function pendingProvider() {
  const requests: Array<{
    response: ServerResponse;
    closed: boolean;
    body: Record<string, unknown>;
  }> = [];
  const server = createServer(async (request, response) => {
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(Buffer.from(chunk));
    const entry = {
      response,
      closed: false,
      body: JSON.parse(Buffer.concat(chunks).toString("utf8")),
    };
    requests.push(entry);
    response.once("close", () => {
      entry.closed = true;
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      server.off("error", reject);
      resolve();
    });
  });
  return {
    baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    requests,
    async close() {
      server.closeAllConnections();
      await new Promise<void>((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()));
      });
    },
  };
}

it.each(
  (["openai-compatible", "anthropic", "gemini"] as const).flatMap((protocol) =>
    [false, true].map((streaming) => ({ protocol, streaming })),
  ),
)(
  "$protocol streaming=$streaming 取消关闭实际 HTTP 请求",
  async ({ protocol, streaming }) => {
    const provider = await pendingProvider();
    const controller = new AbortController();
    let outcome: Promise<PromiseSettledResult<unknown>[]> | undefined;
    try {
      const model = createFirstPartyLlmClient({
        protocol,
        model: "cancellation-model",
        credentials: {
          apiKey: "local-test-key",
          baseUrl: provider.baseUrl,
        },
      });
      outcome = Promise.allSettled([
        consume(model, request("等待取消", controller.signal), streaming),
      ]);
      await vi.waitFor(() => expect(provider.requests).toHaveLength(1));
      controller.abort(new DOMException("停止当前模型请求", "AbortError"));
      await vi.waitFor(() => expect(provider.requests[0]?.closed).toBe(true));
      expect(await outcome).toMatchObject([{ status: "rejected" }]);
      expect(provider.requests).toHaveLength(1);
    } finally {
      controller.abort();
      await provider.close();
      await outcome;
    }
  },
);

it("Gemini 开始前已取消时不发送 HTTP 请求", async () => {
  const provider = await pendingProvider();
  const controller = new AbortController();
  controller.abort(new DOMException("请求已取消", "AbortError"));
  try {
    const model = createFirstPartyLlmClient({
      protocol: "gemini",
      model: "cancelled-model",
      credentials: { apiKey: "local-test-key", baseUrl: provider.baseUrl },
    });
    await expect(
      model.complete(request("不应发送", controller.signal)),
    ).rejects.toThrow();
    expect(provider.requests).toHaveLength(0);
  } finally {
    await provider.close();
  }
});

it.each([true, false])(
  "同一 Gemini 模型并发时只取消指定请求，第二个信号 %s",
  async (withSecondSignal) => {
    const provider = await pendingProvider();
    const first = new AbortController();
    const second = new AbortController();
    let outcome: Promise<PromiseSettledResult<unknown>[]> | undefined;
    try {
      const model = createFirstPartyLlmClient({
        protocol: "gemini",
        model: "concurrent-model",
        credentials: { apiKey: "local-test-key", baseUrl: provider.baseUrl },
      });
      outcome = Promise.allSettled([
        model.complete(request("请求一", first.signal)),
        model.complete(
          request("请求二", withSecondSignal ? second.signal : undefined),
        ),
      ]);
      await vi.waitFor(() => expect(provider.requests).toHaveLength(2));
      const [one, two] = ["请求一", "请求二"].map((text) =>
        provider.requests.find((request) =>
          JSON.stringify(request.body).includes(text),
        ),
      );
      if (!one || !two) throw new Error("并发模型请求未到达供应商");
      first.abort(new DOMException("仅停止请求一", "AbortError"));
      await vi.waitFor(() => expect(one.closed).toBe(true));
      expect(two.closed).toBe(false);
      expect(second.signal.aborted).toBe(false);
      two.response.writeHead(200, { "content-type": "application/json" });
      two.response.end(
        JSON.stringify({
          candidates: [
            {
              index: 0,
              content: { role: "model", parts: [{ text: "独立请求完成" }] },
              finishReason: "STOP",
            },
          ],
        }),
      );
      expect(await outcome).toMatchObject([
        { status: "rejected" },
        {
          status: "fulfilled",
          value: {
            assistantMessage: {
              content: [{ type: "text", text: "独立请求完成" }],
            },
          },
        },
      ]);
      expect(provider.requests).toHaveLength(2);
    } finally {
      first.abort();
      second.abort();
      await provider.close();
      await outcome;
    }
  },
);
