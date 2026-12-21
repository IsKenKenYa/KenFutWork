import type { StreamEvent } from "@kenfutwork/shared";
import { streamEventSchema } from "@kenfutwork/shared";
import type { RunUsageTotals } from "../features/usage/run-usage-accumulator.js";
import type { CompactionPlan } from "./auto-compact.js";
import type { AgentContextHistory } from "./context-history.js";
import type { ModelCallUsage } from "./model-call-usage.js";
import type { CompositionPart } from "./prompt-composition.js";
import { withStreamIdleGuard } from "./stream-idle-guard.js";
import type { ProviderToolReceiptGate } from "./tool-execution-receipts.js";

/**
 * 可插拔 Harness 驱动的 capability 扩展点标识。
 * 外部 Harness 插件（Pi / DSH / Claude Code / Codex 等）在 apply(ctx) 中通过
 * `ctx.get("capabilities").register(AGENT_HARNESS_PROVIDER_CAPABILITY, ...)` 挂载，
 * 宿主自动通过该扩展点解析驱动，同时强制复用宿主五档权限与工具执行边界。
 */
export const AGENT_HARNESS_PROVIDER_CAPABILITY = "agent-harness-provider";

/** Harness 驱动声明的能力边界，供宿主决定分支、压缩与原生工具代理策略。 */
export interface HarnessCapabilities {
  /** 会话上下文存储归属：host 由宿主 eventStore 管理，native 由外部 Harness 自管。 */
  context: "host" | "native";
  compaction: boolean;
  branch: boolean;
  subagents: boolean;
  /** 外部 Harness 是否声明原生工具；宿主安全边界要求工具执行仍须经由 AgentProviderTools.execute。 */
  nativeTools: boolean;
}

/** 宿主解析的模型路由元信息（只读且不含原始 API Key 凭据）。 */
export interface HarnessModelRoute {
  model: string;
  provider?: string;
  providerInstanceId?: string;
  protocol?: string;
  contextWindow?: number;
}

/** 宿主透传给 Harness 驱动的运行时治理限制（统一来自 instance_settings）。 */
export interface HarnessLimits {
  maxTurns: number;
  streamIdleTimeoutMs: number;
  autoCompactEnabled: boolean;
  executeTimeoutMs?: number;
}

/** Product input data; conversion to SDK messages belongs solely to an adapter. */
export interface AgentProviderMessage {
  id?: string;
  content: string | Array<Record<string, unknown>>;
}
export interface AgentProviderInput {
  messages: AgentProviderMessage[];
}
export interface AgentProviderTools {
  catalog: ReadonlyArray<{
    name: string;
    description: string;
    parameters: Record<string, unknown>;
  }>;
  /** Host-owned executor activity includes genuine permission waits. */
  isExecuting?(): boolean;
  /** Private host binds real Task/Actor/schema/admission/claim; Provider cannot supply those facts. */
  execute(
    name: string,
    args: Record<string, unknown>,
    toolCallId: string,
  ): Promise<unknown>;
}

/**
 * 宿主事件存储的可选端口。声明 `capabilities.context: "host"` 的 Harness
 * 用它写入真实 user/assistant/tool_result 事件；分支、checkpoint 与历史读取
 * 因此仍以宿主事件存储为唯一真相。
 */
export interface HarnessContextMessage {
  role: "user" | "assistant" | "toolResult";
  content: string | Array<Record<string, unknown>>;
  toolCallId?: string;
  name?: string;
  isError?: boolean;
}

export interface HarnessContextPort {
  append(message: HarnessContextMessage): Promise<void>;
  readMessages?(): Promise<HarnessContextMessage[]>;
}
export interface AgentProviderContext {
  /** Composed product prompt; adapters receive the same role/project/plugin instructions. */
  systemPrompt: string;
  instanceId?: string;
  threadId?: string;
  preset?: "code" | "design";
  runId: string;
  sessionId: string;
  conversationId: string;
  /** 选用的 Harness 驱动标识；未指定时走内置第一方驱动。 */
  harnessId?: string;
  /** 宿主解析的只读模型路由元信息，供外部 Harness 对齐模型与上下文窗口。 */
  modelRoute?: HarnessModelRoute;
  /** 宿主运行时治理限制，确保不同 Harness 共享同一套实例设置。 */
  limits?: HarnessLimits;
  /** 可选宿主事件存储端口；声明 context=host 的驱动必须写入真实消息事件。 */
  context?: HarnessContextPort;
  tools: AgentProviderTools;
  signal?: AbortSignal;
  now?: () => string;
  onUsage?: (usage: ModelCallUsage) => RunUsageTotals | undefined;
  toolComposition?: readonly CompositionPart[];
  autoCompact?: CompactionPlan;
  idleTimeoutMs?: number;
  abortRun?: () => void;
}
export interface AgentProviderSession {
  stream(input: AgentProviderInput): AsyncIterable<StreamEvent>;
  /** Unavailable maintenance is explicit; native checkpoint formats remain adapter-owned. */
  contextHistory?: AgentContextHistory;
  release?(): void;
}
export interface AgentRuntimeProvider {
  id: string;
  capabilities?: HarnessCapabilities;
  open(
    context: AgentProviderContext,
  ): AgentProviderSession | Promise<AgentProviderSession>;
}

export interface HarnessAgentDescriptor {
  id: string;
  displayName: string;
  description?: string;
}

/** 注册到 capabilities 扩展点的可插拔 Harness 驱动描述。 */
export interface RegisteredHarnessProvider {
  id: string;
  displayName: string;
  capabilities: HarnessCapabilities;
  provider: AgentRuntimeProvider;
  /**
   * 可选：同一驱动提供多个可切换的外部智能体（如 MausBot 的 Bot）。
   * 宿主以 `驱动 id:智能体 id` 作为 harnessId 传给 provider；未提供时该驱动本身是单选项。
   */
  listAgents?(context: {
    instanceId: string;
  }): Promise<readonly HarnessAgentDescriptor[]>;
}

/** 按 harnessId 查找驱动：先精确匹配，再匹配 `驱动id:智能体id` 前缀。 */
export function findRegisteredHarnessProvider(
  registered: readonly RegisteredHarnessProvider[],
  harnessId: string | undefined,
): AgentRuntimeProvider | undefined {
  if (!harnessId) return undefined;
  const exact = registered.find((entry) => entry.id === harnessId);
  if (exact) return exact.provider;
  const separator = harnessId.indexOf(":");
  if (separator <= 0) return undefined;
  const baseId = harnessId.slice(0, separator);
  return registered.find((entry) => entry.id === baseId)?.provider;
}

export type HarnessProvider = AgentRuntimeProvider;
export type HarnessSession = AgentProviderSession;
export type HarnessContext = AgentProviderContext;
export type HarnessToolPort = AgentProviderTools;
class EmptyProviderResultError extends Error {
  readonly exposeToClient = true;
  constructor() {
    super("本轮没有产生回复或工具结果，请重试或更换模型。");
    this.name = "EmptyProviderResultError";
  }
}

/** Opening is one guarded upstream wait. Unknown outcomes are never replayed. */
export async function openAgentProviderSession(
  provider: AgentRuntimeProvider,
  context: AgentProviderContext,
  toolReceipts?: ProviderToolReceiptGate,
): Promise<AgentProviderSession | undefined> {
  if (context.signal?.aborted) return undefined;
  let accepted = false;
  let abandoned = false;
  let candidate: AgentProviderSession | undefined;
  const release = (session: AgentProviderSession) => {
    try {
      void Promise.resolve(session.release?.()).catch(() => {});
    } catch {
      /* best effort; late cleanup cannot block host settlement */
    }
  };
  const pending = Promise.resolve().then(() => provider.open(context));
  void pending.then(
    (session) => {
      candidate = session;
      if (abandoned) release(session);
    },
    () => {},
  );
  const source: AsyncIterable<AgentProviderSession> = {
    [Symbol.asyncIterator]: () => ({
      next: async () => ({ done: false, value: await pending }),
    }),
  };
  try {
    for await (const session of withStreamIdleGuard(source, {
      ...(context.signal ? { signal: context.signal } : {}),
      ...(context.idleTimeoutMs === undefined
        ? {}
        : { idleMs: context.idleTimeoutMs }),
      ...(context.abortRun ? { onIdle: context.abortRun } : {}),
      ...(toolReceipts
        ? { onIdleStateChange: toolReceipts.onActivityChange }
        : {}),
      idleEnabled: () =>
        !context.tools.isExecuting?.() && !toolReceipts?.isExecuting(),
    })) {
      if (context.signal?.aborted) return undefined;
      accepted = true;
      return session;
    }
    return undefined;
  } finally {
    if (!accepted) {
      abandoned = true;
      if (candidate) release(candidate);
    }
  }
}

/** Validate product protocol and per-frame identity; host owns continuation/admission/terminal persistence. */
export async function* consumeAgentProviderStream(
  session: AgentProviderSession,
  input: AgentProviderInput,
  context: Pick<
    AgentProviderContext,
    "runId" | "sessionId" | "conversationId"
  > &
    Partial<AgentProviderContext>,
  toolReceipts?: ProviderToolReceiptGate,
): AsyncGenerator<StreamEvent> {
  if (context.signal?.aborted) {
    yield {
      type: "run.canceled",
      stopReason: cancellationReason(context.signal),
      runId: context.runId,
      timestamp: context.now?.() ?? new Date().toISOString(),
    };
    return;
  }
  let started = false;
  let terminal = false;
  let producedResult = false;
  const iterator = session.stream(input)[Symbol.asyncIterator]();
  // Provider cleanup may itself wait for an uncooperative pending next(); never block host settlement.
  const source: AsyncIterable<StreamEvent> = {
    [Symbol.asyncIterator]: () => ({
      next: () => iterator.next(),
      return: async () => {
        try {
          void Promise.resolve(iterator.return?.()).catch(() => {});
        } catch {
          /* best effort */
        }
        return { done: true, value: undefined };
      },
    }),
  };
  for await (const value of withStreamIdleGuard(source, {
    ...(context.signal ? { signal: context.signal } : {}),
    ...(context.idleTimeoutMs === undefined
      ? {}
      : { idleMs: context.idleTimeoutMs }),
    ...(context.abortRun ? { onIdle: context.abortRun } : {}),
    ...(toolReceipts
      ? { onIdleStateChange: toolReceipts.onActivityChange }
      : {}),
    idleEnabled: () =>
      !context.tools?.isExecuting?.() && !toolReceipts?.isExecuting(),
  })) {
    if (context.signal?.aborted) break;
    const event = streamEventSchema.parse(value);
    if (
      (!started && event.type !== "run.started") ||
      (started && event.type === "run.started")
    )
      throw new Error("Provider开始事件缺失或重复。");
    if (event.type === "run.started") started = true;
    if (event.runId !== context.runId || terminal)
      throw new Error("Provider事件不属于当前运行或发生在终态之后。");
    if (
      event.type === "run.started" &&
      (event.sessionId !== context.sessionId ||
        event.conversationId !== context.conversationId)
    )
      throw new Error("Provider事件不属于当前Task会话。");
    for (const actual of toolReceipts?.drain() ?? []) {
      if (actual.type === "tool.completed") producedResult = true;
      yield actual;
    }
    if (
      (event.type === "message.delta" && event.delta.trim().length > 0) ||
      event.type === "task.notification"
    )
      producedResult = true;
    if (event.type === "tool.started" || event.type === "tool.completed") {
      if (
        !toolReceipts &&
        event.type === "tool.completed" &&
        event.status === "success"
      )
        throw new Error("工具成功事件缺少真实执行结果。");
      toolReceipts?.verify(event);
      if (event.type === "tool.completed") producedResult = true;
      if (toolReceipts) continue;
    }
    if (event.type === "run.completed" && toolReceipts?.isExecuting()) {
      context.abortRun?.();
      throw new Error("真实工具调用尚未结算，不能完成当前Run。");
    }
    if (event.type === "run.completed" && !producedResult) {
      throw new EmptyProviderResultError();
    }
    terminal =
      event.type === "run.completed" ||
      event.type === "run.failed" ||
      event.type === "run.canceled";
    yield event.type === "run.completed"
      ? { ...event, stopReason: event.stopReason ?? "completed" }
      : event.type === "run.canceled"
        ? {
            ...event,
            stopReason: event.stopReason ?? cancellationReason(context.signal),
          }
        : event;
    if (terminal) return;
  }
  if (context.signal?.aborted) {
    yield {
      type: "run.canceled",
      stopReason: cancellationReason(context.signal),
      runId: context.runId,
      timestamp: context.now?.() ?? new Date().toISOString(),
    };
    return;
  }
  if (!terminal) throw new Error("Provider流结束但没有运行终态。");
}

function cancellationReason(
  signal?: AbortSignal,
): "user_cancelled" | "task_stopped" | "host_shutdown" {
  return signal?.reason === "task_stopped" || signal?.reason === "host_shutdown"
    ? signal.reason
    : "user_cancelled";
}
