import {
  AGENT_GOVERNANCE_DEFAULTS,
  parseInstanceSpecifier,
} from "@kenfutwork/shared";
import { SUBAGENT_DEFINITIONS } from "../../agent/subagent-definitions.js";
import type { PluginDefinition } from "../../kernel/types.js";
import { CODE_UI_HOST_RPC_CAPABILITY } from "../code-ui/host-rpc-handler.js";
import type { LocalInstanceService } from "../local-instance/types.js";
import type { SettingsService } from "../settings/settings-service.js";
import {
  SUBAGENT_USAGE_CAPABILITY,
  type SubagentUsageLookup,
} from "../task-work/types.js";
import { createCodeUiSubagentsHost } from "./code-ui-host.js";
import { createCodeChildHarness } from "./harness.js";
import { readInstanceInstructions } from "./instance-instructions.js";
import { createCodeSubagentTool } from "./task-tool.js";
import type { CodeSubagentTarget } from "./types.js";
import {
  findUserAgentByName,
  listUserAgents,
  readUserAgentState,
  userAgentsDirectory,
  workspaceAgentsDirectory,
} from "./user-agent-store.js";

const BUILT_IN_ROLES = new Set(["explore", "review", "worker"]);
/** 自定义智能体声明了写入/执行工具才算可写；纯读工具按只读作用域派发。 */
const WRITE_TOOLS = new Set(["Write", "Edit", "ApplyPatch", "Bash"]);

/** 插件子代理声明（`pluginRegistry.listAgentDefinitions` 的结果形状）。 */
export interface PluginAgentSource {
  listAgentDefinitions(mode?: "code" | "design"): Promise<
    ReadonlyArray<{
      name: string;
      description: string;
      tools: readonly string[];
      systemPrompt: string;
    }>
  >;
}

/**
 * 插件子代理 → Code Task 派发目标。
 *
 * 声明的工具保留上游原名（Claude Code 的 Read/Grep/Glob 与本内核 Code 工具同名）；
 * 声明里没有写/执行工具才按只读 explore 派发，否则按 worker 受父权限上限约束。
 */
export function pluginAgentTarget(agent: {
  name: string;
  tools: readonly string[];
  systemPrompt: string;
}): CodeSubagentTarget {
  const declared = agent.tools.map((tool) => tool.trim()).filter(Boolean);
  const readOnly =
    declared.length > 0 && declared.every((tool) => !WRITE_TOOLS.has(tool));
  return {
    role: readOnly ? "explore" : "worker",
    label: agent.name,
    systemPrompt: agent.systemPrompt,
    ...(declared.length > 0 ? { toolAllowlist: declared } : {}),
  };
}

/** 按名称从已启用插件里解析子代理；同名由调用方先行的内置/用户定义占据。 */
export async function resolvePluginAgentTarget(
  plugins: PluginAgentSource,
  name: string,
): Promise<CodeSubagentTarget | null> {
  const definitions = await plugins.listAgentDefinitions("code");
  const matched = definitions.find(
    (agent) => agent.name.toLowerCase() === name.toLowerCase(),
  );
  return matched ? pluginAgentTarget(matched) : null;
}

function customAgentRole(agent: {
  permissionMode?: string;
  tools?: readonly string[];
}): "explore" | "worker" {
  if (agent.permissionMode === "plan") return "explore";
  if (agent.tools && !agent.tools.some((tool) => WRITE_TOOLS.has(tool)))
    return "explore";
  return "worker";
}

/**
 * 派发目标解析：内置角色 → 工作区/用户智能体 → 插件子代理。
 * 前面命中即返回，同名插件定义不会覆盖内置或用户定义。
 */
export function createCodeSubagentTargetResolver(deps: {
  localInstance: LocalInstanceService;
  plugins: PluginAgentSource;
  settings?: Pick<SettingsService, "getInstanceSettings">;
}): NonNullable<Parameters<typeof createCodeSubagentTool>[0]["resolveTarget"]> {
  return async ({ actor, name, handle }) => {
    const owner = await deps.localInstance.resolve(actor);
    if (BUILT_IN_ROLES.has(name)) {
      let selection:
        | {
            providerId: string;
            modelId: string;
            options?: { reasoningLevel?: string | undefined } | undefined;
          }
        | undefined;
      if (deps.settings) {
        const settings = await deps.settings.getInstanceSettings(
          actor,
          owner.instanceId,
        );
        const override = settings.subagentModelOverrides[name];
        const parsed = override?.model
          ? parseInstanceSpecifier(override.model)
          : null;
        if (parsed) {
          selection = {
            providerId: parsed.instanceId,
            modelId: parsed.model,
            ...(override?.reasoningLevel
              ? { options: { reasoningLevel: override.reasoningLevel } }
              : {}),
          };
        }
      } else {
        const state = await readUserAgentState(owner.dataDir);
        selection = state.builtInModelSelectionOverrides[name];
      }
      return {
        role: name as "explore" | "review" | "worker",
        label: name,
        ...(selection ? { modelSelection: selection } : {}),
      };
    }
    const workspaceAgent = await findUserAgentByName({
      dataDir: owner.dataDir,
      directory: workspaceAgentsDirectory(handle.describe().rootDirectory),
      scope: "workspace",
      name,
      enabledOnly: true,
    });
    const agent =
      workspaceAgent ??
      (await findUserAgentByName({
        dataDir: owner.dataDir,
        directory: userAgentsDirectory(owner.dataDir),
        scope: "user",
        name,
        enabledOnly: true,
      }));
    if (!agent) {
      // 插件子代理（Claude Code `agents/*.md`）在最后兜底。
      return resolvePluginAgentTarget(deps.plugins, name);
    }
    return {
      role: customAgentRole(agent),
      label: agent.name,
      systemPrompt: agent.systemPrompt,
      ...(agent.tools ? { toolAllowlist: agent.tools } : {}),
      ...(agent.disallowedTools
        ? { disallowedTools: agent.disallowedTools }
        : {}),
      ...(agent.modelSelection ? { modelSelection: agent.modelSelection } : {}),
      ...(agent.injectAgentsMd !== undefined
        ? { injectAgentsMd: agent.injectAgentsMd }
        : {}),
    };
  };
}

/** Code角色属于同一运行能力的工具贡献，无第二个Agent runtime。 */
export function createCodeSubagentsPlugin(): PluginDefinition {
  return {
    name: "code-subagents",
    inject: ["settings", "taskWork", "localInstance", "usage", "plugins"],
    apply(ctx) {
      let task: ReturnType<typeof createCodeSubagentTool> | undefined;
      ctx.get("tools").registerDynamic({
        id: "code.subagents.Task",
        scope: "shared",
        resolve(run) {
          if (!run.scopeHandle) return null;
          if (task) return task;
          task = createCodeSubagentTool({
            manager: ctx.get("taskWork"),
            limitsFor: async (context) => {
              if (!context.actor)
                throw new Error("子任务治理设置缺少可信用户身份。");
              const settings = await ctx
                .get("settings")
                .getInstanceSettings(context.actor, context.scope.instanceId);
              return {
                maxDepth: settings.subagentMaxDepth,
                previewMaxChars: settings.processPreviewMaxChars,
              };
            },
            usageFor: async (context, childRunId) => {
              if (!context.actor) return null;
              return ctx
                .get("usage")
                .runSummary(context.scope.instanceId, childRunId);
            },
            resolveTarget: createCodeSubagentTargetResolver({
              localInstance: ctx.get("localInstance"),
              plugins: ctx.get("plugins"),
              settings: ctx.get("settings"),
            }),
            runChild: (request, signal) =>
              createCodeChildHarness({
                runs: ctx.get("agentRuns"),
                metadata: ctx.get("agentRunMetadata"),
                sessions: {
                  open: (input) => ctx.get("codeUi").openChildSession(input),
                },
              })(request, signal),
          });
          task = { ...task, layer: "primitive" };
          return task;
        },
      });
      ctx.get("systemPrompt").register({
        name: "code.subagents",
        scope: "always",
        order: 110,
        resolve: (context) =>
          context.externalNativeTools
            ? null
            : "## 子任务\nTask派发explore/review/worker到独立会话。明确ownership与完成标准，子正文与父转录分开；worker继承派发时权限上限。前台子任务随父Run停止；显式后台子任务归Task，结束后自动通知。TaskOutput读取状态和完整结果，TaskStop等待真实停止。",
      });
      // 子代理用量归因：Task 前台完成与 TaskOutput 后台读取都从同一处查。
      ctx.effect(() =>
        ctx.get("capabilities").register(SUBAGENT_USAGE_CAPABILITY, {
          id: "code-subagents:usage",
          value: {
            summarize: (instanceId, childSessionId) =>
              ctx.get("usage").runSummaryBySession(instanceId, childSessionId),
          } satisfies SubagentUsageLookup,
        }),
      );
      // 实例级默认指令（AGENTS.md）：所有智能体（含子智能体）每轮都注入。
      ctx.get("systemPrompt").register({
        name: "code.instance-instructions",
        scope: "always",
        order: 90,
        async resolve(context) {
          if (context.omitInstanceInstructions) return null;
          const actor = context.execution?.actor;
          if (!actor) return null;
          const owner = await ctx.get("localInstance").resolve(actor);
          const settings = await ctx
            .get("settings")
            .getInstanceSettings(actor, owner.instanceId)
            .catch(() => null);
          const content = await readInstanceInstructions(
            owner.dataDir,
            settings?.codeReadMaxBytes ??
              AGENT_GOVERNANCE_DEFAULTS.codeReadMaxBytes,
          );
          return content ? `## 默认指令（AGENTS.md）\n\n${content}` : null;
        },
      });
      // 用户/工作区智能体清单：模型据此知道 Task 可派发的名称。
      ctx.get("systemPrompt").register({
        name: "code.user-subagents",
        scope: "always",
        order: 111,
        async resolve(context) {
          if (context.externalNativeTools) return null;
          const actor = context.execution?.actor;
          if (!actor) return null;
          const owner = await ctx.get("localInstance").resolve(actor);
          const user = await listUserAgents(
            owner.dataDir,
            "user",
            userAgentsDirectory(owner.dataDir),
          );
          const workspacePath = context.executionScope?.rootDirectory;
          const workspace = workspacePath
            ? await listUserAgents(
                owner.dataDir,
                "workspace",
                workspaceAgentsDirectory(workspacePath),
              )
            : null;
          const disabled = new Set([
            ...user.state.disabledAgentIds,
            ...(workspace?.state.disabledAgentIds ?? []),
          ]);
          const byName = new Map<
            string,
            { name: string; description: string }
          >();
          for (const agent of [...user.agents, ...(workspace?.agents ?? [])]) {
            if (disabled.has(agent.id)) continue;
            // 同名时工作区覆盖用户级，与派发解析顺序一致。
            byName.set(agent.name.toLowerCase(), agent);
          }
          // 插件子代理可被 Task 派发，同样列入清单；同名内置或用户定义优先。
          const pluginAgents = await ctx
            .get("plugins")
            .listAgentDefinitions("code")
            .catch(() => []);
          for (const agent of pluginAgents) {
            const key = agent.name.toLowerCase();
            if (BUILT_IN_ROLES.has(key) || byName.has(key)) continue;
            byName.set(key, {
              name: agent.name,
              description: `${agent.description}（插件）`,
            });
          }
          if (byName.size === 0) return null;
          const lines = [...byName.values()].map(
            (agent) => `- ${agent.name}：${agent.description}`,
          );
          return `## 用户智能体\nTask 的 subagent_type 可填以下名称：\n${lines.join("\n")}`;
        },
      });
    },
    mounted(ctx) {
      // 设置页「智能体」的读写面：与派发共用同一份 Markdown 存储。
      for (const [id, value] of Object.entries(
        createCodeUiSubagentsHost({
          localInstance: ctx.get("localInstance"),
          definitions: () => SUBAGENT_DEFINITIONS,
          settings: ctx.get("settings"),
        }),
      )) {
        ctx.effect(() =>
          ctx
            .get("capabilities")
            .register(CODE_UI_HOST_RPC_CAPABILITY, { id, value }),
        );
      }
    },
  };
}
