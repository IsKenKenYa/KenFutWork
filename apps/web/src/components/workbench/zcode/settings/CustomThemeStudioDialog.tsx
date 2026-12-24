import { appearanceSettingsSchema } from "@kenfutwork/shared";
import { useOptionalAppearance } from "@kenfutwork/ui";
import { Button } from "@zui/components/ui/button.js";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@zui/components/ui/dialog.js";
import { Input } from "@zui/components/ui/input.js";
import {
  CheckIcon,
  CopyIcon,
  DownloadIcon,
  PaletteIcon,
  UploadIcon,
} from "lucide-react";
import { useState } from "react";
import {
  buildTokensFromSwatches,
  normalizeHexColor,
  parseUiThemePackJson,
  saveCustomUiTheme,
  toAppearanceCustomTheme,
  type UiThemeDefinition,
  type UiThemeSwatches,
} from "../lib/uiThemes";
import { SettingsSegmentedTabs } from "./SettingsSegmentedTabs";

type StudioMode = "visual" | "json";
type Polarity = "dark" | "light";

const ACCENT_PRESETS = [
  { name: "深海蓝", light: "#2563eb", dark: "#60a5fa" },
  { name: "极光青", light: "#0d9488", dark: "#2dd4bf" },
  { name: "翡翠绿", light: "#16a34a", dark: "#4ade80" },
  { name: "琥珀金", light: "#b45309", dark: "#f59e0b" },
  { name: "星云紫", light: "#7c3aed", dark: "#a78bfa" },
  { name: "绯红橙", light: "#dc2626", dark: "#f87171" },
] as const;

const SWATCH_LABELS = ["主背景", "侧边栏", "卡片面", "强调色"] as const;

function paletteTokens(
  source: UiThemeDefinition,
  swatches: UiThemeSwatches,
  mode: Polarity,
) {
  const next = buildTokensFromSwatches(swatches[mode], mode);
  const overrides = source.tokens?.[mode];
  if (!overrides) return next;

  // 只更新受本次配色变化影响的变量，保留导入主题或插件的其余配色。
  const original = buildTokensFromSwatches(source.swatches[mode], mode);
  for (const [key, value] of Object.entries(overrides)) {
    if (original[key] === next[key]) next[key] = value;
  }
  return next;
}

function ColorFieldRow({
  label,
  value,
  onChange,
}: {
  label: string;
  value: string;
  onChange: (next: string) => void;
}) {
  return (
    <div className="flex min-w-0 flex-wrap items-center justify-between gap-3 rounded-lg border border-border bg-surface/50 px-3 py-2">
      <span className="text-ui-base text-foreground">{label}</span>
      <div className="flex items-center gap-2">
        <input
          type="color"
          aria-label={`${label}取色`}
          value={normalizeHexColor(value, "#2563eb")}
          onChange={(event) => onChange(event.currentTarget.value)}
          className="h-8 w-9 shrink-0 cursor-pointer rounded border border-border bg-transparent p-0.5"
        />
        <Input
          aria-label={label}
          value={value}
          onChange={(event) => onChange(event.currentTarget.value)}
          className="h-9 w-[10ch] shrink-0 font-mono text-ui-base"
        />
      </div>
    </div>
  );
}

export function CustomThemeStudioDialog({
  initialMode = "visual",
  source,
  editing,
  defaultPolarity,
  onOpenChange,
}: {
  initialMode?: StudioMode;
  source: UiThemeDefinition;
  editing: boolean;
  defaultPolarity: Polarity;
  onOpenChange: (open: boolean) => void;
}) {
  const appearanceCtx = useOptionalAppearance();
  const [mode, setMode] = useState<StudioMode>(initialMode);
  const [polarity, setPolarity] = useState<Polarity>(defaultPolarity);
  const [name, setName] = useState(editing ? source.name : "我的主题");
  const [swatches, setSwatches] = useState<UiThemeSwatches>(source.swatches);
  // 手填的 JSON 和可视化配色分别保留，切换页签时不覆盖输入。
  const [jsonDraft, setJsonDraft] = useState(
    initialMode === "json" ? "" : undefined,
  );
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const visualDraft = {
    ...(editing
      ? {
          id: source.id,
          tagline: source.tagline,
          ...(source.basePack ? { basePack: source.basePack } : {}),
          ...(source.surface ? { surface: source.surface } : {}),
          ...(source.zones ? { zones: source.zones } : {}),
          ...(source.author ? { author: source.author } : {}),
          ...(source.version ? { version: source.version } : {}),
        }
      : {}),
    tokens: {
      light: paletteTokens(source, swatches, "light"),
      dark: paletteTokens(source, swatches, "dark"),
    },
    name,
    swatches,
  };
  const jsonText =
    jsonDraft ??
    (mode === "json"
      ? JSON.stringify({ schemaVersion: 1, ...visualDraft }, null, 2)
      : "");

  const activePalette = swatches[polarity];
  const preview = visualDraft.tokens[polarity];
  const previewBg = preview["--background"];
  const previewSidebar = preview["--sidebar"];
  const previewCard = preview["--card"];
  const previewAccent = preview["--primary"];
  const previewInk = preview["--foreground"];
  const previewSubtle = preview["--color-foreground-subtle"];
  const previewBtnInk = preview["--primary-foreground"];

  const updateColor = (index: 0 | 1 | 2 | 3, nextColor: string) => {
    setError(null);
    setSwatches((prev) => {
      const tuple = [...prev[polarity]] as [string, string, string, string];
      tuple[index] = nextColor;
      return { ...prev, [polarity]: tuple };
    });
  };

  const syncToAppearanceProvider = (saved: UiThemeDefinition) => {
    if (!appearanceCtx) return;
    const pack = toAppearanceCustomTheme(saved);
    const nextCustomThemes = [
      ...appearanceCtx.settings.customThemes.filter(
        (item) => item.id !== pack.id,
      ),
      pack,
    ];
    appearanceSettingsSchema.parse({
      ...appearanceCtx.settings,
      customThemes: nextCustomThemes,
      lightThemeId: pack.id,
      darkThemeId: pack.id,
      accentOverride: null,
      neutralPalette: "auto",
    });
    appearanceCtx.updateAppearance({
      customThemes: nextCustomThemes,
      lightThemeId: pack.id,
      darkThemeId: pack.id,
      accentOverride: null,
      neutralPalette: "auto",
    });
  };

  const handleSaveVisual = () => {
    setError(null);
    for (const variant of ["light", "dark"] as const) {
      const index = swatches[variant].findIndex(
        (color) => !normalizeHexColor(color, ""),
      );
      if (index !== -1) {
        setPolarity(variant);
        setError(`请为「${SWATCH_LABELS[index]}」填写有效颜色，例如 #2563eb`);
        return;
      }
    }
    try {
      const saved = saveCustomUiTheme(visualDraft);
      syncToAppearanceProvider(saved);
      onOpenChange(false);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "保存自定义主题失败");
    }
  };

  const handleImportJson = () => {
    setError(null);
    try {
      const parsedPack = parseUiThemePackJson(jsonText);
      if (appearanceCtx) {
        const nextCustomThemes = [
          ...appearanceCtx.settings.customThemes.filter(
            (item) => item.id !== parsedPack.id,
          ),
          parsedPack,
        ];
        appearanceSettingsSchema.parse({
          ...appearanceCtx.settings,
          customThemes: nextCustomThemes,
          lightThemeId: parsedPack.id,
          darkThemeId: parsedPack.id,
        });
      }
      const saved = saveCustomUiTheme({
        id: parsedPack.id,
        name: parsedPack.name,
        tagline: parsedPack.tagline,
        basePack: parsedPack.basePack,
        ...(parsedPack.surface ? { surface: parsedPack.surface } : {}),
        ...(parsedPack.zones ? { zones: parsedPack.zones } : {}),
        ...(parsedPack.author ? { author: parsedPack.author } : {}),
        ...(parsedPack.version ? { version: parsedPack.version } : {}),
        swatches: parsedPack.swatches,
        ...(parsedPack.tokens ? { tokens: parsedPack.tokens } : {}),
      });
      syncToAppearanceProvider(saved);
      onOpenChange(false);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "导入主题 JSON 失败");
    }
  };

  const handleCopyJson = async () => {
    try {
      await navigator.clipboard.writeText(jsonText);
      setCopied(true);
      setTimeout(() => setCopied(false), 1600);
    } catch {
      setError("无法写入剪贴板");
    }
  };

  return (
    <Dialog open onOpenChange={onOpenChange}>
      <DialogContent
        data-testid="custom-theme-studio-dialog"
        className="flex max-h-[90vh] w-[min(92vw,780px)] max-w-[calc(100vw-2rem)] flex-col gap-5 overflow-clip p-6 sm:max-w-[780px]"
      >
        <DialogHeader className="pr-8">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <DialogTitle className="flex items-center gap-2">
              <PaletteIcon className="size-4 text-primary" aria-hidden="true" />
              {editing ? "编辑主题" : "新建主题"}
            </DialogTitle>
            <SettingsSegmentedTabs<StudioMode>
              value={mode}
              onValueChange={(value) => {
                if (value === "visual" && !jsonDraft?.trim())
                  setJsonDraft(undefined);
                setMode(value);
                setError(null);
              }}
              items={[
                { value: "visual", label: "可视化配色" },
                { value: "json", label: "导入导出 JSON" },
              ]}
            />
          </div>
          <DialogDescription className="sr-only">
            自定义工作台配色并实时预览
          </DialogDescription>
        </DialogHeader>

        {mode === "visual" ? (
          <div className="grid min-h-0 flex-1 grid-cols-1 gap-5 overflow-y-auto md:grid-cols-[minmax(0,1fr)_minmax(0,1.05fr)]">
            <div className="min-w-0 space-y-3.5">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <span className="shrink-0 text-ui-base font-medium text-foreground">
                  主题名称
                </span>
                <Input
                  aria-label="主题名称"
                  value={name}
                  onChange={(event) => setName(event.currentTarget.value)}
                  placeholder="输入主题名"
                  className="h-9 min-w-0 flex-1 text-ui-base sm:max-w-56"
                />
              </div>

              <div className="flex flex-wrap items-center justify-between gap-3">
                <span className="text-ui-base font-medium text-foreground">
                  配色模式
                </span>
                <SettingsSegmentedTabs<Polarity>
                  value={polarity}
                  onValueChange={setPolarity}
                  items={[
                    { value: "dark", label: "深色态" },
                    { value: "light", label: "浅色态" },
                  ]}
                />
              </div>

              <div className="space-y-2">
                <span className="text-ui-caption text-foreground-subtle">
                  快捷强调色
                </span>
                <div className="flex flex-wrap gap-2">
                  {ACCENT_PRESETS.map((preset) => {
                    const color = preset[polarity];
                    return (
                      <Button
                        key={preset.name}
                        type="button"
                        variant="outline"
                        size="sm"
                        onClick={() => updateColor(3, color)}
                        className="h-7 gap-1.5 rounded-lg bg-card px-2.5 text-ui-base"
                      >
                        <span
                          className="size-3 rounded-full"
                          style={{ backgroundColor: color }}
                        />
                        {preset.name}
                      </Button>
                    );
                  })}
                </div>
              </div>

              <div className="space-y-2">
                {SWATCH_LABELS.map((label, idx) => (
                  <ColorFieldRow
                    key={label}
                    label={label}
                    value={activePalette[idx as 0 | 1 | 2 | 3]}
                    onChange={(next) => updateColor(idx as 0 | 1 | 2 | 3, next)}
                  />
                ))}
              </div>
            </div>

            <div className="flex min-w-0 flex-col gap-2">
              <span className="text-ui-caption text-foreground-subtle">
                实时工作台预览
              </span>
              <div
                className="flex h-64 min-w-0 overflow-hidden rounded-xl border border-border shadow-xs"
                style={{ backgroundColor: previewBg, color: previewInk }}
              >
                <div
                  className="flex w-28 shrink-0 flex-col gap-2 border-r border-black/10 p-3 dark:border-white/10"
                  style={{ backgroundColor: previewSidebar }}
                >
                  <div className="flex items-center gap-1.5">
                    <span
                      className="size-2.5 shrink-0 rounded-full"
                      style={{ backgroundColor: previewAccent }}
                    />
                    <span className="truncate text-ui-xs font-semibold">
                      KenFutWork
                    </span>
                  </div>
                  <div
                    className="truncate rounded-md px-2 py-1 text-ui-xs font-medium"
                    style={{
                      backgroundColor: previewCard,
                      color: previewInk,
                    }}
                  >
                    会话工作台
                  </div>
                  <div
                    className="truncate px-2 py-1 text-ui-xs"
                    style={{ color: previewSubtle }}
                  >
                    模型设置
                  </div>
                  <div
                    className="truncate px-2 py-1 text-ui-xs"
                    style={{ color: previewSubtle }}
                  >
                    媒体驱动
                  </div>
                </div>
                <div className="flex min-w-0 flex-1 flex-col justify-between p-4">
                  <div className="space-y-2.5">
                    <div
                      className="rounded-xl border border-black/10 p-3 dark:border-white/10"
                      style={{ backgroundColor: previewCard }}
                    >
                      <div className="truncate text-ui-sm font-medium">
                        {name.trim() || "我的主题"}
                      </div>
                      <div
                        className="mt-1 truncate text-ui-xs"
                        style={{ color: previewSubtle }}
                      >
                        实时预览当前卡片与文字层次
                      </div>
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      <span
                        className="rounded-lg px-3 py-1 text-ui-xs font-medium"
                        style={{
                          backgroundColor: previewAccent,
                          color: previewBtnInk,
                        }}
                      >
                        主要按钮
                      </span>
                      <span
                        className="rounded-lg border border-black/10 px-3 py-1 text-ui-xs dark:border-white/10"
                        style={{ backgroundColor: previewCard }}
                      >
                        次要按钮
                      </span>
                    </div>
                  </div>
                  <div
                    className="flex items-center justify-between gap-2 rounded-xl border border-black/10 px-3 py-2 text-ui-xs dark:border-white/10"
                    style={{
                      backgroundColor: previewCard,
                      color: previewSubtle,
                    }}
                  >
                    <span className="truncate">输入对话内容</span>
                    <span
                      className="shrink-0 rounded-md px-2 py-0.5 font-medium"
                      style={{
                        backgroundColor: previewAccent,
                        color: previewBtnInk,
                      }}
                    >
                      发送
                    </span>
                  </div>
                </div>
              </div>
            </div>
          </div>
        ) : (
          <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-ui-caption text-foreground-subtle">
                粘贴或复制主题 JSON 配置
              </span>
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={!jsonText.trim()}
                onClick={() => void handleCopyJson()}
              >
                {copied ? (
                  <CheckIcon className="size-3.5 text-success" />
                ) : (
                  <CopyIcon className="size-3.5" />
                )}
                {copied ? "已复制" : "导出当前 JSON"}
              </Button>
            </div>
            <textarea
              aria-label="主题 JSON"
              rows={11}
              spellCheck={false}
              value={jsonText}
              onChange={(event) => setJsonDraft(event.currentTarget.value)}
              placeholder='{"name":"极夜紫","swatches":{"light":["#f7f7fb","#efeff7","#ffffff","#7c3aed"],"dark":["#121118","#1a1824","#242131","#a78bfa"]}}'
              className="min-h-56 w-full resize-none rounded-xl border border-input-border bg-input p-3 font-mono text-ui-base text-foreground outline-none focus:border-border-hover"
            />
          </div>
        )}

        {error ? (
          <div
            role="alert"
            className="rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-ui-caption text-destructive"
          >
            {error}
          </div>
        ) : null}

        <div className="flex shrink-0 items-center justify-end gap-2 border-t border-border pt-3">
          <Button
            type="button"
            variant="ghost"
            onClick={() => onOpenChange(false)}
          >
            取消
          </Button>
          {mode === "visual" ? (
            <Button type="button" onClick={handleSaveVisual}>
              <DownloadIcon className="size-3.5" aria-hidden="true" />
              保存并应用
            </Button>
          ) : (
            <Button
              type="button"
              disabled={!jsonText.trim()}
              onClick={handleImportJson}
            >
              <UploadIcon className="size-3.5" aria-hidden="true" />
              导入并应用
            </Button>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
