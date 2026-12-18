import type { WorkOfficeToolId } from "@kenfutwork/shared";
import type { ExecutionScopeHandle } from "../execution/scope-service.js";
import type { OfficeToolCommands } from "../work/office-tools.js";

export type OfficeDocumentFormat = "docx" | "xlsx" | "pptx" | "pdf";

/** `png` / `jpg` 只用于 PDF 转图片（Poppler 的 pdftoppm）。 */
export type OfficeConvertFormat =
  | "pdf"
  | "docx"
  | "xlsx"
  | "pptx"
  | "html"
  | "txt"
  | "md"
  | "csv"
  | "json"
  | "png"
  | "jpg";

export interface OfficeSheetSummary {
  name: string;
  rowCount: number;
  columnCount: number;
  previewCsv?: string;
}

export interface OfficeMetadata {
  title?: string;
  author?: string;
  creator?: string;
  subject?: string;
  createdAt?: string;
  modifiedAt?: string;
}

export interface OfficeInspectInput {
  filePath: string;
  maxPreviewChars?: number | undefined;
}

export interface OfficeInspectResult {
  filePath: string;
  fileName: string;
  format: OfficeDocumentFormat;
  sizeBytes: number;
  pageCount?: number;
  slideCount?: number;
  sheetCount?: number;
  sheets?: OfficeSheetSummary[];
  metadata: OfficeMetadata;
  textPreview: string;
  truncated: boolean;
  warnings: string[];
}

export interface OfficeConvertInput {
  sourcePath: string;
  targetPath: string;
  overwrite?: boolean | undefined;
  sheetName?: string | undefined;
  /** PDF 转图片时取第几页（从 1 开始，默认第 1 页）。 */
  page?: number | undefined;
}

export interface OfficeConvertResult {
  sourcePath: string;
  targetPath: string;
  sourceFormat: string;
  targetFormat: string;
  converter:
    | "libreoffice"
    | "mammoth"
    | "xlsx"
    | "pdfjs-dist"
    | "xml-dom"
    | "pandoc"
    | "poppler";
  sizeBytes: number;
}

/**
 * `office_pdf`：qpdf 的 PDF 整理操作（合并 / 拆分 / 加密 / 解密 / 修复）。
 * 输出一律写到新文件，源文件不改。
 */
export interface OfficePdfInput {
  action: "merge" | "split" | "encrypt" | "decrypt" | "repair";
  targetPath: string;
  /** merge 之外的动作用的源文件。 */
  sourcePath?: string | undefined;
  /** merge 的输入文件，按给出的顺序拼接。 */
  sourcePaths?: string[] | undefined;
  /** split：保留的页码，如 `1-3,7`。 */
  pages?: string | undefined;
  /** encrypt：打开密码；decrypt：原密码。 */
  userPassword?: string | undefined;
  /** encrypt：权限密码，省略时与打开密码相同。 */
  ownerPassword?: string | undefined;
  overwrite?: boolean | undefined;
}

export interface OfficePdfResult {
  action: OfficePdfInput["action"];
  sourcePaths: string[];
  targetPath: string;
  sizeBytes: number;
}

export type ExecFileFn = (
  file: string,
  args: readonly string[],
  options: {
    timeoutMs: number;
    signal?: AbortSignal | undefined;
    env?: NodeJS.ProcessEnv | undefined;
  },
) => Promise<{ stdout: string; stderr: string }>;

/**
 * 办公命令行工具的解析缝：按偏好返回 Agent 该用的命令表（内置副本或电脑上
 * 已安装的那一份）；null 表示这台机器上没有这个工具。
 */
export interface OfficeToolResolver {
  resolve(toolId: WorkOfficeToolId): Promise<OfficeToolCommands | null>;
}

export interface OfficeKitServiceOptions {
  /** 可选覆盖命令执行器与 soffice 搜索路径（默认自动探测系统 soffice/libreoffice）。 */
  execFileFn?: ExecFileFn | undefined;
  sofficeCandidates?: readonly string[] | undefined;
  conversionTimeoutMs?: number | undefined;
  /** 办公命令行工具解析；不传时只能用电脑上的 soffice，其余外部工具不可用。 */
  officeTools?: OfficeToolResolver | undefined;
}

export interface OfficeKitService {
  inspect(
    scopeHandle: ExecutionScopeHandle | undefined,
    input: OfficeInspectInput,
    signal?: AbortSignal,
  ): Promise<OfficeInspectResult>;
  convert(
    scopeHandle: ExecutionScopeHandle | undefined,
    input: OfficeConvertInput,
    signal?: AbortSignal,
  ): Promise<OfficeConvertResult>;
  pdf(
    scopeHandle: ExecutionScopeHandle | undefined,
    input: OfficePdfInput,
    signal?: AbortSignal,
  ): Promise<OfficePdfResult>;
}
