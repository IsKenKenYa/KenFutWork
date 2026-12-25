"use client";

import { Switch } from "@kenfutwork/ui";
import { SETTINGS_ROW_MIN_HEIGHT } from "@/lib/settings-layout";

/**
 * 设置里的**单个开关行**：标签在左、开关在右。
 *
 * **没有副标题**——复述标签的副标题按 2026-09-27 口径一律不写；时机这类一句话事实
 * 走操作回执（调用方自己显示），不常驻在行里。
 */
export function SettingsToggle({
  label,
  checked,
  onChange,
  disabled = false,
}: {
  label: string;
  checked: boolean;
  onChange?: (next: boolean) => void;
  disabled?: boolean;
}) {
  return (
    <div
      className={`flex items-center justify-between gap-4 px-3 py-2 ${SETTINGS_ROW_MIN_HEIGHT}`}
    >
      <span className="text-sm">
        {label}
        {disabled ? (
          <span className="ml-2 rounded bg-muted px-1.5 py-0.5 text-xs text-muted-foreground">
            暂不可用
          </span>
        ) : null}
      </span>
      <Switch
        checked={checked}
        disabled={disabled}
        aria-label={label}
        onCheckedChange={(next) => onChange?.(next)}
      />
    </div>
  );
}
