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
import { CheckIcon, ChevronDownIcon, ChevronRightIcon } from "lucide-react";
import { useEffect, useState } from "react";
import {
  applyCurrentUiTheme,
  getActiveUiThemeId,
  listUiThemes,
  readUiFontPreferences,
  setActiveUiThemeId,
  setUiFontPreferences,
  subscribeUiThemes,
  type UiThemeDefinition,
} from "./lib/uiThemes";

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
      <span className="pointer-events-none absolute inset-y-0 right-2 flex items-center text-ui-lg text-foreground-subtle">
        px
      </span>
    </div>
  );
}

function getCheckForeground(hex: string): string {
  const clean = hex.trim().replace(/^#/, "");
  const full =
    clean.length === 3
      ? clean
          .split("")
          .map((c) => `${c}${c}`)
          .join("")
      : clean;
  if (!/^[0-9a-f]{6}$/i.test(full)) return "#ffffff";
  const r = Number.parseInt(full.slice(0, 2), 16);
  const g = Number.parseInt(full.slice(2, 4), 16);
  const b = Number.parseInt(full.slice(4, 6), 16);
  const luma = 0.299 * r + 0.587 * g + 0.114 * b;
  return luma > 160 ? "#0d0d0d" : "#ffffff";
}

function UiThemeCard({
  themeDef,
  colorScheme,
  active,
  onSelect,
}: {
  themeDef: UiThemeDefinition;
  colorScheme: "light" | "dark";
  active: boolean;
  onSelect: () => void;
}) {
  const [bg, sidebar, card, accent] = themeDef.swatches[colorScheme];
  const checkFg = getCheckForeground(accent);
  return (
    <button
      type="button"
      data-testid={`ui-theme-card-${themeDef.id}`}
      aria-pressed={active}
      onClick={onSelect}
      className={`group flex flex-col gap-2.5 rounded-xl border p-2.5 text-left transition-colors ${
        active
          ? "border-primary bg-selected/60"
          : "border-border bg-surface/40 hover:border-border-hover hover:bg-hover"
      }`}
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
        <span className="truncate text-ui-sm font-medium text-foreground">
          {themeDef.name}
        </span>
        {themeDef.source === "plugin" ? (
          <span className="shrink-0 rounded bg-secondary px-1.5 py-0.5 text-ui-xs text-foreground-subtle">
            插件
          </span>
        ) : null}
      </div>
    </button>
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
      className="w-64 min-w-0 text-ui-sm"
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
  const [showMoreFonts, setShowMoreFonts] = useState(false);

  useEffect(() => {
    const syncState = () => {
      setUiThemes(listUiThemes());
      setActiveUiThemeIdState(getActiveUiThemeId());
      setFontPrefs(readUiFontPreferences());
    };
    const onStorage = (event: StorageEvent) => {
      if (
        event.key === null ||
        event.key === "kenfutwork-ui-theme" ||
        event.key === "kenfutwork-ui-fonts"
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
              control={
                <div className="grid w-full max-w-[300px] grid-cols-3 gap-2">
                  {THEME_MODES.map(({ mode, icon: Icon }) => {
                    const selected = normalizedTheme === mode;
                    return (
                      <button
                        key={mode}
                        type="button"
                        aria-pressed={selected}
                        onClick={() => setTheme(mode)}
                        className={`flex flex-col items-center justify-center gap-1.5 rounded-xl border px-2.5 py-2.5 text-ui-sm font-medium transition-colors ${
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
            <div className="border-t border-border px-5 py-4">
              <div className="mb-3 flex items-center justify-between gap-3">
                <span className="text-ui-base font-medium text-foreground">
                  界面皮肤
                </span>
                <span className="text-ui-xs text-foreground-subtle">
                  支持插件扩展主题
                </span>
              </div>
              <div
                data-testid="ui-theme-grid"
                className="grid grid-cols-2 gap-3 sm:grid-cols-4"
              >
                {uiThemes.map((item) => (
                  <UiThemeCard
                    key={item.id}
                    themeDef={item}
                    colorScheme={activePreviewMode}
                    active={activeUiThemeId === item.id}
                    onSelect={() => {
                      setActiveUiThemeId(item.id);
                      setActiveUiThemeIdState(item.id);
                    }}
                  />
                ))}
              </div>
            </div>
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
            <div className="border-t border-border px-5 py-3">
              <button
                type="button"
                aria-expanded={showMoreFonts}
                onClick={() => setShowMoreFonts((prev) => !prev)}
                className="inline-flex items-center gap-1.5 text-ui-sm font-medium text-foreground-subtle transition-colors hover:text-foreground"
              >
                {showMoreFonts ? (
                  <ChevronDownIcon className="size-3.5" aria-hidden="true" />
                ) : (
                  <ChevronRightIcon className="size-3.5" aria-hidden="true" />
                )}
                更多字体设置
              </button>
            </div>
            {showMoreFonts ? (
              <>
                <SettingsRow
                  label="正文字体"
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
