import { describe, expect, it } from "vitest";
import { computeDagreLayout, findOpenPosition } from "../src/engine/layout.js";
import { createEmptyCanvasDocument } from "../src/schema/index.js";

describe("computeDagreLayout & findOpenPosition", () => {
  it("computes LR and TB topological positions for top-level nodes while preserving group children", () => {
    const doc = createEmptyCanvasDocument();
    doc.nodes.push(
      {
        id: "n1",
        type: "prompt",
        position: { x: 500, y: 500 },
        size: { width: 200, height: 120 },
        data: {},
      },
      {
        id: "n2",
        type: "imageGen",
        position: { x: 0, y: 0 },
        size: { width: 200, height: 120 },
        data: {},
      },
      {
        id: "n3",
        type: "videoGen",
        position: { x: 100, y: 100 },
        size: { width: 200, height: 120 },
        data: {},
      },
      {
        id: "g1",
        type: "group",
        position: { x: 0, y: 400 },
        size: { width: 300, height: 220 },
        data: {},
      },
      {
        id: "child-1",
        type: "prompt",
        parentId: "g1",
        extent: "parent",
        position: { x: 20, y: 50 },
        size: { width: 200, height: 120 },
        data: {},
      },
    );
    doc.edges.push(
      {
        id: "e1",
        source: "n1",
        sourceHandle: "text",
        target: "n2",
        targetHandle: "prompt",
        order: 0,
        kind: "data",
      },
      {
        id: "e2",
        source: "n2",
        sourceHandle: "image",
        target: "n3",
        targetHandle: "frame",
        order: 0,
        kind: "data",
      },
    );

    const lr = computeDagreLayout(doc, { direction: "LR" });
    const lrMap = new Map(lr.map((item) => [item.nodeId, item.position]));
    expect(lrMap.has("child-1")).toBe(false);
    const lr1 = lrMap.get("n1");
    const lr2 = lrMap.get("n2");
    const lr3 = lrMap.get("n3");
    expect(lr1 && lr2 && lr3).toBeTruthy();
    if (lr1 && lr2 && lr3) {
      expect(lr1.x).toBeLessThan(lr2.x);
      expect(lr2.x).toBeLessThan(lr3.x);
    }

    const tb = computeDagreLayout(doc, { direction: "TB" });
    const tbMap = new Map(tb.map((item) => [item.nodeId, item.position]));
    const tb1 = tbMap.get("n1");
    const tb2 = tbMap.get("n2");
    const tb3 = tbMap.get("n3");
    expect(tb1 && tb2 && tb3).toBeTruthy();
    if (tb1 && tb2 && tb3) {
      expect(tb1.y).toBeLessThan(tb2.y);
      expect(tb2.y).toBeLessThan(tb3.y);
    }
  });

  it("finds collision-free positions across multiple additions and inside parent groups", () => {
    const doc = createEmptyCanvasDocument();
    const placed: Array<{ x: number; y: number; w: number; h: number }> = [];

    for (let i = 0; i < 8; i += 1) {
      const pos = findOpenPosition(doc, { width: 240, height: 150, gap: 24 });
      for (const box of placed) {
        const overlaps =
          pos.x < box.x + box.w + 24 &&
          pos.x + 240 + 24 > box.x &&
          pos.y < box.y + box.h + 24 &&
          pos.y + 150 + 24 > box.y;
        expect(overlaps).toBe(false);
      }
      placed.push({ x: pos.x, y: pos.y, w: 240, h: 150 });
      doc.nodes.push({
        id: `n-${i}`,
        type: "prompt",
        position: pos,
        size: { width: 240, height: 150 },
        data: {},
      });
    }

    // 在 group 内部同样独立避障。
    doc.nodes.push({
      id: "g1",
      type: "group",
      position: { x: 0, y: 0 },
      size: { width: 600, height: 400 },
      data: {},
    });
    doc.nodes.push({
      id: "c1",
      type: "prompt",
      parentId: "g1",
      position: { x: 20, y: 60 },
      size: { width: 200, height: 120 },
      data: {},
    });

    const childPos = findOpenPosition(doc, {
      parentId: "g1",
      anchor: { x: 20, y: 60 },
      width: 200,
      height: 120,
      gap: 20,
    });
    expect(childPos.x).toBeGreaterThanOrEqual(240);
  });
});
