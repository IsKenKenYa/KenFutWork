"use client";

// Behaviour (role, keyboard, the hidden input a form reads) comes from UI SDK's checkbox.
// Needs @ui-sdk/core and @ui-sdk/react.

import { Checkbox as CheckboxControl } from "@ui-sdk/react/checkbox";
import {
  type ComponentPropsWithoutRef,
  type ReactNode,
  type Ref,
  useId,
  useRef,
  useState,
} from "react";

import { clamp, lerp, SPRINGS, type Spring, stepSpring } from "../overlay-math";
import { roundRect } from "./glass/draw";
import { type GlassTokens, glassTokens } from "./glass/tokens";
import { useUnifiedControlGlass } from "./glass/useUnifiedControlGlass";
import { focusRing, type Theme } from "./shared";

type ForwardedCheckboxControlProps = Omit<
  ComponentPropsWithoutRef<"button">,
  | "children"
  | "className"
  | "color"
  | "defaultChecked"
  | "onChange"
  | "style"
  | "type"
  | "value"
>;

export type CheckboxProps = ForwardedCheckboxControlProps & {
  checked?: boolean;
  defaultChecked?: boolean;
  onChange?: (checked: boolean) => void;
  label?: string;
  description?: string;
  theme?: Theme;
  /** Colour of the box while checked: a hex, rgb() or named colour, not a CSS variable. Defaults to the kit's blue. */
  color?: string;
  shape?: "rounded" | "circle";
  size?: "xs" | "sm" | "md" | "lg";
  disabled?: boolean;
  /** Submits with the form around it under this name while checked. */
  name?: string;
  value?: string;
  required?: boolean;
  /** Lens swell while pressed. */
  swell?: number;
  ref?: Ref<HTMLButtonElement>;
};

const boxSizes = { xs: 14, sm: 16, md: 22, lg: 28 };
// A 100-unit glass cap over a recessed box.
const BOX = 100;
const MARGIN = { x: 40, top: 40, bottom: 120 };
// The cap overhangs the box and bends it at rest too, so the glass always reads as glass.
const CAP = 1.2;
const REST_BEND = 0.55;

/** Shared by Checkbox and RadioGroup: a glass cap over a recessed box whose mark draws beneath it. */
export function useGlassCap({
  box,
  radius,
  on,
  pressed,
  swell,
  color,
  theme,
  drawMark,
  mark,
}: {
  box: number;
  radius: number;
  on: boolean;
  pressed: () => boolean;
  swell: number;
  color?: string;
  theme?: "light" | "dark";
  drawMark: (
    ctx: CanvasRenderingContext2D,
    progress: number,
    cx: number,
    cy: number,
    box: number,
    tokens: GlassTokens,
  ) => void;
  /** The mark of the plain CSS look, shown where there is no WebGL2. */
  mark: ReactNode;
}) {
  const unit = box / BOX;
  const sim = useRef({
    fill: { x: on ? 1 : 0, v: 0 } as Spring,
    press: { x: 0, v: 0 } as Spring,
  });
  const size = {
    width: (BOX + MARGIN.x * 2) * unit,
    height: (BOX + MARGIN.top + MARGIN.bottom) * unit,
  };

  const { canvasRef, failed } = useUnifiedControlGlass(
    {
      ...size,
      unit,
      cursorLight: true,
      theme,
      step(dt, reduced) {
        const s = sim.current;
        if (reduced) {
          s.fill = { x: on ? 1 : 0, v: 0 };
          s.press = { x: pressed() ? 1 : 0, v: 0 };
          return false;
        }
        const a = stepSpring(s.fill, on ? 1 : 0, 18, 1, dt);
        const b = stepSpring(
          s.press,
          pressed() ? 1 : 0,
          SPRINGS.press.omega,
          SPRINGS.press.zeta,
          dt,
        );
        return a || b;
      },
      draw(bg, tokens) {
        const s = sim.current;
        const x = MARGIN.x * unit;
        const y = MARGIN.top * unit;
        const r = (radius / BOX) * box;
        // Recessed box, accent fill, then the mark — all beneath the glass.
        roundRect(bg, x, y, box, box, r);
        bg.fillStyle = tokens.well;
        bg.fill();
        const pFill = clamp(s.fill.x);
        if (pFill > 0) {
          bg.save();
          bg.globalAlpha = pFill;
          roundRect(bg, x, y, box, box, r);
          bg.fillStyle = color ?? tokens.accent;
          bg.fill();
          drawMark(bg, pFill, x + box / 2, y + box / 2, box, tokens);
          bg.restore();
        }
        const k = (BOX * CAP * swell) / 120;
        const p = clamp(s.press.x, -0.12, 1.15);
        const pc = clamp(s.press.x);
        const restHalf = (BOX * CAP) / 2;
        const hx = lerp(restHalf, restHalf * swell, p);
        const hy = lerp(restHalf, restHalf * swell, p);
        return {
          x: MARGIN.x + BOX / 2,
          y: MARGIN.top + BOX / 2,
          hx,
          hy,
          radius: radius * (hy / (BOX / 2)),
          bevel: Math.max(lerp(BOX * CAP * 0.42, 62 * k, pc), 2),
          refract: lerp(37 * k * REST_BEND, 37 * k, pc),
          disp: 0.12,
          frost: 0,
          rim: 0.55,
          caustic: 0.08,
          inner: 0.1,
          topRefl: 0.3,
        };
      },
    },
    [box, radius, on, swell, color, theme],
  );

  const canvas: ReactNode = (
    <>
      <canvas
        ref={canvasRef}
        aria-hidden="true"
        tabIndex={-1}
        className="pointer-events-none absolute"
        style={{
          left: -MARGIN.x * unit,
          top: -MARGIN.top * unit,
          ...size,
          visibility: failed ? "hidden" : undefined,
        }}
      />
      {/* Without WebGL2: the same box and mark in plain CSS. */}
      {failed && (
        <span
          aria-hidden="true"
          className={`pointer-events-none absolute inset-0 border ${on ? "border-transparent" : "border-black/45 dark:border-white/45"}`}
          style={{
            borderRadius: (radius / BOX) * box,
            backgroundColor: on
              ? (color ?? glassTokens.light.accent)
              : undefined,
          }}
        >
          {on && mark}
        </span>
      )}
    </>
  );
  return canvas;
}

export function Checkbox({
  id: ownId,
  checked,
  defaultChecked = false,
  onChange,
  label = "Remember this device",
  description,
  theme,
  color,
  shape = "rounded",
  size = "md",
  disabled = false,
  name,
  value,
  required,
  swell = 1.18,
  tabIndex,
  ref,
  onPointerDown: userOnPointerDown,
  onPointerUp: userOnPointerUp,
  onPointerLeave: userOnPointerLeave,
  onPointerCancel: userOnPointerCancel,
  ...controlRest
}: CheckboxProps) {
  const generatedId = useId();
  const id = ownId ?? generatedId;
  const isControlled = checked !== undefined;
  const [uncontrolledOn, setUncontrolledOn] = useState(defaultChecked);
  const on = isControlled ? checked : uncontrolledOn;
  const setOn = (next: boolean) => {
    if (!isControlled) {
      setUncontrolledOn(next);
    }
    onChange?.(next);
  };
  const box = boxSizes[size];
  const pressedRef = useRef(false);
  const canvas = useGlassCap({
    box,
    radius: shape === "circle" ? BOX / 2 : 30,
    on,
    pressed: () => pressedRef.current,
    swell,
    color,
    theme,
    drawMark(ctx, progress, cx, cy, b) {
      if (progress <= 0.02) return;
      // The check stroke draws itself in as the fill arrives.
      const pts = [
        [-0.27, 0.02],
        [-0.08, 0.2],
        [0.29, -0.2],
      ].map(([px, py]) => [cx + px * b, cy + py * b]);
      const l1 = Math.hypot(pts[1][0] - pts[0][0], pts[1][1] - pts[0][1]);
      const l2 = Math.hypot(pts[2][0] - pts[1][0], pts[2][1] - pts[1][1]);
      ctx.save();
      ctx.strokeStyle = "#ffffff";
      ctx.lineWidth = b * 0.13;
      ctx.lineCap = "round";
      ctx.lineJoin = "round";
      ctx.setLineDash([l1 + l2, l1 + l2]);
      ctx.lineDashOffset = (l1 + l2) * (1 - progress);
      ctx.beginPath();
      ctx.moveTo(pts[0][0], pts[0][1]);
      ctx.lineTo(pts[1][0], pts[1][1]);
      ctx.lineTo(pts[2][0], pts[2][1]);
      ctx.stroke();
      ctx.restore();
    },
    mark: (
      <svg
        viewBox="0 0 100 100"
        fill="none"
        stroke="#ffffff"
        strokeWidth="13"
        strokeLinecap="round"
        strokeLinejoin="round"
        className="absolute -inset-px"
      >
        <path d="M23 52 42 70 79 30" />
      </svg>
    ),
  });

  const control = (
    <CheckboxControl
      {...controlRest}
      ref={ref}
      id={id}
      data-slot="checkbox"
      data-state={on ? "checked" : "unchecked"}
      checked={on}
      onCheckedChange={(next) => setOn(next === true)}
      disabled={disabled}
      name={name}
      value={value}
      required={required}
      render={
        tabIndex !== undefined
          ? (renderProps) => (
              <button {...renderProps} ref={ref} tabIndex={tabIndex} />
            )
          : undefined
      }
      onPointerDown={(e) => {
        userOnPointerDown?.(e);
        pressedRef.current = true;
      }}
      onPointerUp={(e) => {
        userOnPointerUp?.(e);
        pressedRef.current = false;
      }}
      onPointerLeave={(e) => {
        userOnPointerLeave?.(e);
        pressedRef.current = false;
      }}
      onPointerCancel={(e) => {
        userOnPointerCancel?.(e);
        pressedRef.current = false;
      }}
      onBlur={(e) => {
        controlRest.onBlur?.(e);
        pressedRef.current = false;
      }}
      className={`relative shrink-0 cursor-pointer disabled:cursor-not-allowed disabled:opacity-40 ${focusRing}`}
      style={{
        width: box,
        height: box,
        borderRadius: shape === "circle" ? box / 2 : box * 0.3,
      }}
    >
      {canvas}
    </CheckboxControl>
  );

  if (!label) {
    return (
      <span data-theme={theme} className="inline-flex items-center">
        {control}
      </span>
    );
  }

  return (
    <div data-theme={theme} className="inline-flex items-start gap-3">
      {control}
      <label
        htmlFor={id}
        className="relative flex cursor-pointer flex-col justify-center select-none"
        style={{ minHeight: box }}
      >
        <span className="text-[13px] leading-5 font-medium text-neutral-900 dark:text-white">
          {label}
        </span>
        {description && (
          <span className="text-[12px] text-neutral-500">{description}</span>
        )}
      </label>
    </div>
  );
}

export default Checkbox;
