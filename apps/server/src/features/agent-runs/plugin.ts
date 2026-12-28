import {
  isAutomationExecutionMode,
  zcodeUiProtocol as protocol,
} from "@kenfutwork/shared";
import type { AgentContextBranchService } from "../../agent/context-history.js";
import {
  createFirstPartyContextBranchService,
  createFirstPartySessionBranchService,
} from "../../agent/engine/branch-service.js";
import { FIRST_PARTY_HARNESS_CAPABILITIES } from "../../agent/engine/provider.js";
import {
  type AgentPersistenceService,
  collectHarnessGarbage,
  createAgentPersistenceService,
} from "../../agent/persistence/index.js";
import {
  AGENT_HARNESS_PROVIDER_CAPABILITY,
  type AgentRuntimeProvider,
  findRegisteredHarnessProvider,
  type RegisteredHarnessProvider,
} from "../../agent/provider-contract.js";
import type { AgentRunExtension } from "../../agent/run-extension.js";
import { createAgentRunService } from "../../agent/runtime.js";
import type { ToolGate } from "../../agent/tool-gate.js";
import {
  createInstanceSkillsByInstanceLoader,
  createInstanceSkillsLoader,
} from "../../agent/workspace-skills.js";
import { registerAgentSessionBranchRoutes } from "../../http/agent-session-branches.js";
import { registerHarnessProviderRoutes } from "../../http/harness-providers.js";
import { registerRunRoutes } from "../../http/runs.js";
import type {
  KernelEvents,
  PluginDefinition,
  PreStepPayload,
} from "../../kernel/types.js";
import type { LlmClient } from "../../providers/llm/types.js";
import type { ConnectionManager } from "../../ws/connection-manager.js";
import {
  evaluateToolPolicy,
  policyForMode,
} from "../agent-modes/execution-mode-service.js";
import { createCanvasRepository } from "../canvas/repository.js";
import { runPluginHooks } from "../plugins/plugin-hooks.js";
import { createPluginHooksEnginePlugin } from "../plugins/plugin-hooks-engine.js";
import { createProjectRepository } from "../projects/repository.js";
import { createProjectWorkDirLoader } from "../projects/work-dir.js";
import { createSkillCatalogRepository } from "../skills/repository.js";
import {
  createAgentActivityQuery,
  createAgentRunMetadataService,
} from "./agent-run-service.js";
import {
  basePromptSection,
  codeProjectPromptSection,
  codeRolePromptSection,
  createRulesPromptSection,
  skillsPromptSection,
} from "./prompt-sections.js";
import { createAgentRunRepository } from "./repository.js";

export interface AgentRunsPluginDeps {
  connectionManager: ConnectionManager;
  /** 内核事件缝：turn 收尾发射 turn-stopping（用量结算挂钩点）。 */
  events: KernelEvents;
  /** pre-step waterfall，指导插件可以改写模型输入。 */
  emitPreStep?: (
    payload: PreStepPayload & {
      input: string;
      runId: string;
    },
  ) => Promise<{ input: unknown }>;
  runtimeProvider?: AgentRuntimeProvider;
  /** 默认选用的可插拔 Harness 驱动标识（经 AGENT_HARNESS_PROVIDER_CAPABILITY 解析）。 */
  defaultHarnessId?: string;
  contextBranchProvider?: AgentContextBranchService;
  agentModel?: LlmClient;
  mockEventDelayMs?: number;
}

/** agent-runs 插件：agent 运行时三件套（agentPersistence/agentRunMetadata/agentRuns）+ runs 路由。 */
export function createAgentRunsPlugin(
  deps: AgentRunsPluginDeps,
): PluginDefinition {
  return {
    name: "agent-runs",
    inject: [
      "localAccess",
      "brandKit",
      "canvas",
      "persistence",
      "settings",
      "threads",
      "localInstance",
      "taskWork",
      "plugins",
      "agentModes",
    ],
    apply(ctx) {
      let runtime: ReturnType<typeof createAgentRunService> | undefined;
      ctx.effect(() => async () => {
        await runtime?.stopAllRuns("host_shutdown");
      });
      let persistence: AgentPersistenceService | undefined;
      ctx.register("agentPersistence", () => {
        const blob = ctx.tryGet("blob");
        persistence = createAgentPersistenceService(
          ctx.env,
          blob
            ? {
                blob,
                readThreshold: async (instanceId) =>
                  (
                    await ctx
                      .get("settings")
                      .getInstanceSettings(
                        { instanceId, accessClientId: null },
                        instanceId,
                      )
                  ).harnessContentOffloadBytes,
              }
            : undefined,
        );
        return persistence;
      });
      let gcTimer: ReturnType<typeof setTimeout> | undefined;
      let gcPending: Promise<void> | undefined;
      let gcClosed = false;
      const scheduleGc = async () => {
        const actor = await ctx.get("localInstance").serviceActor();
        const settings = await ctx
          .get("settings")
          .getInstanceSettings(actor, actor.instanceId);
        if (gcClosed) return;
        gcTimer = setTimeout(() => {
          gcPending = (async () => {
            try {
              const current = await ctx
                .get("settings")
                .getInstanceSettings(actor, actor.instanceId);
              while (!gcClosed) {
                const result = await collectHarnessGarbage(
                  ctx.get("agentPersistence"),
                  actor.instanceId,
                  current,
                );
                if (
                  !result ||
                  !Object.values(result).some((count) => count > 0)
                )
                  break;
              }
            } catch {
              console.warn("[harness] 内容回收未完成，下次扫描继续。");
            }
            await scheduleGc();
          })().catch(() => console.warn("[harness] 读取回收设置失败。"));
        }, settings.harnessGcIntervalMs);
        gcTimer.unref();
      };
      ctx.effect(() => {
        if (ctx.env.databaseUrl && ctx.tryGet("blob"))
          void scheduleGc().catch(() =>
            console.warn("[harness] 读取回收设置失败。"),
          );
        return async () => {
          gcClosed = true;
          clearTimeout(gcTimer);
          await gcPending;
        };
      });
      const agentRunRepository = createAgentRunRepository(
        ctx.get("persistence"),
      );
      ctx.register("agentRunMetadata", () =>
        createAgentRunMetadataService({
          repository: agentRunRepository,
          localInstance: ctx.get("localInstance"),
          threadService: ctx.get("threads"),
        }),
      );
      const canvasRepository = createCanvasRepository(ctx.get("persistence"));

      // 插件工具钩子（Claude Code `PreToolUse` / `PostToolUse`）：引擎插件拿得到
      // 每次调用后的真实结果摘要；拒绝按工具级失败呈现，不终止本轮。
      //
      // 每次触发都实时读当前启用的插件钩子：停用/卸载下一轮工具调用即生效，
      // 不按 run 缓存清单（缓存会让停用推迟到 run 结束，并为长期实例留着旧项）。
      const pluginHooksFor = () =>
        ctx
          .get("plugins")
          .listHooks("code")
          .catch(() => []);
      const runPluginHooksFor = async (input: {
        event: "turn-start" | "tool-pre" | "tool-post" | "turn-stop";
        cwd: string;
        hookInput?: Record<string, unknown> | undefined;
        signal?: AbortSignal | undefined;
      }) => {
        const hooks = await pluginHooksFor();
        if (hooks.length === 0)
          return { contexts: [], results: [], blocked: null };
        return runPluginHooks({
          hooks,
          event: input.event,
          cwd: input.cwd,
          ...(input.hookInput ? { hookInput: input.hookInput } : {}),
          ...(input.signal ? { signal: input.signal } : {}),
        });
      };
      const pluginHookToolExtension: AgentRunExtension = {
        preset: "code",
        createEngineExtension(identity, extensionContext) {
          // 子代理不跑用户插件钩子：钩子属于用户可见的回合与工具节点。
          if (identity.agentName || identity.agentCallId) return undefined;
          const cwd =
            extensionContext.execution.scopeHandle?.describe().rootDirectory;
          if (!cwd) return undefined;
          const runId = extensionContext.execution.runId;
          return {
            plugin: createPluginHooksEnginePlugin({
              cwd,
              runId,
              signal: extensionContext.execution.signal,
              runHooks: async ({ event, hookInput, signal }) =>
                runPluginHooksFor({
                  event,
                  cwd,
                  hookInput,
                  ...(signal ? { signal } : {}),
                }),
              onFailure: (message) => console.warn(`[plugins] ${message}`),
            }),
          };
        },
      };
      ctx.effect(() =>
        ctx.get("capabilities").register("agent-run-extension", {
          id: "plugins:hook-tools",
          value: pluginHookToolExtension,
        }),
      );

      // 运行时属主的提示段：base（两模式恒挂）、skills（run 事实渲染）、
      // 规则与插件段（规则经 ctx 携带，插件段闭包自取——装/卸载下一轮即生效）。
      const systemPrompt = ctx.get("systemPrompt");
      systemPrompt.register(basePromptSection);
      systemPrompt.register(codeRolePromptSection);
      systemPrompt.register(codeProjectPromptSection);
      systemPrompt.register(skillsPromptSection);
      systemPrompt.register(
        createRulesPromptSection({
          pluginFragments: () =>
            ctx.tryGet("plugins")?.listPromptFragments() ?? [],
        }),
      );

      ctx.register("agentRuns", (d) => {
        const agentPersistence = d.get("agentPersistence");
        const jobService = ctx.tryGet("jobs");
        // 检查点缝（可选依赖）：有 checkpoints 服务时把轮次快照钩子接进 runtime；
        // 缺席（部分装配/未启用）则不打检查点，run 照常
        const checkpoints = ctx.tryGet("checkpoints");
        // 原生工具不经过注册表，非Task调用在此执行对应场景的权限检查。
        const permissions = ctx.tryGet("permissions");
        // 执行方式硬约束：solo/plan 的只读收窄与 agent 的禁改 App 由 agent-modes 提供
        const agentModes = d.get("agentModes");
        // 注册表按名取工具：桥接工具（MCP/插件）的属主 access 声明从这里带进模式判定
        const toolRegistry = ctx.get("tools");
        const toolGateFor = (
          threadId: string,
          scoped = false,
          goalId?: string,
          executionMode?: import("@kenfutwork/shared").ExecutionMode,
        ): ToolGate => {
          // Task 规划由可退出的 planEnabled 持有；策略快照只强制模式硬约束。
          const policy = executionMode
            ? policyForMode(
                scoped && executionMode === "plan" ? "agent" : executionMode,
              )
            : agentModes.resolveToolPolicy(threadId);
          const scenario =
            goalId ||
            isAutomationExecutionMode(
              executionMode ?? agentModes.getMode(threadId),
            )
              ? ("automation" as const)
              : ("interactive" as const);
          return (toolName, detail, args) => {
            const access = toolRegistry.get(toolName)?.access;
            const modeVerdict = evaluateToolPolicy(policy, toolName, {
              ...detail,
              ...(access ? { toolAccess: access } : {}),
            });
            if (!modeVerdict.allowed) return modeVerdict;
            if (!permissions || scoped) return modeVerdict;
            const decision = permissions.evaluate({
              toolName,
              threadId,
              scenario,
              ...(args ? { args } : {}),
            });
            return decision.decision === "deny"
              ? {
                  allowed: false,
                  reason:
                    decision.reason ??
                    "该工具在当前权限档位下需审批后才能调用。",
                }
              : { allowed: true };
          };
        };
        runtime = createAgentRunService({
          // AI 安全防护（工具返回内容注入防护）：运行期读策略，开关改了下一轮即生效。
          toolContentGuardFor: () =>
            ctx.tryGet("permissions")?.getSettings().policy.aiSafety
              .injectionGuard ?? false,
          codeProjectContextLoader: (scope, limits, signal) =>
            ctx
              .get("capabilities")
              .require<
                NonNullable<
                  Parameters<
                    typeof createAgentRunService
                  >[0]["codeProjectContextLoader"]
                >
              >("code-project-context", "code-tools:project-context")(
              scope,
              limits,
              signal,
            ),
          resolveCodeApprovalMode: async (handle, _actor, runId) => {
            const scope = handle.describe();
            const row = await ctx
              .get("persistence")
              .forInstance(scope.instanceId)
              .queryOne<{
                state: import("../code-ui/conversation.js").CodeUiConversationState;
                active_run_id: string | null;
                scope_generation: number | string;
                branch_generation: number | string;
              }>(
                "select state, active_run_id, scope_generation, branch_generation from public.code_ui_sessions where instance_id = :instance and id = $1 and parent_session_id is null and deleted_at is null and archived = false and execution_state = 'ready'",
                [scope.taskId],
              );
            if (!row) throw new Error("Code Task 已关闭或授权不可用。");
            const config = row.state.snapshots.find(
              (snapshot) => snapshot.sessionId === scope.taskId,
            )?.config;
            if (!config) throw new Error("Code Task 权限配置缺失。");
            const mode =
              protocol.commandPayloadSchemas.switchCollaborationMode.parse({
                mode: config.mode,
              }).mode;
            const planEnabled =
              protocol.sessionConfigStateSchema.shape.planEnabled.parse(
                config.planEnabled,
              ) ?? false;
            return {
              // Task保留基础mode；规划仅收窄本次实际权限，不改写配置。
              mode: planEnabled ? "plan" : mode,
              baseMode: mode,
              activeCeiling:
                handle.role === "main" && row.active_run_id === runId
                  ? row.state.runApprovalCeilings?.find(
                      ([id]) => id === runId,
                    )?.[1]
                  : undefined,
              planEnabled,
              planningEpoch: row.state.planningEpoch ?? 0,
              scopeGeneration: Number(row.scope_generation),
              branchGeneration: Number(row.branch_generation),
            };
          },
          taskWork: ctx.get("taskWork"),
          processSandbox: ctx.get("processSandbox"),
          resolveTaskWorkContext: async (actor, scopeHandle, runId) => {
            const scope = scopeHandle.describe();
            const row = await ctx
              .get("persistence")
              .forInstance(scope.instanceId)
              .queryOne<{ branch_generation: string | number }>(
                "select branch_generation from public.code_ui_sessions where instance_id = :instance and id = $1 and deleted_at is null and archived = false and execution_state = 'ready'",
                [scope.taskId],
              );
            if (!row) throw new Error("Code Task 已关闭或授权不可用。");
            return {
              actor,
              scope,
              ownerKind: "code" as const,
              agentId: scopeHandle.agentId,
              runId,
              branchGeneration: Number(row.branch_generation),
            };
          },
          runExtensions: () =>
            ctx
              .get("capabilities")
              .list<AgentRunExtension>("agent-run-extension")
              .map((registration) => registration.value),
          agentPersistenceService: agentPersistence,
          contextHistoryArchives: ctx.get("contextHistoryArchives"),
          contextBranchProvider:
            deps.contextBranchProvider ??
            createFirstPartyContextBranchService({
              eventStoreFor: (instanceId) =>
                agentPersistence.eventStoreFor(instanceId),
              resolveDefaultInstanceId: async () =>
                (await ctx.get("localInstance").getContext()).instanceId,
            }),
          ...(deps.runtimeProvider
            ? { runtimeProvider: deps.runtimeProvider }
            : {}),
          ...(deps.defaultHarnessId
            ? { defaultHarnessId: deps.defaultHarnessId }
            : {}),
          resolveHarnessProvider: (harnessId) => {
            const registered = ctx
              .get("capabilities")
              .list<RegisteredHarnessProvider>(
                AGENT_HARNESS_PROVIDER_CAPABILITY,
              )
              .map((entry) => entry.value);
            return findRegisteredHarnessProvider(registered, harnessId)
              ?.provider;
          },
          agentRunMetadataService: d.get("agentRunMetadata"),
          canvasRepository,
          canvasService: d.get("canvas"),
          // 保留本次实际有效文件引用，runtime分别记录capture状态与run/phase。
          // 自动备份开关（设置 → 权限 → 自动备份）只控制**轮次前**那道快照：
          // 关掉后不再产生新的 pre 快照，已有快照仍可查看与恢复。
          ...(checkpoints
            ? {
                checkpointHooks: {
                  beforeTurn: (hookCtx) =>
                    // 自动备份关闭时返回 undefined：边界记为 not_supported，
                    // 不产生新的 pre 快照（runtime 的 captureFiles 契约支持这一点）。
                    ctx.tryGet("permissions")?.getSettings().policy.autoBackup
                      .enabled === false
                      ? Promise.resolve(undefined)
                      : checkpoints.captureTurnBoundary({
                          ...hookCtx,
                          phase: "pre",
                        }),
                  afterTurn: (hookCtx) =>
                    checkpoints.captureTurnBoundary({
                      ...hookCtx,
                      phase: "post",
                    }),
                },
              }
            : {}),
          instanceSkillsLoader: createInstanceSkillsLoader({
            canvases: canvasRepository,
            skills: createSkillCatalogRepository(ctx.get("persistence")),
            plugins: ctx.get("plugins"),
          }),
          instanceSkillsByInstanceLoader: createInstanceSkillsByInstanceLoader({
            skills: createSkillCatalogRepository(ctx.get("persistence")),
            plugins: ctx.get("plugins"),
          }),
          // 项目绑定的本机工作目录（web 形态「填本机路径」）→ run 的沙箱作用域
          projectWorkDirLoader: createProjectWorkDirLoader({
            projects: createProjectRepository(ctx.get("persistence")),
          }),
          connectionManager: deps.connectionManager,
          ...(deps.agentModel ? { model: deps.agentModel } : {}),
          ...(deps.mockEventDelayMs === undefined
            ? {}
            : { eventDelayMs: deps.mockEventDelayMs }),
          blob: ctx.get("blob"),
          env: ctx.env,
          ...(jobService ? { jobService } : {}),
          modelProviders: ctx.get("modelProviders"),
          // run 起始期校验模型是否在目录里（E）：可选用依赖，没有就跳过
          ...(ctx.tryGet("modelCatalog")
            ? { modelCatalog: ctx.get("modelCatalog") as never }
            : {}),
          // 用户规则（settings 同一趟顺带读 autoCompact/hooks）：规则段经
          // systemPromptRegistry 组装，runtime 只负责把读到的片段放进 ctx
          settingsService: ctx.get("settings"),
          // 插件贡献：命令与实例命令合并（实例优先）；SessionStart 钩子在 run 起始期
          // 执行，additionalContext 经 promptCompositionContext 注入系统提示。
          pluginCommands: () => ctx.get("plugins").listCommands("code"),
          // Pi `registerCommand` 的真实处理器：派发 `/name 参数` 时执行，返回文本进本轮输入。
          pluginCommandExecutor: async (request) => {
            const outcome = await ctx
              .get("plugins")
              .executePluginCommand(request.name, request.args, {
                runId: request.runId,
                ...(request.threadId ? { threadId: request.threadId } : {}),
                ...(request.instanceId
                  ? { instanceId: request.instanceId }
                  : {}),
                ...(request.signal ? { signal: request.signal } : {}),
              });
            return outcome?.text ? outcome.text : null;
          },
          pluginAgentDefinitions: () =>
            ctx.get("plugins").listAgentDefinitions(),
          pluginHookRunner: async ({ cwd, signal }) =>
            runPluginHooksFor({
              // SessionStart 只跑会话起点钩子；工具前/后钩子属于各自的执行点。
              event: "turn-start",
              cwd,
              ...(signal ? { signal } : {}),
            }),
          // 轮次收尾（turn-stopping 前）跑 Claude Code `Stop` 钩子；子代理不跑。
          pluginStopHookRunner: async ({ cwd, delegationDepth }) => {
            if (delegationDepth > 0) return { results: [] };
            return runPluginHooksFor({
              event: "turn-stop",
              cwd,
              // 上游 Stop 钩子的载荷事实：本轮是否已经续过一次（本仓每轮只执行一次）。
              hookInput: { stop_hook_active: false },
            });
          },
          runUsage: ctx.get("runUsage"),
          tools: ctx.get("tools"),
          systemPromptRegistry: ctx.get("systemPrompt"),
          emitTurnStopping: (payload) => deps.events.emitTurnStopping(payload),
          ...(deps.emitPreStep ? { emitPreStep: deps.emitPreStep } : {}),
          toolGateFor,
          localInstance: d.get("localInstance"),
        });
        return runtime;
      });
      return async () => {
        gcClosed = true;
        clearTimeout(gcTimer);
        await gcPending;
        await persistence?.dispose();
      };
    },
    mounted(ctx) {
      void registerHarnessProviderRoutes(ctx.app, {
        localAccess: ctx.get("localAccess"),
        list: () => {
          const registered = ctx
            .get("capabilities")
            .list<RegisteredHarnessProvider>(AGENT_HARNESS_PROVIDER_CAPABILITY)
            .map((entry) => entry.value);
          const builtIn: RegisteredHarnessProvider = {
            id: "first-party",
            displayName: "内置",
            capabilities: FIRST_PARTY_HARNESS_CAPABILITIES,
            provider: {
              id: "first-party",
              capabilities: FIRST_PARTY_HARNESS_CAPABILITIES,
              open: () => {
                throw new Error("内置引擎由运行时直接装配，不通过扩展点。");
              },
            },
          };
          return [
            builtIn,
            ...registered.filter((entry) => entry.id !== builtIn.id),
          ];
        },
      });
      void registerRunRoutes(ctx.app, ctx.get("agentRuns"), {
        // 活动查询：mounted 与 apply 是两段作用域，这里按需新建一个仓储包装
        // （仓储是无状态包装，重建不引入额外连接/状态）
        activityQuery: createAgentActivityQuery({
          repository: createAgentRunRepository(ctx.get("persistence")),
        }),
        // 会话最近一轮 run 的终态（失败轮的原因）：与 activity 同一条仓储包装
        latestRunQuery: (input) =>
          createAgentRunRepository(ctx.get("persistence")).latestForSession(
            input,
          ),
        executionScopes: ctx.get("executionScopes"),
        codeUi: ctx.get("codeUi"),
        agentRunMetadataService: ctx.get("agentRunMetadata"),
        localAccess: ctx.get("localAccess"),
        settingsService: ctx.get("settings"),
        threadService: ctx.get("threads"),
        localInstance: ctx.get("localInstance"),
        // 平台池额度前置拦截（FORM-10）：走系统供应商且余额耗尽时拒绝启动
        modelProviders: ctx.get("modelProviders"),
      });
      // 会话分支树：只读查询、重命名与切换活跃分支，事件真相在同一实例存储。
      void registerAgentSessionBranchRoutes(ctx.app, {
        localAccess: ctx.get("localAccess"),
        threadService: ctx.get("threads"),
        branches: createFirstPartySessionBranchService({
          eventStoreFor: (instanceId) =>
            ctx.get("agentPersistence").eventStoreFor(instanceId),
        }),
      });
    },
  };
}
