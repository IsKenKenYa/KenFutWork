import { expect, it } from "vitest";
import { contentHash } from "../persistence/content-storage.js";
import { MemoryAgentEventStore } from "./event-store.js";
import { runEngineTurn } from "./loop.js";
import { createObservationPlugin } from "./plugins/observation.js";
import { modelFixture, reply } from "./test-llm.js";
import type { EngineStreamEvent } from "./types.js";

it.each([false, true])(
  "完整捕获 %s，只在开启时存储并关联 SHA-256，流中不泄露原始正文",
  async (capture) => {
    const model = await modelFixture((_, res) => reply(res));
    const objects = new Map<string, Uint8Array>(),
      references: string[] = [],
      events: EngineStreamEvent[] = [];
    const contentStore = {
      async withSharedLock<T>(_id: string, operation: () => Promise<T>) {
        return operation();
      },
      async putObject(_id: string, bytes: Uint8Array) {
        const hash = contentHash(bytes);
        objects.set(hash, bytes);
        return hash;
      },
    };
    await runEngineTurn({
      instanceId: "local",
      threadId: "thread",
      systemPrompt: "stable",
      dynamicSystemContext: "dynamic",
      initialMessages: [{ role: "user", content: "hello" }],
      llm: model.llm,
      eventStore: new MemoryAgentEventStore(),
      plugins: [
        createObservationPlugin({
          harnessCaptureFullState: capture,
          contentStore,
          associateFullState: async (hash) => {
            references.push(hash);
            return true;
          },
        }),
      ],
      emit: (event) => events.push(event),
    });
    expect(
      events.filter(
        (event) => event.type === "observation" && "usage" in event,
      ),
    ).toHaveLength(1);
    expect(events).toContainEqual(
      expect.objectContaining({
        type: "observation",
        usage: expect.objectContaining({ cachedInputTokens: 90 }),
        composition: expect.objectContaining({
          systemCharacters: 6,
          dynamicCharacters: 7,
        }),
      }),
    );
    expect(objects.size).toBe(capture ? 1 : 0);
    expect(references).toHaveLength(capture ? 1 : 0);
    expect(events.find((event) => event.type === "done")).not.toHaveProperty(
      "rawRequest",
    );
    if (capture) {
      const hash = references[0] as string;
      const bytes = objects.get(hash) as Uint8Array;
      expect(contentHash(bytes)).toBe(hash);
      expect(JSON.parse(Buffer.from(bytes).toString())).toMatchObject({
        rawRequest: model.hits[0]?.body,
        rawResponse: expect.arrayContaining([
          expect.objectContaining({ choices: expect.any(Array) }),
        ]),
        contextSnapshot: {
          systemPrompt: "stable",
          dynamicSystemContext: "dynamic",
          messages: [{ role: "user", content: "hello" }],
        },
      });
      expect(events).toContainEqual(
        expect.objectContaining({ type: "observation", fullStateSha256: hash }),
      );
    }
  },
);
