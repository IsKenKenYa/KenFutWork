// BYOK — Video model list from the user's provider instances（2026-09-18 起内置
// 目录/遗留 env 注册退役，模型清单来自用户实例目录；specifier = <instanceId>:<model>）。

import { mediaDriverTargets } from "@kenfutwork/shared";
import type { FastifyInstance } from "fastify";
import type { LocalAccessVerifier } from "../features/local-access/types.js";
import type { MediaDriverService } from "../features/media-drivers/service.js";
import type { ModelCatalogService } from "../features/model-providers/model-catalog-service.js";
import { toInstanceSpecifier } from "../features/model-providers/model-catalog-service.js";

export async function registerVideoModelRoutes(
  app: FastifyInstance,
  options: {
    localAccess: LocalAccessVerifier;
    modelCatalog: ModelCatalogService;
    mediaDrivers?: Pick<MediaDriverService, "listEnabled">;
  },
) {
  app.get("/api/video-models", async (request, reply) => {
    const user = await options.localAccess.authenticate(request);
    if (!user) {
      return reply.code(401).send({
        error: {
          code: "unauthorized",
          message: "Missing or invalid bearer token.",
        },
      });
    }

    const entries = (await options.modelCatalog.listCatalog(user)).filter(
      (entry) => entry.capability === "video",
    );

    const providerModels = entries.map((entry) => ({
      id: toInstanceSpecifier(entry),
      source: "provider" as const,
      providerInstanceId: entry.provider.instanceId,
      modelId: entry.id,
      videoGeneration: entry.model.videoGeneration,
      displayName: entry.name,
      description: `${entry.name}（实例：${entry.provider.name}）`,
      iconUrl: undefined,
      provider: entry.provider.name,
      // 平台池（scope=system）的计费在生成路径按套餐结算；自带实例不进注解表
      accessible: true,
      creditCost: 0,
      minTier: "free" as const,
      capabilities: {
        textToVideo: true,
        imageToVideo:
          entry.model.videoGeneration?.referenceImages === undefined
            ? undefined
            : entry.model.videoGeneration.referenceImages > 0,
        audio: entry.model.videoGeneration?.audio,
      },
      pricing: undefined,
    }));

    const driverModels = options.mediaDrivers
      ? (await options.mediaDrivers.listEnabled(user))
          .filter((driver) => driver.enabled)
          .flatMap((driver) =>
            driver.currentVersion.manifest.models
              .filter((model) => model.capability === "video")
              .flatMap((model) =>
                mediaDriverTargets(driver, model.id).map((target) => ({
                  ...target,
                  source: "driver" as const,
                  mediaDriverId: driver.id,
                  modelId: model.id,
                  ...(model.videoGeneration
                    ? { videoGeneration: model.videoGeneration }
                    : {}),
                  parameters: model.parameters,
                  displayName: model.name,
                  description: `${model.name}（媒体驱动：${driver.currentVersion.manifest.name}）`,
                  iconUrl: undefined,
                  accessible: true,
                  creditCost: 0,
                  minTier: "free" as const,
                  capabilities: {
                    textToVideo: true,
                    imageToVideo:
                      model.videoGeneration?.referenceImages === undefined
                        ? undefined
                        : model.videoGeneration.referenceImages > 0,
                    audio: model.videoGeneration?.audio,
                  },
                  pricing: undefined,
                })),
              ),
          )
      : [];

    return reply
      .code(200)
      .send({ models: [...providerModels, ...driverModels] });
  });
}
