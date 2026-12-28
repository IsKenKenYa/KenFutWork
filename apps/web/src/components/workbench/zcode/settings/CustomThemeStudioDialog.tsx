import {
  type AppearanceCanvasPresetId,
  type AppearanceThemeSurface,
  type AppearanceThemeZones,
  appearanceSettingsSchema,
  DEFAULT_STYLE_PACK_ID,
  type StylePackId,
} from "@kenfutwork/shared";
import {
  BUILTIN_STYLE_PACKS,
  evaluatePaletteContrast,
  pickReadableInk,
  SelectField,
  useOptionalAppearance,
} from "@kenfutwork/ui";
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
  CheckCircle2Icon,
  CheckIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  CopyIcon,
  DownloadIcon,
  PaletteIcon,
  ShieldAlertIcon,
  UploadIcon,
} from "lucide-react";
import { useMemo, useState } from "react";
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
  { name: "松石青", light: "#0e7490", dark: "#22d3ee" },
  { name: "绯红橙", light: "#dc2626", dark: "#f87171" },
] as const;

const SURFACE_OPTIONS: ReadonlyArray<{
  value: "__inherit__" | AppearanceThemeSurface;
  label: string;
}> = [
  { value: "__inherit__", label: "跟随基础包" },
  { value: "solid", label: "实色" },
  { value: "gradient", label: "微渐变" },
  { value: "frosted", label: "毛玻璃" },
  { value: "liquid", label: "液态玻璃" },
];

const CANVAS_ZONE_OPTIONS: ReadonlyArray<{
  value: "__inherit__" | AppearanceCanvasPresetId;
  label: string;
}> = [
  { value: "__inherit__", label: "跟随基础包" },
  { value: "paper", label: "纸面浅色" },
  { value: "graphite", label: "石墨深色" },
  { value: "swiss", label: "瑞士网格" },
  { value: "blender", label: "节点工坊" },
  { value: "riso", label: "孔版印刷" },
  { value: "darkroom", label: "暗房深色" },
];

const ICON_PACK_OPTIONS = [
  { value: "__inherit__", label: "默认笔触" },
  { value: "thin", label: "轻量纤线" },
  { value: "bold", label: "醒目加粗" },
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
  const [basePack, setBasePack] = useState<StylePackId>(
    source.basePack ?? DEFAULT_STYLE_PACK_ID,
  );
  const [surface, setSurface] = useState<
    "__inherit__" | AppearanceThemeSurface
  >(source.surface ?? "__inherit__");
  const [swatches, setSwatches] = useState<UiThemeSwatches>(source.swatches);
  const [showZoneOverrides, setShowZoneOverrides] = useState(false);
  const [zoneSidebarBg, setZoneSidebarBg] = useState<{
    light: string;
    dark: string;
  }>({
    light: source.zones?.sidebar?.light?.["--kf-sidebar"] ?? "",
    dark: source.zones?.sidebar?.dark?.["--kf-sidebar"] ?? "",
  });
  const [zoneConvBg, setZoneConvBg] = useState<{ light: string; dark: string }>(
    {
      light: source.zones?.conversation?.light?.["--kf-bg"] ?? "",
      dark: source.zones?.conversation?.dark?.["--kf-bg"] ?? "",
    },
  );
  const [zoneCanvasLight, setZoneCanvasLight] = useState<
    "__inherit__" | AppearanceCanvasPresetId
  >(source.zones?.canvas?.lightThemeId ?? "__inherit__");
  const [zoneCanvasDark, setZoneCanvasDark] = useState<
    "__inherit__" | AppearanceCanvasPresetId
  >(source.zones?.canvas?.darkThemeId ?? "__inherit__");
  const [zoneIcons, setZoneIcons] = useState<string>(
    source.zones?.icons ?? "__inherit__",
  );
  // 手填的 JSON 和可视化配色分别保留，切换页签时不覆盖输入。
  const [jsonDraft, setJsonDraft] = useState(
    initialMode === "json" ? "" : undefined,
  );
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const builtZones = useMemo<AppearanceThemeZones | undefined>(() => {
    const next: AppearanceThemeZones = {
      ...(source.zones?.global ? { global: source.zones.global } : {}),
    };
    const sbLight = zoneSidebarBg.light.trim();
    const sbDark = zoneSidebarBg.dark.trim();
    if (sbLight || sbDark) {
      next.sidebar = {
        ...(sbLight
          ? {
              light: {
                ...(source.zones?.sidebar?.light ?? {}),
                "--kf-sidebar": sbLight,
              },
            }
          : source.zones?.sidebar?.light
            ? { light: source.zones.sidebar.light }
            : {}),
        ...(sbDark
          ? {
              dark: {
                ...(source.zones?.sidebar?.dark ?? {}),
                "--kf-sidebar": sbDark,
              },
            }
          : source.zones?.sidebar?.dark
            ? { dark: source.zones.sidebar.dark }
            : {}),
      };
    }
    const convLight = zoneConvBg.light.trim();
    const convDark = zoneConvBg.dark.trim();
    if (convLight || convDark) {
      next.conversation = {
        ...(convLight
          ? {
              light: {
                ...(source.zones?.conversation?.light ?? {}),
                "--kf-bg": convLight,
              },
            }
          : source.zones?.conversation?.light
            ? { light: source.zones.conversation.light }
            : {}),
        ...(convDark
          ? {
              dark: {
                ...(source.zones?.conversation?.dark ?? {}),
                "--kf-bg": convDark,
              },
            }
          : source.zones?.conversation?.dark
            ? { dark: source.zones.conversation.dark }
            : {}),
      };
    }
    if (zoneCanvasLight !== "__inherit__" || zoneCanvasDark !== "__inherit__") {
      next.canvas = {
        ...(zoneCanvasLight !== "__inherit__"
          ? { lightThemeId: zoneCanvasLight }
          : {}),
        ...(zoneCanvasDark !== "__inherit__"
          ? { darkThemeId: zoneCanvasDark }
          : {}),
      };
    }
    if (zoneIcons !== "__inherit__") {
      next.icons = zoneIcons;
    }
    return Object.keys(next).length > 0 ? next : undefined;
  }, [
    source.zones,
    zoneCanvasDark,
    zoneCanvasLight,
    zoneConvBg,
    zoneIcons,
    zoneSidebarBg,
  ]);

  const visualDraft = {
    ...(editing
      ? {
          id: source.id,
          tagline: source.tagline,
          ...(source.author ? { author: source.author } : {}),
          ...(source.version ? { version: source.version } : {}),
        }
      : {}),
    basePack,
    ...(surface !== "__inherit__" ? { surface } : {}),
    ...(builtZones ? { zones: builtZones } : {}),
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
  const previewBg =
    zoneConvBg[polarity].trim() || preview["--background"] || "#f7f8fa";
  const previewSidebar =
    zoneSidebarBg[polarity].trim() || preview["--sidebar"] || "#eff1f5";
  const previewCard = preview["--card"] ?? "#ffffff";
  const previewAccent = preview["--primary"] ?? "#2563eb";
  const previewInk = preview["--foreground"] ?? "#111318";
  const previewSubtle = preview["--color-foreground-subtle"] ?? "#525866";
  const previewBtnInk = pickReadableInk(
    normalizeHexColor(previewAccent, "#2563eb"),
  );

  const contrastReport = useMemo(
    () =>
      evaluatePaletteContrast({
        background: normalizeHexColor(previewBg, "#f7f8fa"),
        sidebar: normalizeHexColor(previewSidebar, "#eff1f5"),
        card: normalizeHexColor(previewCard, "#ffffff"),
        foreground: normalizeHexColor(previewInk, "#111318"),
        mutedForeground: normalizeHexColor(previewSubtle, "#525866"),
        primary: normalizeHexColor(previewAccent, "#2563eb"),
        primaryForeground: previewBtnInk,
        destructive: polarity === "dark" ? "#ff6b63" : "#c92a20",
        destructiveForeground: polarity === "dark" ? "#1b0a09" : "#ffffff",
        inputBorder: polarity === "dark" ? "#687387" : "#7e8696",
      }),
    [
      polarity,
      previewAccent,
      previewBg,
      previewBtnInk,
      previewCard,
      previewInk,
      previewSidebar,
      previewSubtle,
    ],
  );
  const failedContrastCount = contrastReport.checks.filter(
    (item) => !item.passed,
  ).length;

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

              <div className="grid grid-cols-2 gap-2.5">
                <div className="space-y-1">
                  <span className="text-ui-caption text-foreground-subtle">
                    基础风格包
                  </span>
                  <SelectField
                    label="基础风格包"
                    value={basePack}
                    onValueChange={(next) => {
                      if (next) setBasePack(next as StylePackId);
                    }}
                    options={BUILTIN_STYLE_PACKS.map((pack) => ({
                      value: pack.id,
                      label: pack.name,
                    }))}
                  />
                </div>
                <div className="space-y-1">
                  <span className="text-ui-caption text-foreground-subtle">
                    表面材质
                  </span>
                  <SelectField
                    label="表面材质"
                    value={surface}
                    onValueChange={(next) => {
                      if (next)
                        setSurface(
                          next as "__inherit__" | AppearanceThemeSurface,
                        );
                    }}
                    options={SURFACE_OPTIONS.map((opt) => ({
                      value: opt.value,
                      label: opt.label,
                    }))}
                  />
                </div>
              </div>

              <div className="rounded-lg border border-border bg-surface/35 px-3 py-2">
                <button
                  type="button"
                  aria-expanded={showZoneOverrides}
                  onClick={() => setShowZoneOverrides((prev) => !prev)}
                  className="flex w-full items-center justify-between text-left text-ui-caption font-medium text-foreground-subtle hover:text-foreground"
                >
                  <span>分区色彩与画布覆写（可选）</span>
                  {showZoneOverrides ? (
                    <ChevronDownIcon className="size-3.5" aria-hidden="true" />
                  ) : (
                    <ChevronRightIcon className="size-3.5" aria-hidden="true" />
                  )}
                </button>
                {showZoneOverrides ? (
                  <div className="mt-2.5 space-y-2">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-ui-caption text-foreground-subtle">
                        侧栏背景覆写
                      </span>
                      <Input
                        aria-label="侧栏背景覆写"
                        placeholder="留空继承全局"
                        value={zoneSidebarBg[polarity]}
                        onChange={(event) =>
                          setZoneSidebarBg((prev) => ({
                            ...prev,
                            [polarity]: event.currentTarget.value,
                          }))
                        }
                        className="h-8 w-36 font-mono text-xs"
                      />
                    </div>
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-ui-caption text-foreground-subtle">
                        对话背景覆写
                      </span>
                      <Input
                        aria-label="对话背景覆写"
                        placeholder="留空继承全局"
                        value={zoneConvBg[polarity]}
                        onChange={(event) =>
                          setZoneConvBg((prev) => ({
                            ...prev,
                            [polarity]: event.currentTarget.value,
                          }))
                        }
                        className="h-8 w-36 font-mono text-xs"
                      />
                    </div>
                    <div className="grid grid-cols-2 gap-2">
                      <SelectField
                        label="画布主题"
                        value={
                          polarity === "light"
                            ? zoneCanvasLight
                            : zoneCanvasDark
                        }
                        onValueChange={(next) => {
                          if (!next) return;
                          const cast = next as
                            | "__inherit__"
                            | AppearanceCanvasPresetId;
                          if (polarity === "light") setZoneCanvasLight(cast);
                          else setZoneCanvasDark(cast);
                        }}
                        options={CANVAS_ZONE_OPTIONS.map((opt) => ({
                          value: opt.value,
                          label: `画布：${opt.label}`,
                        }))}
                      />
                      <SelectField
                        label="图标笔触"
                        value={zoneIcons}
                        onValueChange={(next) => {
                          if (next) setZoneIcons(next);
                        }}
                        options={ICON_PACK_OPTIONS.map((opt) => ({
                          value: opt.value,
                          label: opt.label,
                        }))}
                      />
                    </div>
                  </div>
                ) : null}
              </div>
            </div>

            <div className="flex min-w-0 flex-col gap-2">
              <div className="flex items-center justify-between gap-2">
                <span className="text-ui-caption text-foreground-subtle">
                  实时工作台预览
                </span>
                {contrastReport.passed ? (
                  <span className="inline-flex items-center gap-1 text-ui-xs font-medium text-success">
                    <CheckCircle2Icon className="size-3.5" aria-hidden="true" />
                    WCAG AA 通过
                  </span>
                ) : (
                  <span className="inline-flex items-center gap-1 text-ui-xs font-medium text-warning">
                    <ShieldAlertIcon className="size-3.5" aria-hidden="true" />
                    {failedContrastCount} 项低对比度
                  </span>
                )}
              </div>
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
              placeholder='{"schemaVersion":1,"name":"松烟青","basePack":"kenfut-studio","swatches":{"light":["#f5f8f9","#ebf1f3","#ffffff","#0e7490"],"dark":["#0e1518","#141e22","#1b282e","#22d3ee"]}}'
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
