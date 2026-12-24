"use client";

import {
  APPEARANCE_FONT_SIZE_LIMITS,
  type AppearanceColorMode,
  type AppearanceCustomTheme,
  type AppearanceSettings,
  type AppearanceSettingsPatch,
  appearanceSettingsSchema,
  DEFAULT_APPEARANCE_SETTINGS,
  normalizeAppearanceHexColor,
} from "@kenfutwork/shared";
import {
  CheckCircle2Icon,
  DownloadIcon,
  RotateCcwIcon,
  ShieldAlertIcon,
  UploadIcon,
} from "lucide-react";
import * as React from "react";
import { cn } from "../lib/cn.js";
import { SettingsGroup, SettingsRow } from "../patterns/workbench.js";
import { Button, SegmentedControl } from "../primitives/actions.js";
import { Badge, Surface } from "../primitives/display.js";
import { Input, Switch, Textarea } from "../primitives/fields.js";
import { useOptionalAppearance } from "./appearance-context.js";
import { evaluatePaletteContrast, pickReadableInk } from "./contrast.js";
import {
  exportThemePackJson,
  findThemeById,
  importThemePackJson,
  listPluginThemes,
  resolveActiveThemeId,
  resolveCanvasThemeId,
} from "./engine.js";
import {
  BUILTIN_STYLE_PACKS,
  buildTokensFromSwatches,
  CURATED_ACCENT_PRESETS,
  NEUTRAL_PALETTE_OPTIONS,
  type ResolvedColorScheme,
  resolveBuiltinStylePack,
} from "./style-packs.js";

const CANVAS_PRESET_OPTIONS = [
  { value: "graphite", label: "石墨深色" },
  { value: "paper", label: "暖纸浅色" },
  { value: "blender", label: "工程节点" },
  { value: "riso", label: "印画浅色" },
  { value: "darkroom", label: "暗房深色" },
  { value: "swiss", label: "瑞士网格" },
] as const;

export interface AppearanceStudioProps {
  /** 受控外观配置；省略时自动绑定 AppearanceProvider。 */
  settings?: AppearanceSettings | undefined;
  resolvedScheme?: ResolvedColorScheme | undefined;
  onPatch?: ((patch: AppearanceSettingsPatch) => void) | undefined;
  onReset?: (() => void) | undefined;
  className?: string | undefined;
}

/**
 * 唯一「外观与风格工坊」核心组件：
 * - 覆盖五维风格引擎（风格包 × 色彩/对比度 × 排版与密度 × 几何与 4 项壳层变体 × 画布联动与 JSON 导入导出）；
 * - 全部使用 Layer 1 / Layer 2 原语组合，可同时嵌入工作台设置与 /design-system 预览页。
 */
export function AppearanceStudio({
  settings: controlledSettings,
  resolvedScheme: controlledScheme,
  onPatch: controlledOnPatch,
  onReset: controlledOnReset,
  className,
}: AppearanceStudioProps) {
  const ctx = useOptionalAppearance();
  const settings =
    controlledSettings ?? ctx?.settings ?? DEFAULT_APPEARANCE_SETTINGS;
  const resolvedScheme: ResolvedColorScheme =
    controlledScheme ??
    ctx?.resolvedScheme ??
    (settings.colorMode === "dark" ? "dark" : "light");

  const applyPatch = React.useCallback(
    (patch: AppearanceSettingsPatch) => {
      if (controlledOnPatch) {
        controlledOnPatch(patch);
      } else {
        ctx?.updateAppearance(patch);
      }
    },
    [controlledOnPatch, ctx],
  );

  const handleReset = React.useCallback(() => {
    if (controlledOnReset) {
      controlledOnReset();
    } else if (ctx) {
      ctx.resetAppearance();
    } else {
      applyPatch({
        colorMode: DEFAULT_APPEARANCE_SETTINGS.colorMode,
        lightThemeId: DEFAULT_APPEARANCE_SETTINGS.lightThemeId,
        darkThemeId: DEFAULT_APPEARANCE_SETTINGS.darkThemeId,
        neutralPalette: DEFAULT_APPEARANCE_SETTINGS.neutralPalette,
        accentOverride: null,
        typography: { ...DEFAULT_APPEARANCE_SETTINGS.typography },
        geometry: { ...DEFAULT_APPEARANCE_SETTINGS.geometry },
        layout: { ...DEFAULT_APPEARANCE_SETTINGS.layout },
        canvasSync: { ...DEFAULT_APPEARANCE_SETTINGS.canvasSync },
      });
    }
  }, [applyPatch, controlledOnReset, ctx]);

  const [pairingTarget, setPairingTarget] = React.useState<
    "both" | "light" | "dark"
  >("both");
  const [accentDraft, setAccentDraft] = React.useState(
    settings.accentOverride ?? "",
  );
  const [accentError, setAccentError] = React.useState<string | null>(null);
  const [jsonPanelOpen, setJsonPanelOpen] = React.useState(false);
  const [jsonText, setJsonText] = React.useState("");
  const [jsonStatus, setJsonStatus] = React.useState<{
    kind: "ok" | "error";
    message: string;
  } | null>(null);

  React.useEffect(() => {
    setAccentDraft(settings.accentOverride ?? "");
    setAccentError(null);
  }, [settings.accentOverride]);

  const activeThemeId = resolveActiveThemeId(settings, resolvedScheme);
  const canvasThemeId = resolveCanvasThemeId(settings, resolvedScheme);
  const pluginThemes = listPluginThemes();
  const customThemes = settings.customThemes;

  const contrastReport = React.useMemo(() => {
    const found = findThemeById(activeThemeId, customThemes);
    const basePack =
      found?.kind === "builtin"
        ? found.pack
        : resolveBuiltinStylePack(found?.theme.basePack ?? "kenfut-studio");
    const basePalette = basePack.palettes[resolvedScheme];
    const effectiveTokens: Record<string, string> =
      found && found.kind !== "builtin"
        ? {
            ...buildTokensFromSwatches(
              found.theme.swatches[resolvedScheme],
              resolvedScheme,
            ),
            ...(found.theme.tokens?.[resolvedScheme] ?? {}),
          }
        : {};
    const pickHex = (tokenKey: string, fallback: string): string => {
      const candidate = effectiveTokens[tokenKey]?.trim();
      return candidate &&
        /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/u.test(candidate)
        ? normalizeAppearanceHexColor(candidate, fallback)
        : fallback;
    };
    const primaryBase = pickHex("--kf-primary", basePalette.primary);
    const accent = settings.accentOverride
      ? normalizeAppearanceHexColor(settings.accentOverride)
      : primaryBase;
    return evaluatePaletteContrast({
      background: pickHex("--kf-bg", basePalette.background),
      sidebar: pickHex("--kf-sidebar", basePalette.sidebar),
      card: pickHex("--kf-card", basePalette.card),
      foreground: pickHex("--kf-fg", basePalette.foreground),
      mutedForeground: pickHex("--kf-fg-muted", basePalette.mutedForeground),
      primary: accent,
      primaryForeground: settings.accentOverride
        ? pickReadableInk(accent)
        : pickHex("--kf-primary-fg", basePalette.primaryForeground),
      destructive: pickHex("--kf-destructive", basePalette.destructive),
      destructiveForeground: pickHex(
        "--kf-destructive-fg",
        basePalette.destructiveForeground,
      ),
      inputBorder: pickHex("--kf-input-border", basePalette.inputBorder),
    });
  }, [activeThemeId, customThemes, resolvedScheme, settings.accentOverride]);

  const failedContrastChecks = React.useMemo(
    () => contrastReport.checks.filter((item) => !item.passed),
    [contrastReport.checks],
  );

  const selectThemeId = (themeId: string) => {
    if (pairingTarget === "light") {
      applyPatch({ lightThemeId: themeId });
    } else if (pairingTarget === "dark") {
      applyPatch({ darkThemeId: themeId });
    } else {
      applyPatch({ lightThemeId: themeId, darkThemeId: themeId });
    }
  };

  const handleApplyAccentDraft = () => {
    const trimmed = accentDraft.trim();
    if (!trimmed) {
      setAccentError(null);
      applyPatch({ accentOverride: null });
      return;
    }
    if (!/^#?[0-9a-fA-F]{6}$/u.test(trimmed)) {
      setAccentError("请输入 6 位十六进制颜色，例如 #2e63fa");
      return;
    }
    const normalized = normalizeAppearanceHexColor(
      trimmed.startsWith("#") ? trimmed : `#${trimmed}`,
    );
    setAccentError(null);
    applyPatch({ accentOverride: normalized });
  };

  const handleExportJson = () => {
    const found = findThemeById(activeThemeId, customThemes);
    const pack =
      found?.kind === "builtin"
        ? found.pack
        : resolveBuiltinStylePack(found?.theme.basePack ?? "kenfut-studio");
    const accentLight = settings.accentOverride
      ? normalizeAppearanceHexColor(settings.accentOverride)
      : pack.swatches.light[3];
    const accentDark = settings.accentOverride
      ? normalizeAppearanceHexColor(settings.accentOverride)
      : pack.swatches.dark[3];
    const exportedTheme: AppearanceCustomTheme =
      found && found.kind !== "builtin"
        ? found.theme
        : {
            schemaVersion: 1,
            id: `custom-${pack.id}`,
            name: `${pack.name} 自定义`,
            tagline: pack.tagline,
            basePack: pack.id,
            swatches: {
              light: [
                pack.swatches.light[0],
                pack.swatches.light[1],
                pack.swatches.light[2],
                accentLight,
              ],
              dark: [
                pack.swatches.dark[0],
                pack.swatches.dark[1],
                pack.swatches.dark[2],
                accentDark,
              ],
            },
          };
    setJsonText(exportThemePackJson(exportedTheme));
    setJsonPanelOpen(true);
    setJsonStatus({
      kind: "ok",
      message: "已生成标准主题包 JSON，可复制分享或备份",
    });
  };

  const handleImportJson = () => {
    try {
      const imported = importThemePackJson(jsonText);
      const nextCustomThemes = [
        ...settings.customThemes.filter((item) => item.id !== imported.id),
        imported,
      ];
      appearanceSettingsSchema.parse({
        ...settings,
        customThemes: nextCustomThemes,
        lightThemeId: imported.id,
        darkThemeId: imported.id,
      });
      applyPatch({
        customThemes: nextCustomThemes,
        lightThemeId: imported.id,
        darkThemeId: imported.id,
      });
      setJsonStatus({
        kind: "ok",
        message: `已导入并应用主题包「${imported.name}」`,
      });
    } catch (cause) {
      setJsonStatus({
        kind: "error",
        message:
          cause instanceof Error
            ? `导入失败：${cause.message}`
            : "主题包 JSON 格式无效",
      });
    }
  };

  const selectedThemeForTarget =
    pairingTarget === "light"
      ? settings.lightThemeId
      : pairingTarget === "dark"
        ? settings.darkThemeId
        : activeThemeId;

  const canvasSyncSwitchId = React.useId();
  const textFontInputId = React.useId();
  const codeFontInputId = React.useId();
  const accentInputId = React.useId();

  return (
    <div
      data-slot="appearance-studio"
      className={cn("flex flex-col gap-5", className)}
    >
      {/* 1. 风格预设与深浅双轨 */}
      <SettingsGroup
        title="风格包与明暗模式"
        description="支持分别为浅色与深色模式指定独立风格包"
        action={
          <Button size="sm" variant="outline" onClick={handleReset}>
            <RotateCcwIcon aria-hidden="true" className="size-3.5" />
            <span>恢复默认</span>
          </Button>
        }
      >
        <SettingsRow
          label="明暗模式"
          control={
            <SegmentedControl<AppearanceColorMode>
              ariaLabel="明暗模式"
              size="sm"
              value={settings.colorMode}
              onValueChange={(mode) => applyPatch({ colorMode: mode })}
              options={[
                { value: "system", label: "跟随系统" },
                { value: "light", label: "浅色" },
                { value: "dark", label: "深色" },
              ]}
            />
          }
        />
        <SettingsRow
          label="预设生效范围"
          control={
            <SegmentedControl<"both" | "light" | "dark">
              ariaLabel="预设生效范围"
              size="sm"
              value={pairingTarget}
              onValueChange={setPairingTarget}
              options={[
                { value: "both", label: "深浅同步" },
                { value: "light", label: "仅浅色" },
                { value: "dark", label: "仅深色" },
              ]}
            />
          }
        />
        <div className="py-3">
          <div className="grid gap-2.5 sm:grid-cols-2 lg:grid-cols-3">
            {BUILTIN_STYLE_PACKS.map((pack) => {
              const active = selectedThemeForTarget === pack.id;
              const previewPalette = pack.palettes[resolvedScheme];
              return (
                <button
                  key={pack.id}
                  type="button"
                  aria-pressed={active}
                  onClick={() => selectThemeId(pack.id)}
                  className={cn(
                    "flex cursor-pointer flex-col gap-2 rounded-[var(--kf-radius-md)] border p-3 text-left transition-[border-color,background-color] duration-[var(--kf-duration-fast)]",
                    active
                      ? "border-[var(--kf-primary)] bg-[var(--kf-selected)]"
                      : "border-[var(--kf-border)] bg-[var(--kf-bg)] hover:border-[var(--kf-border-strong)]",
                  )}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-semibold text-[var(--kf-fg)]">
                      {pack.name}
                    </span>
                    <div className="flex items-center gap-1" aria-hidden="true">
                      <span
                        className="size-3 rounded-full border border-black/15"
                        style={{ backgroundColor: previewPalette.background }}
                      />
                      <span
                        className="size-3 rounded-full border border-black/15"
                        style={{ backgroundColor: previewPalette.card }}
                      />
                      <span
                        className="size-3 rounded-full border border-black/15"
                        style={{ backgroundColor: previewPalette.primary }}
                      />
                    </div>
                  </div>
                  <p className="text-[11px] leading-snug text-[var(--kf-fg-muted)]">
                    {pack.tagline}
                  </p>
                </button>
              );
            })}
          </div>
          {customThemes.length > 0 || pluginThemes.length > 0 ? (
            <div className="mt-3 flex flex-wrap items-center gap-1.5">
              {[...customThemes, ...pluginThemes].map((theme) => {
                const active = selectedThemeForTarget === theme.id;
                return (
                  <Button
                    key={theme.id}
                    size="sm"
                    variant={active ? "default" : "outline"}
                    onClick={() => selectThemeId(theme.id)}
                  >
                    {theme.name}
                  </Button>
                );
              })}
            </div>
          ) : null}
        </div>
      </SettingsGroup>

      {/* 2. 色彩系统与 WCAG 实时检验 */}
      <SettingsGroup
        title="色彩与对比度校验"
        action={
          contrastReport.passed ? (
            <Badge variant="success">
              <CheckCircle2Icon aria-hidden="true" className="size-3.5" />
              <span>WCAG AA 通过</span>
            </Badge>
          ) : (
            <Badge variant="warning">
              <ShieldAlertIcon aria-hidden="true" className="size-3.5" />
              <span>存在 {failedContrastChecks.length} 项低对比度</span>
            </Badge>
          )
        }
      >
        <SettingsRow
          label="中性灰阶"
          layout="stacked"
          control={
            <div className="flex flex-wrap gap-1.5">
              {NEUTRAL_PALETTE_OPTIONS.map((option) => (
                <Button
                  key={option.id}
                  size="sm"
                  variant={
                    settings.neutralPalette === option.id
                      ? "default"
                      : "outline"
                  }
                  onClick={() => applyPatch({ neutralPalette: option.id })}
                >
                  {option.label}
                </Button>
              ))}
            </div>
          }
        />
        <SettingsRow
          label="主强调色"
          htmlFor={accentInputId}
          layout="stacked"
          control={
            <div className="flex w-full flex-col gap-2">
              <div className="flex flex-wrap items-center gap-1.5">
                <Button
                  size="sm"
                  variant={
                    settings.accentOverride === null ? "default" : "outline"
                  }
                  onClick={() => applyPatch({ accentOverride: null })}
                >
                  跟随风格包
                </Button>
                {CURATED_ACCENT_PRESETS.map((preset) => {
                  const swatch =
                    resolvedScheme === "dark" ? preset.dark : preset.light;
                  const active =
                    settings.accentOverride?.toLowerCase() ===
                    swatch.toLowerCase();
                  return (
                    <Button
                      key={preset.id}
                      size="sm"
                      variant={active ? "default" : "outline"}
                      onClick={() => applyPatch({ accentOverride: swatch })}
                    >
                      <span
                        aria-hidden="true"
                        className="size-2.5 rounded-full border border-black/15"
                        style={{ backgroundColor: swatch }}
                      />
                      <span>{preset.label}</span>
                    </Button>
                  );
                })}
              </div>
              <div className="flex max-w-xs items-center gap-2">
                <Input
                  id={accentInputId}
                  size="sm"
                  value={accentDraft}
                  placeholder="#2e63fa"
                  aria-invalid={accentError ? true : undefined}
                  onChange={(event) => setAccentDraft(event.target.value)}
                />
                <Button
                  size="sm"
                  variant="secondary"
                  onClick={handleApplyAccentDraft}
                >
                  应用
                </Button>
              </div>
              {accentError ? (
                <p
                  role="alert"
                  className="text-xs text-[var(--kf-destructive)]"
                >
                  {accentError}
                </p>
              ) : null}
            </div>
          }
        />
        {!contrastReport.passed ? (
          <div className="py-3">
            <Surface variant="inset" padding="sm">
              <p className="text-xs font-medium text-[var(--kf-warning)]">
                当前配色未全部达到无障碍对比度底线（正文 ≥ 4.5:1，控件 ≥ 3:1）：
              </p>
              <ul className="mt-1.5 space-y-1 text-xs text-[var(--kf-fg-muted)]">
                {failedContrastChecks.map((item) => (
                  <li key={item.pair} className="tabular-nums">
                    {item.pair}：{item.ratio}:1（要求 ≥ {item.minimum}:1）
                  </li>
                ))}
              </ul>
            </Surface>
          </div>
        ) : null}
      </SettingsGroup>

      {/* 3. 排版与密度 */}
      <SettingsGroup title="排版与信息密度">
        <SettingsRow
          label="基准字号"
          control={
            <div className="flex items-center gap-2">
              <Button
                size="sm"
                variant="outline"
                aria-label="减小字号"
                disabled={
                  settings.typography.baseFontSizePx <=
                  APPEARANCE_FONT_SIZE_LIMITS.min
                }
                onClick={() =>
                  applyPatch({
                    typography: {
                      baseFontSizePx: settings.typography.baseFontSizePx - 1,
                    },
                  })
                }
              >
                -
              </Button>
              <span className="min-w-12 text-center font-mono text-xs tabular-nums">
                {settings.typography.baseFontSizePx}px
              </span>
              <Button
                size="sm"
                variant="outline"
                aria-label="增大字号"
                disabled={
                  settings.typography.baseFontSizePx >=
                  APPEARANCE_FONT_SIZE_LIMITS.max
                }
                onClick={() =>
                  applyPatch({
                    typography: {
                      baseFontSizePx: settings.typography.baseFontSizePx + 1,
                    },
                  })
                }
              >
                +
              </Button>
            </div>
          }
        />
        <SettingsRow
          label="控件与信息密度"
          control={
            <SegmentedControl<"compact" | "default" | "spacious">
              ariaLabel="控件与信息密度"
              size="sm"
              value={settings.layout.density}
              onValueChange={(density) => applyPatch({ layout: { density } })}
              options={[
                { value: "compact", label: "紧凑" },
                { value: "default", label: "均衡" },
                { value: "spacious", label: "舒展" },
              ]}
            />
          }
        />
        <SettingsRow
          label="正文字体"
          htmlFor={textFontInputId}
          control={
            <Input
              id={textFontInputId}
              size="sm"
              className="w-56"
              value={settings.typography.textFontFamily}
              placeholder="留空跟随系统"
              onChange={(event) =>
                applyPatch({
                  typography: { textFontFamily: event.target.value },
                })
              }
            />
          }
        />
        <SettingsRow
          label="代码字体"
          htmlFor={codeFontInputId}
          control={
            <Input
              id={codeFontInputId}
              size="sm"
              className="w-56 font-mono"
              value={settings.typography.codeFontFamily}
              placeholder="JetBrains Mono"
              onChange={(event) =>
                applyPatch({
                  typography: { codeFontFamily: event.target.value },
                })
              }
            />
          }
        />
      </SettingsGroup>

      {/* 4. 几何材质与 4 个结构级壳层变体 */}
      <SettingsGroup title="壳层结构与几何材质">
        <SettingsRow
          label="侧栏形态"
          control={
            <SegmentedControl<"list" | "rail">
              ariaLabel="侧栏形态"
              size="sm"
              value={settings.layout.sidebar}
              onValueChange={(sidebar) => applyPatch({ layout: { sidebar } })}
              options={[
                { value: "list", label: "完整列表" },
                { value: "rail", label: "紧凑窄轨" },
              ]}
            />
          }
        />
        <SettingsRow
          label="对话流呈现"
          control={
            <SegmentedControl<"document" | "cards">
              ariaLabel="对话流呈现"
              size="sm"
              value={settings.layout.chatFlow}
              onValueChange={(chatFlow) => applyPatch({ layout: { chatFlow } })}
              options={[
                { value: "document", label: "文档流" },
                { value: "cards", label: "卡片气泡" },
              ]}
            />
          }
        />
        <SettingsRow
          label="面板分割层次"
          control={
            <SegmentedControl<"hairline" | "tonal" | "floating">
              ariaLabel="面板分割层次"
              size="sm"
              value={settings.layout.panelChrome}
              onValueChange={(panelChrome) =>
                applyPatch({ layout: { panelChrome } })
              }
              options={[
                { value: "hairline", label: "发丝描边" },
                { value: "tonal", label: "无框色块" },
                { value: "floating", label: "浮层卡片" },
              ]}
            />
          }
        />
        <SettingsRow
          label="圆角风格"
          control={
            <SegmentedControl<"sharp" | "compact" | "default" | "soft">
              ariaLabel="圆角风格"
              size="sm"
              value={settings.geometry.radius}
              onValueChange={(radius) => applyPatch({ geometry: { radius } })}
              options={[
                { value: "sharp", label: "锐利" },
                { value: "compact", label: "紧凑" },
                { value: "default", label: "标准" },
                { value: "soft", label: "柔和" },
              ]}
            />
          }
        />
        <SettingsRow
          label="边框强度"
          control={
            <SegmentedControl<"hairline" | "contrast" | "borderless">
              ariaLabel="边框强度"
              size="sm"
              value={settings.geometry.borderStyle}
              onValueChange={(borderStyle) =>
                applyPatch({ geometry: { borderStyle } })
              }
              options={[
                { value: "hairline", label: "发丝线" },
                { value: "contrast", label: "高对比" },
                { value: "borderless", label: "无框" },
              ]}
            />
          }
        />
        <SettingsRow
          label="动效强度"
          control={
            <SegmentedControl<"standard" | "reduced" | "none">
              ariaLabel="动效强度"
              size="sm"
              value={settings.geometry.motion}
              onValueChange={(motion) => applyPatch({ geometry: { motion } })}
              options={[
                { value: "standard", label: "标准" },
                { value: "reduced", label: "精简" },
                { value: "none", label: "关闭" },
              ]}
            />
          }
        />
      </SettingsGroup>

      {/* 5. 画布联动与主题包导入导出 */}
      <SettingsGroup
        title="画布联动与主题包"
        action={
          <div className="flex items-center gap-1.5">
            <Button size="sm" variant="outline" onClick={handleExportJson}>
              <DownloadIcon aria-hidden="true" className="size-3.5" />
              <span>导出 JSON</span>
            </Button>
            <Button
              size="sm"
              variant="outline"
              onClick={() => setJsonPanelOpen((open) => !open)}
            >
              <UploadIcon aria-hidden="true" className="size-3.5" />
              <span>导入 JSON</span>
            </Button>
          </div>
        }
      >
        <SettingsRow
          label="画布跟随全局风格"
          description={`当前画布预设：${canvasThemeId}`}
          htmlFor={canvasSyncSwitchId}
          control={
            <Switch
              id={canvasSyncSwitchId}
              checked={settings.canvasSync.followWorkbench}
              onCheckedChange={(checked) =>
                applyPatch({
                  canvasSync: {
                    followWorkbench: checked,
                    ...(checked ? { overrideThemeId: null } : {}),
                  },
                })
              }
            />
          }
        />
        {!settings.canvasSync.followWorkbench ? (
          <SettingsRow
            label="独立画布专业预设"
            layout="stacked"
            control={
              <div className="flex flex-wrap gap-1.5">
                {CANVAS_PRESET_OPTIONS.map((option) => (
                  <Button
                    key={option.value}
                    size="sm"
                    variant={
                      canvasThemeId === option.value ? "default" : "outline"
                    }
                    onClick={() =>
                      applyPatch({
                        canvasSync: {
                          followWorkbench: false,
                          overrideThemeId: option.value,
                        },
                      })
                    }
                  >
                    {option.label}
                  </Button>
                ))}
              </div>
            }
          />
        ) : null}
        {jsonPanelOpen ? (
          <div className="flex flex-col gap-2 py-3">
            <Textarea
              rows={6}
              aria-label="主题包 JSON"
              placeholder='粘贴标准主题包 JSON（包含 "version": 1）'
              value={jsonText}
              onChange={(event) => setJsonText(event.target.value)}
              className="font-mono text-xs"
            />
            <div className="flex items-center justify-between gap-2">
              {jsonStatus ? (
                <p
                  role={jsonStatus.kind === "error" ? "alert" : "status"}
                  className={cn(
                    "text-xs",
                    jsonStatus.kind === "error"
                      ? "text-[var(--kf-destructive)]"
                      : "text-[var(--kf-success)]",
                  )}
                >
                  {jsonStatus.message}
                </p>
              ) : (
                <span />
              )}
              <Button size="sm" onClick={handleImportJson}>
                应用主题包
              </Button>
            </div>
          </div>
        ) : null}
      </SettingsGroup>
    </div>
  );
}
