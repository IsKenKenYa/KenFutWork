import { AGENT_GOVERNANCE_LIMITS } from "@kenfutwork/shared";
import { z } from "zod";
import type { PluginDefinition } from "../../kernel/types.js";
import {
  CANVAS_RPC_GRANT_CAPABILITY,
  type CanvasRpcGrantRegistry,
} from "../canvas/rpc-grant.js";
import type {
  LocalActor,
  LocalInstanceService,
} from "../local-instance/types.js";
import type { SettingsService } from "../settings/settings-service.js";
import { MEDIA_PROCESS_CONFIG, MediaProcessError } from "./config.js";
import { registerMediaProcessRoutes } from "./routes.js";
import {
  createMediaProcessService,
  type MediaProcessGovernanceLimits,
  type MediaProcessService,
  type MediaProcessServiceOptions,
} from "./service.js";

export const mediaProcessToolSchema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("capabilities"),
  }),
  z.object({
    action: z.literal("extract_frame"),
    input_path: z.string().trim().min(1, "input_path 不能为空"),
    output_path: z.string().trim().min(1, "output_path 不能为空"),
    mode: z.enum(MEDIA_PROCESS_CONFIG.supportedFrameModes),
    timestamp_seconds: z.number().finite().min(0).optional(),
    overwrite: z.boolean().optional(),
  }),
  z.object({
    action: z.literal("detect_scenes"),
    input_path: z.string().trim().min(1, "input_path 不能为空"),
    output_dir: z.string().trim().min(1, "output_dir 不能为空"),
    threshold: z
      .number()
      .finite()
      .min(MEDIA_PROCESS_CONFIG.minSceneThreshold)
      .max(MEDIA_PROCESS_CONFIG.maxSceneThreshold)
      .optional(),
    max_scenes: z
      .number()
      .int()
      .min(1)
      .max(AGENT_GOVERNANCE_LIMITS.mediaProcessMaxFrames.max)
      .optional(),
    overwrite: z.boolean().optional(),
  }),
  z.object({
    action: z.literal("clip"),
    clips: z
      .array(
        z.object({
          input_path: z.string().trim().min(1, "clip.input_path 不能为空"),
          start_seconds: z.number().finite().min(0).optional(),
          end_seconds: z.number().finite().positive().optional(),
          duration_seconds: z
            .number()
            .finite()
            .min(MEDIA_PROCESS_CONFIG.minClipDurationSeconds)
            .optional(),
        }),
      )
      .min(1)
      .max(AGENT_GOVERNANCE_LIMITS.mediaProcessMaxClips.max),
    output_path: z.string().trim().min(1, "output_path 不能为空"),
    reencode: z.boolean().optional(),
    overwrite: z.boolean().optional(),
  }),
  z.object({
    action: z.literal("extract_audio"),
    input_path: z.string().trim().min(1, "input_path 不能为空"),
    output_path: z.string().trim().min(1, "output_path 不能为空"),
    format: z.enum(MEDIA_PROCESS_CONFIG.supportedAudioFormats).optional(),
    overwrite: z.boolean().optional(),
  }),
]);

export interface MediaProcessPluginOptions {
  withRoutes?: boolean | undefined;
  serviceOptions?: MediaProcessServiceOptions | undefined;
}

async function executeMediaProcessTool(
  service: MediaProcessService,
  args: Record<string, unknown>,
  execCtx: {
    actor?: LocalActor | undefined;
    scopeHandle?:
      | import("../execution/scope-service.js").ExecutionScopeHandle
      | undefined;
    signal?: AbortSignal | undefined;
  },
  governance?: {
    getSettings?: () =>
      | Pick<SettingsService, "getInstanceSettings">
      | undefined;
    getLocalInstance?: () =>
      | Pick<LocalInstanceService, "serviceActor">
      | undefined;
  },
) {
  const parsed = mediaProcessToolSchema.parse(args);
  if (parsed.action === "capabilities") {
    return service.getCapabilities(execCtx.signal);
  }
  if (!execCtx.scopeHandle) {
    throw new MediaProcessError(
      "scope_unavailable",
      "media_process 工具必须绑定有效的 Task 执行作用域（scopeHandle）。",
      403,
    );
  }
  const authority = {
    kind: "scope" as const,
    scopeHandle: execCtx.scopeHandle,
  };
  let limits: MediaProcessGovernanceLimits | undefined;
  const settings = governance?.getSettings?.();
  if (settings) {
    const actor =
      execCtx.actor ?? (await governance?.getLocalInstance?.()?.serviceActor());
    if (actor) {
      const current = await settings.getInstanceSettings(
        actor,
        actor.instanceId,
      );
      limits = {
        timeoutMs: current.mediaProcessTimeoutMs,
        maxFrames: current.mediaProcessMaxFrames,
        maxClips: current.mediaProcessMaxClips,
      };
    }
  }

  switch (parsed.action) {
    case "extract_frame":
      return service.extractFrame(
        authority,
        {
          inputPath: parsed.input_path,
          outputPath: parsed.output_path,
          mode: parsed.mode,
          timestampSeconds: parsed.timestamp_seconds,
          overwrite: parsed.overwrite,
          ...(limits ? { limits } : {}),
        },
        execCtx.signal,
      );
    case "detect_scenes":
      return service.detectScenes(
        authority,
        {
          inputPath: parsed.input_path,
          outputDir: parsed.output_dir,
          threshold: parsed.threshold,
          maxScenes: parsed.max_scenes,
          overwrite: parsed.overwrite,
          ...(limits ? { limits } : {}),
        },
        execCtx.signal,
      );
    case "clip":
      return service.trimAndConcatClips(
        authority,
        {
          clips: parsed.clips.map((clip) => ({
            inputPath: clip.input_path,
            startSeconds: clip.start_seconds,
            endSeconds: clip.end_seconds,
            durationSeconds: clip.duration_seconds,
          })),
          outputPath: parsed.output_path,
          reencode: parsed.reencode,
          overwrite: parsed.overwrite,
          ...(limits ? { limits } : {}),
        },
        execCtx.signal,
      );
    case "extract_audio":
      return service.extractAudioTrack(
        authority,
        {
          inputPath: parsed.input_path,
          outputPath: parsed.output_path,
          format: parsed.format,
          overwrite: parsed.overwrite,
          ...(limits ? { limits } : {}),
        },
        execCtx.signal,
      );
  }
}

/**
 * 本地音视频处理插件（基于系统 FFmpeg，可选能力，缺失时显式报错）：
 * 注册 `media_process` Agent 工具与 `/api/media-process/*` HTTP 路由。
 */
export function createMediaProcessPlugin(
  options: MediaProcessPluginOptions = {},
): PluginDefinition {
  let sharedService: MediaProcessService | null = null;
  const getService = () => {
    sharedService ??= createMediaProcessService(options.serviceOptions);
    return sharedService;
  };

  return {
    name: "media-process",
    inject:
      options.withRoutes === false
        ? ["tools"]
        : [
            "localAccess",
            "localInstance",
            "projects",
            "executionScopes",
            "tools",
          ],
    apply(ctx) {
      const service = getService();
      ctx.get("tools").register({
        name: "media_process",
        description:
          "使用系统安装的 FFmpeg 在授权目录内执行本地视频/音频处理：探测能力（capabilities）、视频抽帧（extract_frame）、镜头转场检测与关键帧提取（detect_scenes）、视频裁剪拼接（clip）及音轨分离（extract_audio）。",
        scope: "shared",
        exposure: "deferred",
        access: "execute",
        zodSchema: mediaProcessToolSchema,
        parameters: z.toJSONSchema(mediaProcessToolSchema),
        execute: (args, execCtx) =>
          executeMediaProcessTool(service, args, execCtx, {
            getSettings: () => ctx.tryGet("settings"),
            getLocalInstance: () => ctx.tryGet("localInstance"),
          }),
      });
    },
    mounted(ctx) {
      if (options.withRoutes === false) return;
      const settings = ctx.tryGet("settings");
      const rpcGrantRegistry = ctx
        .tryGet("capabilities")
        ?.get<CanvasRpcGrantRegistry>(CANVAS_RPC_GRANT_CAPABILITY, "default");
      void registerMediaProcessRoutes(ctx.app, {
        localAccess: ctx.get("localAccess"),
        localInstance: ctx.get("localInstance"),
        projects: ctx.get("projects"),
        executionScopes: ctx.get("executionScopes"),
        ...(rpcGrantRegistry ? { rpcGrantRegistry } : {}),
        ...(settings ? { settings } : {}),
        mediaProcess: getService(),
      });
    },
  };
}
