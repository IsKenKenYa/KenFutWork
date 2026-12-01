/**
 * 多代理团队任务板的类型定义与能力缝接口。
 *
 * Definition：`AgentTeamService`（任务板与消息板的行为）与 `AgentTeamRepository`
 * （持久化边界）。Provider 由 `repository.ts` 提供真实 Postgres 实现，
 * Consumer 是 `plugin.ts` 注册的模型可见工具。实例与根任务树是唯一归属维度：
 * 每个方法都要求调用方传入 `AgentTeamScope`，服务不接触全局单例状态。
 */

export const AGENT_TEAM_TASK_STATUSES = [
  "pending",
  "in_progress",
  "completed",
  "failed",
  "blocked",
] as const;
export type AgentTeamTaskStatus = (typeof AGENT_TEAM_TASK_STATUSES)[number];

/** 板内定位：同一实例下的同一棵根任务树。 */
export type AgentTeamScope = Readonly<{
  instanceId: string;
  rootTaskId: string;
}>;

export interface AgentTeamTask {
  id: string;
  title: string;
  description: string;
  status: AgentTeamTaskStatus;
  ownerAgentId: string | null;
  dependsOn: readonly string[];
  writePaths: readonly string[];
  resultSummary: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface AgentTeamMessage {
  id: string;
  fromAgentId: string;
  /** null = 广播给整棵任务树。 */
  toAgentId: string | null;
  kind: string;
  body: string;
  createdAt: string;
}

export interface AgentTeamTaskCreateInput {
  title: string;
  description?: string | undefined;
  dependsOn?: readonly string[] | undefined;
  writePaths?: readonly string[] | undefined;
}

export interface AgentTeamTaskPatch {
  status?: AgentTeamTaskStatus | undefined;
  description?: string | undefined;
  resultSummary?: string | null | undefined;
  writePaths?: readonly string[] | undefined;
}

export interface AgentTeamMessageInput {
  fromAgentId: string;
  toAgentId?: string | null | undefined;
  kind?: string | undefined;
  body: string;
}

/** 认领者校验：非主代理写入时只命中 ownerAgentId 仍是调用方的行。 */
export interface AgentTeamOwnerGuard {
  ownerAgentId: string;
}

export interface AgentTeamRepository {
  insertTask(
    scope: AgentTeamScope,
    input: AgentTeamTaskCreateInput,
  ): Promise<AgentTeamTask>;
  findTask(
    scope: AgentTeamScope,
    taskId: string,
  ): Promise<AgentTeamTask | null>;
  listTasks(scope: AgentTeamScope): Promise<AgentTeamTask[]>;
  /** 条件认领：只有 pending/blocked 且无主时成功；并发下只有一个调用者拿到行。 */
  claimTask(
    scope: AgentTeamScope,
    taskId: string,
    ownerAgentId: string,
  ): Promise<AgentTeamTask | null>;
  updateTask(
    scope: AgentTeamScope,
    taskId: string,
    patch: AgentTeamTaskPatch,
    guard?: AgentTeamOwnerGuard | undefined,
  ): Promise<AgentTeamTask | null>;
  insertMessage(
    scope: AgentTeamScope,
    input: AgentTeamMessageInput,
  ): Promise<AgentTeamMessage>;
  /**
   * 只返回发给该代理或广播的消息；按创建时间升序，`limit` 截取最近的尾部。
   */
  listInbox(
    scope: AgentTeamScope,
    agentId: string,
    limit: number,
  ): Promise<AgentTeamMessage[]>;
}

/** 依赖未完成时的结构化说明，直接展示给模型。 */
export interface AgentTeamDependencyBlocker {
  id: string;
  title: string;
  status: AgentTeamTaskStatus;
}

/** 写入路径重叠提醒：不是拒绝写入，而是提示同板其他代理的并行写入范围。 */
export interface AgentTeamWriteConflict {
  taskId: string;
  title: string;
  ownerAgentId: string | null;
  status: AgentTeamTaskStatus;
  /** 冲突双方的路径对，保持原顺序。 */
  paths: readonly { mine: string; theirs: string }[];
}

export interface AgentTeamCreateResult {
  task: AgentTeamTask;
  writeConflicts: readonly AgentTeamWriteConflict[];
}

export interface AgentTeamClaimResult {
  task: AgentTeamTask | null;
  /** 前置依赖未完成时给出；此时任务状态保持不变。 */
  blockedBy: readonly AgentTeamDependencyBlocker[];
  /** 被其他代理抢先认领（含并发竞争失败）时为 true。 */
  contended: boolean;
  writeConflicts: readonly AgentTeamWriteConflict[];
}

export interface AgentTeamUpdateResult {
  task: AgentTeamTask;
  writeConflicts: readonly AgentTeamWriteConflict[];
}

export interface AgentTeamTaskView {
  task: AgentTeamTask;
  ready: boolean;
  blockedBy: readonly AgentTeamDependencyBlocker[];
  /** 当前调用代理是否就是认领者。 */
  ownedByMe: boolean;
}

export type AgentTeamErrorCode =
  | "invalid_input"
  | "task_not_found"
  | "task_not_claimable"
  | "forbidden";

export class AgentTeamError extends Error {
  readonly code: AgentTeamErrorCode;
  readonly statusCode: number;

  constructor(code: AgentTeamErrorCode, message: string) {
    super(message);
    this.name = "AgentTeamError";
    this.code = code;
    this.statusCode =
      code === "invalid_input"
        ? 400
        : code === "task_not_found"
          ? 404
          : code === "forbidden"
            ? 403
            : 409;
  }
}

export interface AgentTeamService {
  createTask(
    scope: AgentTeamScope,
    input: AgentTeamTaskCreateInput,
  ): Promise<AgentTeamCreateResult>;
  claimTask(
    scope: AgentTeamScope,
    taskId: string,
    agentId: string,
  ): Promise<AgentTeamClaimResult>;
  updateTask(
    scope: AgentTeamScope,
    taskId: string,
    agentId: string,
    patch: AgentTeamTaskPatch,
  ): Promise<AgentTeamUpdateResult>;
  listTasks(
    scope: AgentTeamScope,
    agentId: string,
  ): Promise<AgentTeamTaskView[]>;
  sendMessage(
    scope: AgentTeamScope,
    input: AgentTeamMessageInput,
  ): Promise<AgentTeamMessage>;
  readMessages(
    scope: AgentTeamScope,
    agentId: string,
    limit?: number | undefined,
  ): Promise<AgentTeamMessage[]>;
}
