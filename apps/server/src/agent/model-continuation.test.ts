import { expect, it } from "vitest";
import type { LlmRequest } from "../providers/llm/types.js";
import { MemoryAgentEventStore } from "./engine/event-store.js";
import { runEngineTurn } from "./engine/loop.js";
import { fixtureLlm } from "./llm-test-fixture.js";

it.each([false, true])(
  "模型续跑保留中间答复、工具结果及指导且只执行一次（tool=%s）",
  async (withTool) => {
    const requests: LlmRequest[] = [];
    const guide = {
      role: "user" as const,
      id: "guide",
      content: "按这条指导继续",
    };
    const initial = { role: "user" as const, content: "原始请求" };
    const intermediate = {
      role: "assistant" as const,
      content: [
        { type: "text" as const, text: "真实中间答复" },
        ...(withTool
          ? [
              {
                type: "toolCall" as const,
                id: "lookup-call",
                name: "lookup",
                arguments: { value: "证据" },
              },
            ]
          : []),
      ],
    };
    const final = {
      role: "assistant" as const,
      content: [{ type: "text" as const, text: "真实最终答复" }],
    };
    let executions = 0;
    let guiding = true;
    const store = new MemoryAgentEventStore();
    const result = await runEngineTurn({
      instanceId: "fixture",
      threadId: "continuation",
      eventStore: store,
      systemPrompt: "test",
      initialMessages: [initial],
      llm: fixtureLlm((request) => {
        requests.push(structuredClone(request));
        if (requests.length > 2) throw new Error("unexpected continuation");
        return {
          assistantMessage: requests.length === 1 ? intermediate : final,
          stopReason: requests.length === 1 && withTool ? "tool_calls" : "stop",
          usage: { inputTokens: 1, outputTokens: 1 },
        };
      }),
      tools: [
        {
          name: "lookup",
          description: "证据",
          parameters: {},
          execute: async (args) => {
            executions++;
            return { content: `真实工具结果：${args.value}` };
          },
        },
      ],
      getSteeringMessages: async () => {
        if (!guiding) return [];
        guiding = false;
        return [guide];
      },
    });
    expect(result.reason).toBe("stop");
    expect(executions).toBe(withTool ? 1 : 0);
    expect(requests).toHaveLength(2);
    expect(requests[0]?.messages).toEqual([initial]);
    const history = [
      initial,
      expect.objectContaining(intermediate),
      ...(withTool
        ? [
            {
              role: "toolResult",
              toolCallId: "lookup-call",
              name: "lookup",
              content: "真实工具结果：证据",
            },
          ]
        : []),
      guide,
    ];
    expect(requests[1]?.messages).toEqual(history);
    expect(result.messages).toEqual([
      ...history,
      expect.objectContaining(final),
    ]);
    expect(await store.readMessages("continuation")).toEqual(result.messages);
  },
);
