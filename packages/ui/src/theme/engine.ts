import {
  APPEARANCE_CANVAS_PRESET_IDS,
  APPEARANCE_FONT_SIZE_LIMITS,
  type AppearanceCustomTheme,
  type AppearanceSettings,
  appearanceCustomThemeSchema,
  DEFAULT_APPEARANCE_SETTINGS,
  DEFAULT_STYLE_PACK_ID,
  mergeAppearanceSettings,
  normalizeAppearanceHexColor,
  parseAppearanceSettings,
} from "@kenfutwork/shared";
import {
  evaluatePaletteContrast,
  type PaletteContrastReport,
  pickReadableInk,
} from "./contrast.js";
import {
  type BUILTIN_STYLE_PACKS,
  buildTokensFromSwatches,
  getBuiltinStylePack,
  type ResolvedColorScheme,
  resolveBuiltinStylePack,
} from "./style-packs.js";
import { isWallpaperActive } from "./wallpapers.js";

const KNOWN_CANVAS_PRESET_SET = new Set<string>(APPEARANCE_CANVAS_PRESET_IDS);

export const APPEARANCE_STORAGE_KEY = "kenfutwork-appearance";
export const APPEARANCE_CHANGE_EVENT = "kenfutwork:appearance-change";

export interface PluginThemeDefinition extends AppearanceCustomTheme {
  source: "plugin";
}

const pluginThemes = new Map<string, PluginThemeDefinition>();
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
  const definition: PluginThemeDefinition = { ...parsed, source: "plugin" };
  pluginThemes.set(definition.id, definition);
  return () => {
    pluginThemes.delete(definition.id);
  };
}

export function unregisterPluginTheme(id: string): boolean {
  return pluginThemes.delete(id);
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
  const custom = customThemes.find((item) => item.id === themeId);
  if (custom) return { kind: "custom", theme: custom };
  const plugin = pluginThemes.get(themeId);
  if (plugin) return { kind: "plugin", theme: plugin };
  return undefined;
}

/** 根据当前明暗解析应激活的主题 ID，不存在时回落默认 KenFut Studio。 */
export function resolveActiveThemeId(
  settings: AppearanceSettings,
  scheme: ResolvedColorScheme,
): string {
  const requested =
    scheme === "dark" ? settings.darkThemeId : settings.lightThemeId;
  return findThemeById(requested, settings.customThemes)
    ? requested
    : DEFAULT_STYLE_PACK_ID;
}

/** 将五维外观设置单帧同步到目标根元素（默认 document.documentElement）。 */
export function applyAppearanceToDocument(
  settings: AppearanceSettings,
  scheme: ResolvedColorScheme,
  target?: HTMLElement,
  localWallpaperDataUrl?: string | null,
): void {
  if (typeof document === "undefined" && !target) return;
  const root = target ?? document.documentElement;

  for (const key of appliedDynamicKeys) {
    root.style.removeProperty(key);
  }
  appliedDynamicKeys = [];
  root.style.removeProperty("background-color");

  const activeThemeId = resolveActiveThemeId(settings, scheme);
  const resolved = findThemeById(activeThemeId, settings.customThemes);
  const basePackId =
    resolved?.kind === "builtin"
      ? resolved.pack.id
      : (resolved?.theme.basePack ?? DEFAULT_STYLE_PACK_ID);

  root.classList.toggle("dark", scheme === "dark");
  root.style.colorScheme = scheme;
  root.setAttribute("data-kf-root", "true");
  root.setAttribute("data-kf-pack", basePackId);

  const explicitSurface =
    resolved && resolved.kind !== "builtin"
      ? resolved.theme.surface
      : undefined;
  if (explicitSurface) {
    root.setAttribute("data-kf-surface", explicitSurface);
  } else {
    root.removeAttribute("data-kf-surface");
  }

  // 切离液态玻璃/毛玻璃材质时同步清理旧壳遗留的 data-ui-theme，防止视觉与光学检测残留。
  const effectiveGlassSurface =
    explicitSurface ??
    (basePackId === "liquid-glass"
      ? "liquid"
      : basePackId === "frosted-glass"
        ? "frosted"
        : "solid");
  if (
    effectiveGlassSurface !== "liquid" &&
    root.getAttribute("data-ui-theme") === "liquid-glass"
  ) {
    root.removeAttribute("data-ui-theme");
  }
  if (
    effectiveGlassSurface !== "frosted" &&
    root.getAttribute("data-ui-theme") === "frosted-glass"
  ) {
    root.removeAttribute("data-ui-theme");
  }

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

  const wallpaperActive = isWallpaperActive(
    settings.wallpaper,
    localWallpaperDataUrl,
  );
  if (wallpaperActive) {
    const wallpaperId =
      settings.wallpaper.kind === "preset"
        ? `preset:${settings.wallpaper.presetId}`
        : settings.wallpaper.hasLocalImage
          ? `local:${localWallpaperDataUrl?.length ?? 0}`
          : `url:${settings.wallpaper.customUrl ?? ""}`;
    root.setAttribute("data-kf-wallpaper", "active");
    root.setAttribute("data-kf-wallpaper-kind", settings.wallpaper.kind);
    root.setAttribute("data-kf-wallpaper-id", wallpaperId);
    root.style.setProperty(
      "--kf-wallpaper-opacity",
      String(settings.wallpaper.opacity / 100),
    );
    root.style.setProperty(
      "--kf-wallpaper-blur",
      `${settings.wallpaper.blurPx}px`,
    );
    appliedDynamicKeys.push("--kf-wallpaper-opacity", "--kf-wallpaper-blur");
  } else {
    root.removeAttribute("data-kf-wallpaper");
    root.removeAttribute("data-kf-wallpaper-kind");
    root.removeAttribute("data-kf-wallpaper-id");
  }

  const dynamicTokens: Record<string, string> = {};
  if (resolved && resolved.kind !== "builtin") {
    Object.assign(
      dynamicTokens,
      buildTokensFromSwatches(resolved.theme.swatches[scheme], scheme),
      resolved.theme.tokens?.[scheme] ?? {},
      resolved.theme.zones?.global?.[scheme] ?? {},
    );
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
    const bootBg = resolveBootBackground(settings, scheme);
    if (metaThemeColor) {
      metaThemeColor.content = bootBg;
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
  const activeId = resolveActiveThemeId(settings, scheme);
  const found = findThemeById(activeId, settings.customThemes);
  if (found?.kind === "builtin") {
    return found.pack.palettes[scheme].background;
  }
  if (found) {
    return found.theme.swatches[scheme][0];
  }
  return (
    getBuiltinStylePack(DEFAULT_STYLE_PACK_ID)?.palettes[scheme].background ??
    (scheme === "dark" ? "#111317" : "#f7f8fa")
  );
}

/** 计算画布当前应采用的 --kfc-* 主题 ID（跟随工作台或独立覆写）。 */
export function resolveCanvasThemeId(
  settings: AppearanceSettings,
  scheme: ResolvedColorScheme,
): string {
  if (
    !settings.canvasSync.followWorkbench &&
    settings.canvasSync.overrideThemeId &&
    KNOWN_CANVAS_PRESET_SET.has(settings.canvasSync.overrideThemeId)
  ) {
    return settings.canvasSync.overrideThemeId;
  }
  const activeId = resolveActiveThemeId(settings, scheme);
  const found = findThemeById(activeId, settings.customThemes);
  if (found && found.kind !== "builtin") {
    const zoneCanvasId =
      scheme === "dark"
        ? found.theme.zones?.canvas?.darkThemeId
        : found.theme.zones?.canvas?.lightThemeId;
    if (zoneCanvasId && KNOWN_CANVAS_PRESET_SET.has(zoneCanvasId)) {
      return zoneCanvasId;
    }
  }
  const pack =
    found?.kind === "builtin"
      ? found.pack
      : getBuiltinStylePack(found?.theme.basePack ?? DEFAULT_STYLE_PACK_ID);
  return (
    pack?.canvasThemeMap[scheme] ?? (scheme === "dark" ? "graphite" : "paper")
  );
}

/** 按主题引擎实际应用的最终配色（基础包 + 色板派生 + tokens + zones.global + 强调色覆写）执行 WCAG 对比度评估。 */
export function evaluateResolvedThemeContrast(
  settings: AppearanceSettings,
  scheme: ResolvedColorScheme,
): PaletteContrastReport {
  const activeThemeId = resolveActiveThemeId(settings, scheme);
  const found = findThemeById(activeThemeId, settings.customThemes);
  const basePack =
    found?.kind === "builtin"
      ? found.pack
      : resolveBuiltinStylePack(found?.theme.basePack ?? DEFAULT_STYLE_PACK_ID);
  const basePalette = basePack.palettes[scheme];
  const effectiveTokens: Record<string, string> =
    found && found.kind !== "builtin"
      ? {
          ...buildTokensFromSwatches(found.theme.swatches[scheme], scheme),
          ...(found.theme.tokens?.[scheme] ?? {}),
          ...(found.theme.zones?.global?.[scheme] ?? {}),
        }
      : {};
  const pickHex = (tokenKey: string, fallback: string): string => {
    const candidate = effectiveTokens[tokenKey]?.trim();
    return candidate && /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/u.test(candidate)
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
  return appearanceCustomThemeSchema.parse(parsed);
}

export interface AgentThemePromptInput {
  basePackId: string;
  basePackName: string;
  requirement: string;
}

/** 构造「从 Agent 创建主题包」的标准指令，输出符合 schemaVersion=1 与分区规范的可导入 JSON。 */
export function buildAgentThemePrompt({
  basePackId,
  basePackName,
  requirement,
}: AgentThemePromptInput): string {
  const goal =
    requirement.trim() || `基于「${basePackName}」生成一套新的协调配色变种`;
  return [
    `请基于 KenFutWork 内置主题「${basePackName}」（basePack: "${basePackId}"），按以下需求生成一套标准主题包 JSON：`,
    `需求描述：${goal}`,
    "",
    "必须满足的规范：",
    '1. 仅输出合法 JSON，包含 schemaVersion: 1、id（小写字母与连字符，不得与内置包重名）、name、tagline、basePack、surface（"solid" | "gradient" | "frosted" | "liquid"）、swatches（light/dark 四色数组：[背景, 侧栏, 卡片, 主色]）。',
    "2. 可选提供 tokens（全局 --kf-* 变量）与 zones 分区字段（global / sidebar / conversation / canvas / icons），未填写分区默认继承 global。",
    "3. 深浅两套配色都必须满足 WCAG 2.1 对比度要求：正文与背景对比度 >= 4.5:1，控件描边与主按钮 >= 3.0:1；按钮层级保持主操作与白色描边次要操作清晰区分。",
    "4. 禁止在变量值中使用 url()、@import 或分号。",
  ].join("\n");
}
