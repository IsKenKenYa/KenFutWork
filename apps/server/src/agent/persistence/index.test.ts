import { describe, expect, it } from "vitest";
import { createAgentPersistenceService } from "./index.js";

describe("Agent 第一方内存持久化", () => {
  it("同一实例共享会话历史，其他实例不共享", async () => {
    const service = createAgentPersistenceService({});
    const first = await service.eventStoreFor("instance-a");
    await first.append("thread", {
      type: "user_message",
      payload: { role: "user", content: "为 Task 保留下一轮需要的上下文" },
    });
    const next = await service.eventStoreFor("instance-a");
    expect(await next.readMessages("thread")).toEqual([
      { role: "user", content: "为 Task 保留下一轮需要的上下文" },
    ]);
    expect(
      await (await service.eventStoreFor("instance-b")).readMessages("thread"),
    ).toEqual([]);
    await service.dispose();
    await expect(service.eventStoreFor("instance-a")).rejects.toThrow("已关闭");
  });
  it("键值命名空间独立，分页有序并保留已写入的快照", async () => {
    const { kvStore } = createAgentPersistenceService({});
    const namespace = ["projects", "project", "memories"];
    const value = { content: ["initial"] };
    await kvStore.put(namespace, "/b.md", value);
    value.content.push("changed");
    await kvStore.put(namespace, "/a.md", { content: ["a"] });
    expect(await kvStore.search(namespace, { offset: 1, limit: 1 })).toEqual([
      { key: "/b.md", value: { content: ["initial"] } },
    ]);
    expect(
      await kvStore.get(["projects", "other", "memories"], "/b.md"),
    ).toBeNull();
    await kvStore.delete(namespace, "/b.md");
    expect(await kvStore.get(namespace, "/b.md")).toBeNull();
  });
});
