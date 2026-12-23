import {
  harnessProviderListResponseSchema,
  registeredHarnessProviderSummarySchema,
} from "@kenfutwork/shared";
import type { FastifyInstance } from "fastify";
import type { RegisteredHarnessProvider } from "../agent/provider-contract.js";
import type { LocalAccessService } from "../features/local-access/types.js";

/**
 * 已注册 Harness 驱动清单：设置页据此渲染选择器。
 * 只返回只读摘要；provider 对象、凭据与执行实现不进入 HTTP 响应。
 */
export function registerHarnessProviderRoutes(
  app: FastifyInstance,
  deps: {
    localAccess: Pick<LocalAccessService, "authenticate">;
    list: () => readonly RegisteredHarnessProvider[];
  },
) {
  app.get("/api/instance/harness-providers", async (request, reply) => {
    const actor = await deps.localAccess.authenticate(request);
    if (!actor)
      return reply.code(401).send({
        error: { code: "unauthenticated", message: "请重新建立本机连接。" },
      });
    return harnessProviderListResponseSchema.parse({
      providers: deps.list().map((provider) =>
        registeredHarnessProviderSummarySchema.parse({
          id: provider.id,
          displayName: provider.displayName,
          capabilities: provider.capabilities,
        }),
      ),
    });
  });
}
