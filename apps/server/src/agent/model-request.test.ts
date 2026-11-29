import { createServer } from "node:http";
import { modelCatalogEntrySchema } from "@kenfutwork/shared";
import { afterEach, expect, it, vi } from "vitest";
import { evaluateGoal } from "../features/goals/evaluation.js";
import { createGoalService } from "../features/goals/service.js";
import { createRunUsageAccumulator } from "../features/usage/run-usage-accumulator.js";
import type {
  LlmClient,
  LlmCompletionResult,
  LlmRequest,
  LlmStreamEvent,
} from "../providers/llm/types.js";
import { calls, hang, modelFixture } from "./engine/test-llm.js";
import {
  createModelRequestPort,
  createRunModelRequestPort,
} from "./model-request.js";

function answer(
  text = '{"passed":true,"reason":"Evidence"}',
): LlmCompletionResult {
  return {
    assistantMessage: { role: "assistant", content: [{ type: "text", text }] },
    stopReason: "stop",
    usage: { inputTokens: 12, outputTokens: 5 },
  };
}
class RequestModel implements LlmClient {
  readonly protocol = "openai-compatible" as const;
  readonly model = "independent-request-test";
  requests: LlmRequest[] = [];
  answer: LlmCompletionResult;
  constructor(result = answer()) {
    this.answer = result;
  }
  async complete(request: LlmRequest): Promise<LlmCompletionResult> {
    this.requests.push(request);
    return this.answer;
  }
  async *stream(request: LlmRequest): AsyncIterable<LlmStreamEvent> {
    const result = await this.complete(request);
    for (const part of result.assistantMessage.content) {
      if (part.type === "text") yield { type: "text_delta", delta: part.text };
    }
    if (result.usageObserved !== false)
      yield { type: "usage", usage: result.usage };
    yield { type: "done", ...result };
  }
}
afterEach(() => vi.unstubAllEnvs());
const invocation = {
  providerId: "p",
  modelId: "m",
  configRevision: 3,
  body: { max_tokens: 10 },
  inputCapabilities: { image: false, pdf: false },
};
const request = {
  purpose: "goal-evaluation" as const,
  invocation,
  system: "Review independently",
  input: "Real receipt",
  remainingTokens: null,
};
function fixture(
  inputTokenLimit: number | null = null,
  model = new RequestModel(),
) {
  const controller = new AbortController();
  const resolve = vi.fn(async () => ({
    model: model as LlmClient,
    owner: { provider: "instance", model: "m" },
    effectiveOutputTokens: 10,
    inputTokenLimit,
  }));
  const onUsage = vi.fn(async () => {});
  return {
    model,
    controller,
    resolve,
    onUsage,
    port: createModelRequestPort({
      llmRetry: { maxAttempts: 1, infinite: false },
      resolve,
      signal: controller.signal,
      onUsage,
    }),
  };
}
it("同一模型响应的用量只归账一次", async () => {
  const f = fixture();
  expect((await f.port(request)).usageObserved).toBe(true);
  expect(f.onUsage).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ inputTokens: 12, outputTokens: 5 }),
  );
});

it("审查独立取消不停止所属Run，迟到原生用量仍记一次且结果不能复活许可", async () => {
  const f = fixture();
  const local = new AbortController();
  let release!: (value: LlmCompletionResult) => void;
  let nativeSignal: AbortSignal | undefined;
  const invoke = vi.spyOn(f.model, "complete").mockImplementation((input) => {
    nativeSignal = input.signal;
    return new Promise<LlmCompletionResult>((resolve) => {
      release = resolve;
    });
  });
  const pending = f.port({ ...request, signal: local.signal });
  const failed = expect(pending).rejects.toThrow("human answered");
  await vi.waitFor(() => expect(invoke).toHaveBeenCalledTimes(1));
  local.abort(new Error("human answered"));
  await failed;
  expect(nativeSignal?.aborted).toBe(false);
  expect(f.controller.signal.aborted).toBe(false);
  release(answer());
  await vi.waitFor(() => expect(f.onUsage).toHaveBeenCalledTimes(1));
  await vi.waitFor(() => expect(nativeSignal?.aborted).toBe(true));
  expect(f.onUsage).toHaveBeenCalledWith(
    expect.objectContaining({ inputTokens: 12, outputTokens: 5 }),
  );
});

it("真实 OpenAI Chat HTTP 流在独立取消后仍能接收并记账迟到用量", async () => {
  let finish!: () => void;
  const model = await modelFixture((_, res) => {
    hang(res);
    finish = () => {
      res.write(
        'data: {"choices":[{"index":0,"delta":{},"finish_reason":"stop"}]}\n\n',
      );
      res.write(
        'data: {"choices":[],"usage":{"prompt_tokens":12,"completion_tokens":5,"total_tokens":17}}\n\n',
      );
      res.end("data: [DONE]\n\n");
    };
  });
  const f = fixture();
  const execution = await f.resolve();
  let markPartial!: () => void;
  const partial = new Promise<void>((resolve) => {
    markPartial = resolve;
  });
  f.resolve.mockResolvedValue({
    ...execution,
    model: {
      ...model.llm,
      async *stream(req) {
        for await (const event of model.llm.stream(req)) {
          if (event.type === "text_delta") markPartial();
          yield event;
        }
      },
    },
  });
  const local = new AbortController();
  const pending = f.port({ ...request, signal: local.signal });
  const failed = expect(pending).rejects.toThrow("human answered");
  await partial;
  local.abort(new Error("human answered"));
  await failed;
  expect(f.controller.signal.aborted).toBe(false);
  expect(f.onUsage).not.toHaveBeenCalled();
  finish();
  await vi.waitFor(() =>
    expect(f.onUsage).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ inputTokens: 12, outputTokens: 5 }),
    ),
  );
  expect(model.hits).toHaveLength(1);
});

it("原生 tool_calls 终止原因即使没有工具段也必须标记工具调用", async () => {
  const model = await modelFixture((_, res) => calls(res, []));
  const f = fixture();
  f.resolve.mockResolvedValue({ ...(await f.resolve()), model: model.llm });
  expect((await f.port(request)).hasToolCalls).toBe(true);
});

it.each(["local timeout", "idle timeout", "drain timeout"])(
  "%s 立即或有界中止 transport，超时后的用量不记账",
  async (mode) => {
    vi.useFakeTimers();
    const f = fixture();
    const local = new AbortController();
    const execution = await f.resolve();
    let markEntered!: (signal: AbortSignal) => void;
    let release!: () => void;
    let markClosed!: () => void;
    const entered = new Promise<AbortSignal>((resolve) => {
      markEntered = resolve;
    });
    const released = new Promise<void>((resolve) => {
      release = resolve;
    });
    const closed = new Promise<void>((resolve) => {
      markClosed = resolve;
    });
    execution.model.stream = async function* (req) {
      try {
        if (!req.signal) throw new Error("missing transport signal");
        markEntered(req.signal);
        await released;
        yield { type: "usage", usage: { inputTokens: 12, outputTokens: 5 } };
      } finally {
        markClosed();
      }
    };
    f.resolve.mockResolvedValue(execution);
    try {
      const pending = f.port({ ...request, signal: local.signal });
      const failed = expect(pending).rejects.toThrow();
      const transport = await entered;
      if (mode === "idle timeout") {
        await vi.advanceTimersByTimeAsync(60_000);
      } else {
        local.abort(
          mode === "local timeout"
            ? new DOMException("request timed out", "TimeoutError")
            : new Error("human answered"),
        );
      }
      await failed;
      if (mode === "drain timeout") {
        expect(transport.aborted).toBe(false);
        await vi.advanceTimersByTimeAsync(5_000);
      }
      expect(transport.aborted).toBe(true);
      release();
      await closed;
      expect(f.onUsage).not.toHaveBeenCalled();
    } finally {
      f.controller.abort();
      release();
      vi.useRealTimers();
    }
  },
);

it("独立取消后宿主再取消，不记录脱离流的迟到用量", async () => {
  const f = fixture();
  const local = new AbortController();
  const execution = await f.resolve();
  let release!: () => void;
  let started!: () => void;
  let closed!: () => void;
  const entered = new Promise<void>((resolve) => {
    started = resolve;
  });
  const drained = new Promise<void>((resolve) => {
    closed = resolve;
  });
  let transportSignal: AbortSignal | undefined;
  execution.model.stream = async function* (req) {
    transportSignal = req.signal;
    try {
      started();
      await new Promise<void>((resolve) => {
        release = resolve;
      });
      yield { type: "usage", usage: { inputTokens: 12, outputTokens: 5 } };
    } finally {
      closed();
    }
  };
  f.resolve.mockResolvedValue(execution);
  const pending = f.port({ ...request, signal: local.signal });
  const failed = expect(pending).rejects.toThrow("human answered");
  await entered;
  local.abort(new Error("human answered"));
  await failed;
  expect(transportSignal?.aborted).toBe(false);
  f.controller.abort();
  expect(transportSignal?.aborted).toBe(true);
  release();
  await drained;
  expect(f.onUsage).not.toHaveBeenCalled();
});

it.each(["stop", "length", "end_turn", "max_tokens", "STOP"])(
  "独立请求保留原生终止原因%s供审批判定完整性",
  async (finishReason) => {
    const f = fixture();
    f.model.answer.nativeFinishReason = finishReason;
    expect((await f.port(request)).finishReason).toBe(finishReason);
  },
);

it("异步记账未成功前不能返回验收结果，失败必须透出", async () => {
  const f = fixture();
  let release!: () => void;
  let started!: () => void;
  const entered = new Promise<void>((resolve) => {
    started = resolve;
  });
  f.onUsage.mockImplementationOnce(async () => {
    started();
    await new Promise<void>((resolve) => {
      release = resolve;
    });
    throw new Error("usage persistence failed");
  });
  let finished = false;
  const pending = f.port(request).finally(() => {
    finished = true;
  });
  const outcome = pending.then(
    () => {},
    () => {},
  );
  try {
    await Promise.race([
      entered,
      outcome.then(() => {
        throw new Error("Request finished before usage accounting");
      }),
    ]);
    expect(finished).toBe(false);
    release();
    await expect(pending).rejects.toThrow("usage persistence failed");
  } finally {
    release?.();
  }
  expect(f.onUsage).toHaveBeenCalledTimes(1);
});

it("记账等待可取消，已开始的真实用量不重复记账或返回验收结果", async () => {
  const f = fixture();
  let release!: () => void;
  let started!: () => void;
  const entered = new Promise<void>((resolve) => {
    started = resolve;
  });
  f.onUsage.mockImplementationOnce(async () => {
    started();
    await new Promise<void>((resolve) => {
      release = resolve;
    });
  });
  const pending = f.port(request);
  const outcome = pending.then(
    () => {},
    () => {},
  );
  try {
    await Promise.race([
      entered,
      outcome.then(() => {
        throw new Error("Request finished before usage accounting");
      }),
    ]);
    f.controller.abort();
    await expect(pending).rejects.toThrow();
  } finally {
    release?.();
  }
  expect(f.onUsage).toHaveBeenCalledTimes(1);
  expect(f.resolve).toHaveBeenCalledTimes(1);
});

it("独立请求不绑定工具或历史，使用冻结配置并在返回前归账", async () => {
  const f = fixture();
  expect(await f.port(request)).toEqual({
    text: '{"passed":true,"reason":"Evidence"}',
    hasToolCalls: false,
    usageObserved: true,
  });
  expect(f.model.requests).toHaveLength(1);
  expect(f.model.requests[0]).toMatchObject({
    systemPrompt: request.system,
    messages: [{ role: "user", content: request.input }],
  });
  expect(f.model.requests[0]?.tools).toBeUndefined();
  expect(f.resolve).toHaveBeenNthCalledWith(1, invocation);
  expect(f.resolve).toHaveBeenNthCalledWith(2, invocation);
  expect(f.onUsage).toHaveBeenCalledWith(
    expect.objectContaining({
      inputTokens: 12,
      outputTokens: 5,
      modelCallId: expect.any(String),
      owner: { provider: "instance", model: "m" },
    }),
  );
});
it("预算不足时不发模型请求，不改变冻结输出参数", async () => {
  const f = fixture();
  await expect(f.port({ ...request, remainingTokens: 1 })).rejects.toThrow(
    "预算不足",
  );
  expect(f.model.requests).toEqual([]);
  expect(f.onUsage).not.toHaveBeenCalled();
  expect(invocation.body).toEqual({ max_tokens: 10 });
});

it("没有Goal总预算也必须在发送前拒绝超出模型窗口的完整请求", async () => {
  const f = fixture();
  const port = createModelRequestPort({
    llmRetry: { maxAttempts: 1, infinite: false },
    signal: f.controller.signal,
    onUsage: f.onUsage,
    resolve: async () => ({ ...(await f.resolve()), inputTokenLimit: 100 }),
  });
  await expect(
    port({ ...request, input: "actual evidence ".repeat(2_000) }),
  ).rejects.toThrow("模型输入预算");
  expect(f.model.requests).toEqual([]);
  expect(f.onUsage).not.toHaveBeenCalled();
});

it.each(["system", "input"] as const)(
  "完整请求的%s正文都进入窗口预检",
  async (part) => {
    const f = fixture(100);
    await expect(
      f.port({ ...request, [part]: "actual request context ".repeat(2_000) }),
    ).rejects.toThrow("模型输入预算");
    expect(f.model.requests).toEqual([]);
  },
);

it("窗口输入边界允许等于上限，少一个token即拒绝且未知窗口不猜上限", async () => {
  const estimate = Math.ceil(
    (request.system.length +
      JSON.stringify([{ role: "user", content: request.input }]).length) /
      4,
  );
  const equal = fixture(estimate);
  expect((await equal.port(request)).usageObserved).toBe(true);
  const smaller = fixture(estimate - 1);
  await expect(smaller.port(request)).rejects.toThrow("模型输入预算");
  expect(smaller.model.requests).toEqual([]);
  const unknown = fixture();
  expect(
    (await unknown.port({ ...request, input: "evidence ".repeat(2_000) }))
      .usageObserved,
  ).toBe(true);
});

it.each([0, -1, Number.NaN, Number.POSITIVE_INFINITY, 1.5])(
  "无效输入上限%s不能发送请求",
  async (limit) => {
    const f = fixture(limit);
    await expect(f.port(request)).rejects.toThrow("模型输入预算无效");
    expect(f.model.requests).toEqual([]);
  },
);
it("取消后不发送请求", async () => {
  const f = fixture();
  f.controller.abort();
  await expect(f.port(request)).rejects.toThrow();
  expect(f.resolve).not.toHaveBeenCalled();
  expect(f.model.requests).toEqual([]);
});
it("缺少真实用量不会伪造零用量", async () => {
  const f = fixture();
  f.model.answer = { ...answer(), usageObserved: false };
  expect(
    await evaluateGoal({
      request: f.port,
      invocation,
      goal: createGoalService().create(null, {
        goalId: "goal",
        objective: "真实文件操作",
        branchGeneration: 1,
        at: 0,
      }),
      evidence: [{ sourceId: "actual-receipt", passed: true }],
      executionFacts: {
        complete: true,
        runs: [],
        userInputs: [],
        pendingUserInputs: [],
        tools: [],
      },
      proposal: { passed: true, reason: "File receipt" },
    }),
  ).toEqual({ error: "独立评估未返回用量，目标尚未验收。" });
  expect(f.onUsage).not.toHaveBeenCalled();
});
it.each([
  { outputTokens: 5 },
  { inputTokens: -1, outputTokens: 5 },
  { inputTokens: 12, outputTokens: 1.5 },
  { inputTokens: Number.MAX_SAFE_INTEGER + 1, outputTokens: 5 },
  { inputTokens: 12, outputTokens: 5, cachedInputTokens: -1 },
])("返回消息无效用量%j拒绝记账，不估算或补零", async (usage) => {
  const f = fixture(
    null,
    new RequestModel({
      ...answer("Review"),
      usage: usage as LlmCompletionResult["usage"],
    }),
  );
  expect((await f.port(request)).usageObserved).toBe(false);
  expect(f.onUsage).not.toHaveBeenCalled();
});
it("供应商明确返回零用量时只记录真实零值", async () => {
  const f = fixture(
    null,
    new RequestModel({
      ...answer("Review"),
      usage: { inputTokens: 0, outputTokens: 0 },
    }),
  );
  expect((await f.port(request)).usageObserved).toBe(true);
  expect(f.onUsage).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ inputTokens: 0, outputTokens: 0 }),
  );
});
it("意外工具调用仅作为失败事实返回，绝不执行", async () => {
  const f = fixture();
  f.model.answer = {
    ...answer(),
    stopReason: "tool_calls",
    assistantMessage: {
      role: "assistant",
      content: [
        {
          type: "toolCall",
          name: "Bash",
          arguments: { command: "touch result" },
          id: "unexpected",
        },
      ],
    },
  };
  expect((await f.port(request)).hasToolCalls).toBe(true);
  expect(f.model.requests).toHaveLength(1);
});
it("评估期间配置修订变化拒绝返回结果，但已产生用量仍归账", async () => {
  const f = fixture();
  f.resolve.mockImplementationOnce(async () => ({
    model: f.model,
    owner: { provider: "instance", model: "m" },
    effectiveOutputTokens: 10,
    inputTokenLimit: null,
  }));
  f.resolve.mockRejectedValueOnce(new Error("配置已改变"));
  await expect(f.port(request)).rejects.toThrow("配置已改变");
  expect(f.onUsage).toHaveBeenCalledTimes(1);
});

it("真实协议适配器发送冻结无工具请求，用量加入原Run账本并发布累计值", async () => {
  const bodies: Record<string, unknown>[] = [];
  const server = createServer(async (req, res) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    bodies.push(JSON.parse(body));
    res.writeHead(200, { "content-type": "text/event-stream" });
    res.write(
      `data: ${JSON.stringify({
        id: "review",
        object: "chat.completion.chunk",
        created: 1,
        model: "m",
        choices: [
          {
            index: 0,
            delta: {
              role: "assistant",
              content: '{"passed":false,"reason":"Missing file"}',
            },
            finish_reason: "stop",
          },
        ],
        usage: { prompt_tokens: 12, completion_tokens: 5, total_tokens: 17 },
      })}\n\n`,
    );
    res.end("data: [DONE]\n\n");
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const address = server.address();
    if (!address || typeof address === "string")
      throw new Error("No stub port");
    const providerId = "00000000-0000-4000-8000-000000000001";
    const actor = { instanceId: "instance", accessClientId: null };
    const usage = createRunUsageAccumulator();
    usage.update("run", "execution", {
      instanceId: actor.instanceId,
      accessClientId: null,
      provider: "instance",
      model: "m",
      providerInstanceId: providerId,
      inputTokens: 100,
      outputTokens: 20,
    });
    const publish = vi.fn(async () => {});
    const entry = modelCatalogEntrySchema.parse({
      id: "m",
      name: "M",
      capability: "chat",
      model: {
        id: "m",
        name: "M",
        capability: "chat",
        contextWindow: 256,
        maxOutputTokens: 9_999,
      },
      provider: {
        instanceId: providerId,
        name: "stub",
        protocol: "openai-compatible",
        scope: "local",
      },
    });
    const catalog = {
      validateSpecifier: async (): Promise<{ ok: true }> => ({ ok: true }),
      listCatalog: vi.fn(async () => [
        {
          ...entry,
          provider: {
            ...entry.provider,
            instanceId: "00000000-0000-4000-8000-000000000002",
          },
          model: { ...entry.model, contextWindow: 1 },
        },
        entry,
      ]),
    };
    const port = createRunModelRequestPort({
      llmRetry: { maxAttempts: 1, infinite: false },
      actor,
      runId: "run",
      sessionId: "task",
      threadId: "thread",
      signal: new AbortController().signal,
      usage,
      publish,
      assertCurrent: () => {},
      now: () => "2026-10-13T00:00:00.000Z",
      catalog,
      providers: {
        resolveCredentials: async () => ({
          instanceId: providerId,
          name: "stub",
          protocol: "openai-compatible",
          baseUrl: `http://127.0.0.1:${address.port}/v1`,
          apiKey: "synthetic-test-key",
          configRevision: 3,
          models: [],
        }),
      },
    });
    await expect(
      port({
        ...request,
        invocation: { ...invocation, providerId },
        input: "real evidence ".repeat(2_000),
      }),
    ).rejects.toThrow("模型输入预算");
    expect(bodies).toEqual([]);
    expect(publish).not.toHaveBeenCalled();
    expect(
      await port({ ...request, invocation: { ...invocation, providerId } }),
    ).toEqual({
      text: '{"passed":false,"reason":"Missing file"}',
      hasToolCalls: false,
      usageObserved: true,
      finishReason: "stop",
    });
    expect(bodies).toHaveLength(1);
    expect(bodies[0]).toMatchObject({ model: "m", max_tokens: 10 });
    expect(bodies[0]).not.toHaveProperty("tools");
    expect(bodies[0]).not.toHaveProperty("tool_choice");
    expect(publish).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "run.usage",
        runId: "run",
        inputTokens: 12,
        outputTokens: 5,
        runInputTokens: 112,
        runOutputTokens: 25,
      }),
    );
    expect(usage.take("run")).toEqual([
      expect.objectContaining({ inputTokens: 112, outputTokens: 25 }),
    ]);
    catalog.listCatalog.mockRejectedValueOnce(new Error("catalog unavailable"));
    await expect(
      port({ ...request, invocation: { ...invocation, providerId } }),
    ).rejects.toThrow("catalog unavailable");
    expect(bodies).toHaveLength(1);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

it("供应商忽略取消时宿主仍退出独立请求，迟到结果不能归账", async () => {
  const f = fixture();
  let release: (() => void) | undefined;
  const started = new Promise<void>((resolve) => {
    f.model.complete = async () => {
      resolve();
      await new Promise<void>((finish) => {
        release = finish;
      });
      return f.model.answer;
    };
  });
  const pending = f.port(request);
  await started;
  f.controller.abort();
  await expect(pending).rejects.toThrow();
  release?.();
  await Promise.resolve();
  expect(f.onUsage).not.toHaveBeenCalled();
});
