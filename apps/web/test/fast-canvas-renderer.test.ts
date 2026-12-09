import { describe, expect, it, vi } from "vitest";
import {
  applyViewportPan,
  applyViewportZoomAtPoint,
  clampFastCanvasZoom,
  extractInitialViewport,
  renderFastCanvasScene,
} from "../src/components/canvas/fast-canvas-renderer";

function createSpyContext() {
  const calls: Array<{ method: string; args: unknown[] }> = [];
  const record =
    (method: string) =>
    (...args: unknown[]) => {
      calls.push({ method, args });
    };
  const ctx = {
    fillStyle: "",
    strokeStyle: "",
    lineWidth: 1,
    lineCap: "butt",
    lineJoin: "miter",
    font: "",
    textAlign: "left",
    textBaseline: "alphabetic",
    globalAlpha: 1,
    save: vi.fn(record("save")),
    restore: vi.fn(record("restore")),
    setTransform: vi.fn(record("setTransform")),
    scale: vi.fn(record("scale")),
    translate: vi.fn(record("translate")),
    rotate: vi.fn(record("rotate")),
    fillRect: vi.fn(record("fillRect")),
    beginPath: vi.fn(record("beginPath")),
    closePath: vi.fn(record("closePath")),
    rect: vi.fn(record("rect")),
    moveTo: vi.fn(record("moveTo")),
    lineTo: vi.fn(record("lineTo")),
    quadraticCurveTo: vi.fn(record("quadraticCurveTo")),
    ellipse: vi.fn(record("ellipse")),
    fill: vi.fn(record("fill")),
    stroke: vi.fn(record("stroke")),
    fillText: vi.fn(record("fillText")),
    drawImage: vi.fn(record("drawImage")),
    setLineDash: vi.fn(record("setLineDash")),
  };
  return { ctx: ctx as unknown as CanvasRenderingContext2D, raw: ctx, calls };
}

describe("fast-canvas-renderer", () => {
  it("从 Excalidraw appState 准确提取并限幅初始视口与背景色", () => {
    expect(extractInitialViewport(undefined)).toEqual({
      viewport: { scrollX: 0, scrollY: 0, zoom: 1 },
      backgroundColor: undefined,
    });

    expect(
      extractInitialViewport({
        scrollX: -120,
        scrollY: 45,
        zoom: { value: 1.5 },
        viewBackgroundColor: "#f8fafc",
      }),
    ).toEqual({
      viewport: { scrollX: -120, scrollY: 45, zoom: 1.5 },
      backgroundColor: "#f8fafc",
    });

    expect(clampFastCanvasZoom(0.001)).toBe(0.1);
    expect(clampFastCanvasZoom(99)).toBe(10);
    expect(clampFastCanvasZoom(Number.NaN)).toBe(1);
  });

  it("平移与以光标为锚点缩放保持屏幕光标对应的场景点严格不变", () => {
    const start = { scrollX: 40, scrollY: -20, zoom: 1.25 };
    const panned = applyViewportPan(start, 50, -25);
    expect(panned.scrollX).toBeCloseTo(80, 6);
    expect(panned.scrollY).toBeCloseTo(-40, 6);

    const screenX = 320;
    const screenY = 180;
    const sceneBeforeX = screenX / panned.zoom - panned.scrollX;
    const sceneBeforeY = screenY / panned.zoom - panned.scrollY;

    const zoomed = applyViewportZoomAtPoint(panned, 2.5, screenX, screenY);
    const sceneAfterX = screenX / zoomed.zoom - zoomed.scrollX;
    const sceneAfterY = screenY / zoomed.zoom - zoomed.scrollY;

    expect(zoomed.zoom).toBe(2.5);
    expect(sceneAfterX).toBeCloseTo(sceneBeforeX, 9);
    expect(sceneAfterY).toBeCloseTo(sceneBeforeY, 9);
  });

  it("绘制全类 Excalidraw 图元并按视锥裁剪视口外元素与已删除元素", () => {
    const { ctx, raw } = createSpyContext();
    const fakeBitmap = { width: 480, height: 320 } as unknown as ImageBitmap;
    const images = new Map<string, CanvasImageSource>([
      ["file-loaded", fakeBitmap],
    ]);

    const elements: Record<string, unknown>[] = [
      {
        id: "r1",
        type: "rectangle",
        x: 10,
        y: 20,
        width: 120,
        height: 80,
        backgroundColor: "#ffe4e6",
        strokeColor: "#1e1e1e",
        strokeWidth: 2,
        roundness: { type: 3 },
      },
      {
        id: "d1",
        type: "diamond",
        x: 160,
        y: 20,
        width: 80,
        height: 80,
        backgroundColor: "#dbeafe",
        strokeColor: "#1e3a8a",
      },
      {
        id: "e1",
        type: "ellipse",
        x: 260,
        y: 20,
        width: 90,
        height: 60,
        strokeColor: "#047857",
        strokeStyle: "dashed",
      },
      {
        id: "f1",
        type: "frame",
        x: 0,
        y: 0,
        width: 400,
        height: 300,
        name: "主画板",
      },
      {
        id: "a1",
        type: "arrow",
        x: 50,
        y: 140,
        width: 100,
        height: 20,
        points: [
          [0, 0],
          [100, 20],
        ],
        startArrowhead: "arrow",
        endArrowhead: "arrow",
      },
      {
        id: "t1",
        type: "text",
        x: 20,
        y: 200,
        width: 200,
        height: 60,
        text: "第一行\n第二行",
        fontSize: 18,
        textAlign: "center",
        verticalAlign: "middle",
      },
      {
        id: "img-loaded",
        type: "image",
        x: 40,
        y: 260,
        width: 200,
        height: 120,
        fileId: "file-loaded",
        scale: [-1, 1],
        angle: Math.PI / 8,
      },
      {
        id: "img-pending",
        type: "image",
        x: 260,
        y: 260,
        width: 120,
        height: 120,
        fileId: "file-pending",
      },
      {
        id: "deleted-rect",
        type: "rectangle",
        x: 30,
        y: 30,
        width: 50,
        height: 50,
        isDeleted: true,
      },
      {
        id: "offscreen-far",
        type: "rectangle",
        x: 9000,
        y: 9000,
        width: 100,
        height: 100,
      },
    ];

    const result = renderFastCanvasScene(
      ctx,
      800,
      600,
      2,
      elements,
      { scrollX: 0, scrollY: 0, zoom: 1 },
      { theme: "dark", backgroundColor: "#ffffff", images },
    );

    expect(result.renderedCount).toBe(8);
    expect(result.culledCount).toBe(1);
    expect(raw.setTransform).toHaveBeenCalledWith(2, 0, 0, 2, 0, 0);
    expect(raw.fillRect).toHaveBeenCalledWith(0, 0, 800, 600);
    expect(raw.ellipse).toHaveBeenCalledTimes(1);
    expect(raw.rotate).toHaveBeenCalledWith(Math.PI / 8);
    expect(raw.drawImage).toHaveBeenCalledTimes(1);
    expect(raw.fillText).toHaveBeenCalledWith("主画板", 2, -4);
    expect(raw.fillText).toHaveBeenCalledWith(
      "第一行",
      120,
      expect.any(Number),
    );
    expect(raw.fillText).toHaveBeenCalledWith(
      "第二行",
      120,
      expect.any(Number),
    );
  });
});
