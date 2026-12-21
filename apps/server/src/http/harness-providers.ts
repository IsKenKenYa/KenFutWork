import {
  harnessProviderListResponseSchema,
  registeredHarnessProviderSummarySchema,
} from "@kenfutwork/shared";
import type { FastifyInstance } from "fastify";
import type {
  HarnessAgentDescriptor,
  RegisteredHarnessProvider,
} from "../agent/provider-contract.js";
import type { LocalAccessService } from "../features/local-access/types.js";
import type { LocalActor } from "../features/local-instance/types.js";

/**
 * 已注册 Harness 驱动清单：设置页与 composer 选择器据此渲染。
 * 只返回只读摘要；provider 对象、凭据与执行实现不进入 HTTP 响应。
 * 带 `listAgents` 的驱动按 `驱动id:智能体id` 展开为多个可切换智能体。
 */
export function registerHarnessProviderRoutes(
  app: FastifyInstance,
  deps: {
    localAccess: Pick<LocalAccessService, "authenticate">;
    list: (
      actor: LocalActor,
    ) =>
      | readonly RegisteredHarnessProvider[]
      | Promise<readonly RegisteredHarnessProvider[]>;
  },
) {
  app.get("/api/instance/harness-providers", async (request, reply) => {
    const actor = await deps.localAccess.authenticate(request);
    if (!actor)
      return reply.code(401).send({
        error: { code: "unauthenticated", message: "请重新建立本机连接。" },
      });
    const providers = await deps.list(actor);
    const summaries: Array<{
      id: string;
      displayName: string;
      capabilities: RegisteredHarnessProvider["capabilities"];
    }> = [];
    for (const provider of providers) {
      if (!provider.listAgents) {
        summaries.push({
          id: provider.id,
          displayName: provider.displayName,
          capabilities: provider.capabilities,
        });
        continue;
      }
      let agents: readonly HarnessAgentDescriptor[] = [];
      try {
        agents = await provider.listAgents({ instanceId: actor.instanceId });
      } catch (error) {
        request.log.warn(
          { err: error instanceof Error ? error.message : error },
          `[harness] 读取 ${provider.id} 的智能体列表失败`,
        );
      }
      for (const agent of agents) {
        summaries.push({
          id: `${provider.id}:${agent.id}`,
          displayName: `${provider.displayName} · ${agent.displayName}`.slice(
            0,
            100,
          ),
          capabilities: provider.capabilities,
        });
      }
    }
    return harnessProviderListResponseSchema.parse({
      providers: summaries.map((provider) =>
        registeredHarnessProviderSummarySchema.parse(provider),
      ),
    });
  });
}
