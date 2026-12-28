import {
  harnessProviderListResponseSchema,
  registeredHarnessProviderSummarySchema,
} from "@kenfutwork/shared";
import type { FastifyInstance } from "fastify";
import { clearCliProbeCache } from "../agent/harness/cli-detection.js";
import type { RegisteredHarnessProvider } from "../agent/provider-contract.js";
import type { LocalAccessService } from "../features/local-access/types.js";

/**
 * 已注册 Harness 驱动与本机可用 Agent 清单：
 * 主输入框选择器、群聊成员选择与设置页驱动列表均消费此端点。
 * 单个驱动探测失败仅记录日志并跳过，不阻断内置引擎与其他驱动。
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
    const refresh = (request.query as { refresh?: unknown } | undefined)
      ?.refresh;
    if (refresh === "1" || refresh === "true") {
      clearCliProbeCache();
    }
    const providerGroups = await Promise.all(
      deps.list().map(async (provider) => {
        if (provider.listAgents) {
          let agents: Awaited<
            ReturnType<NonNullable<RegisteredHarnessProvider["listAgents"]>>
          >;
          try {
            agents = await provider.listAgents({
              instanceId: actor.instanceId,
            });
          } catch (error) {
            request.log.warn(
              {
                providerId: provider.id,
                err: error instanceof Error ? error.message : String(error),
              },
              "探测外部 Harness 驱动失败，已跳过该来源。",
            );
            return [];
          }
          return agents.map((agent) =>
            registeredHarnessProviderSummarySchema.parse({
              id: agent.agentRef,
              agentRef: agent.agentRef,
              providerId: agent.providerId,
              displayName: agent.displayName,
              capabilities: agent.capabilities,
              iconKind: agent.iconKind,
              ...(agent.authMode ? { authMode: agent.authMode } : {}),
              ...(agent.authModes ? { authModes: [...agent.authModes] } : {}),
              available: agent.available,
              ...(agent.unavailableReason
                ? { unavailableReason: agent.unavailableReason }
                : {}),
              ...(agent.version ? { version: agent.version } : {}),
              ...(agent.binaryPath ? { binaryPath: agent.binaryPath } : {}),
              ...(agent.signedIn === undefined
                ? {}
                : { signedIn: agent.signedIn }),
              ...(agent.supportsDirectInvocation === undefined
                ? {}
                : {
                    supportsDirectInvocation: agent.supportsDirectInvocation,
                  }),
            }),
          );
        }
        return [
          registeredHarnessProviderSummarySchema.parse({
            id: provider.id,
            agentRef: provider.id,
            providerId: provider.id,
            displayName: provider.displayName,
            capabilities: provider.capabilities,
            iconKind:
              provider.iconKind ??
              (provider.id === "first-party"
                ? "first-party"
                : provider.id === "pi-rpc"
                  ? "pi"
                  : "generic"),
            ...(provider.authModes
              ? { authModes: [...provider.authModes] }
              : {}),
            available: true,
          }),
        ];
      }),
    );
    const providers = providerGroups.flat();
    return harnessProviderListResponseSchema.parse({ providers });
  });
}
