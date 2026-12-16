"use client";

import { X } from "lucide-react";
import { type ReactNode, useEffect, useState } from "react";
import { createPortal } from "react-dom";

/**
 * 将数据库工作台内部弹窗传送到 `document.body`，避免在 `side-pane`（右侧画布位）等
 * 独立堆叠上下文中被左侧聊天栏或横幅遮挡。
 */
export function DatabaseDialogPortal({ children }: { children: ReactNode }) {
  if (typeof document === "undefined") return null;
  return createPortal(children, document.body);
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
            <button
              type="button"
              disabled={busy}
              onClick={onCancel}
              aria-label="关闭对话框"
              className="inline-flex size-7 items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground disabled:opacity-40"
            >
              <X className="size-4" />
            </button>
          </div>
          <div className="space-y-3 px-5 pb-4 text-xs">
            {description ? (
              <p className="leading-relaxed text-muted-foreground">
                {description}
              </p>
            ) : null}
            {mode === "prompt" ? (
              <input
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
            <button
              type="button"
              disabled={busy}
              onClick={onCancel}
              className="inline-flex h-8 items-center rounded-lg px-3 text-xs font-medium text-muted-foreground hover:bg-accent hover:text-foreground disabled:opacity-40"
            >
              {cancelLabel}
            </button>
            <button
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
            </button>
          </div>
        </div>
      </div>
    </DatabaseDialogPortal>
  );
}
