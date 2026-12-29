"use client";

// 基于 bilalgursen/liquid-glass 4.0.7 的 Switch、Checkbox、RangeSlider 绘制部分（MIT）。
import { useLayoutEffect, useRef, useState } from "react";
import { drawTrack, roundRect, scaleOptics } from "./glass/draw.js";
import {
  PRESS,
  pressedLens,
  saturate,
  sliderOptics,
  stepSpring,
} from "./glass/physics.js";
import type { Box, GlassViewSpec } from "./glass/runtime.js";
import { useGlassCanvas } from "./glass/useGlassCanvas.js";

function isChecked(state: string | null) {
  return state === "true" || state === "mixed" ? 1 : 0;
}

function useLens(kind: "switch" | "checkbox" | "slider", progress = 0) {
  const [checked, setChecked] = useState<string | null>(null);
  const ref = useRef<HTMLCanvasElement>(null);
  const target = kind === "slider" ? saturate(progress) : isChecked(checked);
  const sim = useRef({ pos: { x: target, v: 0 }, press: { x: 0, v: 0 } });

  // Radix 会把受控、非受控和表单重置后的状态写到同一个 aria-checked 属性。
  useLayoutEffect(() => {
    if (kind === "slider") return;
    const host = ref.current?.parentElement;
    if (!host) return;
    // 首次显示使用实际位置，避免重放选中动画和重复上传轨道纹理。
    sim.current.pos.x = isChecked(host.getAttribute("aria-checked"));
    const update = () => setChecked(host.getAttribute("aria-checked"));
    const observer = new MutationObserver(update);
    observer.observe(host, {
      attributes: true,
      attributeFilter: ["aria-checked"],
    });
    update();
    return () => observer.disconnect();
  }, [kind]);

  const step: GlassViewSpec["step"] = (dt, reduced) => {
    const { pos, press } = sim.current;
    const moving =
      !reduced && kind === "switch" && Math.abs(pos.x - target) > 0.08;
    const pressed =
      moving || ref.current?.parentElement?.matches(":active") ? 1 : 0;
    if (reduced) {
      pos.x = target;
      press.x = pressed;
      pos.v = press.v = 0;
      return false;
    }
    const travel = stepSpring(
      pos,
      target,
      kind === "switch" ? 15 : 18,
      kind === "switch" ? 0.7 : 1,
      dt,
    );
    const swell = stepSpring(press, pressed, PRESS.omega, PRESS.zeta, dt);
    return travel || swell;
  };
  return { sim, step, ref, mixed: checked === "mixed" };
}

const track = { w: 137, h: 60 };
const knob = { w: 81, h: 51 };
const pad = (track.h - knob.h) / 2;
const travel = track.w - knob.w - pad * 2;
const knobScale = 1.55;
const knobOptics = {
  ...scaleOptics(sliderOptics, (knob.h * knobScale) / 120),
  refraction: 26,
  cornerRadius: 999,
};
const white = { frostCenter: "#ffffff", frostEdge: "#e9ebef" };

export function GlassSwitch() {
  const lens = useLens("switch");
  const unit = 18 / track.h;
  const margin = { x: 60, top: 50, bottom: 130 };
  const width = track.w + margin.x * 2;
  const height = track.h + margin.top + margin.bottom;
  const canvas = useGlassCanvas(lens.ref, {
    width: width * unit,
    height: height * unit,
    unit,
    cursorLight: true,
    step: lens.step,
    draw(tokens, paint) {
      const { pos, press } = lens.sim.current;
      const y = margin.top + track.h / 2;
      paint(drawTrack, {
        x: margin.x * unit,
        y: y * unit,
        length: track.w * unit,
        height: track.h * unit,
        fillEnd: (margin.x + track.w) * unit,
        track: tokens.track,
        accent: tokens.accent,
        fillOpacity: saturate(pos.x),
      });
      return {
        ...pressedLens(
          press.x,
          knob,
          { w: knob.w * knobScale, h: knob.h * knobScale },
          1,
          knobOptics,
        ),
        x: margin.x + pad + knob.w / 2 + pos.x * travel,
        y,
        stretchX: 1,
        stretchY: 1,
        shiftX: 0,
        ...white,
      };
    },
  });
  return (
    <canvas
      {...canvas}
      style={{
        left: `-${(margin.x / track.w) * 100}%`,
        top: `-${(margin.top / track.h) * 100}%`,
        width: `${(width / track.w) * 100}%`,
        height: `${(height / track.h) * 100}%`,
      }}
    />
  );
}

function drawBox(
  ctx: CanvasRenderingContext2D,
  {
    fill,
    track,
    accent,
    mixed,
  }: {
    fill: number;
    track: string;
    accent: string;
    mixed: boolean;
  },
): Box {
  const size = 16;
  const edge = size * 0.4;
  roundRect(ctx, edge, edge, size, size, size * 0.24);
  ctx.fillStyle = track;
  ctx.fill();
  if (fill > 0) {
    ctx.save();
    ctx.globalAlpha = fill;
    ctx.fillStyle = accent;
    ctx.fill();
    ctx.translate(edge + size / 2, edge + size / 2);
    ctx.scale(size, size);
    ctx.strokeStyle = "#fff";
    ctx.lineWidth = 0.13;
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    ctx.beginPath();
    ctx.moveTo(-0.27, mixed ? 0 : 0.02);
    if (!mixed) ctx.lineTo(-0.08, 0.2);
    ctx.lineTo(0.29, mixed ? 0 : -0.2);
    ctx.stroke();
    ctx.restore();
  }
  return [edge, edge, edge + size, edge + size];
}

const cap = { w: 120, h: 120 };
const raised = { w: 144, h: 144 };
const capOptics = scaleOptics(sliderOptics, raised.h / 120);

export function GlassCheckbox() {
  const lens = useLens("checkbox");
  const unit = 16 / 100;
  const canvas = useGlassCanvas(lens.ref, {
    width: 180 * unit,
    height: 260 * unit,
    unit,
    cursorLight: true,
    step: lens.step,
    draw(tokens, paint) {
      const { pos, press } = lens.sim.current;
      paint(drawBox, {
        track: tokens.well,
        accent: tokens.accent,
        fill: saturate(pos.x),
        mixed: lens.mixed,
      });
      const box = pressedLens(press.x, cap, raised, 0, {
        ...capOptics,
        restRefraction: capOptics.refraction * 0.55,
        cornerRadius: (24 * raised.h) / 100,
      });
      return {
        ...box,
        radius: 24 * (box.hy / 50),
        x: 90,
        y: 90,
        stretchX: 1,
        stretchY: 1,
        shiftX: 0,
      };
    },
  });
  return (
    <canvas
      {...canvas}
      style={{ left: "-40%", top: "-40%", width: "180%", height: "260%" }}
    />
  );
}

export function GlassSlider({ progress }: { progress: number }) {
  const lens = useLens("slider", progress);
  const [width, setWidth] = useState(0);
  const unit = 6 / 32;
  const length = width / unit;
  const canvas = useGlassCanvas(lens.ref, {
    width: width + 160 * unit,
    height: 300 * unit,
    unit,
    cursorLight: true,
    step: lens.step,
    draw(tokens, paint) {
      const { pos, press } = lens.sim.current;
      paint(drawTrack, {
        x: 80 * unit,
        y: 80 * unit,
        length: width,
        height: 32 * unit,
        fillEnd: (80 + pos.x * length) * unit,
        track: tokens.track,
        accent: tokens.accent,
      });
      const thumb = pressedLens(
        press.x,
        { w: 132, h: 68 },
        { w: 245, h: 120 },
        1,
      );
      const inset = Math.min(
        length / 2,
        thumb.hx * (1 - 0.44 * saturate(press.x)),
      );
      const x = Math.min(length - inset, Math.max(inset, pos.x * length));
      return {
        ...thumb,
        x: 80 + x,
        y: 80,
        stretchX: 1,
        stretchY: 1,
        shiftX: 0,
        ...white,
      };
    },
  });
  useLayoutEffect(() => {
    const element = lens.ref.current?.parentElement;
    if (!element) return;
    const observer = new ResizeObserver(([entry]) =>
      setWidth(entry.contentRect.width),
    );
    observer.observe(element);
    return () => observer.disconnect();
  }, [lens.ref]);
  return (
    <canvas
      {...canvas}
      style={{
        left: -80 * unit,
        top: `calc(50% - ${80 * unit}px)`,
        width: width + 160 * unit,
        height: 300 * unit,
      }}
    />
  );
}
