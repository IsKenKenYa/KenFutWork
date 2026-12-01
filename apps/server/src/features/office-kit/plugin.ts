import { z } from "zod";
import type { PluginDefinition } from "../../kernel/types.js";
import { createOfficeKitService } from "./service.js";

export const officeInspectSchema = z.object({
  file_path: z
    .string()
    .trim()
    .min(1, "file_path 不能为空")
    .describe("要检查的办公文档路径（支持 .docx / .xlsx / .pptx / .pdf）"),
  max_preview_chars: z
    .number()
    .int()
    .min(100)
    .max(50_000)
    .optional()
    .describe("可选：文本预览最大字符数，默认 4000"),
});

export const officeConvertSchema = z.object({
  source_path: z
    .string()
    .trim()
    .min(1, "source_path 不能为空")
    .describe(
      "源文档路径（支持 .md / .html / .txt / .csv / .json / .docx / .xlsx / .pptx / .pdf）",
    ),
  target_path: z
    .string()
    .trim()
    .min(1, "target_path 不能为空")
    .describe(
      "目标文档路径（支持 .pdf / .docx / .xlsx / .pptx / .html / .txt / .md / .csv / .json）",
    ),
  overwrite: z
    .boolean()
    .optional()
    .describe("目标文件已存在时是否允许覆盖，默认 false"),
  sheet_name: z
    .string()
    .trim()
    .optional()
    .describe("可选：表格转换时指定工作表名称"),
});

export const OFFICE_KIT_PROMPT = [
  "## 办公文档处理与交付（office_inspect / office_convert）",
  "处理 `.docx`、`.xlsx`、`.pptx`、`.pdf` 文档时遵循以下顺序：",
  "1. 阅读或修改既有文档前，优先调用 `office_inspect` 获取真实页数、工作表结构、元信息与文本预览；",
  "2. 需要生成 PDF 或跨格式导出时，调用 `office_convert` 在当前 Task 授权目录内转换；若提示缺少 LibreOffice，如实告知用户安装方法；",
  "3. 产出或检查完毕后，务必调用 `present_deliverable` 传入最终文档路径，向用户正式呈交交付物卡片。",
].join("\n");

/**
 * Work Office 文档工具插件：注册 `office_inspect`（只读）与 `office_convert`（写入）
 * 以及对应的系统提示段，让 Work / 共享模式具备可靠的办公文档检查与格式转换能力。
 */
export function createOfficeKitPlugin(): PluginDefinition {
  return {
    name: "office-kit",
    inject: ["tools", "systemPrompt"],
    apply(ctx) {
      const service = createOfficeKitService();
      const tools = ctx.get("tools");

      tools.register({
        name: "office_inspect",
        description:
          "检查授权目录内的 .docx / .xlsx / .pptx / .pdf 办公文档元信息、页数或幻灯片数、工作表结构及文本预览（只读）。",
        scope: "shared",
        exposure: "core",
        access: "read",
        zodSchema: officeInspectSchema,
        parameters: z.toJSONSchema(officeInspectSchema),
        execute: async (args, execCtx) => {
          const parsed = officeInspectSchema.parse(args);
          return service.inspect(
            execCtx.scopeHandle,
            {
              filePath: parsed.file_path,
              maxPreviewChars: parsed.max_preview_chars,
            },
            execCtx.signal,
          );
        },
      });

      tools.register({
        name: "office_convert",
        description:
          "在当前 Task 授权目录内执行办公文档格式转换（如 Markdown/HTML 转 DOCX/PDF，DOCX/XLSX/PPTX 转 PDF 或文本，CSV/JSON 与 XLSX 互转）。",
        scope: "shared",
        exposure: "core",
        access: "write",
        zodSchema: officeConvertSchema,
        parameters: z.toJSONSchema(officeConvertSchema),
        execute: async (args, execCtx) => {
          const parsed = officeConvertSchema.parse(args);
          return service.convert(
            execCtx.scopeHandle,
            {
              sourcePath: parsed.source_path,
              targetPath: parsed.target_path,
              overwrite: parsed.overwrite,
              sheetName: parsed.sheet_name,
            },
            execCtx.signal,
          );
        },
      });

      ctx.get("systemPrompt").register({
        name: "tools.officeKit",
        order: 115,
        scope: "always",
        resolve: () => OFFICE_KIT_PROMPT,
      });
    },
  };
}
