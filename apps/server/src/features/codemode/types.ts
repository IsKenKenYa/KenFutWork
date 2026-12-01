import type { ExecutionScopeHandle } from "../execution/scope-service.js";

/**
 * Codemode 沙箱脚本编排的内部接口（能力缝 Definition）。
 *
 * Provider 是 `service.ts`：在 Task 执行作用域与 `process-sandbox` 约束下运行一次性
 * Node.js/TypeScript 脚本；Consumer 是 `plugin.ts` 注册的 `codemode_run` 工具。
 */

/** 脚本语言：TypeScript 经 Node 的类型剥除运行，不做额外编译。 */
export type CodeScriptLanguage = "javascript" | "typescript";

/** 运行时限制：全部来自实例设置（治理表），本文件不写固定字面量。 */
export interface CodeScriptLimits {
  /** 单次脚本的执行超时（毫秒）。 */
  timeoutMs: number;
  /** 允许模型请求的最短超时：太短会把脚本启动时间也算成超时。 */
  minTimeoutMs: number;
  /** stdout/stderr 各自保留的字节上限（超过即标记截断）。 */
  maxOutputBytes: number;
  /** 回给模型的预览字符上限（正文外置由工具结果层负责）。 */
  previewMaxChars: number;
  /** 进程沙箱的输出轮询间隔（毫秒）。 */
  yieldMs: number;
  /** 终止后等待进程组回收的宽限（毫秒）。 */
  killGraceMs: number;
  /** 单脚本源码字节上限。 */
  maxScriptBytes: number;
}

export interface CodeScriptInput {
  script: string;
  language: CodeScriptLanguage;
  /** 相对 Task 主目录的执行目录；缺省为 Task 主目录。 */
  cwd?: string | undefined;
  /** 本轮期望的超时；不得超过实例设置上限。 */
  timeoutMs?: number | undefined;
}

export interface CodeScriptResult {
  exitCode: number | null;
  /** 是否因超时被进程沙箱终止。 */
  timedOut: boolean;
  stdout: string;
  stderr: string;
  /** stdout/stderr 任一流超过保留上限。 */
  truncated: boolean;
  /** 被丢弃的字节数（截断时如实标注）。 */
  discardedBytes: number;
  /** 从启动到退出确认的实际用时（毫秒）。 */
  durationMs: number;
  /** 本次运行的模型预览字符上限（供工具层截断正文）。 */
  previewMaxChars: number;
}

/** 沙箱脚本编排服务。 */
export interface CodeScriptService {
  run(
    scope: ExecutionScopeHandle,
    input: CodeScriptInput,
    options?: {
      invocationId?: string | undefined;
      signal?: AbortSignal | undefined;
    },
  ): Promise<CodeScriptResult>;
}

export type CodeScriptErrorCode =
  | "invalid_arguments"
  | "missing_scope"
  | "sandbox_failed";

export class CodeScriptError extends Error {
  constructor(
    readonly code: CodeScriptErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "CodeScriptError";
  }
}
