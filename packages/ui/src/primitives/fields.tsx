"use client";

import { useComposedRefs } from "@radix-ui/react-compose-refs";
import { cva, type VariantProps } from "class-variance-authority";
import { CheckIcon } from "lucide-react";
import {
  Checkbox as CheckboxPrimitive,
  Label as LabelPrimitive,
  Switch as SwitchPrimitive,
} from "radix-ui";
import * as React from "react";
import { cn } from "../lib/cn.js";
import { useThemeComponents, useThemedInput } from "../theme/components.js";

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
  VariantProps<typeof inputVariants> & { unstyled?: boolean };

export function Input({
  className,
  size = "default",
  unstyled = false,
  type,
  ...props
}: InputProps) {
  const ThemeInput = useThemedInput(type);
  if (ThemeInput) {
    return (
      <ThemeInput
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
      className={unstyled ? className : cn(inputVariants({ size, className }))}
      {...props}
    />
  );
}

export interface RangeInputProps {
  value: number;
  onValueChange: (value: number) => void;
  min: number;
  max: number;
  step?: number;
  disabled?: boolean;
  className?: string;
  style?: React.CSSProperties;
  name?: string;
  "aria-label": string;
}

export function RangeInput({ onValueChange, ...props }: RangeInputProps) {
  const Slider = useThemeComponents().Slider;
  if (Slider) return <Slider {...props} onValueChange={onValueChange} />;
  return (
    <input
      {...props}
      type="range"
      onChange={(event) => onValueChange(event.target.valueAsNumber)}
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
  thumbClassName,
  unstyled = false,
  ...props
}: React.ComponentProps<typeof SwitchPrimitive.Root> & {
  thumbClassName?: string;
  unstyled?: boolean;
}) {
  const Control = useThemeComponents().Switch ?? SwitchPrimitive;
  return (
    <Control.Root
      data-slot="switch"
      className={
        unstyled
          ? className
          : cn(
              "peer inline-flex h-5 w-9 shrink-0 cursor-pointer items-center rounded-full border border-[var(--kf-input-border)] bg-[var(--kf-bg-alt)] p-0.5 transition-[background-color,border-color] duration-[var(--kf-duration-fast)] data-[state=checked]:border-[var(--kf-primary)] data-[state=checked]:bg-[var(--kf-primary)] disabled:cursor-not-allowed disabled:opacity-50",
              className,
            )
      }
      {...props}
    >
      <Control.Thumb
        data-slot="switch-thumb"
        className={
          unstyled
            ? thumbClassName
            : cn(
                "pointer-events-none block size-3.5 rounded-full bg-[var(--kf-fg-muted)] transition-transform duration-[var(--kf-duration-fast)] data-[state=checked]:translate-x-4 data-[state=checked]:bg-[var(--kf-primary-fg)]",
                thumbClassName,
              )
        }
      />
    </Control.Root>
  );
}

export function Checkbox({
  className,
  ...props
}: React.ComponentProps<typeof CheckboxPrimitive.Root>) {
  const Control = useThemeComponents().Checkbox ?? CheckboxPrimitive;
  return (
    <Control.Root
      data-slot="checkbox"
      className={cn(
        "peer inline-flex size-4 shrink-0 cursor-pointer items-center justify-center rounded-[var(--kf-radius-xs)] border border-[var(--kf-input-border)] bg-[var(--kf-input)] text-[var(--kf-primary-fg)] transition-[background-color,border-color] duration-[var(--kf-duration-fast)] data-[state=checked]:border-[var(--kf-primary)] data-[state=checked]:bg-[var(--kf-primary)] disabled:cursor-not-allowed disabled:opacity-50",
        className,
      )}
      {...props}
    >
      <Control.Indicator className="inline-flex items-center justify-center">
        <CheckIcon aria-hidden="true" className="size-3 stroke-[2.5]" />
      </Control.Indicator>
    </Control.Root>
  );
}

/** 与 OptionSelect 一样，经典表单保留原生输入框和浏览器的选中样式。 */
export function CheckboxInput({
  checked,
  onCheckedChange,
  ref,
  ...props
}: React.AriaAttributes & {
  id?: string;
  className?: string;
  disabled?: boolean;
  checked: boolean | "indeterminate";
  onCheckedChange: (checked: boolean) => void;
  ref?: React.Ref<HTMLInputElement | HTMLButtonElement>;
}) {
  const { Checkbox: themed } = useThemeComponents();
  const controlRef = useComposedRefs(ref, (node) => {
    if (node instanceof HTMLInputElement) {
      node.indeterminate = checked === "indeterminate";
    }
  });
  if (themed) {
    return (
      <Checkbox
        {...props}
        ref={controlRef}
        checked={checked}
        onCheckedChange={(value) => onCheckedChange(value === true)}
      />
    );
  }
  return (
    <input
      {...props}
      ref={controlRef}
      type="checkbox"
      checked={checked === true}
      onChange={(event) => onCheckedChange(event.currentTarget.checked)}
    />
  );
}
