import { cn } from "@zui/components/lib/utils.js";
import { Button } from "@zui/components/ui/button.js";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@zui/components/ui/select.js";
import { AlertCircle, ChevronLeft, ChevronRight, Plus } from "lucide-react";
import { useMemo } from "react";

/** 市场列表每页可选条数；MCP 与技能市场共用同一组规格。 */
export const MARKETPLACE_PAGE_SIZE_OPTIONS = [10, 20, 50, 100] as const;
export const DEFAULT_MARKETPLACE_PAGE_SIZE = 20;

export function readStoredPageSize(storageKey: string): number {
  try {
    const raw = window.localStorage.getItem(storageKey);
    const parsed = Number.parseInt(raw ?? "", 10);
    if ((MARKETPLACE_PAGE_SIZE_OPTIONS as readonly number[]).includes(parsed)) {
      return parsed;
    }
  } catch {
    // 隐私模式或测试环境存储不可用时回退默认页大小。
  }
  return DEFAULT_MARKETPLACE_PAGE_SIZE;
}

export function writeStoredPageSize(storageKey: string, size: number): void {
  try {
    window.localStorage.setItem(storageKey, String(size));
  } catch {
    // 忽略本地偏好写入失败，不影响当次分页交互。
  }
}

/**
 * 生成紧凑页码序列：总页数 <= 7 全部展示；超过 7 页时固定保留首尾页与当前页邻近页，
 * 中间间隔用省略号折叠，避免页码过多撑宽导航栏。
 */
export function buildMarketplacePageItems(
  current: number,
  total: number,
): Array<number | `ellipsis-${number}`> {
  if (total <= 7) {
    return Array.from({ length: total }, (_, index) => index + 1);
  }
  const pages = new Set<number>([1, total, current - 1, current, current + 1]);
  if (current <= 3) {
    pages.add(2);
    pages.add(3);
    pages.add(4);
  } else if (current >= total - 2) {
    pages.add(total - 1);
    pages.add(total - 2);
    pages.add(total - 3);
  }
  const sorted = [...pages]
    .filter((page) => page >= 1 && page <= total)
    .sort((left, right) => left - right);
  const items: Array<number | `ellipsis-${number}`> = [];
  let previous = 0;
  for (const page of sorted) {
    if (previous && page - previous > 1) {
      items.push(`ellipsis-${previous}`);
    }
    items.push(page);
    previous = page;
  }
  return items;
}

/** 柔和双环旋转指示器：淡轨道底环 + 圆角弧线，视觉比默认折线图标更平滑。 */
export function SpinnerRing({ className }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      className={cn("animate-spin", className)}
      aria-hidden="true"
    >
      <circle
        cx="12"
        cy="12"
        r="9"
        stroke="currentColor"
        strokeWidth="2.2"
        strokeOpacity="0.18"
      />
      <path
        d="M21 12a9 9 0 0 0-9-9"
        stroke="currentColor"
        strokeWidth="2.2"
        strokeLinecap="round"
      />
    </svg>
  );
}

export function MarketplaceLoadingSpinner({
  label,
  fill = false,
}: {
  label: string;
  fill?: boolean;
}) {
  return (
    <div
      role="status"
      aria-label={label}
      className={cn(
        "flex items-center justify-center text-foreground-subtle",
        fill ? "h-full min-h-48 py-10" : "py-3",
      )}
    >
      <SpinnerRing className={fill ? "size-6" : "size-4"} />
    </div>
  );
}

export interface MarketplaceSourcePillItem {
  id: string;
  name: string;
  count?: number;
  state?: "loading" | "ready" | "failed" | "error" | "disabled";
  message?: string | null;
}

/** 多市场源切换条：展示「全部」与各市场源状态/计数，并附带就近的「管理市场源 / 添加市场」入口。 */
export function MarketplaceSourceBar({
  sources,
  activeSourceId,
  allLabel,
  allCount,
  manageLabel,
  onSelect,
  onManage,
  testIdPrefix,
}: {
  sources: readonly MarketplaceSourcePillItem[];
  activeSourceId: string;
  allLabel: string;
  allCount?: number;
  manageLabel?: string;
  onSelect: (sourceId: string) => void;
  onManage?: () => void;
  testIdPrefix: string;
}) {
  return (
    <div
      data-testid={`${testIdPrefix}-source-bar`}
      className="flex shrink-0 items-center justify-between gap-2"
    >
      <div
        role="tablist"
        aria-label={allLabel}
        className="flex min-w-0 flex-1 items-center gap-1.5 overflow-x-auto pb-0.5"
      >
        <SourcePill
          active={activeSourceId === "all"}
          label={allLabel}
          count={allCount}
          testId={`${testIdPrefix}-source-pill-all`}
          onClick={() => onSelect("all")}
        />
        {sources.map((source) => (
          <SourcePill
            key={source.id}
            active={activeSourceId === source.id}
            label={source.name}
            count={source.count}
            state={source.state}
            message={source.message}
            testId={`${testIdPrefix}-source-pill-${source.id}`}
            onClick={() => onSelect(source.id)}
          />
        ))}
      </div>
      {onManage && manageLabel ? (
        <Button
          type="button"
          variant="outline"
          size="sm"
          data-testid={`${testIdPrefix}-manage-sources`}
          onClick={onManage}
          className="h-7 shrink-0 gap-1 px-2.5 text-ui-xs"
        >
          <Plus className="size-3" aria-hidden="true" />
          {manageLabel}
        </Button>
      ) : null}
    </div>
  );
}

function SourcePill({
  active,
  label,
  state,
  message,
  testId,
  onClick,
}: {
  active: boolean;
  label: string;
  count?: number;
  state?: "loading" | "ready" | "failed" | "error" | "disabled";
  message?: string | null;
  testId: string;
  onClick: () => void;
}) {
  const isError = state === "failed" || state === "error";
  const isLoading = state === "loading";
  return (
    <button
      type="button"
      role="tab"
      aria-selected={active}
      data-testid={testId}
      title={isError && message ? message : label}
      onClick={onClick}
      className={cn(
        "inline-flex shrink-0 items-center gap-1.5 rounded-full px-3 py-1 text-ui-base font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-input-border-focused",
        active
          ? "bg-selected text-foreground"
          : "text-foreground-subtle hover:bg-hover hover:text-foreground",
      )}
    >
      {isError ? (
        <AlertCircle className="size-3 text-destructive" aria-hidden="true" />
      ) : isLoading ? (
        <SpinnerRing className="size-3 text-foreground-subtle" />
      ) : null}
      <span className="max-w-36 truncate">{label}</span>
    </button>
  );
}

/** 统一市场底部分页栏：左侧范围总数，右侧每页条数选择器 + 上下页与折叠页码。 */
export function MarketplacePaginationBar({
  currentPage,
  totalPages,
  pageSize,
  loadingMore = false,
  paginationLabel,
  rangeText,
  pageSizeLabel,
  pageSizeOptionText,
  prevLabel,
  nextLabel,
  pageNumberLabel,
  onPageChange,
  onPageSizeChange,
  testIdPrefix,
}: {
  currentPage: number;
  totalPages: number;
  pageSize: number;
  loadingMore?: boolean;
  paginationLabel: string;
  rangeText: string;
  pageSizeLabel: string;
  pageSizeOptionText: (size: number) => string;
  prevLabel: string;
  nextLabel: string;
  pageNumberLabel: (page: number) => string;
  onPageChange: (page: number) => void;
  onPageSizeChange: (size: number) => void;
  testIdPrefix: string;
}) {
  const pageItems = useMemo(
    () => buildMarketplacePageItems(currentPage, totalPages),
    [currentPage, totalPages],
  );

  return (
    <nav
      aria-label={paginationLabel}
      data-testid={`${testIdPrefix}-pagination`}
      className="flex shrink-0 flex-wrap items-center justify-between gap-2 pt-0.5 text-ui-sm"
    >
      <span
        data-testid={`${testIdPrefix}-page-summary`}
        className="flex items-center gap-2 text-foreground-subtle tabular-nums"
      >
        {rangeText}
        {loadingMore ? (
          <SpinnerRing className="size-3.5 text-foreground-subtle" />
        ) : null}
      </span>

      <div className="flex flex-wrap items-center gap-2">
        <Select
          value={String(pageSize)}
          onValueChange={(value) => {
            const next = Number.parseInt(value, 10);
            if (Number.isFinite(next) && next > 0) onPageSizeChange(next);
          }}
        >
          <SelectTrigger
            aria-label={pageSizeLabel}
            data-testid={`${testIdPrefix}-page-size`}
            variant="outline"
            size="default"
            className="h-7 min-w-24 bg-surface px-2.5 text-ui-sm tabular-nums"
          >
            <SelectValue>{pageSizeOptionText(pageSize)}</SelectValue>
          </SelectTrigger>
          <SelectContent position="popper" side="top" align="end">
            {MARKETPLACE_PAGE_SIZE_OPTIONS.map((size) => (
              <SelectItem key={size} value={String(size)}>
                {pageSizeOptionText(size)}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>

        {totalPages > 1 ? (
          <div className="flex items-center gap-1">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={currentPage <= 1}
              onClick={() => onPageChange(currentPage - 1)}
              className="h-7 px-2 text-ui-sm text-foreground-subtle hover:text-foreground"
            >
              <ChevronLeft className="size-3.5" aria-hidden="true" />
              {prevLabel}
            </Button>

            <div className="flex items-center gap-0.5">
              {pageItems.map((item) =>
                typeof item === "string" ? (
                  <span
                    key={item}
                    className="flex size-7 items-center justify-center text-foreground-subtlest select-none"
                    aria-hidden="true"
                  >
                    …
                  </span>
                ) : (
                  <Button
                    bare
                    key={item}
                    type="button"
                    aria-label={pageNumberLabel(item)}
                    aria-current={item === currentPage ? "page" : undefined}
                    onClick={() => onPageChange(item)}
                    className={cn(
                      "inline-flex size-7 items-center justify-center rounded-md text-ui-sm tabular-nums transition-colors",
                      item === currentPage
                        ? "bg-surface font-medium text-foreground"
                        : "text-foreground-subtle hover:bg-hover hover:text-foreground",
                    )}
                  >
                    {item}
                  </Button>
                ),
              )}
            </div>

            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={currentPage >= totalPages}
              onClick={() => onPageChange(currentPage + 1)}
              className="h-7 px-2 text-ui-sm text-foreground-subtle hover:text-foreground"
            >
              {nextLabel}
              <ChevronRight className="size-3.5" aria-hidden="true" />
            </Button>
          </div>
        ) : null}
      </div>
    </nav>
  );
}
