import {
  AGENT_GOVERNANCE_LIMITS,
  type InstanceSettings,
  isValidOscillationThresholds,
} from "@kenfutwork/shared";

export type AgentGovernanceSettings = Pick<
  InstanceSettings,
  | "subagentMaxDepth"
  | "subagentMaxConcurrency"
  | "llmRequestMaxRetries"
  | "llmInfiniteRetry"
  | "harnessCaptureFullState"
  | "executeTimeoutMs"
  | "agentStreamIdleTimeoutMs"
  | "subagentMaxContinuations"
  | "compactKeepMessages"
  | "compactFallbackKeepMessages"
  | "canvasExportMaxBytes"
  | "harnessContentOffloadBytes"
  | "harnessSessionWarnBytes"
  | "harnessOrphanGraceMs"
  | "harnessGcBatchSize"
  | "harnessGcIntervalMs"
  | "oscillationWarnThreshold"
  | "oscillationStopThreshold"
  | "agentMaxTurns"
  | "taskAutoArchiveScanIntervalMs"
>;
type BooleanKey = "llmInfiniteRetry" | "harnessCaptureFullState";
type NumericKey = Exclude<keyof AgentGovernanceSettings, BooleanKey>;
export type AgentGovernanceInputs = Record<NumericKey, string>;

export const AGENT_GOVERNANCE_FIELDS = [
  {
    key: "subagentMaxDepth",
    label: "子代理派生深度",
  },
  {
    key: "subagentMaxConcurrency",
    label: "后台任务并发上限",
  },
  {
    key: "llmRequestMaxRetries",
    label: "模型请求重试次数",
  },
  {
    key: "executeTimeoutMs",
    label: "命令超时（毫秒）",
  },
  {
    key: "agentStreamIdleTimeoutMs",
    label: "模型流无输出超时（毫秒）",
  },
  {
    key: "subagentMaxContinuations",
    label: "后台任务等待轮数上限",
  },
  {
    key: "compactKeepMessages",
    label: "压缩保留目标（窗口已知）",
  },
  {
    key: "compactFallbackKeepMessages",
    label: "压缩保留目标（窗口未知）",
  },
  {
    key: "canvasExportMaxBytes",
    label: "画布导出上限（字节）",
  },
  {
    key: "harnessContentOffloadBytes",
    label: "大内容外置阈值（字节）",
  },
  {
    key: "harnessSessionWarnBytes",
    label: "会话容量告警（字节）",
  },
  {
    key: "harnessOrphanGraceMs",
    label: "孤儿保留时间（毫秒）",
  },
  {
    key: "harnessGcBatchSize",
    label: "单批回收上限",
  },
  {
    key: "harnessGcIntervalMs",
    label: "回收扫描间隔（毫秒）",
  },
  {
    key: "oscillationWarnThreshold",
    label: "重复震荡提示次数",
  },
  {
    key: "oscillationStopThreshold",
    label: "重复震荡停止次数",
  },
  {
    key: "agentMaxTurns",
    label: "单次运行轮次上限",
  },
  {
    key: "taskAutoArchiveScanIntervalMs",
    label: "自动归档扫描间隔（毫秒）",
  },
] as const satisfies readonly {
  key: NumericKey;
  label: string;
}[];

function validNumber(key: NumericKey, value: number) {
  const { min, max } = AGENT_GOVERNANCE_LIMITS[key];
  return Number.isInteger(value) && value >= min && value <= max;
}

/** 只选择真实响应的治理值，不把未返回的字段补成本地默认。 */
export function selectAgentGovernanceSettings(
  settings: InstanceSettings,
): AgentGovernanceSettings {
  if (
    !settings ||
    typeof settings.llmInfiniteRetry !== "boolean" ||
    typeof settings.harnessCaptureFullState !== "boolean" ||
    !AGENT_GOVERNANCE_FIELDS.every(({ key }) => validNumber(key, settings[key]))
  )
    throw new Error("实例治理设置响应不完整，请重新加载。");
  return {
    ...Object.fromEntries(
      AGENT_GOVERNANCE_FIELDS.map(({ key }) => [key, settings[key]]),
    ),
    llmInfiniteRetry: settings.llmInfiniteRetry,
    harnessCaptureFullState: settings.harnessCaptureFullState,
  } as AgentGovernanceSettings;
}

export function governanceInputValues(
  settings: AgentGovernanceSettings,
): AgentGovernanceInputs {
  return Object.fromEntries(
    AGENT_GOVERNANCE_FIELDS.map(({ key }) => [key, String(settings[key])]),
  ) as AgentGovernanceInputs;
}

export function validateAgentGovernanceInputs(
  inputs: AgentGovernanceInputs,
): string | null {
  const numbers = Object.fromEntries(
    AGENT_GOVERNANCE_FIELDS.map(({ key }) => [
      key,
      inputs[key].trim() ? Number(inputs[key]) : Number.NaN,
    ]),
  ) as Record<NumericKey, number>;
  for (const field of AGENT_GOVERNANCE_FIELDS) {
    if (!validNumber(field.key, numbers[field.key])) {
      const { min, max } = AGENT_GOVERNANCE_LIMITS[field.key];
      return `${field.label}需为 ${min}–${max} 整数`;
    }
  }
  if (
    !isValidOscillationThresholds(
      numbers.oscillationWarnThreshold,
      numbers.oscillationStopThreshold,
    )
  )
    return "重复震荡提示次数须小于停止次数";
  return null;
}

export function parseAgentGovernanceInputs(
  inputs: AgentGovernanceInputs,
  llmInfiniteRetry: boolean,
  harnessCaptureFullState = false,
): AgentGovernanceSettings | null {
  const numbers = Object.fromEntries(
    AGENT_GOVERNANCE_FIELDS.map(({ key }) => [
      key,
      inputs[key].trim() ? Number(inputs[key]) : Number.NaN,
    ]),
  ) as Record<NumericKey, number>;
  if (
    !AGENT_GOVERNANCE_FIELDS.every(({ key }) => validNumber(key, numbers[key]))
  )
    return null;
  if (
    !isValidOscillationThresholds(
      numbers.oscillationWarnThreshold,
      numbers.oscillationStopThreshold,
    )
  )
    return null;
  return { ...numbers, llmInfiniteRetry, harnessCaptureFullState };
}
