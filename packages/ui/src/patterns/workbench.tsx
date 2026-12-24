"use client";

import { SearchIcon, XIcon } from "lucide-react";
import * as React from "react";
import { cn } from "../lib/cn.js";
import { ActionIcon, Button } from "../primitives/actions.js";
import { Badge } from "../primitives/display.js";
import { Input, Label } from "../primitives/fields.js";

export type WorkbenchStatus =
  | "idle"
  | "running"
  | "success"
  | "warning"
  | "error"
  | "paused";

const STATUS_BADGE_MAP: Record<
  WorkbenchStatus,
  {
    variant: "secondary" | "info" | "success" | "warning" | "destructive";
    dotClass: string;
    defaultLabel: string;
  }
> = {
  idle: {
    variant: "secondary",
    dotClass: "bg-[var(--kf-fg-subtle)]",
    defaultLabel: "空闲",
  },
  running: {
    variant: "info",
    dotClass: "bg-[var(--kf-info)]",
    defaultLabel: "运行中",
  },
  success: {
    variant: "success",
    dotClass: "bg-[var(--kf-success)]",
    defaultLabel: "已完成",
  },
  warning: {
    variant: "warning",
    dotClass: "bg-[var(--kf-warning)]",
    defaultLabel: "注意",
  },
  error: {
    variant: "destructive",
    dotClass: "bg-[var(--kf-destructive)]",
    defaultLabel: "失败",
  },
  paused: {
    variant: "secondary",
    dotClass: "bg-[var(--kf-fg-muted)]",
    defaultLabel: "已暂停",
  },
};

export interface StatusBadgeProps {
  status: WorkbenchStatus;
  label?: string | undefined;
  size?: "sm" | "default" | undefined;
  className?: string | undefined;
}

/** 语义运行态徽标：仅用于真实运行态、连接态或任务结果，不作装饰背景。 */
export function StatusBadge({
  status,
  label,
  size = "default",
  className,
}: StatusBadgeProps) {
  const meta = STATUS_BADGE_MAP[status];
  return (
    <Badge
      variant={meta.variant}
      size={size}
      data-slot="status-badge"
      data-status={status}
      className={cn("tabular-nums", className)}
    >
      <span
        aria-hidden="true"
        className={cn(
          "inline-block size-1.5 shrink-0 rounded-full",
          meta.dotClass,
          status === "running" && "animate-pulse motion-reduce:animate-none",
        )}
      />
      <span>{label ?? meta.defaultLabel}</span>
    </Badge>
  );
}

export interface PanelHeaderProps {
  title: React.ReactNode;
  subtitle?: React.ReactNode | undefined;
  leading?: React.ReactNode | undefined;
  actions?: React.ReactNode | undefined;
  sticky?: boolean | undefined;
  bordered?: boolean | undefined;
  className?: string | undefined;
}

/** 统一面板顶栏：供工作台侧栏、内容标签页、数据库与插件宿主共用。 */
export function PanelHeader({
  title,
  subtitle,
  leading,
  actions,
  sticky = false,
  bordered = true,
  className,
}: PanelHeaderProps) {
  return (
    <header
      data-slot="panel-header"
      className={cn(
        "flex min-h-[var(--kf-control-h-lg)] items-center justify-between gap-3 bg-[var(--kf-panel)] px-[var(--kf-panel-pad)] py-2.5",
        bordered && "border-b border-[var(--kf-border)]",
        sticky && "sticky top-0 z-10",
        className,
      )}
    >
      <div className="flex min-w-0 flex-1 items-center gap-2.5">
        {leading ? <div className="shrink-0">{leading}</div> : null}
        <div className="min-w-0 flex-1">
          <div className="kf-heading truncate text-sm font-semibold text-[var(--kf-fg)]">
            {title}
          </div>
          {subtitle ? (
            <div className="truncate text-xs text-[var(--kf-fg-muted)]">
              {subtitle}
            </div>
          ) : null}
        </div>
      </div>
      {actions ? (
        <div className="flex shrink-0 items-center gap-1.5">{actions}</div>
      ) : null}
    </header>
  );
}

export interface SettingsNavItem {
  id: string;
  label: string;
  icon?: React.ReactNode | undefined;
  badge?: React.ReactNode | undefined;
  disabled?: boolean | undefined;
}

export interface SettingsShellProps {
  items: readonly SettingsNavItem[];
  activeId: string;
  onSelect: (id: string) => void;
  navLabel?: string | undefined;
  header?: React.ReactNode | undefined;
  footer?: React.ReactNode | undefined;
  children: React.ReactNode;
  className?: string | undefined;
}

/**
 * 统一设置页骨架：容器查询响应式双栏（窄容器自动折叠为顶部横排导航，零横向溢出）。
 */
export function SettingsShell({
  items,
  activeId,
  onSelect,
  navLabel = "设置分区",
  header,
  footer,
  children,
  className,
}: SettingsShellProps) {
  return (
    <div
      data-slot="settings-shell"
      className={cn(
        "@container flex min-h-0 flex-1 flex-col bg-[var(--kf-bg)] text-[var(--kf-fg)]",
        className,
      )}
    >
      {header}
      <div className="flex min-h-0 flex-1 flex-col @3xl:flex-row">
        <nav
          aria-label={navLabel}
          data-slot="settings-shell-nav"
          className="flex shrink-0 flex-row gap-1 overflow-x-auto border-b border-[var(--kf-border)] bg-[var(--kf-sidebar)] p-2 @3xl:w-56 @3xl:flex-col @3xl:overflow-x-visible @3xl:overflow-y-auto @3xl:border-r @3xl:border-b-0 @3xl:p-3"
        >
          {items.map((item) => {
            const active = item.id === activeId;
            return (
              <button
                key={item.id}
                type="button"
                disabled={item.disabled}
                aria-current={active ? "page" : undefined}
                data-slot="settings-shell-nav-item"
                data-active={active ? "true" : undefined}
                onClick={() => onSelect(item.id)}
                className={cn(
                  "flex min-h-[var(--kf-control-h-md)] shrink-0 cursor-pointer items-center justify-between gap-2 rounded-[var(--kf-radius-md)] px-2.5 text-left text-sm font-medium whitespace-nowrap transition-[background-color,color] duration-[var(--kf-duration-fast)] select-none disabled:pointer-events-none disabled:opacity-50",
                  active
                    ? "bg-[var(--kf-selected)] text-[var(--kf-primary)]"
                    : "text-[var(--kf-fg-muted)] hover:bg-[var(--kf-surface-hover)] hover:text-[var(--kf-fg)]",
                )}
              >
                <span className="flex min-w-0 items-center gap-2">
                  {item.icon ? (
                    <span
                      aria-hidden="true"
                      className="inline-flex shrink-0 [&_svg]:size-4"
                    >
                      {item.icon}
                    </span>
                  ) : null}
                  <span className="truncate">{item.label}</span>
                </span>
                {item.badge ? (
                  <span className="shrink-0">{item.badge}</span>
                ) : null}
              </button>
            );
          })}
          {footer ? (
            <div className="mt-auto hidden pt-3 @3xl:block">{footer}</div>
          ) : null}
        </nav>
        <div
          data-slot="settings-shell-content"
          className="min-w-0 flex-1 overflow-y-auto p-[var(--kf-panel-pad)]"
        >
          <div className="mx-auto flex w-full max-w-4xl flex-col gap-5">
            {children}
          </div>
        </div>
      </div>
    </div>
  );
}

export interface SettingsGroupProps {
  title: string;
  description?: string | undefined;
  action?: React.ReactNode | undefined;
  children: React.ReactNode;
  className?: string | undefined;
}

/** 设置分组容器：严格控制单层表面嵌套（底面 -> 分组卡 -> 控件）。 */
export function SettingsGroup({
  title,
  description,
  action,
  children,
  className,
}: SettingsGroupProps) {
  return (
    <section
      data-slot="settings-group"
      className={cn(
        "rounded-[var(--kf-radius-lg)] border border-[var(--kf-border)] bg-[var(--kf-card)]",
        className,
      )}
    >
      <div className="flex items-start justify-between gap-3 border-b border-[var(--kf-border)] px-[var(--kf-card-pad)] py-3">
        <div className="min-w-0">
          <h3 className="kf-heading text-sm font-semibold text-[var(--kf-fg)]">
            {title}
          </h3>
          {description ? (
            <p className="mt-0.5 text-xs text-[var(--kf-fg-muted)]">
              {description}
            </p>
          ) : null}
        </div>
        {action ? <div className="shrink-0">{action}</div> : null}
      </div>
      <div className="divide-y divide-[var(--kf-border)] px-[var(--kf-card-pad)]">
        {children}
      </div>
    </section>
  );
}

export interface SettingsRowProps {
  label: string;
  description?: string | undefined;
  htmlFor?: string | undefined;
  control: React.ReactNode;
  layout?: "inline" | "stacked" | undefined;
  disabled?: boolean | undefined;
  className?: string | undefined;
}

/** 单行配置项：一行一项，默认省略副标题，宽屏左右排布、窄屏自动堆叠。 */
export function SettingsRow({
  label,
  description,
  htmlFor,
  control,
  layout = "inline",
  disabled = false,
  className,
}: SettingsRowProps) {
  return (
    <div
      data-slot="settings-row"
      data-layout={layout}
      aria-disabled={disabled || undefined}
      className={cn(
        "flex gap-3 py-3",
        layout === "stacked"
          ? "flex-col"
          : "flex-col sm:flex-row sm:items-center sm:justify-between",
        disabled && "opacity-60",
        className,
      )}
    >
      <div className="min-w-0 flex-1">
        {htmlFor ? (
          <Label htmlFor={htmlFor} className="text-sm font-medium">
            {label}
          </Label>
        ) : (
          <div className="text-sm font-medium text-[var(--kf-fg)]">{label}</div>
        )}
        {description ? (
          <p className="mt-0.5 text-xs text-[var(--kf-fg-muted)]">
            {description}
          </p>
        ) : null}
      </div>
      <div
        className={cn(
          "flex shrink-0 items-center gap-2",
          layout === "stacked" && "w-full",
        )}
      >
        {control}
      </div>
    </div>
  );
}

export interface FilterChipOption {
  value: string;
  label: string;
  count?: number | undefined;
}

export interface FilterBarProps {
  searchValue: string;
  onSearchChange: (value: string) => void;
  searchPlaceholder?: string | undefined;
  searchAriaLabel?: string | undefined;
  filters?: readonly FilterChipOption[] | undefined;
  activeFilter?: string | undefined;
  onFilterChange?: ((value: string) => void) | undefined;
  actions?: React.ReactNode | undefined;
  className?: string | undefined;
}

/** 列表与市场页统一筛选栏：搜索输入 + 分类筛选胶囊 + 右侧动作区。 */
export function FilterBar({
  searchValue,
  onSearchChange,
  searchPlaceholder = "搜索",
  searchAriaLabel = "搜索",
  filters,
  activeFilter,
  onFilterChange,
  actions,
  className,
}: FilterBarProps) {
  return (
    <div
      data-slot="filter-bar"
      className={cn(
        "flex flex-wrap items-center justify-between gap-2",
        className,
      )}
    >
      <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
        <div className="relative min-w-44 flex-1 sm:max-w-72">
          <SearchIcon
            aria-hidden="true"
            className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-[var(--kf-fg-subtle)]"
          />
          <Input
            type="search"
            size="sm"
            value={searchValue}
            onChange={(event) => onSearchChange(event.target.value)}
            placeholder={searchPlaceholder}
            aria-label={searchAriaLabel}
            className={cn("pl-8", searchValue ? "pr-8" : undefined)}
          />
          {searchValue ? (
            <ActionIcon
              label="清空搜索"
              size="xs"
              variant="ghost"
              icon={<XIcon className="size-3" />}
              onClick={() => onSearchChange("")}
              className="absolute top-1/2 right-1 -translate-y-1/2"
            />
          ) : null}
        </div>
        {filters && filters.length > 0 && onFilterChange ? (
          <div
            role="tablist"
            aria-label="筛选条件"
            className="flex flex-wrap items-center gap-1"
          >
            {filters.map((option) => {
              const active = option.value === activeFilter;
              return (
                <Button
                  key={option.value}
                  role="tab"
                  aria-selected={active}
                  size="sm"
                  variant={active ? "secondary" : "ghost"}
                  onClick={() => onFilterChange(option.value)}
                  className={cn(
                    active &&
                      "border-[var(--kf-border-strong)] bg-[var(--kf-selected)] text-[var(--kf-primary)]",
                  )}
                >
                  <span>{option.label}</span>
                  {typeof option.count === "number" ? (
                    <span className="text-[11px] tabular-nums opacity-75">
                      {option.count}
                    </span>
                  ) : null}
                </Button>
              );
            })}
          </div>
        ) : null}
      </div>
      {actions ? (
        <div className="flex shrink-0 items-center gap-1.5">{actions}</div>
      ) : null}
    </div>
  );
}

export interface SplitPaneProps {
  direction?: "horizontal" | "vertical" | undefined;
  primary: React.ReactNode;
  secondary: React.ReactNode;
  /** 主区初始百分比（0-100）。 */
  defaultRatio?: number | undefined;
  minRatio?: number | undefined;
  maxRatio?: number | undefined;
  resizable?: boolean | undefined;
  resizeLabel?: string | undefined;
  onRatioChange?: ((ratio: number) => void) | undefined;
  className?: string | undefined;
}

/**
 * 可拖拽双窗格分割容器：
 * - 响应 data-kf-chrome（发丝线 / 无框色块 / 浮层间隙）；
 * - 支持键盘方向键调整比例并输出标准 ARIA separator 属性。
 */
export function SplitPane({
  direction = "horizontal",
  primary,
  secondary,
  defaultRatio = 40,
  minRatio = 20,
  maxRatio = 80,
  resizable = true,
  resizeLabel = "调整分栏比例",
  onRatioChange,
  className,
}: SplitPaneProps) {
  const containerRef = React.useRef<HTMLDivElement | null>(null);
  const cleanupDragRef = React.useRef<(() => void) | null>(null);
  const [ratio, setRatio] = React.useState(() =>
    Math.min(maxRatio, Math.max(minRatio, defaultRatio)),
  );
  const [dragging, setDragging] = React.useState(false);

  React.useEffect(() => {
    return () => {
      cleanupDragRef.current?.();
      cleanupDragRef.current = null;
    };
  }, []);

  const commitRatio = React.useCallback(
    (next: number) => {
      const clamped = Math.round(Math.min(maxRatio, Math.max(minRatio, next)));
      setRatio(clamped);
      onRatioChange?.(clamped);
    },
    [maxRatio, minRatio, onRatioChange],
  );

  const handlePointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
    if (!resizable) return;
    event.preventDefault();
    cleanupDragRef.current?.();
    const activePointerId = event.pointerId;
    setDragging(true);
    const onMove = (moveEvent: PointerEvent) => {
      if (moveEvent.pointerId !== activePointerId) return;
      const rect = containerRef.current?.getBoundingClientRect();
      if (!rect) return;
      const raw =
        direction === "horizontal"
          ? ((moveEvent.clientX - rect.left) / rect.width) * 100
          : ((moveEvent.clientY - rect.top) / rect.height) * 100;
      if (Number.isFinite(raw)) {
        commitRatio(raw);
      }
    };
    const cleanup = () => {
      setDragging(false);
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onEnd);
      window.removeEventListener("pointercancel", onEnd);
      cleanupDragRef.current = null;
    };
    const onEnd = (endEvent: PointerEvent) => {
      if (endEvent.pointerId !== activePointerId) return;
      cleanup();
    };
    cleanupDragRef.current = cleanup;
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onEnd);
    window.addEventListener("pointercancel", onEnd);
  };

  const handleKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (!resizable) return;
    const step = event.shiftKey ? 10 : 4;
    if (
      (direction === "horizontal" && event.key === "ArrowLeft") ||
      (direction === "vertical" && event.key === "ArrowUp")
    ) {
      event.preventDefault();
      commitRatio(ratio - step);
    } else if (
      (direction === "horizontal" && event.key === "ArrowRight") ||
      (direction === "vertical" && event.key === "ArrowDown")
    ) {
      event.preventDefault();
      commitRatio(ratio + step);
    }
  };

  const isHorizontal = direction === "horizontal";

  return (
    <div
      ref={containerRef}
      data-slot="split-pane"
      data-direction={direction}
      data-dragging={dragging ? "true" : undefined}
      className={cn(
        "flex min-h-0 min-w-0 flex-1 overflow-hidden gap-[var(--kf-panel-gap,0px)]",
        isHorizontal ? "flex-row" : "flex-col",
        className,
      )}
    >
      <div
        data-slot="split-pane-primary"
        className="min-h-0 min-w-0 overflow-hidden rounded-[var(--kf-panel-radius,0px)]"
        style={{ flexBasis: `${ratio}%`, flexGrow: 0, flexShrink: 0 }}
      >
        {primary}
      </div>
      {resizable ? (
        // biome-ignore lint/a11y/useSemanticElements: WAI-ARIA Window Splitter 模式要求可聚焦元素显式承载 role="separator" 与 aria-valuenow
        <div
          role="separator"
          tabIndex={0}
          aria-label={resizeLabel}
          aria-orientation={isHorizontal ? "vertical" : "horizontal"}
          aria-valuemin={minRatio}
          aria-valuemax={maxRatio}
          aria-valuenow={ratio}
          data-slot="split-pane-handle"
          onPointerDown={handlePointerDown}
          onKeyDown={handleKeyDown}
          className={cn(
            "group relative shrink-0 bg-[var(--kf-panel-border-color,var(--kf-border))] transition-colors duration-[var(--kf-duration-fast)] select-none hover:bg-[var(--kf-primary)] focus-visible:bg-[var(--kf-primary)]",
            isHorizontal
              ? "w-px cursor-col-resize after:absolute after:inset-y-0 after:-left-1.5 after:w-3 after:content-['']"
              : "h-px cursor-row-resize after:absolute after:inset-x-0 after:-top-1.5 after:h-3 after:content-['']",
            dragging && "bg-[var(--kf-primary)]",
          )}
        />
      ) : null}
      <div
        data-slot="split-pane-secondary"
        className="min-h-0 min-w-0 flex-1 overflow-hidden rounded-[var(--kf-panel-radius,0px)]"
      >
        {secondary}
      </div>
    </div>
  );
}
