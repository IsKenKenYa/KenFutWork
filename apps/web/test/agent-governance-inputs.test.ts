import { instanceSettingsSchema } from "@kenfutwork/shared";
import { describe, expect, it } from "vitest";
import {
  governanceInputValues,
  parseAgentGovernanceInputs,
  selectAgentGovernanceSettings,
  validateAgentGovernanceInputs,
} from "../src/lib/agent-governance-settings";

const settings = () =>
  instanceSettingsSchema.parse({
    defaultModel: "",
    compactKeepMessages: 2,
    compactFallbackKeepMessages: 3,
  });

describe("公开治理表单输入与真实响应选择", () => {
  it("解析完整整数，保留两项独立目标与其余设置", () => {
    const selected = selectAgentGovernanceSettings(settings());
    const values = governanceInputValues(selected);
    values.compactKeepMessages = " 7 ";
    values.compactFallbackKeepMessages = "9";
    expect(parseAgentGovernanceInputs(values, true)).toEqual({
      ...selected,
      compactKeepMessages: 7,
      compactFallbackKeepMessages: 9,
      llmInfiniteRetry: true,
    });
  });

  it("小数、空值、越界和错误数字不会被parseInt截断后提交", () => {
    const selected = selectAgentGovernanceSettings(settings());
    for (const value of ["2.5", "", " ", "0", "-1", "10001", "2oops"]) {
      for (const key of [
        "compactKeepMessages",
        "compactFallbackKeepMessages",
      ] as const) {
        const values = governanceInputValues(selected);
        values[key] = value;
        expect(parseAgentGovernanceInputs(values, false)).toBeNull();
      }
    }
  });

  it("画布导出预算保留合法整数，拒绝空值、小数、零与越界", () => {
    const selected = selectAgentGovernanceSettings(settings());
    expect(selected.canvasExportMaxBytes).toBe(268_435_456);
    for (const value of ["1024", " 268435456 ", "1073741824"]) {
      const values = governanceInputValues(selected);
      values.canvasExportMaxBytes = value;
      expect(parseAgentGovernanceInputs(values, false)).toEqual({
        ...selected,
        canvasExportMaxBytes: Number(value),
      });
    }
    for (const value of [
      "",
      " ",
      "0",
      "-1",
      "1023",
      "1024.5",
      "1073741825",
      "256MiB",
    ]) {
      const values = governanceInputValues(selected);
      values.canvasExportMaxBytes = value;
      expect(parseAgentGovernanceInputs(values, false)).toBeNull();
    }
  });

  it("会话存储治理参数保留合法整数，拒绝空值、小数与越界", () => {
    const selected = selectAgentGovernanceSettings(settings());
    expect(selected.harnessContentOffloadBytes).toBe(65_536);
    expect(selected.harnessSessionWarnBytes).toBe(104_857_600);
    expect(selected.harnessOrphanGraceMs).toBe(86_400_000);
    expect(selected.harnessGcBatchSize).toBe(256);
    expect(selected.harnessGcIntervalMs).toBe(3_600_000);

    const validValues = governanceInputValues(selected);
    validValues.harnessContentOffloadBytes = "1024";
    validValues.harnessSessionWarnBytes = "1048576";
    validValues.harnessOrphanGraceMs = "60000";
    validValues.harnessGcBatchSize = "4096";
    validValues.harnessGcIntervalMs = "86400000";
    expect(parseAgentGovernanceInputs(validValues, false)).toEqual({
      ...selected,
      harnessContentOffloadBytes: 1_024,
      harnessSessionWarnBytes: 1_048_576,
      harnessOrphanGraceMs: 60_000,
      harnessGcBatchSize: 4_096,
      harnessGcIntervalMs: 86_400_000,
    });

    const invalidCases: Array<[keyof typeof selected, string]> = [
      ["harnessContentOffloadBytes", "1023"],
      ["harnessContentOffloadBytes", "1048577"],
      ["harnessSessionWarnBytes", "1048575"],
      ["harnessOrphanGraceMs", "59999"],
      ["harnessGcBatchSize", "0"],
      ["harnessGcBatchSize", "4097"],
      ["harnessGcIntervalMs", "59999"],
      ["harnessGcIntervalMs", "86400001"],
      ["harnessGcBatchSize", "12.5"],
      ["harnessContentOffloadBytes", ""],
    ];
    for (const [key, value] of invalidCases) {
      if (key === "llmInfiniteRetry" || key === "harnessCaptureFullState")
        continue;
      const values = governanceInputValues(selected);
      values[key] = value;
      expect(parseAgentGovernanceInputs(values, false)).toBeNull();
    }
  });

  it("重复震荡阈值必须满足提示次数小于停止次数，且支持完整调用状态开关与单次运行轮次上限", () => {
    const selected = selectAgentGovernanceSettings(settings());
    expect(selected.oscillationWarnThreshold).toBe(3);
    expect(selected.oscillationStopThreshold).toBe(4);
    expect(selected.agentMaxTurns).toBe(50);
    expect(selected.harnessCaptureFullState).toBe(false);

    const valid = governanceInputValues(selected);
    valid.oscillationWarnThreshold = "4";
    valid.oscillationStopThreshold = "6";
    valid.agentMaxTurns = "80";
    expect(validateAgentGovernanceInputs(valid)).toBeNull();
    expect(parseAgentGovernanceInputs(valid, false, true)).toEqual({
      ...selected,
      oscillationWarnThreshold: 4,
      oscillationStopThreshold: 6,
      agentMaxTurns: 80,
      harnessCaptureFullState: true,
    });

    const invalid = governanceInputValues(selected);
    invalid.oscillationWarnThreshold = "5";
    invalid.oscillationStopThreshold = "5";
    expect(validateAgentGovernanceInputs(invalid)).toBe(
      "死循环提示次数须小于自动停止次数",
    );
    expect(parseAgentGovernanceInputs(invalid, false, false)).toBeNull();
    invalid.oscillationStopThreshold = "4";
    expect(validateAgentGovernanceInputs(invalid)).toBe(
      "死循环提示次数须小于自动停止次数",
    );
    expect(parseAgentGovernanceInputs(invalid, false, false)).toBeNull();

    const badTurns = governanceInputValues(selected);
    badTurns.agentMaxTurns = "0";
    expect(validateAgentGovernanceInputs(badTurns)).toContain(
      "单次运行轮次上限",
    );
    expect(parseAgentGovernanceInputs(badTurns, false, false)).toBeNull();
  });

  it("缺失或非法响应值如实拒绝，不填本地默认当已读取配置", () => {
    for (const key of [
      "compactKeepMessages",
      "compactFallbackKeepMessages",
      "subagentMaxDepth",
      "canvasExportMaxBytes",
      "harnessContentOffloadBytes",
      "harnessSessionWarnBytes",
      "harnessOrphanGraceMs",
      "harnessGcBatchSize",
      "harnessGcIntervalMs",
      "oscillationWarnThreshold",
      "oscillationStopThreshold",
      "agentMaxTurns",
    ] as const) {
      const missing = settings();
      Reflect.deleteProperty(missing, key);
      expect(() => selectAgentGovernanceSettings(missing)).toThrow(
        "实例治理设置响应不完整",
      );
      const invalid = settings();
      invalid[key] = 0.5;
      expect(() => selectAgentGovernanceSettings(invalid)).toThrow(
        "实例治理设置响应不完整",
      );
    }
  });
});
