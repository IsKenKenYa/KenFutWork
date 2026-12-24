import { z } from "zod";
import { createOpenMausBotLocalDrivers } from "../../agent/harness/drivers/local-agent-registry.js";
import {
  AGENT_HARNESS_PROVIDER_CAPABILITY,
  type RegisteredHarnessProvider,
} from "../../agent/provider-contract.js";
import { registerGroupChatRoutes } from "../../http/group-chats.js";
import type { PluginDefinition } from "../../kernel/types.js";
import { createGroupChatService } from "./group-chat-service.js";

const dispatchMemberSchema = z
  .object({
    agentRef: z.string().trim().min(1).max(160),
    prompt: z.string().trim().min(1).max(16_000),
    teamTaskId: z.string().uuid().optional(),
  })
  .strict();

/**
 * 本机多 Agent 插件：
 * 1) 把吸收自 OpenMausBot Apache-2.0 `server/drivers/` 的全部本机 CLI 驱动
 *    统一挂载到 `AGENT_HARNESS_PROVIDER_CAPABILITY`，并接入 `settings` 的双认证模式
 *    偏好（原生登录 / 宿主供应商注入）与 `modelProviders` 凭据解析；
 * 2) 注册群聊与会话级 Agent 归属 HTTP 路由，复用 `code_ui_sessions` 与 `agent-teams`；
 * 3) 注册 `dispatch_group_member` 动态工具，供群聊管理员显式指派成员 Agent 执行任务。
 */
export function createLocalAgentsPlugin(): PluginDefinition {
  let sharedGroupService: ReturnType<typeof createGroupChatService> | null =
    null;
  return {
    name: "local-agents",
    inject: [
      "capabilities",
      "localAccess",
      "localInstance",
      "persistence",
      "settings",
      "modelProviders",
      "tools",
    ],
    apply(ctx) {
      const groupService = createGroupChatService({
        persistence: ctx.get("persistence"),
      });
      sharedGroupService = groupService;
      const drivers = createOpenMausBotLocalDrivers({
        readPreference: async (instanceId, driverId) => {
          const settings = await ctx
            .get("settings")
            .getInstanceSettings(
              { instanceId, accessClientId: null },
              instanceId,
            );
          return settings.cliDriverPreferences?.[driverId];
        },
        readHostProvider: async (instanceId, providerInstanceId) => {
          const credentials = await ctx
            .get("modelProviders")
            .resolveCredentials(
              { instanceId, accessClientId: null },
              providerInstanceId,
            )
            .catch(() => null);
          if (!credentials) return undefined;
          const firstModel =
            credentials.models.find(
              (entry) => entry.capability === "chat" && entry.enabled !== false,
            )?.id ?? credentials.models[0]?.id;
          return {
            apiKey: credentials.apiKey,
            protocol: credentials.protocol,
            ...(credentials.baseUrl ? { baseUrl: credentials.baseUrl } : {}),
            ...(firstModel ? { model: firstModel } : {}),
          };
        },
        readCacheTtlMs: async (instanceId) => {
          const settings = await ctx
            .get("settings")
            .getInstanceSettings(
              { instanceId, accessClientId: null },
              instanceId,
            );
          return settings.cliDriverProbeCacheTtlMs;
        },
      });
      for (const driver of drivers) {
        ctx.effect(() =>
          ctx
            .get("capabilities")
            .register<RegisteredHarnessProvider>(
              AGENT_HARNESS_PROVIDER_CAPABILITY,
              { id: driver.id, value: driver },
            ),
        );
      }

      // 群聊管理员显式指派成员工具：仅在真实群聊根任务且调用者具备可信执行作用域时可见。
      ctx.effect(() =>
        ctx.get("tools").registerDynamic({
          id: "local-agents:dispatch-group-member",
          scope: "shared",
          resolve(run) {
            if (!run.scopeHandle) return null;
            return {
              name: "dispatch_group_member",
              scope: "shared",
              access: "write",
              description:
                "Dispatch a task to a specific member agent in the current group chat by agentRef. Optionally attach teamTaskId from the shared team board.",
              parameters: z.toJSONSchema(dispatchMemberSchema),
              zodSchema: dispatchMemberSchema,
              async execute(raw, context) {
                const input = dispatchMemberSchema.parse(raw);
                const handle = context.scopeHandle;
                const actor = context.actor;
                if (!handle || !actor) {
                  throw new Error("群聊成员分派工具需要可信 Task 执行作用域。");
                }
                const rootTaskId = handle.describe().taskId;
                const conversation = await groupService.getConversation(
                  actor,
                  rootTaskId,
                );
                if (conversation?.conversationKind !== "group") {
                  throw new Error("当前会话不是多 Agent 群聊。");
                }
                const member = conversation.groupMembers.find(
                  (item) => item.agentRef === input.agentRef,
                );
                if (!member) {
                  throw new Error(
                    `目标成员 ${input.agentRef} 不在当前群聊成员列表中。`,
                  );
                }
                const outcome = await groupService.recordAndResolveGroupMessage(
                  actor,
                  rootTaskId,
                  {
                    content: input.prompt,
                    mentions: [member.agentRef],
                  },
                );
                const agentRuns = ctx.tryGet("agentRuns");
                let runId: string | undefined;
                if (agentRuns) {
                  const created = agentRuns.createRun(
                    {
                      sessionId: rootTaskId,
                      conversationId: rootTaskId,
                      taskId: rootTaskId,
                      projectId: conversation.projectId,
                      prompt: input.prompt,
                      preset: "code",
                      agentRef: member.agentRef,
                    },
                    {
                      actor,
                      scopeHandle: handle,
                      harnessId: member.agentRef,
                      delegationDepth: 1,
                      sender: {
                        agentRef: member.agentRef,
                        displayName: member.displayName,
                        iconKind: member.iconKind,
                      },
                    },
                  );
                  runId = created.runId;
                }
                return {
                  dispatched: true,
                  messageId: outcome.id,
                  sendId: outcome.sendId,
                  ...(runId ? { runId } : {}),
                  target: member,
                  ...(input.teamTaskId ? { teamTaskId: input.teamTaskId } : {}),
                };
              },
            };
          },
        }),
      );
    },
    mounted(ctx) {
      const service =
        sharedGroupService ??
        createGroupChatService({
          persistence: ctx.get("persistence"),
        });
      void registerGroupChatRoutes(ctx.app, {
        localAccess: ctx.get("localAccess"),
        service,
        stopConversation: async (conversationId) => {
          const agentRuns = ctx.tryGet("agentRuns");
          if (!agentRuns) return;
          await agentRuns.cancelRunsForConversation(conversationId);
        },
        dispatchTargets: async ({
          actor,
          conversationId,
          targets,
          content,
        }) => {
          const agentRuns = ctx.tryGet("agentRuns");
          const executionScopes = ctx.tryGet("executionScopes");
          if (!agentRuns || !executionScopes) return [];
          const conversation = await service.getConversation(
            actor,
            conversationId,
          );
          if (!conversation) return [];
          const settings = await ctx
            .get("settings")
            .getInstanceSettings(actor, actor.instanceId);
          const limit = settings.groupChatMaxActiveMembers;
          const scopeHandle = await executionScopes
            .openTask(actor, conversationId)
            .catch(() => null);
          const runIds: string[] = [];
          for (const targetRef of targets.slice(0, limit)) {
            const member = conversation.groupMembers.find(
              (item) => item.agentRef === targetRef,
            );
            const created = agentRuns.createRun(
              {
                sessionId: conversationId,
                conversationId,
                taskId: conversationId,
                projectId: conversation.projectId,
                prompt: content,
                preset: "code",
                agentRef: targetRef,
              },
              {
                actor,
                ...(scopeHandle ? { scopeHandle } : {}),
                harnessId: targetRef,
                ...(member
                  ? {
                      sender: {
                        agentRef: member.agentRef,
                        displayName: member.displayName,
                        iconKind: member.iconKind,
                      },
                    }
                  : {}),
              },
            );
            runIds.push(created.runId);
          }
          return runIds;
        },
      });
    },
  };
}
