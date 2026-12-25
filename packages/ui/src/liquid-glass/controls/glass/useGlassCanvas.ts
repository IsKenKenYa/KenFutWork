"use client";

import { useCallback, useEffect, useRef, useState } from "react";

import type { GlassViewHandle, GlassViewSpec, GlassViewStats } from "./runtime";

/**
 * Registers a canvas with the shared glass renderer. The spec is read fresh every
 * frame, so callers keep animation state in refs and simply return a new spec.
 *
 * `failed`: the glass cannot be drawn (no WebGL2, or its context was lost and has not come
 * back). The control then hides its canvas and shows a plain CSS look in its place.
 */
export function useGlassCanvas(
  spec: GlassViewSpec,
  invalidateDeps?: readonly unknown[],
) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const specRef = useRef(spec);
  specRef.current = spec;
  const handle = useRef<GlassViewHandle | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    let disposed = false;
    // The renderer loads lazily: it is the control's own chunk, fetched when one is on the page.
    import("./runtime")
      .then(({ getGlassRuntime }) => getGlassRuntime())
      .then((runtime) =>
        runtime.createView(
          canvas,
          () => specRef.current,
          (gone) => !disposed && setFailed(gone),
        ),
      )
      .then((view) => {
        if (disposed) view.dispose();
        else handle.current = view;
      })
      .catch((error) => {
        console.warn("Liquid glass renderer unavailable", error);
        if (!disposed) setFailed(true);
      });
    return () => {
      disposed = true;
      handle.current?.dispose();
      handle.current = null;
    };
  }, []);

  // 仅当视觉参数依赖真正变化时重绘 GPU 画布，避免父组件流式渲染导致每个开关/复选框每帧重建纹理。
  const prevDepsRef = useRef<readonly unknown[] | null>(null);
  useEffect(() => {
    if (!invalidateDeps) {
      handle.current?.invalidate();
      return;
    }
    const prev = prevDepsRef.current;
    const changed =
      prev === null ||
      prev.length !== invalidateDeps.length ||
      invalidateDeps.some((value, idx) => !Object.is(value, prev[idx]));
    prevDepsRef.current = invalidateDeps;
    if (changed) {
      handle.current?.invalidate();
    }
  });

  const invalidate = useCallback(() => handle.current?.invalidate(), []);
  /** Running totals of GPU passes for this canvas (zero until the renderer is up). */
  const stats = useCallback(
    (): GlassViewStats => handle.current?.stats() ?? { renders: 0, ms: 0 },
    [],
  );
  return { canvasRef, invalidate, stats, failed };
}
