import { describe, expect, it } from "vitest";
import { resolveNodeInputs } from "../src/engine/flow.js";
import { createCanvasStore } from "../src/engine/store.js";
import {
  canConnectPorts,
  describeConnectionFailure,
  listConnectableNodeTypes,
} from "../src/engine/validation.js";
import { createNodeRegistry } from "../src/registry/node-registry.js";
import { createEmptyCanvasDocument } from "../src/schema/index.js";

function setupTypedRegistry() {
  const registry = createNodeRegistry();
  registry.registerNodeType({
    type: "prompt",
    label: "Prompt",
    category: "input",
    inputs: [],
    outputs: [{ id: "text", dataType: "text" }],
  });
  registry.registerNodeType({
    type: "imageGen",
    label: "Image Gen",
    category: "generate",
    inputs: [
      { id: "prompt", dataType: "text", multiple: false },
      { id: "refs", dataType: "image", multiple: true },
    ],
    outputs: [{ id: "image", dataType: "image" }],
  });
  registry.registerNodeType({
    type: "audioGen",
    label: "Audio Gen",
    category: "generate",
    inputs: [{ id: "prompt", dataType: "text", multiple: false }],
    outputs: [{ id: "audio", dataType: "audio" }],
  });
  registry.registerNodeType({
    type: "universal",
    label: "Universal",
    category: "utility",
    inputs: [{ id: "anyIn", dataType: "any", multiple: true }],
    outputs: [{ id: "anyOut", dataType: "any" }],
  });
  return registry;
}

describe("canConnectPorts & upstream flow propagation", () => {
  it("enforces typed port rules, allows any wildcard and visual-only edges", () => {
    const registry = setupTypedRegistry();
    const doc = createEmptyCanvasDocument();
    doc.nodes.push(
      { id: "p1", type: "prompt", position: { x: 0, y: 0 }, data: {} },
      { id: "a1", type: "audioGen", position: { x: 200, y: 0 }, data: {} },
      { id: "i1", type: "imageGen", position: { x: 400, y: 0 }, data: {} },
      { id: "u1", type: "universal", position: { x: 600, y: 0 }, data: {} },
    );

    expect(
      canConnectPorts(
        doc,
        {
          source: "p1",
          sourceHandle: "text",
          target: "i1",
          targetHandle: "prompt",
        },
        registry,
      ).valid,
    ).toBe(true);

    // audio -> image 强类型不兼容被拒绝。
    const mismatch = canConnectPorts(
      doc,
      {
        source: "a1",
        sourceHandle: "audio",
        target: "i1",
        targetHandle: "refs",
      },
      registry,
    );
    expect(mismatch.valid).toBe(false);
    expect(mismatch.code).toBe("TYPE_MISMATCH");

    // 同一对端口若声明为 visual 仅视觉参考边则放行。
    expect(
      canConnectPorts(
        doc,
        {
          source: "a1",
          sourceHandle: "audio",
          target: "i1",
          targetHandle: "refs",
          kind: "visual",
        },
        registry,
      ).valid,
    ).toBe(true);

    // any 端口通配。
    expect(
      canConnectPorts(
        doc,
        {
          source: "a1",
          sourceHandle: "audio",
          target: "u1",
          targetHandle: "anyIn",
        },
        registry,
      ).valid,
    ).toBe(true);
    expect(
      canConnectPorts(
        doc,
        {
          source: "u1",
          sourceHandle: "anyOut",
          target: "i1",
          targetHandle: "refs",
        },
        registry,
      ).valid,
    ).toBe(true);
  });

  it("rejects self-loops, duplicate edges, single-input overflow, and multi-hop cycles", () => {
    const registry = setupTypedRegistry();
    const doc = createEmptyCanvasDocument();
    doc.nodes.push(
      { id: "u1", type: "universal", position: { x: 0, y: 0 }, data: {} },
      { id: "u2", type: "universal", position: { x: 200, y: 0 }, data: {} },
      { id: "u3", type: "universal", position: { x: 400, y: 0 }, data: {} },
      { id: "p1", type: "prompt", position: { x: 0, y: 200 }, data: {} },
      { id: "p2", type: "prompt", position: { x: 0, y: 320 }, data: {} },
      { id: "i1", type: "imageGen", position: { x: 250, y: 200 }, data: {} },
    );
    doc.edges.push(
      {
        id: "e1",
        source: "u1",
        sourceHandle: "anyOut",
        target: "u2",
        targetHandle: "anyIn",
        order: 0,
        kind: "data",
      },
      {
        id: "e2",
        source: "u2",
        sourceHandle: "anyOut",
        target: "u3",
        targetHandle: "anyIn",
        order: 0,
        kind: "data",
      },
      {
        id: "e3",
        source: "p1",
        sourceHandle: "text",
        target: "i1",
        targetHandle: "prompt",
        order: 0,
        kind: "data",
      },
    );

    expect(
      canConnectPorts(
        doc,
        {
          source: "u1",
          sourceHandle: "anyOut",
          target: "u1",
          targetHandle: "anyIn",
        },
        registry,
      ).code,
    ).toBe("SELF_LOOP");

    expect(
      canConnectPorts(
        doc,
        {
          source: "u1",
          sourceHandle: "anyOut",
          target: "u2",
          targetHandle: "anyIn",
        },
        registry,
      ).code,
    ).toBe("DUPLICATE_EDGE");

    // u1 -> u2 -> u3 存在，再连 u3 -> u1 构成多跳有向环。
    expect(
      canConnectPorts(
        doc,
        {
          source: "u3",
          sourceHandle: "anyOut",
          target: "u1",
          targetHandle: "anyIn",
        },
        registry,
      ).code,
    ).toBe("CYCLE_DETECTED");

    // imageGen.prompt 设置 multiple: false，已有 e3 时拒绝第二条连线。
    expect(
      canConnectPorts(
        doc,
        {
          source: "p2",
          sourceHandle: "text",
          target: "i1",
          targetHandle: "prompt",
        },
        registry,
      ).code,
    ).toBe("SINGLE_INPUT_OCCUPIED");
  });

  it("propagates live upstream outputs ordered by edge.order and updates on reorderIncomingEdges", () => {
    const registry = setupTypedRegistry();
    const store = createCanvasStore({ registry });

    store.getState().dispatchBatch([
      {
        type: "addNode",
        node: {
          id: "img-a",
          type: "imageGen",
          position: { x: 0, y: 0 },
          data: {
            outputs: {
              image: { id: "out-a", kind: "image", url: "demo://a.png" },
            },
          },
        },
      },
      {
        type: "addNode",
        node: {
          id: "img-b",
          type: "imageGen",
          position: { x: 0, y: 200 },
          data: {
            outputs: {
              image: { id: "out-b", kind: "image", url: "demo://b.png" },
            },
          },
        },
      },
      {
        type: "addNode",
        node: {
          id: "target",
          type: "imageGen",
          position: { x: 320, y: 100 },
          data: {},
        },
      },
      {
        type: "connectEdge",
        edge: {
          id: "edge-a",
          source: "img-a",
          sourceHandle: "image",
          target: "target",
          targetHandle: "refs",
          order: 1,
          kind: "data",
        },
      },
      {
        type: "connectEdge",
        edge: {
          id: "edge-b",
          source: "img-b",
          sourceHandle: "image",
          target: "target",
          targetHandle: "refs",
          order: 0,
          kind: "data",
        },
      },
    ]);

    const firstResolve = resolveNodeInputs(store.getState().document, "target");
    expect(
      firstResolve.references.map((r) => [r.refIndex, r.output?.url]),
    ).toEqual([
      [1, "demo://b.png"],
      [2, "demo://a.png"],
    ]);

    // 调整入边顺序后，`{{ref 1}}` 与 `{{ref 2}}` 映射随之翻转。
    store.getState().dispatch({
      type: "reorderIncomingEdges",
      targetNodeId: "target",
      targetHandle: "refs",
      orderedEdgeIds: ["edge-a", "edge-b"],
    });

    const reordered = resolveNodeInputs(store.getState().document, "target");
    expect(
      reordered.references.map((r) => [r.refIndex, r.output?.url]),
    ).toEqual([
      [1, "demo://a.png"],
      [2, "demo://b.png"],
    ]);
  });
});

describe("拖线创建菜单与失败提示", () => {
  it("只列出拥有兼容输入端口的节点类型", () => {
    const registry = setupTypedRegistry();
    const types = listConnectableNodeTypes(registry, "text", "source").map(
      (item) => item.type,
    );
    expect(types).toContain("imageGen");
    expect(types).toContain("audioGen");
    expect(types).toContain("universal");
    expect(types).not.toContain("prompt");
  });

  it("从输入端口反向拖出时列出拥有兼容输出的类型", () => {
    const registry = setupTypedRegistry();
    const items = listConnectableNodeTypes(registry, "image", "target");
    expect(items.map((item) => item.type)).toEqual(
      expect.arrayContaining(["imageGen", "universal"]),
    );
    expect(items.find((item) => item.type === "imageGen")?.portId).toBe(
      "image",
    );
    expect(items.map((item) => item.type)).not.toContain("audioGen");
  });

  it("失败原因转为中文提示", () => {
    expect(
      describeConnectionFailure({ valid: false, code: "TYPE_MISMATCH" }),
    ).toBe("端口类型不兼容");
    expect(describeConnectionFailure({ valid: false })).toBe("无法连接");
  });
});
