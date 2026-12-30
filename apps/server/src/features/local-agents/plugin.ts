import {
  LOCAL_AGENTS_PLUGIN_BUNDLE_NAME,
  localAgentChatApis,
} from "@kenfutwork/shared";
import { z } from "zod";
import { createOpenMausBotLocalDrivers } from "../../agent/harness/drivers/local-agent-registry.js";
import {
  AGENT_HARNESS_PROVIDER_CAPABILITY,
  type RegisteredHarnessProvider,
} from "../../agent/provider-contract.js";
import { registerGroupChatRoutes } from "../../http/group-chats.js";
import type { PluginDefinition } from "../../kernel/types.js";
import {
  normalizeProviderBaseUrl,
  providerModelTarget,
} from "../../providers/base-url.js";
import { createAgentTeamRepository } from "../agent-teams/repository.js";
import { usesAgentModel } from "../code-ui/input-intents.js";
import { createStreamingEventFlusher } from "../code-ui/stream-flush.js";
import { DEFAULT_DISCOVER_BASE_URLS } from "../model-providers/discover-models.js";
import type { ResolvedInstanceCredentials } from "../model-providers/model-provider-service.js";
import {
  PLUGIN_STATE_LIFECYCLE_CAPABILITY,
  type PluginStateChangedEvent,
  type PluginStateRevokingEvent,
} from "../plugins/state-lifecycle.js";
import { createGroupChatService } from "./group-chat-service.js";

const dispatchMemberSchema = z
  .object({
    agentRef: z.string().trim().min(1).max(160),
    prompt: z.string().trim().min(1).max(16_000),
    teamTaskId: z.string().uuid().optional(),
    /** 缺省 false：等待目标成员执行完毕并返回产出汇总；true 时在后台异步执行。 */
    background: z.boolean().optional(),
  })
  .strict();

const MAX_MEMBER_REPLY_CHARS = 16_000;

interface MemberRunOutcome {
  status: "completed" | "failed" | "canceled";
  reply: string;
  toolsUsed: string[];
  error?: string;
}

async function consumeGroupMemberRun(input: {
  agentRuns: {
    streamRun(
      runId: string,
    ): AsyncIterable<import("@kenfutwork/shared").StreamEvent>;
    cancelRun(runId: string): unknown;
  };
  runId: string;
  signal?: AbortSignal | undefined;
}): Promise<MemberRunOutcome> {
  if (input.signal?.aborted) {
    input.agentRuns.cancelRun(input.runId);
    return { status: "canceled", reply: "", toolsUsed: [] };
  }
  const onAbort = () => {
    input.agentRuns.cancelRun(input.runId);
  };
  input.signal?.addEventListener("abort", onAbort, { once: true });
  let reply = "";
  const toolsUsed = new Set<string>();
  let status: MemberRunOutcome["status"] = "completed";
  let error: string | undefined;
  try {
    for await (const event of input.agentRuns.streamRun(input.runId)) {
      if (event.type === "message.delta") {
        if (reply.length < MAX_MEMBER_REPLY_CHARS) {
          reply += event.delta.slice(0, MAX_MEMBER_REPLY_CHARS - reply.length);
        }
      } else if (event.type === "tool.started") {
        toolsUsed.add(event.toolName);
      } else if (event.type === "run.failed") {
        status = "failed";
        error = event.error.message;
      } else if (event.type === "run.canceled") {
        status = "canceled";
      } else if (event.type === "run.completed") {
        status = "completed";
      }
    }
  } catch (err) {
    status = input.signal?.aborted ? "canceled" : "failed";
    error = err instanceof Error ? err.message : String(err);
  } finally {
    input.signal?.removeEventListener("abort", onAbort);
  }
  return {
    status,
    reply: reply.trim(),
    toolsUsed: [...toolsUsed],
    ...(error ? { error } : {}),
  };
}

/** 按群聊维度控制成员运行并发槽位，超上限时排队等待而非静默丢弃目标。 */
class GroupConcurrencyLimiter {
  private readonly active = new Map<string, number>();
  private readonly waiters = new Map<string, Array<() => void>>();

  async run<T>(
    groupId: string,
    limit: number,
    work: () => Promise<T>,
  ): Promise<T> {
    const max = Math.max(1, limit);
    while ((this.active.get(groupId) ?? 0) >= max) {
      await new Promise<void>((resolve) => {
        const list = this.waiters.get(groupId) ?? [];
        list.push(resolve);
        this.waiters.set(groupId, list);
      });
    }
    this.active.set(groupId, (this.active.get(groupId) ?? 0) + 1);
    try {
      return await work();
    } finally {
      const nextCount = (this.active.get(groupId) ?? 1) - 1;
      if (nextCount <= 0) {
        this.active.delete(groupId);
      } else {
        this.active.set(groupId, nextCount);
      }
      const nextWaiter = this.waiters.get(groupId)?.shift();
      if (this.waiters.get(groupId)?.length === 0) {
        this.waiters.delete(groupId);
      }
      nextWaiter?.();
    }
  }
}

function buildGroupRoleInstructions(input: {
  member: import("@kenfutwork/shared").GroupMember;
  members: readonly import("@kenfutwork/shared").GroupMember[];
  recentGroupHistory?: string | undefined;
}): string {
  const roster = input.members
    .map(
      (item) =>
        `- ${item.displayName} (${item.agentRef}${item.role === "admin" ? ", 管理员" : ""})`,
    )
    .join("\n");
  const sections = [
    `你是当前多智能体群聊的成员「${input.member.displayName}」（${input.member.agentRef}，角色：${input.member.role === "admin" ? "管理员" : "成员"}）。`,
    `群聊成员列表：\n${roster}`,
    input.member.role === "admin"
      ? "你可以统筹任务并通过 dispatch_group_member 将子任务派发给指定成员，同时可使用 team_task_* / team_message_* 共享任务板与消息板协同。"
      : "请专注完成分派给你的任务，并可使用 team_task_* / team_message_* 与其他成员同步进度与结果。",
  ];
  if (input.recentGroupHistory?.trim()) {
    sections.push(`## 群聊近期记录\n${input.recentGroupHistory.trim()}`);
  }
  return sections.join("\n\n");
}

async function resolveHostModelForMember(
  ctx: {
    tryGet: <K extends keyof import("../../kernel/types.js").ServiceMap>(
      key: K,
    ) => import("../../kernel/types.js").ServiceMap[K] | undefined;
  },
  actor: import("../local-instance/types.js").LocalActor,
  conversationId: string,
  agentRef: string,
): Promise<{
  model?: string;
  modelInvocation?: import("../../providers/types.js").ModelInvocationSnapshot;
}> {
  if (usesAgentModel(agentRef)) return {};
  const codeUi = ctx.tryGet("codeUi");
  if (codeUi?.resolveGroupMemberModel) {
    try {
      const resolved = await codeUi.resolveGroupMemberModel(
        actor,
        conversationId,
      );
      if (resolved.model) return resolved;
    } catch {
      /* 回退到实例目录默认模型 */
    }
  }
  const settingsService = ctx.tryGet("settings");
  const catalogService = ctx.tryGet("modelCatalog");
  const providerService = ctx.tryGet("modelProviders");
  if (settingsService) {
    const settings = await settingsService
      .getInstanceSettings(actor, actor.instanceId)
      .catch(() => null);
    if (settings?.defaultModel) {
      return { model: settings.defaultModel };
    }
  }
  if (catalogService && providerService) {
    const catalog = await catalogService.listCatalog(actor).catch(() => []);
    const firstChat = catalog.find(
      (entry) => entry.capability === "chat" && entry.model.enabled !== false,
    );
    if (firstChat) {
      return {
        model: `${firstChat.provider.instanceId}:${firstChat.id}`,
      };
    }
  }
  return {};
}

export function localAgentHostProvider(
  driverId: string,
  credentials: Pick<
    ResolvedInstanceCredentials,
    | "apiKey"
    | "protocol"
    | "baseUrl"
    | "compat"
    | "models"
    | "useResponsesApi"
    | "headers"
  >,
  model?: string,
) {
  const selected = credentials.models.find(
    (entry) =>
      entry.capability === "chat" &&
      entry.enabled !== false &&
      (!model || entry.id === model),
  );
  if (!selected) return undefined;
  // 指定模型时凭据服务已解析接口。未指定时，按首个可用对话模型读取对应地址。
  const target = model
    ? credentials
    : providerModelTarget(credentials, selected);
  if (target.protocol !== credentials.protocol && !target.baseUrl)
    return undefined;
  const api =
    target.protocol === "openai-compatible"
      ? target.useResponsesApi
        ? "responses"
        : "completions"
      : target.protocol === "anthropic"
        ? "anthropic"
        : undefined;
  const hasHeaders = Object.keys(credentials.headers ?? {}).length > 0;
  if (!api || !localAgentChatApis(driverId, hasHeaders).includes(api))
    return undefined;
  const baseUrl =
    target.baseUrl ??
    normalizeProviderBaseUrl(
      target.protocol,
      DEFAULT_DISCOVER_BASE_URLS[target.protocol],
    );
  return {
    apiKey: credentials.apiKey,
    protocol: target.protocol,
    model: selected.id,
    ...(credentials.headers ? { headers: credentials.headers } : {}),
    ...(baseUrl ? { baseUrl } : {}),
    ...(target.useResponsesApi ? { useResponsesApi: true } : {}),
  };
}

function touchesLocalAgentsBundle(
  event: Pick<PluginStateChangedEvent, "previous" | "current">,
): boolean {
  return (
    event.previous?.name === LOCAL_AGENTS_PLUGIN_BUNDLE_NAME ||
    event.current?.name === LOCAL_AGENTS_PLUGIN_BUNDLE_NAME
  );
}

/**
 * 本机多 Agent 插件：
 * 1) 把吸收自 OpenMausBot Apache-2.0 `server/drivers/` 的全部本机 CLI 驱动
 *    统一挂载到 `AGENT_HARNESS_PROVIDER_CAPABILITY`，并接入 `settings` 的双认证模式
 *    偏好（原生登录 / 宿主供应商注入）与 `modelProviders` 凭据解析；
 * 2) 受 `kenfutwork-local-agents` 安装/启用态动态门控：停用或卸载后撤销驱动与派发工具，
 *    仅保留对话历史供只读查看，禁止继续发起外部 Agent 或群聊对话；
 * 3) 注册群聊与会话级 Agent 归属 HTTP 路由，复用 `code_ui_sessions` 与 `agent-teams`；
 * 4) 注册 `dispatch_group_member` 动态工具，供群聊管理员显式指派成员 Agent 执行任务。
 */
export function createLocalAgentsPlugin(): PluginDefinition {
  let sharedGroupService: ReturnType<typeof createGroupChatService> | null =
    null;
  let ensureBundleEnabled: () => Promise<boolean> = async () => true;
  const groupLimiter = new GroupConcurrencyLimiter();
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
        sandboxRoot: ctx.env?.sandboxRoot,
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
        readHostProvider: async (
          instanceId,
          providerInstanceId,
          driverId,
          model,
        ) => {
          const credentials = await ctx
            .get("modelProviders")
            .resolveCredentials(
              { instanceId, accessClientId: null },
              providerInstanceId,
              model,
            )
            .catch(() => null);
          if (!credentials) return undefined;
          return localAgentHostProvider(driverId, credentials, model);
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

      const activeDisposers: Array<() => void> = [];
      let registeredActive = false;
      let pluginActive = false;
      let activationEpoch = 0;
      let initialized = false;
      let inflightInit: Promise<boolean> | null = null;

      const registerRuntimeContributions = () => {
        if (registeredActive) return;
        registeredActive = true;
        for (const driver of drivers) {
          activeDisposers.push(
            ctx
              .get("capabilities")
              .register<RegisteredHarnessProvider>(
                AGENT_HARNESS_PROVIDER_CAPABILITY,
                { id: driver.id, value: driver },
              ),
          );
        }
        // 群聊管理员显式指派成员工具：仅对主会话（delegationDepth === 0）可见，防止成员间递归派发。
        activeDisposers.push(
          ctx.get("tools").registerDynamic({
            id: "local-agents:dispatch-group-member",
            scope: "shared",
            resolve(run) {
              if (
                !run.scopeHandle ||
                !pluginActive ||
                (run.delegationDepth ?? 0) > 0 ||
                run.scopeHandle.role !== "main"
              )
                return null;
              return {
                name: "dispatch_group_member",
                scope: "shared",
                access: "write",
                description:
                  "Dispatch a task to a specific member agent in the current group chat by agentRef. Optionally attach teamTaskId from the shared team board.",
                parameters: z.toJSONSchema(dispatchMemberSchema),
                zodSchema: dispatchMemberSchema,
                async execute(raw, context) {
                  if (!pluginActive) {
                    throw new Error(
                      "智能体团队插件未安装或已停用，仅保留历史记录，无法继续对话。",
                    );
                  }
                  const input = dispatchMemberSchema.parse(raw);
                  const handle = context.scopeHandle;
                  const actor = context.actor;
                  if (!handle || !actor) {
                    throw new Error(
                      "群聊成员分派工具需要可信 Task 执行作用域。",
                    );
                  }
                  const currentDepth = context.delegationDepth ?? 0;
                  if (currentDepth > 0 || handle.role !== "main") {
                    throw new Error(
                      "仅群聊主会话管理员可以调用成员分派工具，禁止子成员递归派发。",
                    );
                  }
                  context.signal?.throwIfAborted();
                  const rootTaskId = handle.describe().taskId;
                  const conversation = await groupService.getConversation(
                    actor,
                    rootTaskId,
                  );
                  if (conversation?.conversationKind !== "group") {
                    throw new Error("当前会话不是多 Agent 群聊。");
                  }
                  if (
                    conversation.groupAdminAgentRef &&
                    handle.agentId !== "main" &&
                    handle.agentId !== conversation.groupAdminAgentRef
                  ) {
                    throw new Error("当前调用方不是该群聊的管理员。");
                  }
                  const member = conversation.groupMembers.find(
                    (item) => item.agentRef === input.agentRef,
                  );
                  if (!member) {
                    throw new Error(
                      `目标成员 ${input.agentRef} 不在当前群聊成员列表中。`,
                    );
                  }
                  const outcome =
                    await groupService.recordAndResolveGroupMessage(
                      actor,
                      rootTaskId,
                      {
                        content: input.prompt,
                        mentions: [member.agentRef],
                      },
                    );
                  context.signal?.throwIfAborted();
                  const agentRuns = ctx.tryGet("agentRuns");
                  const ws = ctx.tryGet("ws");
                  const teamRepo = createAgentTeamRepository(
                    ctx.get("persistence"),
                  );
                  const settings = await ctx
                    .get("settings")
                    .getInstanceSettings(actor, actor.instanceId);
                  const limit = settings.groupChatMaxActiveMembers;
                  const flushIntervalMs = settings.agentStreamFlushIntervalMs;
                  // 派生非 main 的 worker 作用域：避免与主会话前景租约（foreground_busy）冲突，
                  // 同时将成员的共享任务板/消息板身份绑定为真实 member.agentRef。
                  const memberScope =
                    typeof handle.derive === "function"
                      ? handle.derive("worker", member.agentRef)
                      : handle;
                  const publishEvent = (
                    event: import("@kenfutwork/shared").StreamEvent,
                  ) => {
                    ws?.connectionManager.pushToInstance(
                      actor.instanceId,
                      event,
                    );
                  };
                  const memberSender = {
                    agentRef: member.agentRef,
                    displayName: member.displayName,
                    iconKind: member.iconKind,
                  };
                  let runId: string | undefined;
                  let outcomeSummary: MemberRunOutcome | undefined;
                  if (agentRuns) {
                    const codeUi = ctx.tryGet("codeUi");
                    const recentGroupHistory =
                      (await codeUi
                        ?.readGroupChatHistory(actor, rootTaskId)
                        .catch(() => "")) ?? "";
                    const hostModel = await resolveHostModelForMember(
                      ctx,
                      actor,
                      rootTaskId,
                      member.agentRef,
                    );
                    let targetTurnId: string | null = null;
                    let ordinal = 0;
                    const flusher = createStreamingEventFlusher({
                      flushIntervalMs,
                      sink: async (event) => {
                        if (!targetTurnId || !codeUi?.recordGroupChatRunEvent)
                          return;
                        await codeUi.recordGroupChatRunEvent(
                          actor,
                          rootTaskId,
                          targetTurnId,
                          event,
                          ++ordinal,
                        );
                      },
                    });
                    const created = agentRuns.createRun(
                      {
                        sessionId: rootTaskId,
                        conversationId: rootTaskId,
                        taskId: rootTaskId,
                        projectId: conversation.projectId,
                        prompt: input.prompt,
                        preset: "code",
                        agentRef: member.agentRef,
                        ...(hostModel.model ? { model: hostModel.model } : {}),
                      },
                      {
                        actor,
                        scopeHandle: memberScope,
                        threadId: `${rootTaskId}:member:${member.agentRef}`,
                        harnessId: member.agentRef,
                        delegationDepth: currentDepth + 1,
                        workContext: { preset: "code" },
                        ...(hostModel.model ? { model: hostModel.model } : {}),
                        ...(hostModel.modelInvocation
                          ? { modelInvocation: hostModel.modelInvocation }
                          : {}),
                        eventSink: async (event) => {
                          const enriched: import("@kenfutwork/shared").StreamEvent =
                            event.type === "message.delta" ||
                            event.type === "thinking.delta" ||
                            event.type === "tool.started" ||
                            event.type === "tool.completed"
                              ? { ...event, sender: memberSender }
                              : event;
                          publishEvent(enriched);
                          await flusher
                            .handle(enriched)
                            .catch((err: unknown) => {
                              console.warn(
                                `[local-agents] 群聊派发成员事件持久化失败（${member.agentRef}）：`,
                                err instanceof Error
                                  ? err.message
                                  : String(err),
                              );
                            });
                        },
                        roleInstructions: buildGroupRoleInstructions({
                          member,
                          members: conversation.groupMembers,
                          ...(recentGroupHistory ? { recentGroupHistory } : {}),
                        }),
                        sender: memberSender,
                      },
                    );
                    runId = created.runId;
                    targetTurnId =
                      (await codeUi
                        ?.attachGroupChatRun?.(actor, rootTaskId, {
                          runId: created.runId,
                          sender: memberSender,
                        })
                        .catch(() => null)) ?? null;
                    if (input.background) {
                      void groupLimiter
                        .run(rootTaskId, limit, () =>
                          consumeGroupMemberRun({
                            agentRuns,
                            runId: created.runId,
                          }),
                        )
                        .then(async (summary) => {
                          await flusher.flush().catch(() => {});
                          // 墓碑保护：成员运行期间群聊已被删除时丢弃迟到消息，防止复活数据。
                          const stillAlive = await groupService.getConversation(
                            actor,
                            rootTaskId,
                          );
                          if (!stillAlive) return;
                          const body =
                            summary.reply ||
                            summary.error ||
                            `成员任务已结束（${summary.status}）。`;
                          await teamRepo
                            .insertMessage(
                              {
                                instanceId: actor.instanceId,
                                rootTaskId,
                              },
                              {
                                fromAgentId: member.agentRef,
                                toAgentId: null,
                                kind:
                                  summary.status === "completed"
                                    ? "result"
                                    : "error",
                                body: body.slice(0, 8_000),
                              },
                            )
                            .catch(() => {});
                        })
                        .catch(async (err: unknown) => {
                          const message =
                            err instanceof Error ? err.message : String(err);
                          console.warn(
                            `[local-agents] 群聊成员后台任务异常（${member.agentRef}）：`,
                            message,
                          );
                          await flusher
                            .handle({
                              type: "run.failed",
                              runId: created.runId,
                              timestamp: new Date().toISOString(),
                              error: { code: "run_failed", message },
                            })
                            .catch(() => {});
                          await flusher.flush().catch(() => {});
                        });
                    } else {
                      try {
                        outcomeSummary = await groupLimiter.run(
                          rootTaskId,
                          limit,
                          () =>
                            consumeGroupMemberRun({
                              agentRuns,
                              runId: created.runId,
                              signal: context.signal,
                            }),
                        );
                      } finally {
                        await flusher.flush().catch(() => {});
                      }
                    }
                  }
                  return {
                    dispatched: true,
                    background: Boolean(input.background),
                    messageId: outcome.id,
                    sendId: outcome.sendId,
                    ...(runId ? { runId } : {}),
                    ...(outcomeSummary
                      ? {
                          status: outcomeSummary.status,
                          reply: outcomeSummary.reply,
                          toolsUsed: outcomeSummary.toolsUsed,
                          ...(outcomeSummary.error
                            ? { error: outcomeSummary.error }
                            : {}),
                        }
                      : {}),
                    target: member,
                    ...(input.teamTaskId
                      ? { teamTaskId: input.teamTaskId }
                      : {}),
                  };
                },
              };
            },
          }),
        );
      };

      const unregisterRuntimeContributions = () => {
        if (!registeredActive && activeDisposers.length === 0) return;
        registeredActive = false;
        for (const dispose of activeDisposers.splice(0)) {
          dispose();
        }
      };

      const setPluginActive = (next: boolean) => {
        pluginActive = next;
        if (next) registerRuntimeContributions();
        else unregisterRuntimeContributions();
      };

      const pluginsService = ctx.tryGet("plugins");
      const refreshPluginActive = async (): Promise<boolean> => {
        if (!pluginsService) {
          initialized = true;
          setPluginActive(true);
          return true;
        }
        if (inflightInit) return inflightInit;
        const startEpoch = activationEpoch;
        const task = pluginsService
          .readPackageInventory()
          .then((inventory) => {
            const active = inventory.installed.some(
              (entry) =>
                entry.record.name === LOCAL_AGENTS_PLUGIN_BUNDLE_NAME &&
                entry.record.enabled !== false,
            );
            if (activationEpoch === startEpoch) {
              initialized = true;
              setPluginActive(active);
            }
            return pluginActive;
          })
          .catch(() => {
            if (activationEpoch === startEpoch) {
              initialized = true;
              setPluginActive(false);
            }
            return pluginActive;
          })
          .finally(() => {
            if (inflightInit === task) inflightInit = null;
          });
        inflightInit = task;
        return task;
      };

      ensureBundleEnabled = async () => {
        if (!pluginsService) return true;
        if (initialized) return pluginActive;
        return refreshPluginActive();
      };

      ctx.effect(() => () => {
        unregisterRuntimeContributions();
      });

      if (!pluginsService) {
        initialized = true;
        setPluginActive(true);
        return;
      }

      ctx.effect(() =>
        ctx.get("capabilities").register(PLUGIN_STATE_LIFECYCLE_CAPABILITY, {
          id: "local-agents:plugin-state",
          value: {
            onStateRevoking(event: PluginStateRevokingEvent) {
              if (!touchesLocalAgentsBundle(event)) return;
              activationEpoch += 1;
              initialized = true;
              setPluginActive(false);
            },
            afterStateChanged(event: PluginStateChangedEvent) {
              if (!touchesLocalAgentsBundle(event)) return;
              activationEpoch += 1;
              initialized = true;
              const active =
                event.current?.name === LOCAL_AGENTS_PLUGIN_BUNDLE_NAME &&
                event.current.enabled !== false;
              setPluginActive(active);
            },
          },
        }),
      );
      void refreshPluginActive();
    },
    mounted(ctx) {
      const service =
        sharedGroupService ??
        createGroupChatService({
          persistence: ctx.get("persistence"),
          sandboxRoot: ctx.env.sandboxRoot,
        });
      void registerGroupChatRoutes(ctx.app, {
        localAccess: ctx.get("localAccess"),
        service,
        ensureEnabled: () => ensureBundleEnabled(),
        stopConversation: async (conversationId) => {
          const agentRuns = ctx.tryGet("agentRuns");
          if (!agentRuns) return;
          await agentRuns.cancelRunsForConversation(conversationId);
        },
        dispatchTargets: async ({
          actor,
          conversationId,
          messageId,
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
          const flushIntervalMs = settings.agentStreamFlushIntervalMs;
          // 真实 Task 作用域不可用或授权撤销时直接 fail-fast，禁止无作用域裸跑成员。
          const scopeHandle = await executionScopes.openTask(
            actor,
            conversationId,
          );
          const ws = ctx.tryGet("ws");
          const codeUi = ctx.tryGet("codeUi");
          const recentGroupHistory =
            (await codeUi
              ?.readGroupChatHistory(actor, conversationId)
              .catch(() => "")) ?? "";
          const teamRepo = createAgentTeamRepository(ctx.get("persistence"));
          const runEntries: Array<{
            runId: string;
            targetRef: string;
            member: import("@kenfutwork/shared").GroupMember | undefined;
            flusher: ReturnType<typeof createStreamingEventFlusher>;
          }> = [];
          const multipleTargets = targets.length > 1;
          for (const targetRef of targets) {
            const member = conversation.groupMembers.find(
              (item) => item.agentRef === targetRef,
            );
            // 仅单一管理员作为主协调者时保留 main 角色（可调用 dispatch_group_member）；
            // 多成员并行或非管理员成员一律派生 worker 角色，避免 foreground_busy 冲突。
            const isSoloAdmin =
              !multipleTargets &&
              member?.role === "admin" &&
              targetRef === conversation.groupAdminAgentRef;
            const targetScope = isSoloAdmin
              ? scopeHandle
              : typeof scopeHandle.derive === "function"
                ? scopeHandle.derive("worker", targetRef)
                : scopeHandle;
            const hostModel = await resolveHostModelForMember(
              ctx,
              actor,
              conversationId,
              targetRef,
            );
            const publishEvent = (
              event: import("@kenfutwork/shared").StreamEvent,
            ) => {
              ws?.connectionManager.pushToInstance(actor.instanceId, event);
            };
            let ordinal = 0;
            const flusher = createStreamingEventFlusher({
              flushIntervalMs,
              sink: async (event) => {
                if (!codeUi?.recordGroupChatRunEvent) return;
                await codeUi.recordGroupChatRunEvent(
                  actor,
                  conversationId,
                  messageId,
                  event,
                  ++ordinal,
                );
              },
            });
            const sender = member
              ? {
                  agentRef: member.agentRef,
                  displayName: member.displayName,
                  iconKind: member.iconKind,
                }
              : undefined;
            const created = agentRuns.createRun(
              {
                sessionId: conversationId,
                conversationId,
                taskId: conversationId,
                projectId: conversation.projectId,
                prompt: content,
                preset: "code",
                agentRef: targetRef,
                ...(hostModel.model ? { model: hostModel.model } : {}),
              },
              {
                actor,
                scopeHandle: targetScope,
                threadId: `${conversationId}:member:${targetRef}`,
                harnessId: targetRef,
                workContext: { preset: "code" },
                ...(hostModel.model ? { model: hostModel.model } : {}),
                ...(hostModel.modelInvocation
                  ? { modelInvocation: hostModel.modelInvocation }
                  : {}),
                eventSink: async (event) => {
                  const enriched: import("@kenfutwork/shared").StreamEvent =
                    sender &&
                    (event.type === "message.delta" ||
                      event.type === "thinking.delta" ||
                      event.type === "tool.started" ||
                      event.type === "tool.completed")
                      ? { ...event, sender }
                      : event;
                  publishEvent(enriched);
                  await flusher.handle(enriched).catch((err: unknown) => {
                    console.warn(
                      `[local-agents] 群聊事件持久化失败（${targetRef}）：`,
                      err instanceof Error ? err.message : String(err),
                    );
                  });
                },
                ...(member
                  ? {
                      roleInstructions: buildGroupRoleInstructions({
                        member,
                        members: conversation.groupMembers,
                        ...(recentGroupHistory ? { recentGroupHistory } : {}),
                      }),
                      ...(sender ? { sender } : {}),
                    }
                  : {}),
              },
            );
            runEntries.push({
              runId: created.runId,
              targetRef,
              member,
              flusher,
            });
          }
          const runIds = runEntries.map((entry) => entry.runId);
          const runSenders: Record<
            string,
            { agentRef: string; displayName: string; iconKind?: string }
          > = {};
          for (const entry of runEntries) {
            if (entry.member) {
              runSenders[entry.runId] = {
                agentRef: entry.member.agentRef,
                displayName: entry.member.displayName,
                iconKind: entry.member.iconKind,
              };
            }
          }
          // 用户消息与 turnHeader 必须严格先于任何成员流事件写入并通知前端。
          await codeUi
            ?.recordGroupChatMessage(actor, conversationId, {
              turnId: messageId,
              content,
              runIds,
              ...(Object.keys(runSenders).length ? { runSenders } : {}),
            })
            .catch((err: unknown) => {
              console.warn(
                "[local-agents] 群聊用户消息持久化失败：",
                err instanceof Error ? err.message : String(err),
              );
            });
          for (const entry of runEntries) {
            const { runId, targetRef, flusher } = entry;
            // 按群聊并发上限排队拉起真实流消费（事件由 eventSink 单源推送），结算前复核群聊未删除。
            void groupLimiter
              .run(conversationId, limit, () =>
                consumeGroupMemberRun({
                  agentRuns,
                  runId,
                }),
              )
              .then(async (summary) => {
                await flusher.flush().catch(() => {});
                const stillAlive = await service.getConversation(
                  actor,
                  conversationId,
                );
                if (!stillAlive) return;
                const body =
                  summary.reply ||
                  summary.error ||
                  `成员回复已结束（${summary.status}）。`;
                await teamRepo
                  .insertMessage(
                    {
                      instanceId: actor.instanceId,
                      rootTaskId: conversationId,
                    },
                    {
                      fromAgentId: targetRef,
                      toAgentId: null,
                      kind: summary.status === "completed" ? "result" : "error",
                      body: body.slice(0, 8_000),
                    },
                  )
                  .catch(() => {});
              })
              .catch(async (err: unknown) => {
                const message =
                  err instanceof Error ? err.message : String(err);
                console.warn(
                  `[local-agents] 群聊成员执行异常（${targetRef}）：`,
                  message,
                );
                await flusher
                  .handle({
                    type: "run.failed",
                    runId,
                    timestamp: new Date().toISOString(),
                    error: { code: "run_failed", message },
                  })
                  .catch(() => {});
                await flusher.flush().catch(() => {});
              });
          }
          return runIds;
        },
      });
    },
  };
}
