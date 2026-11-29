import { expect, it } from "vitest";
import { instanceSettingsSchema } from "./contracts.js";
import {
  resolveGovernanceBool,
  resolveGovernanceEnvOverrides,
  resolveGovernanceNumber,
} from "./governance.js";
import { instanceSettingsUpdateRequestSchema } from "./http.js";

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
