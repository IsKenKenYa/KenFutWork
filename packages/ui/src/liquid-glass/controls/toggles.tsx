"use client";

// 采用 Liquid Glass 4.0.7 的 Switch 轻扫和拖动规则，表单、键盘和标签由 UI SDK 处理。
import { Checkbox, CheckboxIndicator } from "@ui-sdk/react/checkbox";
import {
  createSwitchController,
  Switch,
  SwitchThumb,
} from "@ui-sdk/react/switch";
import type {
  Checkbox as RadixCheckbox,
  Switch as RadixSwitch,
} from "radix-ui";
import {
  type ComponentProps,
  type ComponentType,
  type PointerEvent,
  useRef,
  useState,
} from "react";
import { saturate } from "./glass/physics.js";
import { CheckboxLens, SwitchLens, switchTravel } from "./lenses.js";

const flick = { speed: 0.11, window: 80, distance: 3 };
type Drag = {
  id: number;
  startX: number;
  startPos: number;
  travel: number;
  position: number | null;
  trail: { x: number; t: number }[];
};

export function SwitchRoot({
  value,
  children,
  onCheckedChange,
  asChild,
  ...props
}: ComponentProps<typeof RadixSwitch.Root>) {
  const [controller] = useState(createSwitchController);
  const [position, setPosition] = useState<number | null>(null);
  const drag = useRef<Drag | null>(null);
  const dragged = useRef(false);

  function start(event: PointerEvent<HTMLButtonElement>) {
    props.onPointerDown?.(event);
    const button = event.currentTarget;
    if (
      event.defaultPrevented ||
      button.disabled ||
      event.button !== 0 ||
      drag.current
    )
      return;
    button.setPointerCapture(event.pointerId);
    dragged.current = false;
    drag.current = {
      id: event.pointerId,
      startX: event.clientX,
      startPos: Number(controller.getChecked()),
      travel: button.getBoundingClientRect().width * switchTravel,
      position: null,
      trail: [{ x: event.clientX, t: event.timeStamp }],
    };
  }

  function move(event: PointerEvent<HTMLButtonElement>) {
    props.onPointerMove?.(event);
    const d = drag.current;
    if (!d || event.pointerId !== d.id) return;
    d.trail.push({ x: event.clientX, t: event.timeStamp });
    while (d.trail.length > 2 && event.timeStamp - d.trail[0].t > flick.window)
      d.trail.shift();
    const dx = event.clientX - d.startX;
    if (d.position === null && Math.abs(dx) < flick.distance) return;
    d.position = saturate(d.startPos + dx / d.travel);
    setPosition(d.position);
  }

  function finish(event: PointerEvent<HTMLButtonElement>) {
    const d = drag.current;
    if (!d || event.pointerId !== d.id) return;
    drag.current = null;
    setPosition(null);
    if (
      d.position === null ||
      event.type !== "pointerup" ||
      event.currentTarget.disabled
    )
      return;
    const first = d.trail[0];
    const span = event.timeStamp - first.t;
    const speed =
      span > 0 && span <= flick.window * 2
        ? (event.clientX - first.x) / span
        : 0;
    dragged.current = true;
    controller.setChecked(
      Math.abs(speed) >= flick.speed ? speed > 0 : d.position > 0.5,
    );
  }

  return (
    <Switch
      {...props}
      value={value?.toString()}
      controller={controller}
      onCheckedChange={(next) => onCheckedChange?.(next)}
      onPointerDown={start}
      onPointerMove={move}
      onPointerUp={(event) => {
        props.onPointerUp?.(event);
        finish(event);
      }}
      onPointerCancel={(event) => {
        props.onPointerCancel?.(event);
        finish(event);
      }}
      onLostPointerCapture={(event) => {
        props.onLostPointerCapture?.(event);
        finish(event);
      }}
      render={(button, { checked }) => (
        <button
          {...button}
          data-state={checked ? "checked" : "unchecked"}
          onClick={(event) => {
            // 浏览器还会在拖动结束后派发点击。键盘和关联标签单独处理。
            const fromDrag = dragged.current && event.detail > 0;
            dragged.current = false;
            if (!fromDrag) button.onClick?.(event);
          }}
        >
          <SwitchLens checked={checked} position={position} />
          {children}
        </button>
      )}
    />
  );
}

export function CheckboxRoot({
  value,
  children,
  onCheckedChange,
  asChild,
  ...props
}: ComponentProps<typeof RadixCheckbox.Root>) {
  return (
    <Checkbox
      {...props}
      value={value?.toString()}
      onCheckedChange={(next) => onCheckedChange?.(next)}
      render={(button, { checked, indeterminate }) => (
        <button
          {...button}
          data-state={
            indeterminate ? "indeterminate" : checked ? "checked" : "unchecked"
          }
        >
          <CheckboxLens checked={checked} mixed={indeterminate} />
          {children}
        </button>
      )}
    />
  );
}

type TogglePart = ComponentType<ComponentProps<"span">>;
export const GlassSwitch: { Root: typeof SwitchRoot; Thumb: TogglePart } = {
  Root: SwitchRoot,
  Thumb: (props: ComponentProps<"span">) => (
    <SwitchThumb
      {...props}
      render={(thumb, state) => (
        <span {...thumb} data-state={state.checked ? "checked" : "unchecked"} />
      )}
    />
  ),
};
export const GlassCheckbox: {
  Root: typeof CheckboxRoot;
  Indicator: TogglePart;
} = {
  Root: CheckboxRoot,
  Indicator: (props: ComponentProps<"span">) => (
    <CheckboxIndicator
      {...props}
      render={(indicator, state) => (
        <span
          {...indicator}
          data-state={state.indeterminate ? "indeterminate" : "checked"}
        />
      )}
    />
  ),
};
