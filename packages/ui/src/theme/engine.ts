import {
  APPEARANCE_FONT_SIZE_LIMITS,
  type AppearanceCustomTheme,
  type AppearanceSettings,
  type AppearanceThemeSurface,
  appearanceCustomThemeSchema,
  DEFAULT_APPEARANCE_SETTINGS,
  DEFAULT_STYLE_PACK_ID,
  mergeAppearanceSettings,
  normalizeAppearanceHexColor,
  parseAppearanceSettings,
} from "@kenfutwork/shared";
import {
  COMPONENT_THEMES,
  componentThemePreset,
  inheritsThemeColors,
  validateComponentChoices,
} from "./component-themes.js";
import { pickReadableInk } from "./contrast.js";
import {
  type BUILTIN_STYLE_PACKS,
  buildTokensFromSwatches,
  getBuiltinStylePack,
  type ResolvedColorScheme,
  resolveBuiltinStylePack,
} from "./style-packs.js";

export const APPEARANCE_STORAGE_KEY = "kenfutwork-appearance";
export const APPEARANCE_CHANGE_EVENT = "kenfutwork:appearance-change";

export interface PluginThemeDefinition extends AppearanceCustomTheme {
  source: "plugin";
}

const pluginThemes = new Map<string, PluginThemeDefinition>();
const pluginListeners = new Set<() => void>();
// 组件包可以复用现有配色，主题选择和重开仍按组件包自己的 ID 解析。
const componentPalettes = COMPONENT_THEMES.filter(
  (pack) => !getBuiltinStylePack(pack.id),
).map((pack) => appearanceCustomThemeSchema.parse(componentThemePreset(pack)));
let appliedDynamicKeys: string[] = [];
let lastAppliedFontSize: string | null = null;

const GENERIC_FONT_FAMILIES = new Set([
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

/** 清理字体名中的控制字符与 CSS 注入字符。 */
export function sanitizeFontFamily(value: string): string {
  return value
    .split(",")
    .map((segment) =>
      Array.from(segment)
        .filter((ch) => {
          const code = ch.charCodeAt(0);
          return code >= 0x20 && code !== 0x7f;
        })
        .join("")
        .replace(/["'\\<>;{}]/gu, "")
        .replace(/\s+/gu, " ")
        .trim(),
    )
    .filter((segment) => segment !== "")
    .map((segment) =>
      GENERIC_FONT_FAMILIES.has(segment.toLowerCase())
        ? segment
        : `"${segment}"`,
    )
    .join(", ");
}

export function resolveColorScheme(
  mode: AppearanceSettings["colorMode"],
  prefersDark: boolean,
): ResolvedColorScheme {
  if (mode === "dark") return "dark";
  if (mode === "light") return "light";
  return prefersDark ? "dark" : "light";
}

export function registerPluginTheme(
  input: Omit<PluginThemeDefinition, "source">,
): () => void {
  const parsed = appearanceCustomThemeSchema.parse(input);
  validateComponentChoices(parsed.components);
  const definition: PluginThemeDefinition = { ...parsed, source: "plugin" };
  pluginThemes.set(definition.id, definition);
  for (const listener of pluginListeners) listener();
  return () => {
    if (pluginThemes.get(definition.id) === definition)
      unregisterPluginTheme(definition.id);
  };
}

export function unregisterPluginTheme(id: string): boolean {
  if (!pluginThemes.delete(id)) return false;
  for (const listener of pluginListeners) listener();
  return true;
}

export function subscribePluginThemes(listener: () => void): () => void {
  pluginListeners.add(listener);
  return () => {
    pluginListeners.delete(listener);
  };
}

export function listPluginThemes(): PluginThemeDefinition[] {
  return [...pluginThemes.values()];
}

export function findThemeById(
  themeId: string,
  customThemes: readonly AppearanceCustomTheme[] = [],
):
  | { kind: "builtin"; pack: (typeof BUILTIN_STYLE_PACKS)[number] }
  | { kind: "custom"; theme: AppearanceCustomTheme }
  | { kind: "plugin"; theme: PluginThemeDefinition }
  | undefined {
  const builtin = getBuiltinStylePack(themeId);
  if (builtin) return { kind: "builtin", pack: builtin };
  const palette = componentPalettes.find((pack) => pack.id === themeId);
  if (palette) return { kind: "custom", theme: palette };
  const custom = customThemes.find((item) => item.id === themeId);
  if (custom) return { kind: "custom", theme: custom };
  const plugin = pluginThemes.get(themeId);
  if (plugin) return { kind: "plugin", theme: plugin };
  return undefined;
}

/** 返回登记表中的原对象，供 React 在插件安装、替换或卸载时识别当前主题。 */
export function resolveActiveTheme(
  settings: AppearanceSettings,
  scheme: ResolvedColorScheme,
) {
  const requested =
    scheme === "dark" ? settings.darkThemeId : settings.lightThemeId;
  const resolved = findThemeById(requested, settings.customThemes);
  if (resolved?.kind === "builtin") return resolved.pack;
  return resolved?.theme ?? resolveBuiltinStylePack(DEFAULT_STYLE_PACK_ID);
}

export function resolveActiveThemeId(
  settings: AppearanceSettings,
  scheme: ResolvedColorScheme,
): string {
  return resolveActiveTheme(settings, scheme).id;
}

/** 解析主题的语义表面材质：显式 surface 优先，未声明时继承基础风格包。 */
export function resolveThemeSurface(
  theme: Partial<Pick<AppearanceCustomTheme, "surface" | "basePack">>,
): AppearanceThemeSurface {
  if (theme.surface) return theme.surface;
  return theme.basePack
    ? resolveBuiltinStylePack(theme.basePack).surface
    : "solid";
}

/** 将五维外观设置单帧同步到目标根元素（默认 document.documentElement）。 */
export function applyAppearanceToDocument(
  settings: AppearanceSettings,
  scheme: ResolvedColorScheme,
  target?: HTMLElement,
  theme = resolveActiveTheme(settings, scheme),
): void {
  if (typeof document === "undefined" && !target) return;
  const root = target ?? document.documentElement;

  for (const key of appliedDynamicKeys) {
    root.style.removeProperty(key);
  }
  appliedDynamicKeys = [];
  root.style.removeProperty("background-color");

  const activeThemeId = theme.id;
  const basePackId = "basePack" in theme ? theme.basePack : theme.id;

  root.classList.toggle("dark", scheme === "dark");
  root.style.colorScheme = scheme;
  root.setAttribute("data-kf-root", "true");
  root.setAttribute("data-kf-pack", basePackId);
  root.setAttribute("data-kf-surface", resolveThemeSurface(theme));

  if (settings.neutralPalette === "auto") {
    root.removeAttribute("data-kf-neutral");
  } else {
    root.setAttribute("data-kf-neutral", settings.neutralPalette);
  }

  if (settings.geometry.radius === "default") {
    root.removeAttribute("data-kf-radius");
  } else {
    root.setAttribute("data-kf-radius", settings.geometry.radius);
  }

  if (settings.geometry.borderStyle === "hairline") {
    root.removeAttribute("data-kf-border");
  } else {
    root.setAttribute("data-kf-border", settings.geometry.borderStyle);
  }

  if (settings.geometry.motion === "standard") {
    root.removeAttribute("data-kf-motion");
  } else {
    root.setAttribute("data-kf-motion", settings.geometry.motion);
  }

  if (settings.layout.density === "default") {
    root.removeAttribute("data-kf-density");
  } else {
    root.setAttribute("data-kf-density", settings.layout.density);
  }

  root.setAttribute("data-kf-sidebar", settings.layout.sidebar);
  root.setAttribute("data-kf-chat", settings.layout.chatFlow);
  root.setAttribute("data-kf-chrome", settings.layout.panelChrome);

  const dynamicTokens: Record<string, string> = {};
  if ("basePack" in theme) {
    const { swatches, tokens } = theme;
    if (!inheritsThemeColors(basePackId, swatches, scheme)) {
      Object.assign(
        dynamicTokens,
        buildTokensFromSwatches(swatches[scheme], scheme),
      );
    }
    Object.assign(dynamicTokens, tokens?.[scheme]);
  }

  if (settings.accentOverride) {
    const accent = normalizeAppearanceHexColor(settings.accentOverride);
    dynamicTokens["--kf-primary"] = accent;
    dynamicTokens["--kf-primary-hover"] = accent;
    dynamicTokens["--kf-primary-fg"] = pickReadableInk(accent);
    dynamicTokens["--kf-focus-ring"] = accent;
    dynamicTokens["--brand"] = accent;
  }

  for (const [key, value] of Object.entries(dynamicTokens)) {
    root.style.setProperty(key, value);
    appliedDynamicKeys.push(key);
  }

  const fontSize = Math.min(
    APPEARANCE_FONT_SIZE_LIMITS.max,
    Math.max(
      APPEARANCE_FONT_SIZE_LIMITS.min,
      Math.round(settings.typography.baseFontSizePx),
    ),
  );
  const nextFontSize = `${fontSize}px`;
  const existingFontSize = root.style.getPropertyValue("--ui-font-size").trim();
  const isExternalLegacyFontSize =
    existingFontSize !== "" &&
    lastAppliedFontSize !== null &&
    existingFontSize !== lastAppliedFontSize &&
    nextFontSize === lastAppliedFontSize;
  if (!isExternalLegacyFontSize) {
    root.style.setProperty("--ui-font-size", nextFontSize);
    lastAppliedFontSize = nextFontSize;
  }

  const textFont = sanitizeFontFamily(settings.typography.textFontFamily);
  if (textFont) {
    root.style.setProperty("--kenfutwork-font-sans", textFont);
  } else {
    root.style.removeProperty("--kenfutwork-font-sans");
  }

  const codeFont = sanitizeFontFamily(settings.typography.codeFontFamily);
  if (codeFont) {
    root.style.setProperty("--kenfutwork-font-mono", codeFont);
  } else {
    root.style.removeProperty("--kenfutwork-font-mono");
  }

  if (typeof document !== "undefined" && root === document.documentElement) {
    const metaThemeColor = document.querySelector<HTMLMetaElement>(
      'meta[name="theme-color"]',
    );
    if (metaThemeColor) {
      metaThemeColor.content = resolveBootBackground(settings, scheme);
    }
    window.dispatchEvent(
      new CustomEvent(APPEARANCE_CHANGE_EVENT, {
        detail: { settings, scheme, activeThemeId },
      }),
    );
  }
}

/** 计算给定设置与明暗下的首屏精确底色，供首屏零闪烁脚本和 meta[theme-color] 复用。 */
export function resolveBootBackground(
  settings: AppearanceSettings,
  scheme: ResolvedColorScheme,
): string {
  const theme = resolveActiveTheme(settings, scheme);
  return "palettes" in theme
    ? theme.palettes[scheme].background
    : theme.swatches[scheme][0];
}

/** 计算画布当前应采用的 --kfc-* 主题 ID（跟随工作台或独立覆写）。 */
export function resolveCanvasThemeId(
  settings: AppearanceSettings,
  scheme: ResolvedColorScheme,
  theme = resolveActiveTheme(settings, scheme),
): string {
  if (
    !settings.canvasSync.followWorkbench &&
    settings.canvasSync.overrideThemeId
  ) {
    return settings.canvasSync.overrideThemeId;
  }
  const pack =
    "basePack" in theme ? resolveBuiltinStylePack(theme.basePack) : theme;
  return pack.canvasThemeMap[scheme];
}

/** 读取浏览器首屏快照缓存；缺失时尝试迁移旧版 kenfutwork-ui-* 键。 */
export function readCachedAppearance(
  storage: Pick<Storage, "getItem">,
): AppearanceSettings | null {
  const raw = storage.getItem(APPEARANCE_STORAGE_KEY);
  if (raw) {
    try {
      return parseAppearanceSettings(JSON.parse(raw));
    } catch {
      return null;
    }
  }
  return migrateLegacyLocalAppearance(storage);
}

/** 写入浏览器首屏快照缓存。 */
export function writeCachedAppearance(
  storage: Pick<Storage, "setItem">,
  settings: AppearanceSettings,
): void {
  try {
    storage.setItem(APPEARANCE_STORAGE_KEY, JSON.stringify(settings));
  } catch {
    // 忽略受限隐私存储环境。
  }
}

/** 无损迁移历史 localStorage 键（kenfutwork-ui-* / theme / zcode-theme / kenfut-canvas:theme / zcode-ui-font-size-px）到新版五维结构。 */
export function migrateLegacyLocalAppearance(
  storage: Pick<Storage, "getItem">,
): AppearanceSettings | null {
  const legacyTheme = storage.getItem("kenfutwork-ui-theme");
  const legacyFonts = storage.getItem("kenfutwork-ui-fonts");
  const legacyLayout = storage.getItem("kenfutwork-ui-layout");
  const legacyCustom = storage.getItem("kenfutwork-ui-custom-themes");
  const legacyMode = storage.getItem("theme") ?? storage.getItem("zcode-theme");
  const legacyCanvasTheme = storage.getItem("kenfut-canvas:theme");
  const legacyFontSizeRaw = storage.getItem("zcode-ui-font-size-px");

  if (
    !legacyTheme &&
    !legacyFonts &&
    !legacyLayout &&
    !legacyCustom &&
    !legacyMode &&
    !legacyCanvasTheme &&
    !legacyFontSizeRaw
  ) {
    return null;
  }

  let colorMode: AppearanceSettings["colorMode"] = "system";
  if (legacyMode === "dark" || legacyMode === "zai-dark") colorMode = "dark";
  else if (legacyMode === "light" || legacyMode === "zai-light")
    colorMode = "light";

  let mappedPack: string = DEFAULT_STYLE_PACK_ID;
  let accentOverride: string | null = null;
  let neutralPalette: AppearanceSettings["neutralPalette"] = "auto";
  if (legacyTheme === "zcode") {
    mappedPack = "zcode-classic";
  } else if (legacyTheme === "warm-paper") {
    mappedPack = "warm-paper";
  } else if (legacyTheme === "deepseek-harness") {
    mappedPack = "kenfut-studio";
    neutralPalette = "zinc";
    accentOverride = "#4176e6";
  } else if (legacyTheme === "nordic-slate") {
    mappedPack = "kenfut-studio";
    neutralPalette = "slate";
    accentOverride = "#2563eb";
  } else if (legacyTheme && /^[a-z0-9][a-z0-9-]{0,47}$/.test(legacyTheme)) {
    mappedPack = legacyTheme;
  }

  let textFontFamily = "";
  let codeFontFamily = "";
  if (legacyFonts) {
    try {
      const parsed = JSON.parse(legacyFonts) as {
        textFontFamily?: unknown;
        codeFontFamily?: unknown;
      };
      if (typeof parsed.textFontFamily === "string") {
        textFontFamily = parsed.textFontFamily;
      }
      if (typeof parsed.codeFontFamily === "string") {
        codeFontFamily = parsed.codeFontFamily;
      }
    } catch {
      // 忽略损坏旧缓存。
    }
  }

  let radius: AppearanceSettings["geometry"]["radius"] = "default";
  let density: AppearanceSettings["layout"]["density"] = "default";
  if (legacyLayout) {
    try {
      const parsed = JSON.parse(legacyLayout) as {
        radius?: unknown;
        density?: unknown;
      };
      if (parsed.radius === "compact" || parsed.radius === "soft") {
        radius = parsed.radius;
      }
      if (parsed.density === "compact" || parsed.density === "spacious") {
        density = parsed.density;
      }
    } catch {
      // 忽略损坏旧缓存。
    }
  }

  const customThemes: AppearanceCustomTheme[] = [];
  if (legacyCustom) {
    try {
      const parsed = JSON.parse(legacyCustom) as unknown;
      if (Array.isArray(parsed)) {
        for (const item of parsed) {
          const checked = appearanceCustomThemeSchema.safeParse(item);
          if (checked.success) customThemes.push(checked.data);
        }
      }
    } catch {
      // 忽略损坏旧缓存。
    }
  }

  const parsedLegacyFontSize = legacyFontSizeRaw
    ? Number(legacyFontSizeRaw)
    : Number.NaN;
  const baseFontSizePx = Number.isFinite(parsedLegacyFontSize)
    ? Math.min(
        APPEARANCE_FONT_SIZE_LIMITS.max,
        Math.max(
          APPEARANCE_FONT_SIZE_LIMITS.min,
          Math.round(parsedLegacyFontSize),
        ),
      )
    : DEFAULT_APPEARANCE_SETTINGS.typography.baseFontSizePx;

  const trimmedCanvasTheme = legacyCanvasTheme?.trim() ?? "";
  const canvasSync = trimmedCanvasTheme
    ? { followWorkbench: false, overrideThemeId: trimmedCanvasTheme }
    : DEFAULT_APPEARANCE_SETTINGS.canvasSync;

  return mergeAppearanceSettings(DEFAULT_APPEARANCE_SETTINGS, {
    colorMode,
    lightThemeId: mappedPack,
    darkThemeId: mappedPack,
    accentOverride,
    neutralPalette,
    typography: { baseFontSizePx, textFontFamily, codeFontFamily },
    geometry: { radius },
    layout: { density },
    canvasSync,
    customThemes,
  });
}

/** 导出标准化版本化主题包 JSON。 */
export function exportThemePackJson(theme: AppearanceCustomTheme): string {
  return JSON.stringify(appearanceCustomThemeSchema.parse(theme), null, 2);
}

/** 解析并校验导入的主题包 JSON。 */
export function importThemePackJson(rawJson: string): AppearanceCustomTheme {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch {
    throw new Error("主题 JSON 格式无效，请检查内容后重试。");
  }
  const theme = appearanceCustomThemeSchema.parse(parsed);
  validateComponentChoices(theme.components);
  return theme;
}
