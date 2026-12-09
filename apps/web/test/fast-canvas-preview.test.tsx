import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { FastCanvasPreview } from "../src/components/canvas/fast-canvas-preview";
import type { FastCanvasViewport } from "../src/components/canvas/fast-canvas-renderer";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("FastCanvasPreview", () => {
  it("零拷贝 createImageBitmap 解码图片、支持平移缩放并在卸载时释放句柄", async () => {
    const drawImage = vi.fn();
    const fillRect = vi.fn();
    const mockCtx = {
      fillStyle: "",
      strokeStyle: "",
      lineWidth: 1,
      lineCap: "round",
      lineJoin: "round",
      font: "",
      textAlign: "left",
      textBaseline: "top",
      globalAlpha: 1,
      save: vi.fn(),
      restore: vi.fn(),
      setTransform: vi.fn(),
      scale: vi.fn(),
      translate: vi.fn(),
      rotate: vi.fn(),
      fillRect,
      beginPath: vi.fn(),
      closePath: vi.fn(),
      rect: vi.fn(),
      moveTo: vi.fn(),
      lineTo: vi.fn(),
      quadraticCurveTo: vi.fn(),
      ellipse: vi.fn(),
      fill: vi.fn(),
      stroke: vi.fn(),
      fillText: vi.fn(),
      drawImage,
      setLineDash: vi.fn(),
    } as unknown as CanvasRenderingContext2D;

    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(
      mockCtx,
    );
    vi.spyOn(
      HTMLCanvasElement.prototype,
      "getBoundingClientRect",
    ).mockReturnValue({
      x: 0,
      y: 0,
      top: 0,
      left: 0,
      right: 800,
      bottom: 600,
      width: 800,
      height: 600,
      toJSON: () => ({}),
    });

    const closeBitmap = vi.fn();
    const fakeBitmap = {
      width: 240,
      height: 160,
      close: closeBitmap,
    } as unknown as ImageBitmap;
    vi.stubGlobal(
      "createImageBitmap",
      vi.fn(async () => fakeBitmap),
    );

    const updates: Array<{
      viewport: FastCanvasViewport;
      interacted: boolean;
    }> = [];
    const blob = new Blob([new Uint8Array([137, 80, 78, 71])], {
      type: "image/png",
    });
    const view = render(
      <FastCanvasPreview
        theme="light"
        initialContent={{
          elements: [
            {
              id: "img-1",
              type: "image",
              x: 10,
              y: 10,
              width: 240,
              height: 160,
              fileId: "f1",
            },
          ],
          appState: { scrollX: 0, scrollY: 0, zoom: { value: 1 } },
          files: { f1: { id: "f1", mimeType: "image/png" } },
        }}
        preloadedBlobs={new Map([["f1", blob]])}
        onViewportChange={(viewport, interacted) => {
          updates.push({ viewport, interacted });
        }}
      />,
    );

    const canvas = view.getByTestId("fast-canvas-preview");
    await waitFor(() =>
      expect(drawImage).toHaveBeenCalledWith(fakeBitmap, 10, 10, 240, 160),
    );

    // 拖拽平移 + Ctrl+滚轮缩放
    fireEvent.pointerDown(canvas, {
      button: 0,
      clientX: 100,
      clientY: 100,
      pointerId: 1,
    });
    fireEvent.pointerMove(canvas, { clientX: 160, clientY: 130 });
    fireEvent.pointerUp(canvas);
    fireEvent.wheel(canvas, {
      ctrlKey: true,
      deltaY: -100,
      clientX: 400,
      clientY: 300,
    });

    const interactedUpdates = updates.filter((item) => item.interacted);
    expect(interactedUpdates.length).toBeGreaterThanOrEqual(2);
    expect(interactedUpdates[0]?.viewport.scrollX).toBeCloseTo(60, 5);
    expect(interactedUpdates[0]?.viewport.scrollY).toBeCloseTo(30, 5);
    expect(interactedUpdates.at(-1)?.viewport.zoom).toBeGreaterThan(1);

    // 卸载时自动释放 ImageBitmap 句柄，避免显存/内存泄漏
    view.unmount();
    expect(closeBitmap).toHaveBeenCalledTimes(1);
  });
});
