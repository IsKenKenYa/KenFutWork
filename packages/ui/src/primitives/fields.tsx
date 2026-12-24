"use client";

import { cva, type VariantProps } from "class-variance-authority";
import { CheckIcon, MinusIcon } from "lucide-react";
import {
  Checkbox as CheckboxPrimitive,
  Label as LabelPrimitive,
  Switch as SwitchPrimitive,
} from "radix-ui";
import * as React from "react";
import { cn } from "../lib/cn.js";
import { useLiquidGlassRuntime } from "./liquid-glass-bridge.js";

export const inputVariants = cva(
  "box-border w-full min-w-0 rounded-[var(--kf-radius-md)] border border-[var(--kf-input-border)] bg-[var(--kf-input)] text-[var(--kf-fg)] outline-none transition-[border-color,background-color] duration-[var(--kf-duration-fast)] placeholder:text-[var(--kf-fg-subtle)] hover:border-[var(--kf-border-strong)] focus-visible:border-[var(--kf-focus-ring)] focus-visible:bg-[var(--kf-card)] disabled:cursor-not-allowed disabled:opacity-50 aria-invalid:border-[var(--kf-destructive)]",
  {
    variants: {
      size: {
        xs: "h-[var(--kf-control-h-xs)] rounded-[var(--kf-radius-xs)] px-2 text-xs",
        sm: "h-[var(--kf-control-h-sm)] px-2.5 text-xs",
        default: "h-[var(--kf-control-h-md)] px-3 text-sm",
        lg: "h-[var(--kf-control-h-lg)] px-3.5 text-sm",
      },
    },
    defaultVariants: {
      size: "default",
    },
  },
);

export type InputProps = Omit<React.ComponentProps<"input">, "size"> &
  VariantProps<typeof inputVariants> & {
    htmlSize?: number;
  };

const INPUT_GLASS_SKIP_TYPES = new Set([
  "hidden",
  "file",
  "color",
  "range",
  "checkbox",
  "radio",
]);
const INPUT_GLASS_SKIP_CLASS_RE =
  /\b(?:bg-transparent|border-0|border-none|sr-only|hidden)\b/;
const INPUT_GLASS_OPTICS = {
  outlineAlpha: 0.12,
  outlineWidth: 0.85,
  inner: 0.22,
  reflection: 0.25,
  caustic: 0.22,
  rim: 0.72,
  mirror: 0.22,
  saturation: 1.85,
  shadowFlush: true,
};

function assignRef<T>(ref: React.Ref<T> | undefined, value: T | null): void {
  if (typeof ref === "function") {
    ref(value);
  } else if (ref && typeof ref === "object") {
    (ref as React.MutableRefObject<T | null>).current = value;
  }
}

export function Input({
  className,
  style,
  htmlSize,
  size = "default",
  type,
  ref,
  ...props
}: InputProps) {
  const innerRef = React.useRef<HTMLInputElement | null>(null);
  const liquidGlass = useLiquidGlassRuntime();
  const skipGlass =
    (type !== undefined && INPUT_GLASS_SKIP_TYPES.has(type)) ||
    (typeof className === "string" &&
      INPUT_GLASS_SKIP_CLASS_RE.test(className));
  const GlassLayer =
    liquidGlass.active && !skipGlass ? liquidGlass.kit?.GlassLayer : undefined;
  const isInvalid =
    props["aria-invalid"] === true || props["aria-invalid"] === "true";

  if (GlassLayer) {
    return (
      <span
        data-slot="input-glass-shell"
        data-size={size}
        data-glass-host=""
        data-disabled={props.disabled ? "" : undefined}
        data-invalid={isInvalid ? "" : undefined}
        aria-disabled={props.disabled || undefined}
        aria-invalid={props["aria-invalid"]}
        style={style}
        onPointerDown={(event) => {
          if (
            event.target === event.currentTarget &&
            !props.disabled &&
            innerRef.current
          ) {
            innerRef.current.focus();
          }
        }}
        className={cn(
          inputVariants({ size }),
          "relative isolate inline-flex items-center overflow-visible rounded-full focus-within:border-[var(--kf-focus-ring)] focus-within:outline-2 focus-within:outline-offset-0 focus-within:outline-[var(--kf-focus-ring)] data-[disabled]:cursor-not-allowed data-[disabled]:opacity-50 data-[invalid]:border-[var(--kf-destructive)] data-[invalid]:outline-2 data-[invalid]:outline-offset-0 data-[invalid]:outline-[var(--kf-destructive)]",
          className,
        )}
      >
        <GlassLayer
          surface="hybrid"
          swell={false}
          pull={false}
          disabled={Boolean(props.disabled)}
          tint={0.72}
          blur={3.5}
          optics={INPUT_GLASS_OPTICS}
        />
        <input
          ref={(node) => {
            innerRef.current = node;
            assignRef(ref, node);
          }}
          type={type}
          size={htmlSize}
          data-slot="input"
          data-size={size}
          className="relative z-10 h-full w-full min-w-0 flex-1 [appearance:textfield] bg-transparent text-inherit outline-none placeholder:text-[var(--kf-fg-subtle)] disabled:cursor-not-allowed [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none [&::-webkit-search-cancel-button]:appearance-none"
          {...props}
        />
      </span>
    );
  }

  return (
    <input
      ref={ref}
      type={type}
      size={htmlSize}
      style={style}
      data-slot="input"
      data-size={size}
      className={cn(inputVariants({ size, className }))}
      {...props}
    />
  );
}

export function Textarea({
  className,
  ...props
}: React.ComponentProps<"textarea">) {
  return (
    <textarea
      data-slot="textarea"
      className={cn(
        "box-border min-h-20 w-full min-w-0 rounded-[var(--kf-radius-md)] border border-[var(--kf-input-border)] bg-[var(--kf-input)] px-3 py-2 text-sm text-[var(--kf-fg)] outline-none transition-[border-color,background-color] duration-[var(--kf-duration-fast)] placeholder:text-[var(--kf-fg-subtle)] hover:border-[var(--kf-border-strong)] focus-visible:border-[var(--kf-focus-ring)] focus-visible:bg-[var(--kf-card)] disabled:cursor-not-allowed disabled:opacity-50 aria-invalid:border-[var(--kf-destructive)]",
        className,
      )}
      {...props}
    />
  );
}

export function Label({
  className,
  ...props
}: React.ComponentProps<typeof LabelPrimitive.Root>) {
  return (
    <LabelPrimitive.Root
      data-slot="label"
      className={cn(
        "inline-flex items-center gap-1.5 text-sm leading-none font-medium text-[var(--kf-fg)] select-none peer-disabled:cursor-not-allowed peer-disabled:opacity-50",
        className,
      )}
      {...props}
    />
  );
}

export interface FormFieldProps {
  label: string;
  /** 提示文案放在输入框上方，避免被浏览器自动填充浮层遮挡。 */
  hint?: string | undefined;
  error?: string | undefined;
  required?: boolean | undefined;
  htmlFor?: string | undefined;
  className?: string | undefined;
  children: (controlProps: {
    id: string;
    "aria-describedby"?: string;
    "aria-invalid"?: true;
    required?: boolean;
  }) => React.ReactNode;
}

/** 统一表单字段容器：自动关联 label for/id、上方提示与下方内联报错。 */
export function FormField({
  label,
  hint,
  error,
  required,
  htmlFor,
  className,
  children,
}: FormFieldProps) {
  const generatedId = React.useId();
  const id = htmlFor ?? generatedId;
  const hintId = hint ? `${id}-hint` : undefined;
  const errorId = error ? `${id}-error` : undefined;
  const describedBy = [hintId, errorId].filter(Boolean).join(" ") || undefined;

  return (
    <div data-slot="form-field" className={cn("grid gap-1.5", className)}>
      <Label htmlFor={id}>
        <span>{label}</span>
        {required ? (
          <span aria-hidden="true" className="text-[var(--kf-destructive)]">
            *
          </span>
        ) : null}
      </Label>
      {hint ? (
        <p id={hintId} className="text-xs text-[var(--kf-fg-muted)]">
          {hint}
        </p>
      ) : null}
      {children({
        id,
        ...(describedBy ? { "aria-describedby": describedBy } : {}),
        ...(error ? { "aria-invalid": true as const } : {}),
        ...(required ? { required: true } : {}),
      })}
      {error ? (
        <p
          id={errorId}
          role="alert"
          className="text-xs font-medium text-[var(--kf-destructive)]"
        >
          {error}
        </p>
      ) : null}
    </div>
  );
}

export function Switch({
  className,
  style,
  size = "default",
  asChild,
  id,
  checked,
  defaultChecked,
  onCheckedChange,
  disabled,
  name,
  value,
  required,
  onChange: _nativeOnChange,
  children: _ignoredChildren,
  color: _ignoredColor,
  type: _ignoredType,
  ref,
  ...props
}: React.ComponentProps<typeof SwitchPrimitive.Root> & {
  size?: "sm" | "default";
}) {
  const liquidGlass = useLiquidGlassRuntime();
  const GlassSwitch =
    liquidGlass.active && !asChild ? liquidGlass.kit?.GlassSwitch : undefined;

  if (GlassSwitch) {
    return (
      <span
        className={cn("inline-flex shrink-0 items-center", className)}
        {...(style !== undefined ? { style } : {})}
      >
        <GlassSwitch
          {...props}
          {...(id !== undefined ? { id } : {})}
          label=""
          {...(checked !== undefined ? { checked } : {})}
          {...(defaultChecked !== undefined ? { defaultChecked } : {})}
          {...(onCheckedChange !== undefined
            ? { onChange: onCheckedChange }
            : {})}
          {...(disabled !== undefined ? { disabled } : {})}
          {...(name !== undefined ? { name } : {})}
          {...(typeof value === "string" ? { value } : {})}
          {...(required !== undefined ? { required } : {})}
          size={size === "sm" ? "sm" : "md"}
        />
      </span>
    );
  }

  return (
    <SwitchPrimitive.Root
      ref={ref}
      {...(style !== undefined ? { style } : {})}
      {...(asChild !== undefined ? { asChild } : {})}
      {...(id !== undefined ? { id } : {})}
      {...(checked !== undefined ? { checked } : {})}
      {...(defaultChecked !== undefined ? { defaultChecked } : {})}
      {...(onCheckedChange !== undefined ? { onCheckedChange } : {})}
      {...(disabled !== undefined ? { disabled } : {})}
      {...(name !== undefined ? { name } : {})}
      {...(value !== undefined ? { value } : {})}
      {...(required !== undefined ? { required } : {})}
      {...(_nativeOnChange !== undefined ? { onChange: _nativeOnChange } : {})}
      {...(_ignoredColor !== undefined ? { color: _ignoredColor } : {})}
      {...(_ignoredType !== undefined ? { type: _ignoredType } : {})}
      data-slot="switch"
      data-size={size}
      className={cn(
        "peer group/switch inline-flex shrink-0 cursor-pointer items-center rounded-full border border-[var(--kf-input-border)] bg-[var(--kf-bg-alt)] p-0.5 transition-[background-color,border-color] duration-[var(--kf-duration-fast)] data-[size=default]:h-5 data-[size=default]:w-9 data-[size=sm]:h-4 data-[size=sm]:w-7 data-[state=checked]:border-[var(--kf-primary)] data-[state=checked]:bg-[var(--kf-primary)] disabled:cursor-not-allowed disabled:opacity-50",
        className,
      )}
      {...props}
    >
      <SwitchPrimitive.Thumb
        data-slot="switch-thumb"
        className="pointer-events-none block rounded-full bg-[var(--kf-fg-muted)] transition-transform duration-[var(--kf-duration-fast)] group-data-[size=default]/switch:size-3.5 group-data-[size=sm]/switch:size-3 group-data-[size=default]/switch:data-[state=checked]:translate-x-4 group-data-[size=sm]/switch:data-[state=checked]:translate-x-3 data-[state=checked]:bg-[var(--kf-primary-fg)]"
      />
    </SwitchPrimitive.Root>
  );
}

const CHECKBOX_VISUAL_CLASS_RE =
  /^(?:size-|w-|h-|border|bg-|text-|rounded|data-\[state=|peer)/;

function filterCheckboxShellClasses(className: string | undefined): string {
  if (!className) return "";
  return className
    .split(/\s+/)
    .filter((token) => token && !CHECKBOX_VISUAL_CLASS_RE.test(token))
    .join(" ");
}

export function Checkbox({
  className,
  style,
  asChild,
  id,
  checked,
  defaultChecked,
  onCheckedChange,
  disabled,
  name,
  value,
  required,
  onChange: _nativeOnChange,
  children: _ignoredChildren,
  color: _ignoredColor,
  type: _ignoredType,
  checkIconStrokeWidth,
  ref,
  ...props
}: React.ComponentProps<typeof CheckboxPrimitive.Root> & {
  checkIconStrokeWidth?: number;
}) {
  const liquidGlass = useLiquidGlassRuntime();
  const isIndeterminate =
    checked === "indeterminate" || defaultChecked === "indeterminate";
  // 一旦该实例进入过三态半选模式（如列表全选框），生命周期内保持原生 Radix 分支，
  // 避免从 "indeterminate" 点击切为 true 时整树卸载重建导致键盘焦点丢失。
  const triStateRef = React.useRef(false);
  if (isIndeterminate) {
    triStateRef.current = true;
  }
  const GlassCheckbox =
    liquidGlass.active && !asChild && !triStateRef.current
      ? liquidGlass.kit?.GlassCheckbox
      : undefined;

  if (GlassCheckbox) {
    const glassSize =
      typeof className === "string" &&
      /\b(?:size-3\.5|h-3\.5|w-3\.5)\b/.test(className)
        ? "xs"
        : "sm";
    const shellClass = filterCheckboxShellClasses(className);
    return (
      <span
        className={cn(
          "inline-flex shrink-0 items-center justify-center",
          shellClass,
        )}
        {...(style !== undefined ? { style } : {})}
      >
        <GlassCheckbox
          {...props}
          {...(ref !== undefined ? { ref } : {})}
          {...(id !== undefined ? { id } : {})}
          label=""
          {...(typeof checked === "boolean" ? { checked } : {})}
          {...(typeof defaultChecked === "boolean" ? { defaultChecked } : {})}
          {...(onCheckedChange !== undefined
            ? { onChange: (next) => onCheckedChange(next) }
            : {})}
          {...(disabled !== undefined ? { disabled } : {})}
          {...(name !== undefined ? { name } : {})}
          {...(typeof value === "string" ? { value } : {})}
          {...(required !== undefined ? { required } : {})}
          size={glassSize}
        />
      </span>
    );
  }

  return (
    <CheckboxPrimitive.Root
      ref={ref}
      {...(style !== undefined ? { style } : {})}
      {...(asChild !== undefined ? { asChild } : {})}
      {...(id !== undefined ? { id } : {})}
      {...(checked !== undefined ? { checked } : {})}
      {...(defaultChecked !== undefined ? { defaultChecked } : {})}
      {...(onCheckedChange !== undefined ? { onCheckedChange } : {})}
      {...(disabled !== undefined ? { disabled } : {})}
      {...(name !== undefined ? { name } : {})}
      {...(value !== undefined ? { value } : {})}
      {...(required !== undefined ? { required } : {})}
      {...(_nativeOnChange !== undefined ? { onChange: _nativeOnChange } : {})}
      {...(_ignoredColor !== undefined ? { color: _ignoredColor } : {})}
      {...(_ignoredType !== undefined ? { type: _ignoredType } : {})}
      data-slot="checkbox"
      className={cn(
        "peer inline-flex size-4 shrink-0 cursor-pointer items-center justify-center rounded-[var(--kf-radius-xs)] border border-[var(--kf-input-border)] bg-[var(--kf-input)] text-[var(--kf-primary-fg)] transition-[background-color,border-color] duration-[var(--kf-duration-fast)] data-[state=checked]:border-[var(--kf-primary)] data-[state=checked]:bg-[var(--kf-primary)] data-[state=indeterminate]:border-[var(--kf-primary)] data-[state=indeterminate]:bg-[var(--kf-primary)] disabled:cursor-not-allowed disabled:opacity-50",
        className,
      )}
      {...props}
    >
      <CheckboxPrimitive.Indicator
        data-slot="checkbox-indicator"
        className="inline-flex items-center justify-center [&[data-state=indeterminate]_[data-slot=checkbox-checked-icon]]:hidden [&[data-state=indeterminate]_[data-slot=checkbox-indeterminate-icon]]:block"
      >
        <CheckIcon
          data-slot="checkbox-checked-icon"
          aria-hidden="true"
          className={cn(
            "size-3",
            checkIconStrokeWidth === undefined
              ? "stroke-[2.5]"
              : "[&_path]:[vector-effect:non-scaling-stroke]",
          )}
          {...(checkIconStrokeWidth !== undefined
            ? { strokeWidth: checkIconStrokeWidth }
            : {})}
        />
        <MinusIcon
          data-slot="checkbox-indeterminate-icon"
          aria-hidden="true"
          className={cn(
            "hidden size-3",
            checkIconStrokeWidth === undefined
              ? "stroke-[2.5]"
              : "[&_path]:[vector-effect:non-scaling-stroke]",
          )}
          {...(checkIconStrokeWidth !== undefined
            ? { strokeWidth: checkIconStrokeWidth }
            : {})}
        />
      </CheckboxPrimitive.Indicator>
    </CheckboxPrimitive.Root>
  );
}
