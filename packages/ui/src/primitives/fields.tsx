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
import {
  type LiquidGlassCheckboxAdapterProps,
  type LiquidGlassRangeSliderAdapterProps,
  type LiquidGlassSwitchAdapterProps,
  useInsideGlassFloatingSurface,
  useLiquidGlassExtendedRuntime,
  useLiquidGlassRuntime,
} from "./liquid-glass-bridge.js";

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
const INPUT_GLASS_OPTICS = Object.freeze({
  cursorLight: false,
  pointerLight: false,
  mirror: 0,
});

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
  const insideGlassSurface = useInsideGlassFloatingSurface();
  const skipGlass =
    insideGlassSurface ||
    (type !== undefined && INPUT_GLASS_SKIP_TYPES.has(type)) ||
    (typeof className === "string" &&
      INPUT_GLASS_SKIP_CLASS_RE.test(className));
  const GlassLayer =
    liquidGlass.active && !skipGlass ? liquidGlass.kit?.GlassLayer : undefined;
  const isInvalid =
    props["aria-invalid"] === true || props["aria-invalid"] === "true";

  if (GlassLayer) {
    const isSearchField = type === "search";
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
          "relative isolate inline-flex items-center overflow-visible focus-within:border-[var(--kf-focus-ring)] focus-within:outline-2 focus-within:outline-offset-0 focus-within:outline-[var(--kf-focus-ring)] data-[disabled]:cursor-not-allowed data-[disabled]:opacity-50 data-[invalid]:border-[var(--kf-destructive)] data-[invalid]:outline-2 data-[invalid]:outline-offset-0 data-[invalid]:outline-[var(--kf-destructive)]",
          isSearchField && "rounded-full",
          className,
        )}
      >
        <GlassLayer
          surface="hybrid"
          swell={false}
          pull={false}
          disabled={Boolean(props.disabled)}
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
      className={cn(
        inputVariants({ size }),
        liquidGlass.active &&
          insideGlassSurface &&
          "border-current/15 bg-current/6 focus-visible:bg-current/10",
        className,
      )}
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

interface GlassControlDomAttributes {
  id?: string | undefined;
  tabIndex?: number | undefined;
  title?: string | undefined;
  required?: boolean | undefined;
  value?: string | undefined;
  dynamicAttrs: ReadonlyArray<readonly [string, string]>;
}

function collectDynamicControlAttrs(
  props: Record<string, unknown>,
): Array<readonly [string, string]> {
  const entries: Array<readonly [string, string]> = [];
  for (const [key, rawValue] of Object.entries(props)) {
    if (
      key === "aria-checked" ||
      key === "data-state" ||
      rawValue === undefined ||
      rawValue === null ||
      rawValue === false
    ) {
      continue;
    }
    if (key.startsWith("aria-") || key.startsWith("data-")) {
      entries.push([key, String(rawValue)]);
    }
  }
  entries.sort((a, b) => a[0].localeCompare(b[0]));
  return entries;
}

/**
 * 适配上游原版 Switch/Checkbox（不修改 `src/liquid-glass/controls/*`）：
 * 1. 透传全部 aria-* / data-*、id、tabIndex、required、value 与 ref 到内部控件；
 * 2. 正常受控切换全程保持同一实例不卸载（保焦点与 WebGL2 弹簧动画），仅在父组件拒绝切换后才回同步并恢复焦点。
 */
function useUpstreamGlassControlBridge({
  role,
  checked,
  defaultChecked,
  onCheckedChange,
  ref,
  attrs,
}: {
  role: "switch" | "checkbox";
  checked: boolean | undefined;
  defaultChecked: boolean | undefined;
  onCheckedChange: ((next: boolean) => void) | undefined;
  ref: React.Ref<HTMLButtonElement> | undefined;
  attrs: GlassControlDomAttributes;
}) {
  const hostRef = React.useRef<HTMLSpanElement | null>(null);
  const [uncontrolledChecked, setUncontrolledChecked] = React.useState(
    defaultChecked ?? false,
  );
  const resolvedChecked = checked !== undefined ? checked : uncontrolledChecked;
  const checkedRef = React.useRef(checked);
  checkedRef.current = checked;
  const pendingControlledRef = React.useRef<boolean | null>(null);
  const awaitingClickRef = React.useRef(false);
  const restoreFocusRef = React.useRef(false);
  const fallbackTimerRef = React.useRef<ReturnType<typeof setTimeout> | null>(
    null,
  );
  const windowPointerCleanupRef = React.useRef<(() => void) | null>(null);
  const prevDynamicKeysRef = React.useRef<Set<string>>(new Set());
  const originalGeneratedIdRef = React.useRef<string | null>(null);
  const [checkTick, setCheckTick] = React.useState(0);
  const [syncNonce, setSyncNonce] = React.useState(0);

  if (
    pendingControlledRef.current !== null &&
    checked === pendingControlledRef.current
  ) {
    pendingControlledRef.current = null;
  }

  const clearFallbackTimer = React.useCallback(() => {
    if (fallbackTimerRef.current !== null) {
      clearTimeout(fallbackTimerRef.current);
      fallbackTimerRef.current = null;
    }
  }, []);

  const clearWindowPointerListeners = React.useCallback(() => {
    if (windowPointerCleanupRef.current) {
      windowPointerCleanupRef.current();
      windowPointerCleanupRef.current = null;
    }
  }, []);

  React.useEffect(() => {
    return () => {
      clearFallbackTimer();
      clearWindowPointerListeners();
    };
  }, [clearFallbackTimer, clearWindowPointerListeners]);

  const scheduleControlledCheck = React.useCallback(() => {
    setCheckTick((tick) => tick + 1);
  }, []);

  const handleChange = React.useCallback(
    (next: boolean) => {
      if (checkedRef.current === undefined) {
        setUncontrolledChecked(next);
        onCheckedChange?.(next);
        return;
      }
      pendingControlledRef.current = next;
      onCheckedChange?.(next);
      scheduleControlledCheck();
    },
    [onCheckedChange, scheduleControlledCheck],
  );

  React.useLayoutEffect(() => {
    void checkTick;
    if (
      !awaitingClickRef.current &&
      pendingControlledRef.current !== null &&
      checked !== pendingControlledRef.current
    ) {
      pendingControlledRef.current = null;
      const button = hostRef.current?.querySelector<HTMLButtonElement>(
        `button[role="${role}"]`,
      );
      restoreFocusRef.current =
        typeof document !== "undefined" &&
        button !== null &&
        button !== undefined &&
        document.activeElement === button;
      setSyncNonce((count) => count + 1);
    }
  }, [checkTick, checked, role]);

  const handlePointerDownCapture = React.useCallback(
    (event: React.PointerEvent<HTMLSpanElement>) => {
      if (event.button !== 0) return;
      clearFallbackTimer();
      clearWindowPointerListeners();
      awaitingClickRef.current = true;
      if (typeof window !== "undefined") {
        const onWindowPointerEnd = () => {
          clearWindowPointerListeners();
          clearFallbackTimer();
          fallbackTimerRef.current = setTimeout(() => {
            fallbackTimerRef.current = null;
            awaitingClickRef.current = false;
            scheduleControlledCheck();
          }, 0);
        };
        window.addEventListener("pointerup", onWindowPointerEnd, {
          capture: true,
          once: true,
        });
        window.addEventListener("pointercancel", onWindowPointerEnd, {
          capture: true,
          once: true,
        });
        windowPointerCleanupRef.current = () => {
          window.removeEventListener("pointerup", onWindowPointerEnd, true);
          window.removeEventListener("pointercancel", onWindowPointerEnd, true);
        };
      }
    },
    [clearFallbackTimer, clearWindowPointerListeners, scheduleControlledCheck],
  );

  const handlePointerCancelCapture = React.useCallback(() => {
    clearFallbackTimer();
    clearWindowPointerListeners();
    awaitingClickRef.current = false;
    scheduleControlledCheck();
  }, [
    clearFallbackTimer,
    clearWindowPointerListeners,
    scheduleControlledCheck,
  ]);

  const handleClickComplete = React.useCallback(() => {
    clearFallbackTimer();
    clearWindowPointerListeners();
    awaitingClickRef.current = false;
    scheduleControlledCheck();
  }, [
    clearFallbackTimer,
    clearWindowPointerListeners,
    scheduleControlledCheck,
  ]);

  // 独立管理 ref 与拒绝切换后的焦点恢复，避免正常切换状态时短暂置空 ref。
  React.useLayoutEffect(() => {
    const button = hostRef.current?.querySelector<HTMLButtonElement>(
      `button[role="${role}"]`,
    );
    if (!button) return;
    originalGeneratedIdRef.current = button.id || null;
    if (restoreFocusRef.current) {
      restoreFocusRef.current = false;
      button.focus({ preventScroll: true });
    }
    assignRef(ref, button);
    return () => {
      assignRef(ref, null);
    };
  }, [role, syncNonce, ref]);

  const dynamicSignature = attrs.dynamicAttrs
    .map(([k, v]) => `${k}=${v}`)
    .join("\u0000");

  React.useLayoutEffect(() => {
    void dynamicSignature;
    const host = hostRef.current;
    const button = host?.querySelector<HTMLButtonElement>(
      `button[role="${role}"]`,
    );
    if (!host || !button) return;

    if (attrs.id !== undefined) {
      button.id = attrs.id;
    } else if (originalGeneratedIdRef.current !== null) {
      button.id = originalGeneratedIdRef.current;
    } else {
      button.removeAttribute("id");
    }

    button.setAttribute(
      "data-state",
      resolvedChecked ? "checked" : "unchecked",
    );

    const nextKeys = new Set<string>();
    for (const [key, val] of attrs.dynamicAttrs) {
      button.setAttribute(key, val);
      nextKeys.add(key);
    }
    if (attrs.required !== undefined) {
      if (attrs.required) {
        button.setAttribute("aria-required", "true");
        nextKeys.add("aria-required");
      } else {
        button.removeAttribute("aria-required");
      }
    }
    for (const prevKey of prevDynamicKeysRef.current) {
      if (!nextKeys.has(prevKey)) {
        button.removeAttribute(prevKey);
      }
    }
    prevDynamicKeysRef.current = nextKeys;

    if (attrs.title !== undefined) {
      button.title = attrs.title;
    } else {
      button.removeAttribute("title");
    }
    if (attrs.tabIndex !== undefined) {
      button.tabIndex = attrs.tabIndex;
    } else {
      button.removeAttribute("tabindex");
    }

    const hiddenInput = host.querySelector<HTMLInputElement>(
      'input[type="checkbox"]',
    );
    let valueObserver: MutationObserver | null = null;
    if (hiddenInput) {
      hiddenInput.required = Boolean(attrs.required);
      if (attrs.value !== undefined) {
        const expectedValue = attrs.value;
        const applyValue = () => {
          if (hiddenInput.value !== expectedValue) {
            hiddenInput.value = expectedValue;
          }
          if (hiddenInput.getAttribute("value") !== expectedValue) {
            hiddenInput.setAttribute("value", expectedValue);
          }
        };
        applyValue();
        valueObserver = new MutationObserver(() => {
          applyValue();
        });
        valueObserver.observe(hiddenInput, {
          attributes: true,
          attributeFilter: ["value"],
        });
      }
    }
    return () => {
      valueObserver?.disconnect();
    };
  }, [
    role,
    resolvedChecked,
    syncNonce,
    attrs.id,
    attrs.title,
    attrs.tabIndex,
    attrs.required,
    attrs.value,
    attrs.dynamicAttrs,
    dynamicSignature,
  ]);

  return {
    hostRef,
    resolvedChecked,
    syncNonce,
    handleChange,
    handlePointerDownCapture,
    handlePointerCancelCapture,
    handleClickComplete,
  };
}

function GlassSwitchAdapter({
  GlassSwitch,
  className,
  style,
  size,
  id,
  checked,
  defaultChecked,
  onCheckedChange,
  disabled,
  name,
  onClick,
  onFocus,
  onBlur,
  onKeyDown,
  ref,
  attrs,
}: {
  GlassSwitch: React.ComponentType<LiquidGlassSwitchAdapterProps>;
  className: string | undefined;
  style: React.CSSProperties | undefined;
  size: "sm" | "default";
  id: string | undefined;
  checked: boolean | undefined;
  defaultChecked: boolean | undefined;
  onCheckedChange: ((next: boolean) => void) | undefined;
  disabled: boolean | undefined;
  name: string | undefined;
  onClick: React.MouseEventHandler<HTMLButtonElement> | undefined;
  onFocus: React.FocusEventHandler<HTMLButtonElement> | undefined;
  onBlur: React.FocusEventHandler<HTMLButtonElement> | undefined;
  onKeyDown: React.KeyboardEventHandler<HTMLButtonElement> | undefined;
  ref: React.Ref<HTMLButtonElement> | undefined;
  attrs: GlassControlDomAttributes;
}) {
  const {
    hostRef,
    resolvedChecked,
    syncNonce,
    handleChange,
    handlePointerDownCapture,
    handlePointerCancelCapture,
    handleClickComplete,
  } = useUpstreamGlassControlBridge({
    role: "switch",
    checked,
    defaultChecked,
    onCheckedChange,
    ref,
    attrs: { ...attrs, id },
  });

  return (
    <span
      ref={hostRef}
      className={cn("inline-flex shrink-0 items-center", className)}
      {...(style !== undefined ? { style } : {})}
      onPointerDownCapture={handlePointerDownCapture}
      onPointerCancelCapture={handlePointerCancelCapture}
      onClick={(event) => {
        const target = event.target as HTMLElement | null;
        const button = target?.closest<HTMLButtonElement>(
          'button[role="switch"]',
        );
        if (onClick && button && !button.disabled) {
          onClick(event as unknown as React.MouseEvent<HTMLButtonElement>);
        }
        handleClickComplete();
      }}
      onFocus={
        onFocus
          ? (event) => {
              const target = event.target as HTMLElement | null;
              if (target?.closest('button[role="switch"]')) {
                onFocus(
                  event as unknown as React.FocusEvent<HTMLButtonElement>,
                );
              }
            }
          : undefined
      }
      onBlur={
        onBlur
          ? (event) => {
              const target = event.target as HTMLElement | null;
              if (target?.closest('button[role="switch"]')) {
                onBlur(event as unknown as React.FocusEvent<HTMLButtonElement>);
              }
            }
          : undefined
      }
      onKeyDown={
        onKeyDown
          ? (event) => {
              const target = event.target as HTMLElement | null;
              const button = target?.closest<HTMLButtonElement>(
                'button[role="switch"]',
              );
              if (button && !button.disabled) {
                onKeyDown(
                  event as unknown as React.KeyboardEvent<HTMLButtonElement>,
                );
              }
            }
          : undefined
      }
    >
      <GlassSwitch
        key={syncNonce}
        label=""
        checked={resolvedChecked}
        onChange={handleChange}
        {...(disabled !== undefined ? { disabled } : {})}
        {...(name !== undefined ? { name } : {})}
        size={size === "sm" ? "sm" : "md"}
      />
    </span>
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
  onClick,
  onFocus,
  onBlur,
  onKeyDown,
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
      <GlassSwitchAdapter
        GlassSwitch={GlassSwitch}
        className={className}
        style={style}
        size={size}
        id={id}
        checked={checked}
        defaultChecked={defaultChecked}
        onCheckedChange={onCheckedChange}
        disabled={disabled}
        name={name}
        onClick={onClick}
        onFocus={onFocus}
        onBlur={onBlur}
        onKeyDown={onKeyDown}
        ref={ref}
        attrs={{
          tabIndex: props.tabIndex,
          title: props.title,
          required,
          value: typeof value === "string" ? value : undefined,
          dynamicAttrs: collectDynamicControlAttrs(
            props as Record<string, unknown>,
          ),
        }}
      />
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
      {...(onClick !== undefined ? { onClick } : {})}
      {...(onFocus !== undefined ? { onFocus } : {})}
      {...(onBlur !== undefined ? { onBlur } : {})}
      {...(onKeyDown !== undefined ? { onKeyDown } : {})}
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

function GlassCheckboxAdapter({
  GlassCheckbox,
  className,
  style,
  id,
  checked,
  defaultChecked,
  onCheckedChange,
  disabled,
  name,
  onClick,
  onFocus,
  onBlur,
  onKeyDown,
  ref,
  attrs,
}: {
  GlassCheckbox: React.ComponentType<LiquidGlassCheckboxAdapterProps>;
  className: string | undefined;
  style: React.CSSProperties | undefined;
  id: string | undefined;
  checked: boolean | undefined;
  defaultChecked: boolean | undefined;
  onCheckedChange: ((next: boolean) => void) | undefined;
  disabled: boolean | undefined;
  name: string | undefined;
  onClick: React.MouseEventHandler<HTMLButtonElement> | undefined;
  onFocus: React.FocusEventHandler<HTMLButtonElement> | undefined;
  onBlur: React.FocusEventHandler<HTMLButtonElement> | undefined;
  onKeyDown: React.KeyboardEventHandler<HTMLButtonElement> | undefined;
  ref: React.Ref<HTMLButtonElement> | undefined;
  attrs: GlassControlDomAttributes;
}) {
  const {
    hostRef,
    resolvedChecked,
    syncNonce,
    handleChange,
    handlePointerDownCapture,
    handlePointerCancelCapture,
    handleClickComplete,
  } = useUpstreamGlassControlBridge({
    role: "checkbox",
    checked,
    defaultChecked,
    onCheckedChange,
    ref,
    attrs: { ...attrs, id },
  });
  const shellClass = filterCheckboxShellClasses(className);

  return (
    <span
      ref={hostRef}
      className={cn(
        "inline-flex shrink-0 items-center justify-center",
        shellClass,
      )}
      {...(style !== undefined ? { style } : {})}
      onPointerDownCapture={handlePointerDownCapture}
      onPointerCancelCapture={handlePointerCancelCapture}
      onClick={(event) => {
        const target = event.target as HTMLElement | null;
        const button = target?.closest<HTMLButtonElement>(
          'button[role="checkbox"]',
        );
        if (onClick && button && !button.disabled) {
          onClick(event as unknown as React.MouseEvent<HTMLButtonElement>);
        }
        handleClickComplete();
      }}
      onFocus={
        onFocus
          ? (event) => {
              const target = event.target as HTMLElement | null;
              if (target?.closest('button[role="checkbox"]')) {
                onFocus(
                  event as unknown as React.FocusEvent<HTMLButtonElement>,
                );
              }
            }
          : undefined
      }
      onBlur={
        onBlur
          ? (event) => {
              const target = event.target as HTMLElement | null;
              if (target?.closest('button[role="checkbox"]')) {
                onBlur(event as unknown as React.FocusEvent<HTMLButtonElement>);
              }
            }
          : undefined
      }
      onKeyDown={
        onKeyDown
          ? (event) => {
              const target = event.target as HTMLElement | null;
              const button = target?.closest<HTMLButtonElement>(
                'button[role="checkbox"]',
              );
              if (button && !button.disabled) {
                onKeyDown(
                  event as unknown as React.KeyboardEvent<HTMLButtonElement>,
                );
              }
            }
          : undefined
      }
    >
      <GlassCheckbox
        key={syncNonce}
        label=""
        checked={resolvedChecked}
        onChange={handleChange}
        {...(disabled !== undefined ? { disabled } : {})}
        {...(name !== undefined ? { name } : {})}
        size="sm"
      />
    </span>
  );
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
  onClick,
  onFocus,
  onBlur,
  onKeyDown,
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
    return (
      <GlassCheckboxAdapter
        GlassCheckbox={GlassCheckbox}
        className={className}
        style={style}
        id={id}
        checked={typeof checked === "boolean" ? checked : undefined}
        defaultChecked={
          typeof defaultChecked === "boolean" ? defaultChecked : undefined
        }
        onCheckedChange={
          onCheckedChange ? (next) => onCheckedChange(next) : undefined
        }
        disabled={disabled}
        name={name}
        onClick={onClick}
        onFocus={onFocus}
        onBlur={onBlur}
        onKeyDown={onKeyDown}
        ref={ref}
        attrs={{
          tabIndex: props.tabIndex,
          title: props.title,
          required,
          value: typeof value === "string" ? value : undefined,
          dynamicAttrs: collectDynamicControlAttrs(
            props as Record<string, unknown>,
          ),
        }}
      />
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
      {...(onClick !== undefined ? { onClick } : {})}
      {...(onFocus !== undefined ? { onFocus } : {})}
      {...(onBlur !== undefined ? { onBlur } : {})}
      {...(onKeyDown !== undefined ? { onKeyDown } : {})}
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

/* ── 滑块（Slider） ── */
export interface SliderProps {
  value: number;
  onValueChange: (value: number) => void;
  min?: number | undefined;
  max?: number | undefined;
  step?: number | undefined;
  /** 可选头部标题；留空且 showValue 为 false 时渲染紧凑轨道形态。 */
  label?: string | undefined;
  showValue?: boolean | undefined;
  disabled?: boolean | undefined;
  name?: string | undefined;
  size?: "sm" | "md" | "lg" | undefined;
  color?: string | undefined;
  className?: string | undefined;
  style?: React.CSSProperties | undefined;
  "aria-label"?: string | undefined;
  "aria-labelledby"?: string | undefined;
  "data-testid"?: string | undefined;
}

function GlassSliderAdapter({
  GlassRangeSlider,
  value,
  onValueChange,
  min,
  max,
  step,
  label,
  showValue,
  name,
  size,
  color,
  className,
  style,
  ariaLabel,
  ariaLabelledBy,
  testId,
}: {
  GlassRangeSlider: React.ComponentType<LiquidGlassRangeSliderAdapterProps>;
  value: number;
  onValueChange: (value: number) => void;
  min: number;
  max: number;
  step: number;
  label: string;
  showValue: boolean;
  name: string | undefined;
  size: "sm" | "md" | "lg";
  color: string | undefined;
  className: string | undefined;
  style: React.CSSProperties | undefined;
  ariaLabel: string | undefined;
  ariaLabelledBy: string | undefined;
  testId: string | undefined;
}) {
  const hostRef = React.useRef<HTMLDivElement | null>(null);

  React.useLayoutEffect(() => {
    const input = hostRef.current?.querySelector<HTMLInputElement>(
      'input[type="range"]',
    );
    if (!input) return;
    if (ariaLabel) input.setAttribute("aria-label", ariaLabel);
    if (ariaLabelledBy) input.setAttribute("aria-labelledby", ariaLabelledBy);
    if (testId) input.setAttribute("data-testid", testId);
  }, [ariaLabel, ariaLabelledBy, testId]);

  return (
    <div
      ref={hostRef}
      data-slot="slider"
      data-size={size}
      className={cn("w-full min-w-0 [&>div]:max-w-none", className)}
      {...(style !== undefined ? { style } : {})}
    >
      <GlassRangeSlider
        value={value}
        onChange={onValueChange}
        min={min}
        max={max}
        step={step}
        label={label}
        showValue={showValue}
        size={size}
        {...(name !== undefined ? { name } : {})}
        {...(color !== undefined ? { color } : {})}
      />
    </div>
  );
}

/** 全站唯一滑块原语：液态玻璃模式下委托上游原版 RangeSlider，非玻璃主题使用 --kf-primary 令牌原生滑块。 */
export function Slider({
  value,
  onValueChange,
  min = 0,
  max = 100,
  step = 1,
  label = "",
  showValue = false,
  disabled = false,
  name,
  size = "sm",
  color,
  className,
  style,
  "aria-label": ariaLabel,
  "aria-labelledby": ariaLabelledBy,
  "data-testid": testId,
}: SliderProps) {
  const liquidGlass = useLiquidGlassRuntime();
  const GlassRangeSlider =
    liquidGlass.active && !disabled
      ? liquidGlass.kit?.GlassRangeSlider
      : undefined;

  if (GlassRangeSlider) {
    return (
      <GlassSliderAdapter
        GlassRangeSlider={GlassRangeSlider}
        value={value}
        onValueChange={onValueChange}
        min={min}
        max={max}
        step={step}
        label={label}
        showValue={showValue}
        name={name}
        size={size}
        color={color}
        className={className}
        style={style}
        ariaLabel={ariaLabel ?? (label || undefined)}
        ariaLabelledBy={ariaLabelledBy}
        testId={testId}
      />
    );
  }

  return (
    <div
      data-slot="slider"
      data-size={size}
      className={cn("flex w-full min-w-0 flex-col gap-1.5", className)}
      {...(style !== undefined ? { style } : {})}
    >
      {label || showValue ? (
        <div className="flex items-center justify-between gap-2 text-xs">
          {label ? (
            <span className="font-medium text-[var(--kf-fg)]">{label}</span>
          ) : (
            <span />
          )}
          {showValue ? (
            <span className="font-mono tabular-nums text-[var(--kf-fg-muted)]">
              {value}
            </span>
          ) : null}
        </div>
      ) : null}
      <input
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        disabled={disabled}
        {...(name !== undefined ? { name } : {})}
        {...(ariaLabel !== undefined
          ? { "aria-label": ariaLabel }
          : label
            ? { "aria-label": label }
            : {})}
        {...(ariaLabelledBy !== undefined
          ? { "aria-labelledby": ariaLabelledBy }
          : {})}
        {...(testId !== undefined ? { "data-testid": testId } : {})}
        onChange={(event) => onValueChange(Number(event.target.value))}
        className={cn(
          "h-1.5 w-full min-w-0 cursor-pointer accent-[var(--kf-primary)] disabled:cursor-not-allowed disabled:opacity-50",
          size === "lg" && "h-2",
        )}
      />
    </div>
  );
}

/* ── 日期时间滚轮（DateReel） ── */
export interface DateReelProps {
  mode?: "datetime" | "date" | "time" | undefined;
  value?: string | null | undefined;
  defaultValue?: string | null | undefined;
  onValueChange?: ((value: string | null) => void) | undefined;
  min?: string | undefined;
  max?: string | undefined;
  hourCycle?: 12 | 24 | undefined;
  locale?: string | undefined;
  minuteStep?: 1 | 5 | 10 | 15 | 30 | undefined;
  disabled?: boolean | undefined;
  readOnly?: boolean | undefined;
  required?: boolean | undefined;
  name?: string | undefined;
  "aria-label"?: string | undefined;
  className?: string | undefined;
}

/** 多主题日期与时间选择器：液态玻璃模式下委托上游原版 GlassDateReel 滚轮，其他主题使用统一表单输入样式。 */
export function DateReel({
  mode = "datetime",
  value,
  defaultValue,
  onValueChange,
  min,
  max,
  hourCycle,
  locale,
  minuteStep,
  disabled,
  readOnly,
  required,
  name,
  "aria-label": ariaLabel,
  className,
}: DateReelProps) {
  const extended = useLiquidGlassExtendedRuntime(true);
  const GlassDateReel = extended.active
    ? extended.kit?.GlassDateReel
    : undefined;

  if (GlassDateReel) {
    return (
      <GlassDateReel
        mode={mode}
        {...(value !== undefined ? { value } : {})}
        {...(defaultValue !== undefined ? { defaultValue } : {})}
        {...(onValueChange !== undefined ? { onValueChange } : {})}
        {...(min !== undefined ? { min } : {})}
        {...(max !== undefined ? { max } : {})}
        {...(hourCycle !== undefined ? { hourCycle } : {})}
        {...(locale !== undefined ? { locale } : {})}
        {...(minuteStep !== undefined ? { minuteStep } : {})}
        {...(disabled !== undefined ? { disabled } : {})}
        {...(readOnly !== undefined ? { readOnly } : {})}
        {...(required !== undefined ? { required } : {})}
        {...(name !== undefined ? { name } : {})}
        {...(ariaLabel !== undefined ? { "aria-label": ariaLabel } : {})}
        {...(className !== undefined ? { className } : {})}
      />
    );
  }

  const inputType = mode === "datetime" ? "datetime-local" : mode;
  return (
    <input
      data-slot="date-reel"
      type={inputType}
      {...(value !== undefined ? { value: value ?? "" } : {})}
      {...(defaultValue !== undefined
        ? { defaultValue: defaultValue ?? "" }
        : {})}
      onChange={(event) => onValueChange?.(event.target.value || null)}
      {...(min !== undefined ? { min } : {})}
      {...(max !== undefined ? { max } : {})}
      {...(disabled !== undefined ? { disabled } : {})}
      {...(readOnly !== undefined ? { readOnly } : {})}
      {...(required !== undefined ? { required } : {})}
      {...(name !== undefined ? { name } : {})}
      {...(ariaLabel !== undefined ? { "aria-label": ariaLabel } : {})}
      className={cn(inputVariants({ size: "default" }), className)}
    />
  );
}
