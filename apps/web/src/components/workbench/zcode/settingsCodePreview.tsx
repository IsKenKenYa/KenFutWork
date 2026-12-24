import {
  DEFAULT_APPEARANCE_SETTINGS,
  type AppearanceCanvasPresetId,
} from "@kenfutwork/shared";
import { useOptionalAppearance, WallpaperSelector } from "@kenfutwork/ui";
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
  CheckIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  ExternalLinkIcon,
  PencilIcon,
  PlusIcon,
  Trash2Icon,
  UploadIcon,
} from "lucide-react";
import { useEffect, useState } from "react";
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
  { id: "compact", label: "紧致" },
  { id: "default", label: "默认" },
  { id: "soft", label: "柔和" },
];

const DENSITY_OPTIONS: ReadonlyArray<{ id: UiDensity; label: string }> = [
  { id: "compact", label: "紧凑" },
  { id: "default", label: "标准" },
  { id: "spacious", label: "舒展" },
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
  const [uiThemes, setUiThemes] = useState<UiThemeDefinition[]>(() =>
    listUiThemes(),
  );
  const [activeUiThemeId, setActiveUiThemeIdState] = useState<string>(() =>
    getActiveUiThemeId(),
  );
  const [fontPrefs, setFontPrefs] = useState(() => readUiFontPreferences());
  const [layoutPrefs, setLayoutPrefs] = useState(() =>
    readUiLayoutPreferences(),
  );
  const [showMoreFonts, setShowMoreFonts] = useState(false);
  const [studioOpen, setStudioOpen] = useState(false);
  const [studioMode, setStudioMode] = useState<"visual" | "json">("visual");
  const [editingCustomTheme, setEditingCustomTheme] =
    useState<UiThemeDefinition | null>(null);
  const studioSource =
    editingCustomTheme ?? uiThemes.find((item) => item.id === activeUiThemeId);

  useEffect(() => {
    const syncState = () => {
      setUiThemes(listUiThemes());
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
                        onClick={() => setTheme(mode)}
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
                <span className="text-ui-base font-medium text-foreground">
                  主题配色
                </span>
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
                </div>
              </div>
              <div
                data-testid="ui-theme-grid"
                className="grid min-w-0 grid-cols-2 gap-3 sm:grid-cols-4"
              >
                {uiThemes.map((item) => (
                  <UiThemeCard
                    key={item.id}
                    themeDef={item}
                    colorScheme={activePreviewMode}
                    active={activeUiThemeId === item.id}
                    onSelect={() => {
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
                            lightThemeId: pack.id,
                            darkThemeId: pack.id,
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
                            lightThemeId: mappedPackId,
                            darkThemeId: mappedPackId,
                          });
                        }
                      }
                      setActiveUiThemeId(item.id);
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
                      aria-pressed={layoutPrefs.radius === option.id}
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
                        layoutPrefs.radius === option.id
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
                      aria-pressed={layoutPrefs.density === option.id}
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
                        layoutPrefs.density === option.id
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
                  onChange={setUiFontSizePx}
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
                      value={fontPrefs.textFontFamily}
                      placeholder="系统默认字体"
                      ariaLabel="正文字体"
                      onCommit={(next) =>
                        setFontPrefs(
                          setUiFontPreferences({ textFontFamily: next }),
                        )
                      }
                    />
                  }
                />
                <SettingsRow
                  label="代码字体"
                  controlLayout="wide"
                  control={
                    <FontFamilyField
                      value={fontPrefs.codeFontFamily}
                      placeholder="系统等宽字体"
                      ariaLabel="代码字体"
                      onCommit={(next) =>
                        setFontPrefs(
                          setUiFontPreferences({ codeFontFamily: next }),
                        )
                      }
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
