"use client";

// Behaviour (role, keyboard, the hidden input a form reads) comes from UI SDK's switch.
// Needs @ui-sdk/core and @ui-sdk/react.

import { Switch as SwitchControl } from "@ui-sdk/react/switch";
import {
  type ComponentPropsWithoutRef,
  type PointerEvent,
  useId,
  useRef,
  useState,
} from "react";

import { clamp, lerp, SPRINGS, type Spring, stepSpring } from "../overlay-math";
import { drawTrack } from "./glass/draw";
import { glassTokens } from "./glass/tokens";
import { useUnifiedControlGlass } from "./glass/useUnifiedControlGlass";
import { focusRing, type Theme } from "./shared";

type ForwardedSwitchControlProps = Omit<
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

export type SwitchProps = ForwardedSwitchControlProps & {
  checked?: boolean;
  defaultChecked?: boolean;
  onChange?: (checked: boolean) => void;
  label?: string;
  description?: string;
  theme?: Theme;
  /** Colour of the track while on: a hex, rgb() or named colour, not a CSS variable. Defaults to the kit's blue. */
  color?: string;
  size?: "sm" | "md" | "lg";
  labelSide?: "left" | "right";
  disabled?: boolean;
  /** Submits with the form around it under this name while on. */
  name?: string;
  value?: string;
  required?: boolean;
  /** Pressed lens size relative to the resting knob. */
  lensScale?: number;
  refraction?: number;
  knobBounce?: number;
};

// Design units: a 60-unit-tall track with a 51-unit frosted knob (iOS proportions).
const TRACK = { w: 137, h: 60 };
const KNOB = { w: 81, h: 51 };
const PAD = (TRACK.h - KNOB.h) / 2;
const MARGIN = { x: 60, top: 50, bottom: 130 };
const heights = { sm: 22, md: 28, lg: 36 };
/** A flick: let go while the knob still moves at least `speed` px per ms (over the last `window` ms), and it goes the way it was flicked. */
const FLICK = { speed: 0.11, window: 80 };

export function Switch({
  id: ownId,
  checked,
  defaultChecked = false,
  onChange,
  label = "Notifications",
  description,
  theme,
  color,
  size = "md",
  labelSide = "right",
  disabled = false,
  name,
  required,
  lensScale = 1.55,
  refraction = 26,
  knobBounce = 0.3,
  onPointerDown: userOnPointerDown,
  onPointerMove: userOnPointerMove,
  onPointerUp: userOnPointerUp,
  onPointerCancel: userOnPointerCancel,
  tabIndex,
  ...controlRest
}: SwitchProps) {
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
  const unit = heights[size] / TRACK.h;
  const w = TRACK.w * unit;
  const h = TRACK.h * unit;
  const travel = TRACK.w - KNOB.w - PAD * 2;

  const sim = useRef({
    pos: { x: on ? 1 : 0, v: 0 } as Spring,
    press: { x: 0, v: 0 } as Spring,
    pressed: false,
    dragPos: null as number | null,
  });
  // One pointer at a time (a second finger changes nothing), and where it has been lately: a flick toggles whatever the knob's place.
  const drag = useRef<{
    id: number;
    startX: number;
    startPos: number;
    moved: boolean;
    trail: { x: number; t: number }[];
  } | null>(null);
  const pointerToggled = useRef(false);

  const { canvasRef, failed } = useUnifiedControlGlass(
    {
      width: (TRACK.w + MARGIN.x * 2) * unit,
      height: (TRACK.h + MARGIN.top + MARGIN.bottom) * unit,
      unit,
      cursorLight: true,
      theme,
      step(dt, reduced) {
        const s = sim.current;
        const target = s.dragPos ?? (on ? 1 : 0);
        if (reduced) {
          s.pos = { x: target, v: 0 };
          s.press = { x: s.pressed ? 1 : 0, v: 0 };
          return false;
        }
        // The knob swells into the clear lens while it crosses the track, then settles.
        const travelling =
          s.dragPos === null && Math.abs(s.pos.x - target) > 0.08;
        const a =
          s.dragPos !== null
            ? stepSpring(s.pos, target, 40, 1, dt)
            : stepSpring(s.pos, target, 15, 1 - knobBounce, dt);
        const b = stepSpring(
          s.press,
          s.pressed || travelling ? 1 : 0,
          SPRINGS.press.omega,
          SPRINGS.press.zeta,
          dt,
        );
        return a || b;
      },
      draw(bg, tokens) {
        const s = sim.current;
        drawTrack(bg, {
          x: MARGIN.x * unit,
          y: (MARGIN.top + TRACK.h / 2) * unit,
          length: w,
          height: h,
          fillEnd: (MARGIN.x + TRACK.w) * unit,
          track: tokens.track,
          accent: color ?? tokens.accent,
          fillOpacity: clamp(s.pos.x),
        });
        const k = (KNOB.h * lensScale) / 120;
        const p = clamp(s.press.x, -0.12, 1.15);
        const pc = clamp(s.press.x);
        const hx = lerp(KNOB.w / 2, (KNOB.w * lensScale) / 2, p);
        const hy = lerp(KNOB.h / 2, (KNOB.h * lensScale) / 2, p);
        const frost = 1 - pc;
        const clear = pc;
        return {
          x: MARGIN.x + PAD + KNOB.w / 2 + s.pos.x * travel,
          y: MARGIN.top + TRACK.h / 2,
          hx,
          hy,
          radius: Math.min(hx, hy) - 1,
          bevel: Math.max(lerp(KNOB.h * 0.42, 62 * k, pc), 2),
          refract: lerp(6 * k, refraction, pc) * lerp(0.06, 1, clear),
          disp: 0.12 * clear,
          frost,
          rim: 0.55 * lerp(0.04, 1, clear),
          caustic: 0.08 * clear,
          inner: 0.1 * clear,
          topRefl: 0.3 * clear,
          frostCenter: "#ffffff",
        };
      },
    },
    [on, disabled, size, color, theme, unit, knobBounce, refraction, lensScale],
  );

  const localX = (e: PointerEvent<HTMLButtonElement>) =>
    e.clientX - e.currentTarget.getBoundingClientRect().left;
  const onPointerDown = (e: PointerEvent<HTMLButtonElement>) => {
    if (disabled || e.button !== 0 || drag.current) return;
    e.currentTarget.setPointerCapture?.(e.pointerId);
    sim.current.pressed = true;
    drag.current = {
      id: e.pointerId,
      startX: localX(e),
      startPos: on ? 1 : 0,
      moved: false,
      trail: [{ x: localX(e), t: e.timeStamp }],
    };
  };
  const onPointerMove = (e: PointerEvent<HTMLButtonElement>) => {
    const d = drag.current;
    if (!d || e.pointerId !== d.id) return;
    d.trail.push({ x: localX(e), t: e.timeStamp });
    while (d.trail.length > 2 && e.timeStamp - d.trail[0].t > FLICK.window)
      d.trail.shift();
    const dx = localX(e) - d.startX;
    if (!d.moved && Math.abs(dx) < 3) return;
    d.moved = true;
    sim.current.dragPos = clamp(d.startPos + dx / (travel * unit));
  };
  const onPointerUp = (e: PointerEvent<HTMLButtonElement>) => {
    const d = drag.current;
    if (d && e.pointerId !== d.id) return;
    drag.current = null;
    const s = sim.current;
    s.pressed = false;
    if (!d) return;
    // A disabled switch or a gesture taken by the browser must not toggle.
    if (disabled || e.type === "pointercancel") {
      s.dragPos = null;
      return;
    }
    const first = d.trail[0];
    const span = e.timeStamp - first.t;
    const speed =
      span > 0 && span <= FLICK.window * 2 ? (localX(e) - first.x) / span : 0;
    const next = !d.moved
      ? !on
      : Math.abs(speed) >= FLICK.speed
        ? speed > 0
        : (s.dragPos ?? 0) > 0.5;
    s.dragPos = null;
    pointerToggled.current = true;
    setOn(next);
  };

  const control = (
    <SwitchControl
      {...controlRest}
      id={id}
      data-slot="switch"
      data-state={on ? "checked" : "unchecked"}
      checked={on}
      // Pointer presses toggle on pointerup; keyboard and label clicks only arrive here.
      onCheckedChange={(next, details) => {
        if (!pointerToggled.current) return setOn(next);
        pointerToggled.current = false;
        details.cancel();
      }}
      disabled={disabled}
      name={name}
      required={required}
      render={
        tabIndex !== undefined
          ? (renderProps) => <button {...renderProps} tabIndex={tabIndex} />
          : undefined
      }
      onPointerDown={(e) => {
        userOnPointerDown?.(e);
        onPointerDown(e);
      }}
      onPointerMove={(e) => {
        userOnPointerMove?.(e);
        onPointerMove(e);
      }}
      onPointerUp={(e) => {
        userOnPointerUp?.(e);
        onPointerUp(e);
      }}
      onPointerCancel={(e) => {
        userOnPointerCancel?.(e);
        onPointerUp(e);
      }}
      className={`relative shrink-0 cursor-pointer touch-none rounded-full disabled:cursor-not-allowed disabled:opacity-40 ${focusRing}`}
      style={{ width: w, height: h }}
    >
      <canvas
        ref={canvasRef}
        aria-hidden="true"
        tabIndex={-1}
        className="pointer-events-none absolute"
        style={{
          left: -MARGIN.x * unit,
          top: -MARGIN.top * unit,
          width: (TRACK.w + MARGIN.x * 2) * unit,
          height: (TRACK.h + MARGIN.top + MARGIN.bottom) * unit,
          visibility: failed ? "hidden" : undefined,
        }}
      />
      {/* Without WebGL2: the same track and knob in plain CSS. */}
      {failed && (
        <span
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 overflow-hidden rounded-full bg-[#c6c5c9] dark:bg-[#34353b]"
        >
          <span
            className="absolute inset-0 motion-safe:transition-opacity motion-safe:duration-200"
            style={{
              background: color ?? glassTokens.light.accent,
              opacity: on ? 1 : 0,
            }}
          />
          <span
            className="absolute rounded-full border border-black/10 bg-white motion-safe:transition-transform motion-safe:duration-200"
            style={{
              left: PAD * unit,
              top: PAD * unit,
              width: KNOB.w * unit,
              height: KNOB.h * unit,
              transform: `translateX(${on ? travel * unit : 0}px)`,
            }}
          />
        </span>
      )}
    </SwitchControl>
  );

  if (!label)
    return (
      <span data-theme={theme} className="inline-flex">
        {control}
      </span>
    );

  return (
    <div
      data-theme={theme}
      className={`inline-flex items-center gap-3 ${labelSide === "left" ? "flex-row-reverse" : ""}`}
    >
      {control}
      <label
        htmlFor={id}
        className="relative flex cursor-pointer flex-col select-none"
      >
        <span className="text-[13px] font-medium text-neutral-900 dark:text-white">
          {label}
        </span>
        {description && (
          <span className="text-[12px] text-neutral-500">{description}</span>
        )}
      </label>
    </div>
  );
}

export default Switch;
