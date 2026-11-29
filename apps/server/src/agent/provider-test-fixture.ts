import type {
  RunToolResolutionContext,
  ToolRegistry,
} from "../kernel/types.js";
import type { LlmToolCall } from "../providers/llm/types.js";
import { MemoryAgentEventStore } from "./engine/event-store.js";
import {
  bindFirstPartyToolReceipts,
  createFirstPartyAgentProvider,
} from "./engine/provider.js";
import { fixtureLlm } from "./llm-test-fixture.js";
import type {
  AgentProviderContext,
  AgentProviderInput,
  AgentRuntimeProvider,
} from "./provider-contract.js";
import {
  consumeAgentProviderStream,
  openAgentProviderSession,
} from "./provider-contract.js";
import { createAgentProviderTools } from "./provider-tools.js";
import { projectKernelToolExecution } from "./tool-event-projection.js";
import { createToolExecutionReceipts } from "./tool-execution-receipts.js";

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

/** Real engine + registry; only the model response is scripted. */
export async function* fixtureToolTurn(input: {
  runId: string;
  sessionId: string;
  registry: ToolRegistry;
  resolution: RunToolResolutionContext;
  message: AgentProviderInput["messages"][number];
  calls: readonly (readonly LlmToolCall[])[];
}) {
  const identity = {
    runId: input.runId,
    sessionId: input.sessionId,
    conversationId: input.sessionId,
  };
  const receipts = createToolExecutionReceipts({
    runId: input.runId,
    project: (fact) => projectKernelToolExecution(fact, identity),
    publish: async () => {},
  });
  const context: AgentProviderContext = {
    ...identity,
    systemPrompt: "fixture",
    tools: createAgentProviderTools(input.registry, input.resolution, {
      runId: input.runId,
      observeToolExecution: receipts.observe,
    }),
  };
  let index = 0;
  const llm = fixtureLlm(() => {
    const calls = input.calls[index++] ?? [];
    return {
      assistantMessage: {
        role: "assistant",
        content: calls.length ? [...calls] : [{ type: "text", text: "完成" }],
      },
      stopReason: calls.length ? "tool_calls" : "stop",
      usage: { inputTokens: 1, outputTokens: 1 },
    };
  });
  const provider = createFirstPartyAgentProvider(() => ({
    instanceId: "fixture",
    threadId: input.sessionId,
    eventStore: new MemoryAgentEventStore(),
    llm,
    preset: input.resolution.preset,
  }));
  const session = await openAgentProviderSession(
    bindFirstPartyToolReceipts(provider, receipts.observeNative),
    context,
    receipts.gate,
  );
  if (!session) throw new Error("Fixture provider unavailable");
  yield* consumeAgentProviderStream(
    session,
    { messages: [input.message] },
    context,
    receipts.gate,
  );
}
