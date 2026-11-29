import { randomUUID } from "node:crypto";
import type { ModelCallPurpose, StreamEvent } from "@kenfutwork/shared";
import { heldModel } from "../features/code-ui/model-stream.fixture.js";
import { archiveTaskFixture } from "../features/context-history/test-fixture.js";
import { createRunUsageAccumulator } from "../features/usage/run-usage-accumulator.js";
import type { LlmMessage } from "../providers/llm/types.js";
import { resolveCompactionPlan } from "./auto-compact.js";
import { MemoryAgentEventStore } from "./engine/event-store.js";
import { runEngineTurn } from "./engine/loop.js";
import { createPruningAndCompactionPlugin } from "./engine/plugins/pruning-and-compaction.js";
import { createRetryPlugin } from "./engine/plugins/retry.js";
import { createFirstPartyAgentProvider } from "./engine/provider.js";
import type { EnginePlugin } from "./engine/types.js";
import { resolveInstanceModelExecution } from "./model-execution.js";
import { createRunModelRequestPort } from "./model-request.js";

export async function modelRetryFixture(
  rejected: readonly number[],
  failure = { status: 503, code: "temporarily_unavailable" },
) {
  const task = await archiveTaskFixture();
  const controller = new AbortController();
  const signal = AbortSignal.any([
    controller.signal,
    AbortSignal.timeout(15000),
  ]);
  let notify!: () => void;
  let requestHook: ((index: number) => void) | undefined;
  let configRevision = 1;
  const nextRequest = () =>
    new Promise<void>((resolve) => {
      notify = resolve;
    });
  let changed = nextRequest();
  const provider = await heldModel({
    rejectStatus: failure.status,
    rejectError: { message: "供应商拒绝本次请求", code: failure.code },
    rejectRequestIndexes: rejected,
    onRequest: (index) => {
      notify();
      requestHook?.(index);
    },
    usage: { promptTokens: 31, completionTokens: 4 },
  });
  const providerId = randomUUID();
  const runId = randomUUID();
  const threadId = randomUUID();
  const invocation = {
    providerId,
    modelId: "retry-model",
    configRevision: 1,
    useResponsesApi: false,
    body: { max_tokens: 100 },
    inputCapabilities: { image: false, pdf: false },
  };
  const providers = {
    resolveCredentials: async () => ({
      instanceId: providerId,
      name: "本机测试供应商",
      protocol: "openai-compatible" as const,
      baseUrl: provider.baseUrl,
      apiKey: "local-test-key",
      configRevision,
      models: [],
    }),
  };
  const starts: { id: string; purpose: ModelCallPurpose }[] = [];
  const errors: string[] = [];
  const ends: string[] = [];
  const observeRequest = (purpose: ModelCallPurpose): EnginePlugin[] => [
    {
      async wrapModelRequest(invoke, context) {
        const id = context.modelCallId;
        if (!id) throw new Error("缺少模型调用身份");
        starts.push({ id, purpose });
        try {
          return await invoke();
        } catch (error) {
          errors.push(id);
          throw error;
        }
      },
      afterModelRequest(_result, _request, context) {
        if (!context.modelCallId) throw new Error("缺少模型调用身份");
        ends.push(context.modelCallId);
      },
    },
  ];
  const usage = createRunUsageAccumulator();
  const published: StreamEvent[] = [];
  let consumed = 0;
  return {
    task,
    provider,
    signal,
    starts,
    errors,
    ends,
    usage,
    runId,
    published,
    request: {
      invocation,
      system: "评估规则",
      input: "实际任务证据",
      remainingTokens: null,
    },
    onRequest(hook: (index: number) => void) {
      requestHook = hook;
    },
    reviseProvider() {
      configRevision++;
    },
    port(maxAttempts: number, publish?: (event: StreamEvent) => Promise<void>) {
      return createRunModelRequestPort({
        actor: task.actor,
        runId,
        sessionId: task.identity.taskId,
        threadId,
        signal,
        providers,
        catalog: undefined,
        usage,
        llmRetry: { maxAttempts, infinite: false },
        assertCurrent: () => signal.throwIfAborted(),
        now: () => new Date().toISOString(),
        publish: async (event) => {
          published.push(event);
          await publish?.(event);
        },
        createRequestPlugins: observeRequest,
      });
    },
    async agent(
      maxAttempts: number,
      mode: "agent" | "automatic" | "manual",
      observe = true,
    ) {
      const execution = await resolveInstanceModelExecution({
        actor: task.actor,
        specifier: `${providerId}:retry-model`,
        invocation,
        providers,
        headers: { sessionId: task.identity.taskId, threadId },
      });
      const eventStore = new MemoryAgentEventStore();
      const retry = {
        llmRequestMaxRetries: maxAttempts,
        llmInfiniteRetry: false,
      };
      const plugins = (purpose: ModelCallPurpose) => [
        createRetryPlugin(retry),
        ...(observe ? observeRequest(purpose) : []),
      ];
      const plan = {
        trigger: { type: "tokens" as const, value: 1 },
        keep: { type: "messages" as const, value: 4 },
        source: "fraction" as const,
      };
      const session = await createFirstPartyAgentProvider(() => ({
        eventStore,
        threadId,
        instanceId: task.actor.instanceId,
        llm: execution.model,
        preset: "code",
        retry,
        manualCompactPlan: plan,
        extensions: (_agent, purpose = "agent") =>
          observe ? observeRequest(purpose).map((plugin) => ({ plugin })) : [],
      })).open({
        runId,
        sessionId: task.identity.taskId,
        conversationId: task.identity.taskId,
        signal,
        systemPrompt: "处理真实任务",
        tools: {
          catalog: [],
          execute: async () => {
            throw new Error("unexpected tool");
          },
        },
      });
      return {
        contextHistory: session.contextHistory,
        async run(messages: readonly LlmMessage[]) {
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
          const compact = resolveCompactionPlan({
            contextWindow: 10000,
            retention: {
              compactKeepMessages: 4,
              compactFallbackKeepMessages: 4,
            },
          });
          return runEngineTurn({
            instanceId: task.actor.instanceId,
            threadId,
            eventStore,
            llm: execution.model,
            signal,
            systemPrompt: "处理真实任务",
            plugins: [
              ...plugins("agent"),
              ...(mode === "automatic"
                ? [
                    createPruningAndCompactionPlugin({
                      keepMessages: compact.keep.value,
                      triggerTokens: compact.trigger.value,
                    }),
                  ]
                : []),
            ],
            modelRequestPlugins: plugins,
          });
        },
      };
    },
    threadConfig: { configurable: { thread_id: threadId } },
    async drive<T>(pending: Promise<T>): Promise<PromiseSettledResult<T>> {
      let settled = false;
      const done = pending.then(
        (value): PromiseFulfilledResult<T> => {
          settled = true;
          return { status: "fulfilled", value };
        },
        (reason): PromiseRejectedResult => {
          settled = true;
          return { status: "rejected", reason };
        },
      );
      while (!settled) {
        await Promise.race([changed, done]);
        changed = nextRequest();
        while (consumed < provider.requests.length) {
          const index = consumed++;
          if (!rejected.includes(index)) provider.finish(index);
        }
      }
      return done;
    },
    async close() {
      controller.abort();
      await provider.close();
      await task.cleanup();
    },
  };
}

export function retryHistory(): LlmMessage[] {
  return Array.from({ length: 20 }, (_, index) =>
    index % 2
      ? {
          role: "assistant",
          content: [
            {
              type: "text",
              text: index < 10 ? "历史操作".repeat(3000) : `答复${index}`,
            },
          ],
        }
      : {
          role: "user",
          content: index < 10 ? "真实任务".repeat(3000) : `问题${index}`,
        },
  );
}
