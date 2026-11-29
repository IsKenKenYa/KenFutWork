import { expect, it } from "vitest";
import { instanceSettingsSchema } from "./contracts.js";
import {
  isValidOscillationThresholds,
  normalizeOscillationThresholds,
  resolveGovernanceBool,
  resolveGovernanceEnvOverrides,
  resolveGovernanceNumber,
} from "./governance.js";
import { instanceSettingsUpdateRequestSchema } from "./http.js";

it("模型轮次治理默认、环境兜底、库值优先与护栏", () => {
  const env = resolveGovernanceEnvOverrides({
    KENFUTWORK_AGENT_MAX_TURNS: "70",
  });
  expect(instanceSettingsSchema.parse({ defaultModel: "" }).agentMaxTurns).toBe(
    50,
  );
  expect(resolveGovernanceNumber("agentMaxTurns", undefined, env)).toBe(70);
  expect(resolveGovernanceNumber("agentMaxTurns", 2, env)).toBe(2);
  expect(resolveGovernanceNumber("agentMaxTurns", 0)).toBe(1);
  expect(resolveGovernanceNumber("agentMaxTurns", 501)).toBe(500);
  expect(
    instanceSettingsUpdateRequestSchema.safeParse({ agentMaxTurns: 0 }).success,
  ).toBe(false);
  expect(
    instanceSettingsUpdateRequestSchema.safeParse({ agentMaxTurns: 501 })
      .success,
  ).toBe(false);
  expect(
    instanceSettingsUpdateRequestSchema.parse({ agentMaxTurns: 20 }),
  ).toEqual({ agentMaxTurns: 20 });
});

it("共享震荡阈值校验与调整", () => {
  expect(isValidOscillationThresholds(3, 4)).toBe(true);
  expect(isValidOscillationThresholds(4, 4)).toBe(false);
  expect(isValidOscillationThresholds(5, 4)).toBe(false);
  expect(normalizeOscillationThresholds(3, 5)).toEqual({
    oscillationWarnThreshold: 3,
    oscillationStopThreshold: 5,
  });
  expect(normalizeOscillationThresholds(20, 3)).toEqual({
    oscillationWarnThreshold: 20,
    oscillationStopThreshold: 21,
  });
});

it("引擎治理默认值、环境兜底、读侧护栏与 PATCH 不重置未提供字段", () => {
  expect(instanceSettingsSchema.parse({ defaultModel: "" })).toMatchObject({
    harnessCaptureFullState: false,
    oscillationWarnThreshold: 3,
    oscillationStopThreshold: 4,
    subagentModelOverrides: {},
  });
  const env = resolveGovernanceEnvOverrides({
    KENFUTWORK_HARNESS_CAPTURE_FULL_STATE: "yes",
    KENFUTWORK_OSCILLATION_WARN_THRESHOLD: "21",
    KENFUTWORK_OSCILLATION_STOP_THRESHOLD: "2",
  });
  expect(resolveGovernanceBool("harnessCaptureFullState", undefined, env)).toBe(
    true,
  );
  expect(resolveGovernanceBool("harnessCaptureFullState", false, env)).toBe(
    false,
  );
  expect(
    resolveGovernanceNumber("oscillationWarnThreshold", undefined, env),
  ).toBe(20);
  expect(
    resolveGovernanceNumber("oscillationStopThreshold", undefined, env),
  ).toBe(3);
  expect(resolveGovernanceNumber("oscillationWarnThreshold", 1, env)).toBe(2);
  expect(resolveGovernanceNumber("oscillationStopThreshold", 26, env)).toBe(25);
  expect(instanceSettingsUpdateRequestSchema.parse({})).toEqual({});
  expect(
    instanceSettingsUpdateRequestSchema.safeParse({
      oscillationWarnThreshold: 1,
    }).success,
  ).toBe(false);
  expect(
    instanceSettingsUpdateRequestSchema.safeParse({
      oscillationStopThreshold: 26,
    }).success,
  ).toBe(false);
  expect(
    instanceSettingsUpdateRequestSchema.safeParse({
      subagentModelOverrides: { "": { model: "m" } },
    }).success,
  ).toBe(false);
  expect(
    instanceSettingsUpdateRequestSchema.safeParse({
      subagentModelOverrides: { review: { reasoningLevel: "r".repeat(33) } },
    }).success,
  ).toBe(false);
  const patch = {
    harnessCaptureFullState: true,
    oscillationWarnThreshold: 3,
    oscillationStopThreshold: 4,
    subagentModelOverrides: {
      review: { model: "m", reasoningLevel: "high" },
      planner: {},
    },
  };
  expect(instanceSettingsUpdateRequestSchema.parse(patch)).toEqual(patch);
});

it.each([
  [4, 4],
  [5, 4],
])("拒绝无效振荡阈值 %i >= %i", (warn, stop) => {
  const patch = {
    oscillationWarnThreshold: warn,
    oscillationStopThreshold: stop,
  };
  expect(
    instanceSettingsSchema.safeParse({ defaultModel: "", ...patch }).success,
  ).toBe(false);
  expect(instanceSettingsUpdateRequestSchema.safeParse(patch).success).toBe(
    false,
  );
});

it("振荡阈值允许单字段 PATCH", () => {
  expect(
    instanceSettingsUpdateRequestSchema.parse({ oscillationWarnThreshold: 8 }),
  ).toEqual({ oscillationWarnThreshold: 8 });
  expect(
    instanceSettingsUpdateRequestSchema.parse({ oscillationStopThreshold: 3 }),
  ).toEqual({ oscillationStopThreshold: 3 });
});
