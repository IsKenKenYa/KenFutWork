import type {
  AcpRpcResponse,
  AcpSessionUpdate,
  AcpStopReason,
} from "@kenfutwork/shared";
import type { ExecutionScopeHandle } from "../execution/scope-service.js";
import type { LocalActor } from "../local-instance/types.js";

/**
 * ACP 适配层的内部接口（能力缝 Definition）。
 *
 * Provider 是 `plugin.ts` 的 agentRuns 桥（真实 Run 事件 → ACP 更新），
 * Consumer 是 `http/acp.ts` 路由。协议词汇表（JSON-RPC/会话方法/更新形状）
 * 不在本文件重复：唯一属主是 `packages/shared/src/acp-contracts.ts`。
 */

/** 打开后的 ACP 会话绑定：真实 Task 执行作用域 + 会话级模型选择。 */
export interface AcpSessionBinding {
  /** 绑定的 KenFutWork Task id（执行授权的唯一来源）。 */
  taskId: string;
  /** Task 主目录（用于核对客户端声明的 cwd，不作授权来源）。 */
  rootDirectory: string;
  /** 会话级供应商与模型完整标识；缺省沿用运行时默认。 */
  model?: string | undefined;
  scopeHandle: ExecutionScopeHandle;
  /** 会话释放钩子；当前实现不持有额外资源，保留给后续持久化会话。 */
  close(): Promise<void>;
}

/** 宿主打开会话的入参。 */
export interface AcpSessionOpenInput {
  taskId: string;
  /** 外部客户端声明的 cwd；提供时必须等于 Task 主目录。 */
  cwd?: string | undefined;
  model?: string | undefined;
}

/** 一轮提示的执行上下文。 */
export interface AcpPromptTurn {
  actor: LocalActor;
  session: AcpSessionBinding;
  /** 已合并的纯文本提示（本批只支持文本内容块）。 */
  text: string;
  /** 客户端取消（`session/cancel`）或宿主关闭时中止。 */
  signal: AbortSignal;
  /** 每产生一条 ACP 更新调用一次；顺序即客户端渲染顺序。 */
  onUpdate(update: AcpSessionUpdate): Promise<void>;
}

/**
 * 宿主桥：把 ACP 会话与一轮提示接到 KenFutWork `agentRuns`。
 * 实现方负责真实 Run 的生命周期与事件到 ACP 更新的映射。
 */
export interface AcpAgentHost {
  open(
    actor: LocalActor,
    input: AcpSessionOpenInput,
  ): Promise<AcpSessionBinding>;
  prompt(turn: AcpPromptTurn): Promise<AcpStopReason>;
  cancel(actor: LocalActor, session: AcpSessionBinding): Promise<void>;
}

/** 单个 ACP 会话的服务端记录（内存态：随进程结束失效）。 */
export interface AcpSessionRecord {
  binding: AcpSessionBinding;
  /** 会话属主的工作区身份；跨实例请求一律拒绝。 */
  instanceId: string;
}

/** ACP JSON-RPC 服务：协议分派 + 会话登记 + 单轮在途保护。 */
export interface AcpService {
  /** 处理一次 JSON-RPC 信封；通知（无 id）返回 undefined（HTTP 侧回 204）。 */
  handle(actor: LocalActor, body: unknown): Promise<AcpRpcResponse | undefined>;
  /** 关闭全部会话并中止在途提示。 */
  close(): Promise<void>;
}

/** 协议级错误：`code` 直接进 JSON-RPC 错误对象。 */
export class AcpError extends Error {
  constructor(
    readonly code: number,
    message: string,
  ) {
    super(message);
    this.name = "AcpError";
  }
}
