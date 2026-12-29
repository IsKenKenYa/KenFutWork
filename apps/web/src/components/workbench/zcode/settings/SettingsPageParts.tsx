import { useGlass } from "@kenfutwork/ui";
import { CodeBlock } from "@zui/components/ai-elements/code-block.js";
import { cn } from "@zui/components/lib/utils.js";
import { Card, CardContent } from "@zui/components/ui/card.js";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@zui/components/ui/select.js";
import { useZCodeIntl } from "@zui/i18n/IntlProvider.js";
import {
  CODE_PREVIEW_THEME_OPTIONS,
  SETTINGS_PREVIEW_CODE,
} from "@zui/lib/codePreviewPreferences.js";
import type { CSSProperties, ReactNode } from "react";
import type { BundledTheme } from "shiki";

/**
 * Settings 与同级管理页在窗口框架内共享同一内容列。
 * Automations 曾在 shell 与页面内各自居中、加 padding，导致它与 Skills 等
 * Settings 功能的标题起点、顶部基线和内容宽度不一致。
 */
export const SETTINGS_FRAME_CONTENT_CLASSNAME =
  "mx-auto w-full max-w-4xl px-4 pb-8 pt-0 lg:px-8 lg:pb-10";

/**
 * 设置页列表/市场/规则类弹窗的统一大尺寸外壳：宽 84vw（上限 1160px）、高 86vh（上限 860px），
 * 小屏自动贴边留出 2rem 安全边距，避免市场列表与权限规则表在宽屏下显得局促。
 */
export const SETTINGS_LARGE_DIALOG_CLASSNAME =
  "h-[min(86vh,860px)] max-h-[calc(100vh-2rem)] w-[min(84vw,1160px)] max-w-[calc(100vw-2rem)]";

export function ThemeSelect<T extends string>({
  label,
  options,
  value,
  onValueChange,
}: {
  label: string;
  options: { value: T; label: ReactNode }[];
  value: T;
  onValueChange: (value: T) => void;
}) {
  const glass = useGlass();
  const select = (next: string | null) => {
    if (next !== null) onValueChange(next as T);
  };
  if (glass) {
    return (
      <glass.GlassSelect
        label={null}
        aria-label={label}
        className="w-[260px]! max-w-full min-w-0 [&>button]:h-8 [&>button]:px-3 [&>button]:text-ui-base"
        options={options}
        value={value}
        onValueChange={select}
      />
    );
  }
  return (
    <Select value={value} onValueChange={select}>
      <SelectTrigger size="lg" aria-label={label} className="w-[260px] max-w-full min-w-0 justify-between">
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        {options.map((option) => (
          <SelectItem key={option.value} value={option.value}>
            {option.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

export function ThemePreviewCard({
  mode,
  title,
  themeName,
  theme,
  isActive,
  showLineNumbers,
  wrapLongLines,
  fontSizePx,
}: {
  mode: "light" | "dark";
  title: string;
  themeName: string;
  theme: BundledTheme;
  isActive: boolean;
  showLineNumbers: boolean;
  wrapLongLines: boolean;
  fontSizePx: number;
}) {
  const { intl } = useZCodeIntl();
  const previewSurfaceClassName =
    mode === "light" ? "ring-1 ring-black/5" : "ring-1 ring-white/8";
  const previewThemeStyle = {
    "--color-background": mode === "light" ? "#f8f8f8" : "#161616",
    "--color-card": mode === "light" ? "#f8f8f8" : "#161616",
    "--color-foreground": mode === "light" ? "#0d0d0d" : "#ffffff",
  } as CSSProperties;

  return (
    <div className="overflow-hidden rounded-xl border border-border bg-card">
      <div className="flex items-center justify-between gap-3 border-b border-border px-4 py-3">
        <div>
          <div className="text-ui-base font-semibold text-foreground">
            {title}
          </div>
          <div className="text-ui-base text-foreground-subtle">{themeName}</div>
        </div>
        <span
          className={`rounded-md px-2.5 py-1 text-ui-xs font-medium ${
            isActive
              ? "bg-selected text-foreground"
              : "bg-surface text-foreground-subtle"
          }`}
        >
          {intl.formatMessage({
            id: isActive
              ? "settings.previewBadge.active"
              : `settings.previewBadge.${mode}`,
          })}
        </span>
      </div>
      <div className="p-2">
        <CodeBlock
          code={SETTINGS_PREVIEW_CODE}
          language="typescript"
          theme={theme}
          showLineNumbers={showLineNumbers}
          wrapLongLines={wrapLongLines}
          fontSizePx={fontSizePx}
          // Light/Dark Preview 是预览目标主题，不应继承当前应用主题的 background token。
          // CodeBlock 内部会把 @pierre/diffs 背景映射到 card，这里同时固定 background/card。
          className={`overflow-hidden border-0 bg-background ${previewSurfaceClassName}`}
          style={previewThemeStyle}
        />
      </div>
    </div>
  );
}

export function SettingsRow({
  label,
  description,
  control,
  detail,
  controlLayout = "default",
}: {
  label: ReactNode;
  description?: ReactNode;
  control: ReactNode;
  detail?: ReactNode;
  controlLayout?: "default" | "wide";
}) {
  return (
    <div className="border-t border-border px-4 py-3 first:border-t-0">
      <div
        className={cn(
          "grid items-center gap-4",
          controlLayout === "wide"
            ? "grid-cols-1 sm:grid-cols-[minmax(0,1fr)_auto]"
            : "grid-cols-[minmax(0,1fr)_192px]",
        )}
      >
        <div className="min-w-0">
          <div className="text-ui-base font-medium text-foreground">
            {label}
          </div>
          {description ? (
            <div className="mt-1 text-ui-caption leading-normal text-foreground-subtle">
              {description}
            </div>
          ) : null}
        </div>
        <div className="flex shrink-0 flex-wrap items-center justify-end gap-2">
          {control}
        </div>
      </div>
      {detail ? <div className="mt-2.5">{detail}</div> : null}
    </div>
  );
}

/**
 * 设置页分组标题：与设置页其他分区同级（14px / 中等粗细 / 次要色）。
 *
 * 颜色用 `foreground-subtle`：浏览器控制页的分组标题就是这个色（60% 灰），
 * 标题比行标签（`foreground`）低一档，用户视线才先落在配置行上。
 */
export function SettingsSubheading({ children }: { children: ReactNode }) {
  return (
    <h3 className="text-ui-base font-medium text-foreground-subtle">
      {children}
    </h3>
  );
}

export function SettingsGroupCard({ children }: { children: ReactNode }) {
  return (
    <Card className="overflow-hidden rounded-xl border border-border bg-card py-0 shadow-none">
      <CardContent className="space-y-0 px-0">{children}</CardContent>
    </Card>
  );
}

export function SettingsBadge({ children }: { children: ReactNode }) {
  return (
    <span className="inline-flex shrink-0 items-center whitespace-nowrap rounded-md border border-border bg-card px-2.5 py-1 text-ui-sm font-medium text-foreground-subtle">
      {children}
    </span>
  );
}

export function getThemeOptionLabel(value: BundledTheme): string {
  return (
    CODE_PREVIEW_THEME_OPTIONS.find((option) => option.value === value)
      ?.label ?? value
  );
}
