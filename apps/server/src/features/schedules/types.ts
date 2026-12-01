import type {
  ScheduledTask,
  ScheduleKind,
  ScheduleRunStatus,
} from "@kenfutwork/shared";
import type { LocalActor } from "../local-instance/types.js";

/**
 * 定时任务能力缝的 Definition 层。
 *
 * `ScheduledTaskRepository` 负责持久化（真实 Provider 是 Postgres），
 * `ScheduleService` 是增删改查与时间计算的行为边界，
 * `ScheduleRunner` 是触发动作的消费方接口（当前实现创建 Code Task 并提交提示词）。
 * 归属维度是实例：所有读写都先由 `localInstance` 解析 actor，再带实例谓词。
 */

export interface ScheduledTaskRecord {
  id: string;
  instanceId: string;
  projectId: string;
  name: string;
  prompt: string;
  scheduleKind: ScheduleKind;
  intervalMs: number | null;
  dailyTime: string | null;
  cronExpr: string | null;
  timezone: string;
  enabled: boolean;
  nextRunAt: string | null;
  lastRunAt: string | null;
  lastStatus: ScheduleRunStatus | null;
  lastError: string | null;
  createdAt: string;
  updatedAt: string;
}

/** 可写入的时间规则（创建与更新合并后的完整值）。 */
export interface ScheduleRule {
  scheduleKind: ScheduleKind;
  intervalMs: number | null;
  dailyTime: string | null;
  cronExpr: string | null;
  timezone: string;
}

export interface ScheduleWriteInput extends ScheduleRule {
  projectId: string;
  name: string;
  prompt: string;
  enabled: boolean;
  nextRunAt: string | null;
}

export interface ScheduledTaskRepository {
  insert(
    instanceId: string,
    input: ScheduleWriteInput,
  ): Promise<ScheduledTaskRecord>;
  find(instanceId: string, id: string): Promise<ScheduledTaskRecord | null>;
  list(
    instanceId: string,
    filters?: { enabled?: boolean | undefined },
  ): Promise<ScheduledTaskRecord[]>;
  /**
   * 在同一事务内用 `FOR UPDATE` 读当前行，再由调用方按已提供字段合并写入。
   * 回调返回 null 表示无需改写，直接返回锁定的当前行。
   */
  update(
    instanceId: string,
    id: string,
    resolveWrite: (current: ScheduledTaskRecord) => ScheduleWriteInput | null,
  ): Promise<ScheduledTaskRecord | null>;
  delete(instanceId: string, id: string): Promise<number>;
  /**
   * 原子认领一次到期触发：只有 `next_run_at` 仍等于调用方读到的时刻才命中，
   * 并把下一时刻提前写入。两个调度进程同时看到同一到期时刻时只有一个更新成功。
   */
  claimDue(
    instanceId: string,
    id: string,
    expectedNextRunAt: string,
    nextRunAt: string,
  ): Promise<ScheduledTaskRecord | null>;
  recordRun(
    instanceId: string,
    id: string,
    input: {
      runAt: string;
      status: ScheduleRunStatus;
      error: string | null;
    },
  ): Promise<ScheduledTaskRecord | null>;
}

export interface ScheduleCreateInput {
  projectId: string;
  name: string;
  prompt: string;
  scheduleKind: ScheduleKind;
  intervalMs?: number | null | undefined;
  dailyTime?: string | null | undefined;
  cronExpr?: string | null | undefined;
  timezone?: string | undefined;
  enabled?: boolean | undefined;
}

export interface ScheduleUpdateInput {
  projectId?: string | undefined;
  name?: string | undefined;
  prompt?: string | undefined;
  scheduleKind?: ScheduleKind | undefined;
  intervalMs?: number | null | undefined;
  dailyTime?: string | null | undefined;
  cronExpr?: string | null | undefined;
  timezone?: string | undefined;
  enabled?: boolean | undefined;
}

export interface ScheduleRunResult {
  runId: string;
  sessionId: string;
  /**
   * 已接纳输入后的派发过程：不等待完成，只在失败时回写执行状态。
   * `admitExternalRun` 的 publish 会一直走到本轮 Run 结束，调度器同步等待会阻塞扫描。
   */
  dispatch?: Promise<void> | undefined;
}

/** 触发动作的消费方：输入是一次已认领的触发事实，输出是运行身份。 */
export interface ScheduleRunner {
  run(input: {
    schedule: ScheduledTaskRecord;
    /** 稳定触发键：同一任务同一次应触发时刻始终相同，可作命令幂等键。 */
    triggerKey: string;
    scheduledFor: string;
  }): Promise<ScheduleRunResult>;
}

export interface ScheduleExecutionResult {
  schedule: ScheduledTask;
  runId: string;
  sessionId: string;
}

export type ScheduleErrorCode =
  | "invalid_input"
  | "schedule_not_found"
  | "project_not_supported"
  | "trigger_failed";

export class ScheduleError extends Error {
  readonly code: ScheduleErrorCode;
  readonly statusCode: number;

  constructor(code: ScheduleErrorCode, message: string) {
    super(message);
    this.name = "ScheduleError";
    this.code = code;
    this.statusCode =
      code === "invalid_input"
        ? 400
        : code === "schedule_not_found"
          ? 404
          : code === "project_not_supported"
            ? 400
            : 502;
  }
}

export interface ScheduleService {
  create(
    actor: LocalActor,
    input: ScheduleCreateInput,
  ): Promise<ScheduledTaskRecord>;
  list(
    actor: LocalActor,
    filters?: { enabled?: boolean | undefined },
  ): Promise<ScheduledTaskRecord[]>;
  get(actor: LocalActor, id: string): Promise<ScheduledTaskRecord>;
  update(
    actor: LocalActor,
    id: string,
    input: ScheduleUpdateInput,
  ): Promise<ScheduledTaskRecord>;
  remove(actor: LocalActor, id: string): Promise<void>;
  /** 暂停/恢复的快捷入口；恢复时按当前时刻重新计算下一次触发。 */
  setEnabled(
    actor: LocalActor,
    id: string,
    enabled: boolean,
  ): Promise<ScheduledTaskRecord>;
}

/** 记录中的实例字段不下发给客户端，统一经此转换。 */
export function toScheduledTask(record: ScheduledTaskRecord): ScheduledTask {
  return {
    id: record.id,
    projectId: record.projectId,
    name: record.name,
    prompt: record.prompt,
    scheduleKind: record.scheduleKind,
    intervalMs: record.intervalMs,
    dailyTime: record.dailyTime,
    cronExpr: record.cronExpr,
    timezone: record.timezone,
    enabled: record.enabled,
    nextRunAt: record.nextRunAt,
    lastRunAt: record.lastRunAt,
    lastStatus: record.lastStatus,
    lastError: record.lastError,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
  };
}
