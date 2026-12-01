import type { ExecutionScopeHandle } from "../execution/scope-service.js";

export type OfficeDocumentFormat = "docx" | "xlsx" | "pptx" | "pdf";

export type OfficeConvertFormat =
  | "pdf"
  | "docx"
  | "xlsx"
  | "pptx"
  | "html"
  | "txt"
  | "md"
  | "csv"
  | "json";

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
}

export interface OfficeConvertResult {
  sourcePath: string;
  targetPath: string;
  sourceFormat: string;
  targetFormat: string;
  converter: "libreoffice" | "mammoth" | "xlsx" | "pdfjs-dist" | "xml-dom";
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

export interface OfficeKitServiceOptions {
  /** 可选覆盖命令执行器与 soffice 搜索路径（默认自动探测系统 soffice/libreoffice）。 */
  execFileFn?: ExecFileFn | undefined;
  sofficeCandidates?: readonly string[] | undefined;
  conversionTimeoutMs?: number | undefined;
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
}
