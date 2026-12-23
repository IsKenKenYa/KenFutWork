import { randomUUID } from "node:crypto";
import {
  applicationErrorResponseSchema,
  type BackgroundJob,
  type GenerateImageRequest,
  type GenerateVideoRequest,
  generateImageRequestSchema,
  generateVideoRequestSchema,
  generationSubmissionSchema,
  hasImageGenerationInput,
} from "@kenfutwork/shared";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import {
  CANVAS_RPC_GRANT_HEADER,
  type CanvasRpcGrant,
  CanvasRpcGrantError,
  type CanvasRpcGrantRegistry,
} from "../features/canvas/rpc-grant.js";
import { ExecutionScopeError } from "../features/execution/scope-service.js";
import type { JobService } from "../features/jobs/job-service.js";
import { JobServiceError } from "../features/jobs/job-service.js";
import type { LocalAccessVerifier } from "../features/local-access/types.js";
import { LocalInstanceMaintenanceError } from "../features/local-instance/service.js";
import type {
  LocalActor,
  LocalInstanceService,
} from "../features/local-instance/types.js";
import { MediaDriverRegistryError } from "../features/media-drivers/errors.js";
import { MediaDriverFileError } from "../features/media-drivers/preview.js";
import type { MediaDriverService } from "../features/media-drivers/service.js";
import type { ModelProviderService } from "../features/model-providers/model-provider-service.js";
import { resolveInstanceImageProvider } from "../providers/resolve.js";

type GenerateOptions = {
  localAccess: LocalAccessVerifier;
  jobService?: JobService;
  modelProviders?: ModelProviderService;
  mediaDrivers?: MediaDriverService;
  localInstance: LocalInstanceService;
  rpcGrantRegistry?: Pick<CanvasRpcGrantRegistry, "verify"> | undefined;
};
type MediaRequest = GenerateImageRequest | GenerateVideoRequest;
const PARAM_NAMES: Readonly<Record<string, string>> = {
  count: "count",
  aspectRatio: "aspect_ratio",
  quality: "quality",
  width: "width",
  height: "height",
  outputFormat: "output_format",
  inputImages: "input_images",
  maskUrl: "mask_url",
  maskFormat: "mask_format",
  inputVideo: "input_video",
  enableAudio: "enable_audio",
  resolution: "resolution",
  duration: "duration",
  generatorId: "generator_id",
  placement: "placement",
};

function jobPayload(payload: MediaRequest): Record<string, unknown> {
  const result: Record<string, unknown> = {
    prompt: payload.prompt,
    model: payload.model,
    ...(payload.providerInstanceId
      ? { provider_instance_id: payload.providerInstanceId }
      : {}),
  };
  for (const [name, value] of Object.entries(payload)) {
    const key = PARAM_NAMES[name];
    if (key && value !== undefined) result[key] = value;
  }
  return result;
}

function sendError(
  reply: FastifyReply,
  status: number,
  code: string,
  message: string,
) {
  return reply
    .code(status)
    .send(applicationErrorResponseSchema.parse({ error: { code, message } }));
}

async function acceptGeneration(
  actor: LocalActor,
  payload: MediaRequest,
  kind: "image" | "video",
  options: GenerateOptions & {
    jobService: JobService;
    modelProviders: ModelProviderService;
  },
  grant?: CanvasRpcGrant,
  requestOrigin?: string,
) {
  const release = options.localInstance.beginAdmission();
  try {
    await options.localInstance.resolve(actor);
    if (!payload.providerInstanceId && !payload.mediaDriverId)
      throw new JobServiceError(
        "job_create_failed",
        "请先选择供应商和模型。",
        400,
      );
    const requestId = payload.requestId ?? randomUUID();
    const rawPayload = jobPayload(payload);

    if (payload.mediaDriverId) {
      if (!options.mediaDrivers) {
        throw new JobServiceError(
          "job_create_failed",
          "媒体驱动服务未启用，无法提交驱动生成任务。",
          503,
        );
      }
      const prepared = await options.mediaDrivers.prepareJobSubmission(actor, {
        driverId: payload.mediaDriverId,
        modelId: payload.model,
        capability: kind,
        ...(payload.providerInstanceId
          ? { providerInstanceId: payload.providerInstanceId }
          : {}),
        ...(payload.driverParameters
          ? { parameters: payload.driverParameters }
          : {}),
      });
      rawPayload._media_driver = prepared.frozen;
      const effectiveSessionId = grant ? grant.taskId : payload.sessionId;
      const input = {
        ...(grant
          ? {
              ...(grant.runId ? { runId: grant.runId } : {}),
              expectedScopeGeneration: grant.expectedScopeGeneration,
              expectedBranchGeneration: grant.expectedBranchGeneration,
            }
          : { interactiveRequest: true as const }),
        requestId,
        ...(requestOrigin ? { requestOrigin } : {}),
        ...(payload.projectId ? { projectId: payload.projectId } : {}),
        ...(payload.canvasId ? { canvasId: payload.canvasId } : {}),
        ...(effectiveSessionId ? { sessionId: effectiveSessionId } : {}),
        ...(payload.threadId ? { threadId: payload.threadId } : {}),
        jobType:
          kind === "image"
            ? ("image_generation" as const)
            : ("video_generation" as const),
        payload: rawPayload,
      };
      let jobs: BackgroundJob[];
      if (kind === "image") {
        const imageRequest = payload as GenerateImageRequest;
        const maxOutputs = prepared.model.imageGeneration?.maxOutputs ?? 1;
        const limit =
          prepared.model.execution === "async" && maxOutputs > 1
            ? maxOutputs
            : 1;
        const counts = Array.from(
          { length: Math.ceil(imageRequest.count / limit) },
          (_, index) => Math.min(limit, imageRequest.count - index * limit),
        );
        jobs = await options.jobService.createJobs(actor, input, counts, () => {
          if (
            !hasImageGenerationInput(
              imageRequest.prompt,
              imageRequest.inputImages,
              prepared.model.imageGeneration,
            )
          )
            throw new JobServiceError(
              "job_create_failed",
              "请输入提示词；无需提示词的模型请添加参考图。",
              400,
            );
        });
      } else {
        jobs = [await options.jobService.createJob(actor, input)];
      }
      return generationSubmissionSchema.parse({
        request_id: requestId,
        jobs: jobs.map((job) => ({ job_id: job.id, status: job.status })),
      });
    }

    const credentials = await options.modelProviders.resolveCredentials(
      actor,
      payload.providerInstanceId!,
      payload.model,
    );
    const effectiveSessionId = grant ? grant.taskId : payload.sessionId;
    const input = {
      ...(grant
        ? {
            ...(grant.runId ? { runId: grant.runId } : {}),
            expectedScopeGeneration: grant.expectedScopeGeneration,
            expectedBranchGeneration: grant.expectedBranchGeneration,
          }
        : { interactiveRequest: true as const }),
      requestId,
      ...(requestOrigin ? { requestOrigin } : {}),
      ...(payload.projectId ? { projectId: payload.projectId } : {}),
      ...(payload.canvasId ? { canvasId: payload.canvasId } : {}),
      ...(effectiveSessionId ? { sessionId: effectiveSessionId } : {}),
      ...(payload.threadId ? { threadId: payload.threadId } : {}),
      jobType:
        kind === "image"
          ? ("image_generation" as const)
          : ("video_generation" as const),
      payload: rawPayload,
    };
    let jobs: BackgroundJob[];
    if (kind === "image") {
      const imageRequest = payload as GenerateImageRequest;
      const model = credentials.models.find(
        (candidate) => candidate.id === payload.model,
      );
      const provider = resolveInstanceImageProvider(credentials.protocol, {
        credentials: {
          apiKey: credentials.apiKey,
          ...(credentials.baseUrl ? { baseUrl: credentials.baseUrl } : {}),
        },
        models: [{ id: payload.model, name: model?.name ?? payload.model }],
      });
      const nativeBatch =
        provider.generateMany ||
        (provider.supportsAsyncBatch &&
          provider.startAsync &&
          provider.pollAsync);
      const limit = nativeBatch ? (model?.imageGeneration?.maxOutputs ?? 1) : 1;
      const counts = Array.from(
        { length: Math.ceil(imageRequest.count / limit) },
        (_, index) => Math.min(limit, imageRequest.count - index * limit),
      );
      jobs = await options.jobService.createJobs(actor, input, counts, () => {
        if (
          !hasImageGenerationInput(
            imageRequest.prompt,
            imageRequest.inputImages,
            model?.imageGeneration,
          )
        )
          throw new JobServiceError(
            "job_create_failed",
            "请输入提示词；无需提示词的模型请添加参考图。",
            400,
          );
      });
    } else jobs = [await options.jobService.createJob(actor, input)];
    return generationSubmissionSchema.parse({
      request_id: requestId,
      jobs: jobs.map((job) => ({ job_id: job.id, status: job.status })),
    });
  } finally {
    release();
  }
}

function createGenerateHandler(
  kind: "image" | "video",
  options: GenerateOptions,
) {
  return async (request: FastifyRequest, reply: FastifyReply) => {
    const actor = await options.localAccess.authenticate(request);
    if (!actor)
      return sendError(reply, 401, "unauthorized", "本机接入凭据缺失或无效。");
    const parsed = (
      kind === "image" ? generateImageRequestSchema : generateVideoRequestSchema
    ).safeParse(request.body);
    if (!parsed.success)
      return sendError(
        reply,
        400,
        "invalid_request",
        "生成参数无效，请检查模型与输入素材。",
      );
    if (!options.jobService || !options.modelProviders)
      return sendError(
        reply,
        503,
        "service_unavailable",
        "生成服务未配置，请检查实例设置。",
      );
    if (!parsed.data.providerInstanceId && !parsed.data.mediaDriverId)
      return sendError(
        reply,
        400,
        "invalid_request",
        "请先在供应商设置中添加并选择模型。",
      );
    const rawGrant = request.headers[CANVAS_RPC_GRANT_HEADER];
    const grantId =
      typeof rawGrant === "string" && rawGrant.trim()
        ? rawGrant.trim()
        : Array.isArray(rawGrant) && rawGrant[0]?.trim()
          ? rawGrant[0].trim()
          : undefined;
    let grant: CanvasRpcGrant | undefined;
    if (grantId) {
      if (!options.rpcGrantRegistry) {
        return sendError(
          reply,
          403,
          "rpc_grant_unavailable",
          "节点工具执行授权校验服务未启用。",
        );
      }
      try {
        grant = await options.rpcGrantRegistry.verify(
          grantId,
          actor.instanceId,
        );
      } catch (error) {
        if (
          error instanceof CanvasRpcGrantError ||
          error instanceof ExecutionScopeError
        ) {
          return sendError(reply, error.statusCode, error.code, error.message);
        }
        throw error;
      }
      if (parsed.data.sessionId && parsed.data.sessionId !== grant.taskId) {
        return sendError(
          reply,
          403,
          "rpc_grant_forbidden",
          "请求的会话或任务作用域与节点工具授权不一致。",
        );
      }
    }
    const hostHeader = request.headers.host;
    const requestOrigin =
      typeof hostHeader === "string" && hostHeader.trim()
        ? `${request.protocol}://${hostHeader.trim()}`
        : undefined;
    try {
      return reply.code(202).send(
        await acceptGeneration(
          actor,
          parsed.data,
          kind,
          {
            ...options,
            jobService: options.jobService,
            modelProviders: options.modelProviders,
          },
          grant,
          requestOrigin,
        ),
      );
    } catch (error) {
      if (error instanceof LocalInstanceMaintenanceError)
        return sendError(reply, 503, error.code, error.message);
      if (
        error instanceof MediaDriverRegistryError ||
        error instanceof MediaDriverFileError
      )
        return sendError(reply, error.statusCode, error.code, error.message);
      if (error instanceof JobServiceError)
        return sendError(reply, error.statusCode, error.code, error.message);
      return sendError(
        reply,
        502,
        "generation_failed",
        "生成任务受理失败，请稍后重试。",
      );
    }
  };
}

export async function registerGenerateRoutes(
  app: FastifyInstance,
  options: GenerateOptions,
) {
  app.post(
    "/api/agent/generate-image",
    createGenerateHandler("image", options),
  );
  app.post(
    "/api/agent/generate-video",
    createGenerateHandler("video", options),
  );
}
