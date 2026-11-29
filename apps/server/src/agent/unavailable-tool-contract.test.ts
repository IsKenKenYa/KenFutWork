import { expect, it, vi } from "vitest";
import { archiveTaskFixture } from "../features/context-history/test-fixture.js";
import type { LlmRequest } from "../providers/llm/types.js";
import { MemoryAgentEventStore } from "./engine/event-store.js";
import {
  bindFirstPartyToolReceipts,
  createFirstPartyAgentProvider,
} from "./engine/provider.js";
import { fixtureLlm } from "./llm-test-fixture.js";
import {
  type AgentProviderContext,
  consumeAgentProviderStream,
  openAgentProviderSession,
} from "./provider-contract.js";
import { createToolExecutionReceipts } from "./tool-execution-receipts.js";

it.each(["GoneTool", "read_file"])(
  "不可用工具 %s 不执行且公开错误，模型可以继续",
  async (toolName) => {
    const task = await archiveTaskFixture();
    try {
      const read = vi.spyOn(task.handle.backend, "read");
      const requests: LlmRequest[] = [];
      const execute = vi.fn(async () => "unexpected");
      const llm = fixtureLlm((request) => {
        requests.push(request);
        if (requests.length > 2) throw new Error("unexpected retry");
        return {
          assistantMessage: {
            role: "assistant",
            content:
              requests.length === 1
                ? [
                    {
                      type: "toolCall",
                      id: "actual-unavailable-call",
                      name: toolName,
                      arguments: {},
                    },
                  ]
                : [
                    {
                      type: "text",
                      text: "continued after actual tool failure",
                    },
                  ],
          },
          stopReason: requests.length === 1 ? "tool_calls" : "stop",
          usage: { inputTokens: 1, outputTokens: 1 },
        };
      });
      const context: AgentProviderContext = {
        runId: "fixture",
        sessionId: task.identity.taskId,
        conversationId: task.identity.taskId,
        systemPrompt: "use available tools",
        tools: { catalog: [], execute },
      };
      const provider = createFirstPartyAgentProvider(() => ({
        instanceId: task.identity.instanceId,
        threadId: task.identity.taskId,
        eventStore: new MemoryAgentEventStore(),
        llm,
        preset: "code",
      }));
      const receipts = createToolExecutionReceipts({
        runId: context.runId,
        project: async () => [],
        publish: async () => {},
      });
      const session = await openAgentProviderSession(
        bindFirstPartyToolReceipts(provider, receipts.observeNative),
        context,
        receipts.gate,
      );
      if (!session) throw new Error("session missing");
      const events = [];
      for await (const event of consumeAgentProviderStream(
        session,
        { messages: [{ content: "attempt tool" }] },
        context,
        receipts.gate,
      ))
        events.push(event);
      expect(
        events.filter(
          (event) =>
            event.type === "tool.started" || event.type === "tool.completed",
        ),
      ).toEqual([
        expect.objectContaining({
          type: "tool.started",
          toolName,
          toolCallId: "actual-unavailable-call",
        }),
        expect.objectContaining({
          type: "tool.completed",
          toolName,
          toolCallId: "actual-unavailable-call",
          status: "error",
        }),
      ]);
      expect(requests[1]?.messages).toContainEqual(
        expect.objectContaining({
          role: "toolResult",
          isError: true,
          toolCallId: "actual-unavailable-call",
        }),
      );
      expect(events.at(-1)).toMatchObject({ type: "run.completed" });
      expect(execute).not.toHaveBeenCalled();
      expect(read).not.toHaveBeenCalled();
    } finally {
      await task.cleanup();
    }
  },
);
