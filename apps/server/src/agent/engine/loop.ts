import { randomUUID } from "node:crypto";
import {
  AGENT_GOVERNANCE_DEFAULTS,
  type ModelCallPurpose,
} from "@kenfutwork/shared";
import { findOwnedToolInterruption } from "../../kernel/owned-tool-interruption.js";
import type {
  LlmClient,
  LlmCompletionResult,
  LlmRequest,
  LlmStreamEvent,
  LlmToolCall,
} from "../../providers/llm/types.js";
import { ClientFacingRunError } from "../../utils/error-sanitizer.js";
import {
  type AgentEventStore,
  applyEngineEvent,
  type EngineEventInput,
} from "./event-store.js";
import { OscillationStop } from "./plugins/oscillation-guard.js";
import { isContextOverflowError } from "./plugins/pruning-and-compaction.js";
import { createToolGuardsPlugin } from "./plugins/tool-guards.js";
import type {
  EngineMessage,
  EnginePlugin,
  EngineRunContext,
  EngineStreamEvent,
  EngineTool,
  EngineToolResult,
  EngineTurnResult,
  ModelCallTiming,
} from "./types.js";

export interface EngineTurnOptions {
  instanceId: string;
  threadId: string;
  maxTurns?: number;
  modelCallId?: string;
  eventStore: AgentEventStore;
  llm: LlmClient;
  systemPrompt: string;
  dynamicSystemContext?: string | (() => string | Promise<string>);
  cacheKey?: string;
  cacheRetention?: LlmRequest["cacheRetention"];
  tools?: readonly EngineTool[];
  plugins?: readonly EnginePlugin[];
  modelRequestPlugins?: (purpose: ModelCallPurpose) => readonly EnginePlugin[];
  initialMessages?: readonly Extract<EngineMessage, { role: "user" }>[];
  signal?: AbortSignal;
  emit?: (event: EngineStreamEvent) => void;
  /** 上下文维护不开启新的对话轮次。 */
  maintenance?: (context: EngineRunContext) => Promise<void>;
  getSteeringMessages?: (
    atStop: boolean,
  ) => Promise<readonly Extract<EngineMessage, { role: "user" }>[]>;
  getFollowUpMessages?: () => Promise<
    readonly Extract<EngineMessage, { role: "user" }>[]
  >;
}

/** 不依赖 SDK 是否及时响应取消；被中断的工具绝不自动重试。 */
export async function interruptible<T>(
  invoke: () => Promise<T>,
  signal?: AbortSignal,
): Promise<T> {
  signal?.throwIfAborted();
  if (!signal) return invoke();
  let onAbort: () => void = () => {};
  try {
    const aborted = new Promise<never>((_resolve, reject) => {
      onAbort = () => reject(signal.reason);
      signal.addEventListener("abort", onAbort, { once: true });
    });
    return await Promise.race([invoke(), aborted]);
  } finally {
    signal.removeEventListener("abort", onAbort);
  }
}

function pendingCalls(messages: readonly EngineMessage[]): LlmToolCall[] {
  const pending = new Map<string, LlmToolCall>();
  for (const message of messages) {
    if (message.role === "assistant")
      for (const part of message.content)
        if (part.type === "toolCall") pending.set(part.id, part);
    if (message.role === "toolResult") pending.delete(message.toolCallId);
  }
  return [...pending.values()];
}
function toolResult(
  call: LlmToolCall,
  result: EngineToolResult,
): Extract<EngineMessage, { role: "toolResult" }> {
  return {
    role: "toolResult",
    toolCallId: call.id,
    name: call.name,
    content: result.content,
    ...(result.isError === undefined ? {} : { isError: result.isError }),
  };
}
function validCall(call: LlmToolCall) {
  if (
    !call.id ||
    !call.name ||
    !call.arguments ||
    typeof call.arguments !== "object" ||
    Array.isArray(call.arguments)
  )
    return false;
  if (call.rawArguments === undefined) return true;
  try {
    const args = JSON.parse(call.rawArguments);
    return args !== null && typeof args === "object" && !Array.isArray(args);
  } catch {
    return false;
  }
}

async function createTurnExecution(options: EngineTurnOptions) {
  const { eventStore, threadId, instanceId, signal } = options;
  let llm = options.llm;
  const emit = options.emit ?? (() => {});
  const plugins = options.plugins ?? [];
  const captureFullState = plugins.some((plugin) => plugin.captureFullState);
  const guards =
    plugins.find((plugin) => plugin.executeTool) ?? createToolGuardsPlugin();
  const tools = [...(options.tools ?? [])].sort((a, b) =>
    a.name < b.name ? -1 : a.name > b.name ? 1 : 0,
  );
  const definitions = tools.map(({ name, description, parameters }) => ({
    name,
    description,
    parameters,
  }));
  const byName = new Map(tools.map((tool) => [tool.name, tool]));
  if (byName.size !== tools.length) throw new Error("工具名称重复。");
  let { headEventId } = await eventStore.captureReference(threadId);
  let messages = headEventId
    ? await eventStore.readMessages(threadId, { headEventId })
    : [];
  let deferredNotes: EngineEventInput[] | undefined;
  async function append(event: EngineEventInput) {
    await appendBatch([event]);
  }
  async function appendBatch(events: readonly EngineEventInput[]) {
    const persisted = await eventStore.appendBatch(
      threadId,
      events,
      headEventId,
    );
    for (const event of persisted) {
      headEventId = event.id;
      messages = applyEngineEvent([...messages], structuredClone(event));
      if (event.type === "user_message")
        for (const plugin of plugins) plugin.onUserMessage?.(context);
    }
    for (const event of persisted) emit({ type: "event", event });
  }
  let modelCallId = options.modelCallId ?? randomUUID();
  const context: EngineRunContext = {
    threadId,
    get modelCallId() {
      return modelCallId;
    },
    beginModelAttempt() {
      modelCallId = options.modelCallId ?? randomUUID();
    },
    instanceId,
    eventStore,
    get llm() {
      return llm;
    },
    selectLlm(next) {
      llm = next;
    },
    ...(signal ? { signal } : {}),
    get messages() {
      return messages;
    },
    emit,
    async append(event) {
      if (deferredNotes && event.type === "system_note")
        deferredNotes.push(event);
      else await append(event);
    },
    async beforeCompaction() {
      for (const plugin of plugins) await plugin.beforeCompaction?.(context);
    },
    async complete(request, purpose) {
      const selectedPlugins =
        purpose && options.modelRequestPlugins
          ? options.modelRequestPlugins(purpose)
          : plugins;
      if (selectedPlugins.some((plugin) => plugin.captureFullState))
        request.captureFullState = true;
      const startedAt = performance.now();
      const result = await invokeModel(
        request,
        () => interruptible(() => llm.complete(request), signal),
        selectedPlugins,
      );
      if (result.usageObserved !== false) {
        const elapsed = Math.round(performance.now() - startedAt);
        const timing =
          elapsed > 0 ? { durationMs: Math.max(1, elapsed) } : undefined;
        usage(result.usage, request, selectedPlugins, timing);
      }
      await observe(result, request, selectedPlugins);
      return result;
    },
  };
  function invokeModel<T>(
    request: LlmRequest,
    invoke: () => Promise<T>,
    selectedPlugins = plugins,
  ): Promise<T> {
    context.beginModelAttempt?.();
    let execute = invoke;
    for (const plugin of [...selectedPlugins].reverse())
      if (plugin.wrapModelRequest) {
        const next = execute;
        execute = () =>
          plugin.wrapModelRequest?.(next, context, request) ?? next();
      }
    return execute();
  }
  function usage(
    value: LlmCompletionResult["usage"],
    request: LlmRequest,
    selectedPlugins = plugins,
    timing?: ModelCallTiming,
  ) {
    for (const plugin of selectedPlugins)
      plugin.onModelUsage?.(value, request, context, timing);
  }
  async function observe(
    result: LlmCompletionResult,
    request: LlmRequest,
    selectedPlugins = plugins,
  ) {
    for (const plugin of selectedPlugins)
      await plugin.afterModelRequest?.(result, request, context);
  }
  async function inject(
    values: readonly Extract<EngineMessage, { role: "user" }>[],
    type: "user_message" | "system_note",
  ) {
    for (const message of values) {
      if (
        message.id &&
        messages.some(
          (existing) => existing.role === "user" && existing.id === message.id,
        )
      )
        continue;
      await append({ type, payload: message });
    }
  }
  async function steeringMessages(atStop = false) {
    return options.getSteeringMessages
      ? interruptible(
          () => options.getSteeringMessages?.(atStop) ?? Promise.resolve([]),
          signal,
        )
      : [];
  }
  async function flushNotes() {
    const notes = deferredNotes ?? [];
    deferredNotes = undefined;
    for (const note of notes) await append(note);
  }
  async function finish(
    reason: EngineTurnResult["reason"],
    detail?: string,
  ): Promise<EngineTurnResult> {
    await append({ type: "turn_end", payload: { reason: detail ?? reason } });
    return { reason, messages, ...(detail ? { detail } : {}) };
  }
  async function stream(request: LlmRequest) {
    return invokeModel(request, async () => {
      const iterator = llm.stream(request)[Symbol.asyncIterator]();
      let done: Extract<LlmStreamEvent, { type: "done" }> | undefined;
      const invalid = new Set<string>();
      let reportedUsage = false;
      const startedAt = performance.now();
      let firstOutputAt: number | undefined;
      const measureTiming = (): ModelCallTiming | undefined => {
        const now = performance.now();
        // 流式优先取首输出增量到结束的解码耗时（与会话统计 TPS 口径一致）。
        const decode =
          firstOutputAt !== undefined ? now - firstOutputAt : now - startedAt;
        const elapsed = decode > 0 ? decode : now - startedAt;
        return elapsed > 0
          ? { durationMs: Math.max(1, Math.round(elapsed)) }
          : undefined;
      };
      try {
        while (true) {
          const next = await interruptible(() => iterator.next(), signal);
          if (next.done) break;
          const event = next.value;
          if (event.type === "done") {
            done = event;
            break;
          }
          if (
            firstOutputAt === undefined &&
            (event.type === "text_delta" ||
              event.type === "thinking_delta" ||
              event.type === "tool_call_delta")
          ) {
            firstOutputAt = performance.now();
          }
          if (event.type === "tool_call_done" && event.error)
            invalid.add(event.toolCall.id);
          if (event.type === "usage") {
            usage(event.usage, request, plugins, measureTiming());
            reportedUsage = true;
          }
          emit(event);
        }
        if (!done) throw new Error("模型流未正常结束。");
        signal?.throwIfAborted();
        if (!reportedUsage && done.usageObserved !== false)
          usage(done.usage, request, plugins, measureTiming());
        return { done, invalid };
      } finally {
        // 异步迭代器可能仍等待网络，取消时不可卡在 return 上。
        const closing = iterator.return?.();
        if (signal?.aborted) void closing?.catch(() => {});
        else await closing;
      }
    });
  }
  async function requestModel() {
    signal?.throwIfAborted();
    const dynamicSource = options.dynamicSystemContext;
    const dynamic =
      typeof dynamicSource === "function"
        ? await interruptible(async () => dynamicSource(), signal)
        : dynamicSource;
    const request: LlmRequest = {
      systemPrompt: options.systemPrompt,
      cacheKey: options.cacheKey ?? threadId,
      ...(options.cacheRetention
        ? { cacheRetention: options.cacheRetention }
        : {}),
      ...(captureFullState ? { captureFullState: true } : {}),
      ...(dynamic === undefined ? {} : { dynamicSystemContext: dynamic }),
      messages,
      tools: definitions,
      ...(signal ? { signal } : {}),
    };
    for (const plugin of plugins)
      await plugin.beforeModelRequest?.(request, context);
    signal?.throwIfAborted();
    const advertised = new Set(
      [...(request.tools ?? []), ...(request.dynamicTools ?? [])].map(
        (tool) => tool.name,
      ),
    );
    let outcome: Awaited<ReturnType<typeof stream>>;
    try {
      outcome = await stream(request);
    } catch (error) {
      if (signal?.aborted || !isContextOverflowError(error)) throw error;
      let recovered = false;
      for (const plugin of plugins) {
        if (await plugin.onContextOverflow?.(request, context))
          recovered = true;
      }
      if (!recovered) throw error;
      signal?.throwIfAborted();
      outcome = await stream(request);
    }
    const { done, invalid } = outcome;
    await observe(done, request);
    const {
      rawRequest: _rawRequest,
      rawResponse: _rawResponse,
      ...publicDone
    } = done;
    emit(publicDone);
    signal?.throwIfAborted();
    const calls = done.assistantMessage.content.filter(
      (part): part is LlmToolCall => part.type === "toolCall",
    );
    const incomplete =
      done.stopReason === "length" ||
      calls.some((call) => invalid.has(call.id) || !validCall(call)) ||
      new Set(calls.map((call) => call.id)).size !== calls.length;
    const terminal =
      incomplete ||
      done.stopReason === "aborted" ||
      done.stopReason === "error" ||
      done.stopReason === "content_filter";
    if (done.assistantMessage.content.length)
      await append({
        type: "assistant_message",
        payload: {
          ...done.assistantMessage,
          usage: done.usage,
          ...(terminal ? { discardToolCalls: true as const } : {}),
        },
      });
    return { done, calls, incomplete, advertised };
  }
  async function checkStop(done: LlmCompletionResult) {
    const steering = await steeringMessages(true);
    if (steering.length) {
      await inject(steering, "system_note");
      return false;
    }
    let pending = false;
    for (const plugin of plugins)
      if (await plugin.hasPendingModelInput?.(context)) pending = true;
    if (pending) return false;
    if (
      !done.assistantMessage.content.some(
        (part) => part.type === "text" && part.text.trim(),
      )
    )
      throw new ClientFacingRunError("模型返回空响应。");
    return true;
  }
  async function executeTools(calls: LlmToolCall[], advertised: Set<string>) {
    deferredNotes = [];
    for (const call of calls) {
      signal?.throwIfAborted();
      for (const plugin of plugins)
        await interruptible(
          async () => plugin.beforeToolCall?.(call, context),
          signal,
        );
      let available = advertised.has(call.name);
      for (const plugin of plugins) {
        if (available && plugin.isToolAvailable)
          available = await plugin.isToolAvailable(call, context);
      }
      const result = await interruptible(
        () =>
          guards.executeTool?.(
            call,
            available ? byName.get(call.name) : undefined,
            context,
          ) ?? Promise.reject(new Error("工具守卫未装配。")),
        signal,
      );
      const original = toolResult(call, result);

      let projected = result;
      for (const plugin of new Set([guards, ...plugins]))
        if (plugin.projectToolResult)
          projected = await plugin.projectToolResult(call, projected, context);
      const events: EngineEventInput[] = [
        { type: "tool_result", payload: original },
      ];
      if (projected !== result)
        events.push({
          type: "prune",
          payload: {
            replacements: [
              {
                index: messages.length,
                message: toolResult(call, projected),
              },
            ],
          },
        });
      await appendBatch(events);
      if (!available)
        for (const plugin of plugins)
          await plugin.onUnavailableTool?.(call, result, context);
      for (const plugin of plugins)
        await plugin.afterToolCall?.(call, result, context);
      const steering = await steeringMessages();
      for (const message of steering)
        deferredNotes.push({ type: "system_note", payload: message });
    }
    await flushNotes();
  }
  async function followUp() {
    const followUp = options.getFollowUpMessages
      ? await interruptible(options.getFollowUpMessages, signal)
      : [];
    if (!followUp.length) return false;
    await inject(followUp, "user_message");
    return true;
  }
  return {
    context,
    requestModel,
    checkStop,
    executeTools,
    followUp,
    finish,
    append,
    inject,
    flushNotes,
  };
}

export async function runEngineTurn(
  options: EngineTurnOptions,
): Promise<EngineTurnResult> {
  const { signal } = options;
  const {
    context,
    requestModel,
    checkStop,
    executeTools,
    followUp,
    finish,
    append,
    inject,
    flushNotes,
  } = await createTurnExecution(options);
  const maxTurns = options.maxTurns ?? AGENT_GOVERNANCE_DEFAULTS.agentMaxTurns;
  let turns = 0;
  try {
    signal?.throwIfAborted();
    if (options.maintenance) {
      await options.maintenance(context);
      return { reason: "stop", messages: context.messages };
    }
    // 重启只记录不确定结果，从不重放可能已经执行过副作用的工具。
    for (const call of pendingCalls(context.messages))
      await append({
        type: "tool_result",
        payload: toolResult(call, {
          isError: true,
          content:
            "上一次运行中断，无法确认该工具是否已执行；请先检查实际状态，不要盲目重试。",
        }),
      });
    await inject(options.initialMessages ?? [], "user_message");
    while (true) {
      signal?.throwIfAborted();
      if (++turns > maxTurns)
        return finish(
          "max_turns",
          `达到模型轮次上限（${maxTurns}），已停止本轮运行。`,
        );
      const { done, calls, incomplete, advertised } = await requestModel();
      if (incomplete)
        return finish("length", "模型输出截断或工具参数不完整，未执行工具。");
      if (
        done.stopReason === "aborted" ||
        done.stopReason === "error" ||
        done.stopReason === "content_filter"
      )
        return finish(done.stopReason);
      if (calls.length) {
        await executeTools(calls, advertised);
        continue;
      }
      if (!(await checkStop(done))) continue;
      if (!(await followUp())) return finish("stop");
    }
  } catch (error) {
    if (error instanceof OscillationStop) {
      for (const call of pendingCalls(context.messages))
        await append({
          type: "tool_result",
          payload: toolResult(call, {
            content: "本轮因重复操作停止，工具未执行。",
            isError: true,
          }),
        });
      await flushNotes();
      return finish("oscillation", error.message);
    }
    const interruption = findOwnedToolInterruption(error);
    if (interruption) throw interruption;
    if (signal?.aborted && !options.maintenance) return finish("aborted");
    throw error;
  }
}
