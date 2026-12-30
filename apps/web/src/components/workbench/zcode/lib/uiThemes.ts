"use client";

import {
  type AppearanceCustomTheme,
  appearanceCustomThemeSchema,
  appearanceThemeSurfaceSchema,
  appearanceThemeZonesSchema,
  type StylePackId,
  stylePackIdSchema,
} from "@kenfutwork/shared";
import {
  getBuiltinStylePack,
  inheritsThemeColors,
  validateComponentChoices,
  WORKBENCH_THEMES,
} from "@kenfutwork/ui";

export interface UiThemeSwatches {
  /** [background, sidebar, card, accent] 四色缩略预览。 */
  light: readonly [string, string, string, string];
  dark: readonly [string, string, string, string];
}

export type UiRadiusScale = "compact" | "default" | "soft";
export type UiDensity = "compact" | "default" | "spacious";

export interface UiLayoutPreferences {
  radius: UiRadiusScale;
  density: UiDensity;
}

export type UiThemeDefinition = Omit<
  AppearanceCustomTheme,
  "schemaVersion" | "basePack" | "swatches"
> & {
  basePack?: StylePackId;
  swatches: UiThemeSwatches;
  source?: "builtin" | "plugin" | "custom";
};

export type CustomThemeInput = Omit<UiThemeDefinition, "id" | "tagline" | "source"> & {
  id?: string;
  tagline?: string;
};

export interface UiFontPreferences {
  textFontFamily: string;
  codeFontFamily: string;
}

export const UI_THEME_STORAGE_KEY = "kenfutwork-ui-theme";
export const UI_CUSTOM_THEMES_STORAGE_KEY = "kenfutwork-ui-custom-themes";
export const UI_FONT_STORAGE_KEY = "kenfutwork-ui-fonts";
export const UI_LAYOUT_STORAGE_KEY = "kenfutwork-ui-layout";
export const DEFAULT_UI_THEME_ID = "zcode";
export const UI_THEME_CHANGE_EVENT = "kenfutwork:ui-theme-change";

const THEME_ID_PATTERN = /^[a-z0-9][a-z0-9-]{0,47}$/;
const HEX_COLOR_PATTERN = /^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i;
const UNSAFE_CSS_VALUE_PATTERN = /[;{}]|url\s*\(|expression\s*\(/i;

const GENERIC_FAMILIES = new Set([
  "serif",
  "sans-serif",
  "monospace",
  "cursive",
  "fantasy",
  "system-ui",
  "ui-serif",
  "ui-sans-serif",
  "ui-monospace",
  "ui-rounded",
  "emoji",
  "math",
  "fangsong",
  "-apple-system",
  "blinkmacsystemfont",
]);

/** 内置视觉皮肤由公共组件主题登记表提供，页面只消费统一主题定义。 */
export const BUILTIN_UI_THEMES: readonly UiThemeDefinition[] = Object.freeze(
  WORKBENCH_THEMES.map((theme) => ({
    ...theme,
    source: "builtin" as const,
  })),
);

const BUILTIN_IDS = new Set(BUILTIN_UI_THEMES.map((item) => item.id));
const pluginThemes = new Map<string, UiThemeDefinition>();
const listeners = new Set<() => void>();
let appliedDynamicTokenKeys: string[] = [];

function emitChange(): void {
  for (const listener of listeners) {
    listener();
  }
  if (typeof window !== "undefined") {
    window.dispatchEvent(
      new CustomEvent(UI_THEME_CHANGE_EVENT, {
        detail: { themeId: getActiveUiThemeId() },
      }),
    );
  }
}

export function normalizeHexColor(value: string, fallback: string): string {
  const trimmed = value.trim();
  if (!HEX_COLOR_PATTERN.test(trimmed)) return fallback;
  if (trimmed.length === 4) {
    const [, r, g, b] = trimmed;
    return `#${r}${r}${g}${g}${b}${b}`.toLowerCase();
  }
  return trimmed.toLowerCase();
}

export function computeContrastInk(hex: string): string {
  const full = normalizeHexColor(hex, "#000000").slice(1);
  const r = Number.parseInt(full.slice(0, 2), 16);
  const g = Number.parseInt(full.slice(2, 4), 16);
  const b = Number.parseInt(full.slice(4, 6), 16);
  const luma = 0.299 * r + 0.587 * g + 0.114 * b;
  return luma > 160 ? "#0d0d0d" : "#ffffff";
}

function hexToRgba(hex: string, alpha: number): string {
  const full = normalizeHexColor(hex, "#3b82f6").slice(1);
  const r = Number.parseInt(full.slice(0, 2), 16);
  const g = Number.parseInt(full.slice(2, 4), 16);
  const b = Number.parseInt(full.slice(4, 6), 16);
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

/** 从四色缩略色板派生整套可用 CSS 语义变量，保证对比度与界面一致性。 */
export function buildTokensFromSwatches(
  swatch: readonly [string, string, string, string],
  mode: "light" | "dark",
): Record<string, string> {
  const bg = normalizeHexColor(
    swatch[0],
    mode === "dark" ? "#161618" : "#f8f8f9",
  );
  const sidebar = normalizeHexColor(
    swatch[1],
    mode === "dark" ? "#1c1c1f" : "#f0f1f3",
  );
  const card = normalizeHexColor(
    swatch[2],
    mode === "dark" ? "#242428" : "#ffffff",
  );
  const accent = normalizeHexColor(
    swatch[3],
    mode === "dark" ? "#60a5fa" : "#2563eb",
  );
  const primaryFg = computeContrastInk(accent);
  const fg = mode === "dark" ? "#eef1f6" : "#181a1f";
  const fgSubtle = mode === "dark" ? "#a6adb8" : "#5e6570";
  const fgSubtlest = mode === "dark" ? "#6d7480" : "#8f96a2";
  const border =
    mode === "dark" ? "rgba(255, 255, 255, 0.1)" : "rgba(15, 20, 30, 0.1)";
  const surface =
    mode === "dark" ? "rgba(255, 255, 255, 0.055)" : "rgba(15, 20, 30, 0.04)";
  const hover =
    mode === "dark" ? "rgba(255, 255, 255, 0.08)" : "rgba(15, 20, 30, 0.055)";
  const secondary = mode === "dark" ? "#31333a" : "#e6e8ec";

  return {
    "--background": bg,
    "--color-background": bg,
    "--color-background-win-alt": sidebar,
    "--sidebar": sidebar,
    "--color-sidebar": sidebar,
    "--sidebar-foreground": fg,
    "--sidebar-border": border,
    "--sidebar-ring": accent,
    "--color-header": card,
    "--color-panel": sidebar,
    "--card": card,
    "--color-card": card,
    "--card-foreground": fg,
    "--popover": card,
    "--color-popover": card,
    "--color-popover-header": sidebar,
    "--input": mode === "dark" ? sidebar : card,
    "--color-input": mode === "dark" ? sidebar : card,
    "--color-surface": surface,
    "--color-surface-hover": hover,
    "--muted": sidebar,
    "--muted-foreground": fgSubtle,
    "--ring": accent,
    "--border": border,
    "--color-border": border,
    "--color-border-hover": hexToRgba(accent, mode === "dark" ? 0.42 : 0.34),
    "--color-hover": hover,
    "--color-selected": hexToRgba(accent, mode === "dark" ? 0.18 : 0.11),
    "--accent": hexToRgba(accent, mode === "dark" ? 0.2 : 0.12),
    "--color-accent": hexToRgba(accent, mode === "dark" ? 0.2 : 0.12),
    "--accent-foreground": fg,
    "--primary": accent,
    "--color-primary": accent,
    "--primary-foreground": primaryFg,
    "--color-primary-foreground": primaryFg,
    "--brand": accent,
    "--color-brand": accent,
    "--secondary": secondary,
    "--secondary-foreground": fg,
    "--color-secondary": secondary,
    "--foreground": fg,
    "--color-foreground": fg,
    "--color-foreground-subtle": fgSubtle,
    "--color-foreground-subtlest": fgSubtlest,
    "--color-tab": sidebar,
    "--color-tab-active": card,
    "--color-menu": card,
    "--color-menu-hover": hover,
    "--color-tag": secondary,
  };
}

export function normalizeFontFamily(value: string): string {
  return value
    .split(",")
    .map((name) =>
      Array.from(name)
        .filter((ch) => {
          const code = ch.charCodeAt(0);
          return code >= 0x20 && code !== 0x7f;
        })
        .join("")
        .replace(/["'\\<>;{}]/gu, "")
        .replace(/\s+/gu, " ")
        .trim(),
    )
    .filter((name) => name !== "")
    .map((name) =>
      GENERIC_FAMILIES.has(name.toLowerCase()) ? name : `"${name}"`,
    )
    .join(", ");
}

function sanitizeTokenMap(
  tokens: Record<string, string>,
): Record<string, string> {
  const clean: Record<string, string> = {};
  for (const [key, rawValue] of Object.entries(tokens)) {
    if (!key.startsWith("--") || !/^--[a-zA-Z0-9-]+$/.test(key)) {
      throw new Error(`无效的主题 CSS 变量名：${key}`);
    }
    const value = rawValue.trim();
    if (!value || UNSAFE_CSS_VALUE_PATTERN.test(value)) {
      throw new Error(`无效的主题 CSS 变量值：${key}`);
    }
    clean[key] = value;
  }
  return clean;
}

function sanitizeSwatches(
  swatches: UiThemeSwatches | undefined,
): UiThemeSwatches {
  const light = swatches?.light;
  const dark = swatches?.dark;
  return {
    light: [
      normalizeHexColor(light?.[0] ?? "#f8f8f9", "#f8f8f9"),
      normalizeHexColor(light?.[1] ?? "#f0f1f3", "#f0f1f3"),
      normalizeHexColor(light?.[2] ?? "#ffffff", "#ffffff"),
      normalizeHexColor(light?.[3] ?? "#2563eb", "#2563eb"),
    ],
    dark: [
      normalizeHexColor(dark?.[0] ?? "#161618", "#161618"),
      normalizeHexColor(dark?.[1] ?? "#1c1c1f", "#1c1c1f"),
      normalizeHexColor(dark?.[2] ?? "#242428", "#242428"),
      normalizeHexColor(dark?.[3] ?? "#60a5fa", "#60a5fa"),
    ],
  };
}

function resolveThemeTokens(
  input: Pick<CustomThemeInput, "tokens" | "basePack">,
  swatches: UiThemeSwatches,
) {
  const colors = (scheme: "light" | "dark") => {
    const overrides = input.tokens?.[scheme];
    if (overrides) return sanitizeTokenMap(overrides);
    if (inheritsThemeColors(input.basePack ?? "zcode-classic", swatches, scheme)) return {};
    return buildTokensFromSwatches(swatches[scheme], scheme);
  };
  return { light: colors("light"), dark: colors("dark") };
}

export function readCustomUiThemes(): UiThemeDefinition[] {
  if (typeof window === "undefined") return [];
  try {
    const raw = window.localStorage.getItem(UI_CUSTOM_THEMES_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    const result: UiThemeDefinition[] = [];
    for (const item of parsed) {
      if (!item || typeof item !== "object") continue;
      const candidate = item as Partial<UiThemeDefinition>;
      if (
        typeof candidate.id !== "string" ||
        !THEME_ID_PATTERN.test(candidate.id) ||
        BUILTIN_IDS.has(candidate.id)
      ) {
        continue;
      }
      const swatches = sanitizeSwatches(candidate.swatches);
      try {
        const components = validateComponentChoices(candidate.components);
        const parsedBasePack = stylePackIdSchema.safeParse(candidate.basePack);
        const parsedSurface = appearanceThemeSurfaceSchema.safeParse(
          candidate.surface,
        );
        const parsedZones = candidate.zones
          ? appearanceThemeZonesSchema.safeParse(candidate.zones)
          : null;
        result.push({
          id: candidate.id,
          name:
            typeof candidate.name === "string" && candidate.name.trim()
              ? candidate.name.trim().slice(0, 32)
              : candidate.id,
          tagline:
            typeof candidate.tagline === "string" && candidate.tagline.trim()
              ? candidate.tagline.trim().slice(0, 48)
              : "自定义皮肤",
          ...(parsedBasePack.success ? { basePack: parsedBasePack.data } : {}),
          ...(components ? { components } : {}),
          ...(parsedSurface.success ? { surface: parsedSurface.data } : {}),
          ...(parsedZones?.success ? { zones: parsedZones.data } : {}),
          ...(typeof candidate.author === "string" && candidate.author.trim()
            ? { author: candidate.author.trim().slice(0, 48) }
            : {}),
          ...(typeof candidate.version === "string" && candidate.version.trim()
            ? { version: candidate.version.trim().slice(0, 24) }
            : {}),
          swatches,
          tokens: resolveThemeTokens(candidate, swatches),
          source: "custom",
        });
      } catch {
        // 跳过损坏或非法变量的条目。
      }
    }
    return result;
  } catch {
    return [];
  }
}

function writeCustomUiThemes(themes: readonly UiThemeDefinition[]): void {
  if (typeof window === "undefined") return;
  try {
    if (themes.length === 0) {
      window.localStorage.removeItem(UI_CUSTOM_THEMES_STORAGE_KEY);
    } else {
      window.localStorage.setItem(
        UI_CUSTOM_THEMES_STORAGE_KEY,
        JSON.stringify(themes),
      );
    }
  } catch {
    // 忽略受限存储环境异常。
  }
}

export function saveCustomUiTheme(
  input: CustomThemeInput,
  options?: { activate?: boolean },
): UiThemeDefinition {
  const name = input.name.trim().slice(0, 32);
  if (!name) {
    throw new Error("请填写主题名称");
  }
  const id = input.id?.trim() || `custom-${Date.now().toString(36)}`;
  if (!THEME_ID_PATTERN.test(id)) {
    throw new Error(`主题 ID 格式无效：${id}`);
  }
  if (BUILTIN_IDS.has(id)) {
    throw new Error(`禁止覆盖内置主题：${id}`);
  }
  const swatches = sanitizeSwatches(input.swatches);
  const tokens = resolveThemeTokens(input, swatches);
  const basePack = input.basePack
    ? stylePackIdSchema.parse(input.basePack)
    : undefined;
  const surface = input.surface
    ? appearanceThemeSurfaceSchema.parse(input.surface)
    : undefined;
  const zones = input.zones
    ? appearanceThemeZonesSchema.parse(input.zones)
    : undefined;
  const components = validateComponentChoices(input.components);
  const nextItem: UiThemeDefinition = {
    id,
    name,
    tagline: input.tagline?.trim().slice(0, 48) || "自定义皮肤",
    ...(basePack ? { basePack } : {}),
    ...(components ? { components } : {}),
    ...(surface ? { surface } : {}),
    ...(zones ? { zones } : {}),
    ...(input.author?.trim()
      ? { author: input.author.trim().slice(0, 48) }
      : {}),
    ...(input.version?.trim()
      ? { version: input.version.trim().slice(0, 24) }
      : {}),
    swatches,
    tokens,
    source: "custom",
  };
  const existing = readCustomUiThemes().filter((item) => item.id !== id);
  writeCustomUiThemes([...existing, nextItem]);
  if (options?.activate === false) {
    emitChange();
  } else {
    setActiveUiThemeId(nextItem.id);
  }
  return nextItem;
}

export function deleteCustomUiTheme(id: string): void {
  const existing = readCustomUiThemes();
  const remaining = existing.filter((item) => item.id !== id);
  if (remaining.length === existing.length) return;
  const wasActive =
    getActiveUiThemeId() === id ||
    (typeof document !== "undefined" &&
      document.documentElement.getAttribute("data-ui-theme") === id);
  writeCustomUiThemes(remaining);
  if (wasActive) {
    setActiveUiThemeId(DEFAULT_UI_THEME_ID);
  } else {
    emitChange();
  }
}

export function exportUiThemeJson(id: string): string {
  const theme = getUiTheme(id);
  if (!theme) {
    throw new Error(`未找到主题：${id}`);
  }
  return serializeThemePackJson(theme);
}

/** JSON 与 ZIP 共用同一份主题内容，内置主题导出为可编辑的副本。 */
export function serializeThemePackJson(theme: UiThemeDefinition): string {
  return JSON.stringify(
    {
      schemaVersion: 1,
      id: theme.source === "builtin" ? `${theme.id}-copy` : theme.id,
      name: theme.source === "builtin" ? `${theme.name} 副本` : theme.name,
      tagline: theme.tagline,
      ...(theme.basePack ? { basePack: theme.basePack } : {}),
      ...(theme.components ? { components: theme.components } : {}),
      ...(theme.surface ? { surface: theme.surface } : {}),
      ...(theme.author ? { author: theme.author } : {}),
      ...(theme.version ? { version: theme.version } : {}),
      swatches: theme.swatches,
      ...(theme.tokens ? { tokens: theme.tokens } : {}),
      ...(theme.zones ? { zones: theme.zones } : {}),
    },
    null,
    2,
  );
}

/** 将工作台皮肤转换为标准主题包结构，供实例外观持久化与主题管理复用。 */
export function toAppearanceCustomTheme(
  theme: UiThemeDefinition,
): AppearanceCustomTheme {
  const components = validateComponentChoices(theme.components);
  return appearanceCustomThemeSchema.parse({
    schemaVersion: 1,
    id: theme.id,
    name: theme.name,
    tagline: theme.tagline,
    basePack: theme.basePack ?? "zcode-classic",
    ...(components ? { components } : {}),
    ...(theme.surface ? { surface: theme.surface } : {}),
    ...(theme.author ? { author: theme.author } : {}),
    ...(theme.version ? { version: theme.version } : {}),
    swatches: {
      light: [...theme.swatches.light],
      dark: [...theme.swatches.dark],
    },
    ...(theme.tokens ? { tokens: theme.tokens } : {}),
    ...(theme.zones ? { zones: theme.zones } : {}),
  });
}

/** 解析标准主题包 JSON（兼容缺省 id 的历史简写），保留全部公开字段。 */
export function parseUiThemePackJson(rawJson: string): AppearanceCustomTheme {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch {
    throw new Error("主题 JSON 格式无效，请检查内容后重试");
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("主题 JSON 必须为对象结构");
  }
  const data = parsed as Record<string, unknown>;
  const rawId =
    typeof data.id === "string" && THEME_ID_PATTERN.test(data.id.trim())
      ? data.id.trim()
      : `custom-${Date.now().toString(36)}`;
  const safeId = BUILTIN_IDS.has(rawId) ? `${rawId}-custom` : rawId;
  const rawName =
    typeof data.name === "string" && data.name.trim()
      ? data.name.trim().slice(0, 32)
      : safeId;
  const candidate = {
    ...data,
    schemaVersion: 1,
    id: safeId,
    name: rawName,
    basePack:
      typeof data.basePack === "string" && data.basePack.trim()
        ? data.basePack
        : "zcode-classic",
    swatches:
      data.swatches !== undefined ? data.swatches : sanitizeSwatches(undefined),
  };
  const pack = appearanceCustomThemeSchema.parse(candidate);
  const components = validateComponentChoices(pack.components);
  return components ? { ...pack, components } : pack;
}

export function importUiThemeJson(rawJson: string): UiThemeDefinition {
  const pack = parseUiThemePackJson(rawJson);
  return saveCustomUiTheme({
    id: pack.id,
    name: pack.name,
    tagline: pack.tagline,
    basePack: pack.basePack,
    ...(pack.components ? { components: pack.components } : {}),
    ...(pack.surface ? { surface: pack.surface } : {}),
    ...(pack.zones ? { zones: pack.zones } : {}),
    ...(pack.author ? { author: pack.author } : {}),
    ...(pack.version ? { version: pack.version } : {}),
    swatches: pack.swatches,
    ...(pack.tokens ? { tokens: pack.tokens } : {}),
  });
}

export function listUiThemes(): UiThemeDefinition[] {
  return [
    ...BUILTIN_UI_THEMES,
    ...readCustomUiThemes(),
    ...pluginThemes.values(),
  ];
}

export function getUiTheme(id: string): UiThemeDefinition | undefined {
  return (
    BUILTIN_UI_THEMES.find((item) => item.id === id) ??
    readCustomUiThemes().find((item) => item.id === id) ??
    pluginThemes.get(id)
  );
}

export function isRegisteredUiTheme(id: string | null): id is string {
  return typeof id === "string" && getUiTheme(id) !== undefined;
}

export function registerUiTheme(definition: UiThemeDefinition): () => void {
  if (!THEME_ID_PATTERN.test(definition.id)) {
    throw new Error(`主题 ID 格式无效：${definition.id}`);
  }
  if (BUILTIN_IDS.has(definition.id)) {
    throw new Error(`禁止覆盖内置主题：${definition.id}`);
  }
  const components = validateComponentChoices(definition.components);
  const normalized: UiThemeDefinition = {
    id: definition.id,
    name: definition.name.trim() || definition.id,
    tagline: definition.tagline.trim() || "插件主题",
    ...(definition.basePack ? { basePack: definition.basePack } : {}),
    ...(components ? { components } : {}),
    ...(definition.surface ? { surface: definition.surface } : {}),
    ...(definition.zones ? { zones: definition.zones } : {}),
    ...(definition.author ? { author: definition.author } : {}),
    ...(definition.version ? { version: definition.version } : {}),
    swatches: definition.swatches,
    tokens: {
      ...(definition.tokens?.light
        ? { light: sanitizeTokenMap(definition.tokens.light) }
        : {}),
      ...(definition.tokens?.dark
        ? { dark: sanitizeTokenMap(definition.tokens.dark) }
        : {}),
    },
    source: "plugin",
  };
  pluginThemes.set(normalized.id, normalized);
  if (getActiveUiThemeId() === normalized.id) {
    applyCurrentUiTheme();
  }
  emitChange();
  return () => unregisterUiTheme(normalized.id);
}

export function unregisterUiTheme(id: string): void {
  const wasActive =
    getActiveUiThemeId() === id ||
    (typeof document !== "undefined" &&
      document.documentElement.getAttribute("data-ui-theme") === id);
  if (!pluginThemes.delete(id)) return;
  if (wasActive) {
    // 卸载当前激活的插件主题时仅回到默认主题，不覆盖用户其它持久化偏好。
    applyUiTheme(DEFAULT_UI_THEME_ID, detectResolvedColorScheme());
  }
  emitChange();
}

export function subscribeUiThemes(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function getActiveUiThemeId(): string {
  if (typeof window === "undefined") return DEFAULT_UI_THEME_ID;
  try {
    const saved = window.localStorage.getItem(UI_THEME_STORAGE_KEY);
    return isRegisteredUiTheme(saved) ? saved : DEFAULT_UI_THEME_ID;
  } catch {
    return DEFAULT_UI_THEME_ID;
  }
}

export function readUiFontPreferences(): UiFontPreferences {
  if (typeof window === "undefined") {
    return { textFontFamily: "", codeFontFamily: "" };
  }
  try {
    const raw = window.localStorage.getItem(UI_FONT_STORAGE_KEY);
    if (!raw) return { textFontFamily: "", codeFontFamily: "" };
    const parsed = JSON.parse(raw) as Partial<UiFontPreferences>;
    return {
      textFontFamily:
        typeof parsed.textFontFamily === "string"
          ? normalizeFontFamily(parsed.textFontFamily)
          : "",
      codeFontFamily:
        typeof parsed.codeFontFamily === "string"
          ? normalizeFontFamily(parsed.codeFontFamily)
          : "",
    };
  } catch {
    return { textFontFamily: "", codeFontFamily: "" };
  }
}

export function readUiLayoutPreferences(): UiLayoutPreferences {
  if (typeof window === "undefined") {
    return { radius: "default", density: "default" };
  }
  try {
    const raw = window.localStorage.getItem(UI_LAYOUT_STORAGE_KEY);
    if (!raw) return { radius: "default", density: "default" };
    const parsed = JSON.parse(raw) as Partial<UiLayoutPreferences>;
    const radius: UiRadiusScale =
      parsed.radius === "compact" || parsed.radius === "soft"
        ? parsed.radius
        : "default";
    const density: UiDensity =
      parsed.density === "compact" || parsed.density === "spacious"
        ? parsed.density
        : "default";
    return { radius, density };
  } catch {
    return { radius: "default", density: "default" };
  }
}

function detectResolvedColorScheme(): "light" | "dark" {
  if (typeof document === "undefined") return "dark";
  return document.documentElement.classList.contains("dark") ? "dark" : "light";
}

export function applyUiFonts(fonts: UiFontPreferences): void {
  if (typeof document === "undefined") return;
  const root = document.documentElement;
  const text = normalizeFontFamily(fonts.textFontFamily);
  const code = normalizeFontFamily(fonts.codeFontFamily);
  if (text) {
    root.style.setProperty("--kenfutwork-font-sans", text);
  } else {
    root.style.removeProperty("--kenfutwork-font-sans");
  }
  if (code) {
    root.style.setProperty("--kenfutwork-font-mono", code);
  } else {
    root.style.removeProperty("--kenfutwork-font-mono");
  }
}

export function applyUiLayout(layout: UiLayoutPreferences): void {
  if (typeof document === "undefined") return;
  const root = document.documentElement;
  if (layout.radius === "default") {
    root.removeAttribute("data-ui-radius");
  } else {
    root.setAttribute("data-ui-radius", layout.radius);
  }
  if (layout.density === "default") {
    root.removeAttribute("data-ui-density");
  } else {
    root.setAttribute("data-ui-density", layout.density);
  }
}

export function setUiLayoutPreferences(
  patch: Partial<UiLayoutPreferences>,
): UiLayoutPreferences {
  const current = readUiLayoutPreferences();
  const next: UiLayoutPreferences = {
    radius: patch.radius ?? current.radius,
    density: patch.density ?? current.density,
  };
  if (typeof window !== "undefined") {
    try {
      if (next.radius === "default" && next.density === "default") {
        window.localStorage.removeItem(UI_LAYOUT_STORAGE_KEY);
      } else {
        window.localStorage.setItem(
          UI_LAYOUT_STORAGE_KEY,
          JSON.stringify(next),
        );
      }
    } catch {
      // 忽略受限存储环境异常。
    }
  }
  applyUiLayout(next);
  emitChange();
  return next;
}

export function setUiFontPreferences(
  patch: Partial<UiFontPreferences>,
): UiFontPreferences {
  const current = readUiFontPreferences();
  const next: UiFontPreferences = {
    textFontFamily:
      patch.textFontFamily !== undefined
        ? normalizeFontFamily(patch.textFontFamily)
        : current.textFontFamily,
    codeFontFamily:
      patch.codeFontFamily !== undefined
        ? normalizeFontFamily(patch.codeFontFamily)
        : current.codeFontFamily,
  };
  if (typeof window !== "undefined") {
    try {
      if (!next.textFontFamily && !next.codeFontFamily) {
        window.localStorage.removeItem(UI_FONT_STORAGE_KEY);
      } else {
        window.localStorage.setItem(UI_FONT_STORAGE_KEY, JSON.stringify(next));
      }
    } catch {
      // 忽略受限存储环境异常。
    }
  }
  applyUiFonts(next);
  emitChange();
  return next;
}

export function applyUiTheme(
  themeId: string,
  colorScheme: "light" | "dark",
): void {
  if (typeof document === "undefined") return;
  const root = document.documentElement;
  // 清除首屏内联引导脚本写入的静态背景色，交由当前明暗与皮肤 CSS token 接管。
  root.style.removeProperty("background-color");
  for (const prevKey of appliedDynamicTokenKeys) {
    root.style.removeProperty(prevKey);
  }
  appliedDynamicTokenKeys = [];

  const resolved = getUiTheme(themeId);
  const engineOwnsSurface = root.hasAttribute("data-kf-pack");
  if (!resolved || resolved.id === DEFAULT_UI_THEME_ID) {
    root.removeAttribute("data-ui-theme");
    if (!engineOwnsSurface) root.setAttribute("data-kf-surface", "solid");
  } else {
    root.setAttribute("data-ui-theme", resolved.id);
    const surface =
      resolved.surface ??
      (resolved.basePack
        ? getBuiltinStylePack(resolved.basePack)?.surface
        : undefined) ??
      (resolved.id === "liquid-glass" ? "liquid" : "solid");
    if (!engineOwnsSurface || resolved.surface) {
      root.setAttribute("data-kf-surface", surface);
    }
    const overrides = resolved.tokens?.[colorScheme];
    if (overrides) {
      for (const [key, value] of Object.entries(overrides)) {
        root.style.setProperty(key, value);
        appliedDynamicTokenKeys.push(key);
      }
    }
  }
  applyUiFonts(readUiFontPreferences());
  applyUiLayout(readUiLayoutPreferences());

  const meta = document.querySelector<HTMLMetaElement>(
    'meta[name="theme-color"]',
  );
  if (meta) {
    const computedBg = getComputedStyle(root)
      .getPropertyValue("--color-background")
      .trim();
    if (computedBg) {
      meta.content = computedBg;
    }
  }
}

function hasStoredLegacyKey(key: string): boolean {
  if (typeof window === "undefined") return false;
  try {
    return window.localStorage.getItem(key) !== null;
  } catch {
    return false;
  }
}

export function applyCurrentUiTheme(colorScheme?: "light" | "dark"): void {
  // 本地没有显式保存旧皮肤时，交给 AppearanceProvider 管理当前主题，避免默认值覆盖服务端下发的主题。
  if (
    typeof window !== "undefined" &&
    typeof document !== "undefined" &&
    !hasStoredLegacyKey(UI_THEME_STORAGE_KEY) &&
    document.documentElement.hasAttribute("data-kf-pack")
  ) {
    if (hasStoredLegacyKey(UI_FONT_STORAGE_KEY)) {
      applyUiFonts(readUiFontPreferences());
    }
    if (hasStoredLegacyKey(UI_LAYOUT_STORAGE_KEY)) {
      applyUiLayout(readUiLayoutPreferences());
    }
    return;
  }
  applyUiTheme(
    getActiveUiThemeId(),
    colorScheme ?? detectResolvedColorScheme(),
  );
}

export function setActiveUiThemeId(id: string): void {
  const target = isRegisteredUiTheme(id) ? id : DEFAULT_UI_THEME_ID;
  if (typeof window !== "undefined") {
    try {
      if (target === DEFAULT_UI_THEME_ID) {
        window.localStorage.removeItem(UI_THEME_STORAGE_KEY);
      } else {
        window.localStorage.setItem(UI_THEME_STORAGE_KEY, target);
      }
    } catch {
      // 忽略受限存储环境异常。
    }
  }
  applyUiTheme(target, detectResolvedColorScheme());
  emitChange();
}

export interface UiThemeHostApi {
  register: typeof registerUiTheme;
  unregister: typeof unregisterUiTheme;
  list: typeof listUiThemes;
  getActive: typeof getActiveUiThemeId;
  setActive: typeof setActiveUiThemeId;
  saveCustom: typeof saveCustomUiTheme;
  deleteCustom: typeof deleteCustomUiTheme;
  exportJson: typeof exportUiThemeJson;
  importJson: typeof importUiThemeJson;
}

declare global {
  interface Window {
    __KENFUTWORK_UI_THEMES__?: UiThemeHostApi;
  }
}

/** 暴露只读与插件注册桥接，供 UI 插件在不改动核心代码的情况下注册皮肤。 */
export function ensureUiThemeHostBridge(): void {
  if (typeof window === "undefined") return;
  if (!window.__KENFUTWORK_UI_THEMES__) {
    window.__KENFUTWORK_UI_THEMES__ = {
      register: registerUiTheme,
      unregister: unregisterUiTheme,
      list: listUiThemes,
      getActive: getActiveUiThemeId,
      setActive: setActiveUiThemeId,
      saveCustom: saveCustomUiTheme,
      deleteCustom: deleteCustomUiTheme,
      exportJson: exportUiThemeJson,
      importJson: importUiThemeJson,
    };
  }
}
