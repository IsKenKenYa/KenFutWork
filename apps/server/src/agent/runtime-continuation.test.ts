import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { StreamEvent } from "@kenfutwork/shared";
import { instanceSettingsSchema } from "@kenfutwork/shared";
import { expect, it, vi } from "vitest";
import type {
  LlmClient,
  LlmCompletionResult,
  LlmRequest,
} from "../providers/llm/types.js";
import { createAgentPersistenceService } from "./persistence/index.js";
import { createAgentRunService } from "./runtime.js";
import {
  createRuntimeTestInstance,
  RUNTIME_TEST_ACTOR,
} from "./runtime-test-fixtures.js";

/** 第一方供应商派生真实后台子代理，仅模型响应使用固定测试内容。 */
async function fixture(mode: "pending" | "settled" | "cancel" | "limit") {
  const directory = await mkdtemp(join(tmpdir(), "kfw-continuation-"));
  const persistence = createAgentPersistenceService({});
  const store = await persistence.eventStoreFor(RUNTIME_TEST_ACTOR.instanceId);
  let settleChild!: () => void;
  let childStarted = false;
  let childAborted = false;
  let childCompleted = false;
  let dispatched = false;
  const rounds: LlmRequest[] = [];
  const childGate = new Promise<void>((resolve) => {
    settleChild = resolve;
  });
  const append = store.append.bind(store);
  vi.spyOn(store, "append").mockImplementation(async (...args) => {
    const event = await append(...args);
    if (event.type === "task_state" && event.payload.status === "completed")
      childCompleted = true;
    return event;
  });
  const text = (value: string): LlmCompletionResult => ({
    assistantMessage: {
      role: "assistant",
      content: [{ type: "text", text: value }],
    },
    usage: { inputTokens: 1, outputTokens: 1 },
    stopReason: "stop",
  });
  const model: LlmClient = {
    protocol: "openai-compatible",
    model: "fixture",
    async complete() {
      throw new Error("unexpected summary");
    },
    async *stream(request) {
      if (request.systemPrompt.includes("你是代码调研专员")) {
        childStarted = true;
        await Promise.race([
          childGate,
          new Promise<void>((resolve) => {
            const abort = () => {
              childAborted = true;
              resolve();
            };
            if (request.signal?.aborted) abort();
            else
              request.signal?.addEventListener("abort", abort, { once: true });
          }),
        ]);
        request.signal?.throwIfAborted();
        yield { type: "done", ...text("调研完成") };
        return;
      }
      if (!dispatched) {
        dispatched = true;
        yield {
          type: "done",
          assistantMessage: {
            role: "assistant",
            content: [
              {
                type: "toolCall",
                id: "background-child",
                name: "task_background",
                arguments: {
                  subagent_type: "explore",
                  description: "读取事实",
                },
              },
            ],
          },
          usage: { inputTokens: 1, outputTokens: 1 },
          stopReason: "tool_calls",
        };
        return;
      }
      await vi.waitFor(() => expect(childStarted).toBe(true));
      const { signal: _signal, ...snapshot } = request;
      rounds.push(structuredClone(snapshot));
      if (mode === "settled" || (mode === "pending" && rounds.length === 2)) {
        settleChild();
        await vi.waitFor(() => expect(childCompleted).toBe(true));
      }
      if (mode === "cancel") {
        await new Promise<void>((resolve) => {
          if (request.signal?.aborted) resolve();
          else
            request.signal?.addEventListener("abort", () => resolve(), {
              once: true,
            });
        });
        return;
      }
      yield { type: "done", ...text(`已处理第${rounds.length}轮输入`) };
    },
  };
  const runtime = createAgentRunService({
    model,
    agentPersistenceService: persistence,
    blob: {} as never,
    env: {
      agentBackendMode: "filesystem",
      agentFilesRoot: directory,
      sandboxRoot: directory,
      agentModel: "test-model",
      port: 0,
      version: "test",
      webOrigin: "http://localhost:3000",
    },
    localInstance: createRuntimeTestInstance(),
    settingsService: {
      getInstanceSettings: async () =>
        instanceSettingsSchema.parse({
          defaultModel: "fixture",
          autoCompactEnabled: false,
          subagentMaxContinuations: 2,
          llmRequestMaxRetries: 1,
        }),
    } as never,
    agentRunMetadataService: { updateRun: async () => {} } as never,
  });
  const { runId } = runtime.createRun(
    {
      preset: "code",
      conversationId: "conv-cont-1",
      prompt: "派个后台任务",
      sessionId: "sess-cont-1",
    },
    { threadId: "thread-cont-1", actor: RUNTIME_TEST_ACTOR },
  );
  const events: StreamEvent[] = [];
  const pump = async () => {
    for await (const event of runtime.streamRun(runId)) events.push(event);
  };
  return {
    runtime,
    runId,
    rounds,
    events,
    pump,
    get childAborted() {
      return childAborted;
    },
    async close() {
      settleChild();
      await runtime.cancelRunAndWait(runId);
      await persistence.dispose();
      await rm(directory, { recursive: true, force: true });
    },
  };
}

it("收尾时仍挂起：吞掉 completed → 通知重入 → 全结算后才放行终态", async () => {
  const f = await fixture("pending");
  try {
    await f.pump();
    expect(f.rounds).toHaveLength(3);
    expect(f.rounds[1]?.messages.at(-1)?.content).toContain(
      "<task-notifications>",
    );
    expect(f.rounds[2]?.messages.at(-1)?.content).toContain("调研完成");
    expect(f.events.filter((e) => e.type === "run.completed")).toHaveLength(1);
    expect(f.events.at(-1)?.type).toBe("run.completed");
    expect(f.events.filter((e) => e.type === "task.notification")).toEqual([
      expect.objectContaining({
        kind: "subagent",
        status: "completed",
        summary: "调研完成",
      }),
    ]);
  } finally {
    await f.close();
  }
});

it("先结算后收尾：最终通知注入模型一次后放行终态", async () => {
  const f = await fixture("settled");
  try {
    await f.pump();
    expect(f.rounds).toHaveLength(2);
    expect(f.rounds[1]?.messages.at(-1)?.content).toContain("调研完成");
    expect(f.rounds[1]?.messages.at(-1)?.content).not.toContain(
      "仍有后台任务在跑",
    );
    expect(f.events.filter((e) => e.type === "run.completed")).toHaveLength(1);
    expect(f.events.at(-1)?.type).toBe("run.completed");
    expect(f.events.filter((e) => e.type === "task.notification")).toHaveLength(
      1,
    );
  } finally {
    await f.close();
  }
});

it("取消：模型流挂着 + 后台任务挂着，cancelRun 后以 run.canceled 收尾（不续轮）", async () => {
  const f = await fixture("cancel");
  try {
    const pump = f.pump();
    await vi.waitFor(() => expect(f.rounds).toHaveLength(1));
    expect(f.runtime.cancelRun(f.runId)).not.toBeNull();
    await pump;
    expect(f.rounds).toHaveLength(1);
    expect(f.events.at(-1)?.type).toBe("run.canceled");
    expect(f.events.filter((e) => e.type === "run.completed")).toHaveLength(0);
    expect(f.childAborted).toBe(true);
  } finally {
    await f.close();
  }
});

it("续轮打到治理上限后放行终态，残留任务被 abortAll 收割并发取消通知", async () => {
  const f = await fixture("limit");
  try {
    await f.pump();
    expect(f.rounds).toHaveLength(3);
    expect(f.events.at(-1)?.type).toBe("run.completed");
    expect(f.events.filter((e) => e.type === "task.notification")).toEqual([
      expect.objectContaining({ status: "canceled", kind: "subagent" }),
    ]);
    expect(f.childAborted).toBe(true);
  } finally {
    await f.close();
  }
});
