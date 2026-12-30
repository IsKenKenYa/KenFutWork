import type {
  HarnessAuthMode,
  HarnessIconKind,
  MessageSender,
  StreamEvent,
} from "@kenfutwork/shared";
import { streamEventSchema } from "@kenfutwork/shared";
import type { FileModelCapabilities } from "../features/code-tools/file-types.js";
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
  /** 外部 Harness 是否保留自身原生工具；宿主工具仍须经由 AgentProviderTools.execute 执行。 */
  nativeTools: boolean;
}

/** 宿主工具桥前缀识别（大小写不敏感，覆盖常见 MCP 分隔符）：避免外部 CLI 冒充宿主工具。 */
export function isHostBridgeToolName(
  rawToolName: string,
  catalogNames?: ReadonlySet<string>,
): boolean {
  const normalized = rawToolName.trim();
  if (!normalized) return false;
  const lower = normalized.toLowerCase();
  if (
    lower.startsWith("mcp__kenfutwork-host__") ||
    lower.startsWith("mcp__kenfutwork_host__") ||
    lower.startsWith("kenfutwork-host:") ||
    lower.startsWith("kenfutwork_host:") ||
    lower.startsWith("kenfutwork-host/") ||
    lower.startsWith("kenfutwork_host/") ||
    lower.startsWith("kenfutwork-host.") ||
    lower.startsWith("kenfutwork_host.") ||
    lower.startsWith("kenfutwork-host_") ||
    lower.startsWith("kenfutwork_host_")
  ) {
    return true;
  }
  if (!catalogNames) return false;
  if (catalogNames.has(normalized)) return true;
  for (const name of catalogNames) {
    if (name.toLowerCase() === lower) return true;
  }
  return false;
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
  /** 群聊发言者信息：存在时由驱动或运行时写入流事件 `sender`。 */
  sender?: MessageSender;
  /** 本次 Run 绑定的真实 Task 工作目录（供外部 CLI 作为 cwd 启动）。 */
  workingDirectory?: string;
  /** 本次 Run 绑定的附加授权目录列表（保留只读/读写权限标记，避免误提权）。 */
  additionalDirectories?: ReadonlyArray<{
    path: string;
    access: "read-only" | "read-write";
  }>;
  /** 当前 Task 的沙箱权限档位，供外部 CLI 同步原生权限模式。 */
  sandboxMode?: "read-only" | "workspace-write" | "danger-full-access";
  /** 当前会话的有效协作审批档位（build / edit / plan / yolo）。 */
  approvalMode?: "build" | "edit" | "plan" | "yolo";
  /** 当前会话是否处于计划模式（只读规划，不执行写操作）。 */
  planEnabled?: boolean;
  /** 仅由宿主依据可信驱动注册表声明写入：true 表示允许透传外部 CLI 原生工具观测事件。 */
  externalNativeTools?: boolean;
  /** 宿主已注册的全部工具名（含被当前模式或黑名单隐藏的宿主工具），防止被外部原生事件冒充。 */
  hostRegisteredToolNames?: ReadonlySet<string>;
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
  /** 自行选模的驱动可声明本轮接受的附件格式。 */
  attachmentCapabilities?: FileModelCapabilities;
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

/** 单个可用 Agent 摘要（由驱动 `listAgents` 返回，用于主输入框与群聊成员选择器）。 */
export interface HarnessAgentDescriptor {
  id: string;
  agentRef: string;
  displayName: string;
  providerId: string;
  iconKind: HarnessIconKind;
  capabilities: HarnessCapabilities;
  authMode?: HarnessAuthMode;
  authModes?: readonly HarnessAuthMode[];
  available: boolean;
  unavailableReason?: string;
  version?: string;
  binaryPath?: string;
  signedIn?: boolean;
  supportsDirectInvocation?: boolean;
}

/** 注册到 capabilities 扩展点的可插拔 Harness 驱动描述。 */
export interface RegisteredHarnessProvider {
  id: string;
  displayName: string;
  capabilities: HarnessCapabilities;
  provider: AgentRuntimeProvider;
  iconKind?: HarnessIconKind;
  authModes?: readonly HarnessAuthMode[];
  /** 可选动态枚举：按可信实例返回该驱动下的可用 Agent（含本机探测与登录态）。 */
  listAgents?(context: {
    instanceId: string;
  }):
    | readonly HarnessAgentDescriptor[]
    | Promise<readonly HarnessAgentDescriptor[]>;
}

/** 会话选择优先于宿主指定的引擎和实例默认设置。 */
export function resolveHarnessId<T extends string | undefined>(
  agentRef: string | null | undefined,
  hostDefault: string | undefined,
  instanceDefault: T,
): string | T {
  return agentRef?.trim() || hostDefault?.trim() || instanceDefault;
}

/**
 * 解析 `<providerId>:<agentId>` 或精确 `<providerId>` 到已注册驱动。
 * 保持未知 ID 返回 undefined，由调用方明确报错。
 */
export function findRegisteredHarnessProvider(
  registered: readonly RegisteredHarnessProvider[],
  harnessId: string | undefined,
): RegisteredHarnessProvider | undefined {
  const normalized = harnessId?.trim();
  if (!normalized) return undefined;
  const exact = registered.find((entry) => entry.id === normalized);
  if (exact) return exact;
  const colon = normalized.indexOf(":");
  if (colon > 0) {
    const providerId = normalized.slice(0, colon);
    return registered.find((entry) => entry.id === providerId);
  }
  return undefined;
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
  const hostCatalogNames = new Set<string>(
    (context.tools?.catalog ?? []).map((entry) => entry.name),
  );
  if (context.hostRegisteredToolNames) {
    for (const name of context.hostRegisteredToolNames) {
      hostCatalogNames.add(name);
    }
  }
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
      const isTrustedExternalNative =
        context.externalNativeTools === true &&
        event.source === "external-native" &&
        !isHostBridgeToolName(event.toolName, hostCatalogNames);
      if (isTrustedExternalNative) {
        if (event.type === "tool.completed") producedResult = true;
        yield event;
        continue;
      }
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
