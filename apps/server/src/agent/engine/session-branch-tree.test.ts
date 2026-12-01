import { describe, expect, it } from "vitest";
import { createFirstPartySessionBranchService } from "./branch-service.js";
import { BranchLookupError, MemoryAgentEventStore } from "./event-store.js";

const note = (content: string) =>
  ({
    type: "system_note",
    payload: { role: "user", content },
  }) as const;

async function publishBranch(
  store: MemoryAgentEventStore,
  sourceThreadId: string,
  headEventId: string | null,
  threadId: string,
) {
  await store.cloneBranch({ threadId: sourceThreadId, headEventId }, threadId, {
    preparation: true,
    boundaries: [],
  });
  await store.finishPreparation({ threadId, headEventId }, "release");
}

describe("会话分支树拓扑", () => {
  it("多级分叉按来源组织，分叉点与消息条数按各自历史统计", async () => {
    const store = new MemoryAgentEventStore();
    const root = await store.appendBatch("root", [
      note("一"),
      note("二"),
      { type: "turn_end", payload: { reason: "done" } },
    ]);

    // root → b1（在 root 第 2 条处分叉）
    await publishBranch(store, "root", root[1]?.id ?? null, "b1");
    const branchOne = await store.append("b1", note("三"));
    // b1 → b2（在 b1 的事件头处分叉，没有自己的新事件）
    await publishBranch(store, "b1", branchOne.id, "b2");
    // root → b3（在 root 事件头处分叉）
    await publishBranch(store, "root", root[2]?.id ?? null, "b3");
    await store.append("b3", note("四"));

    const tree = await store.listBranchTree("b2");
    expect(tree.rootBranchId).toBe("root");
    expect(tree.activeBranchId).toBe("root");
    expect(tree.branches.map((node) => node.branchId).sort()).toEqual([
      "b1",
      "b2",
      "b3",
      "root",
    ]);
    const node = (id: string) => {
      const found = tree.branches.find((item) => item.branchId === id);
      if (!found) throw new Error(`分支节点缺失：${id}`);
      return found;
    };
    expect(node("root")).toMatchObject({
      parentBranchId: null,
      forkEventSeq: null,
      headSeq: 3,
      messageCount: 2,
      active: true,
      label: null,
    });
    expect(node("b1")).toMatchObject({
      parentBranchId: "root",
      forkEventSeq: 2,
      headSeq: 1,
      messageCount: 3,
      active: false,
    });
    expect(node("b2")).toMatchObject({
      parentBranchId: "b1",
      forkEventSeq: 1,
      messageCount: 3,
    });
    expect(node("b3")).toMatchObject({
      parentBranchId: "root",
      forkEventSeq: 3,
      messageCount: 3,
    });
  });

  it("准备中的分支与子代理分支不进树，发布后才出现", async () => {
    const store = new MemoryAgentEventStore();
    const root = await store.appendBatch("root", [note("起点")]);
    await store.cloneBranch(
      { threadId: "root", headEventId: root[0]?.id ?? null },
      "pending",
      { preparation: true, boundaries: [] },
    );
    await store.cloneBranch(
      { threadId: "root", headEventId: root[0]?.id ?? null },
      "child",
      { child: true },
    );
    expect((await store.listBranchTree("root")).branches).toHaveLength(1);
    await store.finishPreparation(
      { threadId: "pending", headEventId: root[0]?.id ?? null },
      "release",
    );
    // 释放后仍是分叉前的同一事件头：零拷贝历史保持一致。
    const tree = await store.listBranchTree("root");
    expect(tree.branches.map((node) => node.branchId).sort()).toEqual([
      "pending",
      "root",
    ]);
    expect(
      tree.branches.find((node) => node.branchId === "pending")?.messageCount,
    ).toBe(1);
  });

  it("压缩后的消息条数从压缩快照起算", async () => {
    const store = new MemoryAgentEventStore();
    await store.appendBatch("root", [note("一"), note("二")]);
    await store.append("root", {
      type: "compaction",
      payload: { messages: [{ role: "user", content: "摘要" }] },
    });
    await store.append("root", note("三"));
    const tree = await store.listBranchTree("root");
    expect(tree.branches[0]?.messageCount).toBe(2);
  });
});

describe("分支标签与活跃分支", () => {
  it("重命名只改标签；空标签等于清除", async () => {
    const store = new MemoryAgentEventStore();
    await store.appendBatch("root", [note("一")]);
    const renamed = await store.renameBranch("root", "root", "主分支");
    expect(renamed).toMatchObject({ branchId: "root", label: "主分支" });
    const cleared = await store.renameBranch("root", "root", null);
    expect(cleared.label).toBeNull();
    await expect(store.renameBranch("root", "missing", "x")).rejects.toThrow(
      BranchLookupError,
    );
  });

  it("切换活跃分支只改指针，历史与节点不变", async () => {
    const store = new MemoryAgentEventStore();
    const root = await store.appendBatch("root", [note("一")]);
    await publishBranch(store, "root", root[0]?.id ?? null, "b1");
    const before = await store.listBranchTree("root");
    const active = await store.switchActiveBranch("root", "b1");
    expect(active.activeBranchId).toBe("b1");
    expect(
      active.branches.find((node) => node.branchId === "b1"),
    ).toMatchObject({ active: true, messageCount: 1, headSeq: 1 });
    expect(
      active.branches.find((node) => node.branchId === "root"),
    ).toMatchObject({ active: false });
    // 事件与分叉事实都没被改写。
    expect(active.branches.map((node) => node.branchId)).toEqual(
      before.branches.map((node) => node.branchId),
    );
    await store.switchActiveBranch("b1", "root");
    expect((await store.listBranchTree("root")).activeBranchId).toBe("root");
  });

  it("重命名非活跃分支不改变活跃分支（回退按创建顺序稳定）", async () => {
    const store = new MemoryAgentEventStore();
    const root = await store.appendBatch("root", [note("一")]);
    await publishBranch(store, "root", root[0]?.id ?? null, "b1");
    await publishBranch(store, "root", root[0]?.id ?? null, "b2");
    await store.switchActiveBranch("root", "b1");
    // 根分支不可用后指针失效，回退选中创建最早的 b1，而不是最近改过的那个。
    await store.revokeThread("root");
    expect((await store.listBranchTree("b1")).activeBranchId).toBe("b1");

    await store.renameBranch("b1", "b2", "后来命名");
    const after = await store.listBranchTree("b1");
    expect(after.activeBranchId).toBe("b1");
    expect(after.branches.map((node) => node.branchId)).toEqual(["b1", "b2"]);
  });

  it("切换不存在或不在同一棵树的分支被拒绝", async () => {
    const store = new MemoryAgentEventStore();
    await store.appendBatch("root", [note("一")]);
    await store.appendBatch("other", [note("另一棵树")]);
    await expect(store.switchActiveBranch("root", "other")).rejects.toThrow(
      BranchLookupError,
    );
    await expect(store.switchActiveBranch("root", "missing")).rejects.toThrow(
      BranchLookupError,
    );
  });
});

describe("分支服务的实例边界", () => {
  it("另一个实例看不到、改不了本实例的分支", async () => {
    const instanceA = new MemoryAgentEventStore();
    const instanceB = new MemoryAgentEventStore();
    await instanceA.appendBatch("root", [note("一")]);
    const service = createFirstPartySessionBranchService({
      eventStoreFor: async (instanceId) =>
        instanceId === "instance-a" ? instanceA : instanceB,
    });
    const visible = await service.listBranchTree("instance-a", "root");
    expect(visible.branches).toHaveLength(1);
    const hidden = await service.listBranchTree("instance-b", "root");
    expect(hidden).toMatchObject({
      rootBranchId: "root",
      activeBranchId: null,
      branches: [],
    });
    await expect(
      service.renameBranch("instance-b", "root", "root", "偷改"),
    ).rejects.toThrow(BranchLookupError);
    await expect(
      service.switchActiveBranch("instance-b", "root", "root"),
    ).rejects.toThrow(BranchLookupError);
    expect(
      (await service.listBranchTree("instance-a", "root")).branches[0]?.label,
    ).toBeNull();
  });

  it("缺少实例或会话身份时 fail loud", async () => {
    const store = new MemoryAgentEventStore();
    const service = createFirstPartySessionBranchService({
      eventStoreFor: async () => store,
    });
    await expect(service.listBranchTree(" ", "root")).rejects.toThrow(
      "缺少实例 ID",
    );
    await expect(service.listBranchTree("instance", " ")).rejects.toThrow(
      "缺少会话 ID",
    );
  });
});
