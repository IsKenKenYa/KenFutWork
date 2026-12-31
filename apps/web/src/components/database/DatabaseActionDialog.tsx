"use client";

import { MoreHorizontal, X } from "lucide-react";
import {
  type ReactNode,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

/**
 * 将数据库工作台内部弹窗传送到 `document.body`，避免在 `side-pane`（右侧画布位）等
 * 独立堆叠上下文中被左侧聊天栏或横幅遮挡。
 */
export function DatabaseDialogPortal({ children }: { children: ReactNode }) {
  if (typeof document === "undefined") return null;
  return createPortal(children, document.body);
}

/** 测量容器当前可用宽度（使用回调 ref，支持条件挂载）；未布局（如 jsdom 为 0）时返回 null。 */
export function useElementWidth(): [
  (node: HTMLDivElement | null) => void,
  number | null,
] {
  const [el, setEl] = useState<HTMLDivElement | null>(null);
  const [width, setWidth] = useState<number | null>(null);

  const callbackRef = useCallback((node: HTMLDivElement | null) => {
    setEl(node);
  }, []);

  useLayoutEffect(() => {
    if (!el) return;
    const update = () => {
      const next = Math.round(el.clientWidth);
      setWidth((prev) => {
        const val = next > 0 ? next : null;
        return prev === val ? prev : val;
      });
    };
    update();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(update);
    observer.observe(el);
    return () => observer.disconnect();
  }, [el]);

  return [callbackRef, width];
}

export type ToolbarOverflowItem =
  | {
      type: "item";
      id: string;
      label: string;
      icon?: ReactNode;
      disabled?: boolean;
      danger?: boolean;
      onSelect: () => void;
    }
  | { type: "separator"; id: string };

/** 工具栏溢出「···」下拉菜单（Portal 渲染，避免被表格/侧栏裁剪，Esc 仅关自身）。 */
export function ToolbarOverflowMenu({
  items,
  label = "更多操作",
}: {
  items: readonly ToolbarOverflowItem[];
  label?: string;
}) {
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);
  const btnRef = useRef<HTMLButtonElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node | null;
      if (
        (menuRef.current && target && menuRef.current.contains(target)) ||
        (btnRef.current && target && btnRef.current.contains(target))
      ) {
        return;
      }
      setOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.stopPropagation();
        setOpen(false);
      }
    };
    const onClose = () => setOpen(false);
    document.addEventListener("pointerdown", onPointerDown);
    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("resize", onClose);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      window.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("resize", onClose);
    };
  }, [open]);

  const actionableCount = items.filter((item) => item.type === "item").length;
  if (actionableCount === 0) return null;

  const toggle = () => {
    if (open) {
      setOpen(false);
      return;
    }
    const rect = btnRef.current?.getBoundingClientRect();
    if (rect) {
      const estWidth = 152;
      const estHeight = items.reduce(
        (acc, item) => acc + (item.type === "separator" ? 9 : 28),
        10,
      );
      const left = Math.max(
        8,
        Math.min(rect.right - estWidth, window.innerWidth - estWidth - 8),
      );
      const top = Math.max(
        8,
        Math.min(rect.bottom + 4, window.innerHeight - estHeight - 8),
      );
      setPos({ left, top });
    }
    setOpen(true);
  };

  return (
    <>
      <Button
        bare
        ref={btnRef}
        type="button"
        data-testid="database-toolbar-overflow-btn"
        aria-label={label}
        aria-expanded={open}
        aria-haspopup="menu"
        title={label}
        onMouseDown={(e) => {
          // 防止点击「···」前先触发单元格输入框 onBlur 清空编辑态
          e.preventDefault();
        }}
        onClick={toggle}
        className={`inline-flex size-7 shrink-0 items-center justify-center rounded-md border border-border/80 bg-background text-muted-foreground transition-colors hover:bg-accent hover:text-foreground ${
          open ? "bg-accent text-foreground" : ""
        }`}
      >
        <MoreHorizontal className="size-3.5" />
      </Button>
      {open && pos ? (
        <DatabaseDialogPortal>
          <div
            ref={menuRef}
            role="menu"
            data-testid="database-toolbar-overflow-menu"
            style={{ left: pos.left, top: pos.top }}
            className="fixed z-[130] min-w-[152px] rounded-lg border border-border/80 bg-popover p-1 text-xs text-popover-foreground shadow-lg"
          >
            {items.map((item) =>
              item.type === "separator" ? (
                <div key={item.id} className="my-1 h-px bg-border/70" />
              ) : (
                <button
                  key={item.id}
                  type="button"
                  role="menuitem"
                  disabled={item.disabled}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => {
                    setOpen(false);
                    item.onSelect();
                  }}
                  className={`flex h-7 w-full items-center gap-2 rounded-md px-2 text-left transition-colors disabled:pointer-events-none disabled:opacity-40 ${
                    item.danger
                      ? "text-destructive hover:bg-destructive/10"
                      : "text-foreground hover:bg-accent"
                  }`}
                >
                  {item.icon ? (
                    <span className="shrink-0 opacity-80">{item.icon}</span>
                  ) : null}
                  <span>{item.label}</span>
                </button>
              ),
            )}
          </div>
        </DatabaseDialogPortal>
      ) : null}
    </>
  );
}

export interface DatabaseActionDialogProps {
  open: boolean;
  mode: "confirm" | "prompt";
  title: string;
  description?: string;
  confirmLabel?: string;
  cancelLabel?: string;
  danger?: boolean;
  initialValue?: string;
  placeholder?: string;
  /** prompt 模式下要求输入与该值完全一致才允许确认（用于删表等高危操作）。 */
  requiredMatch?: string;
  onCancel: () => void;
  onConfirm: (value: string) => void | Promise<void>;
}

/**
 * 数据库工作台通用确认 / 输入对话框（替代浏览器原生 window.confirm / window.prompt），
 * 保持与 KenFutWork 弹窗及 Tauri 桌面 WebView 视觉风格一致。
 */
export function DatabaseActionDialog({
  open,
  mode,
  title,
  description,
  confirmLabel = "确认",
  cancelLabel = "取消",
  danger = false,
  initialValue = "",
  placeholder = "",
  requiredMatch,
  onCancel,
  onConfirm,
}: DatabaseActionDialogProps) {
  const [value, setValue] = useState(initialValue);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setValue(initialValue);
    setBusy(false);
    setError(null);
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.stopPropagation();
        onCancel();
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [open, initialValue, onCancel]);

  if (!open) return null;

  const promptValid =
    mode !== "prompt" ||
    (Boolean(value.trim()) &&
      (requiredMatch === undefined || value.trim() === requiredMatch));

  const submit = async () => {
    const trimmed = value.trim();
    if (!promptValid) return;
    setBusy(true);
    setError(null);
    try {
      await onConfirm(mode === "prompt" ? trimmed : "");
    } catch (err) {
      setError(err instanceof Error ? err.message : "操作失败");
    } finally {
      setBusy(false);
    }
  };

  return (
    <DatabaseDialogPortal>
      <div
        role="dialog"
        aria-modal="true"
        aria-label={title}
        data-testid="database-action-dialog"
        className="fixed inset-0 z-[120] flex items-center justify-center bg-black/40 p-4 backdrop-blur-[1px]"
        onMouseDown={(event) => {
          if (event.target === event.currentTarget && !busy) {
            onCancel();
          }
        }}
      >
        <div className="w-full max-w-sm overflow-hidden rounded-2xl border border-border/80 bg-background shadow-2xl">
          <div className="flex items-start justify-between gap-2 px-5 pt-4 pb-2">
            <h3 className="text-sm font-semibold text-foreground">{title}</h3>
            <Button
              bare
              type="button"
              disabled={busy}
              onClick={onCancel}
              aria-label="关闭对话框"
              className="inline-flex size-7 items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground disabled:opacity-40"
            >
              <X className="size-4" />
            </Button>
          </div>
          <div className="space-y-3 px-5 pb-4 text-xs">
            {description ? (
              <p className="leading-relaxed text-muted-foreground">
                {description}
              </p>
            ) : null}
            {mode === "prompt" ? (
              <Input
                unstyled
                type="text"
                aria-label={title}
                ref={(el) => el?.focus()}
                value={value}
                onChange={(e) => setValue(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    void submit();
                  }
                }}
                placeholder={placeholder}
                className="h-9 w-full rounded-lg border border-border/80 bg-background px-3 text-sm text-foreground outline-none focus:border-foreground/50"
              />
            ) : null}
            {error ? (
              <div className="rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-destructive">
                {error}
              </div>
            ) : null}
          </div>
          <div className="flex items-center justify-end gap-2 border-t border-border/70 px-5 py-3">
            <Button
              bare
              type="button"
              disabled={busy}
              onClick={onCancel}
              className="inline-flex h-8 items-center rounded-lg px-3 text-xs font-medium text-muted-foreground hover:bg-accent hover:text-foreground disabled:opacity-40"
            >
              {cancelLabel}
            </Button>
            <Button
              bare
              type="button"
              disabled={busy || !promptValid}
              onClick={() => void submit()}
              className={`inline-flex h-8 items-center rounded-lg px-3.5 text-xs font-medium transition-colors disabled:opacity-40 ${
                danger
                  ? "bg-destructive text-destructive-foreground hover:bg-destructive/90"
                  : "bg-primary text-primary-foreground hover:bg-primary/90"
              }`}
            >
              {confirmLabel}
            </Button>
          </div>
        </div>
      </div>
    </DatabaseDialogPortal>
  );
}
