import { expect, it } from "vitest";
import { MemoryAgentEventStore } from "./event-store.js";

it("内存事件批量追加原子推进会话头，拒绝过期与空头冲突", async () => {
  const store = new MemoryAgentEventStore();
  const note = {
    type: "system_note",
    payload: { role: "user", content: "note" },
  } as const;
  const events = await store.appendBatch("thread", [note, note], null);
  expect(events.map((event) => event.parentEventId)).toEqual([
    null,
    events[0]?.id,
  ]);
  expect(events.map((event) => event.seq)).toEqual([1, 2]);
  await expect(store.append("thread", note, null)).rejects.toThrow(
    "事件头已变化",
  );
  await expect(
    store.appendBatch("thread", [note, note], events[0]?.id),
  ).rejects.toThrow("事件头已变化");
  expect(await store.readOriginalHistory("thread", 0, 100)).toEqual(events);
});
