import {
  HumanMessage,
  RemoveMessage,
  ToolMessage,
} from "@langchain/core/messages";
import { REMOVE_ALL_MESSAGES } from "@langchain/langgraph";
import { MemorySaver } from "@langchain/langgraph-checkpoint";
import { expect, it } from "vitest";
import { contentHash } from "./content-storage.js";
import {
  buildMessageSequence,
  concat,
  type MessageSequence,
  messageLeaves,
  replaceRange,
  split,
  updateMessageSequence,
} from "./message-sequence.js";
import {
  immutableMessagesValue,
  isImmutableMessage,
} from "./message-versions.js";

const hash = (value: string) => contentHash(Buffer.from(value));
const hashes = (tree: MessageSequence | null) =>
  Array.from(messageLeaves(tree), (leaf) => leaf.hash);

function assertBalanced(tree: MessageSequence | null): void {
  if (!tree) return;
  if (!tree.left || !tree.right) {
    expect([tree.count, tree.height]).toEqual([1, 1]);
    return;
  }
  expect(tree.count).toBe(tree.left.count + tree.right.count);
  expect(tree.height).toBe(Math.max(tree.left.height, tree.right.height) + 1);
  expect(Math.abs(tree.left.height - tree.right.height)).toBeLessThanOrEqual(1);
  assertBalanced(tree.left);
  assertBalanced(tree.right);
}

it("持续追加共享旧子树，同序列直接复用根，历史版本保持原值", () => {
  const values = Array.from({ length: 2000 }, (_, index) =>
    hash(`message-${index}`),
  );
  let tree: MessageSequence | null = null;
  let middle: MessageSequence | null = null;
  for (let count = 1; count <= values.length; count++) {
    tree = updateMessageSequence(tree, values.slice(0, count));
    if (count === 1000) middle = tree;
  }
  expect(hashes(tree)).toEqual(values);
  expect(hashes(middle)).toEqual(values.slice(0, 1000));
  expect(updateMessageSequence(tree, values)).toBe(tree);
  assertBalanced(tree);
  expect(tree?.height).toBeLessThan(20);
});

it("区间操作覆盖同 ID 更新、重复版本、缺失 ID、删除、重排、摘要和清空", async () => {
  const serde = new MemorySaver().serde;
  const first = new HumanMessage({ id: "same", content: "original" });
  const updated = new HumanMessage({ id: "same", content: "updated" });
  const absentId = new HumanMessage("no id");
  const summary = new HumanMessage({ id: "summary", content: "摘要" });
  const version = async (message: HumanMessage) =>
    contentHash((await serde.dumpsTyped(message))[1]);
  const [a, b, c, d] = await Promise.all(
    [first, updated, absentId, summary].map(version),
  );
  if (!a || !b || !c || !d) throw new Error("消息版本缺失");
  const initial = [a, a, c, b, c];
  const root = buildMessageSequence(initial);
  let tree = root;
  for (const next of [
    [b, a, c, b, c],
    [b, c, c],
    [c, b, c],
    [d, c],
    [d],
    [],
    [a, c],
  ]) {
    tree = updateMessageSequence(tree, next);
    expect(hashes(tree)).toEqual(next);
    assertBalanced(tree);
  }
  expect(hashes(root)).toEqual(initial);
  const replacement = replaceRange(root, 1, 3, buildMessageSequence([d, b]));
  expect(hashes(replacement)).toEqual([a, d, b, c]);
  for (let position = 0; position <= initial.length; position++) {
    const [before, after] = split(root, position);
    expect(hashes(before)).toEqual(initial.slice(0, position));
    expect(hashes(concat(before, after))).toEqual(initial);
  }
});

it("归并使用 SDK 语义并隔离输入对象，复杂可变类型交由原生编码", () => {
  const input = new HumanMessage({
    content: [{ type: "text", text: "original" }],
  });
  const messages = immutableMessagesValue.reducer([], [input]);
  const saved = messages[0];
  expect(isImmutableMessage(saved)).toBe(true);
  expect(saved?.id).toBe(input.id);
  input.content = "modified";
  expect(saved?.content).toEqual([{ type: "text", text: "original" }]);
  if (!input.id) throw new Error("SDK 未分配消息 ID");
  const changed = new HumanMessage({ id: input.id, content: "changed" });
  const next = immutableMessagesValue.reducer(messages, [changed]);
  expect(next.map((message) => message.content)).toEqual(["changed"]);
  expect(messages[0]?.content).toEqual([{ type: "text", text: "original" }]);
  expect(
    immutableMessagesValue.reducer(next, [
      new RemoveMessage({ id: REMOVE_ALL_MESSAGES }),
    ]),
  ).toEqual([]);
  const tool = new ToolMessage({
    tool_call_id: "call",
    content: "result",
    artifact: new Map([["key", 1]]),
  });
  expect(
    isImmutableMessage(immutableMessagesValue.reducer([], [tool])[0]),
  ).toBe(false);
});
