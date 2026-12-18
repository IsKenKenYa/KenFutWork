import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import type { WorkOfficeToolId } from "@kenfutwork/shared";
import { findOfficeToolRegistration } from "../work/office-tools.js";
import type { ExecFileFn, OfficeToolResolver } from "./types.js";

/**
 * office-kit 调用外部办公命令行工具（qpdf / Pandoc / Poppler）的执行层。
 * 工具从哪来由 `OfficeToolResolver` 决定（内置副本或电脑上已安装的那一份）；
 * 这里只负责拼参数、执行、把输出收进临时目录再交给调用方落到授权目录。
 */

/** 这台机器上没有这个工具：内置副本未安装，电脑上也没有。 */
export class OfficeToolUnavailableError extends Error {
  constructor(toolId: WorkOfficeToolId) {
    const title = findOfficeToolRegistration(toolId)?.title ?? toolId;
    super(
      `没有可用的 ${title}。请在工作台「Work 引擎」的办公工具里安装内置版本，或在电脑上安装 ${title} 后重试。`,
    );
    this.name = "OfficeToolUnavailableError";
  }
}

export interface CliToolDeps {
  execFileFn: ExecFileFn;
  resolver: OfficeToolResolver | undefined;
  timeoutMs: number;
  signal?: AbortSignal | undefined;
}

/** 取某个工具指定可执行文件的命令；拿不到就说明这台机器上没有它。 */
export async function resolveToolCommand(
  deps: CliToolDeps,
  toolId: WorkOfficeToolId,
  executable: string,
): Promise<string> {
  const command = (await deps.resolver?.resolve(toolId))?.commands[executable];
  if (!command) throw new OfficeToolUnavailableError(toolId);
  return command;
}

/** 外部程序失败时带上它的错误输出（截短），调用方能看到真实原因。 */
function describeFailure(command: string, error: unknown): string {
  const stderr =
    error && typeof error === "object" && "stderr" in error
      ? String(error.stderr).trim()
      : "";
  const detail = stderr
    ? stderr.slice(0, 300)
    : error instanceof Error
      ? error.message
      : String(error);
  return `${basename(command)} 执行失败：${detail || "没有输出"}`;
}

async function runTool(
  deps: CliToolDeps,
  command: string,
  args: readonly string[],
): Promise<{ stdout: string; stderr: string }> {
  try {
    return await deps.execFileFn(command, args, {
      timeoutMs: deps.timeoutMs,
      signal: deps.signal,
    });
  } catch (error) {
    if (deps.signal?.aborted) throw error;
    throw new Error(describeFailure(command, error));
  }
}

/** Word 文档转 Markdown（保留标题、列表、表格）。 */
export async function docxToMarkdownWithPandoc(
  deps: CliToolDeps,
  sourceFile: string,
): Promise<string> {
  const pandoc = await resolveToolCommand(deps, "pandoc", "pandoc");
  const { stdout } = await runTool(deps, pandoc, [
    sourceFile,
    "--from=docx",
    "--to=gfm",
  ]);
  return stdout;
}

/**
 * 渲染 PDF 一页为图片时的分辨率。150 dpi 是文字清晰与图片体积之间的固定折中，
 * 只影响这一种导出的观感，不是 agent 治理数值，所以作为一次性局部常量写在这里。
 */
const PDF_IMAGE_DPI = 150;

export async function renderPdfPageWithPoppler(
  deps: CliToolDeps,
  input: { sourceFile: string; page: number; format: "png" | "jpg" },
): Promise<Buffer> {
  const pdftoppm = await resolveToolCommand(deps, "poppler", "pdftoppm");
  const staging = await mkdtemp(join(tmpdir(), "kfw-office-pdf-image-"));
  try {
    const prefix = join(staging, "page");
    // -singlefile：只输出一张图，文件名不带页码后缀
    await runTool(deps, pdftoppm, [
      "-f",
      String(input.page),
      "-l",
      String(input.page),
      "-r",
      String(PDF_IMAGE_DPI),
      input.format === "jpg" ? "-jpeg" : "-png",
      "-singlefile",
      input.sourceFile,
      prefix,
    ]);
    return await readFile(`${prefix}.${input.format}`);
  } finally {
    await rm(staging, { recursive: true, force: true });
  }
}

/** split 保留的页码范围：`1-3,7` 这种形式，页码从 1 开始。 */
const PAGES_PATTERN = /^[1-9]\d*(-[1-9]\d*)?(,[1-9]\d*(-[1-9]\d*)?)*$/u;

export function isValidPageRange(pages: string): boolean {
  return PAGES_PATTERN.test(pages);
}

export type PdfOperation = "merge" | "split" | "encrypt" | "decrypt" | "repair";

/** qpdf 单源操作的参数；输出一律写新文件，源文件不改。 */
export function qpdfArgs(input: {
  action: Exclude<PdfOperation, "merge">;
  source: string;
  output: string;
  pages: string;
  userPassword: string;
  ownerPassword: string;
}): string[] {
  switch (input.action) {
    case "split":
      return [
        input.source,
        "--pages",
        input.source,
        input.pages,
        "--",
        input.output,
      ];
    case "encrypt":
      // 256 = AES-256
      return [
        input.source,
        "--encrypt",
        input.userPassword,
        input.ownerPassword,
        "256",
        "--",
        input.output,
      ];
    case "decrypt":
      return [
        `--password=${input.userPassword}`,
        "--decrypt",
        input.source,
        "--",
        input.output,
      ];
    case "repair":
      // 重新写出一份：qpdf 会重建交叉引用表与流长度，修复结构性损坏
      return [input.source, "--", input.output];
  }
}

/** 执行一次 qpdf 整理操作并返回结果文件内容；`sources` 只在 merge 时用到多个。 */
export async function runPdfOperationWithQpdf(
  deps: CliToolDeps,
  input: {
    action: PdfOperation;
    sources: string[];
    pages: string;
    userPassword: string;
    ownerPassword: string;
  },
): Promise<Buffer> {
  const qpdf = await resolveToolCommand(deps, "qpdf", "qpdf");
  const staging = await mkdtemp(join(tmpdir(), "kfw-office-pdf-"));
  const output = join(staging, "output.pdf");
  try {
    let args: string[];
    if (input.action === "merge") {
      // 以空文档为底再追加各输入的全部页面，合并结果不依赖第一个文件的结构
      args = ["--empty", "--pages", ...input.sources, "--", output];
    } else {
      const source = input.sources[0];
      if (!source) throw new Error("缺少源文件。");
      args = qpdfArgs({
        action: input.action,
        source,
        output,
        pages: input.pages,
        userPassword: input.userPassword,
        ownerPassword: input.ownerPassword,
      });
    }
    await runTool(deps, qpdf, args);
    const produced = await stat(output).catch(() => null);
    if (!produced?.isFile() || produced.size === 0)
      throw new Error("qpdf 没有生成结果文件。");
    return await readFile(output);
  } finally {
    await rm(staging, { recursive: true, force: true });
  }
}
