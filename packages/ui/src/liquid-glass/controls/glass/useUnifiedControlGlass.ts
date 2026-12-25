"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  computeVisibleClipRect,
  detectHostStackingLayer,
  getOverlayGlassEngine,
  type OverlayGlassEntry,
} from "../../overlay-engine";
import { bindEventList, clamp, parseCssColorToRgba } from "../../overlay-math";
import { type GlassThemeName, type GlassTokens, glassTokens } from "./tokens";

export interface ControlGlassLens {
  x: number;
  y: number;
  hx: number;
  hy: number;
  radius: number;
  bevel: number;
  refract: number;
  disp: number;
  frost: number;
  rim: number;
  caustic: number;
  inner: number;
  topRefl: number;
  frostCenter?: string;
  visible?: boolean;
}

export interface UnifiedControlGlassSpec {
  width: number;
  height: number;
  unit: number;
  cursorLight?: boolean;
  theme?: GlassThemeName;
  step: (dt: number, reducedMotion: boolean) => boolean;
  /** 在轻量 2D 画布上绘制轨道/凹槽/对勾与静息态，返回需要由统一 WebGL2 覆盖层绘制的液态折射透镜描述。 */
  draw: (
    ctx: CanvasRenderingContext2D,
    tokens: GlassTokens,
    hasWebglOverlay: boolean,
  ) => ControlGlassLens;
}

function resolveControlTheme(
  canvas: HTMLCanvasElement,
  explicit?: GlassThemeName,
): GlassThemeName {
  if (explicit) return explicit;
  const scoped = canvas.closest<HTMLElement>("[data-theme]")?.dataset.theme;
  if (scoped === "dark" || scoped === "light") return scoped;
  return document.documentElement.classList.contains("dark") ? "dark" : "light";
}

/**
 * 统一控件液态玻璃 Hook（Switch / Checkbox）：
 * 1. 轨道/凹槽/对勾在轻量 2D 画布按需绘制（0.01ms，无空闲 rAF）；
 * 2. 光学折射透镜直接挂载到全站唯一单屏 WebGL2 Overlay 引擎（0 二次 WebGL2 上下文，0 drawImage 回读）；
 * 3. 无 2D Canvas 或 WebGL2 环境自动退回清晰 CSS 外观。
 */
export function useUnifiedControlGlass(
  spec: UnifiedControlGlassSpec,
  invalidateDeps?: readonly unknown[],
) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const specRef = useRef(spec);
  specRef.current = spec;
  const wakeRef = useRef<(() => void) | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    const canvas = canvasRef.current;
    const host = canvas?.parentElement;
    if (!canvas || !host) return;

    const ctx = canvas.getContext("2d");
    if (!ctx) {
      setFailed(true);
      return;
    }
    setFailed(false);

    const engine = getOverlayGlassEngine();
    const reducedQuery =
      typeof window !== "undefined" && typeof window.matchMedia === "function"
        ? window.matchMedia("(prefers-reduced-motion: reduce)")
        : null;

    let currentLens: ControlGlassLens | null = null;
    let isDark = false;
    let visible = true;
    let localRaf: number | null = null;
    let lastTick = performance.now();
    let needs2dPaint = true;

    const paint2d = () => {
      const s = specRef.current;
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const pw = Math.max(1, Math.round(s.width * dpr));
      const ph = Math.max(1, Math.round(s.height * dpr));
      if (canvas.width !== pw || canvas.height !== ph) {
        canvas.width = pw;
        canvas.height = ph;
      }
      const themeName = resolveControlTheme(canvas, s.theme);
      isDark = themeName === "dark";
      const tokens = glassTokens[themeName];

      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, s.width, s.height);
      const lens = s.draw(ctx, tokens, Boolean(engine));
      currentLens = lens;

      // 仅对含磨砂填充的旋钮（如 Switch 静息白钮）绘制 2D 实体，透明玻璃帽（Checkbox frost=0）绝不覆白遮挡对勾。
      if (lens.visible !== false && (lens.frost > 0.35 || !engine)) {
        const cx = lens.x * s.unit;
        const cy = lens.y * s.unit;
        const rx = lens.hx * s.unit;
        const ry = lens.hy * s.unit;
        const r = Math.min(lens.radius * s.unit, rx, ry);
        ctx.save();
        ctx.beginPath();
        ctx.roundRect(cx - rx, cy - ry, rx * 2, ry * 2, r);
        if (lens.frost > 0.35) {
          const restAlpha = engine ? clamp((lens.frost - 0.25) / 0.75) : 1;
          if (restAlpha > 0.02) {
            ctx.globalAlpha = restAlpha;
            ctx.shadowColor = isDark ? "rgba(0,0,0,.35)" : "rgba(0,0,0,.14)";
            ctx.shadowBlur = Math.max(2, 4 * s.unit);
            ctx.shadowOffsetY = Math.max(1, 1.5 * s.unit);
            ctx.fillStyle = lens.frostCenter ?? tokens.frostCenter;
            ctx.fill();
          }
        } else {
          ctx.strokeStyle = isDark
            ? "rgba(255,255,255,.38)"
            : "rgba(255,255,255,.75)";
          ctx.lineWidth = Math.max(1, 1.2 * s.unit);
          ctx.stroke();
        }
        ctx.restore();
      }
      if (entry) {
        entry.tracksPointer = Boolean(
          s.cursorLight && lens.visible !== false && lens.frost <= 0.92,
        );
      }
      needs2dPaint = false;
    };

    const runLocalLoop = (now: number) => {
      localRaf = null;
      const dt = Math.min(0.05, Math.max(0.001, (now - lastTick) / 1000));
      lastTick = now;
      const animating = specRef.current.step(
        dt,
        Boolean(reducedQuery?.matches),
      );
      paint2d();
      if (animating && visible && !document.hidden) {
        localRaf = window.requestAnimationFrame(runLocalLoop);
      }
    };

    const wakeLocal = () => {
      needs2dPaint = true;
      if (engine) {
        engine.wake();
        return;
      }
      if (localRaf === null && visible && !document.hidden) {
        lastTick = performance.now();
        localRaf = window.requestAnimationFrame(runLocalLoop);
      }
    };
    wakeRef.current = wakeLocal;

    let entry: OverlayGlassEntry | null = null;
    if (engine) {
      entry = {
        id: engine.allocateId(),
        host,
        layer: detectHostStackingLayer(host),
        groupId: null,
        visible: true,
        live: false,
        tracksPointer: false,
        step(dt, reduced) {
          const animating = specRef.current.step(dt, reduced);
          if (animating || needs2dPaint) {
            paint2d();
          }
          return animating;
        },
        describe(viewportW, viewportH) {
          if (needs2dPaint || !currentLens) {
            paint2d();
          }
          const lens = currentLens;
          if (!lens || lens.visible === false) return null;
          // 静息不透明旋钮不叠加多余透明折射，仅在透明折射态（按压/拖动/复选框玻璃帽）绘制光学透镜。
          if (lens.frost > 0.92) return null;

          const s = specRef.current;
          const clipRect = computeVisibleClipRect(host, viewportW, viewportH);
          if (
            clipRect.right <= clipRect.left ||
            clipRect.bottom <= clipRect.top
          ) {
            return null;
          }
          const canvasBox = canvas.getBoundingClientRect();
          if (canvasBox.width < 1 || canvasBox.height < 1) return null;

          const cx = canvasBox.left + lens.x * s.unit;
          const cy = canvasBox.top + lens.y * s.unit;
          const hx = Math.max(2, lens.hx * s.unit);
          const hy = Math.max(2, lens.hy * s.unit);
          const r = clamp(lens.radius * s.unit, 1, Math.min(hx, hy));
          const clearFactor = 1 - clamp(lens.frost);
          const frostRgb = parseCssColorToRgba(
            lens.frostCenter ?? (isDark ? "#2a2c31" : "#ffffff"),
            [1, 1, 1, 1],
          );

          return {
            shapes: [{ cx, cy, hx, hy, radii: [r, r, r, r] }],
            clipRect,
            smoothK: 0,
            optA: [
              1,
              1,
              Math.max(3, lens.bevel * s.unit * 0.45),
              Math.max(2, lens.refract * s.unit * 0.65),
            ],
            optE: [
              clamp(lens.disp * 1.6, 0.08, 0.35),
              1.55,
              clamp(lens.frost * 0.65, 0.04, 0.6),
              0.08,
            ],
            optF: [
              Math.max(0.28, lens.rim * (0.65 + 0.6 * clearFactor)),
              Math.max(0.12, lens.topRefl * 0.65),
              1.25,
              lens.inner,
            ],
            optG: [
              lens.caustic * 1.4,
              isDark ? 0.36 : 0.24,
              isDark ? 1 : 0,
              s.cursorLight ? 0.85 : 0,
            ],
            tint: [
              frostRgb[0],
              frostRgb[1],
              frostRgb[2],
              clamp(lens.frost * 0.55 + 0.06, 0.05, 0.65),
            ],
            flash: [cx, cy, 0],
          };
        },
      };
      engine.add(entry);
    } else {
      paint2d();
    }

    const io =
      typeof IntersectionObserver !== "undefined"
        ? new IntersectionObserver(([item]) => {
            visible = item.isIntersecting;
            if (entry) entry.visible = visible;
            if (visible) wakeLocal();
          })
        : null;
    io?.observe(host);

    const unbind = bindEventList([
      [host, "pointerdown", wakeLocal, { passive: true }],
      [host, "pointermove", wakeLocal, { passive: true }],
      [host, "pointerup", wakeLocal, { passive: true }],
      [host, "pointerleave", wakeLocal, { passive: true }],
      [host, "pointercancel", wakeLocal, { passive: true }],
      [window, "blur", wakeLocal],
    ]);

    const themeObs =
      typeof MutationObserver !== "undefined"
        ? new MutationObserver(() => wakeLocal())
        : null;
    themeObs?.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["class", "data-ui-theme", "data-kf-pack"],
    });

    return () => {
      wakeRef.current = null;
      if (localRaf !== null) {
        window.cancelAnimationFrame(localRaf);
        localRaf = null;
      }
      if (entry && engine) {
        engine.remove(entry);
      }
      io?.disconnect();
      themeObs?.disconnect();
      unbind();
    };
  }, []);

  const prevDepsRef = useRef<readonly unknown[] | null>(null);
  useEffect(() => {
    if (!invalidateDeps) {
      wakeRef.current?.();
      return;
    }
    const prev = prevDepsRef.current;
    const changed =
      prev === null ||
      prev.length !== invalidateDeps.length ||
      invalidateDeps.some((val, idx) => !Object.is(val, prev[idx]));
    prevDepsRef.current = invalidateDeps;
    if (changed) {
      wakeRef.current?.();
    }
  });

  const invalidate = useCallback(() => {
    wakeRef.current?.();
  }, []);

  return { canvasRef, invalidate, failed };
}
