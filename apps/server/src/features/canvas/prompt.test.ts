import { expect, it } from "vitest";
import { canvasSelectionPromptSection, DESIGN_MODE_PROMPT } from "./prompt.js";

it("选区提示只消费已冻结输入，后续界面选择不进入本Run上下文", async () => {
  const selected = [
    {
      id: "frozen-element",
      type: "text",
      position: { x: 10, y: 20 },
      size: { width: 30, height: 40 },
      data: { label: "frozen-element" },
    },
  ];
  const frozen = structuredClone({
    preset: "design" as const,
    canvasId: "original-canvas",
    selectedCanvasElements: selected,
  });
  selected[0]!.id = "later-ui-selection";
  const text = await canvasSelectionPromptSection.resolve({
    preset: "design",
    execution: { workContext: frozen },
  });
  expect(text).toContain('canvas_id="original-canvas"');
  expect(text).toContain("frozen-element");
  expect(text).not.toContain("later-ui-selection");
  expect(text).toContain("不授予文件目录权限");
});

it("DESIGN_MODE_PROMPT 包含阶段化创作制片工作流与视觉一致性规范", () => {
  expect(DESIGN_MODE_PROMPT).toContain("阶段化制片流程");
  expect(DESIGN_MODE_PROMPT).toContain("ref_id");
  expect(DESIGN_MODE_PROMPT).toContain("referenceBindings");
  expect(DESIGN_MODE_PROMPT).toContain("reorder_refs");
  expect(DESIGN_MODE_PROMPT).toContain("角色与视觉一致性准则");
  expect(DESIGN_MODE_PROMPT).toContain("set_style_lock");
  expect(DESIGN_MODE_PROMPT).toContain("set_motion");
  expect(DESIGN_MODE_PROMPT).toContain("export_motion_recipe");
  expect(DESIGN_MODE_PROMPT).toContain("Motion.md");
  expect(DESIGN_MODE_PROMPT).toContain("算力消耗门禁");
});
