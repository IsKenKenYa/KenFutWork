"use client";

export interface UiThemeSwatches {
  /** [background, sidebar, card, accent] 四色缩略预览。 */
  light: readonly [string, string, string, string];
  dark: readonly [string, string, string, string];
}

export interface UiThemeDefinition {
  id: string;
  name: string;
  tagline: string;
  swatches: UiThemeSwatches;
  /** 插件主题提供的明暗 CSS 变量覆盖（键必须以 `--` 开头）。 */
  tokens?: {
    light?: Record<string, string>;
    dark?: Record<string, string>;
  };
  source?: "builtin" | "plugin";
}

export interface UiFontPreferences {
  textFontFamily: string;
  codeFontFamily: string;
}

export const UI_THEME_STORAGE_KEY = "kenfutwork-ui-theme";
export const UI_FONT_STORAGE_KEY = "kenfutwork-ui-fonts";
export const DEFAULT_UI_THEME_ID = "zcode";
export const UI_THEME_CHANGE_EVENT = "kenfutwork:ui-theme-change";

const THEME_ID_PATTERN = /^[a-z0-9][a-z0-9-]{0,47}$/;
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

/** 内置视觉皮肤（默认 zcode 保持零覆盖，与主干原视觉完全一致）。 */
export const BUILTIN_UI_THEMES: readonly UiThemeDefinition[] = Object.freeze([
  {
    id: "zcode",
    name: "ZCode 经典",
    tagline: "默认黑白中性工作台",
    swatches: {
      light: ["#f8f8f8", "#f0f0f0", "#ffffff", "#0d0d0d"],
      dark: ["#161616", "#161616", "#2b2b2b", "#ffffff"],
    },
    source: "builtin",
  },
  {
    id: "deepseek-harness",
    name: "DeepSeek 蓝灰",
    tagline: "冷感蓝灰与发丝描边",
    swatches: {
      light: ["#ffffff", "#f5f6f7", "#ffffff", "#4176e6"],
      dark: ["#151517", "#1b1b1c", "#232324", "#7aaaff"],
    },
    source: "builtin",
  },
  {
    id: "warm-paper",
    name: "暖纸工坊",
    tagline: "柔和暖石与琥珀强调",
    swatches: {
      light: ["#f7f4ee", "#eee9df", "#fcfbf8", "#b45309"],
      dark: ["#171513", "#1d1a17", "#27231f", "#f59e0b"],
    },
    source: "builtin",
  },
  {
    id: "nordic-slate",
    name: "极光石板",
    tagline: "清爽石板蓝研发界面",
    swatches: {
      light: ["#f4f6fa", "#e9eef5", "#ffffff", "#2563eb"],
      dark: ["#10151e", "#151c28", "#1c2434", "#60a5fa"],
    },
    source: "builtin",
  },
]);

const BUILTIN_IDS = new Set(BUILTIN_UI_THEMES.map((item) => item.id));
const pluginThemes = new Map<string, UiThemeDefinition>();
const listeners = new Set<() => void>();
let appliedPluginTokenKeys: string[] = [];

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

export function listUiThemes(): UiThemeDefinition[] {
  return [...BUILTIN_UI_THEMES, ...pluginThemes.values()];
}

export function getUiTheme(id: string): UiThemeDefinition | undefined {
  return (
    BUILTIN_UI_THEMES.find((item) => item.id === id) ?? pluginThemes.get(id)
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
  const normalized: UiThemeDefinition = {
    id: definition.id,
    name: definition.name.trim() || definition.id,
    tagline: definition.tagline.trim() || "插件主题",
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
  for (const prevKey of appliedPluginTokenKeys) {
    root.style.removeProperty(prevKey);
  }
  appliedPluginTokenKeys = [];

  const resolved = getUiTheme(themeId);
  if (!resolved || resolved.id === DEFAULT_UI_THEME_ID) {
    root.removeAttribute("data-ui-theme");
  } else {
    root.setAttribute("data-ui-theme", resolved.id);
    const overrides = resolved.tokens?.[colorScheme];
    if (overrides) {
      for (const [key, value] of Object.entries(overrides)) {
        root.style.setProperty(key, value);
        appliedPluginTokenKeys.push(key);
      }
    }
  }
  applyUiFonts(readUiFontPreferences());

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

export function applyCurrentUiTheme(colorScheme?: "light" | "dark"): void {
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
    };
  }
}
