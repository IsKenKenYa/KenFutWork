"use client";

import { useEffect, useRef } from "react";
import {
  faceOf,
  type GlassLook,
  type GlassSurface,
  labelsOn,
  useGlassSurface,
} from "./glass-surface";
import {
  computeVisibleClipRect,
  detectHostMergeGroup,
  detectHostStackingLayer,
  getOverlayGlassEngine,
  type OverlayGlassEntry,
  type OverlayGlassShape,
  readElementCornerRadii,
} from "./overlay-engine";
import {
  bindEventList,
  clamp,
  isElementDarkScheme,
  PULL,
  parseCssColorToRgba,
  type Rgb,
  SPRINGS,
  type Spring,
  stepSpring,
} from "./overlay-math";

export type GlassMaterial = "clear" | "tinted";
export type GlassDroplet = "none" | "apart" | "merged";

export type GlassOptics = {
  tintColor?: string;
  borderColor?: string;
  borderAlpha?: number;
  borderWidth?: number;
  outlineColor?: string;
  outlineAlpha?: number;
  outlineWidth?: number;
  frostMix?: number;
  frostEdge?: number;
  saturation?: number;
  clearBlur?: number;
  clearBlurEdge?: number;
  refraction?: number;
  bendMode?: "edge" | "radial" | "bezel";
  bendDepth?: number;
  bendCurve?: number;
  dispersion?: number;
  magnify?: number;
  zoom?: number;
  frame?: boolean;
  rimShine?: number;
  light?: number;
  rim?: number;
  rimWidth?: number;
  bevel?: number;
  fresnel?: number;
  inner?: number;
  reflection?: number;
  caustic?: number;
  mirror?: number;
  pointerLight?: boolean;
  cursorLight?: boolean;
  shadow?: number;
  shadowSoftness?: number;
  shadowOffset?: number;
  shadowFlush?: boolean;
  dark?: {
    tint?: number;
    tintColor?: string;
    borderColor?: string;
    borderAlpha?: number;
    outlineColor?: string;
    outlineAlpha?: number;
  };
};

export type GlassLayerProps = {
  surface?: GlassSurface | "clear";
  look?: GlassLook;
  darkSurface?: GlassSurface;
  floating?: boolean;
  material?: GlassMaterial;
  droplet?: GlassDroplet;
  tint?: number;
  blur?: number;
  backdrop?: string;
  live?: boolean;
  slack?: number | { x?: number; y?: number; fixedWidth?: boolean };
  except?: string;
  trigger?: string;
  disabled?: boolean;
  swell?: boolean;
  flash?: number;
  pulse?: unknown;
  pulseHold?: number;
  pull?: boolean;
  restHeight?: number;
  optics?: GlassOptics;
};

const PRESS_SCALE = 1.045;
const HOVER_SCALE = 1.022;
const MAX_GROW_PX = 5;

const lightOf = new WeakMap<Element, () => void>();
export const lightGlass = (host: Element) => lightOf.get(host)?.();

const stretchOf = new WeakMap<
  Element,
  (sx: number, sy: number, most: number) => void
>();
export const stretchGlass = (
  host: Element,
  sx: number,
  sy: number,
  most: number,
) => stretchOf.get(host)?.(sx, sy, most);

/**
 * 液态玻璃公共样式表：
 * - 单屏 WebGL2 Overlay 宿主（data-glass-ready="overlay"）保留浏览器原生 120Hz 硬件 backdrop-filter
 *   以实时模糊动态聊天流、画布、终端与 iframe，同时隐藏冗余外边框让 WebGL2 G² 曲面折射与菲涅尔环主导边缘质感；
 * - 兼容实验室旧弹窗（data-glass-ready=""）原有透底语义。
 */
export const GLASS_CSS = `@layer components{:where([data-glass-host]){position:relative;isolation:isolate}}[data-glass-host],[data-glass-anchor]{-webkit-tap-highlight-color:transparent}[data-glass-host][data-glass-ready=""]{background:transparent!important;border-color:transparent!important;box-shadow:none!important;-webkit-backdrop-filter:none!important;backdrop-filter:none!important}[data-glass-host][data-glass-ready="overlay"]{border-color:transparent!important}[data-glass-host][data-glass-ready="overlay"][data-glass-surface="hybrid"],[data-glass-host][data-glass-ready="overlay"][data-glass-surface="frosted"]{-webkit-backdrop-filter:saturate(185%) blur(14px);backdrop-filter:saturate(185%) blur(14px)}[data-glass-host][data-glass-ready="overlay"][data-glass-surface="liquid"]{-webkit-backdrop-filter:saturate(165%) blur(6px);backdrop-filter:saturate(165%) blur(6px)}[data-glass-host]:focus-visible{outline:2px solid #3291FF;outline-offset:2px}`;

export function GlassStyles() {
  return (
    <style href="liquid-glass-styles" precedence="default">
      {GLASS_CSS}
    </style>
  );
}

export function GlassLayer({
  surface: ownSurface,
  look,
  darkSurface,
  floating = false,
  material = "clear",
  droplet = "none",
  tint,
  blur,
  live = false,
  trigger,
  disabled = false,
  swell = true,
  flash = 0,
  pulse,
  pulseHold = 0.16,
  pull = true,
  optics,
}: GlassLayerProps) {
  const inherited = useGlassSurface(
    ownSurface === "clear" ? undefined : ownSurface,
    "liquid",
  );
  const resolvedSurface: GlassSurface | "clear" =
    ownSurface === "clear" ? "clear" : inherited;

  const anchorRef = useRef<HTMLSpanElement>(null);
  const latestProps = {
    resolvedSurface,
    look,
    darkSurface,
    floating,
    material,
    droplet,
    tint,
    blur,
    live,
    swell,
    flash,
    pulseHold,
    pull,
    optics,
  };
  const propsRef = useRef(latestProps);
  propsRef.current = latestProps;

  const wakeRef = useRef<(() => void) | null>(null);
  const pulseTriggerRef = useRef<(() => void) | null>(null);
  const prevPulseRef = useRef(pulse);

  useEffect(() => {
    if (!Object.is(prevPulseRef.current, pulse)) {
      prevPulseRef.current = pulse;
      pulseTriggerRef.current?.();
    }
  }, [pulse]);

  useEffect(() => {
    wakeRef.current?.();
  });

  useEffect(() => {
    const anchor = anchorRef.current;
    const host = anchor?.parentElement;
    if (!anchor || !host || disabled) return;

    const engine = getOverlayGlassEngine();
    if (!engine) return;

    let hovered = false;
    let pressed = false;
    let activePointerId = -1;
    let downClientX = 0;
    let downClientY = 0;
    let pullTargetX = 0;
    let pullTargetY = 0;
    let externalStretchX = 1;
    let externalStretchY = 1;

    const hoverX: Spring = { x: 0, v: 0 };
    const hoverY: Spring = { x: 0, v: 0 };
    const pressSpring: Spring = { x: 0, v: 0 };
    const pullX: Spring = { x: 0, v: 0 };
    const pullY: Spring = { x: 0, v: 0 };
    const flashSpring: Spring = { x: 0, v: 0 };
    let flashX = 0;
    let flashY = 0;
    let pulseTimer: number | null = null;
    let pulsing = false;
    let forcedTone: "light" | "dark" | null = null;

    const entry: OverlayGlassEntry = {
      id: engine.allocateId(),
      host,
      layer: detectHostStackingLayer(host),
      groupId: detectHostMergeGroup(host),
      visible: true,
      live: Boolean(propsRef.current.live),
      tracksPointer: propsRef.current.optics?.cursorLight !== false,
      step(dt, reducedMotion) {
        const cfg = propsRef.current;
        entry.live = Boolean(cfg.live);
        entry.tracksPointer = cfg.optics?.cursorLight !== false;
        const activePress = pressed || pulsing;
        const activeHover = hovered || pulsing;

        if (reducedMotion) {
          hoverX.x = hoverY.x = 0;
          hoverX.v = hoverY.v = 0;
          pressSpring.x = activePress ? 1 : 0;
          pressSpring.v = 0;
          pullX.x = pullY.x = 0;
          pullX.v = pullY.v = 0;
          flashSpring.x = Math.max(0, flashSpring.x - dt * 5);
          flashSpring.v = 0;
          return flashSpring.x > 0.005;
        }

        const wantHover = cfg.swell && activeHover ? 1 : 0;
        const wantPress = cfg.swell && activePress ? 1 : 0;
        const a = stepSpring(
          hoverX,
          wantHover,
          SPRINGS.hoverX.omega,
          SPRINGS.hoverX.zeta,
          dt,
        );
        const b = stepSpring(
          hoverY,
          wantHover,
          SPRINGS.hoverY.omega,
          SPRINGS.hoverY.zeta,
          dt,
        );
        const c = stepSpring(
          pressSpring,
          wantPress,
          SPRINGS.press.omega,
          SPRINGS.press.zeta,
          dt,
        );
        const d = stepSpring(
          pullX,
          cfg.swell && cfg.pull ? pullTargetX : 0,
          SPRINGS.pull.omega,
          SPRINGS.pull.zeta,
          dt,
        );
        const e = stepSpring(
          pullY,
          cfg.swell && cfg.pull ? pullTargetY : 0,
          SPRINGS.pull.omega,
          SPRINGS.pull.zeta,
          dt,
        );
        let f = false;
        if (flashSpring.x > 0.004 || Math.abs(flashSpring.v) > 0.005) {
          f = stepSpring(flashSpring, 0, 9.5, 1, dt);
        } else {
          flashSpring.x = 0;
          flashSpring.v = 0;
        }

        // 将轻微凝胶回弹与拖拽位移同步给宿主（仅在非零时写入，避免静止状态下污染 transform）
        const activeMotion =
          Math.abs(pullX.x) > 0.08 ||
          Math.abs(pullY.x) > 0.08 ||
          Math.abs(pressSpring.x) > 0.004 ||
          Math.abs(hoverX.x) > 0.004;
        if (cfg.swell && activeMotion) {
          const sx =
            1 +
            clamp(hoverX.x * (HOVER_SCALE - 1), -0.02, 0.06) +
            clamp(pressSpring.x * (PRESS_SCALE - 1), -0.02, 0.08) +
            Math.abs(pullX.x) * (PULL.stretch / PULL.reach);
          const sy =
            1 +
            clamp(hoverY.x * (HOVER_SCALE - 1), -0.02, 0.06) +
            clamp(pressSpring.x * (PRESS_SCALE - 1), -0.02, 0.08) +
            Math.abs(pullY.x) * (PULL.stretch / PULL.reach);
          host.style.translate =
            Math.abs(pullX.x) > 0.08 || Math.abs(pullY.x) > 0.08
              ? `${pullX.x.toFixed(2)}px ${pullY.x.toFixed(2)}px`
              : "";
          host.style.scale = `${sx.toFixed(4)} ${sy.toFixed(4)}`;
          if (pulsing) {
            host.style.setProperty(
              "--glass-bend",
              `${sx.toFixed(3)} ${sy.toFixed(3)}`,
            );
          }
        } else if (host.style.translate || host.style.scale) {
          host.style.translate = "";
          host.style.scale = "";
          host.style.removeProperty("--glass-bend");
        }

        return a || b || c || d || e || f;
      },
      describe(viewportW, viewportH) {
        const cfg = propsRef.current;
        const box = host.getBoundingClientRect();
        if (box.width < 2 || box.height < 2) return null;

        const clipRect = computeVisibleClipRect(host, viewportW, viewportH);
        if (
          clipRect.right <= clipRect.left ||
          clipRect.bottom <= clipRect.top
        ) {
          return null;
        }
        const hostStyle = getComputedStyle(host);

        const isDarkDoc = isElementDarkScheme(host);
        const activeSurface =
          isDarkDoc && cfg.darkSurface ? cfg.darkSurface : cfg.resolvedSurface;
        const radii = readElementCornerRadii(hostStyle, box.width, box.height);
        const growX = cfg.swell
          ? Math.min(
              MAX_GROW_PX,
              box.width * 0.015 * Math.max(0, pressSpring.x),
            )
          : 0;
        const growY = cfg.swell
          ? Math.min(
              MAX_GROW_PX,
              box.height * 0.02 * Math.max(0, pressSpring.x),
            )
          : 0;

        const shapes: OverlayGlassShape[] = [
          {
            cx: box.left + box.width / 2,
            cy: box.top + box.height / 2,
            hx: (box.width / 2 + growX) * externalStretchX,
            hy: (box.height / 2 + growY) * externalStretchY,
            radii,
          },
        ];

        // 若存在 [data-glass-drop] 子液滴元素且处于 apart/merged，将其纳入同次 SDF 平滑并集。
        let smoothK = 0;
        if (cfg.droplet !== "none") {
          const drops = host.querySelectorAll<HTMLElement>("[data-glass-drop]");
          for (const dropEl of drops) {
            const db = dropEl.getBoundingClientRect();
            if (db.width < 2 || db.height < 2) continue;
            shapes.push({
              cx: db.left + db.width / 2,
              cy: db.top + db.height / 2,
              hx: db.width / 2,
              hy: db.height / 2,
              radii: readElementCornerRadii(
                getComputedStyle(dropEl),
                db.width,
                db.height,
              ),
            });
          }
          if (shapes.length > 1) {
            smoothK = cfg.droplet === "merged" ? 20 : 12;
          }
        }

        const isClearBare = activeSurface === "clear";
        const isLiquid = activeSurface === "liquid";
        const faceSurface = isLiquid ? "hybrid" : activeSurface;
        const face = faceOf(
          faceSurface,
          box.width,
          box.height,
          isDarkDoc,
          cfg.floating,
          cfg.look?.amount ?? 0.5,
        );

        const opt = cfg.optics;
        const darkOpt = isDarkDoc ? opt?.dark : undefined;
        const customTintColor =
          darkOpt?.tintColor ?? opt?.tintColor ?? cfg.look?.color;
        let tintRgb: Rgb = isDarkDoc ? [0.1, 0.13, 0.18] : [0.97, 0.98, 1.0];
        let tintAlpha = isClearBare ? 0.05 : isLiquid ? 0.14 : 0.18;

        if (cfg.material === "tinted") {
          const parsedBg = parseCssColorToRgba(hostStyle.backgroundColor, [
            tintRgb[0],
            tintRgb[1],
            tintRgb[2],
            0.45,
          ]);
          tintRgb = [parsedBg[0], parsedBg[1], parsedBg[2]];
          tintAlpha = clamp(parsedBg[3] * 0.45, 0.12, 0.52);
        } else if (customTintColor) {
          const parsed = parseCssColorToRgba(customTintColor);
          tintRgb = [parsed[0], parsed[1], parsed[2]];
          tintAlpha = clamp(parsed[3] * 0.35, 0.06, 0.42);
        } else if (typeof cfg.tint === "number") {
          tintAlpha = clamp(cfg.tint * 0.28, 0.04, 0.38);
        }

        const shorter = Math.min(box.width, box.height);
        const bevel = clamp(
          (opt?.bevel ?? 1) * face.bezel,
          4,
          Math.min(22, shorter * 0.42),
        );
        const refract =
          (opt?.refraction ?? 1) *
          (isClearBare ? 12 : isLiquid ? 10 : 7.5) *
          clamp(shorter / 42, 0.55, 1.35);
        const dispersion =
          opt?.dispersion ??
          face.split ??
          (isClearBare ? 0.22 : isLiquid ? 0.18 : 0.14);
        const follow =
          opt?.cursorLight === false
            ? 0
            : (face.follow ??
              (isLiquid || activeSurface === "hybrid" ? 0.85 : 0.35));

        // labelsOn 返回文字极性（深底返回 "light"），data-glass-tone 表示底面极性（深底为 "dark"），需取反映射；
        // 无强制色板时置 null，交由引擎 16×16 亮度采样与滞回区间决定。
        const forcedLabel = customTintColor
          ? labelsOn(tintRgb, parseCssColorToRgba(customTintColor)[3])
          : null;
        forcedTone =
          forcedLabel === "light"
            ? "dark"
            : forcedLabel === "dark"
              ? "light"
              : null;

        const lightMul = opt?.light ?? 1;
        return {
          shapes,
          clipRect,
          smoothK,
          optA: [0, isClearBare ? 2 : isLiquid ? 1 : 0, bevel, refract],
          optE: [
            dispersion,
            opt?.saturation ?? face.saturation,
            isClearBare
              ? 0.08
              : isLiquid
                ? clamp((cfg.blur ?? 2) / 14, 0.15, 0.55)
                : clamp((cfg.blur ?? 10) / 14, 0.55, 0.92),
            isClearBare ? 0.04 : isLiquid ? 0.08 : 0.07,
          ],
          optF: [
            (opt?.rim ?? 1) * lightMul * face.shine * (isDarkDoc ? 1.12 : 1),
            (opt?.reflection ?? 1) * lightMul * face.sheen,
            clamp((opt?.rimWidth ?? 1) * 1.35, 0.8, 2.8),
            opt?.inner ?? (isDarkDoc ? 0.55 : 0.35),
          ],
          optG: [
            (opt?.caustic ?? 1) * lightMul * (isClearBare ? 0.45 : 0.28),
            opt?.outlineAlpha !== undefined
              ? opt.outlineAlpha
              : isDarkDoc
                ? Math.max(0.32, face.hairline)
                : Math.max(0.24, face.hairline),
            isDarkDoc ? 1 : 0,
            follow,
          ],
          tint: [tintRgb[0], tintRgb[1], tintRgb[2], tintAlpha],
          flash: [flashX, flashY, flashSpring.x],
        };
      },
      onReady(tone) {
        if (host.dataset.glassReady !== "overlay") {
          host.dataset.glassReady = "overlay";
        }
        const surfaceTag = propsRef.current.resolvedSurface;
        if (host.dataset.glassSurface !== surfaceTag) {
          host.dataset.glassSurface = surfaceTag;
        }
        if (propsRef.current.material === "clear") {
          const nextTone = forcedTone ?? tone;
          if (host.dataset.glassTone !== nextTone) {
            host.dataset.glassTone = nextTone;
          }
        }
      },
      onLost() {
        delete host.dataset.glassReady;
        delete host.dataset.glassSurface;
      },
    };

    const wake = () => engine.wake();
    wakeRef.current = wake;

    const triggerFlash = (clientX?: number, clientY?: number, strength = 1) => {
      if (propsRef.current.optics?.pointerLight === false) return;
      const box = host.getBoundingClientRect();
      flashX = clientX ?? box.left + box.width / 2;
      flashY = clientY ?? box.top + box.height / 2;
      flashSpring.x = Math.max(flashSpring.x, clamp(strength, 0.2, 1));
      flashSpring.v = 0;
      wake();
    };

    lightOf.set(host, () => triggerFlash(undefined, undefined, 0.85));
    stretchOf.set(host, (sx, sy) => {
      externalStretchX = sx;
      externalStretchY = sy;
      wake();
    });

    pulseTriggerRef.current = () => {
      pulsing = true;
      triggerFlash(undefined, undefined, 0.9);
      if (pulseTimer !== null) window.clearTimeout(pulseTimer);
      pulseTimer = window.setTimeout(
        () => {
          pulsing = false;
          pulseTimer = null;
          wake();
        },
        Math.max(60, propsRef.current.pulseHold * 1000),
      );
    };

    const target: HTMLElement =
      (trigger ? host.closest<HTMLElement>(trigger) : null) ?? host;

    const onPointerDown = (e: PointerEvent) => {
      if (e.button !== 0 && e.pointerType === "mouse") return;
      pressed = true;
      activePointerId = e.pointerId;
      downClientX = e.clientX;
      downClientY = e.clientY;
      const flashStrength = propsRef.current.swell
        ? 0.9
        : Math.max(0, propsRef.current.flash);
      if (flashStrength > 0.01) {
        triggerFlash(e.clientX, e.clientY, flashStrength);
      }
      wake();
    };

    const onPointerMove = (e: PointerEvent) => {
      if (!pressed || e.pointerId !== activePointerId) return;
      if (!propsRef.current.swell || !propsRef.current.pull) return;
      pullTargetX = PULL.rubber(e.clientX - downClientX, PULL.reach);
      pullTargetY = PULL.rubber(e.clientY - downClientY, PULL.reach);
      wake();
    };

    const onPointerUp = (e: PointerEvent) => {
      if (activePointerId !== -1 && e.pointerId !== activePointerId) return;
      pressed = false;
      activePointerId = -1;
      pullTargetX = 0;
      pullTargetY = 0;
      wake();
    };

    const onPointerEnter = (e: PointerEvent) => {
      if (e.pointerType === "mouse") {
        hovered = true;
        wake();
      }
    };

    const onPointerLeave = () => {
      hovered = false;
      if (!pressed) {
        pullTargetX = 0;
        pullTargetY = 0;
      }
      wake();
    };

    const onWindowBlur = () => {
      if (!pressed && !hovered) return;
      pressed = false;
      hovered = false;
      activePointerId = -1;
      pullTargetX = 0;
      pullTargetY = 0;
      wake();
    };

    const trackCssMotion = () => {
      let elapsed = 0;
      engine.drive((dt) => {
        elapsed += dt;
        engine.wake();
        return elapsed < 0.24 && host.isConnected;
      });
    };

    const unbind = bindEventList([
      [
        target,
        "pointerdown",
        onPointerDown as EventListener,
        { passive: true },
      ],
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
      [window, "blur", onWindowBlur as EventListener],
      [
        target,
        "pointerenter",
        onPointerEnter as EventListener,
        { passive: true },
      ],
      [
        target,
        "pointerleave",
        onPointerLeave as EventListener,
        { passive: true },
      ],
      [host, "glass-measure", wake as EventListener],
      [host, "animationstart", trackCssMotion as EventListener],
      [host, "transitionrun", trackCssMotion as EventListener],
    ]);

    const io =
      typeof IntersectionObserver !== "undefined"
        ? new IntersectionObserver(([item]) => {
            entry.visible = item.isIntersecting;
            wake();
          })
        : null;
    io?.observe(host);

    const ro =
      typeof ResizeObserver !== "undefined" ? new ResizeObserver(wake) : null;
    ro?.observe(host);

    engine.add(entry);
    if (entry.layer === 1) {
      trackCssMotion();
    }

    return () => {
      wakeRef.current = null;
      pulseTriggerRef.current = null;
      if (pulseTimer !== null) window.clearTimeout(pulseTimer);
      engine.remove(entry);
      lightOf.delete(host);
      stretchOf.delete(host);
      io?.disconnect();
      ro?.disconnect();
      unbind();
      host.style.translate = "";
      host.style.scale = "";
      host.style.removeProperty("--glass-bend");
      delete host.dataset.glassReady;
      delete host.dataset.glassSurface;
      delete host.dataset.glassTone;
    };
  }, [disabled, trigger]);

  return (
    <>
      <GlassStyles />
      <span
        ref={anchorRef}
        aria-hidden="true"
        data-glass-anchor=""
        style={{ display: "none" }}
      />
    </>
  );
}

export default GlassLayer;
