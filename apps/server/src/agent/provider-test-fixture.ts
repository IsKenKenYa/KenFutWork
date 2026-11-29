import type {
  AgentProviderContext,
  AgentProviderInput,
  AgentRuntimeProvider,
} from "./provider-contract.js";

/** Explicit host-port fake: never constructs SDK state and never bypasses tool receipts. */
export function fixtureProvider(
  action?: (
    context: AgentProviderContext,
    input: AgentProviderInput,
  ) => void | Promise<void>,
  text = "完成",
): AgentRuntimeProvider {
  return {
    id: "fixture",
    open(context) {
      return {
        async *stream(input) {
          const base = {
            runId: context.runId,
            timestamp: new Date().toISOString(),
          };
          yield {
            ...base,
            type: "run.started",
            sessionId: context.sessionId,
            conversationId: context.conversationId,
          };
          await action?.(context, input);
          context.signal?.throwIfAborted();
          yield {
            ...base,
            type: "message.delta",
            messageId: `fixture-${context.runId}`,
            delta: text,
          };
          yield { ...base, type: "run.completed", stopReason: "completed" };
        },
      };
    },
  };
}
