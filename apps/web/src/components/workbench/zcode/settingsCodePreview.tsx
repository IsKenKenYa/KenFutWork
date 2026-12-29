import type { AppearanceCustomTheme } from "@kenfutwork/shared";
import {
  getBuiltinStylePack,
  resolveActiveThemeId,
  useGlass,
  useOptionalAppearance,
} from "@kenfutwork/ui";
import type { CreateTaskRequest } from "@zui/app-shell/types.js";
import { Button } from "@zui/components/ui/button.js";
import { Card, CardContent } from "@zui/components/ui/card.js";
import { Input } from "@zui/components/ui/input.js";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@zui/components/ui/select.js";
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
import { type ReactNode, startTransition, useCallback, useEffect, useMemo, useState } from "react";
import {
  applyCurrentUiTheme,
  DEFAULT_UI_THEME_ID,
  deleteCustomUiTheme,
  getActiveUiThemeId,
  listUiThemes,
  saveCustomUiTheme,
  setActiveUiThemeId,
  subscribeUiThemes,
  toAppearanceCustomTheme,
  type UiThemeDefinition,
} from "./lib/uiThemes";
import { ThemeManagerDialog } from "./settings/ThemeManagerDialog";

const SOURCE_SUFFIX: Record<
  NonNullable<UiThemeDefinition["source"]>,
  string
> = {
  builtin: "",
  custom: "（自定）",
  plugin: "（插件）",
};

const DEFAULT_THEME_PACK_ID = "zcode-classic" as const;

function AppearanceSelect({
  label, value, options, onValueChange,
}: {
  label: string;
  value: string;
  options: { value: string; label: ReactNode }[];
  onValueChange: (value: string) => void;
}) {
  const glass = useGlass();
  if (glass) return (
    <glass.GlassSelect
      label={null}
      aria-label={label}
      className="w-[260px]! min-w-0 [&>button]:h-8 [&>button]:px-3 [&>button]:text-ui-base"
      options={options}
      value={value}
      onValueChange={(next) => {
        if (next !== null) onValueChange(next);
      }}
    />
  );
  return (
    <Select value={value} onValueChange={onValueChange}>
      <SelectTrigger size="lg" aria-label={label} className="w-[260px] min-w-0 justify-between">
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        {options.map((option) => (
          <SelectItem key={option.value} value={option.value}>{option.label}</SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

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

export function AppearanceSectionContent({
  codePreviewSettings,
  setCodePreviewSettings,
  theme,
  setTheme,
  uiFontSizePx,
  setUiFontSizePx,
  onCreateTask,
}: {
  codePreviewSettings: CodePreviewSettings;
  setCodePreviewSettings: (settings: Partial<CodePreviewSettings>) => void;
  theme: Theme;
  setTheme: (theme: Theme) => void;
  uiFontSizePx: number;
  setUiFontSizePx: (fontSizePx: number) => void;
  onCreateTask?: ((request?: CreateTaskRequest) => void) | undefined;
}) {
  const { intl } = useZCodeIntl();
  const appearanceCtx = useOptionalAppearance();
  const glass = useGlass();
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
  const [managerOpen, setManagerOpen] = useState(false);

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

  const selectedThemeId = useMemo(() => {
    if (!appearanceCtx) {
      return uiThemes.some((item) => item.id === activeUiThemeId)
        ? activeUiThemeId
        : DEFAULT_UI_THEME_ID;
    }
    const rawId = resolveActiveThemeId(
      appearanceCtx.settings,
      activePreviewMode,
    );
    if (rawId === DEFAULT_THEME_PACK_ID) return DEFAULT_UI_THEME_ID;
    return uiThemes.some((item) => item.id === rawId)
      ? rawId
      : DEFAULT_UI_THEME_ID;
  }, [activePreviewMode, activeUiThemeId, appearanceCtx, uiThemes]);

  const applyThemeChoice = useCallback(
    (item: UiThemeDefinition) => {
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
        } else if (item.source === "plugin") {
          appearanceCtx.updateAppearance({
            lightThemeId: item.id,
            darkThemeId: item.id,
            accentOverride: null,
            neutralPalette: "auto",
          });
        } else {
          const packId = item.basePack ?? DEFAULT_THEME_PACK_ID;
          const builtinPack = getBuiltinStylePack(packId);
          appearanceCtx.updateAppearance({
            lightThemeId: packId,
            darkThemeId: packId,
            accentOverride: null,
            neutralPalette: "auto",
            ...(builtinPack
              ? {
                  geometry: {
                    radius: builtinPack.defaultRadius,
                    borderStyle: builtinPack.defaultBorderStyle,
                  },
                }
              : {}),
          });
        }
      }
      setActiveUiThemeId(item.id);
      setActiveUiThemeIdState(item.id);
    },
    [appearanceCtx],
  );

  useEffect(() => {
    if (!appearanceCtx) return;
    const rawId = resolveActiveThemeId(
      appearanceCtx.settings,
      activePreviewMode,
    );
    if (rawId === DEFAULT_THEME_PACK_ID) return;
    if (uiThemes.some((item) => item.id === rawId)) return;
    const fallback = uiThemes.find((item) => item.id === DEFAULT_UI_THEME_ID);
    if (fallback) {
      applyThemeChoice(fallback);
    }
  }, [activePreviewMode, appearanceCtx, applyThemeChoice, uiThemes]);

  const handleDuplicateTheme = (
    source: UiThemeDefinition,
    nextId: string,
    nextName: string,
  ) => {
    const saved = saveCustomUiTheme(
      {
        id: nextId,
        name: nextName,
        tagline: source.tagline,
        ...(source.basePack ? { basePack: source.basePack } : {}),
        ...(source.surface ? { surface: source.surface } : {}),
        ...(source.zones ? { zones: source.zones } : {}),
        ...(source.author ? { author: source.author } : {}),
        ...(source.version ? { version: source.version } : {}),
        swatches: {
          light: [...source.swatches.light],
          dark: [...source.swatches.dark],
        },
        ...(source.tokens ? { tokens: source.tokens } : {}),
      },
      { activate: false },
    );
    if (appearanceCtx) {
      const pack = toAppearanceCustomTheme(saved);
      appearanceCtx.updateAppearance({
        customThemes: [
          ...appearanceCtx.settings.customThemes.filter(
            (entry) => entry.id !== pack.id,
          ),
          pack,
        ],
      });
    }
    setLocalUiThemes(listUiThemes());
  };

  const handleImportThemes = (packs: AppearanceCustomTheme[]) => {
    const savedList: UiThemeDefinition[] = [];
    for (const pack of packs) {
      savedList.push(
        saveCustomUiTheme(
          {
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
          },
          { activate: false },
        ),
      );
    }
    if (appearanceCtx && savedList.length > 0) {
      const importedPacks = savedList.map((item) =>
        toAppearanceCustomTheme(item),
      );
      const importedIds = new Set(importedPacks.map((item) => item.id));
      appearanceCtx.updateAppearance({
        customThemes: [
          ...appearanceCtx.settings.customThemes.filter(
            (entry) => !importedIds.has(entry.id),
          ),
          ...importedPacks,
        ],
      });
    }
    setLocalUiThemes(listUiThemes());
    // 单个导入后直接应用，多主题批量导入只收录到列表不打断当前界面。
    if (savedList.length === 1 && savedList[0]) {
      applyThemeChoice(savedList[0]);
    }
  };

  const handleDeleteTheme = (id: string) => {
    deleteCustomUiTheme(id);
    if (appearanceCtx) {
      const remaining = appearanceCtx.settings.customThemes.filter(
        (entry) => entry.id !== id,
      );
      const resetLight = appearanceCtx.settings.lightThemeId === id;
      const resetDark = appearanceCtx.settings.darkThemeId === id;
      appearanceCtx.updateAppearance({
        customThemes: remaining,
        ...(resetLight ? { lightThemeId: DEFAULT_THEME_PACK_ID } : {}),
        ...(resetDark ? { darkThemeId: DEFAULT_THEME_PACK_ID } : {}),
      });
    }
    setLocalUiThemes(listUiThemes());
  };

  useEffect(() => {
    const syncState = () => {
      setLocalUiThemes(listUiThemes());
      setActiveUiThemeIdState(
        document.documentElement.dataset.uiTheme ?? DEFAULT_UI_THEME_ID,
      );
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
                <AppearanceSelect
                  label={intl.formatMessage({ id: "settings.themeMode" })}
                  value={normalizedTheme}
                  options={THEME_MODES.map(({ mode, icon: Icon }) => ({
                    value: mode,
                    label: (
                      <span className="flex items-center gap-2">
                        <Icon className="size-4" aria-hidden="true" />
                        {intl.formatMessage({ id: `settings.themeMode.${mode}` })}
                      </span>
                    ),
                  }))}
                  onValueChange={(value) => {
                    const nextMode = value as Theme;
                    setTheme(nextMode);
                    appearanceCtx?.updateAppearance({
                      colorMode:
                        nextMode === "zai-dark"
                          ? "dark"
                          : nextMode === "zai-light"
                            ? "light"
                            : "system",
                    });
                  }}
                />
              }
            />
            <SettingsRow
              label="主题选择"
              controlLayout="wide"
              control={
                <AppearanceSelect
                  label="主题选择"
                  value={selectedThemeId}
                  options={uiThemes.map((item) => ({
                    value: item.id,
                    label: item.name + SOURCE_SUFFIX[item.source ?? "builtin"],
                  }))}
                  onValueChange={(value) => {
                    const target = uiThemes.find((item) => item.id === value);
                    // 菜单关闭时优先恢复焦点。
                    if (target) startTransition(() => applyThemeChoice(target));
                  }}
                />
              }
            />
            <SettingsRow
              label="主题管理"
              control={
                <Button
                  type="button"
                  variant={glass ? "default" : "ghost"}
                  size="lg"
                  onClick={() => setManagerOpen(true)}
                  className="w-24 shrink-0 bg-black text-white hover:bg-black/85 hover:text-white"
                >
                  管理主题
                </Button>
              }
            />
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
          </CardContent>
        </Card>
      </div>

      <ThemeManagerDialog
        open={managerOpen}
        onOpenChange={setManagerOpen}
        themes={uiThemes}
        activeThemeId={selectedThemeId}
        onSelectTheme={applyThemeChoice}
        onDuplicateTheme={handleDuplicateTheme}
        onImportThemes={handleImportThemes}
        onDeleteTheme={handleDeleteTheme}
        onCreateTask={onCreateTask}
      />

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
