"use client";

import * as React from "react";

export interface LiquidGlassLookOptions {
  amount?: number;
  color?: string;
  adaptive?: boolean;
}

export interface LiquidGlassLayerAdapterProps {
  surface?: "liquid" | "frosted" | "hybrid" | "clear";
  darkSurface?: "liquid" | "frosted" | "hybrid";
  material?: "clear" | "tinted";
  look?: LiquidGlassLookOptions;
  floating?: boolean;
  swell?: boolean;
  flash?: number;
  pull?: boolean;
  restHeight?: number;
  disabled?: boolean;
  live?: boolean;
  tint?: number;
  blur?: number;
  optics?: Record<string, unknown>;
}

export interface LiquidGlassCardAdapterProps
  extends Omit<React.HTMLAttributes<HTMLDivElement>, "className"> {
  children?: React.ReactNode;
  material?: "clear" | "tinted";
  surface?: "frosted" | "clear" | "liquid" | "hybrid";
  tintAmount?: "clear" | "default" | "tinted" | number;
  tintColor?: string;
  adaptive?: boolean;
  tint?: number;
  blur?: number;
  live?: boolean;
  optics?: Record<string, unknown>;
  className?: string;
}

export interface LiquidGlassLensAdapterProps {
  value: string | number | null;
  orientation?: "horizontal" | "vertical";
  disabled?: boolean;
  surface?: "liquid" | "frosted" | "hybrid";
}

export interface LiquidGlassSwitchAdapterProps {
  checked?: boolean;
  onChange?: (checked: boolean) => void;
  label?: string;
  description?: string;
  theme?: "light" | "dark";
  color?: string;
  size?: "sm" | "md" | "lg";
  labelSide?: "left" | "right";
  disabled?: boolean;
  name?: string;
  lensScale?: number;
  refraction?: number;
  knobBounce?: number;
}

export interface LiquidGlassCheckboxAdapterProps {
  checked?: boolean;
  onChange?: (checked: boolean) => void;
  label?: string;
  description?: string;
  theme?: "light" | "dark";
  color?: string;
  shape?: "rounded" | "circle";
  size?: "sm" | "md" | "lg";
  disabled?: boolean;
  name?: string;
  swell?: number;
}

export interface LiquidGlassSurfaceCardPreset {
  surface: "liquid" | "frosted" | "hybrid";
  tint: number;
  blur: number;
  optics: Record<string, unknown>;
}

export interface LiquidGlassPopupHandle {
  setTrigger: (canvas: HTMLCanvasElement | null) => () => void;
  setPanel: (
    canvas: HTMLCanvasElement | null,
    hold: HTMLElement | null,
    cardShadow: HTMLElement | null,
  ) => () => void;
  setTempo: (next: "default" | "quick" | undefined) => void;
  setSurface: (next: "liquid" | "frosted" | "hybrid") => void;
}

export interface LiquidGlassMenuAdapterProps {
  children?: React.ReactNode;
  open?: boolean;
  defaultOpen?: boolean;
  onOpenChange?: (open: boolean) => void;
  modal?: boolean | "pointer";
  loop?: boolean;
  tempo?: "default" | "quick";
  surface?: "liquid" | "frosted" | "hybrid";
}

export interface LiquidGlassMenuTriggerAdapterProps {
  children?: React.ReactNode;
  asChild?: boolean;
  className?: string;
  disabled?: boolean;
  [key: string]: unknown;
}

export interface LiquidGlassMenuContentAdapterProps {
  children?: React.ReactNode;
  className?: string;
  side?: "top" | "right" | "bottom" | "left";
  align?: "start" | "center" | "end";
  sideOffset?: number;
  alignOffset?: number;
  collisionPadding?: number;
  [key: string]: unknown;
}

export interface LiquidGlassMenuItemAdapterProps {
  children?: React.ReactNode;
  className?: string;
  label?: string;
  disabled?: boolean;
  destructive?: boolean;
  closeOnSelect?: boolean;
  onSelect?: (event: Event) => void;
  [key: string]: unknown;
}

export interface LiquidGlassMenuCheckboxItemAdapterProps {
  children?: React.ReactNode;
  className?: string;
  value: string;
  label?: string;
  disabled?: boolean;
  checked?: boolean;
  defaultChecked?: boolean;
  onCheckedChange?: (checked: boolean) => void;
  closeOnSelect?: boolean;
  [key: string]: unknown;
}

export interface LiquidGlassMenuRadioGroupAdapterProps {
  children?: React.ReactNode;
  className?: string;
  value?: string;
  defaultValue?: string;
  onValueChange?: (value: string, details?: { cancel?: () => void }) => void;
  [key: string]: unknown;
}

export interface LiquidGlassMenuRadioItemAdapterProps {
  children?: React.ReactNode;
  className?: string;
  value: string;
  label?: string;
  disabled?: boolean;
  closeOnSelect?: boolean;
  [key: string]: unknown;
}

export interface LiquidGlassMenuSubAdapterProps {
  children?: React.ReactNode;
  open?: boolean;
  defaultOpen?: boolean;
  onOpenChange?: (open: boolean) => void;
}

export interface LiquidGlassMenuSubTriggerAdapterProps {
  children?: React.ReactNode;
  className?: string;
  disabled?: boolean;
  [key: string]: unknown;
}

export interface LiquidGlassRangeSliderAdapterProps {
  value?: number;
  onChange?: (value: number) => void;
  min?: number;
  max?: number;
  step?: number;
  label?: string;
  name?: string;
  theme?: "light" | "dark";
  color?: string;
  size?: "sm" | "md" | "lg" | "xl";
  showValue?: boolean;
}

export interface LiquidGlassBadgeAdapterProps {
  children: string;
  dotColor?: string;
  speed?: number;
  tint?: number;
  className?: string;
}

export interface LiquidGlassButtonGroupAdapterProps
  extends Omit<React.HTMLAttributes<HTMLDivElement>, "children" | "className"> {
  children?: React.ReactNode;
  orientation?: "horizontal" | "vertical";
  size?: "sm" | "md" | "lg";
  material?: "clear" | "tinted";
  surface?: "liquid" | "frosted" | "hybrid";
  tint?: number;
  disabled?: boolean;
  loop?: boolean;
  tempo?: "default" | "quick";
  className?: string;
}

export interface LiquidGlassButtonGroupItemAdapterProps
  extends Omit<
    React.ButtonHTMLAttributes<HTMLButtonElement>,
    "children" | "className"
  > {
  children?: React.ReactNode;
  asChild?: boolean;
  reveal?: string;
  className?: string;
}

export interface LiquidGlassButtonGroupSeparatorAdapterProps {
  className?: string;
}

export interface LiquidGlassButtonGroupTextAdapterProps
  extends Omit<
    React.HTMLAttributes<HTMLSpanElement>,
    "children" | "className"
  > {
  children?: React.ReactNode;
  className?: string;
}

export interface LiquidGlassDropdownMenuAdapterProps {
  children?: React.ReactNode;
  open?: boolean;
  defaultOpen?: boolean;
  onOpenChange?: (open: boolean) => void;
  modal?: boolean | "pointer";
  over?: "center" | "edge";
  from?: "top" | "bottom";
  tempo?: "default" | "quick";
  surface?: "liquid" | "frosted" | "hybrid";
}

export interface LiquidGlassPopoverAdapterProps {
  children?: React.ReactNode;
  open?: boolean;
  defaultOpen?: boolean;
  onOpenChange?: (open: boolean) => void;
  modal?: boolean | "trap-focus";
  from?: "top" | "bottom";
  tempo?: "default" | "quick";
  surface?: "liquid" | "frosted" | "hybrid";
}

export interface LiquidGlassPopoverTriggerAdapterProps {
  children?: React.ReactNode;
  className?: string;
  disabled?: boolean;
  [key: string]: unknown;
}

export interface LiquidGlassPopoverContentAdapterProps {
  children?: React.ReactNode;
  className?: string;
  over?: "center" | "edge";
  side?: "top" | "bottom";
  align?: "start" | "center" | "end";
  sideOffset?: number;
  [key: string]: unknown;
}

export interface LiquidGlassPopoverCloseAdapterProps {
  children?: React.ReactNode;
  variant?: "quiet" | "solid";
  className?: string;
  onClick?: React.MouseEventHandler<HTMLButtonElement>;
  [key: string]: unknown;
}

export interface LiquidGlassSelectOption {
  value: string;
  label: React.ReactNode;
  disabled?: boolean;
  group?: string;
}

export interface LiquidGlassSelectAdapterProps {
  label: React.ReactNode;
  options: LiquidGlassSelectOption[];
  value?: string | null;
  defaultValue?: string | null;
  onValueChange?: (value: string | null) => void;
  placeholder?: string;
  search?: string;
  empty?: React.ReactNode;
  disabled?: boolean;
  name?: string;
  tempo?: "default" | "quick";
  surface?: "liquid" | "frosted" | "hybrid";
  className?: string;
}

export interface LiquidGlassToasterAdapterProps {
  side?: "top" | "bottom";
  align?: "start" | "center" | "end";
  maxVisible?: number;
  gather?: boolean;
  offset?: number;
  title?: React.ReactNode;
  labels?: { less?: string; clear?: string };
  expanded?: boolean;
  className?: string;
  "aria-label"?: string;
}

export interface LiquidGlassToastActionSpec {
  label: string;
  onAction: () => unknown;
}

export interface LiquidGlassToastOptions {
  description?: React.ReactNode;
  duration?: number;
  action?: LiquidGlassToastActionSpec;
}

export interface LiquidGlassToastApi {
  (title: React.ReactNode, options?: LiquidGlassToastOptions): string;
  success: (
    title: React.ReactNode,
    options?: LiquidGlassToastOptions,
  ) => string;
  info: (title: React.ReactNode, options?: LiquidGlassToastOptions) => string;
  warning: (
    title: React.ReactNode,
    options?: LiquidGlassToastOptions,
  ) => string;
  error: (title: React.ReactNode, options?: LiquidGlassToastOptions) => string;
  loading: (
    title: React.ReactNode,
    options?: LiquidGlassToastOptions,
  ) => string;
  dismiss: (id?: string) => void;
}

export interface LiquidGlassSearchItem {
  value: string;
  label: string;
  description?: string;
  icon?: React.ReactNode;
  keywords?: string[];
  disabled?: boolean;
}

export interface LiquidGlassSearchLayer {
  value: string;
  label: string;
  icon: React.ReactNode;
  items?: LiquidGlassSearchItem[];
  search?: (
    query: string,
    signal: AbortSignal,
  ) => Promise<LiquidGlassSearchItem[]>;
}

export interface LiquidGlassSearchAdapterProps {
  layers: LiquidGlassSearchLayer[];
  label: string;
  placeholder?: string;
  onAction?: (
    item: LiquidGlassSearchItem,
    layer: LiquidGlassSearchLayer,
  ) => unknown;
  onQueryChange?: (query: string) => void;
  defaultLayer?: string | null;
  onLayerChange?: (layer: string | null) => void;
  layersAfter?: number;
  arrive?: boolean;
  empty?: React.ReactNode;
  limit?: number;
  material?: "clear" | "tinted";
  surface?: "liquid" | "frosted" | "hybrid";
  tint?: number;
  blur?: number;
  optics?: Record<string, unknown>;
  tempo?: "default" | "quick";
  className?: string;
}

export interface LiquidGlassAccordionAdapterProps {
  children?: React.ReactNode;
  className?: string;
  variant?: "pills" | "tiles";
  bounce?: boolean;
  tempo?: "default" | "quick";
  value?: string[];
  defaultValue?: string[];
  onValueChange?: (value: string[]) => void;
  multiple?: boolean;
  collapsible?: boolean;
  disabled?: boolean;
}

export interface LiquidGlassDialogAdapterProps {
  children?: React.ReactNode;
  alert?: boolean;
  open?: boolean;
  defaultOpen?: boolean;
  onOpenChange?: (open: boolean) => void;
  modal?: boolean | "trap-focus";
}

export interface LiquidGlassDialogContentAdapterProps {
  children?: React.ReactNode;
  className?: string;
  dim?: number;
  inline?: boolean;
  [key: string]: unknown;
}

export interface LiquidGlassDialogCloseAdapterProps {
  children?: React.ReactNode;
  variant?: "quiet" | "solid" | "destructive";
  className?: string;
  type?: "button" | "submit" | "reset";
  disabled?: boolean;
  action?: () => unknown;
  onClick?: React.MouseEventHandler<HTMLButtonElement>;
  [key: string]: unknown;
}

export interface LiquidGlassActionButtonAdapterProps {
  children: React.ReactNode;
  onAction: () => unknown;
  onActionError?: (error: unknown) => void;
  pendingLabel?: React.ReactNode;
  successLabel?: React.ReactNode;
  errorLabel?: React.ReactNode;
  resetAfter?: number;
  resetKey?: unknown;
  material?: "clear" | "tinted";
  surface?: "liquid" | "frosted" | "hybrid";
  size?: "sm" | "md" | "lg";
  sweep?:
    | boolean
    | {
        change?: () => unknown;
        from?: "top" | "bottom" | "left" | "right" | "center";
        colors?: readonly string[] | null;
      };
  disabled?: boolean;
  className?: string;
  "aria-label"?: string;
  "data-testid"?: string;
}

export interface LiquidGlassSlideToConfirmAdapterProps {
  children: string;
  onConfirm: () => unknown;
  onConfirmError?: (error: unknown) => void;
  pendingLabel?: string;
  successLabel?: string;
  errorLabel?: string;
  threshold?: number;
  resetAfter?: number;
  hint?: boolean;
  shimmer?: boolean;
  icon?: React.ReactNode;
  size?: "sm" | "md" | "lg" | "xl";
  fillClassName?: string;
  fill?: boolean;
  disabled?: boolean;
  className?: string;
}

export interface LiquidGlassTabBarItem<T extends string = string> {
  value: T;
  label: string;
  icon: React.ReactNode;
  disabled?: boolean;
}

export interface LiquidGlassTabBarAdapterProps<T extends string = string> {
  items: readonly LiquidGlassTabBarItem<T>[];
  value?: T;
  defaultValue?: T;
  onValueChange?: (value: T) => void;
  "aria-label": string;
  surface?: "liquid" | "frosted" | "hybrid";
  lens?: "frosted" | "liquid";
  className?: string;
  children?: React.ReactNode;
}

export interface LiquidGlassDateReelAdapterProps {
  mode?: "datetime" | "date" | "time";
  value?: string | null;
  defaultValue?: string | null;
  onValueChange?: (value: string | null) => void;
  min?: string;
  max?: string;
  hourCycle?: 12 | 24;
  locale?: string;
  minuteStep?: 1 | 5 | 10 | 15 | 30;
  intro?: boolean;
  disabled?: boolean;
  readOnly?: boolean;
  required?: boolean;
  name?: string;
  "aria-label"?: string;
  className?: string;
}

export interface LiquidGlassSweepOptions {
  at: { x: number; y: number };
  keep?: Element;
  under?: Element | null;
  span?: number;
  above?: number;
  change: () => unknown;
  work: Promise<unknown>;
  from?: "top" | "bottom" | "left" | "right" | "center";
  colors?: readonly string[] | null;
}

export interface LiquidGlassRuntimeKit {
  getGlassEngine?: () => { prepare: () => void } | null;
  setGlassTempo?: (tempo: "default" | "quick") => void;
  GlassLayer: React.ComponentType<LiquidGlassLayerAdapterProps>;
  GlassLens: React.ComponentType<LiquidGlassLensAdapterProps>;
  GlassCard?: React.ComponentType<LiquidGlassCardAdapterProps>;
  GlassButtonGroup?: React.ComponentType<LiquidGlassButtonGroupAdapterProps>;
  GlassButtonGroupItem?: React.ComponentType<LiquidGlassButtonGroupItemAdapterProps>;
  GlassButtonGroupSeparator?: React.ComponentType<LiquidGlassButtonGroupSeparatorAdapterProps>;
  GlassButtonGroupText?: React.ComponentType<LiquidGlassButtonGroupTextAdapterProps>;
  GlassSwitch: React.ComponentType<LiquidGlassSwitchAdapterProps>;
  GlassCheckbox?: React.ComponentType<LiquidGlassCheckboxAdapterProps>;
  GlassRangeSlider?: React.ComponentType<LiquidGlassRangeSliderAdapterProps>;
  GlassBadge?: React.ComponentType<LiquidGlassBadgeAdapterProps>;
  GlassStyles?: React.ComponentType;
  SURFACE_CARD?: LiquidGlassSurfaceCardPreset;
  GlassPopupContext?: React.Context<LiquidGlassPopupHandle | null>;
  GlassPopupAnchor?: React.ComponentType<{ popup: LiquidGlassPopupHandle }>;
  GlassMenu?: React.ComponentType<LiquidGlassMenuAdapterProps>;
  GlassMenuTrigger?: React.ComponentType<LiquidGlassMenuTriggerAdapterProps>;
  GlassMenuContent?: React.ComponentType<LiquidGlassMenuContentAdapterProps>;
  GlassMenuItem?: React.ComponentType<LiquidGlassMenuItemAdapterProps>;
  GlassMenuCheckboxItem?: React.ComponentType<LiquidGlassMenuCheckboxItemAdapterProps>;
  GlassMenuRadioGroup?: React.ComponentType<LiquidGlassMenuRadioGroupAdapterProps>;
  GlassMenuRadioItem?: React.ComponentType<LiquidGlassMenuRadioItemAdapterProps>;
  GlassMenuGroup?: React.ComponentType<{
    children?: React.ReactNode;
    className?: string;
  }>;
  GlassMenuLabel?: React.ComponentType<{
    children?: React.ReactNode;
    className?: string;
  }>;
  GlassMenuSeparator?: React.ComponentType<{ className?: string }>;
  GlassMenuShortcut?: React.ComponentType<{
    children?: React.ReactNode;
    className?: string;
  }>;
  GlassMenuSub?: React.ComponentType<LiquidGlassMenuSubAdapterProps>;
  GlassMenuSubTrigger?: React.ComponentType<LiquidGlassMenuSubTriggerAdapterProps>;
  GlassMenuSubContent?: React.ComponentType<LiquidGlassMenuContentAdapterProps>;
  GlassDropdownMenu?: React.ComponentType<LiquidGlassDropdownMenuAdapterProps>;
  GlassDropdownMenuTrigger?: React.ComponentType<LiquidGlassMenuTriggerAdapterProps>;
  GlassDropdownMenuContent?: React.ComponentType<LiquidGlassMenuContentAdapterProps>;
  GlassDropdownMenuItem?: React.ComponentType<LiquidGlassMenuItemAdapterProps>;
  GlassDropdownMenuSeparator?: React.ComponentType<{ className?: string }>;
  GlassPopover?: React.ComponentType<LiquidGlassPopoverAdapterProps>;
  GlassPopoverTrigger?: React.ComponentType<LiquidGlassPopoverTriggerAdapterProps>;
  GlassPopoverContent?: React.ComponentType<LiquidGlassPopoverContentAdapterProps>;
  GlassPopoverTitle?: React.ComponentType<{
    children?: React.ReactNode;
    className?: string;
  }>;
  GlassPopoverDescription?: React.ComponentType<{
    children?: React.ReactNode;
    className?: string;
  }>;
  GlassPopoverClose?: React.ComponentType<LiquidGlassPopoverCloseAdapterProps>;
  GlassSelect?: React.ComponentType<LiquidGlassSelectAdapterProps>;
  GlassToaster?: React.ComponentType<LiquidGlassToasterAdapterProps>;
  glassToast?: LiquidGlassToastApi;
}

export interface LiquidGlassExtendedKit {
  GlassSearch?: React.ComponentType<LiquidGlassSearchAdapterProps>;
  GlassAccordion?: React.ComponentType<LiquidGlassAccordionAdapterProps>;
  GlassAccordionList?: React.ComponentType<{
    children?: React.ReactNode;
    className?: string;
  }>;
  GlassAccordionItem?: React.ComponentType<{
    value: string;
    disabled?: boolean;
    children?: React.ReactNode;
    className?: string;
  }>;
  GlassAccordionTrigger?: React.ComponentType<{
    children?: React.ReactNode;
    className?: string;
  }>;
  GlassAccordionContent?: React.ComponentType<{
    children?: React.ReactNode;
    className?: string;
  }>;
  GlassDialog?: React.ComponentType<LiquidGlassDialogAdapterProps>;
  GlassDialogContent?: React.ComponentType<LiquidGlassDialogContentAdapterProps>;
  GlassDialogTitle?: React.ComponentType<{
    children?: React.ReactNode;
    className?: string;
  }>;
  GlassDialogDescription?: React.ComponentType<{
    children?: React.ReactNode;
    className?: string;
  }>;
  GlassDialogFooter?: React.ComponentType<{
    children?: React.ReactNode;
    stack?: boolean;
    className?: string;
  }>;
  GlassDialogClose?: React.ComponentType<LiquidGlassDialogCloseAdapterProps>;
  GlassActionButton?: React.ComponentType<LiquidGlassActionButtonAdapterProps>;
  GlassSlideToConfirm?: React.ComponentType<LiquidGlassSlideToConfirmAdapterProps>;
  GlassTabBar?: React.ComponentType<LiquidGlassTabBarAdapterProps>;
  GlassTabBarPanel?: React.ComponentType<{
    value: string;
    children?: React.ReactNode;
    className?: string;
  }>;
  GlassDateReel?: React.ComponentType<LiquidGlassDateReelAdapterProps>;
  sweepPage?: (options: LiquidGlassSweepOptions) => boolean;
  sweepFrom?: (
    pressed: Element,
    from?: "top" | "bottom" | "left" | "right" | "center",
  ) => {
    at: { x: number; y: number };
    keep?: Element;
    under?: Element | null;
    span?: number;
    above?: number;
    from?: "top" | "bottom" | "left" | "right" | "center";
  };
  warmSweep?: () => void;
}

type LiquidGlassLoader = () => Promise<LiquidGlassRuntimeKit>;
type LiquidGlassExtendedLoader = () => Promise<LiquidGlassExtendedKit>;

let activeSnapshot = false;
let notifiedActiveSnapshot = false;
let loadedKit: LiquidGlassRuntimeKit | null = null;
let loadPromise: Promise<void> | null = null;
const glassToasterOwners: symbol[] = [];
const glassToasterOwnerListeners = new Set<() => void>();

function notifyGlassToasterOwners(): void {
  for (const listener of glassToasterOwnerListeners) {
    listener();
  }
}

function subscribeGlassToasterOwners(listener: () => void): () => void {
  glassToasterOwnerListeners.add(listener);
  return () => {
    glassToasterOwnerListeners.delete(listener);
  };
}

function getActiveGlassToasterOwner(): symbol | null {
  return glassToasterOwners[0] ?? null;
}

function getServerGlassToasterOwner(): symbol | null {
  return null;
}
let registeredLoader: LiquidGlassLoader | null = null;
let loadedExtendedKit: LiquidGlassExtendedKit | null = null;
let loadExtendedPromise: Promise<LiquidGlassExtendedKit | null> | null = null;
let registeredExtendedLoader: LiquidGlassExtendedLoader | null = null;
let stopObserving: (() => void) | null = null;
const listeners = new Set<() => void>();

function notifyListeners(): void {
  for (const listener of listeners) {
    listener();
  }
}

const HW_WEBGL2_CACHE_KEY = "kf-webgl2-hw-v1";
const SOFTWARE_GPU_RENDERER_RE =
  /swiftshader|llvmpipe|softpipe|software|basic render driver|warp|mesa offscreen|gdi generic/i;

let hardwareWebglChecked = false;
let hardwareWebglSupported = true;

function readCachedHardwareWebglFlag(): boolean | null {
  if (typeof window === "undefined") return null;
  try {
    const cached = window.sessionStorage.getItem(HW_WEBGL2_CACHE_KEY);
    if (cached === "on") return true;
    if (cached === "off") return false;
  } catch {
    // 隐私模式或禁用 storage 时跳过缓存
  }
  return null;
}

function commitHardwareWebglFlag(supported: boolean): boolean {
  hardwareWebglChecked = true;
  hardwareWebglSupported = supported;
  const flag = supported ? "on" : "off";
  if (
    typeof document !== "undefined" &&
    document.documentElement.dataset.kfWebglHw !== flag
  ) {
    document.documentElement.dataset.kfWebglHw = flag;
  }
  if (typeof window !== "undefined") {
    try {
      window.sessionStorage.setItem(HW_WEBGL2_CACHE_KEY, flag);
    } catch {
      // 隐私模式或禁用 storage 时忽略写入
    }
  }
  return supported;
}

/**
 * 检测浏览器是否具备硬件加速 WebGL2（排除 SwiftShader / llvmpipe / WARP 等纯 CPU 软件渲染器）。
 * 仅在主题实际进入液态玻璃模式时惰性探测一次并写入 sessionStorage，非玻璃主题零 WebGL 上下文开销。
 */
export function hasHardwareWebGL2(): boolean {
  if (typeof document === "undefined") return false;
  if (hardwareWebglChecked) return hardwareWebglSupported;
  const cached = readCachedHardwareWebglFlag();
  if (cached !== null) {
    return commitHardwareWebglFlag(cached);
  }
  // 无 WebGL2 宿主（如 jsdom 单元测试环境）保持原行为，由上游引擎自行降级，不阻断组件结构测试。
  if (typeof WebGL2RenderingContext === "undefined") {
    hardwareWebglChecked = true;
    hardwareWebglSupported = true;
    return true;
  }
  let supported = true;
  try {
    const canvas = document.createElement("canvas");
    const gl = canvas.getContext("webgl2", {
      failIfMajorPerformanceCaveat: true,
      alpha: true,
      antialias: false,
      depth: false,
      stencil: false,
    });
    if (!gl) {
      supported = false;
    } else {
      const dbg = gl.getExtension("WEBGL_debug_renderer_info");
      if (dbg) {
        const renderer = String(
          gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) || "",
        );
        if (SOFTWARE_GPU_RENDERER_RE.test(renderer)) {
          supported = false;
        }
      }
      gl.getExtension("WEBGL_lose_context")?.loseContext();
    }
  } catch {
    supported = false;
  }
  return commitHardwareWebglFlag(supported);
}

/** 仅供单元测试重置硬件 WebGL2 探测缓存。 */
export function resetLiquidGlassHardwareProbeForTest(): void {
  hardwareWebglChecked = false;
  hardwareWebglSupported = true;
  if (typeof document !== "undefined") {
    delete document.documentElement.dataset.kfWebglHw;
  }
  if (typeof window !== "undefined") {
    try {
      window.sessionStorage.removeItem(HW_WEBGL2_CACHE_KEY);
    } catch {
      // 忽略 storage 不可用
    }
  }
}

/** 窗口和控件共用材质优先级。渐变由页面绘制，窗口使用不透明底色。 */
function readDocumentMaterial(): "liquid" | "frosted" | "solid" {
  const root = document.documentElement;
  const surface = root.getAttribute("data-kf-surface");
  if (surface) {
    return surface === "liquid" || surface === "frosted" ? surface : "solid";
  }
  const pack =
    root.getAttribute("data-kf-pack") || root.getAttribute("data-ui-theme");
  if (pack === "liquid-glass") return "liquid";
  if (pack === "frosted-glass") return "frosted";
  return "solid";
}

export function observeDocumentMaterial(
  onChange: (material: ReturnType<typeof readDocumentMaterial>) => void,
): () => void {
  let current = readDocumentMaterial();
  const observer = new MutationObserver(() => {
    const next = readDocumentMaterial();
    if (next === current) return;
    current = next;
    onChange(next);
  });
  observer.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ["data-kf-pack", "data-kf-surface", "data-ui-theme"],
  });
  onChange(current);
  return () => observer.disconnect();
}

export function isLiquidGlassDocumentActive(): boolean {
  return (
    typeof document !== "undefined" &&
    readDocumentMaterial() === "liquid" &&
    hasHardwareWebGL2()
  );
}

function triggerLoadIfNeeded(active = activeSnapshot): void {
  if (!active || loadedKit || loadPromise || !registeredLoader) {
    return;
  }
  const loader = registeredLoader;
  loadPromise = loader()
    .then((mod) => {
      loadedKit = mod;
      // 统一启用敏捷动效节奏（弹出约 250ms、收回约 200ms），并在点击前预编译链接 FACE 着色器消除首帧卡顿。
      mod.setGlassTempo?.("quick");
      mod.getGlassEngine?.()?.prepare();
      notifyListeners();
      // 仅在浏览器空闲时预取扩展包（⌘K 命令搜索 / ConfirmDialog），消除首次打开中途卸载重挂与丢字。
      if (
        typeof window !== "undefined" &&
        typeof WebGL2RenderingContext !== "undefined" &&
        registeredExtendedLoader &&
        !loadedExtendedKit &&
        !loadExtendedPromise
      ) {
        const idle = (
          window as unknown as {
            requestIdleCallback?: (
              cb: () => void,
              opts?: { timeout: number },
            ) => number;
          }
        ).requestIdleCallback;
        const preload = () => {
          if (isLiquidGlassDocumentActive()) {
            void triggerExtendedLoadIfNeeded();
          }
        };
        if (typeof idle === "function") {
          idle(preload, { timeout: 1500 });
        } else {
          window.setTimeout(preload, 800);
        }
      }
    })
    .catch(() => {
      // 加载失败时保持 CSS 磨砂回退，允许后续重试。
      loadPromise = null;
    });
}

function syncActiveFromDocument(): void {
  const next = isLiquidGlassDocumentActive();
  activeSnapshot = next;
  if (next !== notifiedActiveSnapshot) {
    notifiedActiveSnapshot = next;
    notifyListeners();
  }
  if (next) {
    triggerLoadIfNeeded(true);
  }
}

function ensureObserver(): void {
  if (typeof document === "undefined" || stopObserving) return;
  stopObserving = observeDocumentMaterial(syncActiveFromDocument);
}

function subscribe(listener: () => void): () => void {
  ensureObserver();
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0 && stopObserving) {
      stopObserving();
      stopObserving = null;
    }
  };
}

let cachedSnapshot: { active: boolean; kit: LiquidGlassRuntimeKit | null } = {
  active: false,
  kit: null,
};

function getClientSnapshot(): {
  active: boolean;
  kit: LiquidGlassRuntimeKit | null;
} {
  const active = isLiquidGlassDocumentActive();
  if (active) {
    triggerLoadIfNeeded(true);
  }
  if (cachedSnapshot.active !== active || cachedSnapshot.kit !== loadedKit) {
    cachedSnapshot = { active, kit: loadedKit };
  }
  return cachedSnapshot;
}

const SERVER_SNAPSHOT: { active: boolean; kit: LiquidGlassRuntimeKit | null } =
  {
    active: false,
    kit: null,
  };

function getServerSnapshot(): {
  active: boolean;
  kit: LiquidGlassRuntimeKit | null;
} {
  return SERVER_SNAPSHOT;
}

/**
 * 注册液态玻璃按需加载器（通常由应用根 Provider 注入 `() => import("@kenfutwork/ui/liquid-glass")`）。
 * 未切换到液态玻璃主题时不会执行该加载器，保持零首屏包体与零 WebGL2 占用。
 */
export function registerLiquidGlassLoader(loader: LiquidGlassLoader): void {
  registeredLoader = loader;
  if (typeof document !== "undefined") {
    activeSnapshot = isLiquidGlassDocumentActive();
    if (activeSnapshot) {
      triggerLoadIfNeeded();
    }
  }
}

/** 读取当前是否处于液态玻璃模式及已按需加载的 WebGL2 光学运行时。 */
export function useLiquidGlassRuntime(): {
  active: boolean;
  kit: LiquidGlassRuntimeKit | null;
} {
  return React.useSyncExternalStore(
    subscribe,
    getClientSnapshot,
    getServerSnapshot,
  );
}

function triggerExtendedLoadIfNeeded(): Promise<LiquidGlassExtendedKit | null> {
  if (!isLiquidGlassDocumentActive()) return Promise.resolve(null);
  if (loadedExtendedKit) return Promise.resolve(loadedExtendedKit);
  if (loadExtendedPromise) return loadExtendedPromise;
  if (!registeredExtendedLoader) return Promise.resolve(null);
  const loader = registeredExtendedLoader;
  loadExtendedPromise = loader()
    .then((mod) => {
      loadedExtendedKit = mod;
      notifyListeners();
      return mod;
    })
    .catch(() => {
      loadExtendedPromise = null;
      return null;
    });
  return loadExtendedPromise;
}

/**
 * 注册液态玻璃高级组件按需加载器（通常注入 `() => import("@kenfutwork/ui/liquid-glass-lab")`）。
 * 仅当搜索、手风琴、时间滚轮、确认滑块、动作按钮或页面扫光实际渲染/触发时才按需加载，与核心包共享同一 WebGL2 引擎。
 */
export function registerLiquidGlassExtendedLoader(
  loader: LiquidGlassExtendedLoader,
): void {
  registeredExtendedLoader = loader;
}

/** 供命令式动效（如全屏主题扫光）按需获取扩展液态玻璃运行时；非液态玻璃模式下不触发加载。 */
export function loadLiquidGlassExtendedKit(): Promise<LiquidGlassExtendedKit | null> {
  syncActiveFromDocument();
  return triggerExtendedLoadIfNeeded();
}

let cachedExtendedSnapshot: {
  active: boolean;
  kit: LiquidGlassExtendedKit | null;
} = {
  active: false,
  kit: null,
};

function getExtendedClientSnapshot(): {
  active: boolean;
  kit: LiquidGlassExtendedKit | null;
} {
  const active = isLiquidGlassDocumentActive();
  if (active) {
    triggerLoadIfNeeded(true);
  }
  if (
    cachedExtendedSnapshot.active !== active ||
    cachedExtendedSnapshot.kit !== loadedExtendedKit
  ) {
    cachedExtendedSnapshot = { active, kit: loadedExtendedKit };
  }
  return cachedExtendedSnapshot;
}

const SERVER_EXTENDED_SNAPSHOT: {
  active: boolean;
  kit: LiquidGlassExtendedKit | null;
} = {
  active: false,
  kit: null,
};

function getExtendedServerSnapshot(): {
  active: boolean;
  kit: LiquidGlassExtendedKit | null;
} {
  return SERVER_EXTENDED_SNAPSHOT;
}

/** 读取高级液态玻璃组件运行时；仅在 `enabled && active` 时才发起按需加载。 */
export function useLiquidGlassExtendedRuntime(enabled = true): {
  active: boolean;
  kit: LiquidGlassExtendedKit | null;
} {
  const snapshot = React.useSyncExternalStore(
    subscribe,
    getExtendedClientSnapshot,
    getExtendedServerSnapshot,
  );
  React.useEffect(() => {
    if (enabled && snapshot.active && !snapshot.kit) {
      void triggerExtendedLoadIfNeeded();
    }
  }, [enabled, snapshot.active, snapshot.kit]);
  return snapshot;
}

/**
 * 为默认全局通知队列维护单一活跃宿主：同一页面挂载多个 GlassToasterHost 时仅首个宿主渲染，
 * 避免上游单例 pageToaster 弹出双份通知；首宿主卸载后自动移交下一个已挂载宿主。
 */
export function useGlassToasterHostOwnership(enabled: boolean): boolean {
  const tokenRef = React.useRef<symbol | null>(null);
  if (tokenRef.current === null) {
    tokenRef.current = Symbol("kf-glass-toaster-host");
  }
  const token = tokenRef.current;

  React.useLayoutEffect(() => {
    if (!enabled) return;
    glassToasterOwners.push(token);
    notifyGlassToasterOwners();
    return () => {
      const idx = glassToasterOwners.indexOf(token);
      if (idx !== -1) {
        glassToasterOwners.splice(idx, 1);
        notifyGlassToasterOwners();
      }
    };
  }, [enabled, token]);

  const activeOwner = React.useSyncExternalStore(
    subscribeGlassToasterOwners,
    getActiveGlassToasterOwner,
    getServerGlassToasterOwner,
  );
  return enabled && activeOwner === token;
}

/** 液态玻璃主题下向已挂载的 GlassToaster 派发通知；未激活或尚未就绪时返回 null，由调用方按常规多主题渲染。 */
export function dispatchGlassToast(options: {
  title: React.ReactNode;
  description?: React.ReactNode;
  variant?: "default" | "success" | "info" | "warning" | "error" | "loading";
  duration?: number;
  action?: LiquidGlassToastActionSpec;
}): string | null {
  if (
    glassToasterOwners.length === 0 ||
    !isLiquidGlassDocumentActive() ||
    !loadedKit?.glassToast
  ) {
    return null;
  }
  const api = loadedKit.glassToast;
  const normalizedDuration =
    options.duration === undefined
      ? undefined
      : !Number.isFinite(options.duration) || options.duration <= 0
        ? Number.POSITIVE_INFINITY
        : options.duration;
  const payload: LiquidGlassToastOptions = {
    ...(options.description !== undefined
      ? { description: options.description }
      : {}),
    ...(normalizedDuration !== undefined
      ? { duration: normalizedDuration }
      : {}),
    ...(options.action !== undefined ? { action: options.action } : {}),
  };
  switch (options.variant) {
    case "success":
      return api.success(options.title, payload);
    case "error":
      return api.error(options.title, payload);
    case "warning":
      return api.warning(options.title, payload);
    case "info":
      return api.info(options.title, payload);
    case "loading":
      return api.loading(options.title, payload);
    default:
      return api(options.title, payload);
  }
}

/** 关闭指定或全部液态玻璃通知。 */
export function dismissGlassToast(id?: string): void {
  loadedKit?.glassToast?.dismiss(id);
}

/** 标记当前子树是否处于浮层液态玻璃表面（菜单/浮层/下拉卡片）内，防止内部输入/选择器/分段器重复叠加第二层 WebGL2 画布。 */
export const GlassFloatingSurfaceContext = React.createContext(false);

export function useInsideGlassFloatingSurface(): boolean {
  return React.useContext(GlassFloatingSurfaceContext);
}

/** 仅在 DropdownMenuTrigger(asChild) 插槽内为 true，防止同级其他 Button 抢占 GlassPopupAnchor。 */
export const GlassPopupTriggerSlotContext = React.createContext(false);

/** 在宿主元素（需标有 data-glass-host）内部作为首个子节点挂载上游原版 WebGL2 液态玻璃折射层。 */
export function LiquidGlassSurfaceOverlay(
  props: LiquidGlassLayerAdapterProps,
): React.ReactElement | null {
  const { active, kit } = useLiquidGlassRuntime();
  if (!active || !kit) return null;
  const GlassLayer = kit.GlassLayer;
  return <GlassLayer {...props} />;
}

/** 在分段控制器 / 标签栏容器内挂载上游原版 WebGL2 光学放大透镜。 */
export function LiquidGlassLensOverlay(
  props: LiquidGlassLensAdapterProps,
): React.ReactElement | null {
  const { active, kit } = useLiquidGlassRuntime();
  if (!active || !kit) return null;
  const GlassLens = kit.GlassLens;
  return <GlassLens {...props} />;
}
