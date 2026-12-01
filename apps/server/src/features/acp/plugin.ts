import { realpath } from "node:fs/promises";
import type {
  AcpSessionUpdate,
  AcpToolKind,
  StreamEvent,
} from "@kenfutwork/shared";
import type { AgentRunService } from "../../agent/runtime.js";
import { registerAcpRoutes } from "../../http/acp.js";
import type { PluginDefinition } from "../../kernel/types.js";
import type { ExecutionScopeHandle } from "../execution/scope-service.js";
import { ExecutionScopeError } from "../execution/scope-service.js";
import type { LocalActor } from "../local-instance/types.js";
import { ACP_ERROR_CODES } from "./protocol.js";
import { createAcpService } from "./service.js";
import {
  type AcpAgentHost,
  AcpError,
  type AcpPromptTurn,
  type AcpSessionBinding,
  type AcpSessionOpenInput,
} from "./types.js";

/**
 * ACP（Agent Client Protocol）外部客户端互操作插件。
 *
 * 定位是**外部编辑器的本机接入适配层**：把 ACP 会话与一轮提示桥到
 * `agentRuns` 的真实 Run 上（执行身份仍来自 Task 执行作用域，不从 cwd 猜测）。
 * 会话是内存态，外部客户端自己保存历史；KenFutWork 的会话历史仍由 Code UI 承担。
 *
 * 能力缝：Definition=`types.ts`，Provider=本文件的 agentRuns 桥 + `service.ts`，
 * Consumer=`http/acp.ts` 的 `POST /api/acp/rpc`。
 */

/** 工具名 → ACP 工具类别（只影响客户端图标与分组）。 */
const TOOL_KIND: Readonly<Record<string, AcpToolKind>> = {
  Read: "read",
  ReadPage: "read",
  Glob: "search",
  Grep: "search",
  Lsp: "search",
  project_search: "search",
  Write: "edit",
  Edit: "edit",
  ApplyPatch: "edit",
  delete_path: "delete",
  Bash: "execute",
  Terminal: "execute",
  codemode_run: "execute",
  web_search: "fetch",
  browser_open: "fetch",
  pr_status: "read",
  pr_create: "edit",
  pr_comment: "edit",
};

function toolKind(toolName: string): AcpToolKind {
  return TOOL_KIND[toolName] ?? "other";
}

/** 把一条真实 Run 事件映射成 ACP 会话更新；不产生更新的类型返回空数组。 */
export function streamEventUpdates(event: StreamEvent): AcpSessionUpdate[] {
  switch (event.type) {
    case "message.delta":
      return [
        {
          sessionUpdate: "agent_message_chunk",
          messageId: event.messageId,
          content: { type: "text", text: event.delta },
        },
      ];
    case "thinking.delta":
      return [
        {
          sessionUpdate: "agent_thought_chunk",
          messageId: event.messageId,
          content: { type: "text", text: event.delta },
        },
      ];
    case "tool.started":
      return [
        {
          sessionUpdate: "tool_call",
          toolCallId: event.toolCallId,
          title: event.toolName,
          kind: toolKind(event.toolName),
          status: "in_progress",
          ...(event.input ? { rawInput: event.input } : {}),
        },
      ];
    case "tool.completed":
      return [
        {
          sessionUpdate: "tool_call_update",
          toolCallId: event.toolCallId,
          // 缺省终态（旧事件）按完成处理；只有明确的错误/取消才记为 failed。
          status:
            event.status && event.status !== "success" ? "failed" : "completed",
          ...(event.outputText
            ? {
                content: [
                  {
                    type: "content" as const,
                    content: { type: "text" as const, text: event.outputText },
                  },
                ],
              }
            : {}),
          ...(event.output ? { rawOutput: event.output } : {}),
        },
      ];
    case "run.failed":
      return [
        {
          sessionUpdate: "agent_message_chunk",
          content: {
            type: "text",
            text: `本轮运行失败：${event.error.message}`,
          },
        },
      ];
    default:
      return [];
  }
}

/** 终态事件 → ACP 停止原因。 */
function stopReasonFor(event: StreamEvent | undefined) {
  if (!event) return "end_turn" as const;
  switch (event.type) {
    case "run.completed":
      return event.stopReason === "output_limit"
        ? ("max_tokens" as const)
        : ("end_turn" as const);
    case "run.canceled":
      return "cancelled" as const;
    default:
      return "end_turn" as const;
  }
}

/** agentRuns 桥：真实 Run 的生命周期、事件映射与取消。 */
export function createAgentRunsAcpHost(options: {
  runs: AgentRunService;
  openScope: (
    actor: LocalActor,
    taskId: string,
  ) => Promise<ExecutionScopeHandle>;
}): AcpAgentHost {
  /** 会话绑定 → 在途 runId：同一 Task 可开多个 ACP 会话，取消按会话定位。 */
  const activeRuns = new WeakMap<AcpSessionBinding, string>();

  return {
    async open(
      actor: LocalActor,
      input: AcpSessionOpenInput,
    ): Promise<AcpSessionBinding> {
      const scopeHandle = await options
        .openScope(actor, input.taskId)
        .catch((error: unknown) => {
          // Task 不存在/不属于当前实例是应用错误，不是协议错误。
          if (error instanceof ExecutionScopeError)
            throw new AcpError(ACP_ERROR_CODES.application, error.message);
          throw error;
        });
      const rootDirectory = scopeHandle.describe().rootDirectory;
      if (input.cwd) {
        // 客户端声明的工作目录只作核对：执行授权永远来自 Task 作用域。
        const declared = await realpath(input.cwd).catch(() => null);
        const root = await realpath(rootDirectory).catch(() => null);
        if (!declared || !root || declared !== root)
          throw new AcpError(
            ACP_ERROR_CODES.invalidParams,
            "客户端工作目录与 Task 主目录不一致，请改为该 Task 的目录后重试。",
          );
      }
      return {
        taskId: input.taskId,
        rootDirectory,
        ...(input.model ? { model: input.model } : {}),
        scopeHandle,
        close: async () => undefined,
      };
    },

    async prompt(turn: AcpPromptTurn) {
      const session = turn.session;
      const run = options.runs.createRun(
        {
          sessionId: session.taskId,
          conversationId: session.taskId,
          taskId: session.taskId,
          prompt: turn.text,
          preset: "code",
          ...(session.model ? { model: session.model } : {}),
        },
        {
          actor: turn.actor,
          scopeHandle: session.scopeHandle,
          ...(session.model ? { model: session.model } : {}),
        },
      );
      activeRuns.set(session, run.runId);
      const cancel = () => {
        options.runs.cancelRun(run.runId);
      };
      if (turn.signal.aborted) cancel();
      turn.signal.addEventListener("abort", cancel, { once: true });
      let terminal: StreamEvent | undefined;
      try {
        for await (const event of options.runs.streamRun(run.runId)) {
          if (
            event.type === "run.completed" ||
            event.type === "run.canceled" ||
            event.type === "run.failed"
          )
            terminal = event;
          // 客户端已取消（`session/cancel`）：不再向编辑器回传残尾，但仍把事件流消费到结束。
          // 提前 break 会关闭生成器，让 runtime 的收尾停在 turn-end 钩子的 yield 上：
          // 前台锁（leaveForeground）永不释放，同一 Task 下一轮会永久 foreground_busy。
          if (turn.signal.aborted) continue;
          for (const update of streamEventUpdates(event))
            await turn.onUpdate(update);
        }
        // 取消是本轮的真实语义：运行时按失败结算中止仍要回报 cancelled。
        return turn.signal.aborted ? "cancelled" : stopReasonFor(terminal);
      } finally {
        turn.signal.removeEventListener("abort", cancel);
        if (activeRuns.get(session) === run.runId) activeRuns.delete(session);
      }
    },

    async cancel(_actor: LocalActor, session: AcpSessionBinding) {
      const runId = activeRuns.get(session);
      if (!runId) return;
      options.runs.cancelRun(runId);
    },
  };
}

export function createAcpPlugin(): PluginDefinition {
  return {
    name: "acp",
    inject: ["localAccess", "executionScopes", "agentRuns"],
    apply() {},
    mounted(ctx) {
      // agentRuns 由后面的插件注册，只能在 mounted（全部 apply 完成、服务就绪）时取。
      const host = createAgentRunsAcpHost({
        runs: ctx.get("agentRuns"),
        openScope: (actor, taskId) =>
          ctx.get("executionScopes").openTask(actor, taskId),
      });
      const service = createAcpService({
        host,
        agentName: "KenFutWork",
        agentVersion: ctx.env.version,
      });
      ctx.effect(() => () => service.close());
      void registerAcpRoutes(ctx.app, {
        localAccess: ctx.get("localAccess"),
        acp: service,
      });
    },
  };
}
