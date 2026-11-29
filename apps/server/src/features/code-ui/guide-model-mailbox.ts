import type { EnginePlugin } from "../../agent/engine/types.js";
import type {
  AgentEventIdentity,
  AgentRunExtensionContext,
} from "../../agent/run-extension.js";
import type { ToolExecutionContext } from "../../kernel/types.js";
import type { LlmClient } from "../../providers/llm/types.js";
import type { ModelInvocationSnapshot } from "../../providers/types.js";

export interface CodeGuideMessage {
  id: string;
  text: string;
  modelInvocation: ModelInvocationSnapshot;
}

export interface CodeGuideConsumer {
  consumeGuides(context: ToolExecutionContext): Promise<CodeGuideMessage[]>;
  hasPendingGuides(context: ToolExecutionContext): Promise<boolean>;
}

export function createCodeGuideEnginePlugin(
  consumer: CodeGuideConsumer,
  identity: AgentEventIdentity,
  context: AgentRunExtensionContext,
  resolveInvocation: (
    invocation: ModelInvocationSnapshot,
  ) => Promise<LlmClient>,
): EnginePlugin {
  const execution = context.execution;
  const main =
    identity.agentCallId === undefined &&
    !!execution.actor &&
    !!execution.runId &&
    execution.scopeHandle?.role === "main" &&
    execution.scopeHandle.agentId === "main";
  return {
    async hasPendingModelInput() {
      return main && (await consumer.hasPendingGuides(execution));
    },
    async beforeModelRequest(request, engine) {
      if (!main) return;
      const guides = await consumer.consumeGuides(execution);
      const existing = new Set(
        engine.messages.flatMap((message) =>
          message.role === "user" && message.id ? [message.id] : [],
        ),
      );
      const added = guides.filter((guide) => !existing.has(guide.id));
      const latest = added.at(-1);
      if (latest) {
        if (!engine.selectLlm)
          throw new Error("当前Harness未提供冻结模型切换能力。");
        engine.selectLlm(await resolveInvocation(latest.modelInvocation));
      }
      for (const guide of added)
        await engine.append({
          type: "user_message",
          payload: { role: "user", id: guide.id, content: guide.text },
        });
      request.messages = engine.messages;
    },
  };
}

export { createCodeGuideMiddleware } from "../../agent/legacy-guide-mailbox.js";
