import { type ModelInfo, modelListResponseSchema } from "@kenfutwork/shared";
import type { FastifyInstance } from "fastify";

import type { LocalAccessVerifier } from "../features/local-access/types.js";
import {
  type ModelCatalogService,
  toInstanceSpecifier,
} from "../features/model-providers/model-catalog-service.js";

export async function registerModelRoutes(
  app: FastifyInstance,
  options: {
    localAccess: LocalAccessVerifier;
    modelCatalog: ModelCatalogService;
  },
) {
  app.get("/api/models", async (request, reply) => {
    const actor = await options.localAccess.authenticate(request);
    if (!actor)
      return reply.code(401).send({
        error: { code: "unauthorized", message: "本机连接凭据缺失或无效。" },
      });
    const entries = await options.modelCatalog.listCatalog(actor);
    const models: ModelInfo[] = entries
      .filter((entry) => entry.capability === "chat")
      .map((entry) => {
        const vision = entry.model.vision ?? entry.hints?.imageInput;
        const contextWindow =
          entry.model.contextWindow ?? entry.hints?.contextWindow;
        const maxOutputTokens =
          entry.model.maxOutputTokens ?? entry.hints?.maxOutputTokens;
        const reasoningEfforts = entry.model.reasoningEfforts;
        return {
          id: toInstanceSpecifier(entry),
          name: entry.name,
          provider: entry.provider.instanceId,
          providerName: entry.provider.name,
          ...(vision ? { vision: true } : {}),
          ...(contextWindow ? { contextWindow } : {}),
          ...(maxOutputTokens ? { maxOutputTokens } : {}),
          ...(reasoningEfforts ? { reasoningEfforts } : {}),
        };
      });

    return reply.code(200).send(modelListResponseSchema.parse({ models }));
  });
}
