import {
  type CanvasContent,
  type CanvasNode,
  createEmptyCanvasDocument,
} from "@kenfutwork/shared";
import { expect, test } from "vitest";
import {
  canvasSceneFromKey,
  canvasSceneKey,
  createCanvasSceneState,
  ensureParentOrder,
  reconcileCanvasScene,
} from "../src/lib/canvas-scene-state";

function makeNode(
  id: string,
  x: number,
  extra: Partial<CanvasNode> = {},
): CanvasNode {
  return {
    id,
    type: "text",
    position: { x, y: 0 },
    data: { label: id },
    ...extra,
  };
}

const content: CanvasContent = {
  ...createEmptyCanvasDocument({ id: "canvas-a", title: "分镜板" }),
  nodes: [makeNode("a", 10)],
  edges: [],
};

test("scene key ignores transient viewport and node selected flags", () => {
  const baseKey = canvasSceneKey(content);
  const panned: CanvasContent = {
    ...content,
    viewport: { x: -240, y: 120, zoom: 1.5 },
    nodes: [makeNode("a", 10, { selected: true })],
  };
  expect(canvasSceneKey(panned)).toBe(baseKey);

  const renamed: CanvasContent = { ...content, title: "新标题" };
  expect(canvasSceneKey(renamed)).not.toBe(baseKey);
  expect(canvasSceneFromKey(canvasSceneKey(renamed)).title).toBe("新标题");
});

test("non-conflicting local and remote node changes merge cleanly", () => {
  const firstNode = content.nodes[0];
  if (!firstNode) throw new Error("missing base node");
  const localNode = makeNode("local", 40);
  const remoteNode = makeNode("remote", 120);
  const result = reconcileCanvasScene({
    base: content,
    local: { ...content, nodes: [firstNode, localNode] },
    remote: { ...content, nodes: [firstNode, remoteNode] },
  });
  expect(result?.merged.nodes.map((n) => n.id)).toEqual([
    "a",
    "local",
    "remote",
  ]);
});

test("identical changes to the same node ignore JSON object key order", () => {
  const result = reconcileCanvasScene({
    base: content,
    local: {
      ...content,
      nodes: [
        {
          id: "a",
          type: "text",
          position: { x: 25, y: 0 },
          data: { label: "a" },
        },
      ],
    },
    remote: {
      ...content,
      nodes: [
        {
          data: { label: "a" },
          position: { y: 0, x: 25 },
          type: "text",
          id: "a",
        },
      ],
    },
  });
  expect(result?.merged.nodes[0]?.position).toEqual({ x: 25, y: 0 });
});

test.each([
  { local: [makeNode("a", 25)], remote: [makeNode("a", 40)] },
  { local: [makeNode("a", 25)], remote: [] },
  { local: [], remote: [makeNode("a", 40)] },
  {
    local: [...content.nodes, makeNode("new", 25)],
    remote: [...content.nodes, makeNode("new", 40)],
  },
])("different changes to the same node remain a conflict: %j", (fixture) => {
  expect(
    reconcileCanvasScene({
      base: content,
      local: { ...content, nodes: fixture.local },
      remote: { ...content, nodes: fixture.remote },
    }),
  ).toBeNull();
});

test("title merges cleanly when only one side edits it and conflicts when both edit it", () => {
  const merged = reconcileCanvasScene({
    base: content,
    local: { ...content, title: "本地标题" },
    remote: content,
  });
  expect(merged?.merged.title).toBe("本地标题");

  expect(
    reconcileCanvasScene({
      base: content,
      local: { ...content, title: "本地标题" },
      remote: { ...content, title: "远端标题" },
    }),
  ).toBeNull();
});

test("rebasing a merged draft advances only remote baseline until its save is acknowledged", () => {
  const state = createCanvasSceneState({ revision: "r1", content });
  const local: CanvasContent = { ...content, nodes: [makeNode("a", 25)] };
  const remote: CanvasContent = {
    ...content,
    nodes: [...content.nodes, makeNode("remote", 40)],
  };
  state.observe(local);
  const result = state.reconcileRemote(local, remote);
  expect(result).not.toBeNull();
  if (!result) return;
  state.acceptRemote(result.remote, "r2");
  state.observe(result.merged);
  expect(state.isDirty).toBe(true);
  state.acknowledgeSave(state.captureSave(result.merged), "r3");
  expect(state.isDirty).toBe(false);
  expect(state.hasKnownRevision("r2")).toBe(true);
});

test("a single local node reorder is kept while a conflicting remote reorder is rejected", () => {
  const a = content.nodes[0];
  if (!a) throw new Error("missing base node");
  const b = makeNode("b", 0);
  const c = makeNode("c", 0);
  const base = { ...content, nodes: [a, b, c] };
  expect(
    reconcileCanvasScene({
      base,
      local: { ...base, nodes: [b, a, c] },
      remote: base,
    })?.merged.nodes.map((n) => n.id),
  ).toEqual(["b", "a", "c"]);
  expect(
    reconcileCanvasScene({
      base,
      local: { ...base, nodes: [b, a, c] },
      remote: { ...base, nodes: [a, c, b] },
    }),
  ).toBeNull();
});

test("ensureParentOrder keeps group parents before their children", () => {
  const child = makeNode("child", 20, { parentId: "group-1" });
  const parent = makeNode("group-1", 0, { type: "group" });
  expect(ensureParentOrder([child, parent]).map((n) => n.id)).toEqual([
    "group-1",
    "child",
  ]);
});
