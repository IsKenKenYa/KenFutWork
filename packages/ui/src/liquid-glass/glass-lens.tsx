"use client";

import { useEffect, useRef } from "react";
import { GlassStyles } from "./glass-layer";
import { type GlassSurface, useGlassSurface } from "./glass-surface";
import {
  computeVisibleClipRect,
  detectHostStackingLayer,
  getOverlayGlassEngine,
  type OverlayGlassEntry,
} from "./overlay-engine";
import {
  bindEventList,
  clamp,
  isElementDarkScheme,
  lerp,
  parseCssColorToRgba,
  SPRINGS,
  type Spring,
  stepSpring,
} from "./overlay-math";

const TRAVEL_W = 0.12;
const TRAVEL_H = 0.34;
const HOLD_MS = 100;
const GRACE_MS = 80;

type Box = { x: number; y: number; w: number; h: number; r: number | null };

function cornerOf(el: Element, w: number, h: number): number {
  const v = getComputedStyle(el).borderTopLeftRadius;
  return v.endsWith("%")
    ? (Math.min(w, h) * Number.parseFloat(v)) / 100
    : Number.parseFloat(v) || 0;
}

export type GlassLensProps = {
  value: string | number | null;
  orientation?: "horizontal" | "vertical";
  disabled?: boolean;
  surface?: GlassSurface;
};

/**
 * 分段控制器 / 标签栏光学放大滑动透镜（单屏零回读 WebGL2 Overlay 渲染）：
 * - 零独立 2D Canvas、零 dom-snapshot 遍历、零 drawImage GPU 回读；
 * - 完整保留点击弹性滑行、按住拖选、键盘方向键直跳与降动效降级语义。
 */
export function GlassLens({
  value,
  orientation,
  disabled = false,
  surface: ownSurface,
}: GlassLensProps) {
  const glass = useGlassSurface(ownSurface);
  const frosted = glass === "frosted";
  const anchorRef = useRef<HTMLSpanElement>(null);
  const syncRef = useRef<((slide: boolean) => void) | null>(null);

  useEffect(() => {
    const anchor = anchorRef.current;
    const root = anchor?.parentElement;
    if (!anchor || !root || disabled) return;

    const engine = getOverlayGlassEngine();
    if (!engine) return;

    const reducedQuery = window.matchMedia("(prefers-reduced-motion: reduce)");

    let target: Box | null = null;
    let active = false;
    let vertical = false;
    let pressed = false;
    let finger = -1;
    let byKey = false;
    let dragX: number | null = null;
    let dragY: number | null = null;
    let apart = false;
    let leaving = false;
    let holdTimer = 0;
    let graceTimer = 0;
    let downOptionEl: HTMLElement | null = null;
    let pillRgb: [number, number, number] = [1, 1, 1];

    const mx: Spring = { x: 0, v: 0 };
    const my: Spring = { x: 0, v: 0 };
    const mw: Spring = { x: 0, v: 0 };
    const mh: Spring = { x: 0, v: 0 };
    const mr: Spring = { x: 0, v: 0 };
    const press: Spring = { x: 0, v: 0 };
    const bud: Spring = { x: 1, v: 0 };

    const place = (b: Box) => {
      mx.x = b.x;
      my.x = b.y;
      mw.x = b.w;
      mh.x = b.h;
      mr.x = b.r ?? Math.min(b.w, b.h) / 2;
      mx.v = my.v = mw.v = mh.v = mr.v = 0;
    };

    const readOptions = () => {
      const a = root.getBoundingClientRect();
      return [
        ...root.querySelectorAll<HTMLElement>('[role="radio"], [role="tab"]'),
      ].map((el) => {
        const b = el.getBoundingClientRect();
        return {
          el,
          x: b.left - a.left + b.width / 2,
          y: b.top - a.top + b.height / 2,
          w: b.width,
          h: b.height,
        };
      });
    };

    const isColumn = (list: ReturnType<typeof readOptions>) =>
      list.length >= 2 &&
      Math.min(...list.map((o) => o.x + o.w / 2)) >
        Math.max(...list.map((o) => o.x - o.w / 2)) &&
      Math.max(...list.map((o) => o.y)) - Math.min(...list.map((o) => o.y)) >
        0.5;

    const syncOrientation = () => {
      if (orientation === "vertical" || orientation === "horizontal") {
        vertical = orientation === "vertical";
      } else {
        const attr =
          root.getAttribute("aria-orientation") ??
          root.getAttribute("data-orientation");
        vertical =
          attr === "vertical" || attr === "horizontal"
            ? attr === "vertical"
            : isColumn(readOptions());
      }
      root.style.touchAction = vertical ? "pan-x" : "pan-y";
    };

    const clampGoal = (
      x: number,
      y: number,
      w: number,
      h: number,
      list = readOptions(),
    ) => {
      if (list.length === 0) return { x, y };
      const minX = Math.min(...list.map((o) => o.x - o.w / 2)) + w / 2;
      const maxX = Math.max(...list.map((o) => o.x + o.w / 2)) - w / 2;
      const minY = Math.min(...list.map((o) => o.y - o.h / 2)) + h / 2;
      const maxY = Math.max(...list.map((o) => o.y + o.h / 2)) - h / 2;
      return {
        x: maxX > minX ? clamp(x, minX, maxX) : (minX + maxX) / 2,
        y: maxY > minY ? clamp(y, minY, maxY) : (minY + maxY) / 2,
      };
    };

    const readSelectedBox = (): Box | null => {
      const hl = root.querySelector<HTMLElement>("[data-glass-highlight]");
      if (!hl) return null;
      const a = root.getBoundingClientRect();
      const b = hl.getBoundingClientRect();
      if (b.width < 1 || b.height < 1) return null;
      const bg = parseCssColorToRgba(
        getComputedStyle(hl).backgroundColor,
        [1, 1, 1, 1],
      );
      pillRgb = [bg[0], bg[1], bg[2]];
      const corner = cornerOf(hl, b.width, b.height);
      const isPill = corner >= Math.min(b.width, b.height) / 2 - 0.5;
      return {
        x: b.left - a.left + b.width / 2,
        y: b.top - a.top + b.height / 2,
        w: b.width,
        h: b.height,
        r: isPill ? null : corner,
      };
    };

    const setMovingFlag = (moving: boolean, traveling: boolean) => {
      entry.tracksPointer = moving;
      if (moving) root.dataset.glassMoving = "";
      else delete root.dataset.glassMoving;
      if (traveling) root.dataset.glassTraveling = "";
      else delete root.dataset.glassTraveling;
    };

    const stopMotion = () => {
      active = false;
      apart = false;
      leaving = false;
      pressed = false;
      finger = -1;
      dragX = null;
      dragY = null;
      downOptionEl = null;
      setMovingFlag(false, false);
    };

    const syncTarget = (slide: boolean) => {
      syncOrientation();
      const next = readSelectedBox();
      if (!next) {
        target = null;
        stopMotion();
        return;
      }
      const prev = target;
      target = next;
      if (!prev || !slide || reducedQuery.matches || byKey) {
        byKey = false;
        place(next);
        if (!pressed) stopMotion();
        engine.wake();
        return;
      }
      apart = false;
      leaving = false;
      bud.x = 1;
      bud.v = 0;
      active = true;
      setMovingFlag(true, !frosted);
      engine.wake();
    };
    syncRef.current = syncTarget;

    const pickOptionAt = (localX: number, localY: number) => {
      const list = readOptions();
      let best: (typeof list)[number] | null = null;
      let bestDist = Number.POSITIVE_INFINITY;
      for (const item of list) {
        const dist = vertical
          ? Math.abs(item.y - localY)
          : Math.abs(item.x - localX);
        if (dist < bestDist) {
          bestDist = dist;
          best = item;
        }
      }
      return best;
    };

    const entry: OverlayGlassEntry = {
      id: engine.allocateId(),
      host: root,
      layer: detectHostStackingLayer(root),
      groupId: null,
      visible: true,
      live: false,
      tracksPointer: false,
      step(dt, reducedMotion) {
        if (!active || !target) return false;
        if (reducedMotion) {
          place(target);
          stopMotion();
          return false;
        }
        const gx = dragX ?? target.x;
        const gy = dragY ?? target.y;
        const moving =
          Math.abs(mx.x - gx) > 0.6 ||
          Math.abs(my.x - gy) > 0.6 ||
          Math.abs(mx.v) > 8 ||
          Math.abs(my.v) > 8;
        const wantPress = pressed || moving ? 1 : 0;
        const wantBud = leaving ? 0 : 1;

        const a = stepSpring(
          mx,
          gx,
          SPRINGS.lensMove.omega,
          SPRINGS.lensMove.zeta,
          dt,
        );
        const b = stepSpring(
          my,
          gy,
          SPRINGS.lensMove.omega,
          SPRINGS.lensMove.zeta,
          dt,
        );
        const c = stepSpring(
          mw,
          target.w,
          SPRINGS.lensSize.omega,
          SPRINGS.lensSize.zeta,
          dt,
        );
        const d = stepSpring(
          mh,
          target.h,
          SPRINGS.lensSize.omega,
          SPRINGS.lensSize.zeta,
          dt,
        );
        const targetR = target.r ?? Math.min(target.w, target.h) / 2;
        const e = stepSpring(
          mr,
          targetR,
          SPRINGS.lensSize.omega,
          SPRINGS.lensSize.zeta,
          dt,
        );
        const f = stepSpring(
          press,
          wantPress,
          SPRINGS.press.omega,
          SPRINGS.press.zeta,
          dt,
        );
        const g = stepSpring(
          bud,
          wantBud,
          SPRINGS.press.omega,
          SPRINGS.press.zeta,
          dt,
        );

        const stillMoving = a || b || c || d || e || f || g;
        if (!stillMoving && !pressed) {
          stopMotion();
          return false;
        }
        setMovingFlag(true, !frosted && press.x > 0.25);
        // 静止按住期间弹簧收敛后停止空转 rAF，由 pointermove / pointerup 按需唤醒。
        return stillMoving;
      },
      describe(viewportW, viewportH) {
        if (!active || !target) return null;
        const scale = clamp(bud.x, 0, 1.15);
        if (scale < 0.05) return null;

        const rootBox = root.getBoundingClientRect();
        if (rootBox.width < 2 || rootBox.height < 2) return null;
        const clipRect = computeVisibleClipRect(root, viewportW, viewportH);
        if (
          clipRect.right <= clipRect.left ||
          clipRect.bottom <= clipRect.top
        ) {
          return null;
        }

        const swellP = clamp(press.x, 0, 1.2);
        const w = mw.x * (1 + TRAVEL_W * swellP) * scale;
        const h = mh.x * (1 + TRAVEL_H * swellP) * scale;
        const hx = Math.max(2, w / 2);
        const hy = Math.max(2, h / 2);
        const r = clamp(
          target.r === null
            ? Math.min(hx, hy)
            : mr.x * (1 + 0.2 * swellP) * scale,
          1,
          Math.min(hx, hy),
        );
        const isDark = isElementDarkScheme(root);

        return {
          shapes: [
            {
              cx: rootBox.left + mx.x,
              cy: rootBox.top + my.x,
              hx,
              hy,
              radii: [r, r, r, r],
            },
          ],
          clipRect,
          smoothK: 0,
          optA: [
            1,
            frosted ? 0 : 1,
            clamp(Math.min(hx, hy) * 0.52, 4, 18),
            lerp(4, 13.5, swellP),
          ],
          optE: [
            frosted ? 0.1 : lerp(0.12, 0.26, swellP),
            frosted ? 1.35 : 1.75,
            frosted ? 0.72 : lerp(0.45, 0.08, swellP),
            0.12,
          ],
          optF: [lerp(0.32, 0.68, swellP), lerp(0.12, 0.28, swellP), 1.4, 0.38],
          optG: [
            lerp(0.15, 0.42, swellP),
            isDark ? 0.42 : 0.28,
            isDark ? 1 : 0,
            0.9,
          ],
          tint: [
            pillRgb[0],
            pillRgb[1],
            pillRgb[2],
            frosted ? 0.38 : lerp(0.42, 0.1, swellP),
          ],
          flash: [
            rootBox.left + mx.x,
            rootBox.top + my.x,
            clamp(swellP * 0.32, 0, 0.35),
          ],
        };
      },
      onLost() {
        stopMotion();
      },
    };

    const onKeyDown = (e: KeyboardEvent) => {
      if (
        e.key === "ArrowLeft" ||
        e.key === "ArrowRight" ||
        e.key === "ArrowUp" ||
        e.key === "ArrowDown" ||
        e.key === "Home" ||
        e.key === "End"
      ) {
        byKey = true;
      }
    };

    const onPointerDown = (e: PointerEvent) => {
      if (e.button !== 0 || finger !== -1 || reducedQuery.matches) return;
      syncOrientation();
      const box = root.getBoundingClientRect();
      const lx = e.clientX - box.left;
      const ly = e.clientY - box.top;
      const current = readSelectedBox();
      if (!current) return;
      target = current;
      finger = e.pointerId;
      pressed = true;
      downOptionEl =
        (e.target instanceof Element
          ? e.target.closest<HTMLElement>('[role="radio"], [role="tab"]')
          : null) ?? null;
      try {
        root.setPointerCapture?.(e.pointerId);
      } catch {
        // 合成事件或不可捕获指针跳过捕获，依靠 window blur / pointerup 兜底清理。
      }
      window.clearTimeout(holdTimer);
      window.clearTimeout(graceTimer);

      const insideSelected =
        Math.abs(lx - current.x) <= current.w / 2 &&
        Math.abs(ly - current.y) <= current.h / 2;

      if (insideSelected) {
        place(current);
        dragX = current.x;
        dragY = current.y;
        apart = false;
        leaving = false;
        bud.x = 1;
        active = true;
        setMovingFlag(true, !frosted);
        engine.wake();
      } else {
        const list = readOptions();
        const over = pickOptionAt(lx, ly);
        holdTimer = window.setTimeout(() => {
          if (!pressed || !over) return;
          apart = true;
          leaving = false;
          place({
            x: over.x,
            y: over.y,
            w: over.w,
            h: over.h,
            r: current.r,
          });
          dragX = over.x;
          dragY = over.y;
          bud.x = 0.25;
          bud.v = 0;
          active = true;
          setMovingFlag(true, !frosted);
          engine.wake();
        }, HOLD_MS);
        void list;
      }
    };

    const onPointerMove = (e: PointerEvent) => {
      if (!pressed || e.pointerId !== finger || !target) return;
      if (!active) return;
      const box = root.getBoundingClientRect();
      const lx = e.clientX - box.left;
      const ly = e.clientY - box.top;
      const clamped = clampGoal(
        vertical ? target.x : lx,
        vertical ? ly : target.y,
        target.w,
        target.h,
      );
      dragX = clamped.x;
      dragY = clamped.y;
      engine.wake();
    };

    const onPointerUp = (e: PointerEvent) => {
      if (e.pointerId !== finger) return;
      try {
        root.releasePointerCapture?.(e.pointerId);
      } catch {
        // 忽略已自动释放的指针捕获。
      }
      const startOption = downOptionEl;
      downOptionEl = null;
      finger = -1;
      pressed = false;
      window.clearTimeout(holdTimer);
      const releaseX = dragX;
      const releaseY = dragY;
      dragX = null;
      dragY = null;

      if (active && releaseX !== null && releaseY !== null) {
        const picked = pickOptionAt(releaseX, releaseY);
        const alreadyActive =
          picked?.el.getAttribute("aria-checked") === "true" ||
          picked?.el.getAttribute("aria-selected") === "true";
        // 仅在拖移到不同选项时触发程序点击；原选项松手交由浏览器原生 click，避免长按松手双触发。
        if (
          picked &&
          picked.el !== startOption &&
          !alreadyActive &&
          e.type !== "pointercancel"
        ) {
          picked.el.click();
        }
        if (apart) {
          graceTimer = window.setTimeout(() => {
            if (apart) {
              leaving = true;
              engine.wake();
            }
          }, GRACE_MS);
        }
      }
      engine.wake();
    };

    const onPointerAbort = () => {
      if (finger === -1 && !pressed) return;
      window.clearTimeout(holdTimer);
      window.clearTimeout(graceTimer);
      stopMotion();
      engine.wake();
    };

    const unbind = bindEventList([
      [root, "keydown", onKeyDown as EventListener, true],
      [root, "pointerdown", onPointerDown as EventListener, { passive: true }],
      [root, "lostpointercapture", onPointerAbort as EventListener],
      [
        window,
        "pointermove",
        onPointerMove as EventListener,
        { passive: true },
      ],
      [window, "pointerup", onPointerUp as EventListener, { passive: true }],
      [
        window,
        "pointercancel",
        onPointerUp as EventListener,
        { passive: true },
      ],
      [window, "blur", onPointerAbort as EventListener],
    ]);

    const io =
      typeof IntersectionObserver !== "undefined"
        ? new IntersectionObserver(([item]) => {
            entry.visible = item.isIntersecting;
            if (entry.visible && active) engine.wake();
          })
        : null;
    io?.observe(root);

    const ro =
      typeof ResizeObserver !== "undefined"
        ? new ResizeObserver(() => syncTarget(false))
        : null;
    ro?.observe(root);

    engine.add(entry);
    syncTarget(false);

    return () => {
      syncRef.current = null;
      window.clearTimeout(holdTimer);
      window.clearTimeout(graceTimer);
      engine.remove(entry);
      io?.disconnect();
      ro?.disconnect();
      unbind();
      root.style.touchAction = "";
      stopMotion();
    };
  }, [disabled, frosted, orientation]);

  const prevValueRef = useRef(value);
  useEffect(() => {
    if (!Object.is(prevValueRef.current, value)) {
      prevValueRef.current = value;
      syncRef.current?.(true);
    }
  }, [value]);

  return (
    <>
      <GlassStyles />
      <span
        ref={anchorRef}
        aria-hidden="true"
        data-glass-lens-anchor=""
        style={{ display: "none" }}
      />
    </>
  );
}

export default GlassLens;
