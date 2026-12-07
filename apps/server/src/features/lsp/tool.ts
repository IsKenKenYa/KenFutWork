import { isAbsolute, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import type {
  ToolDefinition,
  ToolExecutionContext,
} from "../../kernel/types.js";
import type { ExecutionScopeHandle } from "../execution/scope-service.js";
import { resolveWorkspaceRoot } from "./service.js";
import {
  type LspDiagnostic,
  LspError,
  type LspFileTarget,
  type LspLocation,
  type LspService,
  type LspSymbol,
} from "./types.js";

/**
 * `Lsp` 只读工具：把 LSP 语义查询暴露给模型。
 * 位置参数从 1 开始计数（模型与用户习惯），协议层再转成 0 开始。
 */

const lspSchema = z.object({
  action: z
    .enum([
      "definition",
      "references",
      "hover",
      "document_symbols",
      "workspace_symbols",
      "diagnostics",
    ])
    .describe("要执行的代码智能查询"),
  file_path: z
    .string()
    .min(1)
    .optional()
    .describe("相对 Task 主目录的文件路径；workspace_symbols 不需要"),
  line: z
    .number()
    .int()
    .min(1)
    .optional()
    .describe("从 1 开始的行号；definition、references、hover 必填"),
  character: z
    .number()
    .int()
    .min(1)
    .optional()
    .describe("从 1 开始的字符位置；definition、references、hover 必填"),
  query: z
    .string()
    .min(1)
    .optional()
    .describe("workspace_symbols 的符号名查询词"),
});

type LspToolInput = z.infer<typeof lspSchema>;

type LspToolInputError = { message: string };

type LspFailure = {
  isError: true;
  errorCode: string;
  canonicalOutput: { error: { code: string; message: string } };
  modelContent: Array<{ type: "text"; text: string }>;
};

type LspSuccess = {
  canonicalOutput: Record<string, unknown>;
  modelContent: Array<{ type: "text"; text: string }>;
};

export function createLspTool(service: LspService): ToolDefinition {
  return {
    name: "Lsp",
    description:
      "Query a real language server for code intelligence: symbol definition, workspace-wide references, type documentation (hover), document symbols, workspace symbol search, and compiler diagnostics. Read-only and bound to the current Task scope.",
    scope: "code",
    access: "read",
    zodSchema: lspSchema,
    parameters: z.toJSONSchema(lspSchema),
    execute: (args, context) => executeLsp(service, args, context),
  };
}

async function executeLsp(
  service: LspService,
  args: Record<string, unknown>,
  context: ToolExecutionContext,
): Promise<LspSuccess | LspFailure> {
  const parsed = lspSchema.safeParse(args);
  if (!parsed.success)
    return failure(
      `Lsp 参数不正确：${formatIssues(parsed.error)}`,
      "invalid_arguments",
    );
  const input = parsed.data;
  const handle = context.scopeHandle;
  if (!handle)
    return failure(
      "Lsp 工具必须绑定真实 Task 执行作用域，不能在缺少 Task 身份时调用。",
      "missing_scope",
    );
  const targetError = requireTarget(input);
  if (targetError) return failure(targetError.message, "invalid_arguments");
  const signal = context.signal;
  const allowWorkspaceBin = canUseWorkspaceBin(context);
  try {
    switch (input.action) {
      case "definition": {
        const locations = await service.definition(
          fileTarget(handle, input, allowWorkspaceBin),
          position(input),
          signal,
        );
        return success(formatLocations("定义位置", locations, handle), {
          action: input.action,
          count: locations.length,
        });
      }
      case "references": {
        const locations = await service.references(
          fileTarget(handle, input, allowWorkspaceBin),
          position(input),
          signal,
        );
        return success(
          formatLocations("引用位置（含声明）", locations, handle),
          { action: input.action, count: locations.length },
        );
      }
      case "hover": {
        const hover = await service.hover(
          fileTarget(handle, input, allowWorkspaceBin),
          position(input),
          signal,
        );
        if (!hover)
          return success("该位置没有可读取的类型文档。", {
            action: input.action,
            found: false,
          });
        return success(
          `类型文档（${input.file_path}:${input.line}:${input.character}）：\n\n${hover.contents}`,
          { action: input.action, found: true },
        );
      }
      case "document_symbols": {
        const symbols = await service.documentSymbols(
          fileTarget(handle, input, allowWorkspaceBin),
          signal,
        );
        return success(formatSymbols("文档符号", symbols, handle), {
          action: input.action,
          count: symbols.length,
        });
      }
      case "workspace_symbols": {
        const symbols = await service.workspaceSymbols(
          { scopeHandle: handle, allowWorkspaceBin },
          input.query ?? "",
          signal,
        );
        return success(
          formatSymbols(`符号匹配 “${input.query}”`, symbols, handle),
          { action: input.action, count: symbols.length },
        );
      }
      case "diagnostics": {
        const result = await service.diagnostics(
          fileTarget(handle, input, allowWorkspaceBin),
          signal,
        );
        return success(formatDiagnostics(result, handle), {
          action: input.action,
          count: result.diagnostics.length,
          pending: result.pending,
        });
      }
    }
  } catch (error) {
    const readable = readableError(error);
    return failure(readable.message, readable.code);
  }
}

function requireTarget(input: LspToolInput): LspToolInputError | null {
  if (input.action === "workspace_symbols") {
    if (!input.query?.trim())
      return { message: "action=workspace_symbols 需要 query 查询词。" };
    return null;
  }
  if (!input.file_path)
    return { message: `action=${input.action} 需要 file_path 文件路径。` };
  if (
    input.action === "definition" ||
    input.action === "references" ||
    input.action === "hover"
  ) {
    if (input.line === undefined || input.character === undefined)
      return {
        message: `action=${input.action} 需要 line 和 character（都从 1 开始计数）。`,
      };
  }
  return null;
}

export function canUseWorkspaceBin(context: ToolExecutionContext): boolean {
  if (context.executionMode === "plan") return false;
  if (context.approvedExecutionMode === "plan") return false;
  if (context.codeApproval?.ceiling === "plan") return false;
  if (context.scopeHandle?.describe().sandboxMode === "read-only") return false;
  return true;
}

function fileTarget(
  handle: ExecutionScopeHandle,
  input: LspToolInput,
  allowWorkspaceBin: boolean,
): LspFileTarget {
  return {
    scopeHandle: handle,
    filePath: input.file_path ?? "",
    allowWorkspaceBin,
  };
}

function position(input: LspToolInput) {
  return {
    // 模型传入 1 基坐标，协议层使用 0 基 UTF-16 坐标。
    line: (input.line ?? 1) - 1,
    character: (input.character ?? 1) - 1,
  };
}

function formatLocations(
  label: string,
  locations: readonly LspLocation[],
  handle: ExecutionScopeHandle,
): string {
  if (locations.length === 0) return `没有找到${label}。`;
  const limit = handle.backend.limits.codeSearchMaxResults;
  const shown = locations.slice(0, limit);
  const truncated =
    locations.length > shown.length
      ? `\n共 ${locations.length} 处，只显示前 ${limit} 处；缩小文件范围后重试可以查看更多。`
      : "";
  return `${label}（${locations.length} 处）：\n${shown
    .map((location) => `- ${formatLocation(location, handle)}`)
    .join("\n")}${truncated}`;
}

function formatSymbols(
  label: string,
  symbols: readonly LspSymbol[],
  handle: ExecutionScopeHandle,
): string {
  if (symbols.length === 0) return `没有找到${label}。`;
  const limit = handle.backend.limits.codeSearchMaxResults;
  const shown = symbols.slice(0, limit);
  const truncated =
    symbols.length > shown.length
      ? `\n共 ${symbols.length} 个符号，只显示前 ${limit} 个；补充查询词后重试可以缩小结果。`
      : "";
  return `${label}（${symbols.length} 个）：\n${shown
    .map((symbol) => {
      const qualified = symbol.containerName
        ? `${symbol.containerName}.${symbol.name}`
        : symbol.name;
      return `- [${symbol.kindName}] ${qualified}  ${formatLocation(
        symbol.location,
        handle,
      )}`;
    })
    .join("\n")}${truncated}`;
}

function formatDiagnostics(
  result: { diagnostics: readonly LspDiagnostic[]; pending: boolean },
  handle: ExecutionScopeHandle,
): string {
  const limit = handle.backend.limits.codeSearchMaxResults;
  const shown = result.diagnostics.slice(0, limit);
  const lines: string[] = [];
  if (result.diagnostics.length === 0) lines.push("没有收到编译诊断。");
  else {
    lines.push(`编译诊断（${result.diagnostics.length} 条）：`);
    for (const diagnostic of shown)
      lines.push(
        `- ${diagnostic.severityName} ${formatLocation(
          diagnostic,
          handle,
        )}：${diagnostic.message}${diagnostic.source ? `（${diagnostic.source}${diagnostic.code ? ` ${diagnostic.code}` : ""}）` : ""}`,
      );
    if (result.diagnostics.length > shown.length)
      lines.push(`共 ${result.diagnostics.length} 条，只显示前 ${limit} 条。`);
  }
  if (result.pending)
    lines.push(
      "语言服务器没有在等待窗口内推送新的诊断，结果可能不完整，可以稍后重试。",
    );
  return lines.join("\n");
}

function formatLocation(
  location: Pick<LspLocation, "uri" | "range">,
  handle: ExecutionScopeHandle,
): string {
  const positionText = `${location.range.start.line + 1}:${
    location.range.start.character + 1
  }`;
  const path = fileUriToPath(location.uri);
  if (!path) return `${location.uri}:${positionText}`;
  const scope = handle.describe();
  const root = resolveWorkspaceRoot(scope, path);
  const tail = relative(root, path);
  const display =
    tail === "" ||
    isAbsolute(tail) ||
    tail === ".." ||
    tail.startsWith(`..${sep}`)
      ? path
      : tail;
  return `${display}:${positionText}`;
}

/** 非 file URI（如 jdt://）原样展示；畸形 file URI 退回原始字符串。 */
function fileUriToPath(uri: string): string | null {
  if (!uri.startsWith("file:")) return null;
  try {
    return fileURLToPath(uri);
  } catch {
    return null;
  }
}

function success(
  text: string,
  canonicalOutput: Record<string, unknown>,
): LspSuccess {
  return {
    canonicalOutput,
    modelContent: [{ type: "text", text }],
  };
}

function failure(text: string, code: string): LspFailure {
  return {
    isError: true,
    errorCode: code,
    canonicalOutput: { error: { code, message: text } },
    modelContent: [{ type: "text", text }],
  };
}

function readableError(error: unknown): { code: string; message: string } {
  if (error instanceof LspError)
    return { code: error.code, message: error.message };
  if (error instanceof Error && error.name === "AbortError")
    return { code: "cancelled", message: "代码智能查询已取消。" };
  if (error instanceof Error && error.name === "TimeoutError")
    return { code: "cancelled", message: "代码智能查询超时或已取消。" };
  if (error instanceof Error)
    return { code: "lsp_error", message: error.message };
  return { code: "lsp_error", message: String(error) };
}

function formatIssues(error: z.ZodError): string {
  return error.issues
    .map((issue) => {
      const path = issue.path.join(".") || "参数";
      return `${path}：${issue.message}`;
    })
    .join("；");
}
