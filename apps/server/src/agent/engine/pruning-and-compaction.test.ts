import sharp from "sharp";
import { expect, it, vi } from "vitest";
import { png } from "../../providers/llm/test-http.js";
import { fixtureLlm } from "../llm-test-fixture.js";
import { MemoryAgentEventStore } from "./event-store.js";
import { runEngineTurn } from "./loop.js";
import {
  createPruningAndCompactionPlugin,
  estimateRequestTokens,
  estimateTextTokens,
  findSafeCompactionSplit,
} from "./plugins/pruning-and-compaction.js";
import { calls, modelFixture, reply, summary } from "./test-llm.js";
import type { EngineMessage } from "./types.js";

const base = {
  instanceId: "local",
  threadId: "thread",
  systemPrompt: "stable",
  initialMessages: [{ role: "user" as const, content: "start" }],
};

it("用户和工具图片按张估算，压缩程度不会改变预算或原图", async () => {
  const image = sharp({
    create: { width: 512, height: 384, channels: 3, background: "white" },
  });
  const data = (await image.png({ compressionLevel: 0 }).toBuffer()).toString(
    "base64",
  );
  const compressed = (
    await image.png({ compressionLevel: 9 }).toBuffer()
  ).toString("base64");
  const estimate = (messages: EngineMessage[]) =>
    estimateRequestTokens({ systemPrompt: "", messages });
  const picture = { type: "image" as const, mimeType: "image/png", data };
  const user: EngineMessage = { role: "user", content: [picture] };
  const tool: EngineMessage = {
    role: "toolResult",
    name: "Read",
    toolCallId: "read",
    content: [picture],
  };
  const tokens = estimate([user, tool]);
  expect(tokens).toBeLessThan(128_000);
  expect(tokens - estimate([user])).toBeGreaterThan(1_000);
  expect(estimate([user])).toBeGreaterThan(1_000);
  expect(tokens).toBe(
    estimate([
      { ...user, content: [{ ...picture, data: compressed }] },
      { ...tool, content: [{ ...picture, data: compressed }] },
    ]),
  );
  expect(estimate([{ role: "user", content: data }])).toBeGreaterThan(128_000);
  expect(
    estimate([
      {
        role: "assistant",
        content: [
          { type: "toolCall", id: "read", name: "Read", arguments: picture },
        ],
      },
    ]),
  ).toBeGreaterThan(128_000);
  expect(user.content).toEqual([
    { type: "image", mimeType: "image/png", data },
  ]);
});

it("低压力连续十轮工具请求的前缀逐字节不变", async () => {
  const model = await modelFixture((_, res, index) =>
    index < 10
      ? calls(res, [{ id: `call-${index}`, name: "read", args: "{}" }])
      : reply(res),
  );
  const store = new MemoryAgentEventStore();
  await runEngineTurn({
    ...base,
    eventStore: store,
    llm: model.llm,
    plugins: [
      createPruningAndCompactionPlugin({
        contextWindow: 100000,
        toolResultPruneThresholdChars: 512,
        toolResultPruneKeepRecent: 1,
      }),
    ],
    tools: [
      {
        name: "read",
        description: "read",
        parameters: { type: "object" },
        execute: async () => ({ content: "字".repeat(1500) }),
      },
    ],
  });
  expect(model.hits).toHaveLength(11);
  for (let i = 1; i < model.hits.length; i++) {
    const previous = model.hits[i - 1]?.body.messages as object[];
    const next = model.hits[i]?.body.messages as object[];
    expect(JSON.stringify(next.slice(0, previous.length))).toBe(
      JSON.stringify(previous),
    );
  }
  expect(
    (await store.readOriginalHistory(base.threadId, 0, 100)).some(
      (event) => event.type === "prune" || event.type === "compaction",
    ),
  ).toBe(false);
});
async function seed(store: MemoryAgentEventStore) {
  const old = `start ${"x".repeat(4000)} end`;
  const oldContent: EngineMessage["content"] = [
    { type: "text", text: old },
    { type: "image", mimeType: "image/png", data: png },
  ];
  await store.append(base.threadId, {
    type: "user_message",
    payload: { role: "user", content: "history" },
  });
  for (let i = 0; i < 2; i++) {
    await store.append(base.threadId, {
      type: "assistant_message",
      payload: {
        role: "assistant",
        content: [
          { type: "toolCall", id: `a${i}`, name: "read", arguments: {} },
        ],
      },
    });
    await store.append(base.threadId, {
      type: "tool_result",
      payload: {
        role: "toolResult",
        toolCallId: `a${i}`,
        name: "read",
        content: i === 0 ? oldContent : "y".repeat(4000),
      },
    });
  }
  return oldContent;
}
it("压力触发分代修剪和旧图卸载，原文仍可分页读出，下降后无需摘要", async () => {
  const model = await modelFixture((_, res) => reply(res));
  const store = new MemoryAgentEventStore();
  const original = await seed(store);
  const result = await runEngineTurn({
    ...base,
    eventStore: store,
    llm: model.llm,
    plugins: [
      createPruningAndCompactionPlugin({
        contextWindow: 2000,
        toolResultPruneThresholdChars: 512,
        toolResultPruneKeepRecent: 1,
        contextKeepRecentImages: 0,
      }),
    ],
  });
  expect(model.hits).toHaveLength(1);
  expect(JSON.stringify(result.messages)).toContain("较早的工具结果已折叠");
  expect(JSON.stringify(result.messages)).toContain("较早的图片已省略");
  expect(
    (await store.readOriginalHistory(base.threadId, 2, 1))[0]?.payload,
  ).toMatchObject({ content: original });
  const history = await store.readOriginalHistory(base.threadId, 0, 100);
  expect(history.filter((event) => event.type === "prune")).toHaveLength(1);
  expect(history.some((event) => event.type === "compaction")).toBe(false);
  expect(await store.readMessages(base.threadId)).toEqual(result.messages);
});
it("修剪不足时调用当前 LlmClient.complete 摘要并记录 compaction，手动压缩共用入口", async () => {
  const model = await modelFixture((hit, res) =>
    hit.body.stream === false ? summary(res) : reply(res),
  );
  const store = new MemoryAgentEventStore();
  await seed(store);
  const plugin = createPruningAndCompactionPlugin({
    contextWindow: 1000,
    toolResultPruneThresholdChars: 512,
    toolResultPruneKeepRecent: 1,
  });
  let compacted = 0;
  const result = await runEngineTurn({
    ...base,
    eventStore: store,
    llm: model.llm,
    plugins: [
      plugin,
      {
        beforeCompaction() {
          compacted++;
        },
      },
    ],
  });
  expect(compacted).toBe(1);
  expect(model.hits.map((hit) => hit.body.stream)).toEqual([false, true]);
  const compactInput = JSON.stringify(model.hits[0]?.body.messages);
  expect(compactInput).toContain("image/png");
  expect(compactInput).not.toContain(png);
  expect(result.messages[0]).toEqual({
    role: "user",
    content: "[此前会话摘要]\n会话摘要",
    summary: true,
  });
  const events = await store.readOriginalHistory(base.threadId, 0, 100);
  expect(events.map((event) => event.type)).toContain("compaction");
  expect(events.filter((event) => event.type === "tool_result")).toHaveLength(
    2,
  );
  await runEngineTurn({
    ...base,
    eventStore: store,
    llm: model.llm,
    plugins: [
      {
        beforeModelRequest: async (request, context) => {
          await plugin.compactNow(context);
          request.messages = context.messages;
        },
      },
    ],
  });
  expect(
    (await store.readOriginalHistory(base.threadId, 0, 100)).filter(
      (event) => event.type === "compaction",
    ),
  ).toHaveLength(2);
});

it("autoCompactEnabled=false 时保留工具结果修剪，仅禁用自动摘要压缩", async () => {
  const model = await modelFixture((_, res) => reply(res));
  const store = new MemoryAgentEventStore();
  await seed(store);
  const result = await runEngineTurn({
    ...base,
    eventStore: store,
    llm: model.llm,
    plugins: [
      createPruningAndCompactionPlugin({
        contextWindow: 1000,
        autoCompactEnabled: false,
        toolResultPruneThresholdChars: 512,
        toolResultPruneKeepRecent: 1,
      }),
    ],
  });
  expect(model.hits).toHaveLength(1);
  expect(JSON.stringify(result.messages)).toContain("较早的工具结果已折叠");
  const history = await store.readOriginalHistory(base.threadId, 0, 100);
  expect(history.filter((event) => event.type === "prune")).toHaveLength(1);
  expect(history.some((event) => event.type === "compaction")).toBe(false);
});

it("多语种 Token 估算对中文字符按约 1.2 token/字加权，避免延迟触发修剪", () => {
  const ascii = "a".repeat(100);
  const cjk = "中".repeat(100);
  expect(estimateTextTokens(ascii)).toBe(25);
  expect(estimateTextTokens(cjk)).toBe(120);
});

it.each(["not-reduced", "append-failure", "revoked"] as const)(
  "维护摘要 %s 不提交压缩或覆盖旧引用",
  async (kind) => {
    const store = new MemoryAgentEventStore();
    await seed(store);
    const reference = await store.captureReference(base.threadId);
    const before = await store.readMessages(base.threadId);
    const controller = new AbortController();
    const llm = fixtureLlm(() => {
      if (kind === "revoked") controller.abort(new Error("scope revoked"));
      return {
        assistantMessage: {
          role: "assistant",
          content: [
            {
              type: "text",
              text: kind === "not-reduced" ? "x".repeat(20000) : "摘要",
            },
          ],
        },
        stopReason: "stop",
        usage: { inputTokens: 10, outputTokens: 2 },
      };
    });
    const append = store.appendBatch.bind(store);
    if (kind === "append-failure")
      vi.spyOn(store, "appendBatch").mockImplementation(
        (thread, events, head) => {
          if (events.some((event) => event.type === "compaction"))
            return Promise.reject(new Error("commit failed"));
          return append(thread, events, head);
        },
      );
    const plugin = createPruningAndCompactionPlugin();
    const request = runEngineTurn({
      ...base,
      eventStore: store,
      llm,
      signal: controller.signal,
      async maintenance(context) {
        const result = await plugin.compactNow(context, "manual-compaction");
        expect(result).toBe("not_reduced");
      },
    });
    if (kind === "not-reduced")
      await expect(request).resolves.toMatchObject({ reason: "stop" });
    else
      await expect(request).rejects.toThrow(
        kind === "revoked" ? "scope revoked" : "commit failed",
      );
    expect(await store.captureReference(base.threadId)).toEqual(reference);
    expect(await store.readMessages(base.threadId)).toEqual(before);
    expect(
      (await store.readOriginalHistory(base.threadId, 0, 100)).some(
        (event) => event.type === "compaction",
      ),
    ).toBe(false);
  },
);

it("findSafeCompactionSplit 保持工具调用与结果配对平衡，不把交错调用切碎", () => {
  const messages: EngineMessage[] = [
    { role: "user", content: "start" },
    {
      role: "assistant",
      content: [
        { type: "toolCall", id: "c1", name: "read", arguments: {} },
        { type: "toolCall", id: "c2", name: "read", arguments: {} },
      ],
    },
    { role: "toolResult", toolCallId: "c1", name: "read", content: "r1" },
    { role: "user", content: "mid-note" },
    { role: "toolResult", toolCallId: "c2", name: "read", content: "r2" },
    { role: "assistant", content: [{ type: "text", text: "done" }] },
  ];
  // keepMessages=3 时 target=3（指向 mid-note），但此时 c2 仍未闭合，必须回退到索引 1（assistant 之前）
  expect(findSafeCompactionSplit(messages, 3)).toBe(1);
  // keepMessages=1 时 target=5（指向最后一条 assistant），此时 c1/c2 均已闭合，可安全切在 5
  expect(findSafeCompactionSplit(messages, 1)).toBe(5);
});

it("上游返回 context_length_exceeded 时自动触发 overflow 压缩并重试成功", async () => {
  const store = new MemoryAgentEventStore();
  await seed(store);
  let streamCalls = 0;
  let completeCalls = 0;
  const llm = {
    protocol: "openai-compatible" as const,
    model: "test-model",
    async *stream() {
      streamCalls += 1;
      if (streamCalls === 1) {
        throw new Error("400 context_length_exceeded: prompt is too long");
      }
      yield { type: "text_delta" as const, delta: "recovered" };
      yield {
        type: "done" as const,
        assistantMessage: {
          role: "assistant" as const,
          content: [{ type: "text" as const, text: "recovered" }],
        },
        stopReason: "stop" as const,
        usage: { inputTokens: 20, outputTokens: 5 },
      };
    },
    async complete() {
      completeCalls += 1;
      // 首次摘要瞬时失败，验证 compactionRetries=1 自动重试成功
      if (completeCalls === 1) throw new Error("temporary 503");
      return {
        assistantMessage: {
          role: "assistant" as const,
          content: [{ type: "text" as const, text: "精简摘要" }],
        },
        stopReason: "stop" as const,
        usage: { inputTokens: 10, outputTokens: 4 },
      };
    },
  };
  const result = await runEngineTurn({
    ...base,
    eventStore: store,
    llm,
    plugins: [
      createPruningAndCompactionPlugin({
        contextWindow: 1_000_000, // 故意给超大窗口确保不会走事前阈值，专测 overflow 恢复
        keepMessages: 0,
        compactionRetries: 1,
      }),
    ],
  });
  expect(result.reason).toBe("stop");
  expect(streamCalls).toBe(2);
  expect(completeCalls).toBe(2);
  const history = await store.readOriginalHistory(base.threadId, 0, 100);
  expect(history.some((event) => event.type === "compaction")).toBe(true);
});
