import { Check, ChevronDown } from "lucide-react";
import {
  type CSSProperties,
  type KeyboardEvent,
  useCallback,
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import {
  CanvasEngineContext,
  type CanvasSelectOption,
  type CanvasSelectProps,
  useCanvasGlassChrome,
  useCanvasSelectRenderer,
} from "../engine/context.js";

export type { CanvasSelectOption, CanvasSelectProps };

const PORTAL_TOKEN_KEYS = [
  "--kfc-surface",
  "--kfc-field-bg",
  "--kfc-border",
  "--kfc-border-hover",
  "--kfc-border-active",
  "--kfc-border-width",
  "--kfc-text",
  "--kfc-text-muted",
  "--kfc-accent",
  "--kfc-radius",
  "--kfc-radius-sm",
  "--kfc-shadow-float",
] as const;

interface PopoverGeometry {
  top?: number;
  bottom?: number;
  left: number;
  minWidth: number;
  maxWidth: number;
  maxHeight: number;
  placement: "bottom" | "top";
  theme?: string;
  hostLinked?: string;
  surface?: string;
  inheritedVars: Record<string, string>;
}

const POPOVER_MARGIN = 8;
const POPOVER_OFFSET = 4;
const POPOVER_MIN_WIDTH = 136;
const POPOVER_CLAMPED_MIN_WIDTH = 208;
const POPOVER_MAX_WIDTH = 256;
const POPOVER_MAX_HEIGHT = 240;

function findFirstEnabledIndex(
  options: readonly CanvasSelectOption[],
  startIndex: number,
  direction: 1 | -1,
): number {
  const len = options.length;
  if (len === 0) return -1;
  for (let step = 0; step < len; step += 1) {
    const idx = (startIndex + step * direction + len) % len;
    if (!options[idx]?.disabled) return idx;
  }
  return -1;
}

/**
 * 画布节点内通用下拉选择器：
 * - 宿主提供 `renderSelect` 时优先委托宿主设计系统（在 KenFutWork 中自动接入多主题与液态玻璃浮层）；
 * - 独立运行时以门户浮层绘制主题化 `listbox`，彻底替代浏览器/系统原生 `<select>` 菜单。
 */
export function CanvasSelect(props: CanvasSelectProps) {
  const hostRenderSelect = useCanvasSelectRenderer();
  if (hostRenderSelect) {
    return <>{hostRenderSelect(props)}</>;
  }
  return <StandaloneCanvasSelect {...props} />;
}

function StandaloneCanvasSelect({
  id,
  ariaLabel,
  value,
  onValueChange,
  options,
  placeholder = "请选择",
  disabled = false,
  className,
}: CanvasSelectProps) {
  const canvasStore = useContext(CanvasEngineContext)?.store;
  const renderGlassChrome = useCanvasGlassChrome();
  const [open, setOpen] = useState(false);
  const [activeIndex, setActiveIndex] = useState(-1);
  const [geometry, setGeometry] = useState<PopoverGeometry | null>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const generatedId = useId();
  const triggerId = id ?? generatedId;
  const listboxId = `${triggerId}-listbox`;

  const normalizedOptions = useMemo(() => {
    const seen = new Set<string>();
    const list: CanvasSelectOption[] = [];
    for (const item of options) {
      if (seen.has(item.value)) continue;
      seen.add(item.value);
      list.push(item);
    }
    if (value !== "" && !seen.has(value)) {
      list.unshift({ value, label: value });
    }
    return list;
  }, [options, value]);

  const selectedIndex = useMemo(
    () => normalizedOptions.findIndex((item) => item.value === value),
    [normalizedOptions, value],
  );
  const selectedOption =
    selectedIndex >= 0 ? normalizedOptions[selectedIndex] : null;

  const computeGeometry = useCallback((): PopoverGeometry | null => {
    const el = triggerRef.current;
    if (!el) return null;
    const rect = el.getBoundingClientRect();
    const viewportW = window.innerWidth || 1024;
    const viewportH = window.innerHeight || 768;
    const maxViewportW = Math.max(
      POPOVER_MIN_WIDTH,
      viewportW - POPOVER_MARGIN * 2,
    );
    // 画布缩放放大时触发器会随视口变宽，下拉菜单宽度收敛在紧凑区间内，避免高缩放下过度拉宽。
    const minWidth = Math.min(
      Math.max(rect.width, POPOVER_MIN_WIDTH),
      POPOVER_CLAMPED_MIN_WIDTH,
      maxViewportW,
    );
    const spaceBelow = viewportH - rect.bottom - POPOVER_MARGIN;
    const spaceAbove = rect.top - POPOVER_MARGIN;
    const openAbove = spaceBelow < 160 && spaceAbove > spaceBelow;
    const maxHeight = Math.max(
      96,
      Math.min(
        POPOVER_MAX_HEIGHT,
        (openAbove ? spaceAbove : spaceBelow) - POPOVER_OFFSET,
      ),
    );
    const left = Math.max(
      POPOVER_MARGIN,
      Math.min(rect.left, viewportW - minWidth - POPOVER_MARGIN),
    );
    const maxWidth = Math.max(
      minWidth,
      Math.min(POPOVER_MAX_WIDTH, viewportW - left - POPOVER_MARGIN),
    );
    const canvasRoot =
      el.closest<HTMLElement>(".kfc-canvas-root") ??
      el.closest<HTMLElement>("[data-kfc-theme]") ??
      el;
    const theme = canvasRoot.getAttribute("data-kfc-theme") ?? undefined;
    const hostLinked =
      canvasRoot.getAttribute("data-kfc-host-linked") ?? undefined;
    const surface = canvasRoot.getAttribute("data-kfc-surface") ?? undefined;
    const computed = window.getComputedStyle(canvasRoot);
    const inheritedVars: Record<string, string> = {};
    for (const token of PORTAL_TOKEN_KEYS) {
      const resolved = computed.getPropertyValue(token).trim();
      if (resolved) {
        inheritedVars[token] = resolved;
      }
    }
    const clampedTop = Math.max(
      POPOVER_MARGIN,
      Math.min(rect.bottom + POPOVER_OFFSET, viewportH - POPOVER_MARGIN),
    );
    const clampedBottom = Math.max(
      POPOVER_MARGIN,
      Math.min(
        viewportH - rect.top + POPOVER_OFFSET,
        viewportH - POPOVER_MARGIN,
      ),
    );
    return openAbove
      ? {
          bottom: clampedBottom,
          left,
          minWidth,
          maxWidth,
          maxHeight,
          placement: "top",
          ...(theme ? { theme } : {}),
          ...(hostLinked ? { hostLinked } : {}),
          ...(surface ? { surface } : {}),
          inheritedVars,
        }
      : {
          top: clampedTop,
          left,
          minWidth,
          maxWidth,
          maxHeight,
          placement: "bottom",
          ...(theme ? { theme } : {}),
          ...(hostLinked ? { hostLinked } : {}),
          ...(surface ? { surface } : {}),
          inheritedVars,
        };
  }, []);

  const openMenu = useCallback(() => {
    if (disabled) return;
    const nextGeom = computeGeometry();
    setGeometry(nextGeom);
    const preferred =
      selectedIndex >= 0 && !normalizedOptions[selectedIndex]?.disabled
        ? selectedIndex
        : findFirstEnabledIndex(normalizedOptions, 0, 1);
    setActiveIndex(preferred);
    setOpen(true);
  }, [computeGeometry, disabled, normalizedOptions, selectedIndex]);

  const closeMenu = useCallback((restoreFocus = false) => {
    setOpen(false);
    setActiveIndex(-1);
    if (restoreFocus) {
      triggerRef.current?.focus();
    }
  }, []);

  const commitSelection = useCallback(
    (option: CanvasSelectOption) => {
      if (disabled || option.disabled) return;
      onValueChange(option.value);
      closeMenu(true);
    },
    [closeMenu, disabled, onValueChange],
  );

  useEffect(() => {
    if (disabled && open) {
      closeMenu(false);
    }
  }, [closeMenu, disabled, open]);

  useLayoutEffect(() => {
    if (!open) return;
    setGeometry(computeGeometry());
  }, [open, computeGeometry]);

  useEffect(() => {
    if (!open || activeIndex < 0) return;
    const activeEl = listRef.current?.querySelector<HTMLElement>(
      '[data-highlighted="true"]',
    );
    activeEl?.scrollIntoView?.({ block: "nearest" });
  }, [open, activeIndex]);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node | null;
      if (
        (target && triggerRef.current?.contains(target)) ||
        (target && listRef.current?.contains(target))
      ) {
        return;
      }
      // 点击关联 <label htmlFor={id}> 时交由其后续触发的 click 切换开关，避免先关后又立刻重开。
      if (target && triggerRef.current?.labels) {
        for (const label of Array.from(triggerRef.current.labels)) {
          if (label.contains(target)) return;
        }
      }
      closeMenu(false);
    };
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        closeMenu(true);
      }
    };
    const onResize = () => closeMenu(false);
    const onWheel = (event: WheelEvent) => {
      const target = event.target as Node | null;
      if (!event.ctrlKey && target && listRef.current?.contains(target)) return;
      closeMenu(false);
    };
    const initialViewport = canvasStore?.getState().document.viewport;
    const unsubscribeViewport =
      canvasStore && initialViewport
        ? canvasStore.subscribe((state) => {
            const next = state.document.viewport;
            if (
              next.x !== initialViewport.x ||
              next.y !== initialViewport.y ||
              next.zoom !== initialViewport.zoom
            ) {
              closeMenu(false);
            }
          })
        : undefined;
    window.addEventListener("pointerdown", onPointerDown, true);
    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("resize", onResize);
    window.addEventListener("wheel", onWheel, true);
    return () => {
      unsubscribeViewport?.();
      window.removeEventListener("pointerdown", onPointerDown, true);
      window.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("resize", onResize);
      window.removeEventListener("wheel", onWheel, true);
    };
  }, [open, closeMenu, canvasStore]);

  const handleKeyDown = (event: KeyboardEvent<HTMLButtonElement>) => {
    if (disabled) return;
    if (!open) {
      if (
        event.key === "ArrowDown" ||
        event.key === "ArrowUp" ||
        event.key === "Enter" ||
        event.key === " "
      ) {
        event.preventDefault();
        event.stopPropagation();
        openMenu();
      }
      return;
    }

    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      closeMenu(true);
      return;
    }
    if (event.key === "Tab") {
      closeMenu(false);
      return;
    }
    if (event.key === "ArrowDown") {
      event.preventDefault();
      event.stopPropagation();
      const start =
        activeIndex < 0 ? 0 : (activeIndex + 1) % normalizedOptions.length;
      setActiveIndex(findFirstEnabledIndex(normalizedOptions, start, 1));
      return;
    }
    if (event.key === "ArrowUp") {
      event.preventDefault();
      event.stopPropagation();
      const start =
        activeIndex < 0
          ? normalizedOptions.length - 1
          : (activeIndex - 1 + normalizedOptions.length) %
            normalizedOptions.length;
      setActiveIndex(findFirstEnabledIndex(normalizedOptions, start, -1));
      return;
    }
    if (event.key === "Home") {
      event.preventDefault();
      event.stopPropagation();
      setActiveIndex(findFirstEnabledIndex(normalizedOptions, 0, 1));
      return;
    }
    if (event.key === "End") {
      event.preventDefault();
      event.stopPropagation();
      setActiveIndex(
        findFirstEnabledIndex(
          normalizedOptions,
          normalizedOptions.length - 1,
          -1,
        ),
      );
      return;
    }
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      event.stopPropagation();
      const activeOption = normalizedOptions[activeIndex];
      if (activeOption && !activeOption.disabled) {
        commitSelection(activeOption);
      } else {
        closeMenu(true);
      }
    }
  };

  const popoverStyle: CSSProperties | undefined = geometry
    ? ({
        ...geometry.inheritedVars,
        position: "fixed",
        left: geometry.left,
        minWidth: geometry.minWidth,
        maxWidth: geometry.maxWidth,
        ...(geometry.top !== undefined ? { top: geometry.top } : {}),
        ...(geometry.bottom !== undefined ? { bottom: geometry.bottom } : {}),
      } as CSSProperties)
    : undefined;

  const popup =
    open && geometry && typeof document !== "undefined"
      ? createPortal(
          <div
            ref={listRef}
            id={listboxId}
            role="listbox"
            aria-label={ariaLabel}
            data-kfc-theme={geometry.theme}
            data-kfc-host-linked={geometry.hostLinked}
            data-kfc-surface={geometry.surface}
            data-placement={geometry.placement}
            data-glass-host={renderGlassChrome ? "" : undefined}
            className="kfc-select-popover nodrag nopan nowheel"
            style={popoverStyle}
            onMouseDown={(event) => {
              // 保留触发器键盘焦点，避免点击禁用项或滚动条后失去方向键与 Escape 响应。
              event.preventDefault();
            }}
          >
            {renderGlassChrome?.({
              surface: "frosted",
              floating: true,
              swell: false,
              pull: false,
            })}
            <div
              className="kfc-select-popover__list"
              style={{ maxHeight: geometry.maxHeight }}
            >
              {normalizedOptions.length === 0 ? (
                <div className="kfc-select-popover__empty">暂无可选项</div>
              ) : (
                normalizedOptions.map((option, index) => {
                  const selected = option.value === value;
                  const highlighted = index === activeIndex;
                  return (
                    <button
                      key={option.value}
                      type="button"
                      role="option"
                      id={`${listboxId}-opt-${index}`}
                      aria-selected={selected}
                      disabled={option.disabled}
                      data-selected={selected ? "true" : undefined}
                      data-highlighted={highlighted ? "true" : undefined}
                      className="kfc-select-option"
                      onMouseEnter={() => {
                        if (!option.disabled) setActiveIndex(index);
                      }}
                      onClick={(event) => {
                        event.stopPropagation();
                        commitSelection(option);
                      }}
                    >
                      <span className="kfc-select-option__label">
                        {option.label}
                      </span>
                      {selected ? (
                        <Check
                          size={12}
                          aria-hidden="true"
                          className="kfc-select-option__check"
                        />
                      ) : null}
                    </button>
                  );
                })
              )}
            </div>
          </div>,
          document.body,
        )
      : null;

  return (
    <>
      <button
        ref={triggerRef}
        id={triggerId}
        type="button"
        role="combobox"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? listboxId : undefined}
        aria-activedescendant={
          open && activeIndex >= 0
            ? `${listboxId}-opt-${activeIndex}`
            : undefined
        }
        aria-label={ariaLabel}
        disabled={disabled}
        data-state={open ? "open" : "closed"}
        data-value={value}
        data-placeholder={selectedOption ? undefined : ""}
        className={
          className
            ? `kfc-select kfc-select--trigger nodrag nopan ${className}`
            : "kfc-select kfc-select--trigger nodrag nopan"
        }
        onClick={(event) => {
          event.stopPropagation();
          if (open) {
            closeMenu(false);
          } else {
            openMenu();
          }
        }}
        onKeyDown={handleKeyDown}
      >
        <span
          className={
            selectedOption
              ? "kfc-select__label"
              : "kfc-select__label kfc-select__label--placeholder"
          }
        >
          {selectedOption ? selectedOption.label : placeholder}
        </span>
        <ChevronDown
          size={12}
          aria-hidden="true"
          className="kfc-select__chevron"
        />
      </button>
      {popup}
    </>
  );
}
