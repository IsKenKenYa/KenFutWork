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
  SparklesIcon,
  UploadIcon,
} from "lucide-react";
import * as React from "react";
import { cn } from "../lib/cn.js";
import { SettingsGroup, SettingsRow } from "../patterns/workbench.js";
import { Button, SegmentedControl } from "../primitives/actions.js";
import { Badge } from "../primitives/display.js";
import { Input, Switch, Textarea } from "../primitives/fields.js";
import { SelectField } from "../primitives/navigation.js";
import { useOptionalAppearance } from "./appearance-context.js";
import {
  buildAgentThemePrompt,
  evaluateResolvedThemeContrast,
  exportThemePackJson,
  findThemeById,
  importThemePackJson,
  listPluginThemes,
  resolveActiveThemeId,
  resolveCanvasThemeId,
} from "./engine.js";
import {
  BUILTIN_STYLE_PACKS,
  type ResolvedColorScheme,
  resolveBuiltinStylePack,
} from "./style-packs.js";
import { WallpaperSelector } from "./wallpapers.js";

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
  /** 触发「从 Agent 创建主题」回调，接收按主题包规范生成的提示词。 */
  onCreateWithAgent?: ((prompt: string) => void) | undefined;
  className?: string | undefined;
}

/**
 * 统一「外观与主题包工坊」核心组件：
 * - 色彩、圆角、边框与材质统一收敛至主题包（支持内置、插件、JSON 导入导出与 Agent 生成）；
 * - 仅开放 3 项壳层结构变体（侧栏形态 / 面板层次 / 消息样式）与字体、画布联动。
 */
export function AppearanceStudio({
  settings: controlledSettings,
  resolvedScheme: controlledScheme,
  onPatch: controlledOnPatch,
  onReset: controlledOnReset,
  onCreateWithAgent,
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
        zonePacks: { ...DEFAULT_APPEARANCE_SETTINGS.zonePacks },
        wallpaper: { ...DEFAULT_APPEARANCE_SETTINGS.wallpaper },
      });
    }
  }, [applyPatch, controlledOnReset, ctx]);

  const [pairingTarget, setPairingTarget] = React.useState<
    "both" | "light" | "dark"
  >("both");
  const [jsonPanelOpen, setJsonPanelOpen] = React.useState(false);
  const [jsonText, setJsonText] = React.useState("");
  const [jsonStatus, setJsonStatus] = React.useState<{
    kind: "ok" | "error";
    message: string;
  } | null>(null);
  const [agentPromptOpen, setAgentPromptOpen] = React.useState(false);
  const [agentRequirement, setAgentRequirement] = React.useState("");

  const activeThemeId = resolveActiveThemeId(settings, resolvedScheme);
  const canvasThemeId = resolveCanvasThemeId(settings, resolvedScheme);
  const pluginThemes = listPluginThemes();
  const customThemes = settings.customThemes;

  const contrastReport = React.useMemo(
    () => evaluateResolvedThemeContrast(settings, resolvedScheme),
    [settings, resolvedScheme],
  );

  const failedContrastChecks = React.useMemo(
    () => contrastReport.checks.filter((item) => !item.passed),
    [contrastReport.checks],
  );

  const selectThemeId = (themeId: string) => {
    const patch: AppearanceSettingsPatch =
      pairingTarget === "light"
        ? {
            lightThemeId: themeId,
            accentOverride: null,
            neutralPalette: "auto",
          }
        : pairingTarget === "dark"
          ? {
              darkThemeId: themeId,
              accentOverride: null,
              neutralPalette: "auto",
            }
          : {
              lightThemeId: themeId,
              darkThemeId: themeId,
              accentOverride: null,
              neutralPalette: "auto",
            };
    applyPatch(patch);
  };

  const handleTriggerAgentCreate = () => {
    const found = findThemeById(activeThemeId, customThemes);
    const pack =
      found?.kind === "builtin"
        ? found.pack
        : resolveBuiltinStylePack(found?.theme.basePack ?? "kenfut-studio");
    const prompt = buildAgentThemePrompt({
      basePackId: pack.id,
      basePackName: pack.name,
      requirement: agentRequirement,
    });
    if (onCreateWithAgent) {
      onCreateWithAgent(prompt);
      setAgentPromptOpen(false);
    } else {
      setJsonText(prompt);
      setJsonPanelOpen(true);
      setJsonStatus({
        kind: "ok",
        message: "已生成 Agent 主题创建指令，可直接发送给 Agent 生成标准 JSON",
      });
    }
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

  return (
    <div
      data-slot="appearance-studio"
      className={cn("flex flex-col gap-5", className)}
    >
      {/* 1. 主题包与明暗模式 */}
      <SettingsGroup
        title="主题包与明暗模式"
        description="色彩、圆角与表面材质由主题包统一定义，支持浅色与深色独立搭配"
        action={
          <div className="flex items-center gap-2">
            {contrastReport.passed ? (
              <Badge variant="success">
                <CheckCircle2Icon aria-hidden="true" className="size-3.5" />
                <span>WCAG AA 通过</span>
              </Badge>
            ) : (
              <Badge variant="warning">
                <ShieldAlertIcon aria-hidden="true" className="size-3.5" />
                <span>存在 {failedContrastChecks.length} 项低对比度</span>
              </Badge>
            )}
            <Button size="sm" variant="outline" onClick={handleReset}>
              <RotateCcwIcon aria-hidden="true" className="size-3.5" />
              <span>恢复默认</span>
            </Button>
          </div>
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
          {!contrastReport.passed ? (
            <div className="mt-3 rounded-[var(--kf-radius-md)] border border-[var(--kf-warning)]/40 bg-[var(--kf-warning-surface)] px-3 py-2.5">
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
            </div>
          ) : null}
        </div>
      </SettingsGroup>

      {/* 2. 背景壁纸 */}
      <SettingsGroup
        title="背景壁纸"
        description="配合毛玻璃或液态玻璃主题呈现真实透视与折射效果"
      >
        <div className="py-3">
          <WallpaperSelector
            scheme={resolvedScheme}
            wallpaper={settings.wallpaper}
            onChange={(patch) => applyPatch({ wallpaper: patch })}
          />
        </div>
      </SettingsGroup>

      {/* 3. 三项工作台壳层布局变体与分区混搭 */}
      <SettingsGroup title="工作台壳层布局">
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
          label="面板层次"
          control={
            <SegmentedControl<"hairline" | "tonal" | "floating">
              ariaLabel="面板层次"
              size="sm"
              value={settings.layout.panelChrome}
              onValueChange={(panelChrome) =>
                applyPatch({ layout: { panelChrome } })
              }
              options={[
                { value: "hairline", label: "描边" },
                { value: "tonal", label: "色块" },
                { value: "floating", label: "浮卡" },
              ]}
            />
          }
        />
        <SettingsRow
          label="消息样式"
          control={
            <SegmentedControl<"document" | "cards">
              ariaLabel="消息样式"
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
        {(
          [
            { key: "sidebar", label: "侧栏分区主题" },
            { key: "conversation", label: "对话分区主题" },
            { key: "canvas", label: "画布分区主题" },
          ] as const
        ).map(({ key, label }) => {
          const currentZonePack = settings.zonePacks?.[key] ?? null;
          const allZoneOptions = [
            { value: "__global__", label: "跟随全局" },
            ...BUILTIN_STYLE_PACKS.map((pack) => ({
              value: pack.id,
              label: pack.name,
            })),
            ...customThemes.map((item) => ({
              value: item.id,
              label: `${item.name}（自定）`,
            })),
            ...pluginThemes.map((item) => ({
              value: item.id,
              label: `${item.name}（插件）`,
            })),
          ];
          return (
            <SettingsRow
              key={key}
              label={label}
              control={
                <SelectField
                  label={label}
                  className="w-44"
                  value={currentZonePack ?? "__global__"}
                  onValueChange={(nextValue) =>
                    applyPatch({
                      zonePacks: {
                        [key]:
                          !nextValue || nextValue === "__global__"
                            ? null
                            : nextValue,
                      },
                    })
                  }
                  options={allZoneOptions}
                />
              }
            />
          );
        })}
      </SettingsGroup>

      {/* 3. 字体与字号 */}
      <SettingsGroup title="字体与字号">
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

      {/* 4. 画布联动与主题包扩展 */}
      <SettingsGroup
        title="画布联动与主题包扩展"
        action={
          <div className="flex flex-wrap items-center gap-1.5">
            <Button
              size="sm"
              onClick={() => setAgentPromptOpen((open) => !open)}
            >
              <SparklesIcon aria-hidden="true" className="size-3.5" />
              <span>从 Agent 创建</span>
            </Button>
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
        {agentPromptOpen ? (
          <div className="flex flex-col gap-2 py-3">
            <Input
              size="sm"
              aria-label="期望的主题风格描述"
              placeholder="例如：基于液态玻璃改一套浅雾白搭配薄荷绿变种"
              value={agentRequirement}
              onChange={(event) => setAgentRequirement(event.target.value)}
            />
            <div className="flex items-center justify-end gap-2">
              <Button
                size="sm"
                variant="outline"
                onClick={() => setAgentPromptOpen(false)}
              >
                取消
              </Button>
              <Button size="sm" onClick={handleTriggerAgentCreate}>
                生成主题创建指令
              </Button>
            </div>
          </div>
        ) : null}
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
              placeholder='粘贴标准主题包 JSON（包含 "schemaVersion": 1）'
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
