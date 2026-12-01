import { z } from "zod";
import type { PluginDefinition } from "../../kernel/types.js";
import { createDeliverablesService } from "./service.js";

export const presentDeliverableSchema = z.object({
  file_path: z
    .string()
    .trim()
    .min(1, "file_path 不能为空")
    .describe("要向用户呈交的文件路径（支持相对当前任务目录或绝对路径）"),
  title: z.string().trim().optional().describe("可选：交付物展示标题"),
  summary: z.string().trim().optional().describe("可选：交付物简短说明"),
});

export const DELIVERABLES_PROMPT = [
  "## 交付物呈交（present_deliverable）",
  "当生成分析报告、代码补丁包、图表、文档或导出文件时，调用 `present_deliverable`（传入 `file_path`、可选 `title` 与 `summary`）向用户正式呈交结构化交付物卡片。",
].join("\n");

/**
 * 交付物呈现插件：提供 `present_deliverable` 只读工具与系统提示段，
 * 让 Code / Design / Work 模式产出的文件以结构化元信息卡片呈现给用户。
 */
export function createDeliverablesPlugin(): PluginDefinition {
  return {
    name: "deliverables",
    inject: ["tools", "systemPrompt"],
    apply(ctx) {
      const service = createDeliverablesService();

      ctx.get("tools").register({
        name: "present_deliverable",
        description:
          "将当前 Task 授权目录内生成的报告、补丁包、图表、文档或导出文件以结构化交付物卡片元信息正式呈交给用户（只读校验，不修改文件内容）。",
        scope: "shared",
        exposure: "core",
        access: "read",
        zodSchema: presentDeliverableSchema,
        parameters: z.toJSONSchema(presentDeliverableSchema),
        execute: async (args, execCtx) => {
          const parsed = presentDeliverableSchema.parse(args);
          return service.presentDeliverable(
            execCtx.scopeHandle,
            {
              filePath: parsed.file_path,
              title: parsed.title,
              summary: parsed.summary,
            },
            execCtx.signal,
          );
        },
      });

      ctx.get("systemPrompt").register({
        name: "tools.deliverables",
        order: 110,
        scope: "always",
        resolve: () => DELIVERABLES_PROMPT,
      });
    },
  };
}
