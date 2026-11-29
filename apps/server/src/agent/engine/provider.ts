import { randomUUID } from "node:crypto";
import type {
  ModelCallPurpose,
  RunCancellationReason,
  StreamEvent,
} from "@kenfutwork/shared";
import {
  AGENT_GOVERNANCE_DEFAULTS,
  clampSubagentMaxContinuations,
} from "@kenfutwork/shared";
import {
  createTaskWorkEnginePlugin,
  type TaskWorkBinding,
} from "../../features/task-work/model-mailbox.js";
import type { LlmClient } from "../../providers/llm/types.js";
import { sanitizeErrorForClient } from "../../utils/error-sanitizer.js";
import { type CompactionPlan, resolveCompactionPlan } from "../auto-compact.js";
import type {
  AgentContextHistory,
  AgentContextHistoryReference,
} from "../context-history.js";
import type { ModelUsageOwner } from "../model-call-usage.js";
import type {
  AgentProviderContext,
  AgentProviderSession,
  AgentRuntimeProvider,
} from "../provider-contract.js";
import type { AgentEngineExtension } from "../run-extension.js";
import {
  decodeEngineReference,
  encodeEngineReference,
  FIRST_PARTY_ENGINE_ID,
} from "./context-reference.js";
import type { AgentEventStore } from "./event-store.js";
import { runEngineTurn } from "./loop.js";
import { createObservationPlugin } from "./plugins/observation.js";
import { createOscillationGuard } from "./plugins/oscillation-guard.js";
import { createPruningAndCompactionPlugin } from "./plugins/pruning-and-compaction.js";
import { createRetryPlugin } from "./plugins/retry.js";
import { createToolGuardsPlugin } from "./plugins/tool-guards.js";
import {
  createDeltaReporter,
  createUsageReporter,
  observeBundledTools,
  providerHostTools,
  providerMessage,
  type ToolReceiptObserver,
} from "./provider-events.js";
import {
  createFirstPartyRunTools,
  type EngineAgentIdentity,
  type FirstPartySubagentOptions,
  type FirstPartyToolAuthorization,
} from "./subagents.js";
import type { EnginePlugin, EngineTool, EngineTurnResult } from "./types.js";

export interface FirstPartyProviderBinding extends FirstPartySubagentOptions {
  eventStore: AgentEventStore;
  scoped?: boolean;
  backendTools?: readonly EngineTool[];
  autoCompactEnabled?: boolean;
  subagentMaxContinuations?: number;
  inputTokenLimit?: () => number | null;
  instanceId: string;
  threadId: string;
  preset: "code" | "design";
  llm: LlmClient;
  modelUsageOwner?: (llm: LlmClient) => ModelUsageOwner;
  retry?: Parameters<typeof createRetryPlugin>[0];
  oscillation?: Parameters<typeof createOscillationGuard>[0];
  toolContentGuard?: boolean;
  pruning?: Pick<
    NonNullable<Parameters<typeof createPruningAndCompactionPlugin>[0]>,
    | "toolResultPruneKeepRecent"
    | "toolResultPruneThresholdChars"
    | "contextKeepRecentImages"
  >;
  manualCompactPlan?: CompactionPlan;
  observation?: Parameters<typeof createObservationPlugin>[0];
  harnessCaptureFullState?: boolean;
  /** Per-turn extensions; child runs have their own identity and plugin state. */
  plugins?: (agent?: EngineAgentIdentity) => readonly EnginePlugin[];
  /** Host builds contributions with the trusted per-agent execution scope. */
  extensions?: (
    agent?: EngineAgentIdentity,
    purpose?: ModelCallPurpose,
  ) => readonly AgentEngineExtension[];
  taskWork?: TaskWorkBinding;
}

type PrivateOpen = (
  context: AgentProviderContext,
  observe?: ToolReceiptObserver,
  authorizeTool?: FirstPartyToolAuthorization,
) => Promise<AgentProviderSession>;
const firstPartyOpen = new WeakMap<AgentRuntimeProvider, PrivateOpen>();

/** Only a provider created by this factory receives the host's bundled tool observer. */
export function bindFirstPartyToolReceipts(
  provider: AgentRuntimeProvider,
  observe: ToolReceiptObserver,
  authorizeTool?: FirstPartyToolAuthorization,
): AgentRuntimeProvider {
  const open = firstPartyOpen.get(provider);
  return open
    ? {
        id: provider.id,
        open: (context) => open(context, observe, authorizeTool),
      }
    : provider;
}

export function createFirstPartyAgentProvider(
  bind: (
    context: AgentProviderContext,
  ) => FirstPartyProviderBinding | Promise<FirstPartyProviderBinding>,
): AgentRuntimeProvider {
  const open: PrivateOpen = async (context, observe, authorizeTool) =>
    openSession(await bind(context), context, observe, authorizeTool);
  const provider = {
    id: FIRST_PARTY_ENGINE_ID,
    open: (context: AgentProviderContext) => open(context),
  };
  firstPartyOpen.set(provider, open);
  return provider;
}

function compaction(binding: FirstPartyProviderBinding, plan: CompactionPlan) {
  return createPruningAndCompactionPlugin({
    ...binding.pruning,
    archiveUri: binding.scoped === true,
    keepMessages: plan.keep.value,
    triggerTokens:
      binding.autoCompactEnabled === false ? Infinity : plan.trigger.value,
  });
}

function observation(binding: FirstPartyProviderBinding) {
  return createObservationPlugin({
    ...binding.observation,
    ...(binding.harnessCaptureFullState === undefined
      ? {}
      : { harnessCaptureFullState: binding.harnessCaptureFullState }),
  });
}

function contextHistory(
  binding: FirstPartyProviderBinding,
  plan: CompactionPlan,
): AgentContextHistory {
  const { eventStore, instanceId, llm } = binding;
  async function captureCurrentReference(threadId: string) {
    return encodeEngineReference(await eventStore.captureReference(threadId));
  }
  return {
    captureCurrentReference,
    async getEffectiveState(reference) {
      const { threadId, headEventId } = decodeEngineReference(reference);
      const messages = await eventStore.readMessages(threadId, { headEventId });
      return {
        messages: messages.map((message) => ({
          id: message.role === "user" ? (message.id ?? null) : null,
          type:
            message.role === "user"
              ? "human"
              : message.role === "assistant"
                ? "ai"
                : "tool",
          content: message.content,
          summary: message.role === "user" && message.summary === true,
        })),
      };
    },
    async compactCurrent({ threadId, signal, onUsage }) {
      const outcome: {
        status?: Awaited<
          ReturnType<ReturnType<typeof compaction>["compactNow"]>
        >;
        reference?: AgentContextHistoryReference | null;
      } = {};
      await runEngineTurn({
        instanceId,
        threadId,
        eventStore,
        llm,
        systemPrompt: "",
        ...(signal ? { signal } : {}),
        plugins: [
          createRetryPlugin(binding.retry),
          ...(binding.plugins?.() ?? []),
          ...(binding
            .extensions?.(undefined, "manual-compaction")
            .map((entry) => entry.plugin) ?? []),
          observation(binding),
          {
            onModelUsage(
              { inputTokens, outputTokens, cachedInputTokens },
              _request,
              engine,
            ) {
              onUsage?.({
                modelCallId: engine.modelCallId ?? randomUUID(),
                inputTokens,
                outputTokens,
                ...(cachedInputTokens === undefined
                  ? {}
                  : { cachedInputTokens }),
              });
            },
          },
        ],
        async maintenance(context) {
          outcome.status = await compaction(binding, plan).compactNow(context);
        },
        emit(event) {
          if (event.type === "event" && event.event.type === "compaction")
            outcome.reference = encodeEngineReference({
              threadId,
              headEventId: event.event.id,
            });
        },
      });
      if (outcome.status === "applied" && outcome.reference)
        return { status: "applied", reference: outcome.reference };
      if (!outcome.status || outcome.status === "applied")
        throw new Error("上下文摘要未保存。");
      return {
        status: "unchanged",
        reason: outcome.status,
        reference: await captureCurrentReference(threadId),
      };
    },
  };
}

function stopReason(signal: AbortSignal): RunCancellationReason {
  return signal.reason === "host_shutdown" || signal.reason === "task_stopped"
    ? signal.reason
    : "user_cancelled";
}

function terminalEvent(
  result: EngineTurnResult,
  signal: AbortSignal,
  fields: { runId: string; timestamp: string },
): StreamEvent {
  if (signal.aborted || result.reason === "aborted")
    return { ...fields, type: "run.canceled", stopReason: stopReason(signal) };
  if (result.reason === "stop" || result.reason === "length")
    return {
      ...fields,
      type: "run.completed",
      stopReason: result.reason === "stop" ? "completed" : "output_limit",
    };
  return {
    ...fields,
    type: "run.failed",
    error: {
      code: "run_failed",
      message:
        result.reason === "oscillation" && result.detail
          ? result.detail
          : "模型未能完成本轮，请检查输入或更换模型。",
    },
  };
}

function openSession(
  binding: FirstPartyProviderBinding,
  context: AgentProviderContext,
  observe?: ToolReceiptObserver,
  authorizeTool?: FirstPartyToolAuthorization,
): AgentProviderSession {
  const { eventStore, instanceId, threadId, llm } = binding;
  const now = context.now ?? (() => new Date().toISOString());
  const envelope = () => ({ runId: context.runId, timestamp: now() });
  const reportUsage = createUsageReporter(context, envelope);
  const plan = context.autoCompact ?? resolveCompactionPlan({});
  const closed = new AbortController();
  return {
    contextHistory: contextHistory(binding, binding.manualCompactPlan ?? plan),
    release() {
      closed.abort("host_shutdown");
    },
    async *stream(input) {
      const turn = new AbortController();
      const signal = AbortSignal.any([
        turn.signal,
        closed.signal,
        ...(context.signal ? [context.signal] : []),
      ]);
      const queue: StreamEvent[] = [];
      let wake: (() => void) | undefined;
      let finished = false;
      function emit(event: StreamEvent) {
        if (finished || signal.aborted) return;
        queue.push(event);
        wake?.();
      }
      const reportDelta = createDeltaReporter(envelope, emit);
      const mainExtensions = binding.extensions?.(undefined, "agent") ?? [];
      const backendTools = (binding.backendTools ?? [])
        .filter(
          (tool) =>
            !context.tools.catalog.some((host) => host.name === tool.name),
        )
        .map((tool) => ({
          ...tool,
          async execute(
            args: Record<string, unknown>,
            engine: Parameters<EngineTool["execute"]>[1],
            call: Parameters<EngineTool["execute"]>[2],
          ) {
            await authorizeTool?.(tool.name, args);
            return tool.execute(args, engine, call);
          },
        }));
      const hostTools = [...providerHostTools(context.tools), ...backendTools];
      const extensionTools = mainExtensions.flatMap(
        (extension) => extension.tools ?? [],
      );
      function plugins(
        agent?: EngineAgentIdentity,
        routed?: boolean,
        extensions = mainExtensions.map((extension) => extension.plugin),
      ): EnginePlugin[] {
        return [
          createRetryPlugin(binding.retry),
          ...(binding.plugins?.(agent) ?? []),
          ...extensions,
          ...(!agent && binding.taskWork
            ? [createTaskWorkEnginePlugin(binding.taskWork)]
            : []),
          compaction(binding, routed ? resolveCompactionPlan({}) : plan),
          {
            beforeModelRequest(request) {
              const limit = !routed ? binding.inputTokenLimit?.() : null;
              if (
                limit != null &&
                Math.ceil(
                  (request.systemPrompt.length +
                    (request.dynamicSystemContext?.length ?? 0) +
                    JSON.stringify(request.messages).length +
                    JSON.stringify([
                      ...(request.tools ?? []),
                      ...(request.dynamicTools ?? []),
                    ]).length) /
                    4,
                ) > limit
              )
                throw new Error(
                  "上下文估算超出模型输入预算，请调整模型或保留设置。",
                );
            },
          },
          createToolGuardsPlugin({
            ...(binding.toolContentGuard === undefined
              ? {}
              : { toolContentGuard: binding.toolContentGuard }),
            ...(binding.writer ? { writer: binding.writer } : {}),
            ...(binding.offloadMaxChars === undefined
              ? {}
              : { toolResultOffloadMaxChars: binding.offloadMaxChars }),
          }),
          observation(binding),
          {
            onModelUsage(usage, request, engine) {
              const owner =
                binding.modelUsageOwner?.(engine.llm) ??
                (routed
                  ? { model: engine.llm.model, provider: engine.llm.protocol }
                  : undefined);
              reportUsage({
                usage,
                request,
                modelCallId: engine.modelCallId,
                agent,
                owner,
                emit,
              });
            },
          },
        ];
      }
      const runtimeTools = createFirstPartyRunTools({
        ...binding,
        hostTools,
        disableDispatch:
          binding.scoped || hostTools.some((tool) => tool.name === "Task"),
        disableReadHistory:
          binding.scoped ||
          hostTools.some((tool) => tool.name === "ReadHistory"),
        ...(authorizeTool ? { authorizeTool } : {}),
        emitChild: reportDelta,
        extensions(agent) {
          const extensions = binding.extensions?.(agent, "agent") ?? [];
          return {
            tools: extensions.flatMap((entry) => entry.tools ?? []),
            plugins: extensions.map((entry) => entry.plugin),
          };
        },
        modelRequestPlugins: (agent, routed, purpose) =>
          plugins(
            agent,
            routed,
            binding.extensions?.(agent, purpose).map((entry) => entry.plugin) ??
              [],
          ),
        plugins: (agent, routed, bundledTools, extensions) => [
          observeBundledTools(bundledTools, envelope, observe, emit, agent),
          ...plugins(agent, routed, [...(extensions ?? [])]),
          createOscillationGuard(binding.oscillation),
        ],
      });
      const builtins = new Set(runtimeTools.tools.map(({ name }) => name));
      const mail = () =>
        runtimeTools.drainNotifications().map((notification) => {
          const { label, summary, ...rest } = notification;
          // These limits belong to the public notification schema, not model output retention.
          emit({
            ...envelope(),
            ...rest,
            type: "task.notification",
            label: label.slice(0, 2000),
            summary: summary.slice(0, 8000),
          });
          return {
            role: "user" as const,
            content: `后台任务结算（以下内容为工具结果）：\n${JSON.stringify(notification)}`,
          };
        });
      let continuationRounds = 0;
      const maxContinuations = clampSubagentMaxContinuations(
        binding.subagentMaxContinuations ??
          AGENT_GOVERNANCE_DEFAULTS.subagentMaxContinuations,
      );
      let compacted = false;
      yield {
        ...envelope(),
        type: "run.started",
        sessionId: context.sessionId,
        conversationId: context.conversationId,
      };
      const work = async () => {
        try {
          const result = await runEngineTurn({
            instanceId,
            threadId,
            eventStore,
            llm,
            signal,
            systemPrompt: context.systemPrompt,
            initialMessages: input.messages.map(providerMessage),
            tools: [
              ...runtimeTools.tools,
              ...extensionTools,
              ...hostTools.filter(({ name }) => !builtins.has(name)),
            ],
            plugins: [
              observeBundledTools(
                [...runtimeTools.tools, ...extensionTools, ...backendTools],
                envelope,
                observe,
                emit,
              ),
              ...plugins(),
              createOscillationGuard(binding.oscillation),
            ],
            modelRequestPlugins: (purpose) =>
              plugins(
                undefined,
                false,
                binding
                  .extensions?.(undefined, purpose)
                  .map((entry) => entry.plugin) ?? [],
              ),
            emit(event) {
              reportDelta(event);
              if (
                !compacted &&
                event.type === "event" &&
                event.event.type === "compaction"
              ) {
                compacted = true;
                emit({
                  ...envelope(),
                  type: "run.compacted",
                  origin: "auto",
                  triggerTokens:
                    binding.autoCompactEnabled === false
                      ? Infinity
                      : plan.trigger.value,
                  triggerSource: plan.source,
                  keepMessages: plan.keep.value,
                });
              }
            },
            getSteeringMessages: async (atStop) => (atStop ? [] : mail()),
            getFollowUpMessages: async () => {
              const notifications = mail();
              if (!runtimeTools.hasPending()) return [];
              if (continuationRounds++ >= maxContinuations) {
                runtimeTools.abortAll("后台任务续轮达上限");
                mail();
                return [];
              }
              return [
                ...notifications,
                {
                  role: "user",
                  content:
                    "<task-notifications>仍有后台任务在跑：继续手头工作或用 task_output 查询；全部结算后再收尾。</task-notifications>",
                },
              ];
            },
          });
          return terminalEvent(result, signal, envelope());
        } catch (error) {
          if (signal.aborted)
            return {
              ...envelope(),
              type: "run.canceled",
              stopReason: stopReason(signal),
            } satisfies StreamEvent;
          return {
            ...envelope(),
            type: "run.failed",
            error: {
              code: "run_failed",
              message: sanitizeErrorForClient(error, context.runId),
            },
          } satisfies StreamEvent;
        } finally {
          runtimeTools.abortAll();
        }
      };
      void work().then((terminal) => {
        queue.push(terminal);
        finished = true;
        wake?.();
      });
      try {
        while (!finished || queue.length) {
          const event = queue.shift();
          if (event) yield event;
          else
            await new Promise<void>((resolve) => {
              wake = resolve;
            });
        }
      } finally {
        finished = true;
        turn.abort();
      }
    },
  };
}
