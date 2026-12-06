import type {
  ContextRequestAttempt,
  ContextRequestInput,
  ModelCallPurpose,
} from "@kenfutwork/shared";

export interface ContextRequestOwner {
  instanceId: string;
  taskId: string;
  runId: string;
  agentCallId?: string;
  agentName?: string;
}
export interface ContextRequestStart {
  purpose?: ModelCallPurpose;
  attempt?: ContextRequestAttempt;
  id: string;
  owner: ContextRequestOwner;
  startedAt: string;
  input: ContextRequestInput;
}
export interface ContextRequestFinish {
  id: string;
  owner: ContextRequestOwner;
  endedAt: string;
  status: "completed" | "failed" | "cancelled";
  httpStatus?: number;
  fullStateSha256?: string;
  /** 在同一事务共享咨询锁内发布完整调用状态对象并返回 SHA-256，防止并发 GC 误删与跨池死锁。 */
  publishFullState?: () => Promise<string>;
  output: unknown;
  usage: {
    inputTokens: number;
    outputTokens: number;
    cachedInputTokens?: number;
  } | null;
}
/** 运行写入与界面读取分开；调用身份本身不授予 Task 访问权限。 */
export interface ContextRequestWriter {
  start(input: ContextRequestStart): Promise<void>;
  finish(input: ContextRequestFinish): Promise<void>;
}
