import type { ModelInfo } from "@kenfutwork/shared";
import { describe, expect, it } from "vitest";
import {
  DEFAULT_REASONING_EFFORTS,
  resolveRoleModelOptions,
  resolveRoleReasoningOptions,
  updateSubagentRoleOverride,
} from "../src/lib/subagent-overrides";

const MODELS: ModelInfo[] = [
  {
    id: "inst-1:deepseek-flash",
    name: "DeepSeek Flash",
    provider: "inst-1",
    reasoningEfforts: ["low", "high"],
  },
  {
    id: "inst-2:gpt-6.2-sol",
    name: "GPT 6.2 Sol",
    provider: "inst-2",
  },
];

describe("子智能体角色覆盖纯函数", () => {
  it("更新单个角色时保留其它角色覆盖，并联合保留模型与思考档位", () => {
    const initial = {
      reviewer: { model: "inst-2:gpt-6.2-sol", reasoningLevel: "high" },
    };
    const withModel = updateSubagentRoleOverride(initial, "explore", {
      model: "inst-1:deepseek-flash",
    });
    expect(withModel).toEqual({
      reviewer: { model: "inst-2:gpt-6.2-sol", reasoningLevel: "high" },
      explore: { model: "inst-1:deepseek-flash" },
    });

    const withReasoning = updateSubagentRoleOverride(withModel, "explore", {
      reasoningLevel: "low",
    });
    expect(withReasoning).toEqual({
      reviewer: { model: "inst-2:gpt-6.2-sol", reasoningLevel: "high" },
      explore: { model: "inst-1:deepseek-flash", reasoningLevel: "low" },
    });
  });

  it("清空模型时保留思考档位；两项均清空时删除该角色键", () => {
    const start = {
      explore: { model: "inst-1:deepseek-flash", reasoningLevel: "high" },
      reviewer: { model: "inst-2:gpt-6.2-sol" },
    };
    const clearedModel = updateSubagentRoleOverride(start, "explore", {
      model: "",
    });
    expect(clearedModel).toEqual({
      explore: { reasoningLevel: "high" },
      reviewer: { model: "inst-2:gpt-6.2-sol" },
    });

    const clearedBoth = updateSubagentRoleOverride(clearedModel, "explore", {
      reasoningLevel: "",
    });
    expect(clearedBoth).toEqual({
      reviewer: { model: "inst-2:gpt-6.2-sol" },
    });
  });

  it("已保存模型被删除或改名时保留不可用回显项", () => {
    expect(resolveRoleModelOptions(MODELS, "deleted:old-model")[0]).toEqual({
      value: "deleted:old-model",
      label: "deleted:old-model（不可用）",
    });
    expect(
      resolveRoleModelOptions(MODELS, "inst-1:deepseek-flash"),
    ).toHaveLength(2);
  });

  it("思考档位优先取所选模型声明，缺席时回退通用档位并保留历史值", () => {
    expect(
      resolveRoleReasoningOptions(MODELS, "inst-1:deepseek-flash", ""),
    ).toEqual([
      { value: "low", label: "low" },
      { value: "high", label: "high" },
    ]);
    expect(
      resolveRoleReasoningOptions(MODELS, "inst-2:gpt-6.2-sol", ""),
    ).toEqual(
      DEFAULT_REASONING_EFFORTS.map((value) => ({ value, label: value })),
    );
    expect(
      resolveRoleReasoningOptions(MODELS, "inst-1:deepseek-flash", "xhigh"),
    ).toEqual([
      { value: "xhigh", label: "xhigh" },
      { value: "low", label: "low" },
      { value: "high", label: "high" },
    ]);
  });
});
