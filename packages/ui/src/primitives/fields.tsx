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

export function Input({
  className,
  htmlSize,
  size = "default",
  type,
  ...props
}: InputProps) {
  return (
    <input
      type={type}
      size={htmlSize}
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

export function Checkbox({
  className,
  checkIconStrokeWidth,
  ...props
}: React.ComponentProps<typeof CheckboxPrimitive.Root> & {
  checkIconStrokeWidth?: number;
}) {
  return (
    <CheckboxPrimitive.Root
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
