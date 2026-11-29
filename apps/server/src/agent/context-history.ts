/** 产品只保存adapter自有的opaque key，不接受LangGraph配置或凭据。 */
export interface AgentContextHistoryReference {
  adapter: string;
  key: string;
}
export interface AgentContextBranchCloneInput {
  instanceId?: string;
  sourceThreadId: string;
  targetThreadId: string;
  reference: AgentContextHistoryReference | null;
}
export interface AgentContextBranchTargetInput {
  instanceId?: string;
  targetThreadId: string;
  reference: AgentContextHistoryReference | null;
}
export interface AgentContextBranchBoundary {
  id: string;
  /** null只由可信消费者提供，表示已捕获的空上下文。 */
  reference: AgentContextHistoryReference | null;
}
/** 宿主已独立复制的只读历史输出；不签发执行或恢复权限。 */
export interface AgentContextResourceBinding {
  source: {
    id: string;
    outputRef: string;
    childSessionId?: string | undefined;
  };
  target: {
    id: string;
    outputRef: string;
    childSessionId?: string | undefined;
  };
}
export interface AgentContextBranchHistoryCloneInput
  extends AgentContextBranchCloneInput {
  boundaries: readonly AgentContextBranchBoundary[];
  resourceBindings?: readonly AgentContextResourceBinding[];
  snapshotScope?: { sourceTaskId: string; targetTaskId: string };
}
export interface AgentContextBranchHistoryCloneResult {
  reference: AgentContextHistoryReference | null;
  boundaries: AgentContextBranchBoundary[];
  snapshotIds?: string[];
}
/** 可信消费者提供owned轮次引用；adapter保留完整原生状态，产品不解码opaque key。 */
export interface AgentContextBranchService {
  /** 仅列出本adapter持久认领的准备；产品核对发表结果后才可清理/释放。 */
  preparation?(
    targetThreadId: string,
    instanceId?: string,
  ): Promise<AgentContextBranchTargetInput | null>;
  clone(
    input: AgentContextBranchCloneInput,
  ): Promise<AgentContextHistoryReference | null>;
  /** 一次复制祖先链并重绑定边界；缺省表示adapter不支持独立继承历史。 */
  cloneHistory?(
    input: AgentContextBranchHistoryCloneInput,
  ): Promise<AgentContextBranchHistoryCloneResult>;
  /** 只能清理本provider持久认领、尚未发布且引用匹配的目标。 */
  discard(input: AgentContextBranchTargetInput): Promise<void>;
  /** 产品事务发布成功后撤销该目标的清理所有权。 */
  release(input: AgentContextBranchTargetInput): void | Promise<void>;
}
export interface AgentContextMessage {
  id: string | null;
  type: string;
  content: unknown;
  summary: boolean;
}
export interface AgentOperationUsage {
  modelCallId: string;
  inputTokens: number;
  outputTokens: number;
  cachedInputTokens?: number;
}
export type AgentCompactResult =
  | { status: "applied"; reference: AgentContextHistoryReference }
  | {
      status: "unchanged";
      reference: AgentContextHistoryReference | null;
      reason: "insufficient_history" | "not_reduced";
    };
export interface AgentContextHistory {
  compactCurrent(input: {
    threadId: string;
    signal?: AbortSignal;
    onUsage?: (usage: AgentOperationUsage) => void;
  }): Promise<AgentCompactResult>;
  /** null仅表示本thread尚未有实际checkpoint；读取失败必须抛错。 */
  captureCurrentReference(
    threadId: string,
  ): Promise<AgentContextHistoryReference | null>;
  getEffectiveState(
    reference: AgentContextHistoryReference,
  ): Promise<{ messages: AgentContextMessage[] }>;
}
