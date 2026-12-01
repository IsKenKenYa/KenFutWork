import { z } from "zod";
import type { PluginDefinition } from "../../kernel/types.js";
import { createDesignStudioService } from "./service.js";

export const designLintSchema = z.object({
  file_path: z
    .string()
    .trim()
    .min(1, "file_path 不能为空")
    .describe("要检查的 HTML 或 CSS 原型文件路径（位于当前 Task 授权目录内）"),
  tokens_path: z
    .string()
    .trim()
    .optional()
    .describe("可选：额外的设计令牌 CSS 文件路径，用于校验 CSS 变量引用"),
});

export const DESIGN_STUDIO_PROMPT = [
  "## 设计工作室工作流（design_lint）",
  "构建 HTML/CSS 交互原型或执行设计到代码转换时，遵循以下闭环：",
  "1. 使用语义化 CSS 变量令牌、响应式视口与流式布局生成原型；",
  "2. 生成或修改后，调用 `design_lint` 对入口 HTML/CSS 进行静态设计质量预检（视口、对比度、溢出风险、本地图片断链、无障碍标注、空交互按钮与未定义 CSS 变量），并逐项修复报错；",
  "3. 结合浏览器预览确认实际呈现效果后再进入设计到代码实现，必要时调用 `present_deliverable` 呈交最终设计产物。",
].join("\n");

/**
 * Design 工作室插件：注册只读工具 `design_lint` 与设计质量工作流提示段。
 */
export function createDesignStudioPlugin(): PluginDefinition {
  return {
    name: "design-studio",
    inject: ["tools", "systemPrompt"],
    apply(ctx) {
      const service = createDesignStudioService();

      ctx.get("tools").register({
        name: "design_lint",
        description:
          "对授权目录内的 HTML/CSS 设计原型做静态设计质量预检（检查视口 meta、对比度与固定宽度溢出、本地图片断链、无障碍 alt/aria-label、空交互按钮与未定义 CSS 变量引用），输出带行号的结构化问题清单。",
        scope: "shared",
        exposure: "core",
        access: "read",
        zodSchema: designLintSchema,
        parameters: z.toJSONSchema(designLintSchema),
        execute: async (args, execCtx) => {
          const parsed = designLintSchema.parse(args);
          return service.lint(
            execCtx.scopeHandle,
            {
              filePath: parsed.file_path,
              tokensPath: parsed.tokens_path,
            },
            execCtx.signal,
          );
        },
      });

      ctx.get("systemPrompt").register({
        name: "tools.designStudio",
        order: 116,
        scope: "always",
        resolve: () => DESIGN_STUDIO_PROMPT,
      });
    },
  };
}
