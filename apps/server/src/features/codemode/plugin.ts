import { randomUUID } from "node:crypto";
import { z } from "zod";
import type {
  PluginDefinition,
  ToolDefinition,
  ToolExecutionContext,
} from "../../kernel/types.js";
import {
  PROCESS_RUNTIME_CAPABILITY,
  type ProcessRuntimeFact,
} from "../process-sandbox/types.js";
import { createCodeScriptService } from "./service.js";
import { CodeScriptError, type CodeScriptService } from "./types.js";

/**
 * Codemode 沙箱脚本编排插件：注册 `codemode_run`。
 *
 * 定位是「一次脚本顶多轮工具调用」：模型单轮把批量读文件、转换、统计写成一段
 * Node.js/TypeScript 脚本，在 Task 执行作用域与 `process-sandbox` 约束下运行，
 * 用一份文本输出代替几十次 `Read`/`Grep` 往返。
 *
 * 能力缝：Definition=`types.ts`，Provider=`service.ts`（+ process-sandbox 的
 * `process-runtime` 能力提供的 Node 路径），Consumer=本文件注册的工具。
 */

/**
 * 模型可请求的最短超时：脚本自身的启动（Node 进程 + 沙箱 helper）也要时间，
 * 更短的值只会把正常启动误判成超时。属于本工具的请求下限，不进治理表。
 */
const MIN_TIMEOUT_MS = 1_000;

const runSchema = z.object({
  script: z
    .string()
    .min(1)
    .describe(
      "要运行的脚本正文（JavaScript ESM；language=typescript 时可用类型标注）",
    ),
  language: z
    .enum(["javascript", "typescript"])
    .optional()
    .describe("脚本语言；缺省 javascript"),
  cwd: z
    .string()
    .min(1)
    .optional()
    .describe("相对 Task 主目录的执行目录；缺省为主目录"),
  timeout_ms: z
    .number()
    .int()
    .positive()
    .optional()
    .describe("期望超时（毫秒）；超过实例设置上限时按上限执行"),
});

type ToolSuccess = {
  canonicalOutput: Record<string, unknown>;
  modelContent: Array<{ type: "text"; text: string }>;
};

type ToolFailure = ToolSuccess & { isError: true; errorCode: string };

/** 模型可见的正文：先给退出信息，再给两路输出（超出预览上限时如实标注）。 */
function describeResult(
  result: Awaited<ReturnType<CodeScriptService["run"]>>,
  previewMaxChars: number,
): string {
  const truncate = (text: string) =>
    text.length > previewMaxChars
      ? `${text.slice(0, previewMaxChars)}\n…（输出超出预览上限，余下内容见工具结果原文）`
      : text;
  const lines = [
    `${result.timedOut ? "脚本已超时并被终止" : "脚本已运行结束"}；退出码 ${result.exitCode ?? "无"}；用时 ${result.durationMs} 毫秒。`,
  ];
  if (result.stdout.trim()) lines.push(`stdout:\n${truncate(result.stdout)}`);
  if (result.stderr.trim()) lines.push(`stderr:\n${truncate(result.stderr)}`);
  if (!result.stdout.trim() && !result.stderr.trim())
    lines.push("脚本没有输出。");
  if (result.truncated)
    lines.push(
      `输出超过保留上限，已丢弃 ${result.discardedBytes} 字节（缩小输出范围后重试可看到完整结果）。`,
    );
  return lines.join("\n");
}

export function createCodemodeTool(service: CodeScriptService): ToolDefinition {
  return {
    name: "codemode_run",
    description:
      "Run one throwaway Node.js or TypeScript script inside the current Task scope (sandboxed, timeout-guarded) to batch-read, transform or summarize many workspace files in a single step instead of many Read/Grep round trips. Prints stdout/stderr; workspace path rules and permissions are enforced by the Task scope.",
    scope: "code",
    access: "execute",
    zodSchema: runSchema,
    parameters: z.toJSONSchema(runSchema),
    async execute(args, context: ToolExecutionContext) {
      const scope = context.scopeHandle;
      if (!scope)
        return failure(
          "missing_scope",
          "codemode_run 必须绑定真实 Task 执行作用域，不能在缺少 Task 身份时运行脚本。",
        );
      const parsed = runSchema.safeParse(args);
      if (!parsed.success) {
        const detail = parsed.error.issues
          .map((issue) => `${issue.path.join(".") || "参数"}: ${issue.message}`)
          .join("；");
        return failure("invalid_arguments", `参数不合法：${detail}`);
      }
      try {
        const result = await service.run(
          scope,
          {
            script: parsed.data.script,
            language: parsed.data.language ?? "javascript",
            ...(parsed.data.cwd ? { cwd: parsed.data.cwd } : {}),
            ...(parsed.data.timeout_ms !== undefined
              ? { timeoutMs: parsed.data.timeout_ms }
              : {}),
          },
          {
            // 同一 Run 会多次调用本工具，沙箱按 invocationId 指纹拒绝不同参数重放：
            // 调用身份必须每次唯一，不能用 runId 单值。
            // 同一 Run 会多次调用本工具，沙箱按 invocationId 指纹拒绝不同参数重放：
            // 调用身份必须每次唯一，不能用 runId 单值。
            ...(context.runId
              ? {
                  invocationId: `${context.runId}/${context.toolCallId ?? randomUUID()}`,
                }
              : {}),
            ...(context.signal ? { signal: context.signal } : {}),
          },
        );
        const text = describeResult(result, result.previewMaxChars);
        const output = { ...result };
        if (result.exitCode !== 0 || result.timedOut)
          return {
            isError: true,
            errorCode: result.timedOut ? "timeout" : "script_failed",
            canonicalOutput: output,
            modelContent: [{ type: "text", text }],
          };
        return {
          canonicalOutput: output,
          modelContent: [{ type: "text", text }],
        };
      } catch (error) {
        if (error instanceof CodeScriptError)
          return failure(error.code, error.message);
        throw error;
      }
    },
  };
}

function failure(code: string, message: string): ToolFailure {
  return {
    isError: true,
    errorCode: code,
    canonicalOutput: { error: { code, message } },
    modelContent: [{ type: "text", text: message }],
  };
}

export function createCodemodePlugin(): PluginDefinition {
  return {
    name: "codemode",
    inject: ["settings", "processSandbox"],
    apply(ctx) {
      const runtime = ctx
        .get("capabilities")
        .require<ProcessRuntimeFact>(PROCESS_RUNTIME_CAPABILITY, "node");
      const service = createCodeScriptService({
        sandbox: ctx.get("processSandbox"),
        nodePath: runtime.nodePath,
        resolveLimits: async (scope) => {
          const instanceId = scope.describe().instanceId;
          const settings = await ctx
            .get("settings")
            .getInstanceSettings(
              { instanceId, accessClientId: null },
              instanceId,
            );
          return {
            timeoutMs: settings.executeTimeoutMs,
            minTimeoutMs: MIN_TIMEOUT_MS,
            maxOutputBytes: settings.processMaxOutputBytes,
            previewMaxChars: settings.processPreviewMaxChars,
            yieldMs: settings.processYieldMs,
            killGraceMs: settings.processKillGraceMs,
            maxScriptBytes: settings.codemodeMaxScriptBytes,
          };
        },
      });
      ctx.get("tools").register(createCodemodeTool(service));
    },
  };
}
