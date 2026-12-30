/**
 * 轻量 toast 提示
 *
 * 由页面 Provider 直接挂载到现有 React 树；非锚点提示复用主题 Toast SDK，锚点提示保留经典 renderer。
 * 调用方式：`import { toast } from "@zui/components/ui/toast.js"; toast("message");`
 */
import { useThemeComponents, type ThemeComponents } from "@kenfutwork/ui";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { Info, TriangleAlert, X } from "lucide-react";
import { cn } from "@zui/components/lib/utils.js";
import { Button } from "@zui/components/ui/button.js";

export type ToastPosition = "top-center" | "top-right" | "bottom-left" | "bottom-center";
export type ToastVariant = "default" | "update" | "info" | "warning" | "success" | "error";

export interface ToastOptions {
  durationMs?: number | undefined;
  position?: ToastPosition | undefined;
  variant?: ToastVariant | undefined;
  actionLabel?: string | undefined;
  onAction?: (() => void) | undefined;
  dismissible?: boolean | undefined;
  dismissLabel?: string | undefined;
  anchorId?: string | undefined;
  /** 同一业务目标与动作的稳定键；新结果替换旧结果并移到栈底。 */
  dedupeKey?: string | undefined;
}

export interface ToastItem {
  id: number;
  message: string;
  durationMs: number;
  position: ToastPosition;
  variant?: ToastVariant | undefined;
  actionLabel?: string | undefined;
  onAction?: (() => void) | undefined;
  dismissible?: boolean | undefined;
  dismissLabel?: string | undefined;
  anchorId?: string | undefined;
  dedupeKey?: string | undefined;
}

export function upsertToastItem(items: readonly ToastItem[], item: ToastItem): ToastItem[] {
  if (!item.dedupeKey) {
    const existingIndex = items.findIndex((current) => current.id === item.id);
    if (existingIndex === -1) return [...items, item];
    return items.map((current, index) => (index === existingIndex ? item : current));
  }
  return [
    ...items.filter(
      (current) => current.id !== item.id && current.dedupeKey !== item.dedupeKey,
    ),
    item,
  ];
}

export function resolveToastStackClassName(position: ToastPosition): string {
  const bottomInset = "bottom-[calc(1rem+env(safe-area-inset-bottom))]";
  switch (position) {
    case "top-center":
      return "fixed top-16 left-1/2 z-[9999] flex -translate-x-1/2 flex-col items-center gap-2";
    case "top-right":
      return "fixed right-4 top-16 z-[9999] flex max-w-[calc(100vw-2rem)] flex-col items-end gap-2";
    case "bottom-center":
      return `fixed ${bottomInset} left-1/2 z-[9999] flex -translate-x-1/2 flex-col items-center gap-2`;
    case "bottom-left":
      return `fixed ${bottomInset} left-4 z-[9999] flex flex-col items-start gap-2`;
  }
}

export type ToastUpdate = Partial<Omit<ToastItem, "id">>;

let nextId = 0;
let addToast: ((item: ToastItem) => void) | null = null;
let removeToast: ((id: number) => void) | null = null;
let updateToastItem: ((id: number, patch: ToastUpdate) => void) | null = null;
const DEFAULT_TOAST_DURATION_MS = 3000;
const TOAST_TRANSITION_DURATION_MS = 200;
type ThemeToastApi = NonNullable<ThemeComponents["Toast"]>["toast"];

export function ToastContainer() {
  const [items, setItems] = useState<ToastItem[]>([]);
  const itemsRef = useRef<ToastItem[]>([]);
  const theme = useThemeComponents();
  const notify = theme.Toast?.toast;

  useLayoutEffect(() => {
    const removeState = (id: number) => {
      const next = itemsRef.current.filter((item) => item.id !== id);
      itemsRef.current = next;
      setItems(next);
    };
    const dispatchToast = (item: ToastItem, toastApi: ThemeToastApi) => {
      const lines = item.message.split("\n");
      const title = lines[0] ?? item.message;
      const description = lines.length > 1 ? lines.slice(1).join("\n") : undefined;
      const options = {
        id: String(item.id),
        ...(description ? { description } : {}),
        duration:
          !Number.isFinite(item.durationMs) || item.durationMs <= 0
            ? Number.POSITIVE_INFINITY
            : item.durationMs,
        ...(item.dismissible !== undefined ? { dismissible: item.dismissible } : {}),
        ...(item.actionLabel && item.onAction
          ? { action: { label: item.actionLabel, onAction: item.onAction } }
          : {}),
        onDismiss: () => removeState(item.id),
      };
      if (item.variant === "success") {
        toastApi.success(title, options);
      } else if (item.variant === "error") {
        toastApi.error(title, options);
      } else if (item.variant === "info") {
        toastApi.info(title, options);
      } else if (item.variant === "warning") {
        toastApi.warning(title, options);
      } else {
        toastApi(title, options);
      }
    };

    addToast = (item: ToastItem) => {
      const previous = item.dedupeKey
        ? itemsRef.current.find((current) => current.dedupeKey === item.dedupeKey)
        : undefined;
      if (previous && previous.id !== item.id && !previous.anchorId) {
        notify?.dismiss(String(previous.id));
      }
      if (notify && !item.anchorId) {
        dispatchToast(item, notify);
      }
      const next = upsertToastItem(itemsRef.current, item);
      itemsRef.current = next;
      setItems(next);
    };
    removeToast = (id: number) => {
      const item = itemsRef.current.find((current) => current.id === id);
      if (item && !item.anchorId) notify?.dismiss(String(id));
      removeState(id);
    };
    updateToastItem = (id: number, patch: ToastUpdate) => {
      const item = itemsRef.current.find((current) => current.id === id);
      if (!item) return;
      addToast?.({ ...item, ...patch });
    };

    return () => {
      addToast = null;
      removeToast = null;
      updateToastItem = null;
    };
  }, [notify]);

  const handleRemove = useCallback((id: number) => removeToast?.(id), []);
  const visibleItems = notify ? items.filter((item) => item.anchorId) : items;

  const topCenterItems = visibleItems.filter((item) => item.position === "top-center" && !item.anchorId);
  const topRightItems = visibleItems.filter((item) => item.position === "top-right");
  const bottomLeftItems = visibleItems.filter((item) => item.position === "bottom-left");
  const bottomCenterItems = visibleItems.filter((item) => item.position === "bottom-center");
  const anchoredTopCenterItems = new Map<string, ToastItem[]>();
  for (const item of visibleItems) {
    if (item.position !== "top-center" || !item.anchorId) continue;
    const anchorItems = anchoredTopCenterItems.get(item.anchorId) ?? [];
    anchorItems.push(item);
    anchoredTopCenterItems.set(item.anchorId, anchorItems);
  }

  return (
    <>
      {/* 顶部居中 */}
      <div className={resolveToastStackClassName("top-center")}>
        {topCenterItems.map((item) => (
          <ToastMessage key={item.id} item={item} onDone={handleRemove} />
        ))}
      </div>
      {/* 右上角：与表单状态相关的可操作提示。 */}
      <div className={resolveToastStackClassName("top-right")}>
        {topRightItems.map((item) => (
          <ToastMessage key={item.id} item={item} onDone={handleRemove} />
        ))}
      </div>
      {/* 左下角 */}
      <div className={resolveToastStackClassName("bottom-left")}>
        {bottomLeftItems.map((item) => (
          <ToastMessage key={item.id} item={item} onDone={handleRemove} isBottom />
        ))}
      </div>
      {/* 底部居中：保存和连通性等操作结果固定在窗口底部，不随设置内容滚动。 */}
      <div className={resolveToastStackClassName("bottom-center")}>
        {bottomCenterItems.map((item) => (
          <ToastMessage key={item.id} item={item} onDone={handleRemove} isBottom />
        ))}
      </div>
      {[...anchoredTopCenterItems].map(([anchorId, anchorItems]) => (
        <AnchoredToastStack
          key={anchorId}
          anchorId={anchorId}
          items={anchorItems}
          onDone={handleRemove}
        />
      ))}
    </>
  );
}

export function resolveToastAnchorLeft(rect: Pick<DOMRect, "left" | "width">): number {
  return rect.left + rect.width / 2;
}

export function AnchoredToastStack({
  anchorId,
  items,
  onDone,
}: {
  anchorId: string;
  items: ToastItem[];
  onDone: (id: number) => void;
}) {
  const [left, setLeft] = useState<number | null>(null);

  useEffect(() => {
    let observedAnchor: HTMLElement | null = null;
    const resizeObserver =
      typeof ResizeObserver === "undefined" ? null : new ResizeObserver(() => syncPosition());

    const syncPosition = () => {
      const anchor = document.getElementById(anchorId);
      if (anchor !== observedAnchor) {
        if (observedAnchor) resizeObserver?.unobserve(observedAnchor);
        observedAnchor = anchor;
        if (observedAnchor) resizeObserver?.observe(observedAnchor);
      }
      setLeft(
        observedAnchor ? resolveToastAnchorLeft(observedAnchor.getBoundingClientRect()) : null,
      );
    };
    syncPosition();

    const mutationObserver =
      typeof MutationObserver === "undefined" ? null : new MutationObserver(syncPosition);
    mutationObserver?.observe(document.body, { childList: true, subtree: true });
    window.addEventListener("resize", syncPosition);
    document.addEventListener("scroll", syncPosition, {
      capture: true,
      passive: true,
    });

    return () => {
      resizeObserver?.disconnect();
      mutationObserver?.disconnect();
      window.removeEventListener("resize", syncPosition);
      document.removeEventListener("scroll", syncPosition, true);
    };
  }, [anchorId]);

  return (
    <div
      className={cn(resolveToastStackClassName("top-center"))}
      style={left === null ? undefined : { left }}
    >
      {items.map((item) => (
        <ToastMessage key={item.id} item={item} onDone={onDone} />
      ))}
    </div>
  );
}

function ToastMessage({
  item,
  onDone,
  isBottom,
}: {
  item: ToastItem;
  onDone: (id: number) => void;
  isBottom?: boolean;
}) {
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    // 触发进入动画
    requestAnimationFrame(() => setVisible(true));

    if (!Number.isFinite(item.durationMs) || item.durationMs <= 0) {
      return undefined;
    }

    const timer = setTimeout(() => {
      setVisible(false);
      // 等退出动画结束后移除
      setTimeout(() => onDone(item.id), TOAST_TRANSITION_DURATION_MS);
    }, item.durationMs);

    return () => clearTimeout(timer);
    // 持续中的 Toast 使用 duration=0；切换到终态时更新 duration，重新启动自动消失计时器。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [item.durationMs]);

  const isUpdate = item.variant === "update";
  const [title, ...bodyLines] = item.message.split("\n");
  const body = bodyLines.join("\n").trim();
  const dismissWithTransition = () => {
    setVisible(false);
    window.setTimeout(() => onDone(item.id), TOAST_TRANSITION_DURATION_MS);
  };
  const handleAction = () => {
    item.onAction?.();
    dismissWithTransition();
  };

  return (
    <ToastMessageView
      item={item}
      visible={visible}
      isBottom={isBottom}
      title={title}
      body={body}
      onAction={handleAction}
      onDismiss={dismissWithTransition}
    />
  );
}

export function ToastMessageView({
  item,
  visible,
  isBottom,
  title,
  body,
  onAction,
  onDismiss,
}: {
  item: ToastItem;
  visible: boolean;
    isBottom?: boolean | undefined;
  title?: string | undefined;
  body?: string | undefined;
  onAction?: (() => void) | undefined;
  onDismiss?: (() => void) | undefined;
}) {
  const isUpdate = item.variant === "update";
  const isNotice = item.variant === "info" || item.variant === "warning";
  const isTopRight = item.position === "top-right";
  const [fallbackTitle, ...fallbackBodyLines] = item.message.split("\n");
  const displayTitle = title ?? fallbackTitle;
  const displayBody = body ?? fallbackBodyLines.join("\n").trim();

  return (
    <div
      className={cn(
        "rounded-2xl border bg-toast/60 text-ui-base shadow-lg backdrop-blur-xl transition-[transform,opacity] duration-200 ease-[cubic-bezier(0.77,0,0.175,1)] motion-reduce:transform-none motion-reduce:transition-opacity",
        isUpdate
          ? "origin-bottom-left w-[min(300px,calc(100vw-1rem))] max-w-[min(300px,calc(100vw-1rem))] border-popover-border text-foreground shadow-lg"
          : isNotice
            ? "w-[min(536px,calc(100vw-2rem))] border-border text-foreground"
            : "border-border px-4 py-3 text-foreground whitespace-pre-line",
        // 右上角 Toast 曾复用顶部居中的纵向缩放动画，无法表达其从右侧进入的空间关系。
        isTopRight
          ? visible
            ? "translate-x-0 opacity-100"
            : "translate-x-[calc(100%+1rem)] opacity-0"
          : isBottom
            ? visible
              ? "translate-y-0 scale-100 opacity-100"
              : "translate-y-1 scale-[0.98] opacity-0"
            : visible
              ? "translate-y-0 scale-100 opacity-100"
              : "-translate-y-1 scale-[0.98] opacity-0",
      )}
    >
      {isUpdate ? (
        <div className="grid min-w-0 grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-2 px-2.5 py-2">
          <span
            className="size-2 shrink-0 rounded-full bg-primary/80 ring-4 ring-accent"
            aria-hidden="true"
          />
          <div className="min-w-0 flex-1">
            <div className="truncate text-ui-base font-medium text-foreground">{displayTitle}</div>
            {displayBody ? (
              <div className="mt-0.5 truncate text-ui-base leading-4 text-foreground-subtle">
                {displayBody}
              </div>
            ) : null}
          </div>
          {item.actionLabel ? (
            <Button
              bare
              type="button"
              onClick={onAction ?? item.onAction}
              className="h-7 max-w-14 shrink-0 truncate rounded-md bg-secondary px-2 text-ui-base font-medium text-foreground transition-colors hover:bg-hover"
            >
              {item.actionLabel}
            </Button>
          ) : null}
        </div>
      ) : isNotice ? (
        // 固定最小高度会在 12px 内容 padding 之外继续补高，产生额外上下留白。
        <div className="flex min-w-0 items-center gap-4 px-4">
          {item.variant === "warning" ? (
            <TriangleAlert className="size-4 shrink-0 text-warning" aria-hidden="true" />
          ) : (
            <Info className="size-4 shrink-0 text-foreground-subtle" aria-hidden="true" />
          )}
          <div className="flex min-w-0 flex-[1_0_0] items-start gap-4 py-3 text-sm">
            <div className="min-w-0 flex-1 leading-5">
              <div className="text-foreground">{displayTitle}</div>
              {displayBody ? (
                <div className="mt-0.5 whitespace-pre-line text-foreground-subtle">
                  {displayBody}
                </div>
              ) : null}
            </div>
            {/* Toast 继承可缩放 UI 字号，固定 18px 行高会在大字号下压缩操作文案。*/}
            {item.actionLabel ? (
              <Button
                bare
                type="button"
                onClick={onAction ?? item.onAction}
                // 长团队名等具体目标不能把窄屏 Toast 撑出视口；保留完整名称并允许换行。
                className="max-w-1/2 self-center shrink-0 whitespace-normal break-words text-left font-medium leading-snug text-foreground underline underline-offset-2 hover:text-foreground-subtle"
              >
                {item.actionLabel}
              </Button>
            ) : null}
          </div>
          {item.dismissible ? (
            <Button
              bare
              type="button"
              onClick={onDismiss}
              aria-label={item.dismissLabel ?? "Close"}
              className="flex size-6 shrink-0 items-center justify-center rounded-md text-foreground-subtle hover:bg-hover hover:text-foreground"
            >
              <X className="size-3.5" aria-hidden="true" />
            </Button>
          ) : null}
        </div>
      ) : (
        item.message
      )}
    </div>
  );
}

export function toast(message: string, options?: ToastOptions): number {
  const id = nextId++;
  addToast?.({
    id,
    message,
    durationMs: options?.durationMs ?? DEFAULT_TOAST_DURATION_MS,
    position: options?.position ?? "top-center",
    variant: options?.variant ?? "default",
    actionLabel: options?.actionLabel,
    onAction: options?.onAction,
    dismissible: options?.dismissible,
    dismissLabel: options?.dismissLabel,
    anchorId: options?.anchorId,
    dedupeKey: options?.dedupeKey,
  });
  return id;
}

/** 更新已有 Toast，适合把同一长耗时操作的阶段变化收敛到一个提示中。 */
export function updateToast(id: number, patch: ToastUpdate): void {
  updateToastItem?.(id, patch);
}

export function dismissToast(id: number): void {
  removeToast?.(id);
}
