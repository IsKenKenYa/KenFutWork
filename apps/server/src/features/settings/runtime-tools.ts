import {
  AGENT_GOVERNANCE_FIELDS,
  AGENT_GOVERNANCE_LIMITS,
  AGENT_GOVERNANCE_PRESETS,
  type AgentGovernanceNumericKey,
  type AgentGovernancePresetId,
  type AgentGovernanceSettings,
  agentGovernancePresetIdSchema,
  buildPresetGovernanceSettings,
  isValidOscillationThresholds,
  matchAgentGovernancePreset,
  selectAgentGovernanceSettings,
} from "@kenfutwork/shared";
import { z } from "zod";
import type {
  DynamicToolEntry,
  ToolDefinition,
  ToolExecutionContext,
} from "../../kernel/types.js";
import type {
  LocalActor,
  LocalInstanceService,
} from "../local-instance/types.js";
import type {
  InstanceSettingsPatch,
  SettingsService,
} from "./settings-service.js";

const MAX_HISTORY_PER_INSTANCE = 20;

const numericPatchShape = Object.fromEntries(
  AGENT_GOVERNANCE_FIELDS.map(({ key }) => {
    const { min, max } = AGENT_GOVERNANCE_LIMITS[key];
    return [key, z.number().int().min(min).max(max).optional()];
  }),
) as Record<AgentGovernanceNumericKey, z.ZodOptional<z.ZodNumber>>;

const runtimeSettingsPatchSchema = z
  .object({
    ...numericPatchShape,
    llmInfiniteRetry: z.boolean().optional(),
    harnessCaptureFullState: z.boolean().optional(),
    defaultHarnessId: z.string().trim().min(1).max(100).optional(),
  })
  .strict();

const readArgsSchema = z.object({}).strict();

const updateArgsSchema = z
  .object({
    preset: agentGovernancePresetIdSchema.optional(),
    patch: runtimeSettingsPatchSchema.optional(),
    restorePrevious: z.boolean().optional(),
    reason: z.string().trim().min(1).max(300),
  })
  .strict()
  .refine(
    (value) =>
      value.restorePrevious === true ||
      value.preset !== undefined ||
      (value.patch !== undefined && Object.keys(value.patch).length > 0),
    {
      message: "请提供 preset、patch 或 restorePrevious: true 之一。",
    },
  );

interface RuntimeSettingsHistoryEntry {
  timestamp: string;
  reason: string;
  preset?: AgentGovernancePresetId | undefined;
  before: AgentGovernanceSettings & { defaultHarnessId: string };
}

function resolveActor(execCtx: ToolExecutionContext): LocalActor | null {
  if (execCtx.actor) return execCtx.actor;
  const instanceId =
    execCtx.instanceId ?? execCtx.scopeHandle?.describe().instanceId;
  if (!instanceId) return null;
  return {
    instanceId,
    accessClientId: "agent-runtime",
  };
}

async function resolveActorAndInstance(
  execCtx: ToolExecutionContext,
  localInstance?: Pick<LocalInstanceService, "resolve">,
): Promise<{ actor: LocalActor; instanceId: string }> {
  const actor = resolveActor(execCtx);
  if (!actor) {
    throw new Error("缺少本机实例上下文，无法读写运行参数。");
  }
  const instanceId =
    execCtx.instanceId ??
    execCtx.scopeHandle?.describe().instanceId ??
    (localInstance
      ? (await localInstance.resolve(actor)).instanceId
      : actor.instanceId);
  return { actor, instanceId };
}

function summarizeUpdate(input: z.infer<typeof updateArgsSchema>): string {
  if (input.restorePrevious) {
    return `还原上一次运行参数（原因：${input.reason}）`;
  }
  const parts: string[] = [];
  if (input.preset) {
    const label =
      AGENT_GOVERNANCE_PRESETS.find((item) => item.id === input.preset)
        ?.label ?? input.preset;
    parts.push(`应用预设「${label}」`);
  }
  if (input.patch) {
    const keys = Object.keys(input.patch);
    if (keys.length > 0) parts.push(`调整 ${keys.join(", ")}`);
  }
  return `${parts.join("，")}（原因：${input.reason}）`;
}

/**
 * 面向 Agent 的运行参数与 Harness 自调节工具：
 * - `runtime_settings_read`：只读查看当前参数、匹配预设、合法区间与自调策略；
 * - `runtime_settings_update`：按 `agentSettingsTuningPolicy` 动态判定审批或免审批执行，
 *   严格限制在安全白名单参数内，绝不触碰权限、沙箱、本机凭据或供应商密钥，并保留回退快照。
 */
export function createRuntimeSettingsToolEntries(deps: {
  settings: Pick<
    SettingsService,
    "getInstanceSettings" | "updateInstanceSettings"
  >;
  localInstance?: Pick<LocalInstanceService, "resolve">;
}): DynamicToolEntry[] {
  const historyByInstance = new Map<string, RuntimeSettingsHistoryEntry[]>();

  const readTool = (): ToolDefinition => ({
    name: "runtime_settings_read",
    scope: "shared",
    exposure: "deferred",
    access: "read",
    description:
      "读取当前实例的 Agent 运行参数、Harness 引擎、推荐预设清单、合法安全区间与 Agent 自调策略。",
    parameters: z.toJSONSchema(readArgsSchema),
    zodSchema: readArgsSchema,
    async execute(_args, execCtx) {
      const { actor, instanceId } = await resolveActorAndInstance(
        execCtx,
        deps.localInstance,
      );
      const current = await deps.settings.getInstanceSettings(
        actor,
        instanceId,
      );
      const governance = selectAgentGovernanceSettings(current);
      const history = historyByInstance.get(instanceId) ?? [];
      const last = history.at(-1);
      return {
        policy: current.agentSettingsTuningPolicy,
        matchedPreset: matchAgentGovernancePreset(governance),
        defaultHarnessId: current.defaultHarnessId,
        settings: governance,
        presets: AGENT_GOVERNANCE_PRESETS.map((preset) => ({
          id: preset.id,
          label: preset.label,
          summary: preset.summary,
          overrides: preset.overrides,
        })),
        limits: Object.fromEntries(
          AGENT_GOVERNANCE_FIELDS.map(({ key, label }) => [
            key,
            { label, ...AGENT_GOVERNANCE_LIMITS[key] },
          ]),
        ),
        canRestore: history.length > 0,
        lastChange: last
          ? {
              timestamp: last.timestamp,
              reason: last.reason,
              preset: last.preset ?? null,
            }
          : null,
      };
    },
  });

  const updateTool = (): ToolDefinition => ({
    name: "runtime_settings_update",
    scope: "shared",
    exposure: "deferred",
    access: "write",
    description:
      "在安全边界内调整 Agent 运行参数或切换推荐预设（轮次、超时、重试、并发、上下文压缩与 Harness 参数），支持一键还原上一次修改。无法改动权限、沙箱或凭据。",
    parameters: z.toJSONSchema(updateArgsSchema),
    zodSchema: updateArgsSchema,
    async resolveApproval(rawArgs, execCtx) {
      const parsed = updateArgsSchema.safeParse(rawArgs);
      if (!parsed.success) {
        return {
          denyReason:
            "运行参数更新请求不合法：只允许调整安全白名单内的运行与 Harness 参数，且必须填写 reason。",
        };
      }
      const { actor, instanceId } = await resolveActorAndInstance(
        execCtx,
        deps.localInstance,
      );
      const current = await deps.settings.getInstanceSettings(
        actor,
        instanceId,
      );
      const summary = summarizeUpdate(parsed.data);
      if (current.agentSettingsTuningPolicy === "read_only") {
        return {
          denyReason:
            "当前 Agent 自调策略为「仅允许读取」，禁止修改运行参数。请在「设置 → 运行参数」中切换策略。",
        };
      }
      if (current.agentSettingsTuningPolicy === "auto_safe_range") {
        return { access: "read", summary };
      }
      return { access: "write", summary };
    },
    async execute(rawArgs, execCtx) {
      const input = updateArgsSchema.parse(rawArgs);
      const { actor, instanceId } = await resolveActorAndInstance(
        execCtx,
        deps.localInstance,
      );
      const current = await deps.settings.getInstanceSettings(
        actor,
        instanceId,
      );
      if (current.agentSettingsTuningPolicy === "read_only") {
        throw new Error(
          "当前 Agent 自调策略为「仅允许读取」，禁止修改运行参数。",
        );
      }

      const stack = historyByInstance.get(instanceId) ?? [];

      if (input.restorePrevious) {
        const previous = stack.pop();
        if (!previous) {
          return {
            ok: false,
            code: "no_history",
            message: "当前没有可还原的历史运行参数快照。",
          };
        }
        const restored = await deps.settings.updateInstanceSettings(
          actor,
          instanceId,
          previous.before,
        );
        const governance = selectAgentGovernanceSettings(restored);
        return {
          ok: true,
          restored: true,
          reason: input.reason,
          matchedPreset: matchAgentGovernancePreset(governance),
          defaultHarnessId: restored.defaultHarnessId,
          settings: governance,
          canRestore: stack.length > 0,
        };
      }

      const beforeGovernance = selectAgentGovernanceSettings(current);
      const nextPatch: InstanceSettingsPatch = {
        ...(input.preset ? buildPresetGovernanceSettings(input.preset) : {}),
        ...(input.patch ?? {}),
      };

      const nextWarn =
        nextPatch.oscillationWarnThreshold ??
        beforeGovernance.oscillationWarnThreshold;
      const nextStop =
        nextPatch.oscillationStopThreshold ??
        beforeGovernance.oscillationStopThreshold;
      if (!isValidOscillationThresholds(nextWarn, nextStop)) {
        throw new Error("死循环提示次数必须小于自动停止次数。");
      }

      stack.push({
        timestamp: new Date().toISOString(),
        reason: input.reason,
        ...(input.preset ? { preset: input.preset } : {}),
        before: {
          ...beforeGovernance,
          defaultHarnessId: current.defaultHarnessId,
        },
      });
      if (stack.length > MAX_HISTORY_PER_INSTANCE) {
        stack.splice(0, stack.length - MAX_HISTORY_PER_INSTANCE);
      }
      historyByInstance.set(instanceId, stack);

      const updated = await deps.settings.updateInstanceSettings(
        actor,
        instanceId,
        nextPatch,
      );
      const governance = selectAgentGovernanceSettings(updated);
      return {
        ok: true,
        policy: updated.agentSettingsTuningPolicy,
        reason: input.reason,
        matchedPreset: matchAgentGovernancePreset(governance),
        changedKeys: Object.keys(nextPatch),
        defaultHarnessId: updated.defaultHarnessId,
        settings: governance,
        canRestore: stack.length > 0,
      };
    },
  });

  return [
    { id: "runtime_settings_read", scope: "shared", resolve: readTool },
    { id: "runtime_settings_update", scope: "shared", resolve: updateTool },
  ];
}
