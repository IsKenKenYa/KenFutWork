import { execFile as nodeExecFile } from "node:child_process";
import { constants as fsConstants } from "node:fs";
import {
  access,
  copyFile,
  type FileHandle,
  mkdir,
  mkdtemp,
  open,
  readFile,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, extname, join } from "node:path";
import { pathToFileURL } from "node:url";
import type { DOMParser as XmlDomParser } from "@xmldom/xmldom";
import { strFromU8, unzipSync } from "fflate";
import type { WorkBook } from "xlsx";
import type { ExecutionScopeHandle } from "../execution/scope-service.js";
import { defaultSofficeCandidates } from "../work/office-tools.js";
import {
  docxToMarkdownWithPandoc,
  isValidPageRange,
  renderPdfPageWithPoppler,
  runPdfOperationWithQpdf,
} from "./cli-tools.js";

// 重型文档解析库按需懒加载：服务端冷启动不加载 pdfjs / xlsx / mammoth / xmldom / marked。
let xmlDomPromise: Promise<typeof import("@xmldom/xmldom")> | null = null;
const loadXmlDom = () => {
  xmlDomPromise ??= import("@xmldom/xmldom");
  return xmlDomPromise;
};
let mammothPromise: Promise<typeof import("mammoth")> | null = null;
const loadMammoth = async (): Promise<typeof import("mammoth")> => {
  mammothPromise ??= import("mammoth").then((mod) => {
    const maybeDefault = (mod as unknown as { default?: typeof mod }).default;
    return maybeDefault ?? mod;
  });
  return mammothPromise;
};
let markedPromise: Promise<typeof import("marked")> | null = null;
const loadMarked = () => {
  markedPromise ??= import("marked");
  return markedPromise;
};
let pdfJsPromise: Promise<
  typeof import("pdfjs-dist/legacy/build/pdf.mjs")
> | null = null;
const loadPdfJs = () => {
  pdfJsPromise ??= import("pdfjs-dist/legacy/build/pdf.mjs");
  return pdfJsPromise;
};
let xlsxPromise: Promise<typeof import("xlsx")> | null = null;
const loadXlsx = () => {
  xlsxPromise ??= import("xlsx");
  return xlsxPromise;
};

import type {
  OfficeConvertFormat,
  OfficeConvertResult,
  OfficeDocumentFormat,
  OfficeKitService,
  OfficeKitServiceOptions,
  OfficeMetadata,
  OfficeSheetSummary,
} from "./types.js";

const DEFAULT_MAX_PREVIEW_CHARS = 4000;
const MAX_PREVIEW_CHARS_CEILING = 50_000;
const MAX_OFFICE_FILE_BYTES = 50 * 1024 * 1024;
// OOXML 解压总量上限：只按实际解压的条目累计，压缩比极高的 ZIP 在解压阶段就会耗尽内存
const MAX_UNZIP_BYTES = 100 * 1024 * 1024;
const DEFAULT_CONVERSION_TIMEOUT_MS = 60_000;

const INSPECT_FORMAT_SET = new Set<string>(["docx", "xlsx", "pptx", "pdf"]);
const CONVERT_SOURCE_FORMATS = new Set<string>([
  "docx",
  "xlsx",
  "pptx",
  "pdf",
  "md",
  "markdown",
  "html",
  "htm",
  "txt",
  "csv",
  "json",
]);
const CONVERT_TARGET_FORMATS = new Set<OfficeConvertFormat>([
  "pdf",
  "docx",
  "xlsx",
  "pptx",
  "html",
  "txt",
  "md",
  "csv",
  "json",
  "png",
  "jpg",
]);

function normalizeExt(filePath: string): string {
  return extname(filePath).toLowerCase().replace(/^\./, "");
}

function clampPreviewChars(value: number | undefined): number {
  if (value === undefined || !Number.isFinite(value)) {
    return DEFAULT_MAX_PREVIEW_CHARS;
  }
  return Math.max(100, Math.min(MAX_PREVIEW_CHARS_CEILING, Math.trunc(value)));
}

function normalizeText(text: string): string {
  return text.replace(/\r\n/g, "\n").trim();
}

function truncatePreview(
  text: string,
  maxChars: number,
): { textPreview: string; truncated: boolean } {
  const normalized = normalizeText(text);
  const chars = Array.from(normalized);
  if (chars.length <= maxChars) {
    return { textPreview: normalized, truncated: false };
  }
  return {
    textPreview: `${chars.slice(0, maxChars).join("")}\n...(已截断)`,
    truncated: true,
  };
}

class UnzipLimitExceededError extends Error {
  constructor() {
    super(
      `选中条目解压总量超过 ${MAX_UNZIP_BYTES / 1024 / 1024} MiB 上限，已拒绝处理该文件。`,
    );
    this.name = "UnzipLimitExceededError";
  }
}

/** 只解压需要的 OOXML 条目，并按解压后大小累计拦截高压缩比 ZIP。 */
function unzipSelectedOoxml(
  bytes: Buffer,
  label: "DOCX" | "PPTX",
  keep: (name: string) => boolean,
): Record<string, Uint8Array> {
  let unzippedBytes = 0;
  try {
    return unzipSync(new Uint8Array(bytes), {
      filter: (file) => {
        if (!keep(file.name)) return false;
        unzippedBytes += file.originalSize;
        if (unzippedBytes > MAX_UNZIP_BYTES)
          throw new UnzipLimitExceededError();
        return true;
      },
    });
  } catch (error) {
    if (error instanceof UnzipLimitExceededError) throw error;
    throw new Error(
      `${label} 文件压缩结构损坏：${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

const OOXML_METADATA_ENTRIES = new Set([
  "docProps/core.xml",
  "docProps/app.xml",
]);

const isNeededDocxEntry = (name: string): boolean =>
  name === "word/document.xml" || OOXML_METADATA_ENTRIES.has(name);

const isNeededPptxEntry = (name: string): boolean =>
  /^ppt\/slides\/slide\d+\.xml$/i.test(name) ||
  name === "ppt/presentation.xml" ||
  OOXML_METADATA_ENTRIES.has(name);

function firstTagText(
  doc: ReturnType<XmlDomParser["parseFromString"]>,
  localName: string,
): string | undefined {
  const nodes = doc.getElementsByTagName("*");
  for (let i = 0; i < nodes.length; i += 1) {
    const node = nodes.item(i);
    if (!node) continue;
    const nodeLocal = node.localName ?? node.nodeName.split(":").pop();
    if (nodeLocal === localName) {
      const value = node.textContent?.trim();
      if (value) return value;
    }
  }
  return undefined;
}

async function parseOoxmlMetadata(
  entries: Record<string, Uint8Array>,
): Promise<{
  metadata: OfficeMetadata;
  pageCount?: number | undefined;
}> {
  const { DOMParser } = await loadXmlDom();
  const parser = new DOMParser();
  const metadata: OfficeMetadata = {};
  let pageCount: number | undefined;

  const coreBytes = entries["docProps/core.xml"];
  if (coreBytes) {
    const doc = parser.parseFromString(strFromU8(coreBytes), "text/xml");
    const title = firstTagText(doc, "title");
    const creator = firstTagText(doc, "creator");
    const subject = firstTagText(doc, "subject");
    const createdAt = firstTagText(doc, "created");
    const modifiedAt = firstTagText(doc, "modified");
    if (title) metadata.title = title;
    if (creator) {
      metadata.creator = creator;
      metadata.author = creator;
    }
    if (subject) metadata.subject = subject;
    if (createdAt) metadata.createdAt = createdAt;
    if (modifiedAt) metadata.modifiedAt = modifiedAt;
  }

  const appBytes = entries["docProps/app.xml"];
  if (appBytes) {
    const doc = parser.parseFromString(strFromU8(appBytes), "text/xml");
    const pagesRaw = firstTagText(doc, "Pages");
    if (pagesRaw) {
      const parsed = Number.parseInt(pagesRaw, 10);
      if (Number.isSafeInteger(parsed) && parsed > 0) {
        pageCount = parsed;
      }
    }
  }

  return { metadata, pageCount };
}

function extractSlideIndex(name: string): number {
  const match = /^ppt\/slides\/slide(\d+)\.xml$/i.exec(name);
  return match ? Number.parseInt(match[1] ?? "0", 10) : Number.MAX_SAFE_INTEGER;
}

async function extractPptxSlides(entries: Record<string, Uint8Array>): Promise<{
  slideCount: number;
  text: string;
}> {
  const slideNames = Object.keys(entries)
    .filter((name) => /^ppt\/slides\/slide\d+\.xml$/i.test(name))
    .sort((a, b) => extractSlideIndex(a) - extractSlideIndex(b));
  if (slideNames.length === 0 && !entries["ppt/presentation.xml"]) {
    throw new Error(
      "无效的 PPTX 文件：缺少 ppt/presentation.xml 或幻灯片内容。",
    );
  }
  const { DOMParser } = await loadXmlDom();
  const parser = new DOMParser();
  const sections: string[] = [];
  for (let idx = 0; idx < slideNames.length; idx += 1) {
    const entryName = slideNames[idx];
    if (!entryName) continue;
    const rawBytes = entries[entryName];
    if (!rawBytes) continue;
    const doc = parser.parseFromString(strFromU8(rawBytes), "text/xml");
    const textNodes = doc.getElementsByTagName("*");
    const parts: string[] = [];
    for (let i = 0; i < textNodes.length; i += 1) {
      const node = textNodes.item(i);
      if (!node) continue;
      const local = node.localName ?? node.nodeName.split(":").pop();
      if (local === "t") {
        const text = node.textContent?.trim();
        if (text) parts.push(text);
      }
    }
    sections.push(
      `[幻灯片 ${idx + 1}]${parts.length > 0 ? `\n${parts.join(" ")}` : ""}`,
    );
  }
  return { slideCount: slideNames.length, text: sections.join("\n\n") };
}

async function readAuthorizedBinary(
  scopeHandle: ExecutionScopeHandle | undefined,
  rawPath: string,
  signal?: AbortSignal,
): Promise<{ resolvedPath: string; bytes: Buffer; sizeBytes: number }> {
  const trimmed = rawPath.trim();
  if (!trimmed) {
    throw new Error("文件路径不能为空。");
  }
  if (!scopeHandle) {
    throw new Error(
      "Office 文档操作必须绑定有效的 Task 执行作用域（scopeHandle）。",
    );
  }
  signal?.throwIfAborted();
  const resolvedPath = await scopeHandle.resolvePath(trimmed, "read");
  signal?.throwIfAborted();

  let handle: FileHandle;
  try {
    handle = await open(resolvedPath, "r");
  } catch (error) {
    if (
      error &&
      typeof error === "object" &&
      "code" in error &&
      error.code === "ENOENT"
    ) {
      throw new Error(`找不到目标文档：${trimmed}`);
    }
    throw error;
  }

  try {
    const fileInfo = await handle.stat();
    if (!fileInfo.isFile()) {
      throw new Error(`目标路径必须是普通文件，不能是目录：${trimmed}`);
    }
    if (fileInfo.size > MAX_OFFICE_FILE_BYTES) {
      throw new Error(
        `文档体积超过上限（${Math.round(MAX_OFFICE_FILE_BYTES / (1024 * 1024))} MB）：${trimmed}`,
      );
    }
    if ((await scopeHandle.resolvePath(trimmed, "read")) !== resolvedPath) {
      throw new Error(`文档路径授权复验失败：${trimmed}`);
    }
    const bytes = await handle.readFile();
    signal?.throwIfAborted();
    return { resolvedPath, bytes, sizeBytes: fileInfo.size };
  } finally {
    await handle.close().catch(() => undefined);
  }
}

async function inspectPdfDocument(
  bytes: Buffer,
  maxChars: number | undefined,
  signal?: AbortSignal,
): Promise<{
  pageCount: number;
  metadata: OfficeMetadata;
  text: string;
  truncated: boolean;
}> {
  signal?.throwIfAborted();
  const { getDocument } = await loadPdfJs();
  const task = getDocument({
    data: new Uint8Array(bytes),
    useSystemFonts: true,
    isEvalSupported: false,
    useWorkerFetch: false,
  });
  let destroying: Promise<void> | undefined;
  const abort = () => {
    destroying = task.destroy();
    void destroying.catch(() => {});
  };
  signal?.addEventListener("abort", abort, { once: true });
  if (signal?.aborted) abort();

  const document = await task.promise.catch(async (error) => {
    signal?.removeEventListener("abort", abort);
    await destroying;
    signal?.throwIfAborted();
    throw error;
  });

  try {
    const metadata: OfficeMetadata = {};
    const metaResult = await document
      .getMetadata()
      .catch(() => ({ info: undefined }));
    const info = metaResult?.info as Record<string, unknown> | undefined;
    if (info) {
      if (typeof info.Title === "string" && info.Title.trim()) {
        metadata.title = info.Title.trim();
      }
      if (typeof info.Author === "string" && info.Author.trim()) {
        metadata.author = info.Author.trim();
      }
      if (typeof info.Creator === "string" && info.Creator.trim()) {
        metadata.creator = info.Creator.trim();
      }
      if (typeof info.Subject === "string" && info.Subject.trim()) {
        metadata.subject = info.Subject.trim();
      }
      if (typeof info.CreationDate === "string" && info.CreationDate.trim()) {
        metadata.createdAt = info.CreationDate.trim();
      }
      if (typeof info.ModDate === "string" && info.ModDate.trim()) {
        metadata.modifiedAt = info.ModDate.trim();
      }
    }

    const segments: string[] = [];
    let collectedChars = 0;
    for (let pageNo = 1; pageNo <= document.numPages; pageNo += 1) {
      signal?.throwIfAborted();
      const page = await document.getPage(pageNo);
      try {
        const text = await page.getTextContent();
        const pageText = text.items
          .flatMap((item) => ("str" in item ? [item.str] : []))
          .join(" ")
          .trim();
        if (pageText) {
          const line = `[第 ${pageNo} 页]\n${pageText}`;
          segments.push(line);
          collectedChars += Array.from(line).length;
          if (maxChars !== undefined && collectedChars >= maxChars) break;
        }
      } finally {
        page.cleanup();
      }
    }
    const joined = normalizeText(segments.join("\n\n"));
    // maxChars 未给出时用于完整导出，不做任何截断。
    if (maxChars === undefined) {
      return {
        pageCount: document.numPages,
        metadata,
        text: joined,
        truncated: false,
      };
    }
    const preview = truncatePreview(joined, maxChars);
    return {
      pageCount: document.numPages,
      metadata,
      text: preview.textPreview,
      truncated: preview.truncated,
    };
  } finally {
    signal?.removeEventListener("abort", abort);
    await (destroying ?? document.destroy());
  }
}

function defaultExecFile(
  file: string,
  args: readonly string[],
  options: {
    timeoutMs: number;
    signal?: AbortSignal | undefined;
    env?: NodeJS.ProcessEnv | undefined;
  },
): Promise<{ stdout: string; stderr: string }> {
  return new Promise((resolvePromise, rejectPromise) => {
    nodeExecFile(
      file,
      [...args],
      {
        timeout: options.timeoutMs,
        signal: options.signal,
        env: options.env ?? process.env,
        maxBuffer: 8 * 1024 * 1024,
      },
      (error, stdout, stderr) => {
        if (error) {
          rejectPromise(error);
          return;
        }
        resolvePromise({ stdout, stderr });
      },
    );
  });
}

function missingSofficeMessage(
  sourceFormat: string,
  targetFormat: string,
): string {
  return [
    `未检测到 LibreOffice（soffice）命令行工具，无法执行 ${sourceFormat} → ${targetFormat} 转换。`,
    "请在工作台「Work 引擎」的办公工具里安装内置的 LibreOffice，或自行安装后确保 soffice 可执行：",
    "- macOS：brew install --cask libreoffice",
    "- Windows：winget install TheDocumentFoundation.LibreOffice",
    "- Linux：sudo apt install libreoffice",
  ].join("\n");
}

function wrapHtmlDocument(title: string, bodyHtml: string): string {
  return [
    "<!DOCTYPE html>",
    '<html lang="zh-CN">',
    "<head>",
    '  <meta charset="utf-8">',
    '  <meta name="viewport" content="width=device-width, initial-scale=1.0">',
    `  <title>${title.replace(/[<>&"]/g, "")}</title>`,
    "</head>",
    "<body>",
    bodyHtml,
    "</body>",
    "</html>",
    "",
  ].join("\n");
}

async function formatXlsxInspect(
  bytes: Buffer,
  maxPreviewChars: number,
): Promise<{
  sheetCount: number;
  sheets: OfficeSheetSummary[];
  metadata: OfficeMetadata;
  textPreview: string;
  truncated: boolean;
}> {
  const XLSX = await loadXlsx();
  const workbook = XLSX.read(bytes, { type: "buffer", cellDates: true });
  const metadata: OfficeMetadata = {};
  if (workbook.Props?.Title) metadata.title = String(workbook.Props.Title);
  if (workbook.Props?.Author) metadata.author = String(workbook.Props.Author);
  if (workbook.Props?.Subject) {
    metadata.subject = String(workbook.Props.Subject);
  }
  if (workbook.Props?.CreatedDate) {
    metadata.createdAt = workbook.Props.CreatedDate.toISOString();
  }
  if (workbook.Props?.ModifiedDate) {
    metadata.modifiedAt = workbook.Props.ModifiedDate.toISOString();
  }

  const sheets: OfficeSheetSummary[] = [];
  const previewBlocks: string[] = [];
  for (const name of workbook.SheetNames) {
    const sheet = workbook.Sheets[name];
    if (!sheet) continue;
    const ref = sheet["!ref"];
    let rowCount = 0;
    let columnCount = 0;
    if (ref) {
      const range = XLSX.utils.decode_range(ref);
      rowCount = Math.max(0, range.e.r - range.s.r + 1);
      columnCount = Math.max(0, range.e.c - range.s.c + 1);
    }
    const csv = XLSX.utils.sheet_to_csv(sheet).trim();
    const sheetPreview = truncatePreview(csv, Math.min(1000, maxPreviewChars));
    sheets.push({
      name,
      rowCount,
      columnCount,
      ...(sheetPreview.textPreview
        ? { previewCsv: sheetPreview.textPreview }
        : {}),
    });
    if (csv) {
      previewBlocks.push(`[工作表：${name}]\n${csv}`);
    }
  }
  const preview = truncatePreview(previewBlocks.join("\n\n"), maxPreviewChars);
  return {
    sheetCount: workbook.SheetNames.length,
    sheets,
    metadata,
    textPreview: preview.textPreview,
    truncated: preview.truncated,
  };
}

/** 创建 Office 文档检查与转换服务（依赖成熟解析库与显式外部转换工具检测）。 */
export function createOfficeKitService(
  options: OfficeKitServiceOptions = {},
): OfficeKitService {
  const execFileFn = options.execFileFn ?? defaultExecFile;
  const sofficeCandidates =
    options.sofficeCandidates ?? defaultSofficeCandidates();
  const conversionTimeoutMs =
    options.conversionTimeoutMs ?? DEFAULT_CONVERSION_TIMEOUT_MS;

  async function resolveSofficeBinary(
    signal?: AbortSignal,
  ): Promise<string | null> {
    // 办公工具解析缝优先：内置副本或电脑上已安装的那一份都已在这里判定过。
    const resolved = await options.officeTools?.resolve("libreoffice");
    const resolvedSoffice = resolved?.commands.soffice;
    if (resolvedSoffice) return resolvedSoffice;
    for (const candidate of sofficeCandidates) {
      if (candidate.includes("/") || candidate.includes("\\")) {
        const exists = await access(candidate, fsConstants.X_OK)
          .then(() => true)
          .catch(() => false);
        if (exists) return candidate;
        continue;
      }
      try {
        await execFileFn(candidate, ["--version"], {
          timeoutMs: 5000,
          signal,
        });
        return candidate;
      } catch (error) {
        if (
          error &&
          typeof error === "object" &&
          "code" in error &&
          error.code === "ENOENT"
        ) {
          continue;
        }
        // 非 ENOENT 且非取消（例如执行存在但返回非零），仍继续尝试下一候选。
        if (signal?.aborted) throw error;
      }
    }
    return null;
  }

  async function convertViaLibreOffice(input: {
    sourceFile: string;
    sourceFormat: string;
    targetFormat: OfficeConvertFormat;
    targetPath: string;
    /** overwrite=false 时用排他复制，防并发写入者把产物覆盖。 */
    exclusive: boolean;
    signal?: AbortSignal | undefined;
  }): Promise<OfficeConvertResult> {
    const soffice = await resolveSofficeBinary(input.signal);
    if (!soffice) {
      throw new Error(
        missingSofficeMessage(input.sourceFormat, input.targetFormat),
      );
    }
    const stagingDir = await mkdtemp(join(tmpdir(), "kfw-office-convert-"));
    const userProfileDir = join(stagingDir, "profile");
    const outDir = join(stagingDir, "out");
    await mkdir(userProfileDir, { recursive: true });
    await mkdir(outDir, { recursive: true });

    try {
      let conversionInput = input.sourceFile;
      if (input.sourceFormat === "md" || input.sourceFormat === "markdown") {
        const mdText = await readFile(input.sourceFile, "utf8");
        const { marked } = await loadMarked();
        const renderedHtml = await marked.parse(mdText);
        const tempHtmlPath = join(
          stagingDir,
          `${basename(input.sourceFile, extname(input.sourceFile))}.html`,
        );
        await writeFile(
          tempHtmlPath,
          wrapHtmlDocument(basename(input.sourceFile), renderedHtml),
          "utf8",
        );
        conversionInput = tempHtmlPath;
      }

      const args = [
        "--headless",
        "--norestore",
        `-env:UserInstallation=${pathToFileURL(userProfileDir).href}`,
        "--convert-to",
        input.targetFormat,
        "--outdir",
        outDir,
        conversionInput,
      ];
      await execFileFn(soffice, args, {
        timeoutMs: conversionTimeoutMs,
        signal: input.signal,
      });

      const producedName = `${basename(conversionInput, extname(conversionInput))}.${input.targetFormat}`;
      const producedPath = join(outDir, producedName);
      const producedStat = await stat(producedPath).catch(() => null);
      if (!producedStat?.isFile()) {
        throw new Error(
          `LibreOffice 转换未生成预期的目标文件：${producedName}`,
        );
      }
      await mkdir(dirname(input.targetPath), { recursive: true });
      await copyFile(
        producedPath,
        input.targetPath,
        input.exclusive ? fsConstants.COPYFILE_EXCL : 0,
      );
      const targetStat = await stat(input.targetPath);
      return {
        sourcePath: input.sourceFile,
        targetPath: input.targetPath,
        sourceFormat: input.sourceFormat,
        targetFormat: input.targetFormat,
        converter: "libreoffice",
        sizeBytes: targetStat.size,
      };
    } finally {
      await rm(stagingDir, { recursive: true, force: true }).catch(
        () => undefined,
      );
    }
  }

  const targetExistsError = (rawTarget: string): Error =>
    new Error(`目标文件已存在：${rawTarget}。如需覆盖请设置 overwrite=true。`);
  const isEexist = (error: unknown): boolean =>
    Boolean(
      error &&
        typeof error === "object" &&
        "code" in error &&
        error.code === "EEXIST",
    );

  /** 解析输出位置：目标已存在且未允许覆盖时提前报错，不白做一次转换。 */
  async function resolveTargetForWrite(
    scopeHandle: ExecutionScopeHandle,
    rawTarget: string,
    overwrite: boolean | undefined,
  ): Promise<string> {
    const resolvedTarget = await scopeHandle.resolvePath(rawTarget, "write");
    const targetExists = await stat(resolvedTarget)
      .then(() => true)
      .catch(() => false);
    if (targetExists && overwrite !== true) throw targetExistsError(rawTarget);
    return resolvedTarget;
  }

  /** 写入结果：写之前复验授权；未允许覆盖时用排他创建，并发写同一目标只有一方成功。 */
  async function writeTarget(
    scopeHandle: ExecutionScopeHandle,
    rawTarget: string,
    resolvedTarget: string,
    content: string | Buffer,
    overwrite: boolean | undefined,
  ): Promise<number> {
    if ((await scopeHandle.resolvePath(rawTarget, "write")) !== resolvedTarget)
      throw new Error(`输出路径授权复验失败：${rawTarget}`);
    await mkdir(dirname(resolvedTarget), { recursive: true });
    try {
      await writeFile(
        resolvedTarget,
        content,
        overwrite === true ? undefined : { flag: "wx" },
      );
    } catch (error) {
      if (isEexist(error)) throw targetExistsError(rawTarget);
      throw error;
    }
    return (await stat(resolvedTarget)).size;
  }

  return {
    async inspect(scopeHandle, input, signal) {
      const { resolvedPath, bytes, sizeBytes } = await readAuthorizedBinary(
        scopeHandle,
        input.filePath,
        signal,
      );
      const ext = normalizeExt(resolvedPath);
      if (!INSPECT_FORMAT_SET.has(ext)) {
        throw new Error(
          `不支持的文档格式：.${ext || "未知"}。仅支持 .docx、.xlsx、.pptx、.pdf。`,
        );
      }
      const format = ext as OfficeDocumentFormat;
      const maxPreviewChars = clampPreviewChars(input.maxPreviewChars);
      const fileName = basename(resolvedPath);

      if (format === "pdf") {
        const pdf = await inspectPdfDocument(bytes, maxPreviewChars, signal);
        return {
          filePath: resolvedPath,
          fileName,
          format,
          sizeBytes,
          pageCount: pdf.pageCount,
          metadata: pdf.metadata,
          textPreview: pdf.text,
          truncated: pdf.truncated,
          warnings: [],
        };
      }

      if (format === "docx") {
        const entries = unzipSelectedOoxml(bytes, "DOCX", isNeededDocxEntry);
        if (!entries["word/document.xml"]) {
          throw new Error("无效的 DOCX 文件：缺少 word/document.xml。");
        }
        const meta = await parseOoxmlMetadata(entries);
        const mammoth = await loadMammoth();
        const extracted = await mammoth.extractRawText({ buffer: bytes });
        const preview = truncatePreview(extracted.value, maxPreviewChars);
        return {
          filePath: resolvedPath,
          fileName,
          format,
          sizeBytes,
          ...(meta.pageCount !== undefined
            ? { pageCount: meta.pageCount }
            : {}),
          metadata: meta.metadata,
          textPreview: preview.textPreview,
          truncated: preview.truncated,
          warnings: extracted.messages.map((item) => item.message),
        };
      }

      if (format === "xlsx") {
        const xlsxInfo = await formatXlsxInspect(bytes, maxPreviewChars);
        return {
          filePath: resolvedPath,
          fileName,
          format,
          sizeBytes,
          sheetCount: xlsxInfo.sheetCount,
          sheets: xlsxInfo.sheets,
          metadata: xlsxInfo.metadata,
          textPreview: xlsxInfo.textPreview,
          truncated: xlsxInfo.truncated,
          warnings: [],
        };
      }

      // .pptx
      const entries = unzipSelectedOoxml(bytes, "PPTX", isNeededPptxEntry);
      const meta = await parseOoxmlMetadata(entries);
      const pptx = await extractPptxSlides(entries);
      const preview = truncatePreview(pptx.text, maxPreviewChars);
      return {
        filePath: resolvedPath,
        fileName,
        format: "pptx",
        sizeBytes,
        slideCount: pptx.slideCount,
        metadata: meta.metadata,
        textPreview: preview.textPreview,
        truncated: preview.truncated,
        warnings: [],
      };
    },

    async convert(scopeHandle, input, signal) {
      if (!scopeHandle) {
        throw new Error(
          "Office 文档转换必须绑定有效的 Task 执行作用域（scopeHandle）。",
        );
      }
      const rawSource = input.sourcePath.trim();
      const rawTarget = input.targetPath.trim();
      if (!rawSource || !rawTarget) {
        throw new Error("source_path 和 target_path 均不能为空。");
      }

      const sourceExtRaw = normalizeExt(rawSource);
      const targetExtRaw = normalizeExt(rawTarget);
      if (!CONVERT_SOURCE_FORMATS.has(sourceExtRaw)) {
        throw new Error(`不支持的源文档格式：.${sourceExtRaw || "未知"}。`);
      }
      if (!CONVERT_TARGET_FORMATS.has(targetExtRaw as OfficeConvertFormat)) {
        throw new Error(`不支持的目标文档格式：.${targetExtRaw || "未知"}。`);
      }
      const sourceFormat =
        sourceExtRaw === "markdown"
          ? "md"
          : sourceExtRaw === "htm"
            ? "html"
            : sourceExtRaw;
      const targetFormat = targetExtRaw as OfficeConvertFormat;
      if (sourceFormat === targetFormat) {
        throw new Error("源文档格式与目标格式相同，无需转换。");
      }

      const { resolvedPath: resolvedSource, bytes } =
        await readAuthorizedBinary(scopeHandle, rawSource, signal);
      signal?.throwIfAborted();
      const resolvedTarget = await resolveTargetForWrite(
        scopeHandle,
        rawTarget,
        input.overwrite,
      );
      signal?.throwIfAborted();

      const writeOutput = async (
        content: string | Buffer,
        converter: OfficeConvertResult["converter"],
      ): Promise<OfficeConvertResult> => {
        const sizeBytes = await writeTarget(
          scopeHandle,
          rawTarget,
          resolvedTarget,
          content,
          input.overwrite,
        );
        return {
          sourcePath: resolvedSource,
          targetPath: resolvedTarget,
          sourceFormat,
          targetFormat,
          converter,
          sizeBytes,
        };
      };
      const cliDeps = {
        execFileFn,
        resolver: options.officeTools,
        timeoutMs: conversionTimeoutMs,
        signal,
      };

      // 0) DOCX → MD：有 Pandoc 时用它（保留标题、列表、表格）；没有时走下面的 mammoth 纯文本
      if (
        sourceFormat === "docx" &&
        targetFormat === "md" &&
        (await options.officeTools?.resolve("pandoc"))
      ) {
        return writeOutput(
          await docxToMarkdownWithPandoc(cliDeps, resolvedSource),
          "pandoc",
        );
      }

      // 1) DOCX → HTML / TXT / MD（使用 mammoth）
      if (
        sourceFormat === "docx" &&
        (targetFormat === "html" ||
          targetFormat === "txt" ||
          targetFormat === "md")
      ) {
        const mammoth = await loadMammoth();
        if (targetFormat === "html") {
          const converted = await mammoth.convertToHtml({ buffer: bytes });
          return writeOutput(
            wrapHtmlDocument(basename(resolvedSource), converted.value),
            "mammoth",
          );
        }
        const extracted = await mammoth.extractRawText({ buffer: bytes });
        return writeOutput(extracted.value, "mammoth");
      }

      // 2) XLSX → CSV / JSON / HTML（使用 xlsx）
      if (
        sourceFormat === "xlsx" &&
        (targetFormat === "csv" ||
          targetFormat === "json" ||
          targetFormat === "html")
      ) {
        const XLSX = await loadXlsx();
        const workbook = XLSX.read(bytes, { type: "buffer", cellDates: true });
        const selectedName = input.sheetName?.trim() || workbook.SheetNames[0];
        const sheet = selectedName ? workbook.Sheets[selectedName] : undefined;
        if (!sheet) {
          throw new Error(`找不到指定工作表：${selectedName ?? "(空)"}`);
        }
        if (targetFormat === "csv") {
          return writeOutput(XLSX.utils.sheet_to_csv(sheet), "xlsx");
        }
        if (targetFormat === "json") {
          const rows = XLSX.utils.sheet_to_json(sheet);
          return writeOutput(JSON.stringify(rows, null, 2), "xlsx");
        }
        return writeOutput(XLSX.utils.sheet_to_html(sheet), "xlsx");
      }

      // 3) CSV / JSON → XLSX（使用 xlsx）
      if (
        (sourceFormat === "csv" || sourceFormat === "json") &&
        targetFormat === "xlsx"
      ) {
        const XLSX = await loadXlsx();
        const text = bytes.toString("utf8");
        let workbook: WorkBook;
        if (sourceFormat === "csv") {
          workbook = XLSX.read(text, { type: "string" });
        } else {
          const parsed: unknown = JSON.parse(text);
          if (!Array.isArray(parsed)) {
            throw new Error(
              "JSON 转 XLSX 要求根节点为对象数组（例如 [{...}]）。",
            );
          }
          const sheet = XLSX.utils.json_to_sheet(
            parsed as Record<string, unknown>[],
          );
          workbook = XLSX.utils.book_new();
          XLSX.utils.book_append_sheet(
            workbook,
            sheet,
            input.sheetName?.trim() || "Sheet1",
          );
        }
        const outputBuffer = XLSX.write(workbook, {
          type: "buffer",
          bookType: "xlsx",
        }) as Buffer;
        return writeOutput(outputBuffer, "xlsx");
      }

      // 4) PDF → TXT（使用 pdfjs-dist）：交付文件只能是完整正文，不受预览截断上限约束
      if (sourceFormat === "pdf" && targetFormat === "txt") {
        const inspected = await inspectPdfDocument(bytes, undefined, signal);
        return writeOutput(inspected.text, "pdfjs-dist");
      }

      // 5) PPTX → TXT（使用 fflate + @xmldom/xmldom）
      if (sourceFormat === "pptx" && targetFormat === "txt") {
        const entries = unzipSelectedOoxml(bytes, "PPTX", isNeededPptxEntry);
        const pptx = await extractPptxSlides(entries);
        return writeOutput(pptx.text, "xml-dom");
      }

      // 6) MD → HTML（使用 marked）
      if (sourceFormat === "md" && targetFormat === "html") {
        const { marked } = await loadMarked();
        const htmlBody = await marked.parse(bytes.toString("utf8"));
        return writeOutput(
          wrapHtmlDocument(basename(resolvedSource), htmlBody),
          "mammoth",
        );
      }

      // 7) PDF → PNG / JPG（使用 Poppler 的 pdftoppm，只取指定的一页）
      if (
        sourceFormat === "pdf" &&
        (targetFormat === "png" || targetFormat === "jpg")
      ) {
        const page = input.page === undefined ? 1 : Math.trunc(input.page);
        if (!Number.isInteger(page) || page < 1)
          throw new Error("page 必须是从 1 开始的页码。");
        return writeOutput(
          await renderPdfPageWithPoppler(cliDeps, {
            sourceFile: resolvedSource,
            page,
            format: targetFormat,
          }),
          "poppler",
        );
      }

      // 8) 其余版式转换（如 Markdown/HTML → DOCX/PDF，DOCX/XLSX/PPTX → PDF）走 LibreOffice
      try {
        return await convertViaLibreOffice({
          sourceFile: resolvedSource,
          sourceFormat,
          targetFormat,
          targetPath: resolvedTarget,
          exclusive: input.overwrite !== true,
          signal,
        });
      } catch (error) {
        if (isEexist(error)) throw targetExistsError(rawTarget);
        throw error;
      }
    },

    async pdf(scopeHandle, input, signal) {
      if (!scopeHandle) {
        throw new Error(
          "PDF 整理必须绑定有效的 Task 执行作用域（scopeHandle）。",
        );
      }
      const rawSources =
        input.action === "merge"
          ? (input.sourcePaths ?? [])
          : input.sourcePath
            ? [input.sourcePath]
            : [];
      if (rawSources.length === 0)
        throw new Error(
          input.action === "merge"
            ? "merge 需要至少一个输入文件（source_paths）。"
            : `${input.action} 需要源文件（source_path）。`,
        );
      const pages = input.pages?.trim() ?? "";
      if (input.action === "split" && !isValidPageRange(pages))
        throw new Error("split 需要页码范围 pages，例如 1-3,7。");
      const userPassword = input.userPassword ?? "";
      if (input.action === "encrypt" && !userPassword)
        throw new Error("encrypt 需要打开密码（user_password）。");
      const rawTarget = input.targetPath.trim();
      if (!rawTarget) throw new Error("target_path 不能为空。");

      // 源文件逐个解析为授权目录内的可读路径（与转换同一套体积上限）
      const resolvedSources: string[] = [];
      for (const rawSource of rawSources) {
        const { resolvedPath } = await readAuthorizedBinary(
          scopeHandle,
          rawSource,
          signal,
        );
        resolvedSources.push(resolvedPath);
      }
      signal?.throwIfAborted();
      const resolvedTarget = await resolveTargetForWrite(
        scopeHandle,
        rawTarget,
        input.overwrite,
      );
      signal?.throwIfAborted();

      const output = await runPdfOperationWithQpdf(
        {
          execFileFn,
          resolver: options.officeTools,
          timeoutMs: conversionTimeoutMs,
          signal,
        },
        {
          action: input.action,
          sources: resolvedSources,
          pages,
          userPassword,
          ownerPassword: input.ownerPassword || userPassword,
        },
      );
      const sizeBytes = await writeTarget(
        scopeHandle,
        rawTarget,
        resolvedTarget,
        output,
        input.overwrite,
      );
      return {
        action: input.action,
        sourcePaths: resolvedSources,
        targetPath: resolvedTarget,
        sizeBytes,
      };
    },
  };
}
