import { randomUUID } from "node:crypto";
import type {
  AgentRunExtension,
  AgentRunExtensionContext,
} from "../../agent/run-extension.js";
import { projectCanonicalToolEvent } from "../../agent/tool-event-projection.js";
import { ToolDeniedError } from "../../kernel/context.js";
import { publicToolArguments } from "../../kernel/tool-arguments.js";
import type { ToolExecutionContext, ToolRegistry } from "../../kernel/types.js";
import type { LocalActor } from "../local-instance/types.js";
import type { CuToolResult } from "./service.js";
import { CU_TOOL_PREFIX } from "./tools.js";

interface ActiveRun {
  context: AgentRunExtensionContext;
  controller: AbortController;
}

/** 仅接收真实Agent扩展点提供的事实；HTTP路径/参数不能签发执行身份或复活结束的Run。 */
export function createActiveComputerUseRuns(registry: ToolRegistry) {
  const active = new Map<string, ActiveRun>();
  const closeRun = (runId: string) => {
    const entry = active.get(runId);
    active.delete(runId);
    entry?.controller.abort();
  };
  const requireRun = (actor: LocalActor, runId: string): ActiveRun => {
    const entry = active.get(runId);
    const execution = entry?.context.execution;
    if (
      !entry ||
      !execution?.actor ||
      execution.actor.instanceId !== actor.instanceId ||
      (execution.scopeHandle !== undefined &&
        execution.scopeHandle.role !== "main") ||
      (execution.delegationDepth ?? 0) > 0
    )
      throw new ToolDeniedError(
        "computer-use",
        "没有属于当前实例的活动主 Run。",
      );
    execution.signal?.throwIfAborted();
    return entry;
  };
  const extension: AgentRunExtension = {
    preset: "shared",
    createEngineExtension(identity, context, options) {
      if (
        identity.agentCallId ||
        (options.purpose && options.purpose !== "agent")
      )
        return;
      return {
        plugin: {
          beforeModelRequest() {
            const execution = context?.execution;
            if (
              !context ||
              !execution?.runId ||
              !execution.actor ||
              !execution.signal ||
              (execution.scopeHandle !== undefined &&
                execution.scopeHandle.role !== "main") ||
              (execution.delegationDepth ?? 0) > 0
            )
              return;
            execution.signal.throwIfAborted();
            if (active.has(execution.runId)) return;
            active.set(execution.runId, {
              context,
              controller: new AbortController(),
            });
          },
        },
      };
    },
  };
  const resolveContext = (
    actor: LocalActor,
    runId: string,
    signal: AbortSignal,
  ): ToolExecutionContext => {
    const entry = requireRun(actor, runId);
    const execution = entry.context.execution;
    return {
      ...execution,
      toolCallId: `computer-use-mcp:${randomUUID()}`,
      signal: AbortSignal.any([
        entry.controller.signal,
        ...(execution.signal ? [execution.signal] : []),
        signal,
      ]),
    };
  };
  const execute = async (
    actor: LocalActor,
    runId: string,
    name: string,
    args: Record<string, unknown>,
    execution: ToolExecutionContext,
  ): Promise<CuToolResult> => {
    if (!name.startsWith(CU_TOOL_PREFIX))
      throw new ToolDeniedError(name, "此出口只允许桌面工具。");
    const entry = requireRun(actor, runId);
    const definition = registry.require(name);
    const identity = { toolName: name, toolCallId: execution.toolCallId };
    const emit = async (payload: Record<string, unknown>) => {
      if (active.get(runId) !== entry) return;
      // 事件出口只服务界面展示；无 Task 或出口缺省的运行跳过，工具结果仍正常返回。
      const taskId = entry.context.execution.scopeHandle?.describe().taskId;
      const publish = entry.context.execution.publishToolEvent;
      if (!taskId || !publish) return;
      for await (const event of projectCanonicalToolEvent(
        { ...identity, ...payload },
        { runId, sessionId: taskId, conversationId: taskId },
      ))
        await publish(event);
    };
    await emit({
      phase: "started",
      input: publicToolArguments(definition, args),
    });
    try {
      const result = (await registry.execute(
        name,
        args,
        execution,
      )) as CuToolResult;
      await emit({
        phase: "completed",
        output: {
          ...(result.canonicalOutput ?? result),
          ...(result.display ? { display: result.display } : {}),
        },
      });
      return result;
    } catch (error) {
      await emit({
        phase: "failed",
        error: error instanceof Error ? error.message : String(error),
      });
      if (error instanceof ToolDeniedError)
        return {
          isError: true,
          content: [{ type: "text", text: error.message }],
          structuredContent: {
            error: { code: "tool_denied", actionSent: false },
          },
        };
      throw error;
    }
  };
  return {
    extension,
    assertRun: (actor: LocalActor, runId: string) => {
      requireRun(actor, runId);
    },
    resolveContext,
    execute,
    closeRun,
    findRun(filter: {
      instanceId: string;
      runId?: string | undefined;
      taskId?: string | undefined;
    }): { runId: string; taskId?: string | undefined } | undefined {
      for (const [runId, entry] of active) {
        const execution = entry.context.execution;
        if (execution.actor?.instanceId !== filter.instanceId) continue;
        if (filter.runId && runId !== filter.runId) continue;
        const taskId = execution.scopeHandle?.describe().taskId;
        if (filter.taskId && taskId !== filter.taskId) continue;
        return { runId, ...(taskId ? { taskId } : {}) };
      }
      return undefined;
    },
    dispose: () => {
      for (const runId of active.keys()) closeRun(runId);
    },
  };
}
