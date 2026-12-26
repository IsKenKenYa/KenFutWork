import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, onTestFinished } from "vitest";
import { FilesystemBackend } from "./backends/local.js";
import { createDesignBackendTools } from "./backends/tools.js";
import { MemoryAgentEventStore } from "./engine/event-store.js";
import { runEngineTurn } from "./engine/loop.js";
import { calls, modelFixture, reply } from "./engine/test-llm.js";
import type { EngineTool, EngineToolResult } from "./engine/types.js";
import { fixtureLlm } from "./llm-test-fixture.js";

it("不同文件读取失败时分别保留错误，下一次读取正常文件仍可成功", async () => {
  const rootDir = await mkdtemp(join(tmpdir(), "tool-read-"));
  onTestFinished(() => rm(rootDir, { recursive: true, force: true }));
  await writeFile(join(rootDir, "ready.txt"), "文件内容");
  const paths = ["one.txt", "two.txt", "three.txt", "ready.txt"];
  const model = await modelFixture((_, res, index) => {
    const path = paths[index];
    if (!path) return reply(res);
    calls(res, [
      {
        id: String(index),
        name: "read_file",
        args: JSON.stringify({ file_path: path }),
      },
    ]);
  });
  const result = await runEngineTurn({
    instanceId: "fixture",
    threadId: "read",
    eventStore: new MemoryAgentEventStore(),
    llm: model.llm,
    systemPrompt: "test",
    initialMessages: [{ role: "user", content: "依次读取四个文件" }],
    tools: createDesignBackendTools(new FilesystemBackend({ rootDir })),
  });
  const outputs = result.messages
    .filter((message) => message.role === "toolResult")
    .map((message) => JSON.parse(String(message.content)));
  expect(outputs).toEqual([
    { error: expect.stringContaining("one.txt") },
    { error: expect.stringContaining("two.txt") },
    { error: expect.stringContaining("three.txt") },
    expect.objectContaining({ content: "文件内容" }),
  ]);
});

it("工具抛出的错误隐藏凭据，工具返回的错误内容保持完整", async () => {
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
      content: "工具 search 执行失败：上游 5002 Bearer ***",
    }),
    expect.objectContaining({
      toolCallId: "call-1",
      isError: true,
      content: [{ type: "text", text: "生成结果保存失败" }],
    }),
    expect.objectContaining({
      toolCallId: "call-2",
      isError: true,
      content: "工具 other 执行失败：上游 5002 Bearer ***",
    }),
    expect.objectContaining({ toolCallId: "call-3", content: "ok" }),
    expect.objectContaining({
      toolCallId: "call-4",
      isError: true,
      content: "工具 search 执行失败：上游 5002 Bearer ***",
    }),
  ]);
  expect(JSON.stringify(errors)).not.toContain("test-secret-value");
  expect(original.content).toEqual([
    { type: "text", text: "生成结果保存失败" },
  ]);
});

it("重复调用不可用工具仍准确说明可选工具", async () => {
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
    tools: [],
  });
  expect(result.reason).toBe("stop");
  const errors = result.messages.filter(
    (message) => message.role === "toolResult",
  );
  expect(errors).toEqual(
    names.map((name, index) =>
      expect.objectContaining({
        toolCallId: `call-${index}`,
        isError: true,
        content: `工具 ${name} 不可用，请选择已提供的工具。`,
      }),
    ),
  );
});
