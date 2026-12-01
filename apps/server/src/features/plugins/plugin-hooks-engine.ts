import type {
  EnginePlugin,
  EngineRunContext,
  EngineToolResult,
} from "../../agent/engine/types.js";
import type { PluginHookOutcome } from "./plugin-hooks.js";

/**
 * 插件工具钩子的引擎接线（Consumer 侧）：把 Claude Code 的
 * `PreToolUse` / `PostToolUse` 接到本仓引擎真实工具执行点。
 *
 * 为什么走引擎插件而不是 `tool-pre-execute` 内核事件：工具钩子要拿到
 * **工具结果摘要**（PostToolUse 载荷），只有引擎循环在每次调用后持有它；
 * 同时拒绝必须是「工具级失败」而不是终止整轮——引擎的
 * `isToolAvailable` + `projectToolResult` 组合正好能给出模型可读的拒绝原因。
 */

const MESSAGE_PREVIEW_CHARS = 400;

/** 工具结果转可读文本摘要（钩子只读判断与日志用，不进模型上下文）。 */
function toolResultText(result: EngineToolResult): string {
  const content = result.content;
  const text =
    typeof content === "string"
      ? content
      : content
          .flatMap((part) => (part.type === "text" ? [part.text] : []))
          .join("\n");
  return text.length > MESSAGE_PREVIEW_CHARS
    ? `${text.slice(0, MESSAGE_PREVIEW_CHARS)}…`
    : text;
}

export interface PluginHooksEngineOptions {
  /** 事件执行器：由宿主注入，已做事件筛选与超时。 */
  runHooks: (input: {
    event: "tool-pre" | "tool-post";
    hookInput: Record<string, unknown>;
    signal?: AbortSignal | undefined;
  }) => Promise<PluginHookOutcome>;
  /** run 的项目工作目录（钩子 cwd）。 */
  cwd: string;
  runId: string | undefined;
  signal: AbortSignal | undefined;
  /** 钩子失败旁路记录；缺省静默（钩子失败不阻断工具执行）。 */
  onFailure?: (message: string) => void;
}

export function createPluginHooksEnginePlugin(
  options: PluginHooksEngineOptions,
): EnginePlugin {
  /** 每轮上下文内的拒绝记录：按工具调用 id 记住原因，供结果投影与跳过工具后钩子。 */
  const denials = new WeakMap<EngineRunContext, Map<string, string>>();
  const failure = (label: string, error: unknown) => {
    const message = `${label}失败：${error instanceof Error ? error.message : String(error)}`;
    options.onFailure?.(message);
  };
  return {
    async beforeToolCall(call, context) {
      if (context.signal?.aborted) return;
      try {
        const outcome = await options.runHooks({
          event: "tool-pre",
          hookInput: {
            tool_name: call.name,
            tool_input: call.arguments,
            tool_use_id: call.id,
            tool_call_id: call.id,
            run_id: options.runId ?? context.threadId,
          },
          signal: context.signal ?? options.signal,
        });
        if (!outcome.blocked) return;
        const bucket = denials.get(context) ?? new Map<string, string>();
        bucket.set(call.id, outcome.blocked.reason);
        denials.set(context, bucket);
      } catch (error) {
        failure("PreToolUse 钩子执行", error);
      }
    },
    isToolAvailable(call, context) {
      return !denials.get(context)?.has(call.id);
    },
    projectToolResult(call, result, context) {
      const reason = denials.get(context)?.get(call.id);
      if (!reason) return Promise.resolve(result);
      return Promise.resolve({
        content: `插件钩子拒绝执行 ${call.name}：${reason}`,
        isError: true,
      });
    },
    async afterToolCall(call, result, context) {
      const bucket = denials.get(context);
      // 被拒绝的调用没有真正执行：与上游语义一致，不触发 PostToolUse。
      if (bucket?.has(call.id)) {
        bucket.delete(call.id);
        return;
      }
      if (context.signal?.aborted) return;
      try {
        await options.runHooks({
          event: "tool-post",
          hookInput: {
            tool_name: call.name,
            tool_input: call.arguments,
            tool_use_id: call.id,
            tool_call_id: call.id,
            run_id: options.runId ?? context.threadId,
            tool_response: toolResultText(result),
            is_error: result.isError === true,
          },
          signal: context.signal ?? options.signal,
        });
      } catch (error) {
        failure("PostToolUse 钩子执行", error);
      }
    },
  };
}
