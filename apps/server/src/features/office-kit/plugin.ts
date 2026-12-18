import { z } from "zod";
import { resolveDesktopDataDir } from "../../desktop/paths.js";
import type { PluginDefinition } from "../../kernel/types.js";
import {
  readOfficePreferences,
  resolveOfficeTool,
  workOfficeToolsDir,
} from "../work/office-tools.js";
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
      "目标文档路径（支持 .pdf / .docx / .xlsx / .pptx / .html / .txt / .md / .csv / .json / .png / .jpg）",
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
  page: z
    .number()
    .int()
    .min(1)
    .optional()
    .describe("可选：PDF 转图片时取第几页（从 1 开始），默认第 1 页"),
});

export const officePdfSchema = z.object({
  action: z
    .enum(["merge", "split", "encrypt", "decrypt", "repair"])
    .describe(
      "merge 合并 / split 按页码范围拆分 / encrypt 加密 / decrypt 解密 / repair 修复结构并重新写出",
    ),
  target_path: z
    .string()
    .trim()
    .min(1, "target_path 不能为空")
    .describe("输出 PDF 路径（一律写新文件，源文件不改）"),
  source_path: z
    .string()
    .trim()
    .optional()
    .describe("源 PDF 路径（merge 之外的动作用）"),
  source_paths: z
    .array(z.string().trim().min(1))
    .min(1)
    .max(50)
    .optional()
    .describe("merge：按给出顺序拼接的多个 PDF 路径"),
  pages: z
    .string()
    .trim()
    .optional()
    .describe("split：保留的页码范围，如 1-3,7"),
  user_password: z
    .string()
    .max(256)
    .optional()
    .describe("encrypt：打开密码（必填）；decrypt：原密码"),
  owner_password: z
    .string()
    .max(256)
    .optional()
    .describe("encrypt：权限密码，省略时与打开密码相同"),
  overwrite: z
    .boolean()
    .optional()
    .describe("目标文件已存在时是否允许覆盖，默认 false"),
});

export const OFFICE_KIT_PROMPT = [
  "## 办公文档处理与交付（office_inspect / office_convert / office_pdf）",
  "处理 `.docx`、`.xlsx`、`.pptx`、`.pdf` 文档时遵循以下顺序：",
  "1. 阅读或修改既有文档前，优先调用 `office_inspect` 获取真实页数、工作表结构、元信息与文本预览；",
  "2. 需要生成 PDF 或跨格式导出时，调用 `office_convert` 在当前 Task 授权目录内转换；PDF 转图片也用它（目标 `.png` / `.jpg`）；",
  "3. 合并、拆分、加密、解密或修复 PDF 时调用 `office_pdf`；",
  "4. 若提示某个工具不可用，如实告知用户在工作台「Work 引擎」的办公工具里安装内置版本；",
  "5. 产出或检查完毕后，务必调用 `present_deliverable` 传入最终文档路径，向用户正式呈交交付物卡片。",
].join("\n");

/**
 * Work Office 文档工具插件：注册 `office_inspect`（只读）、`office_convert` 与
 * `office_pdf`（写入）以及对应的系统提示段，让 Work / 共享模式具备可靠的办公文档
 * 检查与格式转换能力。外部命令行工具（qpdf / Pandoc / Poppler / LibreOffice）经
 * 办公工具解析缝取得：内置副本或电脑上已安装的那一份。
 */
export function createOfficeKitPlugin(): PluginDefinition {
  return {
    name: "office-kit",
    inject: ["tools", "systemPrompt"],
    apply(ctx) {
      // 托管副本与偏好都在实例数据目录下（与 Work 宿主同一口径）。
      const toolsDir = workOfficeToolsDir(
        resolveDesktopDataDir({
          env: { KENFUTWORK_DATA_DIR: ctx.env.desktopDataDir },
        }),
      );
      const service = createOfficeKitService({
        officeTools: {
          resolve: async (toolId) => {
            const preferences = await readOfficePreferences(toolsDir);
            return resolveOfficeTool({
              toolsDir,
              toolId,
              preferBundled: preferences.preferBundled[toolId],
            });
          },
        },
      });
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
          "在当前 Task 授权目录内执行办公文档格式转换（如 Markdown/HTML 转 DOCX/PDF，DOCX/XLSX/PPTX 转 PDF 或文本，CSV/JSON 与 XLSX 互转，PDF 转图片）。",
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
              page: parsed.page,
            },
            execCtx.signal,
          );
        },
      });

      tools.register({
        name: "office_pdf",
        description:
          "在当前 Task 授权目录内整理 PDF：合并多个文件、按页码范围拆分、加密、解密、修复结构并重新写出。输出写新文件，源文件不改。",
        scope: "shared",
        exposure: "core",
        access: "write",
        zodSchema: officePdfSchema,
        parameters: z.toJSONSchema(officePdfSchema),
        execute: async (args, execCtx) => {
          const parsed = officePdfSchema.parse(args);
          return service.pdf(
            execCtx.scopeHandle,
            {
              action: parsed.action,
              targetPath: parsed.target_path,
              sourcePath: parsed.source_path,
              sourcePaths: parsed.source_paths,
              pages: parsed.pages,
              userPassword: parsed.user_password,
              ownerPassword: parsed.owner_password,
              overwrite: parsed.overwrite,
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
