import {
  type AppearanceBorderStyle,
  type AppearanceNeutralPalette,
  type AppearanceRadiusScale,
  type AppearanceThemeSurface,
  normalizeAppearanceHexColor,
  type StylePackId,
} from "@kenfutwork/shared";
import { hexToRgb, pickReadableInk } from "./contrast.js";

export type ResolvedColorScheme = "light" | "dark";

export interface StylePackModePalette {
  background: string;
  sidebar: string;
  card: string;
  foreground: string;
  mutedForeground: string;
  primary: string;
  primaryForeground: string;
  destructive: string;
  destructiveForeground: string;
  inputBorder: string;
}

export interface StylePackDefinition {
  id: StylePackId;
  name: string;
  tagline: string;
  defaultRadius: AppearanceRadiusScale;
  defaultBorderStyle: AppearanceBorderStyle;
  /** 界面材质语义值；驱动根元素 data-kf-surface 与共享壳层材质规则。 */
  surface: AppearanceThemeSurface;
  /** [background, sidebar, card, accent] 四色预览。 */
  swatches: {
    light: readonly [string, string, string, string];
    dark: readonly [string, string, string, string];
  };
  /** 与 themes.css 一一对应的精确色值，供 WCAG 自动化门禁与首屏零闪烁引导复用。 */
  palettes: {
    light: StylePackModePalette;
    dark: StylePackModePalette;
  };
  /** 跟随工作台时映射到画布（--kfc-*）的默认主题 ID。 */
  canvasThemeMap: {
    light: string;
    dark: string;
  };
}

/** 内置风格包与明暗配色。 */
export const BUILTIN_STYLE_PACKS: readonly StylePackDefinition[] =
  Object.freeze([
    {
      id: "kenfut-studio",
      name: "KenFut 工坊",
      tagline: "精密中性材质与钴蓝强调（默认）",
      defaultRadius: "default",
      defaultBorderStyle: "hairline",
      surface: "solid",
      swatches: {
        light: ["#f7f8fa", "#eff1f5", "#ffffff", "#2e63fa"],
        dark: ["#111317", "#15181f", "#1b2029", "#7ea2ff"],
      },
      palettes: {
        light: {
          background: "#f7f8fa",
          sidebar: "#eff1f5",
          card: "#ffffff",
          foreground: "#111318",
          mutedForeground: "#525866",
          primary: "#2e63fa",
          primaryForeground: "#ffffff",
          destructive: "#c92a20",
          destructiveForeground: "#ffffff",
          inputBorder: "#7e8696",
        },
        dark: {
          background: "#111317",
          sidebar: "#15181f",
          card: "#1b2029",
          foreground: "#eef1f6",
          mutedForeground: "#a1a9b8",
          primary: "#7ea2ff",
          primaryForeground: "#0c1220",
          destructive: "#ff6b63",
          destructiveForeground: "#1b0a09",
          inputBorder: "#687387",
        },
      },
      canvasThemeMap: { light: "paper", dark: "graphite" },
    },
    {
      id: "warm-paper",
      name: "暖纸工坊",
      tagline: "低眩光暖石纸面与琥珀强调",
      defaultRadius: "default",
      defaultBorderStyle: "hairline",
      surface: "solid",
      swatches: {
        light: ["#f5f2eb", "#ede8dc", "#fcfaf5", "#9a4408"],
        dark: ["#161412", "#1c1916", "#25211c", "#f5a623"],
      },
      palettes: {
        light: {
          background: "#f5f2eb",
          sidebar: "#ede8dc",
          card: "#fcfaf5",
          foreground: "#231f1a",
          mutedForeground: "#5d5347",
          primary: "#9a4408",
          primaryForeground: "#fffdf9",
          destructive: "#b42d23",
          destructiveForeground: "#ffffff",
          inputBorder: "#877b6c",
        },
        dark: {
          background: "#161412",
          sidebar: "#1c1916",
          card: "#25211c",
          foreground: "#f0eae1",
          mutedForeground: "#b3a697",
          primary: "#f5a623",
          primaryForeground: "#161412",
          destructive: "#f47568",
          destructiveForeground: "#1b0c0a",
          inputBorder: "#7c7063",
        },
      },
      canvasThemeMap: { light: "paper", dark: "darkroom" },
    },
    {
      id: "swiss-grid",
      name: "瑞士网格",
      tagline: "零圆角墨线网格与信号红平面秩序",
      defaultRadius: "sharp",
      defaultBorderStyle: "contrast",
      surface: "solid",
      swatches: {
        light: ["#ffffff", "#f5f5f5", "#ffffff", "#c92a20"],
        dark: ["#0e0e0e", "#141414", "#1a1a1a", "#ff6b57"],
      },
      palettes: {
        light: {
          background: "#ffffff",
          sidebar: "#f5f5f5",
          card: "#ffffff",
          foreground: "#0d0d0d",
          mutedForeground: "#4a4a4a",
          primary: "#c92a20",
          primaryForeground: "#ffffff",
          destructive: "#c92a20",
          destructiveForeground: "#ffffff",
          inputBorder: "#6e6e6e",
        },
        dark: {
          background: "#0e0e0e",
          sidebar: "#141414",
          card: "#1a1a1a",
          foreground: "#f5f5f5",
          mutedForeground: "#a8a8a8",
          primary: "#ff6b57",
          primaryForeground: "#0e0e0e",
          destructive: "#ff6b63",
          destructiveForeground: "#1b0a09",
          inputBorder: "#767676",
        },
      },
      canvasThemeMap: { light: "swiss", dark: "blender" },
    },
    {
      id: "frosted-glass",
      name: "通透毛玻璃",
      tagline: "半透明材质层次与桌面通透景深",
      defaultRadius: "soft",
      defaultBorderStyle: "hairline",
      surface: "frosted",
      swatches: {
        light: ["#eef3f8", "#e6eef6", "#fafcff", "#0a5ec2"],
        dark: ["#0d131b", "#111924", "#192535", "#6cb6ff"],
      },
      palettes: {
        light: {
          background: "#eef3f8",
          sidebar: "#e6eef6",
          card: "#fafcff",
          foreground: "#0f1b2d",
          mutedForeground: "#4b5d75",
          primary: "#0a5ec2",
          primaryForeground: "#ffffff",
          destructive: "#c92a20",
          destructiveForeground: "#ffffff",
          inputBorder: "#7b8da6",
        },
        dark: {
          background: "#0d131b",
          sidebar: "#111924",
          card: "#192535",
          foreground: "#eaf2fb",
          mutedForeground: "#9eb3ca",
          primary: "#6cb6ff",
          primaryForeground: "#0b121b",
          destructive: "#ff6b63",
          destructiveForeground: "#1b0a09",
          inputBorder: "#647c99",
        },
      },
      canvasThemeMap: { light: "paper", dark: "graphite" },
    },
    {
      id: "liquid-glass",
      name: "液态玻璃",
      tagline: "珠光与透镜折射",
      defaultRadius: "soft",
      defaultBorderStyle: "hairline",
      surface: "liquid",
      swatches: {
        light: ["#eef1f5", "#eaeef4", "#ffffff", "#1c2432"],
        dark: ["#0c0f15", "#11151e", "#1a212e", "#f4f7fb"],
      },
      palettes: {
        light: {
          background: "#eef1f5",
          sidebar: "#eaeef4",
          card: "#ffffff",
          foreground: "#121721",
          mutedForeground: "#4b5566",
          primary: "#1c2432",
          primaryForeground: "#ffffff",
          destructive: "#c92a20",
          destructiveForeground: "#ffffff",
          inputBorder: "#758093",
        },
        dark: {
          background: "#0c0f15",
          sidebar: "#11151e",
          card: "#1a212e",
          foreground: "#f2f5fa",
          mutedForeground: "#a2aec2",
          primary: "#f4f7fb",
          primaryForeground: "#0c0f15",
          destructive: "#ff6b63",
          destructiveForeground: "#1b0a09",
          inputBorder: "#68748a",
        },
      },
      canvasThemeMap: { light: "paper", dark: "graphite" },
    },
    {
      id: "zcode-classic",
      name: "ZCode 经典",
      tagline: "黑白高克制中性工作台",
      defaultRadius: "compact",
      defaultBorderStyle: "hairline",
      surface: "solid",
      swatches: {
        light: ["#f8f8f8", "#f0f0f0", "#ffffff", "#171717"],
        dark: ["#161616", "#161616", "#262626", "#f5f5f5"],
      },
      palettes: {
        light: {
          background: "#f8f8f8",
          sidebar: "#f0f0f0",
          card: "#ffffff",
          foreground: "#171717",
          mutedForeground: "#575757",
          primary: "#171717",
          primaryForeground: "#ffffff",
          destructive: "#c92a20",
          destructiveForeground: "#ffffff",
          inputBorder: "#878787",
        },
        dark: {
          background: "#161616",
          sidebar: "#161616",
          card: "#262626",
          foreground: "#ececec",
          mutedForeground: "#a3a3a3",
          primary: "#f5f5f5",
          primaryForeground: "#111111",
          destructive: "#ff6b63",
          destructiveForeground: "#1b0a09",
          inputBorder: "#787878",
        },
      },
      canvasThemeMap: { light: "paper", dark: "graphite" },
    },
  ]);

export const NEUTRAL_PALETTE_OPTIONS: readonly {
  id: AppearanceNeutralPalette;
  label: string;
  preview: { light: string; dark: string };
}[] = Object.freeze([
  {
    id: "auto",
    label: "随风格包",
    preview: { light: "#f7f8fa", dark: "#111317" },
  },
  {
    id: "slate",
    label: "冷石板",
    preview: { light: "#f4f6fa", dark: "#0f141d" },
  },
  {
    id: "stone",
    label: "暖砂石",
    preview: { light: "#f6f4ef", dark: "#171513" },
  },
  {
    id: "zinc",
    label: "中性锌",
    preview: { light: "#f7f7f8", dark: "#121215" },
  },
  {
    id: "graphite",
    label: "石墨灰",
    preview: { light: "#f4f4f2", dark: "#141413" },
  },
  {
    id: "pure",
    label: "纯净黑白",
    preview: { light: "#ffffff", dark: "#0c0c0c" },
  },
]);

/** 克制单色强调色预设（刻意排除泛滥的紫/薰衣草霓虹色）。 */
export const CURATED_ACCENT_PRESETS: readonly {
  id: string;
  label: string;
  light: string;
  dark: string;
}[] = Object.freeze([
  { id: "cobalt", label: "品牌钴蓝", light: "#2e63fa", dark: "#7ea2ff" },
  { id: "ocean", label: "深海蓝", light: "#0a5ec2", dark: "#6cb6ff" },
  { id: "pine", label: "松针青绿", light: "#166f4d", dark: "#4cc38a" },
  { id: "amber", label: "焦糖琥珀", light: "#9a4408", dark: "#f5a623" },
  { id: "signal", label: "瑞士信号红", light: "#c92a20", dark: "#ff6b57" },
  { id: "ink", label: "墨黑单色", light: "#171717", dark: "#f5f5f5" },
]);

export function getBuiltinStylePack(
  id: string,
): StylePackDefinition | undefined {
  return BUILTIN_STYLE_PACKS.find((pack) => pack.id === id);
}

/** 始终返回一个可用内置风格包（未命中时回落 KenFut 工坊）。 */
export function resolveBuiltinStylePack(id: string): StylePackDefinition {
  const matched = getBuiltinStylePack(id) ?? BUILTIN_STYLE_PACKS[0];
  if (!matched) {
    throw new Error("BUILTIN_STYLE_PACKS 不能为空。");
  }
  return matched;
}

function rgba(hex: string, alpha: number): string {
  const { r, g, b } = hexToRgb(hex);
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

/** 从四色缩略色板派生整套 KenFut + shadcn 兼容 CSS 变量。 */
export function buildTokensFromSwatches(
  swatch: readonly [string, string, string, string],
  mode: ResolvedColorScheme,
): Record<string, string> {
  const bg = normalizeAppearanceHexColor(
    swatch[0],
    mode === "dark" ? "#111317" : "#f7f8fa",
  );
  const sidebar = normalizeAppearanceHexColor(
    swatch[1],
    mode === "dark" ? "#15181f" : "#eff1f5",
  );
  const card = normalizeAppearanceHexColor(
    swatch[2],
    mode === "dark" ? "#1b2029" : "#ffffff",
  );
  const accent = normalizeAppearanceHexColor(
    swatch[3],
    mode === "dark" ? "#7ea2ff" : "#2e63fa",
  );
  const primaryFg = pickReadableInk(accent);
  const fg = mode === "dark" ? "#eef1f6" : "#111318";
  const fgMuted = mode === "dark" ? "#a1a9b8" : "#525866";
  const fgSubtle = mode === "dark" ? "#8892a4" : "#666d7d";
  const inputBorder = mode === "dark" ? "#687387" : "#7e8696";
  const border =
    mode === "dark" ? "rgba(238, 241, 246, 0.12)" : "rgba(17, 19, 24, 0.11)";
  const borderStrong =
    mode === "dark" ? "rgba(238, 241, 246, 0.24)" : "rgba(17, 19, 24, 0.22)";

  return {
    "--kf-bg": bg,
    "--kf-bg-alt": sidebar,
    "--kf-sidebar": sidebar,
    "--kf-panel": card,
    "--kf-card": card,
    "--kf-popover": card,
    "--kf-input": mode === "dark" ? sidebar : card,
    "--kf-fg": fg,
    "--kf-fg-muted": fgMuted,
    "--kf-fg-subtle": fgSubtle,
    "--kf-border": border,
    "--kf-border-strong": borderStrong,
    "--kf-input-border": inputBorder,
    "--kf-primary": accent,
    "--kf-primary-hover": accent,
    "--kf-primary-fg": primaryFg,
    "--kf-accent": rgba(accent, mode === "dark" ? 0.2 : 0.12),
    "--kf-accent-fg": fg,
    "--kf-focus-ring": accent,
    "--kf-selected": rgba(accent, mode === "dark" ? 0.18 : 0.1),
  };
}
