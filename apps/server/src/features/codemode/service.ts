import { randomUUID } from "node:crypto";
import { mkdir, rm, rmdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { ExecutionScopeHandle } from "../execution/scope-service.js";
import type { ProcessSandbox } from "../process-sandbox/types.js";
import {
  CodeScriptError,
  type CodeScriptInput,
  type CodeScriptLimits,
  type CodeScriptService,
} from "./types.js";

/**
 * Codemode 沙箱脚本服务：一次性 Node.js/TypeScript 脚本的受控执行。
 *
 * 每轮把脚本写进 `<Task 主目录>/.kenfutwork/codemode/`（工作区内的受管目录，
 * 不进 git 索引），经 `process-sandbox` 以精确 argv 启动 Node，退出后删除脚本文件。
 * 执行目录由 `scopeHandle.resolvePath` 核对；超时、输出上限、源码字节上限全部
 * 来自实例设置（治理表）。
 */

/** 脚本落位目录：与画布 `.kenfutwork/canvases/`、索引 `.kenfutwork/index/` 同一受管前缀。 */
const CODEMODE_DIR = [".kenfutwork", "codemode"] as const;

export interface CreateCodeScriptServiceOptions {
  sandbox: ProcessSandbox;
  /** 本次运行的 Node 可执行文件绝对路径（来自 process-sandbox 运行时探测）。 */
  nodePath: string;
  /** 按 Task 作用域解析限制（实例设置）。 */
  resolveLimits: (scope: ExecutionScopeHandle) => Promise<CodeScriptLimits>;
}

function scriptExtension(language: CodeScriptInput["language"]): string {
  // 脚本直接声明 ESM，Node 无需向上读取任务目录外的 package.json。
  return language === "typescript" ? "mts" : "mjs";
}

/** Node 启动参数：TypeScript 走类型剥除；JavaScript 用 ESM 扩展名直接运行。 */
function nodeArguments(
  language: CodeScriptInput["language"],
  scriptPath: string,
): string[] {
  return language === "typescript"
    ? ["--experimental-strip-types", scriptPath]
    : [scriptPath];
}

/** 删除脚本文件；目录只在为空时移除，并发运行的其他脚本不受影响。 */
async function cleanupScript(directory: string, scriptPath: string) {
  await rm(scriptPath, { force: true });
  await rmdir(directory).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOTEMPTY" || error.code === "ENOENT") return;
    throw error;
  });
}

export function createCodeScriptService(
  options: CreateCodeScriptServiceOptions,
): CodeScriptService {
  return {
    async run(scope, input, runOptions = {}) {
      const limits = await options.resolveLimits(scope);
      const scriptBytes = Buffer.byteLength(input.script, "utf8");
      if (scriptBytes === 0)
        throw new CodeScriptError("invalid_arguments", "脚本内容不能为空。");
      if (scriptBytes > limits.maxScriptBytes)
        throw new CodeScriptError(
          "invalid_arguments",
          `脚本超过 ${limits.maxScriptBytes} 字节上限，请拆分后分批运行。`,
        );
      const timeoutMs =
        input.timeoutMs === undefined
          ? limits.timeoutMs
          : Math.min(input.timeoutMs, limits.timeoutMs);
      if (timeoutMs < limits.minTimeoutMs)
        throw new CodeScriptError(
          "invalid_arguments",
          `超时不能小于 ${limits.minTimeoutMs} 毫秒。`,
        );
      let cwd: string;
      try {
        cwd = await scope.resolvePath(input.cwd ?? ".", "read");
      } catch (error) {
        throw new CodeScriptError(
          "invalid_arguments",
          `执行目录不在 Task 授权范围：${error instanceof Error ? error.message : String(error)}`,
        );
      }
      const scriptName = `run-${randomUUID()}.${scriptExtension(input.language)}`;
      // 脚本落位同样走 Task 作用域写入授权：只读角色或目录无权时在启动前拒绝。
      let scriptPath: string;
      try {
        scriptPath = await scope.resolvePath(
          join(...CODEMODE_DIR, scriptName),
          "write",
        );
      } catch (error) {
        throw new CodeScriptError(
          "invalid_arguments",
          `无法为脚本写入暂存文件：${error instanceof Error ? error.message : String(error)}`,
        );
      }
      // 脚本一旦落盘就必须删除：清理块包住写文件、启动与等待，取消在任意时刻发生都不残留。
      try {
        runOptions.signal?.throwIfAborted();
        await mkdir(dirname(scriptPath), { recursive: true });
        await writeFile(scriptPath, input.script, {
          encoding: "utf8",
          mode: 0o600,
        });
        const startedAt = Date.now();
        const managed = await options.sandbox.spawn(
          {
            scope: scope.describe(),
            agentId: scope.agentId,
            invocationId: runOptions.invocationId ?? `codemode/${randomUUID()}`,
            argv: {
              executable: options.nodePath,
              args: nodeArguments(input.language, scriptPath),
            },
            cwd,
            background: false,
            timeoutMs,
            limits: {
              maxOutputBytes: limits.maxOutputBytes,
              previewMaxChars: limits.previewMaxChars,
              yieldMs: limits.yieldMs,
              killGraceMs: limits.killGraceMs,
            },
          },
          // signal 管启动等待：取消发生在 helper 接纳前时不启动多余进程。
          runOptions.signal ? { signal: runOptions.signal } : undefined,
        );
        const stop = () => {
          void managed
            .stop("用户取消脚本运行")
            .catch((error: unknown) =>
              console.error("[codemode] 脚本停止未确认：", error),
            );
        };
        runOptions.signal?.addEventListener("abort", stop, { once: true });
        try {
          if (runOptions.signal?.aborted)
            await managed.stop("用户取消脚本运行");
          const exit = await managed.waitForExit();
          const [stdout, stderr] = await Promise.all([
            managed.readOutput({
              offset: 0,
              maxBytes: limits.maxOutputBytes,
              stream: "stdout",
            }),
            managed.readOutput({
              offset: 0,
              maxBytes: limits.maxOutputBytes,
              stream: "stderr",
            }),
          ]);
          if (!exit.rangeEmpty)
            throw new CodeScriptError(
              "sandbox_failed",
              "脚本进程尚未确认退出，不能报告完成（进程组可能仍在运行）。",
            );
          const discardedBytes = Math.max(
            stdout.discardedBytes,
            stderr.discardedBytes,
          );
          return {
            exitCode: exit.exitCode,
            timedOut: exit.reason === "deadline_exceeded",
            stdout: stdout.data,
            stderr: stderr.data,
            truncated:
              stdout.truncated || stderr.truncated || discardedBytes > 0,
            discardedBytes,
            durationMs: Date.now() - startedAt,
            previewMaxChars: limits.previewMaxChars,
          };
        } finally {
          runOptions.signal?.removeEventListener("abort", stop);
        }
      } finally {
        await cleanupScript(dirname(scriptPath), scriptPath);
      }
    },
  };
}
