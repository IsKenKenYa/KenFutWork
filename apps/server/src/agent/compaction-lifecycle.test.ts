import type { StreamEvent } from "@kenfutwork/shared";
import { expect, it } from "vitest";
import {
  type EngineEventInput,
  MemoryAgentEventStore,
} from "./engine/event-store.js";
import { createFirstPartyAgentProvider } from "./engine/provider.js";
import { fixtureLlm } from "./llm-test-fixture.js";
import {
  type AgentProviderContext,
  consumeAgentProviderStream,
  openAgentProviderSession,
} from "./provider-contract.js";

const threadId = "compaction-lifecycle";
const original = "old original evidence ".repeat(1000);
async function seed(store: MemoryAgentEventStore) {
  await store.append(threadId, {
    type: "user_message",
    payload: { role: "user", content: original },
  });
  await store.append(threadId, {
    type: "assistant_message",
    payload: {
      role: "assistant",
      content: [{ type: "text", text: "original reply" }],
    },
  });
}
function fixture(store: MemoryAgentEventStore, enabled = true) {
  let summaries = 0;
  let turns = 0;
  const llm = fixtureLlm((request) => {
    const summary = request.systemPrompt.includes("请将会话压缩");
    if (summary) summaries++;
    else turns++;
    return {
      assistantMessage: {
        role: "assistant",
        content: [{ type: "text", text: summary ? "short summary" : "done" }],
      },
      stopReason: "stop",
      usage: { inputTokens: 1, outputTokens: 1 },
    };
  });
  const provider = createFirstPartyAgentProvider(() => ({
    instanceId: "fixture",
    threadId,
    eventStore: store,
    llm,
    preset: "code",
    autoCompactEnabled: enabled,
  }));
  return {
    get summaries() {
      return summaries;
    },
    get turns() {
      return turns;
    },
    async run(runId: string) {
      const context: AgentProviderContext = {
        runId,
        sessionId: threadId,
        conversationId: threadId,
        systemPrompt: "test",
        autoCompact: {
          trigger: { type: "tokens", value: 2000 },
          keep: { type: "messages", value: 1 },
          source: "reserved-output",
        },
        tools: {
          catalog: [],
          execute: async () => {
            throw new Error("unexpected tool execution");
          },
        },
      };
      const session = await openAgentProviderSession(provider, context);
      if (!session?.contextHistory) throw new Error("history unavailable");
      const events: StreamEvent[] = [];
      for await (const event of consumeAgentProviderStream(
        session,
        { messages: [{ content: "continue" }] },
        context,
      ))
        events.push(event);
      const reference =
        await session.contextHistory.captureCurrentReference(threadId);
      return { events, reference, history: session.contextHistory };
    },
  };
}
it("两次共享历史的真实运行仅首次压缩，已固定的历史引用不被后续运行更改", async () => {
  const store = new MemoryAgentEventStore();
  await seed(store);
  const prior = await store.captureReference(threadId);
  const f = fixture(store);
  const first = await f.run("first");
  expect(
    first.events.filter((event) => event.type === "run.compacted"),
  ).toHaveLength(1);
  expect(first.events.at(-1)?.type).toBe("run.completed");
  if (!first.reference || !prior.headEventId)
    throw new Error("reference unavailable");
  const reference = first.reference;
  const state = await first.history.getEffectiveState(reference);
  expect(state.messages.filter((message) => message.summary)).toHaveLength(1);
  expect(JSON.stringify(state)).not.toContain(original);
  const second = await f.run("second");
  expect(
    second.events.filter((event) => event.type === "run.compacted"),
  ).toHaveLength(0);
  expect(second.events.at(-1)?.type).toBe("run.completed");
  expect(f.summaries).toBe(1);
  expect(f.turns).toBe(2);
  expect(second.reference).not.toEqual(reference);
  expect(await second.history.getEffectiveState(reference)).toEqual(state);
  expect(
    await store.readMessages(threadId, { headEventId: prior.headEventId }),
  ).toContainEqual({ role: "user", content: original });
});
it("真实摘要模型调用后提交失败不能被报告为已压缩", async () => {
  class RefusingStore extends MemoryAgentEventStore {
    override async appendBatch(
      thread: string,
      inputs: readonly EngineEventInput[],
      expectedHead?: string | null,
    ) {
      if (inputs.some((input) => input.type === "compaction"))
        throw new Error("compaction commit failed");
      return super.appendBatch(thread, inputs, expectedHead);
    }
  }
  const store = new RefusingStore();
  await seed(store);
  const f = fixture(store);
  const result = await f.run("failure");
  expect(f.summaries).toBe(1);
  expect(f.turns).toBe(0);
  expect(result.events.at(-1)?.type).toBe("run.failed");
  expect(
    result.events.filter((event) => event.type === "run.compacted"),
  ).toHaveLength(0);
  expect(await store.readMessages(threadId)).toContainEqual({
    role: "user",
    content: original,
  });
  expect(
    (await store.readOriginalHistory(threadId, 0, 100)).some(
      (event) => event.type === "compaction",
    ),
  ).toBe(false);
});
it("关闭自动压缩仍保留长历史，不调用摘要", async () => {
  const store = new MemoryAgentEventStore();
  await seed(store);
  const f = fixture(store, false);
  const result = await f.run("disabled");
  expect(f.summaries).toBe(0);
  expect(f.turns).toBe(1);
  expect(result.events.at(-1)?.type).toBe("run.completed");
  expect(
    result.events.filter((event) => event.type === "run.compacted"),
  ).toHaveLength(0);
  expect(await store.readMessages(threadId)).toContainEqual({
    role: "user",
    content: original,
  });
});
