import { expect, it } from "vitest";
import { MemoryAgentEventStore } from "./engine/event-store.js";
import { runEngineTurn } from "./engine/loop.js";
import { createToolGuardsPlugin } from "./engine/plugins/tool-guards.js";
import type { EngineTool, EngineToolResult } from "./engine/types.js";
import { fixtureLlm } from "./llm-test-fixture.js";

it("抛错与返回式错误共用失败计数，成功清零，其他工具独立计数，错误脱敏", async () => {
  const original: EngineToolResult = {
    isError: true,
    content: [{ type: "text", text: "生成结果保存失败" }],
  };
  const fail = () => {
    throw new Error("上游 5002 Bearer test-secret-value");
  };
  const outcomes = [fail, () => original, () => ({ content: "ok" }), fail];
  const names = ["search", "search", "other", "search", "search"];
  let index = 0;
  const llm = fixtureLlm(() => {
    const name = names[index];
    const id = `call-${index++}`;
    return {
      assistantMessage: {
        role: "assistant",
        content: name
          ? [{ type: "toolCall", id, name, arguments: {} }]
          : [{ type: "text", text: "done" }],
      },
      stopReason: name ? "tool_calls" : "stop",
      usage: { inputTokens: 1, outputTokens: 1 },
    };
  });
  const tool = (name: string, execute: EngineTool["execute"]): EngineTool => ({
    name,
    description: name,
    parameters: {},
    execute,
  });
  const result = await runEngineTurn({
    instanceId: "fixture",
    threadId: "guard",
    eventStore: new MemoryAgentEventStore(),
    llm,
    systemPrompt: "test",
    initialMessages: [{ role: "user", content: "test" }],
    plugins: [createToolGuardsPlugin({ maxConsecutiveFailures: 2 })],
    tools: [
      tool("search", async () => {
        const next = outcomes.shift();
        if (!next) throw new Error("unexpected retry");
        return next();
      }),
      tool("other", async () => fail()),
    ],
  });
  expect(result.reason).toBe("stop");
  const errors = result.messages.filter(
    (message) => message.role === "toolResult",
  );
  expect(errors).toEqual([
    expect.objectContaining({
      toolCallId: "call-0",
      isError: true,
      content: expect.stringContaining("工具 search 执行失败：上游 5002"),
    }),
    expect.objectContaining({
      toolCallId: "call-1",
      isError: true,
      content: [
        { type: "text", text: "生成结果保存失败" },
        { type: "text", text: expect.stringContaining("不要再重试") },
      ],
    }),
    expect.objectContaining({
      toolCallId: "call-2",
      isError: true,
      content: expect.stringContaining("工具级失败"),
    }),
    expect.objectContaining({ toolCallId: "call-3", content: "ok" }),
    expect.objectContaining({
      toolCallId: "call-4",
      isError: true,
      content: expect.stringContaining("工具级失败"),
    }),
  ]);
  expect(JSON.stringify(errors)).not.toContain("test-secret-value");
  expect(errors[2]?.content).not.toContain("不要再重试");
  expect(errors[4]?.content).not.toContain("不要再重试");
  expect(original.content).toEqual([
    { type: "text", text: "生成结果保存失败" },
  ]);
});

it("不可用工具按名称累计失败次数，达到阈值后提示停止重试", async () => {
  const names = ["missing", "other", "missing", "missing"];
  let index = 0;
  const llm = fixtureLlm(() => {
    const name = names[index];
    const id = `call-${index++}`;
    return {
      assistantMessage: {
        role: "assistant",
        content: name
          ? [{ type: "toolCall", id, name, arguments: {} }]
          : [{ type: "text", text: "done" }],
      },
      stopReason: name ? "tool_calls" : "stop",
      usage: { inputTokens: 1, outputTokens: 1 },
    };
  });
  const result = await runEngineTurn({
    instanceId: "fixture",
    threadId: "unavailable-guard",
    eventStore: new MemoryAgentEventStore(),
    llm,
    systemPrompt: "test",
    initialMessages: [{ role: "user", content: "test" }],
    plugins: [createToolGuardsPlugin({ maxConsecutiveFailures: 2 })],
    tools: [],
  });
  expect(result.reason).toBe("stop");
  const errors = result.messages.filter(
    (message) => message.role === "toolResult",
  );
  expect(errors).toEqual([
    expect.objectContaining({
      toolCallId: "call-0",
      isError: true,
      content: "工具 missing 不可用，请选择已提供的工具。",
    }),
    expect.objectContaining({
      toolCallId: "call-1",
      isError: true,
      content: "工具 other 不可用，请选择已提供的工具。",
    }),
    ...[2, 3].map((count) =>
      expect.objectContaining({
        toolCallId: `call-${count}`,
        isError: true,
        content: expect.stringContaining(
          `工具 missing 不可用，请选择已提供的工具。\n\n该工具已连续失败 ${count} 次，**不要再重试它**`,
        ),
      }),
    ),
  ]);
});
