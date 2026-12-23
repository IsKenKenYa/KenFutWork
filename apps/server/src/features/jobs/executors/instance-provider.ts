import {
  mediaDriverJobFrozenSchema,
  type ProviderInstanceModel,
} from "@kenfutwork/shared";
import type {
  ImageProvider,
  VideoProvider,
} from "../../../generation/types.js";
import {
  type HeaderRenderContext,
  instanceHeadersOption,
} from "../../../providers/instance-headers.js";
import {
  resolveInstanceImageProvider,
  resolveInstanceVideoProvider,
} from "../../../providers/resolve.js";
import type { LocalInstanceService } from "../../local-instance/types.js";
import {
  createMediaDriverImageProvider,
  createMediaDriverVideoProvider,
} from "../../media-drivers/driver-adapter.js";
import type { MediaDriverService } from "../../media-drivers/service.js";
import type { ModelProviderService } from "../../model-providers/model-provider-service.js";
import type { SettingsService } from "../../settings/settings-service.js";

/**
 * BYOK：任务载荷带 provider_instance_id 时，按本地供应商实例实例化协议适配器。
 * 无供应商引用返回 undefined，由消费者明确拒绝提交。
 *
 * 自定义请求头（§4.8）：会话上下文取自 **job 行**的 session_id/thread_id——
 * 必须逐会话取值，否则亲和类头会塌成实例级常量。
 */

type ExecutorCtx = {
  modelProviders?: ModelProviderService;
  mediaDrivers?: MediaDriverService;
  settings?: Pick<SettingsService, "getInstanceSettings">;
  localInstance?: Pick<LocalInstanceService, "serviceActor">;
};

async function resolveComfyUiGovernance(
  protocol: string,
  ctx: ExecutorCtx,
): Promise<{
  comfyuiRequestTimeoutMs?: number;
  comfyuiMaxOutputBytes?: number;
}> {
  if (protocol !== "comfyui" || !ctx.settings || !ctx.localInstance) {
    return {};
  }
  const actor = await ctx.localInstance.serviceActor();
  const current = await ctx.settings.getInstanceSettings(
    actor,
    actor.instanceId,
  );
  return {
    comfyuiRequestTimeoutMs: current.comfyuiRequestTimeoutMs,
    comfyuiMaxOutputBytes: current.comfyuiMaxOutputBytes,
  };
}

async function resolveCredentials(
  instanceId: string,
  ctx: ExecutorCtx,
  modelId?: string,
) {
  if (!ctx.modelProviders) {
    throw new Error(
      `任务携带 provider_instance_id ${instanceId}，但当前进程未装配 modelProviders 缝（fail loud）。`,
    );
  }
  return ctx.modelProviders.resolveCredentialsById(instanceId, modelId);
}

export async function resolveInstanceImageProviderFromPayload(
  instanceId: string | undefined,
  ctx: ExecutorCtx,
  headerContext: HeaderRenderContext = {},
  modelId?: string,
): Promise<
  | {
      provider: ImageProvider;
      configRevision: number;
      modelConfig?: ProviderInstanceModel;
    }
  | undefined
> {
  if (!instanceId) {
    return undefined;
  }
  const credentials = await resolveCredentials(instanceId, ctx, modelId);
  const comfyGovernance = await resolveComfyUiGovernance(
    credentials.protocol,
    ctx,
  );
  const provider = resolveInstanceImageProvider(credentials.protocol, {
    credentials: {
      apiKey: credentials.apiKey,
      ...(credentials.baseUrl ? { baseUrl: credentials.baseUrl } : {}),
      ...instanceHeadersOption(credentials.headers, headerContext),
    },
    ...comfyGovernance,
    models: credentials.models
      .filter((m) => m.capability === "image" || m.capability === "image-edit")
      .map((m) => ({
        id: m.id,
        name: m.name,
        ...(m.extraBody ? { extraBody: m.extraBody } : {}),
        ...(m.execution ? { execution: m.execution } : {}),
      })),
  });
  const modelConfig = credentials.models.find((model) => model.id === modelId);
  return {
    provider,
    configRevision: credentials.configRevision,
    ...(modelConfig ? { modelConfig } : {}),
  };
}

/**
 * 与图片版一致透出实例的 `configRevision`——异步任务 submit 时把修订号落进
 * job payload，poll 执行时比对不一致即拒（跨修订不复活旧任务，S6 老化治理）。
 */
export async function resolveInstanceVideoProviderFromPayload(
  instanceId: string | undefined,
  ctx: ExecutorCtx,
  headerContext: HeaderRenderContext = {},
  modelId?: string,
): Promise<
  | {
      provider: VideoProvider;
      configRevision: number;
      modelConfig?: ProviderInstanceModel;
    }
  | undefined
> {
  if (!instanceId) {
    return undefined;
  }
  const credentials = await resolveCredentials(instanceId, ctx, modelId);
  const comfyGovernance = await resolveComfyUiGovernance(
    credentials.protocol,
    ctx,
  );
  const provider = resolveInstanceVideoProvider(credentials.protocol, {
    credentials: {
      apiKey: credentials.apiKey,
      ...(credentials.baseUrl ? { baseUrl: credentials.baseUrl } : {}),
      ...instanceHeadersOption(credentials.headers, headerContext),
    },
    ...comfyGovernance,
    models: credentials.models
      .filter((m) => m.capability === "video")
      .map((m) => ({
        id: m.id,
        name: m.name,
        ...(m.extraBody ? { extraBody: m.extraBody } : {}),
        ...(m.execution ? { execution: m.execution } : {}),
      })),
  });
  const modelConfig = credentials.models.find((model) => model.id === modelId);
  return {
    provider,
    configRevision: credentials.configRevision,
    ...(modelConfig ? { modelConfig } : {}),
  };
}

export async function resolveMediaDriverImageProviderFromPayload(
  payload: Record<string, unknown>,
  instanceId: string,
  modelId: string,
  ctx: ExecutorCtx,
): Promise<
  | {
      provider: ImageProvider;
      configRevision: number;
      driverVersionId: string;
      modelConfig?: ProviderInstanceModel;
    }
  | undefined
> {
  if (!payload._media_driver) return undefined;
  if (!ctx.mediaDrivers) {
    throw new Error(
      "任务携带 _media_driver，但当前进程未装配 mediaDrivers 缝（fail loud）。",
    );
  }
  const frozen = mediaDriverJobFrozenSchema.parse(payload._media_driver);
  const execCtx = await ctx.mediaDrivers.resolveFrozenExecution({
    instanceId,
    frozen,
    modelId,
  });
  const model = execCtx.version.manifest.models.find((m) => m.id === modelId);
  return {
    provider: createMediaDriverImageProvider(execCtx),
    configRevision: execCtx.version.revision,
    driverVersionId: execCtx.version.id,
    ...(model
      ? {
          modelConfig: {
            id: model.id,
            name: model.name,
            capability: "image" as const,
            ...(model.imageGeneration
              ? { imageGeneration: model.imageGeneration }
              : {}),
          },
        }
      : {}),
  };
}

export async function resolveMediaDriverVideoProviderFromPayload(
  payload: Record<string, unknown>,
  instanceId: string,
  modelId: string,
  ctx: ExecutorCtx,
): Promise<
  | {
      provider: VideoProvider;
      configRevision: number;
      driverVersionId: string;
    }
  | undefined
> {
  if (!payload._media_driver) return undefined;
  if (!ctx.mediaDrivers) {
    throw new Error(
      "任务携带 _media_driver，但当前进程未装配 mediaDrivers 缝（fail loud）。",
    );
  }
  const frozen = mediaDriverJobFrozenSchema.parse(payload._media_driver);
  const execCtx = await ctx.mediaDrivers.resolveFrozenExecution({
    instanceId,
    frozen,
    modelId,
  });
  return {
    provider: createMediaDriverVideoProvider(execCtx),
    configRevision: execCtx.version.revision,
    driverVersionId: execCtx.version.id,
  };
}
