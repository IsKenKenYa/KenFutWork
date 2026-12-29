import { z } from "zod";

/** 外观配置协议版本；结构发生不兼容变更时递增。 */
export const APPEARANCE_SCHEMA_VERSION = 1 as const;

export const BUILTIN_STYLE_PACK_IDS = [
  "kenfut-studio",
  "warm-paper",
  "swiss-grid",
  "frosted-glass",
  "liquid-glass",
  "zcode-classic",
] as const;

export const DEFAULT_STYLE_PACK_ID = "kenfut-studio" as const;

export const APPEARANCE_COLOR_MODES = ["system", "light", "dark"] as const;
export const APPEARANCE_NEUTRAL_PALETTES = [
  "auto",
  "slate",
  "stone",
  "zinc",
  "graphite",
  "pure",
] as const;
export const APPEARANCE_RADIUS_SCALES = [
  "sharp",
  "compact",
  "default",
  "soft",
] as const;
export const APPEARANCE_BORDER_STYLES = [
  "hairline",
  "contrast",
  "borderless",
] as const;
export const APPEARANCE_MOTION_LEVELS = [
  "standard",
  "reduced",
  "none",
] as const;
export const APPEARANCE_DENSITY_LEVELS = [
  "compact",
  "default",
  "spacious",
] as const;
export const APPEARANCE_SIDEBAR_VARIANTS = ["list", "rail"] as const;
export const APPEARANCE_CHAT_FLOW_VARIANTS = ["document", "cards"] as const;
export const APPEARANCE_PANEL_CHROME_VARIANTS = [
  "hairline",
  "tonal",
  "floating",
] as const;
export const APPEARANCE_THEME_SURFACES = [
  "solid",
  "gradient",
  "frosted",
  "liquid",
] as const;
/** 已知画布专业主题预设 ID，与 @kenfut/canvas 的 KFC_THEMES 一一对应。 */
export const APPEARANCE_CANVAS_PRESET_IDS = [
  "graphite",
  "paper",
  "blender",
  "riso",
  "darkroom",
  "swiss",
] as const;
/** 内置壁纸预设 ID（均为纯 CSS 多层光学构图，零外链且支持 WebGL2 液态玻璃折射）。 */
export const APPEARANCE_WALLPAPER_PRESET_IDS = [
  "none",
  "prism-silk",
  "aurora-mist",
  "warm-dunes",
  "studio-glass",
  "deep-ocean",
] as const;
export const APPEARANCE_WALLPAPER_KINDS = ["none", "preset", "custom"] as const;
export const APPEARANCE_WALLPAPER_LIMITS = {
  minOpacity: 15,
  maxOpacity: 100,
  defaultOpacity: 72,
  minBlurPx: 0,
  maxBlurPx: 32,
  defaultBlurPx: 0,
  maxUrlLength: 2048,
} as const;
/** 主题包大区规范：缺省继承 global，后续扩展局部混搭模式直接复用此结构。 */
export const APPEARANCE_THEME_ZONES = [
  "global",
  "sidebar",
  "conversation",
  "canvas",
  "icons",
] as const;

export const APPEARANCE_FONT_SIZE_LIMITS = {
  min: 12,
  max: 20,
  default: 14,
} as const;

export const APPEARANCE_CUSTOM_THEMES_MAX = 32;
export const APPEARANCE_CUSTOM_TOKENS_MAX = 128;

const THEME_ID_REGEX = /^[a-z0-9][a-z0-9-]{0,47}$/;
const HEX_COLOR_REGEX = /^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i;
const CSS_VAR_NAME_REGEX = /^--[a-zA-Z0-9-]+$/;
const UNSAFE_CSS_VALUE_REGEX = /[;{}]|url\s*\(|expression\s*\(|@import/i;
const UNSAFE_WALLPAPER_URL_CHARS = /["'()\\;\r\n{}<>]/;

const HTTP_WALLPAPER_URL_REGEX =
  /^https?:\/\/[^/\s?#]+(?::\d{1,5})?(?:[/?#][^\s]*)?$/i;

/** 校验外部壁纸地址安全性：仅允许 http(s) 链接或站内单斜杠相对路径，拒绝 data:/javascript: 与 CSS 注入字符。 */
export function isSafeAppearanceWallpaperUrl(raw: string): boolean {
  const value = raw.trim();
  if (
    value.length === 0 ||
    value.length > APPEARANCE_WALLPAPER_LIMITS.maxUrlLength ||
    UNSAFE_WALLPAPER_URL_CHARS.test(value) ||
    /\s/.test(value)
  ) {
    return false;
  }
  if (value.startsWith("/") && !value.startsWith("//")) {
    return true;
  }
  return HTTP_WALLPAPER_URL_REGEX.test(value);
}

const BUILTIN_STYLE_PACK_SET = new Set<string>(BUILTIN_STYLE_PACK_IDS);

export const stylePackIdSchema = z.enum(BUILTIN_STYLE_PACK_IDS);
export type StylePackId = z.infer<typeof stylePackIdSchema>;

export const appearanceColorModeSchema = z.enum(APPEARANCE_COLOR_MODES);
export type AppearanceColorMode = z.infer<typeof appearanceColorModeSchema>;

export const appearanceNeutralPaletteSchema = z.enum(
  APPEARANCE_NEUTRAL_PALETTES,
);
export type AppearanceNeutralPalette = z.infer<
  typeof appearanceNeutralPaletteSchema
>;

export const appearanceRadiusScaleSchema = z.enum(APPEARANCE_RADIUS_SCALES);
export type AppearanceRadiusScale = z.infer<typeof appearanceRadiusScaleSchema>;

export const appearanceBorderStyleSchema = z.enum(APPEARANCE_BORDER_STYLES);
export type AppearanceBorderStyle = z.infer<typeof appearanceBorderStyleSchema>;

export const appearanceMotionLevelSchema = z.enum(APPEARANCE_MOTION_LEVELS);
export type AppearanceMotionLevel = z.infer<typeof appearanceMotionLevelSchema>;

export const appearanceDensityLevelSchema = z.enum(APPEARANCE_DENSITY_LEVELS);
export type AppearanceDensityLevel = z.infer<
  typeof appearanceDensityLevelSchema
>;

export const appearanceSidebarVariantSchema = z.enum(
  APPEARANCE_SIDEBAR_VARIANTS,
);
export type AppearanceSidebarVariant = z.infer<
  typeof appearanceSidebarVariantSchema
>;

export const appearanceChatFlowVariantSchema = z.enum(
  APPEARANCE_CHAT_FLOW_VARIANTS,
);
export type AppearanceChatFlowVariant = z.infer<
  typeof appearanceChatFlowVariantSchema
>;

export const appearancePanelChromeVariantSchema = z.enum(
  APPEARANCE_PANEL_CHROME_VARIANTS,
);
export type AppearancePanelChromeVariant = z.infer<
  typeof appearancePanelChromeVariantSchema
>;

export const appearanceThemeSurfaceSchema = z.enum(APPEARANCE_THEME_SURFACES);
export type AppearanceThemeSurface = z.infer<
  typeof appearanceThemeSurfaceSchema
>;

export const appearanceCanvasPresetIdSchema = z.enum(
  APPEARANCE_CANVAS_PRESET_IDS,
);
export type AppearanceCanvasPresetId = z.infer<
  typeof appearanceCanvasPresetIdSchema
>;

export const appearanceThemeZoneSchema = z.enum(APPEARANCE_THEME_ZONES);
export type AppearanceThemeZone = z.infer<typeof appearanceThemeZoneSchema>;

export const appearanceThemeIdSchema = z.string().trim().regex(THEME_ID_REGEX, {
  message: "主题 ID 仅允许小写字母、数字和连字符，长度 1–48。",
});

export const appearanceHexColorSchema = z
  .string()
  .trim()
  .regex(HEX_COLOR_REGEX, {
    message: "颜色必须为 3 位或 6 位十六进制值（例如 #2e63fa）。",
  });

/** 将 3 位或 6 位十六进制颜色统一规范化为 6 位小写。 */
export function normalizeAppearanceHexColor(
  value: string,
  fallback = "#2e63fa",
): string {
  const trimmed = value.trim();
  if (!HEX_COLOR_REGEX.test(trimmed)) return fallback;
  if (trimmed.length === 4) {
    const [, r, g, b] = trimmed;
    return `#${r}${r}${g}${g}${b}${b}`.toLowerCase();
  }
  return trimmed.toLowerCase();
}

export const appearanceSwatchTupleSchema = z.tuple([
  appearanceHexColorSchema,
  appearanceHexColorSchema,
  appearanceHexColorSchema,
  appearanceHexColorSchema,
]);

export const appearanceTokenMapSchema = z
  .record(
    z.string().regex(CSS_VAR_NAME_REGEX, {
      message: "主题 CSS 变量名必须以 -- 开头且只含字母、数字与连字符。",
    }),
    z
      .string()
      .trim()
      .min(1)
      .max(160)
      .refine((value) => !UNSAFE_CSS_VALUE_REGEX.test(value), {
        message: "主题 CSS 变量值包含不安全语法。",
      }),
  )
  .refine(
    (map) => Object.keys(map).length <= APPEARANCE_CUSTOM_TOKENS_MAX,
    `单套主题最多覆盖 ${APPEARANCE_CUSTOM_TOKENS_MAX} 个变量。`,
  );

export const appearanceThemeZoneOverrideSchema = z.object({
  light: appearanceTokenMapSchema.optional(),
  dark: appearanceTokenMapSchema.optional(),
});

export type AppearanceThemeZoneOverride = z.infer<
  typeof appearanceThemeZoneOverrideSchema
>;

/** 主题包分区覆写规范：按大视觉区域划分，未声明区域默认继承全局令牌。 */
export const appearanceThemeZonesSchema = z.object({
  global: appearanceThemeZoneOverrideSchema.optional(),
  sidebar: appearanceThemeZoneOverrideSchema.optional(),
  conversation: appearanceThemeZoneOverrideSchema.optional(),
  canvas: z
    .object({
      lightThemeId: appearanceCanvasPresetIdSchema.optional(),
      darkThemeId: appearanceCanvasPresetIdSchema.optional(),
    })
    .optional(),
  icons: z.string().trim().min(1).max(48).optional(),
});

export type AppearanceThemeZones = z.infer<typeof appearanceThemeZonesSchema>;

/** 用户只保存组件包的名称。复合控件的触发器、面板和键盘操作随同一组选用。 */
export const THEME_COMPONENT_GROUPS = [
  "Button",
  "ButtonGroup",
  "Select",
  "Input",
  "Switch",
  "Checkbox",
  "Slider",
  "Tabs",
  "Menu",
  "Popover",
  "Card",
  "Badge",
  "Search",
  "Dialog",
  "Accordion",
  "Toast",
] as const;
export type ThemeComponentGroup = (typeof THEME_COMPONENT_GROUPS)[number];
export const appearanceComponentsSchema = z.partialRecord(
  z.enum(THEME_COMPONENT_GROUPS),
  appearanceThemeIdSchema,
);

export const appearanceCustomThemeSchema = z.object({
  schemaVersion: z
    .literal(APPEARANCE_SCHEMA_VERSION)
    .default(APPEARANCE_SCHEMA_VERSION),
  id: appearanceThemeIdSchema.refine(
    (id) => !BUILTIN_STYLE_PACK_SET.has(id),
    "自定义主题 ID 不能覆盖内置风格包。",
  ),
  name: z.string().trim().min(1).max(32),
  tagline: z.string().trim().max(48).default("自定义主题"),
  basePack: stylePackIdSchema.default(DEFAULT_STYLE_PACK_ID),
  surface: appearanceThemeSurfaceSchema.optional(),
  components: appearanceComponentsSchema.optional(),
  author: z.string().trim().max(48).optional(),
  version: z.string().trim().max(24).optional(),
  swatches: z.object({
    light: appearanceSwatchTupleSchema,
    dark: appearanceSwatchTupleSchema,
  }),
  tokens: z
    .object({
      light: appearanceTokenMapSchema.optional(),
      dark: appearanceTokenMapSchema.optional(),
    })
    .optional(),
  zones: appearanceThemeZonesSchema.optional(),
});

export type AppearanceCustomTheme = z.infer<typeof appearanceCustomThemeSchema>;

export const appearanceTypographySchema = z.object({
  textFontFamily: z.string().trim().max(200).default(""),
  codeFontFamily: z.string().trim().max(200).default(""),
  baseFontSizePx: z
    .number()
    .int()
    .min(APPEARANCE_FONT_SIZE_LIMITS.min)
    .max(APPEARANCE_FONT_SIZE_LIMITS.max)
    .default(APPEARANCE_FONT_SIZE_LIMITS.default),
});

export type AppearanceTypography = z.infer<typeof appearanceTypographySchema>;

export const appearanceGeometrySchema = z.object({
  radius: appearanceRadiusScaleSchema.default("default"),
  borderStyle: appearanceBorderStyleSchema.default("hairline"),
  motion: appearanceMotionLevelSchema.default("standard"),
});

export type AppearanceGeometry = z.infer<typeof appearanceGeometrySchema>;

export const appearanceLayoutSchema = z.object({
  density: appearanceDensityLevelSchema.default("default"),
  sidebar: appearanceSidebarVariantSchema.default("list"),
  chatFlow: appearanceChatFlowVariantSchema.default("document"),
  panelChrome: appearancePanelChromeVariantSchema.default("hairline"),
});

export type AppearanceLayout = z.infer<typeof appearanceLayoutSchema>;

export const appearanceCanvasSyncSchema = z.object({
  /** 默认跟随工作台全局 KenFut Theme；关闭后由画布独立选用专业预设。 */
  followWorkbench: z.boolean().default(true),
  /** 当 followWorkbench 为 false 时的画布独立主题 ID。 */
  overrideThemeId: z.string().trim().min(1).max(48).nullable().default(null),
});

export type AppearanceCanvasSync = z.infer<typeof appearanceCanvasSyncSchema>;

/** 分区混搭绑定：每个视觉大区可独立选用任意内置/自定义/插件主题 ID，null 表示跟随全局主题。 */
export const appearanceZonePacksSchema = z.object({
  sidebar: appearanceThemeIdSchema.nullable().default(null),
  conversation: appearanceThemeIdSchema.nullable().default(null),
  canvas: appearanceThemeIdSchema.nullable().default(null),
});

export type AppearanceZonePacks = z.infer<typeof appearanceZonePacksSchema>;

export const appearanceWallpaperPresetIdSchema = z.enum(
  APPEARANCE_WALLPAPER_PRESET_IDS,
);
export type AppearanceWallpaperPresetId = z.infer<
  typeof appearanceWallpaperPresetIdSchema
>;

export const appearanceWallpaperKindSchema = z.enum(APPEARANCE_WALLPAPER_KINDS);
export type AppearanceWallpaperKind = z.infer<
  typeof appearanceWallpaperKindSchema
>;

export const appearanceWallpaperSchema = z.object({
  kind: appearanceWallpaperKindSchema.default("none"),
  presetId: appearanceWallpaperPresetIdSchema.default("none"),
  customUrl: z
    .string()
    .trim()
    .max(APPEARANCE_WALLPAPER_LIMITS.maxUrlLength)
    .refine(isSafeAppearanceWallpaperUrl, {
      message: "壁纸链接仅支持 http(s) 地址或站内相对路径。",
    })
    .nullable()
    .default(null),
  /** 是否使用本机上传并存储在浏览器本地数据库的壁纸图片（不写入服务端 JSON）。 */
  hasLocalImage: z.boolean().default(false),
  opacity: z
    .number()
    .int()
    .min(APPEARANCE_WALLPAPER_LIMITS.minOpacity)
    .max(APPEARANCE_WALLPAPER_LIMITS.maxOpacity)
    .default(APPEARANCE_WALLPAPER_LIMITS.defaultOpacity),
  blurPx: z
    .number()
    .int()
    .min(APPEARANCE_WALLPAPER_LIMITS.minBlurPx)
    .max(APPEARANCE_WALLPAPER_LIMITS.maxBlurPx)
    .default(APPEARANCE_WALLPAPER_LIMITS.defaultBlurPx),
});

export type AppearanceWallpaper = z.infer<typeof appearanceWallpaperSchema>;

export const DEFAULT_APPEARANCE_SETTINGS = {
  schemaVersion: APPEARANCE_SCHEMA_VERSION,
  colorMode: "system" as AppearanceColorMode,
  lightThemeId: DEFAULT_STYLE_PACK_ID as string,
  darkThemeId: DEFAULT_STYLE_PACK_ID as string,
  accentOverride: null as string | null,
  neutralPalette: "auto" as AppearanceNeutralPalette,
  typography: {
    textFontFamily: "",
    codeFontFamily: "",
    baseFontSizePx: APPEARANCE_FONT_SIZE_LIMITS.default,
  },
  geometry: {
    radius: "default" as AppearanceRadiusScale,
    borderStyle: "hairline" as AppearanceBorderStyle,
    motion: "standard" as AppearanceMotionLevel,
  },
  layout: {
    density: "default" as AppearanceDensityLevel,
    sidebar: "list" as AppearanceSidebarVariant,
    chatFlow: "document" as AppearanceChatFlowVariant,
    panelChrome: "hairline" as AppearancePanelChromeVariant,
  },
  canvasSync: {
    followWorkbench: true,
    overrideThemeId: null as string | null,
  },
  zonePacks: {
    sidebar: null as string | null,
    conversation: null as string | null,
    canvas: null as string | null,
  },
  wallpaper: {
    kind: "none" as AppearanceWallpaperKind,
    presetId: "none" as AppearanceWallpaperPresetId,
    customUrl: null as string | null,
    hasLocalImage: false,
    opacity: APPEARANCE_WALLPAPER_LIMITS.defaultOpacity,
    blurPx: APPEARANCE_WALLPAPER_LIMITS.defaultBlurPx,
  },
  customThemes: [] as AppearanceCustomTheme[],
};

export const appearanceSettingsSchema = z.object({
  schemaVersion: z
    .literal(APPEARANCE_SCHEMA_VERSION)
    .default(APPEARANCE_SCHEMA_VERSION),
  colorMode: appearanceColorModeSchema.default("system"),
  lightThemeId: appearanceThemeIdSchema.default(DEFAULT_STYLE_PACK_ID),
  darkThemeId: appearanceThemeIdSchema.default(DEFAULT_STYLE_PACK_ID),
  accentOverride: appearanceHexColorSchema.nullable().default(null),
  neutralPalette: appearanceNeutralPaletteSchema.default("auto"),
  typography: appearanceTypographySchema.default(
    DEFAULT_APPEARANCE_SETTINGS.typography,
  ),
  geometry: appearanceGeometrySchema.default(
    DEFAULT_APPEARANCE_SETTINGS.geometry,
  ),
  layout: appearanceLayoutSchema.default(DEFAULT_APPEARANCE_SETTINGS.layout),
  canvasSync: appearanceCanvasSyncSchema.default(
    DEFAULT_APPEARANCE_SETTINGS.canvasSync,
  ),
  zonePacks: appearanceZonePacksSchema.default(
    DEFAULT_APPEARANCE_SETTINGS.zonePacks,
  ),
  wallpaper: appearanceWallpaperSchema.default(
    DEFAULT_APPEARANCE_SETTINGS.wallpaper,
  ),
  customThemes: z
    .array(appearanceCustomThemeSchema)
    .max(APPEARANCE_CUSTOM_THEMES_MAX)
    .default([]),
});

export type AppearanceSettings = z.infer<typeof appearanceSettingsSchema>;

/** 局部更新外观配置：支持按单个子项（如仅改 density 或仅改 darkThemeId）原子合并。 */
export const appearanceSettingsPatchSchema = z
  .object({
    schemaVersion: z.literal(APPEARANCE_SCHEMA_VERSION).optional(),
    colorMode: appearanceColorModeSchema.optional(),
    lightThemeId: appearanceThemeIdSchema.optional(),
    darkThemeId: appearanceThemeIdSchema.optional(),
    accentOverride: appearanceHexColorSchema.nullable().optional(),
    neutralPalette: appearanceNeutralPaletteSchema.optional(),
    typography: z
      .object({
        textFontFamily: z.string().trim().max(200).optional(),
        codeFontFamily: z.string().trim().max(200).optional(),
        baseFontSizePx: z
          .number()
          .int()
          .min(APPEARANCE_FONT_SIZE_LIMITS.min)
          .max(APPEARANCE_FONT_SIZE_LIMITS.max)
          .optional(),
      })
      .optional(),
    geometry: z
      .object({
        radius: appearanceRadiusScaleSchema.optional(),
        borderStyle: appearanceBorderStyleSchema.optional(),
        motion: appearanceMotionLevelSchema.optional(),
      })
      .optional(),
    layout: z
      .object({
        density: appearanceDensityLevelSchema.optional(),
        sidebar: appearanceSidebarVariantSchema.optional(),
        chatFlow: appearanceChatFlowVariantSchema.optional(),
        panelChrome: appearancePanelChromeVariantSchema.optional(),
      })
      .optional(),
    canvasSync: z
      .object({
        followWorkbench: z.boolean().optional(),
        overrideThemeId: z.string().trim().min(1).max(48).nullable().optional(),
      })
      .optional(),
    zonePacks: z
      .object({
        sidebar: appearanceThemeIdSchema.nullable().optional(),
        conversation: appearanceThemeIdSchema.nullable().optional(),
        canvas: appearanceThemeIdSchema.nullable().optional(),
      })
      .optional(),
    wallpaper: z
      .object({
        kind: appearanceWallpaperKindSchema.optional(),
        presetId: appearanceWallpaperPresetIdSchema.optional(),
        customUrl: z
          .string()
          .trim()
          .max(APPEARANCE_WALLPAPER_LIMITS.maxUrlLength)
          .refine(isSafeAppearanceWallpaperUrl, {
            message: "壁纸链接仅支持 http(s) 地址或站内相对路径。",
          })
          .nullable()
          .optional(),
        hasLocalImage: z.boolean().optional(),
        opacity: z
          .number()
          .int()
          .min(APPEARANCE_WALLPAPER_LIMITS.minOpacity)
          .max(APPEARANCE_WALLPAPER_LIMITS.maxOpacity)
          .optional(),
        blurPx: z
          .number()
          .int()
          .min(APPEARANCE_WALLPAPER_LIMITS.minBlurPx)
          .max(APPEARANCE_WALLPAPER_LIMITS.maxBlurPx)
          .optional(),
      })
      .optional(),
    customThemes: z
      .array(appearanceCustomThemeSchema)
      .max(APPEARANCE_CUSTOM_THEMES_MAX)
      .optional(),
  })
  .strict();

export type AppearanceSettingsPatch = z.infer<
  typeof appearanceSettingsPatchSchema
>;

function normalizeCustomTheme(
  theme: AppearanceCustomTheme,
): AppearanceCustomTheme {
  return {
    ...theme,
    swatches: {
      light: [
        normalizeAppearanceHexColor(theme.swatches.light[0]),
        normalizeAppearanceHexColor(theme.swatches.light[1]),
        normalizeAppearanceHexColor(theme.swatches.light[2]),
        normalizeAppearanceHexColor(theme.swatches.light[3]),
      ],
      dark: [
        normalizeAppearanceHexColor(theme.swatches.dark[0]),
        normalizeAppearanceHexColor(theme.swatches.dark[1]),
        normalizeAppearanceHexColor(theme.swatches.dark[2]),
        normalizeAppearanceHexColor(theme.swatches.dark[3]),
      ],
    },
  };
}

function normalizeAppearanceValues(
  settings: AppearanceSettings,
): AppearanceSettings {
  return {
    ...settings,
    accentOverride:
      settings.accentOverride === null
        ? null
        : normalizeAppearanceHexColor(settings.accentOverride),
    customThemes: settings.customThemes.map(normalizeCustomTheme),
  };
}

/** 从数据库 jsonb 或缓存安全解析外观配置，缺损字段回落到默认真值。 */
export function parseAppearanceSettings(raw: unknown): AppearanceSettings {
  const parsed = appearanceSettingsSchema.safeParse(raw);
  if (parsed.success) return normalizeAppearanceValues(parsed.data);
  return appearanceSettingsSchema.parse({});
}

/** 深度合并外观局部补丁，确保只更新送来的键而不清空其余配置或自建主题。 */
export function mergeAppearanceSettings(
  current: AppearanceSettings,
  patch: AppearanceSettingsPatch,
): AppearanceSettings {
  return normalizeAppearanceValues(
    appearanceSettingsSchema.parse({
      ...current,
      ...(patch.schemaVersion !== undefined
        ? { schemaVersion: patch.schemaVersion }
        : {}),
      ...(patch.colorMode !== undefined ? { colorMode: patch.colorMode } : {}),
      ...(patch.lightThemeId !== undefined
        ? { lightThemeId: patch.lightThemeId }
        : {}),
      ...(patch.darkThemeId !== undefined
        ? { darkThemeId: patch.darkThemeId }
        : {}),
      ...(patch.accentOverride !== undefined
        ? { accentOverride: patch.accentOverride }
        : {}),
      ...(patch.neutralPalette !== undefined
        ? { neutralPalette: patch.neutralPalette }
        : {}),
      ...(patch.typography !== undefined
        ? {
            typography: {
              ...current.typography,
              ...(patch.typography.textFontFamily !== undefined
                ? { textFontFamily: patch.typography.textFontFamily }
                : {}),
              ...(patch.typography.codeFontFamily !== undefined
                ? { codeFontFamily: patch.typography.codeFontFamily }
                : {}),
              ...(patch.typography.baseFontSizePx !== undefined
                ? { baseFontSizePx: patch.typography.baseFontSizePx }
                : {}),
            },
          }
        : {}),
      ...(patch.geometry !== undefined
        ? {
            geometry: {
              ...current.geometry,
              ...(patch.geometry.radius !== undefined
                ? { radius: patch.geometry.radius }
                : {}),
              ...(patch.geometry.borderStyle !== undefined
                ? { borderStyle: patch.geometry.borderStyle }
                : {}),
              ...(patch.geometry.motion !== undefined
                ? { motion: patch.geometry.motion }
                : {}),
            },
          }
        : {}),
      ...(patch.layout !== undefined
        ? {
            layout: {
              ...current.layout,
              ...(patch.layout.density !== undefined
                ? { density: patch.layout.density }
                : {}),
              ...(patch.layout.sidebar !== undefined
                ? { sidebar: patch.layout.sidebar }
                : {}),
              ...(patch.layout.chatFlow !== undefined
                ? { chatFlow: patch.layout.chatFlow }
                : {}),
              ...(patch.layout.panelChrome !== undefined
                ? { panelChrome: patch.layout.panelChrome }
                : {}),
            },
          }
        : {}),
      ...(patch.canvasSync !== undefined
        ? {
            canvasSync: {
              ...current.canvasSync,
              ...(patch.canvasSync.followWorkbench !== undefined
                ? { followWorkbench: patch.canvasSync.followWorkbench }
                : {}),
              ...(patch.canvasSync.overrideThemeId !== undefined
                ? { overrideThemeId: patch.canvasSync.overrideThemeId }
                : {}),
            },
          }
        : {}),
      ...(patch.zonePacks !== undefined
        ? {
            zonePacks: {
              ...current.zonePacks,
              ...(patch.zonePacks.sidebar !== undefined
                ? { sidebar: patch.zonePacks.sidebar }
                : {}),
              ...(patch.zonePacks.conversation !== undefined
                ? { conversation: patch.zonePacks.conversation }
                : {}),
              ...(patch.zonePacks.canvas !== undefined
                ? { canvas: patch.zonePacks.canvas }
                : {}),
            },
          }
        : {}),
      ...(patch.wallpaper !== undefined
        ? {
            wallpaper: {
              ...current.wallpaper,
              ...(patch.wallpaper.kind !== undefined
                ? { kind: patch.wallpaper.kind }
                : {}),
              ...(patch.wallpaper.presetId !== undefined
                ? { presetId: patch.wallpaper.presetId }
                : {}),
              ...(patch.wallpaper.customUrl !== undefined
                ? { customUrl: patch.wallpaper.customUrl }
                : {}),
              ...(patch.wallpaper.hasLocalImage !== undefined
                ? { hasLocalImage: patch.wallpaper.hasLocalImage }
                : {}),
              ...(patch.wallpaper.opacity !== undefined
                ? { opacity: patch.wallpaper.opacity }
                : {}),
              ...(patch.wallpaper.blurPx !== undefined
                ? { blurPx: patch.wallpaper.blurPx }
                : {}),
            },
          }
        : {}),
      ...(patch.customThemes !== undefined
        ? { customThemes: patch.customThemes }
        : {}),
    }),
  );
}
