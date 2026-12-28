import type { CodeExecutionScope } from "@kenfutwork/shared";
import { z } from "zod";
import type { EnginePlugin, EngineTool } from "../../agent/engine/types.js";
import type {
  AgentEventIdentity,
  AgentRunExtensionContext,
} from "../../agent/run-extension.js";
import type { ToolDefinition } from "../../kernel/types.js";
import { modelToolName } from "../../utils/tool-name.js";
import { executionScopePromptSection } from "../execution/prompt.js";
import { withToolScope } from "../execution/scope-service.js";
import type { CodeApprovalMode } from "../permissions/approval-types.js";
import {
  allowsPlanControl,
  codePermissionPolicy,
} from "../permissions/code-policy.js";

export interface ToolActivation {
  generation: number;
  names: Set<string>;
}
export const searchSchema = z
  .object({
    query: z.string().trim().min(1),
    max_results: z.number().int().positive().optional(),
  })
  .strict();

function readOnly(context: AgentRunExtensionContext): boolean {
  const handle = context.execution.scopeHandle;
  return Boolean(
    handle &&
      (handle.role === "explore" ||
        handle.role === "review" ||
        handle.describe().sandboxMode === "read-only"),
  );
}
function score(definition: ToolDefinition, query: string): number {
  const name = definition.name.toLowerCase();
  const modelName = modelToolName(definition.name).toLowerCase();
  const terms = query.toLowerCase().split(/\s+/u);
  // 固定排序权重是检索算法，不是执行次数、超时或容量限额。
  return terms.reduce(
    (total, term) =>
      total +
      (name === term || modelName === term
        ? 10
        : name.includes(term) || modelName.includes(term)
          ? 5
          : definition.description.toLowerCase().includes(term)
            ? 1
            : 0),
    0,
  );
}

/** 常规工具发现；不请求第二个模型、不要求供应商原生 tool-search。 */
export function catalogue(
  context: AgentRunExtensionContext,
  activation: ToolActivation,
  resolveLimit: () => Promise<number>,
  identity: AgentEventIdentity = {},
) {
  const handle = context.execution.scopeHandle;
  const main =
    handle?.role === "main" && !identity.agentCallId && !identity.agentName;
  let approvalMode: CodeApprovalMode | undefined;
  let activeCeiling: CodeApprovalMode | undefined;
  let previousScope: CodeExecutionScope | undefined;
  const refresh = async () => {
    context.execution.signal?.throwIfAborted();
    const policy = await context.execution.codeApproval?.resolve();
    await handle?.resolvePath(".", "read");
    approvalMode = policy?.mode;
    let scope = handle?.describe();
    activeCeiling =
      main && scope && policy?.scopeGeneration === scope.generation
        ? policy.activeCeiling
        : undefined;
    if (
      handle &&
      scope &&
      activeCeiling === "yolo" &&
      approvalMode === "yolo"
    ) {
      scope = withToolScope(handle, scope, true, () => handle.describe());
      // 仅同一轮从工作目录扩至完全访问时沿用已发现的工具。下方仍核对注册和角色。
      if (
        previousScope?.sandboxMode === "workspace-write" &&
        previousScope.generation === activation.generation &&
        scope.generation === activation.generation + 1 &&
        scope.sandboxMode === "danger-full-access"
      )
        activation.generation = scope.generation;
    }
    previousScope = scope;
    return { scope, policy, activeCeiling };
  };
  const available = (): ToolDefinition[] => {
    const generation =
      context.execution.scopeHandle?.describe().generation ?? 0;
    if (generation !== activation.generation) {
      activation.names.clear();
      activation.generation = generation;
    }
    const definitions = context.registry
      .resolveRunTools(context.resolution)
      .filter(
        (definition) =>
          definition.planControl === undefined ||
          ((definition.scope === "code" || definition.scope === "shared") &&
            !!context.execution.scopeHandle &&
            allowsPlanControl({
              role: context.execution.scopeHandle.role,
              access: definition.access,
              planControl: definition.planControl,
            })),
      )
      .filter(
        (definition) =>
          !readOnly(context) ||
          definition.planControl !== undefined ||
          definition.access === "read" ||
          (definition.access === "execute" &&
            definition.readonlyExecution === true),
      );
    const permitted = definitions.filter((definition) => {
      const scope = context.execution.scopeHandle;
      const ceiling = activeCeiling ?? context.execution.codeApproval?.ceiling;
      if (!scope || !approvalMode || !ceiling) return true;
      return (
        codePermissionPolicy({
          role: scope.role,
          mode: approvalMode,
          approvalCeiling: ceiling,
          toolName: definition.name,
          access: definition.access,
          planControl: definition.planControl,
          readonlyExecution: definition.readonlyExecution,
        }) !== "deny"
      );
    });
    const names = new Set(permitted.map((definition) => definition.name));
    for (const name of activation.names)
      if (!names.has(name)) activation.names.delete(name);
    return permitted;
  };
  const discover = async (raw: unknown) => {
    const input = searchSchema.parse(raw);
    await refresh();
    const limit = await resolveLimit();
    const candidates = available()
      .map((definition) => ({
        definition,
        score: score(definition, input.query),
      }))
      .filter((entry) => entry.score > 0)
      .sort(
        (left, right) =>
          right.score - left.score ||
          left.definition.name.localeCompare(right.definition.name),
      );
    const selected = candidates.slice(
      0,
      Math.min(input.max_results ?? limit, limit),
    );
    for (const { definition } of selected)
      if (definition.exposure === "deferred")
        activation.names.add(definition.name);
    return {
      tools: selected.map(({ definition }) => ({
        name: modelToolName(definition.name),
        description: definition.description,
        parameters: definition.parameters,
        access: definition.access ?? "unknown",
        activated: true,
      })),
      totalMatches: candidates.length,
      truncated: selected.length < candidates.length,
      authorization:
        "发现只激活工具 schema；执行仍核对当前模式、角色、目录、审批与真实能力。",
    };
  };
  return {
    refresh,
    available,
    discover,
    get approvalMode() {
      return approvalMode;
    },
  };
}
export const searchDescription =
  "按名称或用途查找当前允许发现的插件/MCP工具，并激活到下一模型请求。核心工具始终可用；工具发现不授予执行权限。";
/** The engine only advertises tools already available through its receipt-bound host executor. */
export function createToolCatalogueEngineExtension(
  context: AgentRunExtensionContext,
  activation: ToolActivation,
  resolveLimit: () => Promise<number>,
  identity: AgentEventIdentity = {},
): { plugin: EnginePlugin; tools: EngineTool[] } {
  const state = catalogue(context, activation, resolveLimit, identity);
  const discover: EngineTool = {
    name: "ToolSearch",
    description: searchDescription,
    parameters: z.toJSONSchema(searchSchema),
    async execute(args) {
      return { content: JSON.stringify(await state.discover(args)) };
    },
  };
  return {
    tools: [discover],
    plugin: {
      async isToolAvailable(call) {
        await state.refresh();
        const registered = context.registry
          .resolveRunTools(context.resolution)
          .find((def) => def.name === call.name);
        if (!registered) return true; // bundled tools have the separate host authorization gate
        const definition = state
          .available()
          .find((def) => def.name === call.name);
        return (
          !!definition &&
          (definition.exposure !== "deferred" ||
            activation.names.has(definition.name))
        );
      },
      async beforeModelRequest(request) {
        const { scope, policy, activeCeiling } = await state.refresh();
        const initial = context.prompt?.composition;
        if (
          initial?.executionScope &&
          scope &&
          policy &&
          activeCeiling &&
          (initial.approvalMode !== policy.mode ||
            initial.approvalCeiling !== activeCeiling ||
            initial.executionScope.sandboxMode !== scope.sandboxMode)
        ) {
          const update = await executionScopePromptSection.resolve({
            ...initial,
            executionScope: scope,
            approvalMode: policy.mode,
            approvalCeiling: activeCeiling,
            planEnabled: policy.planEnabled,
          });
          request.dynamicSystemContext = [
            request.dynamicSystemContext,
            "本轮权限已更新，后续操作以下列权限为准。",
            update,
          ]
            .filter(Boolean)
            .join("\n");
        }
        const definitions = new Map(
          state.available().map((definition) => [definition.name, definition]),
        );
        const tools = (request.tools ?? []).map((tool) => {
          const definition = definitions.get(tool.name);
          return definition
            ? {
                name: definition.name,
                description: definition.description,
                parameters: structuredClone(definition.parameters),
              }
            : tool;
        });
        const registeredNames = new Set(
          context.registry
            .resolveRunTools(context.resolution)
            .map((definition) => definition.name),
        );
        request.tools = tools.filter((tool) =>
          !definitions.has(tool.name)
            ? !registeredNames.has(tool.name)
            : definitions.get(tool.name)?.exposure !== "deferred",
        );
        request.dynamicTools = tools.filter(
          (tool) =>
            definitions.get(tool.name)?.exposure === "deferred" &&
            activation.names.has(tool.name),
        );
      },
    },
  };
}
