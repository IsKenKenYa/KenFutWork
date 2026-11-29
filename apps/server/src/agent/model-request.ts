import { randomUUID } from "node:crypto";
import {
  type ModelCallPurpose,
  resolveContextWindow,
  type StreamEvent,
} from "@kenfutwork/shared";
import type { LocalActor } from "../features/local-instance/types.js";
import type { ModelCatalogService } from "../features/model-providers/model-catalog-service.js";
import { estimateModelCostUsd } from "../features/model-providers/model-cost.js";
import type { RunUsageAccumulator } from "../features/usage/run-usage-accumulator.js";
import type {
  LlmClient,
  LlmCompletionResult,
  LlmRequest,
  LlmStreamEvent,
} from "../providers/llm/types.js";
import type { ModelInvocationSnapshot } from "../providers/types.js";
import { resolveInputTokenLimit } from "./auto-compact.js";
import { MemoryAgentEventStore } from "./engine/event-store.js";
import { runEngineTurn } from "./engine/loop.js";
import type { EnginePlugin } from "./engine/types.js";
import {
  type LlmRequestRetryPolicy,
  withLlmRequestRetry,
} from "./llm-request-retry.js";
import type { ModelCallUsage, ModelUsageOwner } from "./model-call-usage.js";
import { resolveInstanceModelExecution } from "./model-execution.js";
import { withStreamIdleGuard } from "./stream-idle-guard.js";

/** Private host port: a fresh, tool-free request, accounted to the owning Run. */
export interface ModelRequest {
  purpose: Extract<ModelCallPurpose, "goal-evaluation" | "approval-review">;
  invocation: ModelInvocationSnapshot;
  system: string;
  input: string;
  remainingTokens: number | null;
  /** A caller can cancel its independent request without stopping the owning Run. */
  signal?: AbortSignal | undefined;
}
export interface ModelRequestResult {
  text: string;
  hasToolCalls: boolean;
  usageObserved: boolean;
  finishReason?: string | undefined;
}
export type ModelRequestPort = (
  request: ModelRequest,
) => Promise<ModelRequestResult>;
export function createModelRequestPort(options: {
  llmRetry: LlmRequestRetryPolicy;
  resolve(invocation: ModelInvocationSnapshot): Promise<{
    model: LlmClient;
    owner: ModelUsageOwner;
    effectiveOutputTokens: number | null;
    inputTokenLimit: number | null;
  }>;
  signal: AbortSignal;
  onUsage(usage: ModelCallUsage): Promise<void>;
  createRequestPlugins?(
    purpose: ModelRequest["purpose"],
  ): readonly EnginePlugin[];
}): ModelRequestPort {
  return async (request) => {
    const signal = request.signal
      ? AbortSignal.any([options.signal, request.signal])
      : options.signal;
    signal.throwIfAborted();
    const input: LlmRequest = {
      systemPrompt: request.system,
      messages: [{ role: "user", content: request.input }],
      signal,
    };
    const inputTokens = Math.ceil(
      (input.systemPrompt.length + JSON.stringify(input.messages).length) / 4,
    );
    const result = await withLlmRequestRetry(
      async () => {
        let execution: Awaited<ReturnType<typeof options.resolve>>;
        try {
          execution = await options.resolve(request.invocation);
        } catch (error) {
          throw Object.assign(
            new Error(
              error instanceof Error ? error.message : "模型配置解析失败",
              { cause: error },
            ),
            {
              retryable: false,
            },
          );
        }
        if (execution.inputTokenLimit !== null) {
          if (
            !Number.isSafeInteger(execution.inputTokenLimit) ||
            execution.inputTokenLimit <= 0
          )
            throw new Error("模型输入预算无效，请检查模型设置。");
          if (inputTokens > execution.inputTokenLimit)
            throw new Error(
              "上下文估算超出模型输入预算，请调整模型或保留设置。",
            );
        }
        if (
          request.remainingTokens !== null &&
          (execution.effectiveOutputTokens === null ||
            inputTokens + execution.effectiveOutputTokens >
              request.remainingTokens)
        )
          throw new Error("剩余目标预算不足以执行独立评估，请调整预算后恢复。");
        signal.throwIfAborted();
        const modelCallId = randomUUID();
        let usageObserved = false;
        const model = execution.model;
        // Maintenance path has no conversation messages or tool execution, but uses the same observation hooks.
        const guarded: LlmClient = {
          ...model,
          async complete(req) {
            const controller = new AbortController();
            const transportSignal = AbortSignal.any([
              options.signal,
              controller.signal,
            ]);
            const guardSignal = AbortSignal.any([signal, controller.signal]);
            let draining = false;
            let started = false;
            try {
              async function* observedStream() {
                for await (const event of model.stream({
                  ...req,
                  streaming: true,
                  signal: transportSignal,
                })) {
                  if (
                    event.type === "usage" &&
                    !transportSignal.aborted &&
                    !usageObserved &&
                    Number.isSafeInteger(event.usage.inputTokens) &&
                    event.usage.inputTokens >= 0 &&
                    Number.isSafeInteger(event.usage.outputTokens) &&
                    event.usage.outputTokens >= 0 &&
                    (event.usage.cachedInputTokens === undefined ||
                      (Number.isSafeInteger(event.usage.cachedInputTokens) &&
                        event.usage.cachedInputTokens >= 0))
                  ) {
                    try {
                      await options.onUsage({
                        modelCallId,
                        owner: execution.owner,
                        inputTokens: event.usage.inputTokens,
                        outputTokens: event.usage.outputTokens,
                        ...(event.usage.cachedInputTokens === undefined
                          ? {}
                          : {
                              cachedInputTokens: event.usage.cachedInputTokens,
                            }),
                      });
                    } catch (error) {
                      throw Object.assign(
                        new Error(
                          error instanceof Error
                            ? error.message
                            : "模型用量记录失败",
                          { cause: error },
                        ),
                        { retryable: false },
                      );
                    }
                    usageObserved = true;
                  }
                  yield event;
                }
              }
              const iterator = observedStream();
              const source: AsyncIterable<LlmStreamEvent> = {
                [Symbol.asyncIterator]: () => ({
                  next() {
                    started = true;
                    return iterator.next();
                  },
                  async return() {
                    if (
                      started &&
                      request.signal?.aborted &&
                      request.signal.reason?.name !== "TimeoutError" &&
                      !transportSignal.aborted &&
                      !usageObserved
                    ) {
                      // Cancel the caller immediately, but keep the already-started
                      // transport alive briefly for terminal usage. Never drain a new request.
                      draining = true;
                      const timer = setTimeout(() => controller.abort(), 5_000);
                      timer.unref();
                      void (async () => {
                        try {
                          for await (const _ of iterator) {
                            if (transportSignal.aborted || usageObserved) break;
                          }
                        } finally {
                          clearTimeout(timer);
                          controller.abort();
                        }
                      })().catch(() => {});
                    } else if (guardSignal.aborted) {
                      // Async generator return can wait behind a stuck network read.
                      controller.abort();
                      void iterator.return(undefined).catch(() => {});
                    } else {
                      await iterator.return(undefined);
                    }
                    return { done: true as const, value: undefined };
                  },
                }),
              };
              for await (const event of withStreamIdleGuard(source, {
                signal: guardSignal,
                idleMs: 60_000,
                onIdle: () => controller.abort(),
              }))
                if (event.type === "done") {
                  signal.throwIfAborted();
                  return {
                    ...event,
                    ...(!usageObserved
                      ? { usageObserved: false as const }
                      : {}),
                  };
                }
              signal.throwIfAborted();
              throw new Error("模型请求未返回助手结果。");
            } finally {
              if (!draining) controller.abort();
            }
          },
        };
        let answer: LlmCompletionResult | undefined;
        await runEngineTurn({
          instanceId: execution.owner.providerInstanceId ?? "model-request",
          threadId: modelCallId,
          modelCallId,
          eventStore: new MemoryAgentEventStore(),
          llm: guarded,
          systemPrompt: request.system,
          signal,
          plugins: options.createRequestPlugins?.(request.purpose) ?? [],
          async maintenance(context) {
            answer = await context.complete(input);
          },
        });
        if (!answer) throw new Error("模型请求未返回助手结果。");
        return { answer, usageObserved };
      },
      { ...options.llmRetry, signal },
    );
    signal.throwIfAborted();
    await options.resolve(request.invocation);
    signal.throwIfAborted();
    return {
      text: result.answer.assistantMessage.content
        .flatMap((part) => (part.type === "text" ? [part.text] : []))
        .join(""),
      hasToolCalls:
        result.answer.stopReason === "tool_calls" ||
        result.answer.assistantMessage.content.some(
          (part) => part.type === "toolCall",
        ),
      usageObserved: result.usageObserved,
      ...(result.answer.nativeFinishReason
        ? { finishReason: result.answer.nativeFinishReason }
        : {}),
    };
  };
}

/** Default Run-bound provider for the private request port. */
export function createRunModelRequestPort(options: {
  llmRetry: LlmRequestRetryPolicy;
  actor: LocalActor;
  runId: string;
  sessionId: string;
  threadId: string | undefined;
  signal: AbortSignal;
  providers: Parameters<typeof resolveInstanceModelExecution>[0]["providers"];
  catalog:
    | Pick<ModelCatalogService, "validateSpecifier" | "listCatalog">
    | undefined;
  usage: RunUsageAccumulator;
  assertCurrent(): void;
  publish(event: Extract<StreamEvent, { type: "run.usage" }>): Promise<void>;
  now(): string;
  createRequestPlugins?(
    purpose: ModelRequest["purpose"],
  ): readonly EnginePlugin[];
}): ModelRequestPort {
  return createModelRequestPort({
    llmRetry: options.llmRetry,
    signal: options.signal,
    ...(options.createRequestPlugins
      ? { createRequestPlugins: options.createRequestPlugins }
      : {}),
    resolve: async (invocation) => {
      const execution = await resolveInstanceModelExecution({
        actor: options.actor,
        specifier: `${invocation.providerId}:${invocation.modelId}`,
        invocation,
        providers: options.providers,
        catalog: options.catalog,
        headers: { sessionId: options.sessionId, threadId: options.threadId },
      });
      const entries = options.catalog
        ? await options.catalog.listCatalog(options.actor)
        : [];
      const entry = entries.find(
        (item) =>
          item.provider.instanceId === invocation.providerId &&
          item.id === invocation.modelId,
      );
      return {
        ...execution,
        inputTokenLimit: resolveInputTokenLimit({
          contextWindow:
            invocation.contextWindow !== undefined
              ? invocation.contextWindow
              : resolveContextWindow(
                  entry?.model.contextWindow,
                  invocation.modelId,
                ),
          maxOutputTokens: execution.effectiveOutputTokens,
        }),
      };
    },
    onUsage: async (usage) => {
      options.assertCurrent();
      const owner = usage.owner;
      if (!owner) throw new Error("模型请求缺少可信用量归属。");
      // 供应商没回传成本时用随包目录估算；未知模型保持缺省。
      const costUsd = estimateModelCostUsd(owner.model, usage, owner.provider);
      const totals = options.usage.update(options.runId, usage.modelCallId, {
        ...(costUsd === undefined ? {} : { costUsd }),
        provider: owner.provider,
        model: owner.model,
        ...(owner.providerInstanceId
          ? { providerInstanceId: owner.providerInstanceId }
          : {}),
        inputTokens: usage.inputTokens,
        outputTokens: usage.outputTokens,
        ...(usage.cachedInputTokens === undefined
          ? {}
          : { cachedInputTokens: usage.cachedInputTokens }),
        instanceId: options.actor.instanceId,
        accessClientId: options.actor.accessClientId,
      });
      await options.publish({
        type: "run.usage",
        runId: options.runId,
        modelCallId: usage.modelCallId,
        inputTokens: usage.inputTokens,
        outputTokens: usage.outputTokens,
        runInputTokens: totals.inputTokens,
        runOutputTokens: totals.outputTokens,
        ...(owner.contextWindowTokens == null
          ? {}
          : { contextWindowTokens: owner.contextWindowTokens }),
        ...(owner.maxOutputTokens == null
          ? {}
          : { maxOutputTokens: owner.maxOutputTokens }),
        ...(usage.cachedInputTokens === undefined
          ? {}
          : { cachedInputTokens: usage.cachedInputTokens }),
        ...(totals.cachedInputTokens === undefined
          ? {}
          : { runCachedInputTokens: totals.cachedInputTokens }),
        timestamp: options.now(),
      });
    },
  });
}
