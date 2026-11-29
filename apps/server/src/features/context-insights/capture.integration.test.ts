import { randomUUID } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { MemoryAgentEventStore } from "../../agent/engine/event-store.js";
import { runEngineTurn } from "../../agent/engine/loop.js";
import { createRetryPlugin } from "../../agent/engine/plugins/retry.js";
import { createModelRequestPort } from "../../agent/model-request.js";
import { createOpenAiChatClient } from "../../providers/llm/openai-chat.js";
import type { LlmClient, LlmMessage } from "../../providers/llm/types.js";
import { heldModel } from "../code-ui/model-stream.fixture.js";
import { createTaskWorkDatabase } from "../task-work/test-postgres-schema.js";
import { createContextRequestEnginePlugin } from "./capture.js";
import { createContextInspectionService } from "./service.js";

async function captureFixture(
  httpStatus?: number,
  options: { rejectedIndexes?: number[]; maxAttempts?: number } = {},
) {
  const database = await createTaskWorkDatabase();
  const provider = await heldModel({
    ...(httpStatus ? { rejectStatus: httpStatus } : {}),
    ...(options.rejectedIndexes
      ? { rejectRequestIndexes: options.rejectedIndexes }
      : {}),
  });
  let providerClosed = false;
  const closeProvider = async () => {
    if (providerClosed) return;
    providerClosed = true;
    await provider.close();
  };
  const service = createContextInspectionService({
    persistence: database.persistence,
    localInstance: database.localInstance,
    readPageCharacters: async () => 128,
  });
  const owner = {
    instanceId: database.instanceId,
    taskId: database.context.scope.taskId,
    runId: randomUUID(),
  };
  const model = createOpenAiChatClient("capture-model", {
    apiKey: "fixture-key",
    baseUrl: provider.baseUrl,
  });
  const controller = new AbortController();
  let usageCount = 0;
  const port = createModelRequestPort({
    llmRetry: { maxAttempts: options.maxAttempts ?? 1, infinite: false },
    signal: controller.signal,
    resolve: async () => ({
      model,
      owner: { provider: "instance", model: "capture-model" },
      effectiveOutputTokens: 100,
      inputTokenLimit: null,
    }),
    onUsage: async () => {
      usageCount++;
    },
    createRequestPlugins: (purpose) => [
      createContextRequestEnginePlugin(service.writer, owner, purpose),
    ],
  });
  return {
    port,
    model,
    async run(
      messages: readonly LlmMessage[],
      options: {
        llm?: LlmClient;
        maxAttempts?: number;
        maintenance?: boolean;
      } = {},
    ) {
      const eventStore = new MemoryAgentEventStore();
      const threadId = randomUUID();
      const plugins = [
        ...(options.maxAttempts
          ? [
              createRetryPlugin({
                llmRequestMaxRetries: options.maxAttempts,
                delay: async () => {},
              }),
            ]
          : []),
        createContextRequestEnginePlugin(service.writer, owner),
      ];
      if (!options.maintenance)
        await eventStore.appendBatch(
          threadId,
          messages.map((message) => {
            if (message.role === "user")
              return { type: "user_message", payload: message };
            if (message.role === "assistant")
              return { type: "assistant_message", payload: message };
            return { type: "tool_result", payload: message };
          }),
        );
      return runEngineTurn({
        instanceId: owner.instanceId,
        threadId,
        eventStore,
        llm: options.llm ?? model,
        systemPrompt: "模型检查",
        signal: controller.signal,
        plugins,
        ...(options.maintenance
          ? {
              async maintenance(context) {
                await context.complete({
                  systemPrompt: "模型检查",
                  messages,
                  signal: controller.signal,
                });
              },
            }
          : {}),
      });
    },
    provider,
    controller,
    closeProvider,
    request: {
      purpose: "goal-evaluation" as const,
      invocation: {
        providerId: randomUUID(),
        modelId: "capture-model",
        configRevision: 1,
        useResponsesApi: false,
        body: {},
        inputCapabilities: { image: false, pdf: false },
      },
      system: "评估规则",
      input: "任务证据",
      remainingTokens: null,
    },
    async summaries() {
      return (await service.list(database.actor, { taskId: owner.taskId }))
        .requests;
    },
    async read(part: "input" | "output") {
      const request = (
        await service.list(database.actor, { taskId: owner.taskId })
      ).requests[0];
      if (!request) throw new Error("请求记录尚未保存");
      const chunks: string[] = [];
      let offset: number | null = 0;
      while (offset !== null) {
        const page = await service.read(database.actor, {
          taskId: owner.taskId,
          requestId: request.id,
          part,
          offset,
        });
        chunks.push(page.text);
        offset = page.nextOffset;
      }
      return JSON.parse(chunks.join(""));
    },
    usageCount: () => usageCount,
    async close() {
      controller.abort();
      await closeProvider();
      await database.close();
    },
  };
}

describe.skipIf(process.env.KENFUTWORK_HARNESS_TEST_PG !== "1")(
  "真实模型流的上下文终态",
  () => {
    it("同一调用重试共享关联，同 Run 的并发同正文调用保持独立", async () => {
      const f = await captureFixture(503, {
        rejectedIndexes: [0],
        maxAttempts: 2,
      });
      try {
        const calls = Promise.allSettled([
          f.port(f.request),
          f.port(f.request),
        ]);
        await vi.waitFor(() => expect(f.provider.requests).toHaveLength(3), {
          timeout: 15_000,
        });
        f.provider.finish(1);
        f.provider.finish(2);
        expect((await calls).map((item) => item.status)).toEqual([
          "fulfilled",
          "fulfilled",
        ]);
        const saved = await f.summaries();
        expect(saved).toHaveLength(3);
        expect(new Set(saved.map(({ id }) => id)).size).toBe(3);
        expect(new Set(saved.map(({ runId }) => runId)).size).toBe(1);
        expect(saved).toEqual(
          expect.arrayContaining([
            expect.objectContaining({
              status: "failed",
              httpStatus: 503,
              attempt: { callId: expect.any(String), number: 1 },
            }),
            expect.objectContaining({
              status: "completed",
              attempt: { callId: expect.any(String), number: 2 },
            }),
          ]),
        );
        const failed = saved.find(({ status }) => status === "failed");
        if (!failed?.attempt) throw new Error("首次失败没有调用关联");
        const related = saved.filter(
          ({ attempt }) => attempt?.callId === failed.attempt?.callId,
        );
        expect(
          related.map(({ attempt, status }) => [attempt?.number, status]),
        ).toEqual([
          [2, "completed"],
          [1, "failed"],
        ]);
        const other = saved.filter(
          ({ id }) => !related.some((r) => r.id === id),
        );
        expect(other).toMatchObject([
          { status: "completed", attempt: { number: 1 } },
        ]);
        expect(other[0]?.attempt?.callId).toEqual(expect.any(String));
      } finally {
        await f.close();
      }
    }, 30_000);

    it("保存适配器包装的真实 HTTP 状态，正文有数字的本地失败仍保持未知", async () => {
      const f = await captureFixture(422);
      try {
        const failWrapped = async () => {
          const response = await fetch(
            `${f.provider.baseUrl}/chat/completions`,
            {
              method: "POST",
              body: JSON.stringify({
                messages: [{ role: "user", content: "请求失败测试" }],
              }),
            },
          );
          const body = await response.text();
          expect(response.ok).toBe(false);
          throw new Error("模型适配器调用失败", {
            cause: Object.assign(new Error(body), {
              status: "failed",
              response,
            }),
          });
        };
        await expect(
          f.run([{ role: "user", content: "检查失败记录" }], {
            llm: {
              ...f.model,
              async *stream() {
                yield await failWrapped();
              },
            },
          }),
        ).rejects.toThrow("模型适配器调用失败");
        expect(f.provider.requests).toHaveLength(1);
        const saved = await f.summaries();
        expect(saved).toMatchObject([{ status: "failed", httpStatus: 422 }]);
        expect(await f.read("output")).toBeNull();

        const failLocal = async () => {
          throw new Error(
            "本地解析失败，输入中包含 HTTP 429 和 AbortError 字样",
          );
        };
        await expect(
          f.run([{ role: "user", content: "检查本地失败记录" }], {
            llm: {
              ...f.model,
              async *stream() {
                yield await failLocal();
              },
            },
          }),
        ).rejects.toThrow("本地解析失败");
        expect(await f.summaries()).toMatchObject([
          { status: "failed", httpStatus: null },
          { status: "failed", httpStatus: 422 },
        ]);
      } finally {
        await f.close();
      }
    }, 30_000);

    it("第一方聚合请求的取消错误不保存部分输出或错误正文", async () => {
      const f = await captureFixture();
      try {
        const aborted: LlmClient = {
          ...f.model,
          async complete() {
            f.controller.abort(new Error("PRIVATE_STOP_REASON"));
            throw f.controller.signal.reason;
          },
          stream() {
            throw new Error("unexpected stream");
          },
        };
        await expect(
          f.run([{ role: "user", content: "检查聚合流取消记录" }], {
            llm: aborted,
            maintenance: true,
          }),
        ).rejects.toThrow("PRIVATE_STOP_REASON");
        expect(await f.summaries()).toMatchObject([
          { status: "cancelled", httpStatus: null, usage: null },
        ]);
        expect(await f.read("output")).toBeNull();
      } finally {
        await f.close();
      }
    }, 30_000);

    it.each([429, 503])(
      "外层重试分别保存 HTTP %s 的独立失败请求",
      async (status) => {
        const f = await captureFixture(status);
        try {
          await expect(
            f.run([{ role: "user", content: "检查外层重试记录" }], {
              maxAttempts: 3,
            }),
          ).rejects.toThrow();
          expect(f.provider.requests).toHaveLength(3);
          const saved = await f.summaries();
          expect(saved).toHaveLength(3);
          expect(new Set(saved.map((request) => request.id)).size).toBe(3);
          expect(saved.map((request) => request.attempt?.number)).toEqual([
            3, 2, 1,
          ]);
          expect(
            new Set(saved.map((request) => request.attempt?.callId)).size,
          ).toBe(1);
          expect(saved).toEqual(
            Array.from({ length: 3 }, () =>
              expect.objectContaining({
                status: "failed",
                httpStatus: status,
                purpose: "agent",
                usage: null,
              }),
            ),
          );
          expect(f.usageCount()).toBe(0);
        } finally {
          await f.close();
        }
      },
    );

    it("请求输入保存原生工具状态但不保存宿主数据", async () => {
      const f = await captureFixture();
      try {
        const pending = f.run([
          { role: "user", content: "生成图片" },
          {
            role: "assistant",
            content: [
              {
                type: "toolCall",
                id: "image-1",
                name: "generate_image",
                arguments: { prompt: "海报" },
              },
            ],
          },
          {
            role: "toolResult",
            toolCallId: "image-1",
            name: "generate_image",
            content: "生成结果保存失败",
            isError: true,
          },
        ]);
        await Promise.race([f.provider.firstRequest, pending]);
        f.provider.finish(0);
        await pending;
        expect(f.provider.requests[0]?.body.messages).toContainEqual({
          role: "tool",
          tool_call_id: "image-1",
          content: "生成结果保存失败",
        });
        const saved = await f.read("input");
        expect(saved.messages[0][3]).toMatchObject({
          type: "tool",
          data: {
            toolCallId: "image-1",
            content: "生成结果保存失败",
            isError: true,
          },
        });
        expect(JSON.stringify(saved)).not.toContain("private-output-path");
        expect((await f.summaries())[0]).not.toHaveProperty("attempt");
      } finally {
        await f.close();
      }
    });

    it.each(["run", "request"])(
      "%s 取消保存取消状态，任意取消原因不进入正文",
      async (kind) => {
        const f = await captureFixture();
        const caller = new AbortController();
        try {
          const pending = f.port({ ...f.request, signal: caller.signal });
          await Promise.race([f.provider.firstRequest, pending]);
          const controller = kind === "run" ? f.controller : caller;
          controller.abort(new Error("用户已取消操作"));
          await expect(pending).rejects.toThrow();
          await vi.waitFor(async () => {
            expect(await f.summaries()).toMatchObject([
              { status: "cancelled", purpose: "goal-evaluation", usage: null },
            ]);
          });
          expect(await f.read("output")).toBeNull();
          expect(f.usageCount()).toBe(0);
          expect(caller.signal.aborted).toBe(kind === "request");
          expect(f.controller.signal.aborted).toBe(kind === "run");
        } finally {
          await f.close();
        }
      },
    );

    it("原 Agent 流取消后记录取消状态，保留请求身份", async () => {
      const f = await captureFixture();
      try {
        const pending = f.run([{ role: "user", content: "取消当前模型请求" }]);
        await f.provider.firstRequest;
        f.controller.abort(new Error("PRIVATE_STOP_REASON"));
        expect(await pending).toMatchObject({ reason: "aborted" });
        await vi.waitFor(async () => {
          expect(await f.summaries()).toMatchObject([
            { status: "cancelled", purpose: "agent", usage: null },
          ]);
        });
        expect(await f.read("output")).toBeNull();
        expect(f.provider.requests).toHaveLength(1);
      } finally {
        await f.close();
      }
    }, 30_000);

    it("模型返回结束片段时取消仍记录为取消", async () => {
      const f = await captureFixture();
      try {
        const lateCancel: LlmClient = {
          ...f.model,
          async *stream(request) {
            for await (const event of f.model.stream(request)) {
              if (event.type === "done")
                f.controller.abort(new Error("PRIVATE_LATE_STOP_REASON"));
              yield event;
            }
          },
        };
        const pending = f.run([{ role: "user", content: "检查取消记录" }], {
          llm: lateCancel,
        });
        await f.provider.firstRequest;
        f.provider.finish(0);
        expect(await pending).toMatchObject({ reason: "aborted" });
        expect(f.controller.signal.aborted).toBe(true);
        expect(await f.summaries()).toMatchObject([
          { status: "cancelled", usage: null },
        ]);
        expect(await f.read("output")).toBeNull();
      } finally {
        await f.close();
      }
    }, 30_000);

    it("供应商流意外断开保存失败，错误正文不进入请求记录", async () => {
      const f = await captureFixture();
      try {
        const pending = f.port(f.request);
        await Promise.race([f.provider.firstRequest, pending]);
        const rejection = expect(pending).rejects.toThrow();
        await f.closeProvider();
        await rejection;
        await vi.waitFor(async () => {
          expect(await f.summaries()).toMatchObject([
            { status: "failed", httpStatus: null, usage: null },
          ]);
        });
        expect(await f.read("output")).toBeNull();
        expect(f.controller.signal.aborted).toBe(false);
        expect(f.usageCount()).toBe(0);
      } finally {
        await f.close();
      }
    });

    it.each([401, 429, 503])(
      "仅记录真实供应商的 HTTP %s 状态",
      async (status) => {
        const f = await captureFixture(status);
        try {
          await expect(f.port(f.request)).rejects.toThrow();
          expect(f.provider.requests).toHaveLength(1);
          expect(await f.summaries()).toMatchObject([
            { status: "failed", httpStatus: status, usage: null },
          ]);
          expect(await f.read("output")).toBeNull();
          expect(f.usageCount()).toBe(0);
        } finally {
          await f.close();
        }
      },
    );

    it.each([
      ["length", "length"],
      [null, undefined],
      ["fixture-private-reason", undefined],
    ])(
      "请求保留已知的停止原因 %s，未知终止原因不能伪装成功",
      async (providerReason, recordedReason) => {
        const f = await captureFixture();
        try {
          const pending = f.port(f.request);
          await Promise.race([f.provider.firstRequest, pending]);
          f.provider.finish(0, providerReason);
          if (recordedReason === undefined) {
            await expect(pending).rejects.toThrow("missing terminal event");
            expect(await f.summaries()).toMatchObject([
              { status: "failed", usage: null },
            ]);
            expect(await f.read("output")).toBeNull();
            expect(f.usageCount()).toBe(0);
            return;
          }
          expect(await pending).toMatchObject({
            text: "正在运行 1",
            usageObserved: false,
          });
          const before = await f.summaries();
          expect(before).toMatchObject([{ status: "completed", usage: null }]);
          const output = await f.read("output");
          expect(output).toMatchObject([
            {
              type: "ai",
              data: { content: [{ type: "text", text: "正在运行 1" }] },
            },
          ]);
          expect(output[0].data.finishReason).toBe(recordedReason);
          f.controller.abort(new Error("完成后取消"));
          expect(await f.summaries()).toEqual(before);
          expect(f.usageCount()).toBe(0);
        } finally {
          await f.close();
        }
      },
    );
  },
);
