"use client";

import type { CanvasContent } from "@kenfutwork/shared";
import { useCallback, useEffect, useRef } from "react";
import {
  applyViewportPan,
  applyViewportZoomAtPoint,
  extractInitialViewport,
  type FastCanvasViewport,
  renderFastCanvasScene,
} from "./fast-canvas-renderer";

export interface FastCanvasPreviewProps {
  initialContent: CanvasContent;
  theme: "light" | "dark";
  /**
   * 原始二进制图片 Blob（网络响应一到即传入，无需等 FileReader Base64 膨胀）；
   * 预览层直接用 `createImageBitmap` 零拷贝解码上屏。
   */
  preloadedBlobs: ReadonlyMap<string, Blob>;
  onViewportChange?: (
    viewport: FastCanvasViewport,
    interacted: boolean,
  ) => void;
}

async function decodeBlobToSource(
  blob: Blob,
): Promise<{ source: CanvasImageSource; close?: () => void } | null> {
  if (typeof createImageBitmap === "function") {
    try {
      const bitmap = await createImageBitmap(blob);
      return { source: bitmap, close: () => bitmap.close() };
    } catch {
      // 部分 SVG 或老环境回退 HTMLImageElement 解码
    }
  }
  if (
    typeof Image === "undefined" ||
    typeof URL.createObjectURL !== "function"
  ) {
    return null;
  }
  const objectUrl = URL.createObjectURL(blob);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = reject;
      el.src = objectUrl;
    });
    return { source: img };
  } catch {
    return null;
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

async function decodeDataUrlToSource(
  dataUrl: string,
): Promise<{ source: CanvasImageSource; close?: () => void } | null> {
  if (typeof Image === "undefined") return null;
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = reject;
      el.src = dataUrl;
    });
    return { source: img };
  } catch {
    return null;
  }
}

/**
 * 创作画布极速原生首帧壳（Tier 3A）：
 * 在 `@excalidraw/excalidraw` 动态包加载与挂载期间，十几毫秒内用原生 Canvas2D + 零拷贝
 * `createImageBitmap` 绘出全部图形、文字与图片，支持 60fps 拖拽平移与缩放，并在编辑器就绪后
 * 单帧移交视口坐标无缝退出。
 */
export function FastCanvasPreview({
  initialContent,
  theme,
  preloadedBlobs,
  onViewportChange,
}: FastCanvasPreviewProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const initial = extractInitialViewport(initialContent.appState);
  const viewportRef = useRef<FastCanvasViewport>(initial.viewport);
  const backgroundRef = useRef<string | undefined>(initial.backgroundColor);
  backgroundRef.current = initial.backgroundColor;
  const elementsRef = useRef(initialContent.elements);
  elementsRef.current = initialContent.elements;
  const themeRef = useRef(theme);
  themeRef.current = theme;
  const onViewportChangeRef = useRef(onViewportChange);
  onViewportChangeRef.current = onViewportChange;

  const decodedImagesRef = useRef<Map<string, CanvasImageSource>>(new Map());
  const closersRef = useRef<Map<string, () => void>>(new Map());
  const decodedBlobsRef = useRef<WeakSet<Blob>>(new WeakSet());
  const rafIdRef = useRef<number | null>(null);

  const paintNow = useCallback(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    const width = Math.max(1, Math.round(rect.width));
    const height = Math.max(1, Math.round(rect.height));
    const dpr =
      typeof window !== "undefined" ? window.devicePixelRatio || 1 : 1;
    const pixelWidth = Math.round(width * dpr);
    const pixelHeight = Math.round(height * dpr);
    if (canvas.width !== pixelWidth || canvas.height !== pixelHeight) {
      canvas.width = pixelWidth;
      canvas.height = pixelHeight;
    }
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    renderFastCanvasScene(
      ctx,
      width,
      height,
      dpr,
      elementsRef.current,
      viewportRef.current,
      {
        theme: themeRef.current,
        ...(backgroundRef.current
          ? { backgroundColor: backgroundRef.current }
          : {}),
        images: decodedImagesRef.current,
      },
    );
  }, []);

  const schedulePaint = useCallback(() => {
    if (rafIdRef.current !== null) return;
    rafIdRef.current = requestAnimationFrame(() => {
      rafIdRef.current = null;
      paintNow();
    });
  }, [paintNow]);

  // 首帧挂载立即绘制 + 监听容器尺寸变化
  useEffect(() => {
    onViewportChangeRef.current?.(viewportRef.current, false);
    paintNow();
    const canvas = canvasRef.current;
    if (!canvas) return;
    let observer: ResizeObserver | null = null;
    if (typeof ResizeObserver !== "undefined") {
      observer = new ResizeObserver(() => schedulePaint());
      observer.observe(canvas);
    }
    return () => {
      observer?.disconnect();
      if (rafIdRef.current !== null) {
        cancelAnimationFrame(rafIdRef.current);
        rafIdRef.current = null;
      }
    };
  }, [paintNow, schedulePaint]);

  // 主题或初始内容变更时重绘
  useEffect(() => {
    void theme;
    void initialContent;
    schedulePaint();
  }, [theme, initialContent, schedulePaint]);

  // 解码内联 dataURL 图片
  useEffect(() => {
    let cancelled = false;
    const entries = Object.entries(initialContent.files);
    for (const [fileId, meta] of entries) {
      if (decodedImagesRef.current.has(fileId)) continue;
      const dataUrl = typeof meta.dataURL === "string" ? meta.dataURL : "";
      if (!dataUrl.startsWith("data:")) continue;
      void decodeDataUrlToSource(dataUrl).then((decoded) => {
        if (cancelled || !decoded) {
          decoded?.close?.();
          return;
        }
        decodedImagesRef.current.set(fileId, decoded.source);
        if (decoded.close) closersRef.current.set(fileId, decoded.close);
        schedulePaint();
      });
    }
    return () => {
      cancelled = true;
    };
  }, [initialContent.files, schedulePaint]);

  // 零拷贝解码新到达的原始图片 Blob
  useEffect(() => {
    let cancelled = false;
    for (const [fileId, blob] of preloadedBlobs.entries()) {
      if (decodedBlobsRef.current.has(blob)) continue;
      decodedBlobsRef.current.add(blob);
      void decodeBlobToSource(blob).then((decoded) => {
        if (cancelled || !decoded) {
          decoded?.close?.();
          return;
        }
        closersRef.current.get(fileId)?.();
        decodedImagesRef.current.set(fileId, decoded.source);
        if (decoded.close) {
          closersRef.current.set(fileId, decoded.close);
        } else {
          closersRef.current.delete(fileId);
        }
        schedulePaint();
      });
    }
    return () => {
      cancelled = true;
    };
  }, [preloadedBlobs, schedulePaint]);

  // 卸载时立即释放所有 ImageBitmap 显存/内存
  useEffect(() => {
    return () => {
      for (const close of closersRef.current.values()) {
        try {
          close();
        } catch {
          // 忽略已释放句柄
        }
      }
      closersRef.current.clear();
      decodedImagesRef.current.clear();
    };
  }, []);

  // 拖拽平移 + 滚轮缩放交互（让用户在编辑器包就绪前即可平滑浏览）
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    let dragging = false;
    let lastX = 0;
    let lastY = 0;

    const handlePointerDown = (event: PointerEvent) => {
      if (event.button !== 0 && event.button !== 1) return;
      dragging = true;
      lastX = event.clientX;
      lastY = event.clientY;
      try {
        canvas.setPointerCapture(event.pointerId);
      } catch {
        // jsdom 不支持 pointer capture 时忽略
      }
    };

    const handlePointerMove = (event: PointerEvent) => {
      if (!dragging) return;
      const dx = event.clientX - lastX;
      const dy = event.clientY - lastY;
      lastX = event.clientX;
      lastY = event.clientY;
      viewportRef.current = applyViewportPan(viewportRef.current, dx, dy);
      onViewportChangeRef.current?.(viewportRef.current, true);
      schedulePaint();
    };

    const handlePointerUp = () => {
      dragging = false;
    };

    const handleWheel = (event: WheelEvent) => {
      event.preventDefault();
      if (event.ctrlKey || event.metaKey) {
        const rect = canvas.getBoundingClientRect();
        const factor = Math.exp(-event.deltaY * 0.002);
        viewportRef.current = applyViewportZoomAtPoint(
          viewportRef.current,
          viewportRef.current.zoom * factor,
          event.clientX - rect.left,
          event.clientY - rect.top,
        );
      } else {
        const dx = event.shiftKey ? -event.deltaY : -event.deltaX;
        const dy = event.shiftKey ? 0 : -event.deltaY;
        viewportRef.current = applyViewportPan(viewportRef.current, dx, dy);
      }
      onViewportChangeRef.current?.(viewportRef.current, true);
      schedulePaint();
    };

    canvas.addEventListener("pointerdown", handlePointerDown);
    canvas.addEventListener("pointermove", handlePointerMove);
    canvas.addEventListener("pointerup", handlePointerUp);
    canvas.addEventListener("pointercancel", handlePointerUp);
    canvas.addEventListener("wheel", handleWheel, { passive: false });
    return () => {
      canvas.removeEventListener("pointerdown", handlePointerDown);
      canvas.removeEventListener("pointermove", handlePointerMove);
      canvas.removeEventListener("pointerup", handlePointerUp);
      canvas.removeEventListener("pointercancel", handlePointerUp);
      canvas.removeEventListener("wheel", handleWheel);
    };
  }, [schedulePaint]);

  return (
    <canvas
      ref={canvasRef}
      data-testid="fast-canvas-preview"
      aria-label="画布极速预览"
      className="absolute inset-0 z-10 h-full w-full cursor-grab active:cursor-grabbing"
    />
  );
}
