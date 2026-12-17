import { describe, expect, it } from "vitest";
import { CanvasCommandError } from "../src/engine/errors.js";
import { createCanvasStore } from "../src/engine/store.js";
import type { CanvasNode } from "../src/schema/index.js";

function makeNode(id: string, x = 0, y = 0, type = "prompt"): CanvasNode {
  return {
    id,
    type,
    position: { x, y },
    size: { width: 200, height: 120 },
    data: { label: id },
  };
}

describe("createCanvasStore & undo/redo history", () => {
  it("records immutable history snapshots on dispatch and supports undo/redo", () => {
    const store = createCanvasStore();
    expect(store.getState().canUndo()).toBe(false);
    expect(store.getState().canRedo()).toBe(false);

    store
      .getState()
      .dispatch({ type: "addNode", node: makeNode("n1", 10, 20) });
    store
      .getState()
      .dispatch({ type: "addNode", node: makeNode("n2", 300, 20) });

    expect(store.getState().document.nodes).toHaveLength(2);
    expect(store.getState().canUndo()).toBe(true);

    expect(store.getState().undo()).toBe(true);
    expect(store.getState().document.nodes.map((n) => n.id)).toEqual(["n1"]);
    expect(store.getState().canRedo()).toBe(true);

    expect(store.getState().redo()).toBe(true);
    expect(store.getState().document.nodes.map((n) => n.id)).toEqual([
      "n1",
      "n2",
    ]);

    // 撤销后执行新变更必须清空 redo 栈。
    expect(store.getState().undo()).toBe(true);
    store.getState().dispatch({
      type: "updateNode",
      nodeId: "n1",
      patch: { label: "Edited" },
    });
    expect(store.getState().canRedo()).toBe(false);
    expect(store.getState().document.nodes[0]?.data.label).toBe("Edited");
  });

  it("caps history at maxHistory and ignores no-op commands", () => {
    const store = createCanvasStore({ maxHistory: 2 });
    store.getState().dispatch({ type: "addNode", node: makeNode("n1") });
    store.getState().dispatch({ type: "addNode", node: makeNode("n2") });
    store.getState().dispatch({ type: "addNode", node: makeNode("n3") });

    expect(store.getState().past).toHaveLength(2);

    // 幂等空操作（删除不存在节点、断开不存在边）不污染撤销栈。
    store.getState().dispatch({ type: "deleteNodes", nodeIds: ["ghost"] });
    store.getState().dispatch({ type: "disconnectEdge", edgeId: "ghost-edge" });
    expect(store.getState().past).toHaveLength(2);

    // 视口变更不进入撤销历史。
    store.getState().setViewport({ x: 100, y: 50, zoom: 1.5 });
    expect(store.getState().document.viewport).toEqual({
      x: 100,
      y: 50,
      zoom: 1.5,
    });
    expect(store.getState().past).toHaveLength(2);
  });

  it("fails fast on invalid commands without mutating state or history", () => {
    const store = createCanvasStore();
    store.getState().dispatch({ type: "addNode", node: makeNode("n1") });

    expect(() =>
      store.getState().dispatch({ type: "addNode", node: makeNode("n1") }),
    ).toThrow(CanvasCommandError);

    expect(() =>
      store.getState().dispatch({
        type: "updateNode",
        nodeId: "missing",
        patch: { label: "x" },
      }),
    ).toThrow(CanvasCommandError);

    expect(store.getState().document.nodes).toHaveLength(1);
    expect(store.getState().past).toHaveLength(1);
  });

  it("supports groupNodes, ungroupNodes, and promotes surviving children when group is deleted", () => {
    const store = createCanvasStore();
    store.getState().dispatchBatch([
      { type: "addNode", node: makeNode("n1", 100, 120) },
      { type: "addNode", node: makeNode("n2", 360, 120) },
      {
        type: "groupNodes",
        groupId: "g1",
        nodeIds: ["n1", "n2"],
        label: "Scene 1",
        padding: 20,
      },
    ]);

    const nodes = store.getState().document.nodes;
    const groupIndex = nodes.findIndex((n) => n.id === "g1");
    const n1Index = nodes.findIndex((n) => n.id === "n1");
    const n2Index = nodes.findIndex((n) => n.id === "n2");
    expect(groupIndex).toBe(0);
    expect(groupIndex).toBeLessThan(n1Index);
    expect(groupIndex).toBeLessThan(n2Index);

    const group = nodes[groupIndex];
    const n1 = nodes[n1Index];
    expect(group && n1).toBeTruthy();
    if (!group || !n1) return;
    expect(n1.parentId).toBe("g1");
    expect(n1.extent).toBe("parent");
    expect(group.position.x + n1.position.x).toBe(100);
    expect(group.position.y + n1.position.y).toBe(120);

    // 取消成组应恢复绝对坐标。
    store.getState().dispatch({ type: "ungroupNodes", groupId: "g1" });
    const ungroupedN1 = store
      .getState()
      .document.nodes.find((n) => n.id === "n1");
    expect(ungroupedN1?.parentId).toBeUndefined();
    expect(ungroupedN1?.position).toEqual({ x: 100, y: 120 });

    // 撤销恢复分组后，直接删除分组节点应释放子节点为顶级绝对坐标。
    store.getState().undo();
    store.getState().dispatch({ type: "deleteNodes", nodeIds: ["g1"] });
    const promotedN2 = store
      .getState()
      .document.nodes.find((n) => n.id === "n2");
    expect(promotedN2?.parentId).toBeUndefined();
    expect(promotedN2?.position).toEqual({ x: 360, y: 120 });
  });

  it("preserves outer parentId and relative coordinates when ungrouping a nested group", () => {
    const store = createCanvasStore();
    store.getState().dispatchBatch([
      {
        type: "addNode",
        node: {
          id: "outer",
          type: "group",
          position: { x: 100, y: 100 },
          size: { width: 500, height: 400 },
          data: { label: "Outer" },
        },
      },
      {
        type: "addNode",
        node: {
          id: "inner",
          type: "group",
          parentId: "outer",
          extent: "parent",
          position: { x: 40, y: 50 },
          size: { width: 300, height: 220 },
          data: { label: "Inner" },
        },
      },
      {
        type: "addNode",
        node: {
          id: "leaf",
          type: "prompt",
          parentId: "inner",
          extent: "parent",
          position: { x: 15, y: 25 },
          size: { width: 180, height: 100 },
          data: { label: "Leaf" },
        },
      },
    ]);

    store.getState().dispatch({ type: "ungroupNodes", groupId: "inner" });
    const leaf = store.getState().document.nodes.find((n) => n.id === "leaf");
    expect(leaf?.parentId).toBe("outer");
    expect(leaf?.extent).toBe("parent");
    expect(leaf?.position).toEqual({ x: 55, y: 75 });
  });

  it("appends generation history and restores active outputs via selectNodeHistory", () => {
    const store = createCanvasStore();
    store
      .getState()
      .dispatch({ type: "addNode", node: makeNode("img1", 0, 0, "imageGen") });

    store.getState().dispatch({
      type: "setNodeOutput",
      nodeId: "img1",
      status: "succeeded",
      outputs: {
        image: { id: "o1", kind: "image", url: "demo://v1.png" },
      },
      appendHistory: {
        id: "h1",
        createdAt: "2026-12-17T00:00:00.000Z",
        prompt: "v1",
        outputs: {
          image: { id: "o1", kind: "image", url: "demo://v1.png" },
        },
      },
    });

    store.getState().dispatch({
      type: "setNodeOutput",
      nodeId: "img1",
      status: "succeeded",
      outputs: {
        image: { id: "o2", kind: "image", url: "demo://v2.png" },
      },
      appendHistory: {
        id: "h2",
        createdAt: "2026-12-17T00:01:00.000Z",
        prompt: "v2",
        outputs: {
          image: { id: "o2", kind: "image", url: "demo://v2.png" },
        },
      },
    });

    expect(store.getState().document.nodes[0]?.data.outputs?.image?.url).toBe(
      "demo://v2.png",
    );

    store.getState().dispatch({
      type: "selectNodeHistory",
      nodeId: "img1",
      historyId: "h1",
    });

    const node = store.getState().document.nodes[0];
    expect(node?.data.activeHistoryId).toBe("h1");
    expect(node?.data.outputs?.image?.url).toBe("demo://v1.png");
  });

  it("tracks single focusedNodeId independently of selection and clears when node is removed", () => {
    const store = createCanvasStore();
    store.getState().dispatchBatch([
      { type: "addNode", node: makeNode("n1", 0, 0, "text") },
      { type: "addNode", node: makeNode("n2", 260, 0, "text") },
    ]);

    expect(store.getState().focusedNodeId).toBeNull();
    const pastBeforeFocus = store.getState().past.length;
    store.getState().setFocusedNode("n1");
    expect(store.getState().focusedNodeId).toBe("n1");
    expect(store.getState().past).toHaveLength(pastBeforeFocus);

    store.getState().setFocusedNode("missing-node");
    expect(store.getState().focusedNodeId).toBeNull();

    store.getState().setFocusedNode("n2");
    expect(store.getState().focusedNodeId).toBe("n2");
    store.getState().dispatch({ type: "deleteNodes", nodeIds: ["n2"] });
    expect(store.getState().focusedNodeId).toBeNull();
  });
});
