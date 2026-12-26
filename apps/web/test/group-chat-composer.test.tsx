import {
  pickGroupMention,
  resolveComposerTarget,
} from "@zui/lib/agentDirectory";
import { createGroupRunTracker } from "@zui/lib/groupChatRuns";
import {
  persistV4ComposerDraft,
  readV4ComposerDraft,
  sameComposerContent,
} from "@zui/v4/composer/composerDraftStore";
import { describe, expect, it } from "vitest";

const timestamp = new Date().toISOString();

describe("群聊输入及执行", () => {
  it("仅选成员也保存，迟到的发送回执不能清掉同一正文的新收件人", () => {
    const draft = { text: "", groupMentions: ["deepseek:default"] };
    persistV4ComposerDraft("/project", undefined, "group", draft);
    const saved = readV4ComposerDraft("/project", undefined, "group");
    expect(saved).toMatchObject(draft);
    expect(sameComposerContent(saved!, draft)).toBe(true);
    expect(
      sameComposerContent(saved!, { text: "", groupMentions: ["other"] }),
    ).toBe(false);
    persistV4ComposerDraft("/project", undefined, "group", { text: "" });
    expect(readV4ComposerDraft("/project", undefined, "group")).toBeNull();
  });

  it("选择成员只保留一个标签，原文和手写的 @ 保持不变", () => {
    const ref = "deepseek:default";
    expect(pickGroupMention("请 @Codex 查看 a@b.cn @deep", [], ref)).toEqual({
      text: "请 @Codex 查看 a@b.cn ",
      mentions: [ref],
    });
    expect(pickGroupMention("@", [ref], ref)).toEqual({
      text: "",
      mentions: [ref],
    });
  });

  it("外部群聊可独立发送，普通会话仍要求可用模型，换会话时不沿用旧群", () => {
    const meta = { title: "", titleSource: "default" as const };
    const single = { sessionId: "b", meta };
    const group = { sessionId: "a", meta: { ...meta, groupMembers: [] } };
    expect(resolveComposerTarget("a", group, false)).toBe("group");
    expect(resolveComposerTarget("b", group, true)).toBeNull();
    expect(resolveComposerTarget("a", null, true)).toBeNull();
    expect(resolveComposerTarget("b", single, false)).toBeNull();
    expect(resolveComposerTarget("b", single, true)).toBe("single");
    expect(resolveComposerTarget(null, null, false)).toBeNull();
    expect(resolveComposerTarget(null, null, true)).toBe("single");
  });

  it("群聊各自显示停止，成员全部结束后恢复发送，早到的终态不会被回执覆盖", async () => {
    const runs = createGroupRunTracker();
    const received = runs.track("a", Promise.resolve({ runIds: ["a1", "a2"] }));
    runs.receive({ type: "run.completed", runId: "a1", timestamp });
    await received;
    await runs.track("b", Promise.resolve({ runIds: ["b1"] }));
    expect(runs.isRunning("a")).toBe(true);
    expect(runs.isRunning("b")).toBe(true);
    runs.receive({ type: "run.canceled", runId: "a2", timestamp });
    expect(runs.isRunning("a")).toBe(false);
    expect(runs.isRunning("b")).toBe(true);
    runs.receive({ type: "run.completed", runId: "b1", timestamp });
    expect(runs.isRunning("b")).toBe(false);
  });

  it("只接收打开群聊的运行，切走后继续接收该群的结束事件", () => {
    const runs = createGroupRunTracker();
    const close = runs.watch("group");
    for (const id of ["single", "group"]) {
      runs.receive({
        type: "run.started",
        runId: id,
        conversationId: id,
        sessionId: id,
        timestamp,
      });
    }
    expect(runs.isRunning("single")).toBe(false);
    expect(runs.isRunning("group")).toBe(true);
    close();
    expect(runs.needsEvents()).toBe(true);
    runs.receive({ type: "run.completed", runId: "group", timestamp });
    expect(runs.needsEvents()).toBe(false);
  });
});
