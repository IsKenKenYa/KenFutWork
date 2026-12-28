import {
  type AppearanceBorderStyle,
  type AppearanceCanvasPresetId,
  type AppearanceChatFlowVariant,
  type AppearanceMotionLevel,
  type AppearancePanelChromeVariant,
  type AppearanceSidebarVariant,
  DEFAULT_APPEARANCE_SETTINGS,
  DEFAULT_STYLE_PACK_ID,
} from "@kenfutwork/shared";
import {
  BUILTIN_STYLE_PACKS,
  buildAgentThemePrompt,
  evaluateResolvedThemeContrast,
  findThemeById,
  resolveActiveThemeId,
  resolveBuiltinStylePack,
  SelectField,
  useOptionalAppearance,
  WallpaperSelector,
} from "@kenfutwork/ui";
import { Button } from "@zui/components/ui/button.js";
import { Card, CardContent } from "@zui/components/ui/card.js";
import { Input } from "@zui/components/ui/input.js";
import { Switch } from "@zui/components/ui/switch.js";
import { useZCodeIntl } from "@zui/i18n/IntlProvider.js";
import { getCodePreviewTheme } from "@zui/lib/codePreviewPreferences.js";
import {
  MAX_UI_FONT_SIZE_PX,
  MIN_UI_FONT_SIZE_PX,
} from "@zui/lib/uiFontSize.js";
import {
  getThemeOptionLabel,
  SettingsRow,
  SettingsSubheading,
  ThemePreviewCard,
  ThemeSelect,
} from "@zui/settings/SettingsPageParts.js";
import { THEME_MODES } from "@zui/settings/settingsPageConfig.js";
import type { CodePreviewSettings } from "@zui/store/index.js";
import type { Theme } from "@zui/useTheme.js";
import { normalizeThemePreference, resolveTheme } from "@zui/useTheme.js";
import {
  CheckCircle2Icon,
  CheckIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  CopyIcon,
  DownloadIcon,
  ExternalLinkIcon,
  PencilIcon,
  PlusIcon,
  RotateCcwIcon,
  ShieldAlertIcon,
  SparklesIcon,
  Trash2Icon,
  UploadIcon,
} from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import {
  applyCurrentUiTheme,
  computeContrastInk,
  DEFAULT_UI_THEME_ID,
  deleteCustomUiTheme,
  getActiveUiThemeId,
  KENFUT_BRIDGE_THEME_IDS,
  listUiThemes,
  readUiFontPreferences,
  readUiLayoutPreferences,
  setActiveUiThemeId,
  setUiFontPreferences,
  setUiLayoutPreferences,
  subscribeUiThemes,
  toAppearanceCustomTheme,
  type UiDensity,
  type UiRadiusScale,
  type UiThemeDefinition,
} from "./lib/uiThemes";
import { CustomThemeStudioDialog } from "./settings/CustomThemeStudioDialog";

const CANVAS_PRESET_OPTIONS: ReadonlyArray<{
  id: AppearanceCanvasPresetId;
  label: string;
}> = [
  { id: "graphite", label: "石墨" },
  { id: "paper", label: "纸面" },
  { id: "blender", label: "节点工坊" },
  { id: "riso", label: "孔版印刷" },
  { id: "darkroom", label: "暗房" },
  { id: "swiss", label: "瑞士" },
];

const CANVAS_THEME_STORAGE_KEY = "kenfut-canvas:theme";
const CANVAS_THEME_CHANGE_EVENT = "kenfut-canvas:theme-change";

function FontSizeInput({
  value,
  min,
  max,
  ariaLabel,
  onChange,
}: {
  value: number;
  min: number;
  max: number;
  ariaLabel: string;
  onChange: (value: number) => void;
}) {
  const [draft, setDraft] = useState(String(value));

  const commit = () => {
    const parsed = draft.trim() === "" ? Number.NaN : Number(draft);
    const nextValue = Number.isFinite(parsed)
      ? Math.min(max, Math.max(min, Math.round(parsed)))
      : value;
    setDraft(String(nextValue));
    if (nextValue !== value) {
      onChange(nextValue);
    }
  };

  return (
    <div className="relative w-28">
      <Input
        type="number"
        inputMode="numeric"
        min={min}
        max={max}
        step={1}
        value={draft}
        aria-label={ariaLabel}
        onChange={(event) => setDraft(event.currentTarget.value)}
        onBlur={commit}
        onKeyDown={(event) => {
          if (event.key === "Enter") {
            event.currentTarget.blur();
          } else if (event.key === "Escape") {
            event.preventDefault();
            setDraft(String(value));
          }
        }}
        className="pr-8 text-right tabular-nums [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none"
      />
      <span className="pointer-events-none absolute inset-y-0 right-2 flex items-center text-ui-caption text-foreground-subtle">
        px
      </span>
    </div>
  );
}

const RADIUS_OPTIONS: ReadonlyArray<{ id: UiRadiusScale; label: string }> = [
  { id: "sharp", label: "直角" },
  { id: "compact", label: "紧致" },
  { id: "default", label: "默认" },
  { id: "soft", label: "柔和" },
];

const BORDER_OPTIONS: ReadonlyArray<{
  id: AppearanceBorderStyle;
  label: string;
}> = [
  { id: "hairline", label: "细线" },
  { id: "contrast", label: "高对比" },
  { id: "borderless", label: "无边框" },
];

const MOTION_OPTIONS: ReadonlyArray<{
  id: AppearanceMotionLevel;
  label: string;
}> = [
  { id: "standard", label: "标准" },
  { id: "reduced", label: "减弱" },
  { id: "none", label: "静默" },
];

const SIDEBAR_OPTIONS: ReadonlyArray<{
  id: AppearanceSidebarVariant;
  label: string;
}> = [
  { id: "list", label: "完整列表" },
  { id: "rail", label: "紧凑窄轨" },
];

const PANEL_CHROME_OPTIONS: ReadonlyArray<{
  id: AppearancePanelChromeVariant;
  label: string;
}> = [
  { id: "hairline", label: "描边" },
  { id: "tonal", label: "色块" },
  { id: "floating", label: "浮卡" },
];

const CHAT_FLOW_OPTIONS: ReadonlyArray<{
  id: AppearanceChatFlowVariant;
  label: string;
}> = [
  { id: "document", label: "文档流" },
  { id: "cards", label: "卡片气泡" },
];

const DENSITY_OPTIONS: ReadonlyArray<{ id: UiDensity; label: string }> = [
  { id: "compact", label: "紧凑" },
  { id: "default", label: "标准" },
  { id: "spacious", label: "舒展" },
];

const PAIRING_OPTIONS: ReadonlyArray<{
  id: "both" | "light" | "dark";
  label: string;
}> = [
  { id: "both", label: "深浅同步" },
  { id: "light", label: "仅浅色" },
  { id: "dark", label: "仅深色" },
];

function UiThemeCard({
  themeDef,
  colorScheme,
  active,
  onSelect,
  onEdit,
  onDelete,
}: {
  themeDef: UiThemeDefinition;
  colorScheme: "light" | "dark";
  active: boolean;
  onSelect: () => void;
  onEdit?: (() => void) | undefined;
  onDelete?: (() => void) | undefined;
}) {
  const [bg, sidebar, card, accent] = themeDef.swatches[colorScheme];
  const checkFg = computeContrastInk(accent);
  return (
    <div
      className={`group relative flex flex-col gap-2 rounded-xl border p-2.5 transition-colors ${
        active
          ? "border-primary bg-selected/60"
          : "border-border bg-surface/40 hover:border-border-hover hover:bg-hover"
      }`}
    >
      <button
        type="button"
        data-testid={`ui-theme-card-${themeDef.id}`}
        aria-pressed={active}
        onClick={onSelect}
        className="flex w-full flex-col gap-2 text-left"
      >
        <div
          className="relative flex h-16 w-full overflow-hidden rounded-lg border border-black/10 dark:border-white/10"
          style={{ backgroundColor: bg }}
        >
          <div
            className="flex w-7 shrink-0 flex-col gap-1.5 border-r border-black/10 p-1.5 dark:border-white/10"
            style={{ backgroundColor: sidebar }}
          >
            <span
              className="h-1.5 w-3.5 rounded-full opacity-80"
              style={{ backgroundColor: accent }}
            />
            <span className="h-1 w-full rounded-full bg-current opacity-20" />
            <span className="h-1 w-3/4 rounded-full bg-current opacity-15" />
          </div>
          <div className="flex flex-1 flex-col justify-between p-2">
            <div className="flex items-center justify-between gap-1.5">
              <span
                className="h-1.5 w-10 rounded-full opacity-35"
                style={{ backgroundColor: accent }}
              />
              <span
                className="h-2.5 w-6 rounded-md"
                style={{ backgroundColor: accent }}
              />
            </div>
            <div
              className="h-6 w-full rounded-md border border-black/8 dark:border-white/10"
              style={{ backgroundColor: card }}
            />
          </div>
          {active ? (
            <span
              className="absolute right-1.5 bottom-1.5 flex size-4 items-center justify-center rounded-full shadow-xs"
              style={{ backgroundColor: accent, color: checkFg }}
            >
              <CheckIcon className="size-2.5" aria-hidden="true" />
            </span>
          ) : null}
        </div>
        <div className="flex items-center justify-between gap-1.5 px-0.5">
          <span className="truncate text-ui-base font-medium text-foreground">
            {themeDef.name}
          </span>
          {themeDef.source === "plugin" ? (
            <span className="shrink-0 rounded bg-secondary px-1.5 py-0.5 text-ui-caption text-foreground-subtle">
              插件
            </span>
          ) : themeDef.source === "custom" ? (
            <span className="shrink-0 rounded bg-secondary px-1.5 py-0.5 text-ui-caption text-foreground-subtle">
              自定
            </span>
          ) : null}
        </div>
      </button>
      {themeDef.source === "custom" && (onEdit || onDelete) ? (
        <div className="absolute top-3.5 right-3.5 flex items-center gap-1 opacity-0 transition-opacity group-hover:opacity-100 focus-within:opacity-100">
          {onEdit ? (
            <Button
              type="button"
              variant="outline"
              size="icon-sm"
              aria-label={`编辑 ${themeDef.name}`}
              onClick={onEdit}
              className="bg-card/90"
            >
              <PencilIcon className="size-3" aria-hidden="true" />
            </Button>
          ) : null}
          {onDelete ? (
            <Button
              type="button"
              variant="outline"
              size="icon-sm"
              aria-label={`删除 ${themeDef.name}`}
              onClick={onDelete}
              className="bg-card/90 text-destructive hover:bg-destructive/10 hover:text-destructive"
            >
              <Trash2Icon className="size-3" aria-hidden="true" />
            </Button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

function FontFamilyField({
  value,
  placeholder,
  ariaLabel,
  onCommit,
}: {
  value: string;
  placeholder: string;
  ariaLabel: string;
  onCommit: (next: string) => void;
}) {
  const [draft, setDraft] = useState(value);
  useEffect(() => {
    setDraft(value);
  }, [value]);

  return (
    <Input
      value={draft}
      aria-label={ariaLabel}
      placeholder={placeholder}
      onChange={(event) => setDraft(event.currentTarget.value)}
      onBlur={() => onCommit(draft)}
      onKeyDown={(event) => {
        if (event.key === "Enter") {
          event.currentTarget.blur();
        } else if (event.key === "Escape") {
          event.preventDefault();
          setDraft(value);
        }
      }}
      className="h-9 w-full min-w-0 text-ui-base sm:w-64"
    />
  );
}

export function AppearanceSectionContent({
  codePreviewSettings,
  setCodePreviewSettings,
  theme,
  setTheme,
  uiFontSizePx,
  setUiFontSizePx,
}: {
  codePreviewSettings: CodePreviewSettings;
  setCodePreviewSettings: (settings: Partial<CodePreviewSettings>) => void;
  theme: Theme;
  setTheme: (theme: Theme) => void;
  uiFontSizePx: number;
  setUiFontSizePx: (fontSizePx: number) => void;
}) {
  const { intl } = useZCodeIntl();
  const appearanceCtx = useOptionalAppearance();
  const normalizedTheme = normalizeThemePreference(theme);
  const [systemSchemeTick, setSystemSchemeTick] = useState(0);
  useEffect(() => {
    if (normalizedTheme !== "system" || typeof window === "undefined") return;
    const mq = window.matchMedia?.("(prefers-color-scheme: dark)");
    if (!mq?.addEventListener) return;
    const onChange = () => setSystemSchemeTick((tick) => tick + 1);
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, [normalizedTheme]);
  void systemSchemeTick;
  const activePreviewMode = resolveTheme(normalizedTheme);
  const [localUiThemes, setLocalUiThemes] = useState<UiThemeDefinition[]>(() =>
    listUiThemes(),
  );
  const [activeUiThemeId, setActiveUiThemeIdState] = useState<string>(() =>
    getActiveUiThemeId(),
  );
  const [pairingTarget, setPairingTarget] = useState<"both" | "light" | "dark">(
    "both",
  );
  const [fontPrefs, setFontPrefs] = useState(() => readUiFontPreferences());
  const [layoutPrefs, setLayoutPrefs] = useState(() =>
    readUiLayoutPreferences(),
  );
  const [showMoreFonts, setShowMoreFonts] = useState(false);
  const [showZonePacks, setShowZonePacks] = useState(false);
  const [agentPromptOpen, setAgentPromptOpen] = useState(false);
  const [agentRequirement, setAgentRequirement] = useState("");
  const [agentPromptCopied, setAgentPromptCopied] = useState(false);
  const [studioOpen, setStudioOpen] = useState(false);
  const [studioMode, setStudioMode] = useState<"visual" | "json">("visual");
  const [editingCustomTheme, setEditingCustomTheme] =
    useState<UiThemeDefinition | null>(null);

  // 将服务端持久化的自定义主题并入卡片清单，跨浏览器/重启后无需依赖 localStorage 仍完整可见。
  const uiThemes = useMemo<UiThemeDefinition[]>(() => {
    const serverCustomThemes = appearanceCtx?.settings.customThemes ?? [];
    if (serverCustomThemes.length === 0) return localUiThemes;
    const merged = [...localUiThemes];
    const existingIds = new Set(merged.map((item) => item.id));
    for (const pack of serverCustomThemes) {
      if (existingIds.has(pack.id)) continue;
      merged.push({
        id: pack.id,
        name: pack.name,
        tagline: pack.tagline,
        basePack: pack.basePack,
        ...(pack.surface ? { surface: pack.surface } : {}),
        ...(pack.zones ? { zones: pack.zones } : {}),
        ...(pack.author ? { author: pack.author } : {}),
        ...(pack.version ? { version: pack.version } : {}),
        swatches: pack.swatches,
        ...(pack.tokens ? { tokens: pack.tokens } : {}),
        source: "custom",
      });
    }
    return merged;
  }, [appearanceCtx?.settings.customThemes, localUiThemes]);

  const effectiveAppearance =
    appearanceCtx?.settings ?? DEFAULT_APPEARANCE_SETTINGS;
  const contrastReport = useMemo(
    () =>
      evaluateResolvedThemeContrast(effectiveAppearance, activePreviewMode),
    [activePreviewMode, effectiveAppearance],
  );
  const failedContrastCount = useMemo(
    () => contrastReport.checks.filter((item) => !item.passed).length,
    [contrastReport.checks],
  );

  const selectedThemeIdForTarget = useMemo(() => {
    if (!appearanceCtx) return activeUiThemeId;
    if (
      activeUiThemeId === "deepseek-harness" ||
      activeUiThemeId === "nordic-slate"
    ) {
      return activeUiThemeId;
    }
    const rawId =
      pairingTarget === "light"
        ? appearanceCtx.settings.lightThemeId
        : pairingTarget === "dark"
          ? appearanceCtx.settings.darkThemeId
          : resolveActiveThemeId(appearanceCtx.settings, activePreviewMode);
    if (rawId === "zcode-classic") return DEFAULT_UI_THEME_ID;
    return rawId;
  }, [activePreviewMode, activeUiThemeId, appearanceCtx, pairingTarget]);

  const effectiveRadius: UiRadiusScale = appearanceCtx
    ? appearanceCtx.settings.geometry.radius
    : layoutPrefs.radius;
  const effectiveBorderStyle: AppearanceBorderStyle =
    effectiveAppearance.geometry.borderStyle;
  const effectiveMotion: AppearanceMotionLevel =
    effectiveAppearance.geometry.motion;
  const effectiveDensity: UiDensity = appearanceCtx
    ? appearanceCtx.settings.layout.density
    : layoutPrefs.density;
  const effectiveSidebar: AppearanceSidebarVariant =
    effectiveAppearance.layout.sidebar;
  const effectivePanelChrome: AppearancePanelChromeVariant =
    effectiveAppearance.layout.panelChrome;
  const effectiveChatFlow: AppearanceChatFlowVariant =
    effectiveAppearance.layout.chatFlow;
  const effectiveTextFont = appearanceCtx
    ? appearanceCtx.settings.typography.textFontFamily
    : fontPrefs.textFontFamily;
  const effectiveCodeFont = appearanceCtx
    ? appearanceCtx.settings.typography.codeFontFamily
    : fontPrefs.codeFontFamily;

  const studioSource =
    editingCustomTheme ??
    uiThemes.find((item) => item.id === selectedThemeIdForTarget) ??
    uiThemes.find((item) => item.id === activeUiThemeId) ??
    uiThemes[0];

  const zonePackOptions = useMemo(
    () => [
      { value: "__global__", label: "跟随全局" },
      ...BUILTIN_STYLE_PACKS.map((pack) => ({
        value: pack.id,
        label: pack.name,
      })),
      ...uiThemes
        .filter((item) => item.source === "custom" || item.source === "plugin")
        .map((item) => ({
          value: item.id,
          label: `${item.name}（${item.source === "plugin" ? "插件" : "自定"}）`,
        })),
    ],
    [uiThemes],
  );

  const generatedAgentPrompt = useMemo(() => {
    const activeId = resolveActiveThemeId(
      effectiveAppearance,
      activePreviewMode,
    );
    const found = findThemeById(activeId, effectiveAppearance.customThemes);
    const pack =
      found?.kind === "builtin"
        ? found.pack
        : resolveBuiltinStylePack(
            found?.theme.basePack ?? DEFAULT_STYLE_PACK_ID,
          );
    return buildAgentThemePrompt({
      basePackId: pack.id,
      basePackName: pack.name,
      requirement: agentRequirement,
    });
  }, [activePreviewMode, agentRequirement, effectiveAppearance]);

  const handleCopyAgentPrompt = async () => {
    try {
      await navigator.clipboard.writeText(generatedAgentPrompt);
      setAgentPromptCopied(true);
      setTimeout(() => setAgentPromptCopied(false), 1600);
    } catch {
      // 忽略受限剪贴板环境异常。
    }
  };

  const handleResetAppearance = () => {
    setTheme("system");
    setUiFontSizePx(DEFAULT_APPEARANCE_SETTINGS.typography.baseFontSizePx);
    setActiveUiThemeId(DEFAULT_UI_THEME_ID);
    setFontPrefs(
      setUiFontPreferences({ textFontFamily: "", codeFontFamily: "" }),
    );
    setLayoutPrefs(
      setUiLayoutPreferences({ radius: "default", density: "default" }),
    );
    try {
      window.localStorage.removeItem(CANVAS_THEME_STORAGE_KEY);
      window.dispatchEvent(
        new CustomEvent(CANVAS_THEME_CHANGE_EVENT, { detail: null }),
      );
    } catch {
      // 忽略受限存储环境异常。
    }
    appearanceCtx?.resetAppearance();
  };

  useEffect(() => {
    const syncState = () => {
      setLocalUiThemes(listUiThemes());
      setActiveUiThemeIdState(
        document.documentElement.dataset.uiTheme ?? DEFAULT_UI_THEME_ID,
      );
      setFontPrefs(readUiFontPreferences());
      setLayoutPrefs(readUiLayoutPreferences());
    };
    const onStorage = (event: StorageEvent) => {
      if (
        event.key === null ||
        event.key === "kenfutwork-ui-theme" ||
        event.key === "kenfutwork-ui-custom-themes" ||
        event.key === "kenfutwork-ui-fonts" ||
        event.key === "kenfutwork-ui-layout"
      ) {
        applyCurrentUiTheme();
        syncState();
      }
    };
    const unsubscribe = subscribeUiThemes(syncState);
    window.addEventListener("storage", onStorage);
    return () => {
      unsubscribe();
      window.removeEventListener("storage", onStorage);
    };
  }, []);

  return (
    <>
      <div className="min-w-0 space-y-3">
        <SettingsSubheading>
          {intl.formatMessage({ id: "settings.appearance.interfaceTitle" })}
        </SettingsSubheading>
        <Card className="border border-border bg-card py-0 shadow-none">
          <CardContent className="space-y-0 px-0">
            <SettingsRow
              label={intl.formatMessage({ id: "settings.themeMode" })}
              description={intl.formatMessage({
                id: "settings.themeModeDescription",
              })}
              controlLayout="wide"
              control={
                <div className="grid w-full max-w-[300px] min-w-0 grid-cols-3 gap-2">
                  {THEME_MODES.map(({ mode, icon: Icon }) => {
                    const selected = normalizedTheme === mode;
                    return (
                      <button
                        key={mode}
                        type="button"
                        aria-pressed={selected}
                        onClick={() => {
                          setTheme(mode);
                          const nextColorMode =
                            mode === "zai-dark"
                              ? "dark"
                              : mode === "zai-light"
                                ? "light"
                                : "system";
                          appearanceCtx?.updateAppearance({
                            colorMode: nextColorMode,
                          });
                        }}
                        className={`flex flex-col items-center justify-center gap-1.5 rounded-xl border px-2.5 py-2.5 text-ui-base font-medium transition-colors ${
                          selected
                            ? "border-primary bg-selected text-foreground"
                            : "border-transparent bg-surface text-foreground-subtle hover:bg-hover hover:text-foreground"
                        }`}
                      >
                        <Icon className="size-4" aria-hidden="true" />
                        <span className="truncate">
                          {intl.formatMessage({
                            id: `settings.themeMode.${mode}`,
                          })}
                        </span>
                      </button>
                    );
                  })}
                </div>
              }
            />
            <div className="border-t border-border px-4 py-4">
              <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-ui-base font-medium text-foreground">
                    主题配色
                  </span>
                  {contrastReport.passed ? (
                    <span className="inline-flex items-center gap-1 rounded-full bg-success/12 px-2 py-0.5 text-ui-xs font-medium text-success">
                      <CheckCircle2Icon
                        className="size-3"
                        aria-hidden="true"
                      />
                      WCAG AA 通过
                    </span>
                  ) : (
                    <span className="inline-flex items-center gap-1 rounded-full bg-warning/15 px-2 py-0.5 text-ui-xs font-medium text-warning">
                      <ShieldAlertIcon className="size-3" aria-hidden="true" />
                      {failedContrastCount} 项低对比度
                    </span>
                  )}
                </div>
                <div className="flex flex-wrap items-center gap-1.5">
                  <Button type="button" variant="ghost" size="sm" asChild>
                    <a href="/design-system" target="_blank" rel="noreferrer">
                      <ExternalLinkIcon
                        className="size-3.5"
                        aria-hidden="true"
                      />
                      组件预览
                    </a>
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    onClick={() => setAgentPromptOpen((open) => !open)}
                  >
                    <SparklesIcon className="size-3.5" aria-hidden="true" />
                    从 Agent 创建
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    onClick={() => {
                      setEditingCustomTheme(null);
                      setStudioMode("json");
                      setStudioOpen(true);
                    }}
                  >
                    <UploadIcon className="size-3.5" aria-hidden="true" />
                    导入 JSON
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    onClick={() => {
                      setEditingCustomTheme(studioSource ?? null);
                      setStudioMode("json");
                      setStudioOpen(true);
                    }}
                  >
                    <DownloadIcon className="size-3.5" aria-hidden="true" />
                    导出 JSON
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => {
                      setEditingCustomTheme(null);
                      setStudioMode("visual");
                      setStudioOpen(true);
                    }}
                  >
                    <PlusIcon className="size-3.5" aria-hidden="true" />
                    新建主题
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    onClick={handleResetAppearance}
                  >
                    <RotateCcwIcon className="size-3.5" aria-hidden="true" />
                    恢复默认
                  </Button>
                </div>
              </div>
              {appearanceCtx ? (
                <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                  <span className="text-ui-caption text-foreground-subtle">
                    配色生效范围
                  </span>
                  <div className="inline-flex rounded-full bg-surface p-0.5">
                    {PAIRING_OPTIONS.map((option) => (
                      <button
                        key={option.id}
                        type="button"
                        aria-pressed={pairingTarget === option.id}
                        onClick={() => setPairingTarget(option.id)}
                        className={`h-6 rounded-full px-2.5 text-ui-xs font-medium transition-colors ${
                          pairingTarget === option.id
                            ? "bg-background text-foreground"
                            : "text-foreground-subtle hover:text-foreground"
                        }`}
                      >
                        {option.label}
                      </button>
                    ))}
                  </div>
                </div>
              ) : null}
              {agentPromptOpen ? (
                <div className="mb-3 space-y-2 rounded-xl border border-border bg-surface/50 p-3">
                  <div className="flex flex-wrap items-center gap-2">
                    <Input
                      value={agentRequirement}
                      aria-label="期望的主题风格描述"
                      placeholder="例如：基于液态玻璃改一套浅雾白搭配松石青变种"
                      onChange={(event) =>
                        setAgentRequirement(event.currentTarget.value)
                      }
                      className="h-8 min-w-0 flex-1 text-ui-sm"
                    />
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      onClick={() => void handleCopyAgentPrompt()}
                    >
                      {agentPromptCopied ? (
                        <CheckIcon className="size-3.5 text-success" />
                      ) : (
                        <CopyIcon className="size-3.5" />
                      )}
                      {agentPromptCopied ? "已复制指令" : "复制提示词"}
                    </Button>
                  </div>
                  <pre className="max-h-32 overflow-auto rounded-lg border border-border bg-background/80 p-2 font-mono text-ui-xs whitespace-pre-wrap text-foreground-subtle">
                    {generatedAgentPrompt}
                  </pre>
                </div>
              ) : null}
              <div
                data-testid="ui-theme-grid"
                className="grid min-w-0 grid-cols-2 gap-3 sm:grid-cols-4"
              >
                {uiThemes.map((item) => (
                  <UiThemeCard
                    key={item.id}
                    themeDef={item}
                    colorScheme={activePreviewMode}
                    active={selectedThemeIdForTarget === item.id}
                    onSelect={() => {
                      const applyToSchemePatch = (targetId: string) =>
                        pairingTarget === "light"
                          ? { lightThemeId: targetId }
                          : pairingTarget === "dark"
                            ? { darkThemeId: targetId }
                            : {
                                lightThemeId: targetId,
                                darkThemeId: targetId,
                              };
                      const appliesNow =
                        pairingTarget === "both" ||
                        pairingTarget === activePreviewMode;
                      if (appearanceCtx) {
                        if (item.source === "custom") {
                          const pack = toAppearanceCustomTheme(item);
                          const nextCustomThemes = [
                            ...appearanceCtx.settings.customThemes.filter(
                              (entry) => entry.id !== pack.id,
                            ),
                            pack,
                          ];
                          appearanceCtx.updateAppearance({
                            customThemes: nextCustomThemes,
                            ...applyToSchemePatch(pack.id),
                            accentOverride: null,
                            neutralPalette: "auto",
                          });
                        } else if (item.source === "plugin") {
                          appearanceCtx.updateAppearance({
                            ...applyToSchemePatch(item.id),
                            accentOverride: null,
                            neutralPalette: "auto",
                          });
                        } else {
                          const mappedPackId =
                            item.id === DEFAULT_UI_THEME_ID
                              ? "zcode-classic"
                              : KENFUT_BRIDGE_THEME_IDS.has(item.id)
                                ? item.id
                                : "zcode-classic";
                          appearanceCtx.updateAppearance({
                            ...applyToSchemePatch(mappedPackId),
                          });
                        }
                      }
                      if (appliesNow) {
                        setActiveUiThemeId(item.id);
                      }
                    }}
                    onEdit={
                      item.source === "custom"
                        ? () => {
                            setEditingCustomTheme(item);
                            setStudioMode("visual");
                            setStudioOpen(true);
                          }
                        : undefined
                    }
                    onDelete={
                      item.source === "custom"
                        ? () => {
                            deleteCustomUiTheme(item.id);
                            if (appearanceCtx) {
                              const remaining =
                                appearanceCtx.settings.customThemes.filter(
                                  (entry) => entry.id !== item.id,
                                );
                              const resetLight =
                                appearanceCtx.settings.lightThemeId === item.id;
                              const resetDark =
                                appearanceCtx.settings.darkThemeId === item.id;
                              appearanceCtx.updateAppearance({
                                customThemes: remaining,
                                ...(resetLight
                                  ? { lightThemeId: "zcode-classic" }
                                  : {}),
                                ...(resetDark
                                  ? { darkThemeId: "zcode-classic" }
                                  : {}),
                              });
                            }
                          }
                        : undefined
                    }
                  />
                ))}
              </div>
            </div>
            <div className="border-t border-border px-4 py-3.5">
              <WallpaperSelector
                compact
                scheme={activePreviewMode}
                wallpaper={
                  appearanceCtx?.settings.wallpaper ??
                  DEFAULT_APPEARANCE_SETTINGS.wallpaper
                }
                onChange={(patch) =>
                  appearanceCtx?.updateAppearance({ wallpaper: patch })
                }
              />
            </div>
            <SettingsRow
              label="画布跟随工作台主题"
              control={
                <Switch
                  aria-label="画布跟随工作台主题"
                  checked={
                    appearanceCtx?.settings.canvasSync.followWorkbench ?? true
                  }
                  onCheckedChange={(checked) => {
                    if (checked) {
                      try {
                        window.localStorage.removeItem(
                          CANVAS_THEME_STORAGE_KEY,
                        );
                        window.dispatchEvent(
                          new CustomEvent(CANVAS_THEME_CHANGE_EVENT, {
                            detail: null,
                          }),
                        );
                      } catch {
                        // 忽略受限存储环境异常。
                      }
                      appearanceCtx?.updateAppearance({
                        canvasSync: { followWorkbench: true },
                      });
                    } else {
                      const storedPreset = CANVAS_PRESET_OPTIONS.find(
                        (item) =>
                          item.id ===
                          appearanceCtx?.settings.canvasSync.overrideThemeId,
                      )?.id;
                      const nextPreset: AppearanceCanvasPresetId =
                        storedPreset ??
                        (activePreviewMode === "light" ? "paper" : "graphite");
                      try {
                        window.localStorage.setItem(
                          CANVAS_THEME_STORAGE_KEY,
                          nextPreset,
                        );
                        window.dispatchEvent(
                          new CustomEvent(CANVAS_THEME_CHANGE_EVENT, {
                            detail: nextPreset,
                          }),
                        );
                      } catch {
                        // 忽略受限存储环境异常。
                      }
                      appearanceCtx?.updateAppearance({
                        canvasSync: {
                          followWorkbench: false,
                          overrideThemeId: nextPreset,
                        },
                      });
                    }
                  }}
                />
              }
            />
            {appearanceCtx &&
            !appearanceCtx.settings.canvasSync.followWorkbench ? (
              <SettingsRow
                label="独立画布预设"
                controlLayout="wide"
                control={
                  <div className="inline-flex max-w-full flex-wrap rounded-full bg-surface p-0.5">
                    {CANVAS_PRESET_OPTIONS.map((option) => {
                      const activePreset =
                        appearanceCtx.settings.canvasSync.overrideThemeId ??
                        (activePreviewMode === "light" ? "paper" : "graphite");
                      return (
                        <button
                          key={option.id}
                          type="button"
                          aria-pressed={activePreset === option.id}
                          onClick={() => {
                            try {
                              window.localStorage.setItem(
                                CANVAS_THEME_STORAGE_KEY,
                                option.id,
                              );
                              window.dispatchEvent(
                                new CustomEvent(CANVAS_THEME_CHANGE_EVENT, {
                                  detail: option.id,
                                }),
                              );
                            } catch {
                              // 忽略受限存储环境异常。
                            }
                            appearanceCtx.updateAppearance({
                              canvasSync: {
                                followWorkbench: false,
                                overrideThemeId: option.id,
                              },
                            });
                          }}
                          className={`h-7 rounded-full px-2.5 text-ui-base font-medium transition-colors ${
                            activePreset === option.id
                              ? "bg-background text-foreground"
                              : "text-foreground-subtle hover:text-foreground"
                          }`}
                        >
                          {option.label}
                        </button>
                      );
                    })}
                  </div>
                }
              />
            ) : null}
            <SettingsRow
              label="圆角风格"
              controlLayout="wide"
              control={
                <div className="inline-flex max-w-full flex-wrap rounded-full bg-surface p-0.5">
                  {RADIUS_OPTIONS.map((option) => (
                    <button
                      key={option.id}
                      type="button"
                      aria-pressed={effectiveRadius === option.id}
                      onClick={() => {
                        const next = setUiLayoutPreferences({
                          radius: option.id,
                        });
                        setLayoutPrefs(next);
                        appearanceCtx?.updateAppearance({
                          geometry: { radius: option.id },
                        });
                      }}
                      className={`h-7 rounded-full px-2.5 text-ui-base font-medium transition-colors ${
                        effectiveRadius === option.id
                          ? "bg-background text-foreground"
                          : "text-foreground-subtle hover:text-foreground"
                      }`}
                    >
                      {option.label}
                    </button>
                  ))}
                </div>
              }
            />
            <SettingsRow
              label="边框层次"
              controlLayout="wide"
              control={
                <div className="inline-flex max-w-full flex-wrap rounded-full bg-surface p-0.5">
                  {BORDER_OPTIONS.map((option) => (
                    <button
                      key={option.id}
                      type="button"
                      aria-pressed={effectiveBorderStyle === option.id}
                      onClick={() => {
                        if (appearanceCtx) {
                          appearanceCtx.updateAppearance({
                            geometry: { borderStyle: option.id },
                          });
                        } else if (typeof document !== "undefined") {
                          if (option.id === "hairline") {
                            document.documentElement.removeAttribute(
                              "data-kf-border",
                            );
                          } else {
                            document.documentElement.setAttribute(
                              "data-kf-border",
                              option.id,
                            );
                          }
                        }
                      }}
                      className={`h-7 rounded-full px-2.5 text-ui-base font-medium transition-colors ${
                        effectiveBorderStyle === option.id
                          ? "bg-background text-foreground"
                          : "text-foreground-subtle hover:text-foreground"
                      }`}
                    >
                      {option.label}
                    </button>
                  ))}
                </div>
              }
            />
            <SettingsRow
              label="动效强度"
              controlLayout="wide"
              control={
                <div className="inline-flex max-w-full flex-wrap rounded-full bg-surface p-0.5">
                  {MOTION_OPTIONS.map((option) => (
                    <button
                      key={option.id}
                      type="button"
                      aria-pressed={effectiveMotion === option.id}
                      onClick={() => {
                        if (appearanceCtx) {
                          appearanceCtx.updateAppearance({
                            geometry: { motion: option.id },
                          });
                        } else if (typeof document !== "undefined") {
                          if (option.id === "standard") {
                            document.documentElement.removeAttribute(
                              "data-kf-motion",
                            );
                          } else {
                            document.documentElement.setAttribute(
                              "data-kf-motion",
                              option.id,
                            );
                          }
                        }
                      }}
                      className={`h-7 rounded-full px-2.5 text-ui-base font-medium transition-colors ${
                        effectiveMotion === option.id
                          ? "bg-background text-foreground"
                          : "text-foreground-subtle hover:text-foreground"
                      }`}
                    >
                      {option.label}
                    </button>
                  ))}
                </div>
              }
            />
            <SettingsRow
              label="侧栏形态"
              controlLayout="wide"
              control={
                <div className="inline-flex max-w-full flex-wrap rounded-full bg-surface p-0.5">
                  {SIDEBAR_OPTIONS.map((option) => (
                    <button
                      key={option.id}
                      type="button"
                      aria-pressed={effectiveSidebar === option.id}
                      onClick={() => {
                        if (appearanceCtx) {
                          appearanceCtx.updateAppearance({
                            layout: { sidebar: option.id },
                          });
                        } else if (typeof document !== "undefined") {
                          document.documentElement.setAttribute(
                            "data-kf-sidebar",
                            option.id,
                          );
                        }
                      }}
                      className={`h-7 rounded-full px-2.5 text-ui-base font-medium transition-colors ${
                        effectiveSidebar === option.id
                          ? "bg-background text-foreground"
                          : "text-foreground-subtle hover:text-foreground"
                      }`}
                    >
                      {option.label}
                    </button>
                  ))}
                </div>
              }
            />
            <SettingsRow
              label="面板层次"
              controlLayout="wide"
              control={
                <div className="inline-flex max-w-full flex-wrap rounded-full bg-surface p-0.5">
                  {PANEL_CHROME_OPTIONS.map((option) => (
                    <button
                      key={option.id}
                      type="button"
                      aria-pressed={effectivePanelChrome === option.id}
                      onClick={() => {
                        if (appearanceCtx) {
                          appearanceCtx.updateAppearance({
                            layout: { panelChrome: option.id },
                          });
                        } else if (typeof document !== "undefined") {
                          document.documentElement.setAttribute(
                            "data-kf-chrome",
                            option.id,
                          );
                        }
                      }}
                      className={`h-7 rounded-full px-2.5 text-ui-base font-medium transition-colors ${
                        effectivePanelChrome === option.id
                          ? "bg-background text-foreground"
                          : "text-foreground-subtle hover:text-foreground"
                      }`}
                    >
                      {option.label}
                    </button>
                  ))}
                </div>
              }
            />
            <SettingsRow
              label="消息样式"
              controlLayout="wide"
              control={
                <div className="inline-flex max-w-full flex-wrap rounded-full bg-surface p-0.5">
                  {CHAT_FLOW_OPTIONS.map((option) => (
                    <button
                      key={option.id}
                      type="button"
                      aria-pressed={effectiveChatFlow === option.id}
                      onClick={() => {
                        if (appearanceCtx) {
                          appearanceCtx.updateAppearance({
                            layout: { chatFlow: option.id },
                          });
                        } else if (typeof document !== "undefined") {
                          document.documentElement.setAttribute(
                            "data-kf-chat",
                            option.id,
                          );
                        }
                      }}
                      className={`h-7 rounded-full px-2.5 text-ui-base font-medium transition-colors ${
                        effectiveChatFlow === option.id
                          ? "bg-background text-foreground"
                          : "text-foreground-subtle hover:text-foreground"
                      }`}
                    >
                      {option.label}
                    </button>
                  ))}
                </div>
              }
            />
            <SettingsRow
              label="界面密度"
              controlLayout="wide"
              control={
                <div className="inline-flex max-w-full flex-wrap rounded-full bg-surface p-0.5">
                  {DENSITY_OPTIONS.map((option) => (
                    <button
                      key={option.id}
                      type="button"
                      aria-pressed={effectiveDensity === option.id}
                      onClick={() => {
                        const next = setUiLayoutPreferences({
                          density: option.id,
                        });
                        setLayoutPrefs(next);
                        appearanceCtx?.updateAppearance({
                          layout: { density: option.id },
                        });
                      }}
                      className={`h-7 rounded-full px-2.5 text-ui-base font-medium transition-colors ${
                        effectiveDensity === option.id
                          ? "bg-background text-foreground"
                          : "text-foreground-subtle hover:text-foreground"
                      }`}
                    >
                      {option.label}
                    </button>
                  ))}
                </div>
              }
            />
            {appearanceCtx ? (
              <>
                <div className="border-t border-border px-4 py-3">
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    aria-expanded={showZonePacks}
                    onClick={() => setShowZonePacks((prev) => !prev)}
                    className="h-auto px-0 text-ui-base font-medium text-foreground-subtle hover:bg-transparent hover:text-foreground"
                  >
                    {showZonePacks ? (
                      <ChevronDownIcon
                        className="size-3.5"
                        aria-hidden="true"
                      />
                    ) : (
                      <ChevronRightIcon
                        className="size-3.5"
                        aria-hidden="true"
                      />
                    )}
                    分区混搭主题
                  </Button>
                </div>
                {showZonePacks
                  ? (
                      [
                        { key: "sidebar", label: "侧栏分区主题" },
                        { key: "conversation", label: "对话分区主题" },
                        { key: "canvas", label: "画布分区主题" },
                      ] as const
                    ).map(({ key, label }) => {
                      const currentZone =
                        appearanceCtx.settings.zonePacks?.[key] ?? null;
                      return (
                        <SettingsRow
                          key={key}
                          label={label}
                          control={
                            <SelectField
                              label={label}
                              className="w-44"
                              value={currentZone ?? "__global__"}
                              onValueChange={(nextValue) =>
                                appearanceCtx.updateAppearance({
                                  zonePacks: {
                                    [key]:
                                      !nextValue || nextValue === "__global__"
                                        ? null
                                        : nextValue,
                                  },
                                })
                              }
                              options={zonePackOptions}
                            />
                          }
                        />
                      );
                    })
                  : null}
              </>
            ) : null}
            {studioOpen && studioSource ? (
              <CustomThemeStudioDialog
                initialMode={studioMode}
                source={studioSource}
                editing={editingCustomTheme !== null}
                defaultPolarity={activePreviewMode}
                onOpenChange={setStudioOpen}
              />
            ) : null}
            <SettingsRow
              label={intl.formatMessage({ id: "settings.uiFontSize" })}
              description={intl.formatMessage({
                id: "settings.uiFontSizeDescription",
              })}
              control={
                <FontSizeInput
                  key={uiFontSizePx}
                  min={MIN_UI_FONT_SIZE_PX}
                  max={MAX_UI_FONT_SIZE_PX}
                  value={uiFontSizePx}
                  onChange={(nextFontSize) => {
                    setUiFontSizePx(nextFontSize);
                    appearanceCtx?.updateAppearance({
                      typography: { baseFontSizePx: nextFontSize },
                    });
                  }}
                  ariaLabel={intl.formatMessage({ id: "settings.uiFontSize" })}
                />
              }
            />
            <div className="border-t border-border px-4 py-3">
              <Button
                type="button"
                variant="ghost"
                size="sm"
                aria-expanded={showMoreFonts}
                onClick={() => setShowMoreFonts((prev) => !prev)}
                className="h-auto px-0 text-ui-base font-medium text-foreground-subtle hover:bg-transparent hover:text-foreground"
              >
                {showMoreFonts ? (
                  <ChevronDownIcon className="size-3.5" aria-hidden="true" />
                ) : (
                  <ChevronRightIcon className="size-3.5" aria-hidden="true" />
                )}
                更多字体设置
              </Button>
            </div>
            {showMoreFonts ? (
              <>
                <SettingsRow
                  label="正文字体"
                  controlLayout="wide"
                  control={
                    <FontFamilyField
                      value={effectiveTextFont}
                      placeholder="系统默认字体"
                      ariaLabel="正文字体"
                      onCommit={(next) => {
                        setFontPrefs(
                          setUiFontPreferences({ textFontFamily: next }),
                        );
                        appearanceCtx?.updateAppearance({
                          typography: { textFontFamily: next },
                        });
                      }}
                    />
                  }
                />
                <SettingsRow
                  label="代码字体"
                  controlLayout="wide"
                  control={
                    <FontFamilyField
                      value={effectiveCodeFont}
                      placeholder="系统等宽字体"
                      ariaLabel="代码字体"
                      onCommit={(next) => {
                        setFontPrefs(
                          setUiFontPreferences({ codeFontFamily: next }),
                        );
                        appearanceCtx?.updateAppearance({
                          typography: { codeFontFamily: next },
                        });
                      }}
                    />
                  }
                />
              </>
            ) : null}
          </CardContent>
        </Card>
      </div>

      <div className="space-y-6">
        <div className="min-w-0 space-y-3">
          <SettingsSubheading>
            {intl.formatMessage({ id: "settings.appearance.codeTitle" })}
          </SettingsSubheading>
          <Card className="border border-border bg-card py-0 shadow-none [&_[data-slot=select-trigger]]:w-full">
            <CardContent className="space-y-0 px-0">
              <SettingsRow
                label={intl.formatMessage({ id: "settings.lightTheme" })}
                description={intl.formatMessage({
                  id: "settings.lightThemeDescription",
                })}
                control={
                  <ThemeSelect
                    value={codePreviewSettings.lightTheme}
                    onValueChange={(value) =>
                      setCodePreviewSettings({ lightTheme: value })
                    }
                  />
                }
              />
              <SettingsRow
                label={intl.formatMessage({ id: "settings.darkTheme" })}
                description={intl.formatMessage({
                  id: "settings.darkThemeDescription",
                })}
                control={
                  <ThemeSelect
                    value={codePreviewSettings.darkTheme}
                    onValueChange={(value) =>
                      setCodePreviewSettings({ darkTheme: value })
                    }
                  />
                }
              />
              <SettingsRow
                label={intl.formatMessage({ id: "settings.showLineNumbers" })}
                description={intl.formatMessage({
                  id: "settings.showLineNumbersDescription",
                })}
                control={
                  <Switch
                    checked={codePreviewSettings.showLineNumbers}
                    onCheckedChange={(checked) =>
                      setCodePreviewSettings({ showLineNumbers: checked })
                    }
                  />
                }
              />
              <SettingsRow
                label={intl.formatMessage({ id: "settings.wrapLongLines" })}
                description={intl.formatMessage({
                  id: "settings.wrapLongLinesDescription",
                })}
                control={
                  <Switch
                    checked={codePreviewSettings.wrapLongLines}
                    onCheckedChange={(checked) =>
                      setCodePreviewSettings({ wrapLongLines: checked })
                    }
                  />
                }
              />
              <SettingsRow
                label={intl.formatMessage({ id: "settings.fontSize" })}
                description={intl.formatMessage({
                  id: "settings.fontSizeDescription",
                })}
                control={
                  <FontSizeInput
                    key={codePreviewSettings.fontSizePx}
                    min={12}
                    max={20}
                    value={codePreviewSettings.fontSizePx}
                    onChange={(fontSizePx) =>
                      setCodePreviewSettings({ fontSizePx })
                    }
                    ariaLabel={intl.formatMessage({ id: "settings.fontSize" })}
                  />
                }
              />
            </CardContent>
          </Card>
        </div>

        <div className="min-w-0 space-y-4">
          <SettingsSubheading>
            {intl.formatMessage({ id: "settings.previewSectionTitle" })}
          </SettingsSubheading>
          <div className="grid gap-4 sm:grid-cols-2">
            <ThemePreviewCard
              mode="light"
              title={intl.formatMessage({ id: "settings.previewLight" })}
              themeName={getThemeOptionLabel(codePreviewSettings.lightTheme)}
              theme={getCodePreviewTheme("light", codePreviewSettings)}
              isActive={activePreviewMode === "light"}
              showLineNumbers={codePreviewSettings.showLineNumbers}
              wrapLongLines={codePreviewSettings.wrapLongLines}
              fontSizePx={codePreviewSettings.fontSizePx}
            />
            <ThemePreviewCard
              mode="dark"
              title={intl.formatMessage({ id: "settings.previewDark" })}
              themeName={getThemeOptionLabel(codePreviewSettings.darkTheme)}
              theme={getCodePreviewTheme("dark", codePreviewSettings)}
              isActive={activePreviewMode === "dark"}
              showLineNumbers={codePreviewSettings.showLineNumbers}
              wrapLongLines={codePreviewSettings.wrapLongLines}
              fontSizePx={codePreviewSettings.fontSizePx}
            />
          </div>
        </div>
      </div>
    </>
  );
}
