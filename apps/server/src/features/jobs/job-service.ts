import { createHash, randomUUID } from "node:crypto";
import {
  type BackgroundJob,
  type BackgroundJobStatus,
  type BackgroundJobType,
  getMediaJobErrorMessage,
} from "@kenfutwork/shared";
import {
  GenerationTargetError,
  type GenerationTargets,
} from "../generation/file-targets.js";
import type {
  LocalActor,
  LocalInstanceService,
} from "../local-instance/types.js";
import type { QueueClient } from "../queue/types.js";
import type { UploadService } from "../uploads/upload-service.js";
import {
  type JobStatusEvent,
  progressForExecutionPhase,
  toJobStatusEvent,
} from "./job-events.js";
import {
  JobInputError,
  persistJobInputs,
  type ReadCanvasNodeAsset,
} from "./job-inputs.js";
import {
  type JobCancellation,
  type JobExecution,
  type JobExecutionWrite,
  type JobRetry,
  readJobCancellation,
} from "./job-progress.js";
import {
  type BackgroundJobRecord,
  type JobRepository,
  JobRequestConflictError,
  type NewJobInput,
} from "./repository.js";

// Queue name mapping
const QUEUE_MAP: Record<BackgroundJobType, string> = {
  image_generation: "image_generation_jobs",
  video_generation: "video_generation_jobs",
};

export class JobServiceError extends Error {
  readonly statusCode: number;
  readonly code:
    | "job_not_found"
    | "job_create_failed"
    | "job_query_failed"
    | "job_cancel_failed"
    | "job_request_conflict";

  constructor(
    code: JobServiceError["code"],
    message: string,
    statusCode: number,
    options?: ErrorOptions,
  ) {
    super(message, options);
    this.name = "JobServiceError";
    this.code = code;
    this.statusCode = statusCode;
  }
}

/** 实例归属由本地服务验证（`FORM-9`），故不由调用方传入。 */
export type CreateJobInput = {
  requestId?: string;
  requestIndex?: number;
  runId?: string;
  /** Only the authenticated HTTP consumer sets this; never a request/tool schema field. */
  interactiveRequest?: true;
  expectedScopeGeneration?: number;
  expectedBranchGeneration?: number;
  /** HTTP 入站请求来源（同源画布节点资产绝对 URL 解析用，不进入幂等指纹）。 */
  requestOrigin?: string;
  projectId?: string;
  canvasId?: string;
  sessionId?: string;
  threadId?: string;
  jobType: BackgroundJobType;
  payload: Record<string, unknown>;
};

export type JobService = {
  beginSubmission(
    jobId: string,
    revision: number,
    token?: string,
  ): Promise<string>;
  recordSubmission(
    jobId: string,
    attemptId: string,
    providerJobId: string,
  ): Promise<void>;
  saveCancellation(
    jobId: string,
    progress: JobCancellation,
    seconds: number,
    token: string,
  ): Promise<void>;
  retryJob(jobId: string, input: JobRetry, token: string): Promise<void>;
  markUncertain(jobId: string, message: string, token: string): Promise<void>;
  saveExecution(
    jobId: string,
    execution: JobExecution,
    options?: JobExecutionWrite,
  ): Promise<void>;
  recoverPendingJobs(
    queues: readonly string[],
    intervalSeconds: number,
  ): Promise<void>;
  scheduleJob(
    jobId: string,
    seconds: number,
    leaseToken?: string,
  ): Promise<void>;
  claimJob(
    jobId: string,
    token: string,
    seconds: number,
  ): Promise<BackgroundJob | null>;
  renewLease(jobId: string, token: string, seconds: number): Promise<boolean>;
  releaseLease(jobId: string, token: string): Promise<void>;
  createJob(actor: LocalActor, input: CreateJobInput): Promise<BackgroundJob>;
  createJobs(
    actor: LocalActor,
    input: CreateJobInput & { requestId: string },
    outputCounts: readonly number[],
    /** 原请求通过来源与指纹验证后直接重放；仅新请求执行当前能力校验。 */
    validateNewRequest?: () => void,
  ): Promise<BackgroundJob[]>;
  getJob(actor: LocalActor, jobId: string): Promise<BackgroundJob>;
  listJobs(
    actor: LocalActor,
    filters?: {
      status?: BackgroundJobStatus;
      jobType?: BackgroundJobType;
      requestId?: string;
    },
  ): Promise<BackgroundJob[]>;
  cancelJob(actor: LocalActor, jobId: string): Promise<BackgroundJob>;
  getJobForWorker(jobId: string): Promise<BackgroundJob>;

  // Worker 状态迁移不依赖接入客户端。
  markRunning(jobId: string): Promise<void>;
  markSucceeded(
    jobId: string,
    result: Record<string, unknown>,
    leaseToken?: string,
  ): Promise<void>;
  markFailed(
    jobId: string,
    errorCode: string,
    errorMessage: string,
    leaseToken?: string,
  ): Promise<void>;
  markDeadLetter(
    jobId: string,
    errorCode: string,
    errorMessage: string,
    leaseToken?: string,
    partialResult?: Record<string, unknown>,
  ): Promise<void>;
  /** submit 成功后落外部厂商任务引用（崩溃恢复：重启后据此续 poll）。 */
  setProviderJobId(
    jobId: string,
    providerJobId: string,
    leaseToken?: string,
  ): Promise<void>;
  /** 任务执行上下文补充（浅合并进 payload），如 submit 时的实例修订号。 */
  appendJobPayload(
    jobId: string,
    fields: Record<string, unknown>,
    leaseToken?: string,
  ): Promise<void>;
  incrementAttempt(
    jobId: string,
    leaseToken?: string,
  ): Promise<{ attempt_count: number; max_attempts: number }>;
};

function requestFingerprint(input: unknown): string {
  function canonical(value: unknown): unknown {
    if (Array.isArray(value)) return value.map(canonical);
    if (value && typeof value === "object")
      return Object.fromEntries(
        Object.entries(value)
          .sort(([a], [b]) => a.localeCompare(b))
          .map(([key, entry]) => [key, canonical(entry)]),
      );
    return value;
  }
  return createHash("sha256")
    .update(JSON.stringify(canonical(input)))
    .digest("hex");
}

function mapJobRow(row: BackgroundJobRecord): BackgroundJob {
  return {
    id: row.id,
    instance_id: row.instance_id,
    file_target: row.file_target ?? null,
    project_id: row.project_id ?? null,
    canvas_id: row.canvas_id ?? null,
    session_id: row.session_id ?? null,
    thread_id: row.thread_id ?? null,
    queue_name: row.queue_name,
    job_type: row.job_type as BackgroundJob["job_type"],
    status: row.status as BackgroundJob["status"],
    payload: row.payload ?? {},
    result: row.result ?? null,
    error_code: row.error_code ?? null,
    error_message: row.error_message ?? null,
    attempt_count: row.attempt_count,
    max_attempts: row.max_attempts,
    provider_job_id: row.provider_job_id ?? null,
    created_by_client_id: row.created_by_client_id,
    created_at: row.created_at,
    updated_at: row.updated_at,
    started_at: row.started_at ?? null,
    completed_at: row.completed_at ?? null,
    failed_at: row.failed_at ?? null,
    canceled_at: row.canceled_at ?? null,
  };
}

/** 本机界面与 API 只读取可公开的提示，执行与排查仍读取原任务。 */
function mapPublicJobRow(row: BackgroundJobRecord): BackgroundJob {
  const job = mapJobRow(row);
  if (job.status === "succeeded")
    return { ...job, error_code: null, error_message: null };

  const cancellation = readJobCancellation(job);
  if (cancellation) {
    const { state, attempts, errorCode } = cancellation;
    job.payload = {
      ...job.payload,
      _generation_cancel: {
        state,
        attempts,
        ...(errorCode === undefined ? {} : { errorCode }),
        ...(state === "unknown"
          ? { errorMessage: "取消结果待确认，请到供应商确认。" }
          : {}),
      },
    };
  }
  job.error_message =
    job.status === "failed" || job.status === "dead_letter"
      ? (getMediaJobErrorMessage(job.error_code) ??
        "生成任务失败，请检查供应商设置或任务记录。")
      : null;
  return job;
}

function assertLeaseWrite(count: number, token?: string) {
  if (token && count === 0)
    throw Object.assign(new Error("任务执行租约已失效"), {
      code: "job_lease_lost",
    });
}

export function createJobService(options: {
  /** 队列缝（M3.2）：投递与消费，Provider 随形态替换。 */
  queue: QueueClient;
  uploads?: UploadService;
  readCanvasNodeAsset?: ReadCanvasNodeAsset | undefined;
  generationTargets?: GenerationTargets;
  repository: JobRepository;
  /**
   * 接入路径（建/查/列/取消）需要它验证实例归属；worker 进程只走按 id 的
   * 状态迁移路径，可缺省。缺省时接入方法**立即 fail loud**。
   */
  localInstance?: LocalInstanceService | undefined;
  /**
   * 任务状态迁移观察者（HTTP 进程注入 WS 推送；worker 不传）。
   * 观察失败只记日志，绝不影响任务迁移本身。
   */
  onStatusChanged?: ((event: JobStatusEvent) => void) | undefined;
}): JobService {
  const { queue, repository } = options;

  async function notifyRow(row: BackgroundJobRecord, progress?: number) {
    if (!options.onStatusChanged) return;
    try {
      const event = toJobStatusEvent(row, { progress });
      if (event) options.onStatusChanged(event);
    } catch (error) {
      console.warn(
        "[job-service] 任务状态推送失败：",
        error instanceof Error ? error.message : error,
      );
    }
  }

  async function notifyStatus(jobId: string, progress?: number) {
    if (!options.onStatusChanged) return;
    try {
      const row = await repository.findById(jobId);
      if (row) await notifyRow(row, progress);
    } catch (error) {
      console.warn(
        "[job-service] 任务状态读取失败，跳过本次推送：",
        error instanceof Error ? error.message : error,
      );
    }
  }

  function requireLocalInstance(): LocalInstanceService {
    if (!options.localInstance) {
      throw new JobServiceError(
        "job_query_failed",
        "本机任务操作需要 LocalInstanceService（worker 进程不提供）。",
        500,
      );
    }
    return options.localInstance;
  }

  /** 实例 id 一律由服务端验证（`FORM-9`）。 */
  async function requireInstanceId(
    actor: LocalActor,
    errorCode: JobServiceError["code"],
  ): Promise<string> {
    const workspace = await requireLocalInstance()
      .resolve(actor)
      .catch(() => null);

    if (!workspace) {
      throw new JobServiceError(errorCode, "无法解析任务所属本地实例。", 500);
    }

    return workspace.instanceId;
  }

  async function prepareRequest(
    actor: LocalActor,
    input: CreateJobInput,
    grouped: boolean,
  ) {
    if (
      "_generation_execution" in input.payload ||
      "_generation_cancel" in input.payload
    )
      throw new JobServiceError(
        "job_create_failed",
        "生成执行记录由服务端维护。",
        400,
      );
    const instanceId = await requireInstanceId(actor, "job_create_failed");
    if (!options.generationTargets)
      throw new JobServiceError(
        "job_create_failed",
        "生成文件来源服务未装配",
        500,
      );
    const fileTarget = await options.generationTargets
      .prepareOrigin({ ...input, actor })
      .catch((error: unknown) => {
        if (error instanceof GenerationTargetError)
          throw new JobServiceError(
            "job_create_failed",
            error.message,
            error.statusCode,
          );
        throw error;
      });
    const {
      requestId,
      requestIndex,
      requestOrigin: _requestOrigin,
      ...request
    } = input;
    const fingerprint = requestId
      ? requestFingerprint({ ...request, fileTarget })
      : undefined;
    const existing = requestId
      ? (await repository.listForInstance(instanceId, { requestId })).filter(
          (row) =>
            grouped ||
            Number(row.payload?.request_index ?? 0) === (requestIndex ?? 0),
        )
      : [];
    if (
      existing.some((row) => row.payload?.request_fingerprint !== fingerprint)
    )
      throw new JobServiceError(
        "job_request_conflict",
        "同一请求标识已用于其他生成参数，请重新提交。",
        409,
      );
    existing.sort(
      (a, b) =>
        Number(a.payload?.request_index ?? 0) -
        Number(b.payload?.request_index ?? 0),
    );
    return { instanceId, fileTarget, fingerprint, existing };
  }

  async function createAcceptedJobs(
    actor: LocalActor,
    input: CreateJobInput,
    outputCounts?: readonly number[],
    validateNewRequest?: () => void,
  ) {
    if (
      outputCounts &&
      (!outputCounts.length ||
        outputCounts.some((count) => !Number.isSafeInteger(count) || count < 1))
    )
      throw new JobServiceError("job_create_failed", "图片数量无效。", 400);
    const prepared = await prepareRequest(
      actor,
      input,
      outputCounts !== undefined,
    );
    if (prepared.existing.length) return prepared.existing.map(mapPublicJobRow);
    validateNewRequest?.();
    const queueName = QUEUE_MAP[input.jobType];
    const stored = await persistJobInputs(
      actor,
      input.payload,
      options.uploads,
      input.projectId,
      options.readCanvasNodeAsset,
      input.requestOrigin,
    ).catch((error: unknown) => {
      if (error instanceof JobInputError)
        throw new JobServiceError("job_create_failed", error.message, 400);
      throw error;
    });
    let outputOffset = 0;
    const inputs: NewJobInput[] = (outputCounts ?? [1]).map((count, index) => {
      const requestOutputOffset = outputOffset;
      outputOffset += count;
      return {
        instanceId: prepared.instanceId,
        fileTarget: prepared.fileTarget,
        jobType: input.jobType,
        queueName,
        createdByClientId: actor.accessClientId,
        ...(input.canvasId ? { canvasId: input.canvasId } : {}),
        ...(input.projectId ? { projectId: input.projectId } : {}),
        ...(input.sessionId ? { sessionId: input.sessionId } : {}),
        ...(input.threadId ? { threadId: input.threadId } : {}),
        payload: {
          ...stored.payload,
          request_output_offset: requestOutputOffset,
          ...(outputCounts
            ? { count, requested_count: input.payload.count }
            : {}),
          _generation_execution: { phase: "ready" },
          ...(input.requestId
            ? {
                request_id: input.requestId,
                request_index: outputCounts ? index : (input.requestIndex ?? 0),
                request_fingerprint: prepared.fingerprint,
              }
            : {}),
        },
      };
    });
    const first = inputs[0];
    if (!first)
      throw new JobServiceError("job_create_failed", "生成任务组为空。", 400);
    const rows = await (outputCounts
      ? repository.insertMany(inputs)
      : repository.insert(first).then((row) => (row ? [row] : []))
    ).catch(async (error: unknown) => {
      if (
        error instanceof JobRequestConflictError ||
        error instanceof GenerationTargetError
      ) {
        await stored.discard();
        throw new JobServiceError(
          error instanceof JobRequestConflictError
            ? "job_request_conflict"
            : "job_create_failed",
          error.message,
          error instanceof JobRequestConflictError ? 409 : error.statusCode,
        );
      }
      // 事务回执不明时保留可能已经被持久Job引用的素材。
      throw new JobServiceError(
        "job_create_failed",
        "生成任务保存失败，请重试原请求。",
        500,
      );
    });
    if (!rows.length)
      throw new JobServiceError("job_create_failed", "生成任务保存失败。", 500);
    if (rows[0]?.requestReplay) {
      await stored.discard();
      return rows.map(mapPublicJobRow);
    }
    await Promise.all(
      rows.map(async (job) => {
        try {
          await queue.send(queueName, {
            job_id: job.id,
            job_type: input.jobType,
            instance_id: prepared.instanceId,
            ...(input.canvasId ? { canvas_id: input.canvasId } : {}),
            ...(input.sessionId ? { session_id: input.sessionId } : {}),
          });
        } catch (error) {
          console.error("[job-service] initial wakeup failed:", error);
        }
      }),
    );
    return rows.map(mapPublicJobRow);
  }

  return {
    async beginSubmission(jobId, revision, token) {
      const attemptId = randomUUID();
      assertLeaseWrite(
        await repository.beginSubmission(jobId, attemptId, revision, token),
        token ?? attemptId,
      );
      return attemptId;
    },
    async recordSubmission(jobId, attemptId, providerJobId) {
      const job = await repository.recordSubmission(
        jobId,
        attemptId,
        providerJobId,
      );
      if (!job)
        throw Object.assign(new Error("任务提交回执已失效"), {
          code: "job_lease_lost",
        });
      if (job.status === "canceled") {
        try {
          await queue.send(job.queue_name, {
            job_id: job.id,
            job_type: job.job_type,
          });
        } catch (error) {
          console.error(
            "[job-service] cancellation receipt wakeup failed:",
            error,
          );
        }
      }
    },
    async saveCancellation(jobId, progress, seconds, token) {
      assertLeaseWrite(
        await repository.saveCancellation(jobId, progress, seconds, token),
        token,
      );
      if (progress.state !== "pending") return;
      const job = await repository.findById(jobId);
      if (!job) return;
      try {
        await queue.send(
          job.queue_name,
          { job_id: job.id, job_type: job.job_type },
          seconds,
        );
      } catch (error) {
        console.error("[job-service] cancellation retry wakeup failed:", error);
      }
    },
    async retryJob(jobId, input, token) {
      assertLeaseWrite(await repository.retry(jobId, input, token), token);
      await notifyStatus(jobId);
      const job = await repository.findById(jobId);
      if (!job) return;
      try {
        await queue.send(
          job.queue_name,
          { job_id: jobId, job_type: job.job_type },
          input.delaySeconds,
        );
      } catch (error) {
        console.error("[job-service] retry wakeup failed:", error);
      }
    },
    async markUncertain(jobId, message, token) {
      assertLeaseWrite(
        await repository.markUncertain(jobId, message, token),
        token,
      );
      await notifyStatus(jobId);
    },
    async saveExecution(jobId, execution, write = {}) {
      assertLeaseWrite(
        await repository.saveExecution(jobId, execution, write),
        write.leaseToken,
      );
      await notifyStatus(jobId, progressForExecutionPhase(execution.phase));
    },
    async recoverPendingJobs(queues, intervalSeconds) {
      const ready = await repository.takeWakeups(queues, intervalSeconds);
      await Promise.all(
        ready.map(async (job) => {
          try {
            await queue.send(job.queue_name, {
              job_id: job.id,
              job_type: job.job_type,
            });
          } catch (error) {
            console.error("[job-service] recovery wakeup failed:", error);
          }
        }),
      );
    },
    async scheduleJob(jobId, seconds, leaseToken) {
      assertLeaseWrite(
        await repository.schedule(jobId, seconds, leaseToken),
        leaseToken,
      );
      const job = await repository.findById(jobId);
      if (!job) return;
      try {
        await queue.send(
          job.queue_name,
          { job_id: jobId, job_type: job.job_type },
          seconds,
        );
      } catch (error) {
        console.error("[job-service] scheduled wakeup failed:", error);
      }
    },
    async claimJob(jobId, token, seconds) {
      const row = await repository.claim(jobId, token, seconds);
      if (!row) return null;
      // 认领是多数执行路径进入 running 的唯一迁移点（轮询重认领保持 running）；
      // 只推状态，不用固定百分比回退已有进度。
      await notifyRow(row);
      return mapJobRow(row);
    },
    async renewLease(jobId, token, seconds) {
      return (await repository.renewLease(jobId, token, seconds)) > 0;
    },
    async releaseLease(jobId, token) {
      await repository.releaseLease(jobId, token);
    },
    async createJob(actor, input) {
      const rows = await createAcceptedJobs(actor, input);
      const job = rows[0];
      if (!job)
        throw new JobServiceError(
          "job_create_failed",
          "生成任务保存失败。",
          500,
        );
      return job;
    },
    createJobs: (actor, input, outputCounts, validateNewRequest) =>
      createAcceptedJobs(actor, input, outputCounts, validateNewRequest),

    async getJob(actor, jobId) {
      const instanceId = await requireInstanceId(actor, "job_query_failed");

      const job = await repository
        .findByIdInInstance(instanceId, jobId)
        .catch(() => {
          throw new JobServiceError(
            "job_query_failed",
            "Failed to query job.",
            500,
          );
        });

      if (!job) {
        throw new JobServiceError("job_not_found", "Job not found.", 404);
      }
      return mapPublicJobRow(job);
    },

    async listJobs(actor, filters) {
      const instanceId = await requireInstanceId(actor, "job_query_failed");

      const jobs = await repository
        .listForInstance(instanceId, {
          ...(filters?.jobType ? { jobType: filters.jobType } : {}),
          ...(filters?.status ? { status: filters.status } : {}),
          ...(filters?.requestId ? { requestId: filters.requestId } : {}),
        })
        .catch(() => {
          throw new JobServiceError(
            "job_query_failed",
            "Failed to list jobs.",
            500,
          );
        });

      return jobs.map(mapPublicJobRow);
    },

    async cancelJob(actor, jobId) {
      const instanceId = await requireInstanceId(actor, "job_cancel_failed");

      const job = await repository.cancel(instanceId, jobId).catch(() => {
        throw new JobServiceError(
          "job_cancel_failed",
          "Failed to cancel job.",
          500,
        );
      });

      if (!job) {
        throw new JobServiceError(
          "job_not_found",
          "Job not found or already completed.",
          404,
        );
      }
      await notifyRow(job);
      try {
        await queue.send(job.queue_name, {
          job_id: job.id,
          job_type: job.job_type,
        });
      } catch (error) {
        console.error("[job-service] cancellation wakeup failed:", error);
      }
      return mapPublicJobRow(job);
    },

    async getJobForWorker(jobId) {
      const job = await repository.findById(jobId).catch((cause: unknown) => {
        throw new JobServiceError(
          "job_query_failed",
          "Failed to query job.",
          500,
          { cause },
        );
      });

      if (!job) {
        throw new JobServiceError("job_not_found", "Job not found.", 404);
      }
      return mapJobRow(job);
    },

    async markRunning(jobId) {
      const updated = await repository.markRunning(jobId).catch(() => 0);
      if (updated > 0)
        await notifyStatus(jobId, progressForExecutionPhase("ready"));
    },

    async markSucceeded(jobId, result, leaseToken) {
      assertLeaseWrite(
        await repository.markSucceeded(jobId, result, leaseToken),
        leaseToken,
      );
      await notifyStatus(jobId, 100);
    },
    async markFailed(jobId, errorCode, errorMessage, leaseToken) {
      assertLeaseWrite(
        await repository.markFailed(jobId, errorCode, errorMessage, leaseToken),
        leaseToken,
      );
      await notifyStatus(jobId);
    },
    async markDeadLetter(
      jobId,
      errorCode,
      errorMessage,
      leaseToken,
      partialResult,
    ) {
      assertLeaseWrite(
        await repository.markDeadLetter(
          jobId,
          errorCode,
          errorMessage,
          leaseToken,
          partialResult,
        ),
        leaseToken,
      );
      await notifyStatus(jobId);
    },
    async setProviderJobId(jobId, providerJobId, leaseToken) {
      assertLeaseWrite(
        await repository.setProviderJobId(jobId, providerJobId, leaseToken),
        leaseToken,
      );
    },
    async appendJobPayload(jobId, fields, leaseToken) {
      assertLeaseWrite(
        await repository.appendJobPayload(jobId, fields, leaseToken),
        leaseToken,
      );
    },

    async incrementAttempt(jobId, leaseToken) {
      if (leaseToken) return repository.incrementAttempt(jobId, leaseToken);
      return repository.incrementAttempt(jobId).catch((error: unknown) => {
        console.error(
          "[job-service] increment_job_attempt failed:",
          error instanceof Error ? error.message : error,
        );
        // 累加失败返回安全默认值（与旧行为一致：不阻断任务处理）
        return { attempt_count: 1, max_attempts: 3 };
      });
    },
  };
}
