import { join } from "node:path";
import {
  mediaProcessAudioSegmentSchema,
  mediaProcessCapabilitiesResponseSchema,
  mediaProcessClipRequestSchema,
  mediaProcessClipResponseSchema,
  mediaProcessClipSegmentSchema,
  mediaProcessDetectScenesRequestSchema,
  mediaProcessDetectScenesResponseSchema,
  mediaProcessExtractAudioRequestSchema,
  mediaProcessExtractAudioResponseSchema,
  mediaProcessExtractFrameRequestSchema,
  mediaProcessExtractFrameResponseSchema,
} from "@kenfutwork/shared";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { describeZodIssues, isZodError } from "../../http/zod-error.js";
import {
  CANVAS_RPC_GRANT_HEADER,
  type CanvasRpcGrant,
  CanvasRpcGrantError,
  type CanvasRpcGrantRegistry,
} from "../canvas/rpc-grant.js";
import {
  ExecutionScopeError,
  type ExecutionScopes,
} from "../execution/scope-service.js";
import type { LocalAccessVerifier } from "../local-access/types.js";
import { LocalInstanceError } from "../local-instance/service.js";
import type {
  LocalActor,
  LocalInstanceService,
} from "../local-instance/types.js";
import {
  type ProjectService,
  ProjectServiceError,
} from "../projects/project-service.js";
import { resolveProjectWorkDirectory } from "../projects/work-dir.js";
import type { SettingsService } from "../settings/settings-service.js";
import { MediaProcessError } from "./config.js";
import type { MediaPathAuthority } from "./runner.js";
import type {
  MediaProcessGovernanceLimits,
  MediaProcessService,
} from "./service.js";

export {
  mediaProcessAudioSegmentSchema,
  mediaProcessCapabilitiesResponseSchema,
  mediaProcessClipRequestSchema,
  mediaProcessClipResponseSchema,
  mediaProcessClipSegmentSchema,
  mediaProcessDetectScenesRequestSchema,
  mediaProcessDetectScenesResponseSchema,
  mediaProcessExtractAudioRequestSchema,
  mediaProcessExtractAudioResponseSchema,
  mediaProcessExtractFrameRequestSchema,
  mediaProcessExtractFrameResponseSchema,
};

export interface MediaProcessRouteDeps {
  localAccess: LocalAccessVerifier;
  localInstance: Pick<LocalInstanceService, "resolve">;
  projects: Pick<ProjectService, "getProject">;
  executionScopes?: Pick<ExecutionScopes, "openTask"> | undefined;
  rpcGrantRegistry?: Pick<CanvasRpcGrantRegistry, "verify"> | undefined;
  settings?: Pick<SettingsService, "getInstanceSettings"> | undefined;
  mediaProcess: MediaProcessService;
}

async function resolveRouteLimits(
  deps: MediaProcessRouteDeps,
  actor: LocalActor,
): Promise<MediaProcessGovernanceLimits | undefined> {
  if (!deps.settings) return undefined;
  const current = await deps.settings.getInstanceSettings(
    actor,
    actor.instanceId,
  );
  return {
    timeoutMs: current.mediaProcessTimeoutMs,
    maxFrames: current.mediaProcessMaxFrames,
    maxClips: current.mediaProcessMaxClips,
  };
}

function sendUnauthorized(reply: FastifyReply) {
  return reply.code(401).send({
    error: {
      code: "unauthorized",
      message: "缺少或无效的本机接入凭据。",
    },
  });
}

function sendMediaProcessError(error: unknown, reply: FastifyReply) {
  if (
    error instanceof MediaProcessError ||
    error instanceof ExecutionScopeError ||
    error instanceof CanvasRpcGrantError ||
    error instanceof ProjectServiceError ||
    error instanceof LocalInstanceError
  ) {
    return reply.code(error.statusCode).send({
      error: {
        code: error.code,
        message: error.message,
      },
    });
  }
  if (isZodError(error)) {
    return reply.code(400).send({
      error: {
        code: "invalid_input",
        message: describeZodIssues(error.issues),
      },
    });
  }
  return reply.code(500).send({
    error: {
      code: "application_error",
      message: "媒体处理服务发生内部错误。",
    },
  });
}

async function resolveHttpAuthority(
  deps: MediaProcessRouteDeps,
  actor: LocalActor,
  scope: { taskId?: string | undefined; projectId?: string | undefined },
): Promise<MediaPathAuthority> {
  if (scope.taskId) {
    if (!deps.executionScopes) {
      throw new MediaProcessError(
        "scope_unavailable",
        "Task 执行作用域服务当前不可用。",
        503,
      );
    }
    const scopeHandle = await deps.executionScopes.openTask(
      actor,
      scope.taskId,
    );
    return { kind: "scope", scopeHandle };
  }
  if (scope.projectId) {
    const [project, instance] = await Promise.all([
      deps.projects.getProject(actor, scope.projectId),
      deps.localInstance.resolve(actor),
    ]);
    const rootDir = await resolveProjectWorkDirectory({
      instanceId: instance.instanceId,
      projectId: project.id,
      sandboxRoot: join(instance.dataDir, "sandbox"),
      workDir: project.work_dir,
    });
    return { kind: "root", rootDir };
  }
  throw new MediaProcessError(
    "invalid_input",
    "必须提供 taskId 或 projectId 以确定授权工作目录。",
    400,
  );
}

async function resolveMediaProcessAuthority(
  deps: MediaProcessRouteDeps,
  request: FastifyRequest,
  actor: LocalActor,
  scope: { taskId?: string | undefined; projectId?: string | undefined },
): Promise<{ authority: MediaPathAuthority; grant?: CanvasRpcGrant }> {
  const rawGrant = request.headers[CANVAS_RPC_GRANT_HEADER];
  const grantId =
    typeof rawGrant === "string" && rawGrant.trim()
      ? rawGrant.trim()
      : Array.isArray(rawGrant) && rawGrant[0]?.trim()
        ? rawGrant[0].trim()
        : undefined;
  if (grantId) {
    if (!deps.rpcGrantRegistry) {
      throw new MediaProcessError(
        "scope_unavailable",
        "节点工具执行授权校验服务未启用。",
        403,
      );
    }
    const grant = await deps.rpcGrantRegistry.verify(grantId, actor.instanceId);
    if (scope.taskId && scope.taskId !== grant.taskId) {
      throw new MediaProcessError(
        "scope_unavailable",
        "请求的任务作用域与原运行授权不一致。",
        403,
      );
    }
    return {
      authority: { kind: "scope", scopeHandle: grant.scopeHandle },
      grant,
    };
  }
  return { authority: await resolveHttpAuthority(deps, actor, scope) };
}

async function runWithMediaSignal<T>(
  request: FastifyRequest,
  reply: FastifyReply,
  grant: CanvasRpcGrant | undefined,
  run: (signal: AbortSignal) => Promise<T>,
): Promise<T> {
  return withRequestAbortSignal(request, reply, async (requestSignal) => {
    const combinedSignal = grant
      ? AbortSignal.any([requestSignal, grant.signal])
      : requestSignal;
    await grant?.assertActive();
    return run(combinedSignal);
  });
}

export async function withRequestAbortSignal<T>(
  request: FastifyRequest,
  reply: FastifyReply,
  run: (signal: AbortSignal) => Promise<T>,
): Promise<T> {
  const controller = new AbortController();
  const onAborted = () => controller.abort();
  const onReplyClose = () => {
    if (!reply.raw.writableFinished) {
      controller.abort();
    }
  };
  request.raw.once("aborted", onAborted);
  reply.raw.once("close", onReplyClose);
  try {
    return await run(controller.signal);
  } finally {
    request.raw.off("aborted", onAborted);
    reply.raw.off("close", onReplyClose);
  }
}

/** 注册本地媒体处理（FFmpeg）HTTP 路由。 */
export async function registerMediaProcessRoutes(
  app: FastifyInstance,
  deps: MediaProcessRouteDeps,
): Promise<void> {
  app.get("/api/media-process/capabilities", async (request, reply) => {
    try {
      const actor = await deps.localAccess.authenticate(request);
      if (!actor) return sendUnauthorized(reply);
      const capabilities = await withRequestAbortSignal(
        request,
        reply,
        (signal) => deps.mediaProcess.getCapabilities(signal),
      );
      return reply
        .code(200)
        .send(mediaProcessCapabilitiesResponseSchema.parse(capabilities));
    } catch (error) {
      return sendMediaProcessError(error, reply);
    }
  });

  app.post("/api/media-process/extract-frame", async (request, reply) => {
    try {
      const actor = await deps.localAccess.authenticate(request);
      if (!actor) return sendUnauthorized(reply);
      const payload = mediaProcessExtractFrameRequestSchema.parse(request.body);
      const [{ authority, grant }, limits] = await Promise.all([
        resolveMediaProcessAuthority(deps, request, actor, payload),
        resolveRouteLimits(deps, actor),
      ]);
      const result = await runWithMediaSignal(request, reply, grant, (signal) =>
        deps.mediaProcess.extractFrame(
          authority,
          {
            inputPath: payload.inputPath,
            outputPath: payload.outputPath,
            mode: payload.mode,
            timestampSeconds: payload.timestampSeconds,
            overwrite: payload.overwrite,
            ...(limits ? { limits } : {}),
          },
          signal,
        ),
      );
      return reply
        .code(200)
        .send(mediaProcessExtractFrameResponseSchema.parse(result));
    } catch (error) {
      return sendMediaProcessError(error, reply);
    }
  });

  app.post("/api/media-process/scene-detect", async (request, reply) => {
    try {
      const actor = await deps.localAccess.authenticate(request);
      if (!actor) return sendUnauthorized(reply);
      const payload = mediaProcessDetectScenesRequestSchema.parse(request.body);
      const [{ authority, grant }, limits] = await Promise.all([
        resolveMediaProcessAuthority(deps, request, actor, payload),
        resolveRouteLimits(deps, actor),
      ]);
      const result = await runWithMediaSignal(request, reply, grant, (signal) =>
        deps.mediaProcess.detectScenes(
          authority,
          {
            inputPath: payload.inputPath,
            outputDir: payload.outputDir,
            threshold: payload.threshold,
            maxScenes: payload.maxScenes,
            overwrite: payload.overwrite,
            ...(limits ? { limits } : {}),
          },
          signal,
        ),
      );
      return reply
        .code(200)
        .send(mediaProcessDetectScenesResponseSchema.parse(result));
    } catch (error) {
      return sendMediaProcessError(error, reply);
    }
  });

  app.post("/api/media-process/clip", async (request, reply) => {
    try {
      const actor = await deps.localAccess.authenticate(request);
      if (!actor) return sendUnauthorized(reply);
      const payload = mediaProcessClipRequestSchema.parse(request.body);
      const [{ authority, grant }, limits] = await Promise.all([
        resolveMediaProcessAuthority(deps, request, actor, payload),
        resolveRouteLimits(deps, actor),
      ]);
      const result = await runWithMediaSignal(request, reply, grant, (signal) =>
        deps.mediaProcess.trimAndConcatClips(
          authority,
          {
            clips: payload.clips,
            ...(payload.audioSegments
              ? { audioSegments: payload.audioSegments }
              : {}),
            ...(payload.aspectRatio
              ? { aspectRatio: payload.aspectRatio }
              : {}),
            outputPath: payload.outputPath,
            reencode: payload.reencode,
            overwrite: payload.overwrite,
            ...(limits ? { limits } : {}),
          },
          signal,
        ),
      );
      return reply.code(200).send(mediaProcessClipResponseSchema.parse(result));
    } catch (error) {
      return sendMediaProcessError(error, reply);
    }
  });

  app.post("/api/media-process/extract-audio", async (request, reply) => {
    try {
      const actor = await deps.localAccess.authenticate(request);
      if (!actor) return sendUnauthorized(reply);
      const payload = mediaProcessExtractAudioRequestSchema.parse(request.body);
      const [{ authority, grant }, limits] = await Promise.all([
        resolveMediaProcessAuthority(deps, request, actor, payload),
        resolveRouteLimits(deps, actor),
      ]);
      const result = await runWithMediaSignal(request, reply, grant, (signal) =>
        deps.mediaProcess.extractAudioTrack(
          authority,
          {
            inputPath: payload.inputPath,
            outputPath: payload.outputPath,
            format: payload.format,
            overwrite: payload.overwrite,
            ...(limits ? { limits } : {}),
          },
          signal,
        ),
      );
      return reply
        .code(200)
        .send(mediaProcessExtractAudioResponseSchema.parse(result));
    } catch (error) {
      return sendMediaProcessError(error, reply);
    }
  });
}
