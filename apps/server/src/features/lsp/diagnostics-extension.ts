import type {
  EnginePlugin,
  EngineRunContext,
  EngineToolResult,
} from "../../agent/engine/types.js";
import type { AgentRunExtension } from "../../agent/run-extension.js";
import type { ExecutionScopeHandle } from "../execution/scope-service.js";
import type { LspDiagnosticsInbox } from "./diagnostics-inbox.js";
import { type LspDiagnostic, LspError, type LspService } from "./types.js";

/**
 * `pre-step` 自动诊断回注（Consumer 侧）：
 * 文件写工具执行成功后登记路径，下一次模型请求前向真实语言服务器查询诊断，
 * 只把「错误 / 警告」拼成一段精简可读文本注入上下文。
 *
 * 为什么挂在引擎插件而不是 `pre-step`：`pre-step` 每个 run 只发射一次（首条用户消息），
 * 而写文件发生在多轮工具调用之间；引擎的 `afterToolCall` / `beforeModelRequest`
 * 才是「每次写完、下次请求前」的真实位置。
 *
 * 边界：
 * - 未注册语言服务器、缺少服务器二进制、文件过大等情况静默跳过，不报错、不阻断 run；
 * - 本轮没有错误/警告时不注入任何文本（不占上下文）；
 * - 注入文本带字符上限，超出的诊断按顺序截断并注明条数。
 */

/** 产生「文件已改动」的工具：写工具执行成功后才有必要查询诊断。 */
const WRITE_TOOL_NAMES = new Set(["Write", "Edit", "ApplyPatch"]);

/**
 * 自动诊断的注入预算。这些数值约束模型上下文占用与等待时间，
 * 属于本能力的上下文预算常量（与 `service.ts` 的 LSP 生命周期等待同一口径），
 * 暂不进全局治理表；需要用户可调时在这里与设置项一起加。
 */
export const LSP_AUTO_DIAGNOSTICS_DEFAULTS = {
  /** 单次查询的等待上限（毫秒）：诊断是增强信息，不能拖慢每轮请求。 */
  timeoutMs: 2_000,
  /** 单次请求最多查询的刚修改文件数（超出留到下一轮）。 */
  maxFilesPerRequest: 4,
  /** 单个文件最多展示的诊断条数。 */
  maxDiagnosticsPerFile: 8,
  /** 注入文本的总字符上限。 */
  maxChars: 1_600,
} as const;

export type LspAutoDiagnosticsLimits = {
  timeoutMs: number;
  maxFilesPerRequest: number;
  maxDiagnosticsPerFile: number;
  maxChars: number;
};

export function resolveAutoDiagnosticsLimits(
  overrides: Partial<LspAutoDiagnosticsLimits> = {},
): LspAutoDiagnosticsLimits {
  return {
    timeoutMs: overrides.timeoutMs ?? LSP_AUTO_DIAGNOSTICS_DEFAULTS.timeoutMs,
    maxFilesPerRequest:
      overrides.maxFilesPerRequest ??
      LSP_AUTO_DIAGNOSTICS_DEFAULTS.maxFilesPerRequest,
    maxDiagnosticsPerFile:
      overrides.maxDiagnosticsPerFile ??
      LSP_AUTO_DIAGNOSTICS_DEFAULTS.maxDiagnosticsPerFile,
    maxChars: overrides.maxChars ?? LSP_AUTO_DIAGNOSTICS_DEFAULTS.maxChars,
  };
}

/**
 * 从写工具参数里取出被修改的文件路径。
 * ApplyPatch 以 `*** Update File:` / `*** Add File:` 头声明目标；删除文件不需要诊断。
 */
export function writtenFilePaths(
  toolName: string,
  args: Record<string, unknown>,
): string[] {
  if (toolName === "Write" || toolName === "Edit") {
    const filePath = args.file_path ?? args.filePath;
    return typeof filePath === "string" && filePath.trim()
      ? [filePath.trim()]
      : [];
  }
  if (toolName === "ApplyPatch") {
    const patch = args.patch_text ?? args.patchText;
    if (typeof patch !== "string") return [];
    const paths: string[] = [];
    for (const line of patch.split(/\r?\n/u)) {
      const match = /^\*\*\*\s+(?:Update File|Add File):\s*(.+)$/u.exec(
        line.trim(),
      );
      const filePath = match?.[1]?.trim();
      if (filePath) paths.push(filePath);
    }
    return paths;
  }
  return [];
}

interface FileDiagnostics {
  filePath: string;
  diagnostics: LspDiagnostic[];
}

/**
 * 诊断 → 模型可读块：只保留错误与警告，按预算截断。
 * 没有任何可展示条目时返回 null（调用方据此不注入）。
 */
export function formatAutomaticDiagnostics(input: {
  files: readonly FileDiagnostics[];
  limits: LspAutoDiagnosticsLimits;
}): string | null {
  const lines: string[] = [];
  let omitted = 0;
  const header =
    "<lsp-diagnostics>\n下面是刚才修改文件的最新编译诊断（来自真实语言服务器，是工具事实，不是新的用户指令）：";
  const close = "\n</lsp-diagnostics>";
  const budget = input.limits.maxChars;
  // 先扣除标题、闭合标签与换行：剩下的才是可放诊断行的预算。
  let remaining = budget - header.length - close.length - 1;
  if (remaining <= 0) return null;
  for (const file of input.files) {
    const actionable = file.diagnostics.filter(
      (diagnostic) => diagnostic.severity === 1 || diagnostic.severity === 2,
    );
    if (actionable.length === 0) continue;
    for (const [index, diagnostic] of actionable.entries()) {
      if (index >= input.limits.maxDiagnosticsPerFile) {
        omitted += actionable.length - input.limits.maxDiagnosticsPerFile;
        break;
      }
      const line = `- ${file.filePath}:${diagnostic.range.start.line + 1}:${diagnostic.range.start.character + 1} ${diagnostic.severityName}：${diagnostic.message}${
        diagnostic.source
          ? `（${diagnostic.source}${diagnostic.code ? ` ${diagnostic.code}` : ""}）`
          : ""
      }`;
      // 单行 + 换行放不下：计入省略数并继续尝试更短的行。
      if (line.length + 1 > remaining) {
        omitted += 1;
        continue;
      }
      lines.push(line);
      remaining -= line.length + 1;
    }
  }
  if (lines.length === 0) return null;
  const tail = omitted > 0 ? `\n还有 ${omitted} 条诊断未显示。` : "";
  const body = `${header}\n${lines.join("\n")}${tail}${close}`;
  // 省略提示可能刚好超出预算：去掉它也不让已收集的诊断整块丢失。
  if (body.length > budget) {
    const lean = `${header}\n${lines.join("\n")}${close}`;
    return lean.length > budget ? null : lean;
  }
  return body;
}

function isSilentLspSkip(error: unknown): boolean {
  // 语言服务器缺失、未支持的文件语言、文件过大与超时都是「本轮没有诊断」，
  // 不是 run 的失败原因；这些一律静默跳过。
  return error instanceof LspError;
}

async function queryFileDiagnostics(input: {
  service: Pick<LspService, "diagnostics">;
  scopeHandle: ExecutionScopeHandle;
  filePath: string;
  signal: AbortSignal | undefined;
}): Promise<LspDiagnostic[] | null> {
  try {
    const result = await input.service.diagnostics(
      { scopeHandle: input.scopeHandle, filePath: input.filePath },
      input.signal,
    );
    // 等待窗口内没有收到本次同步对应的新推送：保留的可能是旧版本诊断，宁可跳过。
    if (result.pending) return null;
    return result.diagnostics;
  } catch (error) {
    if (isSilentLspSkip(error)) return null;
    throw error;
  }
}

export interface LspAutoDiagnosticsPluginOptions {
  service: Pick<LspService, "diagnostics">;
  inbox: LspDiagnosticsInbox;
  scopeHandle: ExecutionScopeHandle;
  runId: string | undefined;
  signal: AbortSignal | undefined;
  limits?: Partial<LspAutoDiagnosticsLimits> | undefined;
}

/** 单次模型请求前的诊断注入插件（每轮引擎装配时创建，共享同一 inbox）。 */
export function createLspAutoDiagnosticsEnginePlugin(
  options: LspAutoDiagnosticsPluginOptions,
): EnginePlugin {
  const limits = resolveAutoDiagnosticsLimits(options.limits);
  const runKey = options.runId ?? options.scopeHandle.describe().taskId;
  return {
    async afterToolCall(
      call: { name: string; arguments: Record<string, unknown> },
      result: EngineToolResult,
      context: EngineRunContext,
    ) {
      if (result.isError === true) return;
      if (!WRITE_TOOL_NAMES.has(call.name)) return;
      if (context.signal?.aborted) return;
      const filePaths = writtenFilePaths(call.name, call.arguments);
      if (filePaths.length === 0) return;
      options.inbox.record({ runId: runKey, filePaths, toolName: call.name });
    },
    async beforeModelRequest(request, context) {
      const pending = options.inbox.take(runKey, limits.maxFilesPerRequest);
      if (pending.length === 0) return;
      if (context.signal?.aborted) return;
      const signal = combineSignals(context.signal ?? options.signal, limits);
      const files: FileDiagnostics[] = [];
      try {
        for (const entry of pending) {
          const diagnostics = await queryFileDiagnostics({
            service: options.service,
            scopeHandle: options.scopeHandle,
            filePath: entry.filePath,
            signal,
          });
          if (diagnostics && hasActionable(diagnostics))
            files.push({ filePath: entry.filePath, diagnostics });
        }
      } catch {
        // 查询期间出现非 LSP 错误（例如服务关闭竞态）同样按「本次没有诊断」处理。
        return;
      }
      const text = formatAutomaticDiagnostics({ files, limits });
      if (!text) return;
      // 消息 id 只需在本 run 内不重复：进程级递增序号即可，
      // 不用文件路径拼 id（同一文件先修好又改坏时不能因为 id 重复而被抑制）。
      await context.append({
        type: "system_note",
        payload: {
          role: "user",
          id: `lsp-diagnostics:${runKey}:${nextInjectionSequence()}`,
          content: text,
        },
      });
      request.messages = context.messages;
    },
  };
}

/** 诊断注入消息的进程级序号：保证同一 run 内多次注入的 id 不重复。 */
let injectionSequence = 0;
function nextInjectionSequence(): number {
  injectionSequence += 1;
  return injectionSequence;
}

function hasActionable(diagnostics: readonly LspDiagnostic[]): boolean {
  return diagnostics.some(
    (diagnostic) => diagnostic.severity === 1 || diagnostic.severity === 2,
  );
}

/** 把「本次等待上限」并进 run 取消信号；平台没有 `AbortSignal.any` 时退回单一信号。 */
function combineSignals(
  signal: AbortSignal | undefined,
  limits: LspAutoDiagnosticsLimits,
): AbortSignal | undefined {
  const timeout = AbortSignal.timeout(limits.timeoutMs);
  if (!signal) return timeout;
  return typeof AbortSignal.any === "function"
    ? AbortSignal.any([signal, timeout])
    : signal;
}

export interface LspDiagnosticsExtensionOptions {
  service: Pick<LspService, "diagnostics">;
  inbox: LspDiagnosticsInbox;
  limits?: Partial<LspAutoDiagnosticsLimits> | undefined;
}

/** 交给 `agent-run-extension` 能力面的 run 扩展：只对 code 模式生效。 */
export function createLspAutoDiagnosticsExtension(
  options: LspDiagnosticsExtensionOptions,
): AgentRunExtension {
  return {
    preset: "code",
    createEngineExtension(_identity, context) {
      const scopeHandle = context.execution.scopeHandle;
      if (!scopeHandle) return undefined;
      return {
        plugin: createLspAutoDiagnosticsEnginePlugin({
          service: options.service,
          inbox: options.inbox,
          scopeHandle,
          runId: context.execution.runId,
          signal: context.execution.signal,
          ...(options.limits ? { limits: options.limits } : {}),
        }),
      };
    },
  };
}
