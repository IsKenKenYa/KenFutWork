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
import { useEffect, useState } from "react";
import {
  computeContrastInk,
  exportUiThemeJson,
  importUiThemeJson,
  saveCustomUiTheme,
  type UiThemeDefinition,
  type UiThemeSwatches,
} from "../lib/uiThemes";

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

const DEFAULT_CUSTOM_SWATCHES: UiThemeSwatches = {
  light: ["#f7f8fa", "#eef0f4", "#ffffff", "#2563eb"],
  dark: ["#13161c", "#181c24", "#212631", "#60a5fa"],
};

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
    <div className="flex items-center justify-between gap-3 rounded-lg border border-border bg-surface/50 px-3 py-2">
      <span className="text-ui-sm text-foreground">{label}</span>
      <div className="flex items-center gap-2">
        <input
          type="color"
          aria-label={`${label}取色`}
          value={/^#[0-9a-f]{6}$/i.test(value) ? value : "#2563eb"}
          onChange={(event) => onChange(event.currentTarget.value)}
          className="h-7 w-9 cursor-pointer rounded border border-border bg-transparent p-0.5"
        />
        <Input
          aria-label={label}
          value={value}
          onChange={(event) => onChange(event.currentTarget.value)}
          className="h-7 w-24 font-mono text-ui-xs"
        />
      </div>
    </div>
  );
}

export function CustomThemeStudioDialog({
  open,
  initialMode = "visual",
  editingTheme,
  defaultPolarity,
  onOpenChange,
  onSaved,
}: {
  open: boolean;
  initialMode?: StudioMode;
  editingTheme?: UiThemeDefinition | null;
  defaultPolarity: Polarity;
  onOpenChange: (open: boolean) => void;
  onSaved: (theme: UiThemeDefinition) => void;
}) {
  const [mode, setMode] = useState<StudioMode>(initialMode);
  const [polarity, setPolarity] = useState<Polarity>(defaultPolarity);
  const [name, setName] = useState("我的主题");
  const [swatches, setSwatches] = useState<UiThemeSwatches>(
    DEFAULT_CUSTOM_SWATCHES,
  );
  const [jsonText, setJsonText] = useState("");
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setMode(initialMode);
    setPolarity(defaultPolarity);
    setError(null);
    setCopied(false);
    if (editingTheme) {
      setName(editingTheme.name);
      setSwatches({
        light: [...editingTheme.swatches.light] as [
          string,
          string,
          string,
          string,
        ],
        dark: [...editingTheme.swatches.dark] as [
          string,
          string,
          string,
          string,
        ],
      });
      try {
        setJsonText(exportUiThemeJson(editingTheme.id));
      } catch {
        setJsonText("");
      }
    } else {
      setName("我的主题");
      setSwatches({
        light: [...DEFAULT_CUSTOM_SWATCHES.light] as [
          string,
          string,
          string,
          string,
        ],
        dark: [...DEFAULT_CUSTOM_SWATCHES.dark] as [
          string,
          string,
          string,
          string,
        ],
      });
      setJsonText("");
    }
  }, [open, initialMode, editingTheme, defaultPolarity]);

  const activePalette = swatches[polarity];
  const [previewBg, previewSidebar, previewCard, previewAccent] = activePalette;
  const previewInk = polarity === "dark" ? "#eef1f6" : "#181a1f";
  const previewSubtle = polarity === "dark" ? "#9aa3b2" : "#646d7a";
  const previewBtnInk = computeContrastInk(previewAccent);

  const updateColor = (index: 0 | 1 | 2 | 3, nextColor: string) => {
    setSwatches((prev) => {
      const tuple = [...prev[polarity]] as [string, string, string, string];
      tuple[index] = nextColor;
      return { ...prev, [polarity]: tuple };
    });
  };

  const handleSaveVisual = () => {
    setError(null);
    try {
      const saved = saveCustomUiTheme({
        ...(editingTheme?.source === "custom" ? { id: editingTheme.id } : {}),
        name,
        swatches,
      });
      onSaved(saved);
      onOpenChange(false);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "保存自定义主题失败");
    }
  };

  const handleImportJson = () => {
    setError(null);
    try {
      const saved = importUiThemeJson(jsonText);
      onSaved(saved);
      onOpenChange(false);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "导入主题 JSON 失败");
    }
  };

  const handleCopyJson = async () => {
    const content =
      jsonText.trim() ||
      JSON.stringify(
        {
          schemaVersion: 1,
          id: editingTheme?.id ?? "my-custom-theme",
          name: name.trim() || "我的主题",
          swatches,
        },
        null,
        2,
      );
    setJsonText(content);
    try {
      await navigator.clipboard?.writeText(content);
      setCopied(true);
      setTimeout(() => setCopied(false), 1600);
    } catch {
      setError("无法写入剪贴板");
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        data-testid="custom-theme-studio-dialog"
        className="max-h-[88vh] w-[min(92vw,840px)] max-w-[calc(100vw-2rem)] sm:max-w-[840px] gap-4 overflow-clip p-6 grid-rows-[auto_minmax(0,1fr)_auto]"
      >
        <DialogHeader className="pr-8">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <DialogTitle className="flex items-center gap-2">
              <PaletteIcon className="size-4 text-primary" aria-hidden="true" />
              {editingTheme ? "编辑主题皮肤" : "自定义主题皮肤"}
            </DialogTitle>
            <div className="inline-flex rounded-lg border border-border bg-surface p-0.5">
              <button
                type="button"
                onClick={() => setMode("visual")}
                className={`rounded-md px-3 py-1 text-ui-xs font-medium transition-colors ${
                  mode === "visual"
                    ? "bg-card text-foreground shadow-xs"
                    : "text-foreground-subtle hover:text-foreground"
                }`}
              >
                可视化配色
              </button>
              <button
                type="button"
                onClick={() => setMode("json")}
                className={`rounded-md px-3 py-1 text-ui-xs font-medium transition-colors ${
                  mode === "json"
                    ? "bg-card text-foreground shadow-xs"
                    : "text-foreground-subtle hover:text-foreground"
                }`}
              >
                导入导出 JSON
              </button>
            </div>
          </div>
          <DialogDescription className="sr-only">
            自定义工作台配色并实时预览
          </DialogDescription>
        </DialogHeader>

        {mode === "visual" ? (
          <div className="grid min-h-0 grid-cols-1 gap-5 overflow-y-auto md:grid-cols-[minmax(0,1fr)_minmax(0,1.05fr)]">
            <div className="space-y-3.5">
              <div className="flex items-center justify-between gap-3">
                <span className="shrink-0 text-ui-sm font-medium text-foreground">
                  主题名称
                </span>
                <Input
                  aria-label="主题名称"
                  value={name}
                  onChange={(event) => setName(event.currentTarget.value)}
                  placeholder="输入主题名"
                  className="w-56 text-ui-sm"
                />
              </div>

              <div className="flex items-center justify-between gap-3">
                <span className="text-ui-sm font-medium text-foreground">
                  配色模式
                </span>
                <div className="inline-flex rounded-lg border border-border bg-surface p-0.5">
                  <button
                    type="button"
                    onClick={() => setPolarity("dark")}
                    className={`rounded-md px-3 py-1 text-ui-xs font-medium ${
                      polarity === "dark"
                        ? "bg-card text-foreground"
                        : "text-foreground-subtle"
                    }`}
                  >
                    深色态
                  </button>
                  <button
                    type="button"
                    onClick={() => setPolarity("light")}
                    className={`rounded-md px-3 py-1 text-ui-xs font-medium ${
                      polarity === "light"
                        ? "bg-card text-foreground"
                        : "text-foreground-subtle"
                    }`}
                  >
                    浅色态
                  </button>
                </div>
              </div>

              <div className="space-y-2">
                <span className="text-ui-xs text-foreground-subtle">
                  快捷强调色
                </span>
                <div className="flex flex-wrap gap-2">
                  {ACCENT_PRESETS.map((preset) => {
                    const color = preset[polarity];
                    return (
                      <button
                        key={preset.name}
                        type="button"
                        onClick={() => updateColor(3, color)}
                        className="inline-flex items-center gap-1.5 rounded-lg border border-border bg-card px-2.5 py-1 text-ui-xs text-foreground hover:border-border-hover"
                      >
                        <span
                          className="size-3 rounded-full"
                          style={{ backgroundColor: color }}
                        />
                        {preset.name}
                      </button>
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

            <div className="flex flex-col gap-2">
              <span className="text-ui-xs text-foreground-subtle">
                实时工作台预览
              </span>
              <div
                className="flex h-64 overflow-hidden rounded-xl border border-border shadow-xs"
                style={{ backgroundColor: previewBg, color: previewInk }}
              >
                <div
                  className="flex w-28 shrink-0 flex-col gap-2 border-r border-black/10 p-3 dark:border-white/10"
                  style={{ backgroundColor: previewSidebar }}
                >
                  <div className="flex items-center gap-1.5">
                    <span
                      className="size-2.5 rounded-full"
                      style={{ backgroundColor: previewAccent }}
                    />
                    <span className="text-ui-xs font-semibold">KenFutWork</span>
                  </div>
                  <div
                    className="rounded-md px-2 py-1 text-ui-xs font-medium"
                    style={{
                      backgroundColor: previewCard,
                      color: previewInk,
                    }}
                  >
                    会话工作台
                  </div>
                  <div
                    className="px-2 py-1 text-ui-xs"
                    style={{ color: previewSubtle }}
                  >
                    模型设置
                  </div>
                  <div
                    className="px-2 py-1 text-ui-xs"
                    style={{ color: previewSubtle }}
                  >
                    媒体驱动
                  </div>
                </div>
                <div className="flex flex-1 flex-col justify-between p-4">
                  <div className="space-y-2.5">
                    <div
                      className="rounded-xl border border-black/10 p-3 dark:border-white/10"
                      style={{ backgroundColor: previewCard }}
                    >
                      <div className="text-ui-sm font-medium">
                        {name.trim() || "我的主题"}
                      </div>
                      <div
                        className="mt-1 text-ui-xs"
                        style={{ color: previewSubtle }}
                      >
                        实时预览当前卡片与文字层次
                      </div>
                    </div>
                    <div className="flex items-center gap-2">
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
                    className="flex items-center justify-between rounded-xl border border-black/10 px-3 py-2 text-ui-xs dark:border-white/10"
                    style={{
                      backgroundColor: previewCard,
                      color: previewSubtle,
                    }}
                  >
                    <span>输入对话内容</span>
                    <span
                      className="rounded-md px-2 py-0.5 font-medium"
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
          <div className="flex min-h-0 flex-col gap-3">
            <div className="flex items-center justify-between gap-2">
              <span className="text-ui-sm text-foreground-subtle">
                粘贴或复制主题 JSON 配置
              </span>
              <Button
                type="button"
                variant="outline"
                size="sm"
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
              onChange={(event) => setJsonText(event.currentTarget.value)}
              placeholder='{"name":"极夜紫","swatches":{"light":["#f7f7fb","#efeff7","#ffffff","#7c3aed"],"dark":["#121118","#1a1824","#242131","#a78bfa"]}}'
              className="min-h-56 w-full resize-none rounded-xl border border-input-border bg-input p-3 font-mono text-ui-xs text-foreground outline-none focus:border-border-hover"
            />
          </div>
        )}

        {error ? (
          <div
            role="alert"
            className="rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-ui-xs text-destructive"
          >
            {error}
          </div>
        ) : null}

        <div className="flex items-center justify-end gap-2 border-t border-border pt-3">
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
