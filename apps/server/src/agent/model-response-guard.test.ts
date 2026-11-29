import { expect, it, vi } from "vitest";
import { sse } from "../providers/llm/test-http.js";
import { MemoryAgentEventStore } from "./engine/event-store.js";
import { createFirstPartyAgentProvider } from "./engine/provider.js";
import { modelFixture } from "./engine/test-llm.js";
import {
  type AgentProviderContext,
  consumeAgentProviderStream,
  openAgentProviderSession,
} from "./provider-contract.js";

it.each(["", "visible content"])(
  "残缺工具参数不执行（正文=%s），公开停止原因 output_limit",
  async (content) => {
    const model = await modelFixture((_, res) =>
      sse(res, [
        {
          choices: [
            {
              index: 0,
              delta: {
                role: "assistant",
                content,
                tool_calls: [
                  {
                    index: 0,
                    id: "invalid-call",
                    type: "function",
                    function: { name: "Write", arguments: "{broken json" },
                  },
                ],
              },
              finish_reason: "tool_calls",
            },
          ],
        },
      ]),
    );
    const execute = vi.fn(async () => "unexpected");
    const store = new MemoryAgentEventStore();
    const context: AgentProviderContext = {
      runId: "fixture",
      sessionId: "malformed",
      conversationId: "malformed",
      systemPrompt: "test",
      tools: {
        catalog: [{ name: "Write", description: "test", parameters: {} }],
        execute,
      },
    };
    const provider = createFirstPartyAgentProvider(() => ({
      instanceId: "fixture",
      threadId: context.sessionId,
      eventStore: store,
      llm: model.llm,
      preset: "code",
    }));
    const session = await openAgentProviderSession(provider, context);
    if (!session) throw new Error("session missing");
    const events = [];
    const input = { messages: [{ content: "test" }] };
    // An entirely empty truncated response is rejected by the host's separate
    // no-result guard; verify the provider's output-limit contract directly.
    const stream = content
      ? consumeAgentProviderStream(session, input, context)
      : session.stream(input);
    for await (const event of stream) events.push(event);
    expect(events.at(-1)).toMatchObject({
      type: "run.completed",
      stopReason: "output_limit",
    });
    expect(execute).not.toHaveBeenCalled();
    expect(model.hits).toHaveLength(1);
    expect(events.some((event) => event.type === "tool.completed")).toBe(false);
  },
);
