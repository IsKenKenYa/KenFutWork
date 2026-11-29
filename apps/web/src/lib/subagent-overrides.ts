import type { InstanceSettings, ModelInfo } from "@kenfutwork/shared";

export type SubagentModelOverrides = InstanceSettings["subagentModelOverrides"];

export const DEFAULT_REASONING_EFFORTS = [
  "low",
  "medium",
  "high",
  "xhigh",
] as const;

export interface RoleSelectOption {
  value: string;
  label: string;
}

/** 按角色合并模型与思考档位覆盖；两项均为空时移除该角色，其余角色保持原样。 */
export function updateSubagentRoleOverride(
  overrides: SubagentModelOverrides,
  roleName: string,
  patch: { model?: string; reasoningLevel?: string },
): SubagentModelOverrides {
  const next: SubagentModelOverrides = { ...overrides };
  const current = next[roleName];
  const model =
    patch.model !== undefined ? patch.model : (current?.model ?? "");
  const reasoningLevel =
    patch.reasoningLevel !== undefined
      ? patch.reasoningLevel
      : (current?.reasoningLevel ?? "");

  if (!model && !reasoningLevel) {
    delete next[roleName];
    return next;
  }

  next[roleName] = {
    ...(model ? { model } : {}),
    ...(reasoningLevel ? { reasoningLevel } : {}),
  };
  return next;
}

/** 构造角色模型下拉选项；已保存但不在当前目录中的模型保留为失效项以便回显。 */
export function resolveRoleModelOptions(
  models: readonly ModelInfo[],
  currentModel: string,
): RoleSelectOption[] {
  const options: RoleSelectOption[] = models.map((model) => ({
    value: model.id,
    label: model.name,
  }));
  if (currentModel && !models.some((model) => model.id === currentModel)) {
    options.unshift({
      value: currentModel,
      label: `${currentModel}（不可用）`,
    });
  }
  return options;
}

/** 构造角色思考档位选项：优先取已选模型声明，缺席时使用通用四档并保留历史值。 */
export function resolveRoleReasoningOptions(
  models: readonly ModelInfo[],
  currentModel: string,
  currentReasoningLevel: string,
): RoleSelectOption[] {
  const selected = currentModel
    ? models.find((model) => model.id === currentModel)
    : undefined;
  const declared = selected?.reasoningEfforts;
  const base: readonly string[] =
    declared && declared.length > 0 ? declared : DEFAULT_REASONING_EFFORTS;
  const values =
    currentReasoningLevel && !base.includes(currentReasoningLevel)
      ? [currentReasoningLevel, ...base]
      : [...base];
  return values.map((value) => ({ value, label: value }));
}
