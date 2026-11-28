import {
  harnessStorageMetricsQuerySchema,
  harnessStorageMetricsResponseSchema,
} from "@kenfutwork/shared";
import type { FastifyInstance } from "fastify";
import type { createHarnessStorageMetrics } from "../agent/persistence/storage-metrics.js";
import type { LocalAccessService } from "../features/local-access/types.js";
import type { SettingsService } from "../features/settings/settings-service.js";

export function registerHarnessStorageMetricsRoutes(
  app: FastifyInstance,
  deps: {
    metrics: ReturnType<typeof createHarnessStorageMetrics>;
    localAccess: Pick<LocalAccessService, "authenticate">;
    settings: Pick<SettingsService, "getInstanceSettings">;
  },
) {
  app.get("/api/instance/harness-storage-metrics", async (request, reply) => {
    const actor = await deps.localAccess.authenticate(request);
    if (!actor)
      return reply.code(401).send({
        error: { code: "unauthenticated", message: "请重新建立本机连接。" },
      });
    const parsed = harnessStorageMetricsQuerySchema.safeParse(request.query);
    if (!parsed.success)
      return reply.code(400).send({
        error: { code: "invalid_request", message: "Task 引用无效。" },
      });
    const result = await deps.metrics.instance(actor.instanceId);
    const rootTaskId = parsed.data.rootTaskId;
    if (!rootTaskId) return harnessStorageMetricsResponseSchema.parse(result);
    const settings = await deps.settings.getInstanceSettings(
      actor,
      actor.instanceId,
    );
    const task = await deps.metrics.task(
      actor.instanceId,
      rootTaskId,
      settings.harnessSessionWarnBytes,
    );
    if (!task)
      return reply
        .code(404)
        .send({ error: { code: "not_found", message: "Task 已不可用。" } });
    return harnessStorageMetricsResponseSchema.parse({ ...result, task });
  });
}
