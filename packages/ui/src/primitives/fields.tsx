"use client";

import { cva, type VariantProps } from "class-variance-authority";
import { CheckIcon } from "lucide-react";
import {
  Checkbox as CheckboxPrimitive,
  Label as LabelPrimitive,
  Switch as SwitchPrimitive,
} from "radix-ui";
import * as React from "react";
import { cn } from "../lib/cn.js";
import {
  GlassContext,
  GlassDecoration,
  useGlassInput,
} from "../theme/glass-decoration.js";

const inputVariants = cva(
  "w-full min-w-0 rounded-[var(--kf-radius-md)] border border-[var(--kf-input-border)] bg-[var(--kf-input)] text-[var(--kf-fg)] transition-[border-color,background-color] duration-[var(--kf-duration-fast)] placeholder:text-[var(--kf-fg-subtle)] hover:border-[var(--kf-border-strong)] focus-visible:border-[var(--kf-focus-ring)] disabled:cursor-not-allowed disabled:opacity-50 aria-invalid:border-[var(--kf-destructive)]",
  {
    variants: {
      size: {
        sm: "min-h-[var(--kf-control-h-sm)] px-2.5 text-xs",
        default: "min-h-[var(--kf-control-h-md)] px-3 text-sm",
        lg: "min-h-[var(--kf-control-h-lg)] px-3.5 text-sm",
      },
    },
    defaultVariants: {
      size: "default",
    },
  },
);

export type InputProps = Omit<React.ComponentProps<"input">, "size"> &
  VariantProps<typeof inputVariants>;

export function Input({
  className,
  size = "default",
  type,
  ...props
}: InputProps) {
  const GlassInput = useGlassInput(type);
  if (GlassInput) {
    return (
      <GlassInput
        type={type}
        data-slot="input"
        size={size}
        className={cn("w-full min-w-0", className)}
        {...props}
      />
    );
  }
  return (
    <input
      type={type}
      data-slot="input"
      data-size={size}
      className={cn(inputVariants({ size, className }))}
      {...props}
    />
  );
}

/** 保留原生范围输入的键盘、拖动与可访问名称。 */
export function RangeInput({
  className,
  ...props
}: Omit<React.ComponentProps<"input">, "type" | "value" | "defaultValue"> & {
  value: number;
}) {
  const Slider = React.useContext(GlassContext)?.Slider;
  if (!Slider) return <input {...props} type="range" className={className} />;
  const min = Number(props.min ?? 0);
  const max = Number(props.max ?? 100);
  const progress = max > min ? (props.value - min) / (max - min) : 0;
  return (
    <span data-glass-range="" className={className}>
      <input {...props} type="range" />
      <Slider progress={progress} />
    </span>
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
        "min-h-20 w-full min-w-0 rounded-[var(--kf-radius-md)] border border-[var(--kf-input-border)] bg-[var(--kf-input)] px-3 py-2 text-sm text-[var(--kf-fg)] transition-[border-color,background-color] duration-[var(--kf-duration-fast)] placeholder:text-[var(--kf-fg-subtle)] hover:border-[var(--kf-border-strong)] focus-visible:border-[var(--kf-focus-ring)] disabled:cursor-not-allowed disabled:opacity-50 aria-invalid:border-[var(--kf-destructive)]",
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
  ...props
}: React.ComponentProps<typeof SwitchPrimitive.Root>) {
  return (
    <SwitchPrimitive.Root
      data-slot="switch"
      className={cn(
        "peer inline-flex h-5 w-9 shrink-0 cursor-pointer items-center rounded-full border border-[var(--kf-input-border)] bg-[var(--kf-bg-alt)] p-0.5 transition-[background-color,border-color] duration-[var(--kf-duration-fast)] data-[state=checked]:border-[var(--kf-primary)] data-[state=checked]:bg-[var(--kf-primary)] disabled:cursor-not-allowed disabled:opacity-50",
        className,
      )}
      {...props}
    >
      <GlassDecoration kind="switch" />
      <SwitchPrimitive.Thumb
        data-slot="switch-thumb"
        className="pointer-events-none block size-3.5 rounded-full bg-[var(--kf-fg-muted)] transition-transform duration-[var(--kf-duration-fast)] data-[state=checked]:translate-x-4 data-[state=checked]:bg-[var(--kf-primary-fg)]"
      />
    </SwitchPrimitive.Root>
  );
}

export function Checkbox({
  className,
  ...props
}: React.ComponentProps<typeof CheckboxPrimitive.Root>) {
  return (
    <CheckboxPrimitive.Root
      data-slot="checkbox"
      className={cn(
        "peer inline-flex size-4 shrink-0 cursor-pointer items-center justify-center rounded-[var(--kf-radius-xs)] border border-[var(--kf-input-border)] bg-[var(--kf-input)] text-[var(--kf-primary-fg)] transition-[background-color,border-color] duration-[var(--kf-duration-fast)] data-[state=checked]:border-[var(--kf-primary)] data-[state=checked]:bg-[var(--kf-primary)] disabled:cursor-not-allowed disabled:opacity-50",
        className,
      )}
      {...props}
    >
      <GlassDecoration kind="checkbox" />
      <CheckboxPrimitive.Indicator className="inline-flex items-center justify-center">
        <CheckIcon aria-hidden="true" className="size-3 stroke-[2.5]" />
      </CheckboxPrimitive.Indicator>
    </CheckboxPrimitive.Root>
  );
}
