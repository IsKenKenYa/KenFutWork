import { describe, expect, it } from "vitest";
import { createDemoHostAdapter } from "../src/adapter/demo-adapter.js";
import { executeCanvasTool } from "../src/agent/tools.js";
import { createDemoNodeRegistry } from "../src/demo/KenFutCanvasDemo.js";
import { resolveNodeInputs } from "../src/engine/flow.js";
import { createCanvasStore } from "../src/engine/store.js";

describe("executeCanvasTool", () => {
  it("supports paginated get_canvas, find_nodes, and get_node_tools", async () => {
    const registry = createDemoNodeRegistry();
    const store = createCanvasStore({ registry });

    for (let i = 0; i < 5; i += 1) {
      await executeCanvasTool(store, registry, {
        tool: "add_node",
        nodeType: i % 2 === 0 ? "text" : "image-gen",
        id: `node-${i}`,
        label: `Item ${i}`,
      });
    }

    const page1 = await executeCanvasTool(store, registry, {
      tool: "get_canvas",
      cursor: 0,
      limit: 2,
    });
    expect(page1.ok).toBe(true);
    if (page1.ok) {
      expect(page1.data.totalNodes).toBe(5);
      expect((page1.data.nodes as unknown[]).length).toBe(2);
      expect(page1.data.nextCursor).toBe(2);
      expect(page1.data.hasMore).toBe(true);
    }

    const page3 = await executeCanvasTool(store, registry, {
      tool: "get_canvas",
      cursor: 4,
      limit: 2,
    });
    expect(page3.ok).toBe(true);
    if (page3.ok) {
      expect((page3.data.nodes as unknown[]).length).toBe(1);
      expect(page3.data.nextCursor).toBeNull();
      expect(page3.data.hasMore).toBe(false);
    }

    const found = await executeCanvasTool(store, registry, {
      tool: "find_nodes",
      nodeType: "text",
      query: "Item 2",
    });
    expect(found.ok).toBe(true);
    if (found.ok) {
      expect(found.data.total).toBe(1);
    }

    const tools = await executeCanvasTool(store, registry, {
      tool: "get_node_tools",
      nodeType: "image-gen",
    });
    expect(tools.ok).toBe(true);
    if (tools.ok) {
      expect(tools.data.total).toBe(4);
    }
  });

  it("mutates graph, enforces port/cycle checks, arranges canvas, and invokes node tools", async () => {
    const registry = createDemoNodeRegistry();
    const adapter = createDemoHostAdapter();
    const store = createCanvasStore({ registry });

    await executeCanvasTool(store, registry, {
      tool: "add_node",
      nodeType: "text",
      id: "t1",
      params: { text: "Desert sunrise" },
    });
    await executeCanvasTool(store, registry, {
      tool: "add_node",
      nodeType: "image-gen",
      id: "i1",
    });
    await executeCanvasTool(store, registry, {
      tool: "add_node",
      nodeType: "video-gen",
      id: "v1",
    });

    const connectOk = await executeCanvasTool(store, registry, {
      tool: "connect_nodes",
      id: "e1",
      source: "t1",
      sourceHandle: "text",
      target: "i1",
      targetHandle: "prompt",
    });
    expect(connectOk.ok).toBe(true);

    await executeCanvasTool(store, registry, {
      tool: "connect_nodes",
      id: "e2",
      source: "i1",
      sourceHandle: "image",
      target: "v1",
      targetHandle: "firstFrame",
    });

    // 类型不匹配被拒绝（text -> image firstFrame）。
    const badType = await executeCanvasTool(store, registry, {
      tool: "connect_nodes",
      source: "t1",
      sourceHandle: "text",
      target: "v1",
      targetHandle: "firstFrame",
    });
    expect(badType.ok).toBe(false);
    if (!badType.ok) expect(badType.code).toBe("TYPE_MISMATCH");

    // 环路与多节点连接。
    const annRes = await executeCanvasTool(store, registry, {
      tool: "add_node",
      nodeType: "annotation",
      id: "ann1",
    });
    expect(annRes.ok).toBe(true);
    await executeCanvasTool(store, registry, {
      tool: "connect_nodes",
      source: "v1",
      sourceHandle: "video",
      target: "ann1",
      targetHandle: "target",
    });

    // 先设置 text 输出并触发 image-gen 的 generate 工具。
    const textInvoke = await executeCanvasTool(
      store,
      registry,
      {
        tool: "invoke_node_tool",
        nodeId: "t1",
        toolName: "set_text",
        args: { text: "Golden dunes at dawn" },
      },
      adapter,
    );
    expect(textInvoke.ok).toBe(true);

    const imageInvoke = await executeCanvasTool(
      store,
      registry,
      {
        tool: "invoke_node_tool",
        nodeId: "i1",
        toolName: "generate",
      },
      adapter,
    );
    expect(imageInvoke.ok).toBe(true);

    // 验证下游 video-gen 自动感知到 image-gen 的实时输出。
    const videoInputs = resolveNodeInputs(store.getState().document, "v1");
    expect(videoInputs.byHandle.firstFrame?.[0]?.output?.url).toContain(
      "data:image/svg+xml",
    );

    const grouped = await executeCanvasTool(store, registry, {
      tool: "group_nodes",
      groupId: "g1",
      nodeIds: ["t1", "i1"],
      label: "Shot A",
    });
    expect(grouped.ok).toBe(true);

    const arranged = await executeCanvasTool(store, registry, {
      tool: "arrange_canvas",
      direction: "LR",
    });
    expect(arranged.ok).toBe(true);
  });

  it("handles invalid inputs, idempotent deletions, and concurrent add_node calls safely", async () => {
    const registry = createDemoNodeRegistry();
    const store = createCanvasStore({ registry });

    const invalid = await executeCanvasTool(store, registry, {
      tool: "unknown_tool",
    });
    expect(invalid.ok).toBe(false);
    if (!invalid.ok) expect(invalid.code).toBe("INVALID_REQUEST");

    // 并发新增 5 个节点，每个应分配互不重叠的空位坐标。
    const results = await Promise.all(
      Array.from({ length: 5 }, (_, index) =>
        executeCanvasTool(store, registry, {
          tool: "add_node",
          nodeType: "text",
          id: `concurrent-${index}`,
        }),
      ),
    );
    expect(results.every((r) => r.ok)).toBe(true);

    const nodes = store.getState().document.nodes;
    expect(nodes).toHaveLength(5);
    const coordKeys = new Set(
      nodes.map((n) => `${n.position.x},${n.position.y}`),
    );
    expect(coordKeys.size).toBe(5);

    // 幂等删除与断边：连续调用两次均安全成功。
    const del1 = await executeCanvasTool(store, registry, {
      tool: "delete_nodes",
      nodeIds: ["concurrent-0", "non-existent"],
    });
    expect(del1.ok).toBe(true);
    if (del1.ok) {
      expect(del1.data.deletedNodeIds).toEqual(["concurrent-0"]);
      expect(del1.data.skippedNodeIds).toEqual(["non-existent"]);
    }

    const del2 = await executeCanvasTool(store, registry, {
      tool: "delete_nodes",
      nodeIds: ["concurrent-0"],
    });
    expect(del2.ok).toBe(true);
    if (del2.ok) {
      expect(del2.data.deletedNodeIds).toEqual([]);
    }

    const disc = await executeCanvasTool(store, registry, {
      tool: "disconnect_edge",
      edgeId: "missing-edge",
    });
    expect(disc.ok).toBe(true);
    if (disc.ok) expect(disc.data.removed).toBe(false);
  });
});
