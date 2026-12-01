import {
  type BackgroundJobStatus,
  type BackgroundJobType,
  getMediaJobErrorMessage,
  type WsJobStatus,
} from "@kenfutwork/shared";
import type { BackgroundJobRecord } from "./repository.js";

/**
 * 媒体任务状态推送的安全投影。
 *
 * 只保留客户端需要的非敏感字段：任务标识、业务状态、进度与归一后的错误提示。
 * `payload`（提示词、供应商实例、参考素材）、`provider_job_id`、租约与原始供应商
 * 错误报文都不进入该投影。
 */
export type JobStatusEvent = {
  jobId: string;
  instanceId: string;
  requestId?: string | undefined;
  jobType: BackgroundJobType;
  status: BackgroundJobStatus;
  progress?: number | undefined;
  error?: string | undefined;
  updatedAt: string;
};

const JOB_STATUSES: readonly string[] = [
  "queued",
  "running",
  "succeeded",
  "failed",
  "canceled",
  "dead_letter",
];
const JOB_TYPES: readonly string[] = ["image_generation", "video_generation"];

/** 生成执行阶段 → 进度百分比；阶段是持久事实，百分比只作展示。 */
export function progressForExecutionPhase(
  phase: "ready" | "submitting" | "polling" | "saving" | "publishing",
): number {
  switch (phase) {
    case "ready":
      return 5;
    case "submitting":
      return 15;
    case "polling":
      return 50;
    case "saving":
      return 80;
    case "publishing":
      return 90;
  }
}

/** 任务行 → 推送事件；未知状态/类型返回 null（不推送无法归一的记录）。 */
export function toJobStatusEvent(
  record: BackgroundJobRecord,
  options: { progress?: number | undefined } = {},
): JobStatusEvent | null {
  if (!JOB_STATUSES.includes(record.status)) return null;
  if (!JOB_TYPES.includes(record.job_type)) return null;
  const requestId =
    typeof record.payload?.request_id === "string"
      ? record.payload.request_id
      : undefined;
  const status = record.status as BackgroundJobStatus;
  const error =
    status === "failed" || status === "dead_letter" || status === "canceled"
      ? (getMediaJobErrorMessage(record.error_code) ??
        (status === "failed" || status === "dead_letter"
          ? "生成任务失败，请检查供应商设置或任务记录。"
          : undefined))
      : undefined;
  return {
    jobId: record.id,
    instanceId: record.instance_id,
    ...(requestId ? { requestId } : {}),
    jobType: record.job_type as BackgroundJobType,
    status,
    ...(options.progress === undefined ? {} : { progress: options.progress }),
    ...(error ? { error } : {}),
    updatedAt: new Date(record.updated_at).toISOString(),
  };
}

/** 推送事件 → WS 消息；错误字段限定在归一后的可读提示。 */
export function toWsJobStatus(event: JobStatusEvent): WsJobStatus {
  return {
    type: "job.status",
    jobId: event.jobId,
    ...(event.requestId ? { requestId: event.requestId } : {}),
    jobType: event.jobType,
    status: event.status,
    ...(event.progress === undefined ? {} : { progress: event.progress }),
    ...(event.error ? { error: event.error } : {}),
    updatedAt: event.updatedAt,
  };
}
