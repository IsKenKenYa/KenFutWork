import { expect, it } from "vitest";
import { MemoryAgentEventStore } from "./event-store.js";
import { runEngineTurn } from "./loop.js";
import { createObservationPlugin } from "./plugins/observation.js";
import { modelFixture, reply } from "./test-llm.js";
import type { EngineStreamEvent } from "./types.js";

it("仅上报用量与上下文组成指标，不捕获完整状态", async () => {
  const model = await modelFixture((_, res) => reply(res));
  const events: EngineStreamEvent[] = [];
  const messages = [{ role: "user" as const, content: "hello" }];
  const plugin = createObservationPlugin();
  expect(plugin.captureFullState).toBeUndefined();
  await runEngineTurn({
    instanceId: "local",
    threadId: "thread",
    systemPrompt: "stable",
    dynamicSystemContext: "dynamic",
    initialMessages: messages,
    llm: model.llm,
    eventStore: new MemoryAgentEventStore(),
    plugins: [plugin],
    emit: (event) => events.push(event),
  });
  expect(events.filter((event) => event.type === "observation")).toEqual([
    {
      type: "observation",
      usage: expect.objectContaining({ cachedInputTokens: 90 }),
      composition: {
        systemCharacters: 6,
        dynamicCharacters: 7,
        messageCharacters: JSON.stringify(messages).length,
        toolCharacters: 2,
      },
    },
  ]);
  expect(events.find((event) => event.type === "done")).not.toHaveProperty(
    "rawRequest",
  );
});
