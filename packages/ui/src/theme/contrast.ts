import { normalizeAppearanceHexColor } from "@kenfutwork/shared";

export interface RgbColor {
  r: number;
  g: number;
  b: number;
}

export interface ContrastCheckItem {
  pair: string;
  foreground: string;
  background: string;
  ratio: number;
  minimum: number;
  passed: boolean;
}

export interface PaletteContrastReport {
  passed: boolean;
  checks: ContrastCheckItem[];
}

export const WCAG_TEXT_CONTRAST_MIN = 4.5;
export const WCAG_UI_CONTRAST_MIN = 3.0;

/** 解析 3 位或 6 位十六进制颜色为 sRGB 分量（0..255）。 */
export function hexToRgb(hex: string): RgbColor {
  const normalized = normalizeAppearanceHexColor(hex, "#000000").slice(1);
  return {
    r: Number.parseInt(normalized.slice(0, 2), 16),
    g: Number.parseInt(normalized.slice(2, 4), 16),
    b: Number.parseInt(normalized.slice(4, 6), 16),
  };
}

function linearizeChannel(channel255: number): number {
  const srgb = channel255 / 255;
  return srgb <= 0.03928 ? srgb / 12.92 : ((srgb + 0.055) / 1.055) ** 2.4;
}

/** 计算 WCAG 2.1 相对亮度（0..1）。 */
export function getRelativeLuminance(hex: string): number {
  const { r, g, b } = hexToRgb(hex);
  return (
    0.2126 * linearizeChannel(r) +
    0.7152 * linearizeChannel(g) +
    0.0722 * linearizeChannel(b)
  );
}

/** 计算两种颜色的 WCAG 2.1 对比度比值（1..21）。 */
export function getContrastRatio(colorA: string, colorB: string): number {
  const lumA = getRelativeLuminance(colorA);
  const lumB = getRelativeLuminance(colorB);
  const lighter = Math.max(lumA, lumB);
  const darker = Math.min(lumA, lumB);
  return (lighter + 0.05) / (darker + 0.05);
}

/** 为任意底色选择对比度更高的墨黑或纯白前景色。 */
export function pickReadableInk(
  backgroundHex: string,
  darkInk = "#0d1117",
  lightInk = "#ffffff",
): string {
  const darkRatio = getContrastRatio(darkInk, backgroundHex);
  const lightRatio = getContrastRatio(lightInk, backgroundHex);
  return darkRatio >= lightRatio ? darkInk : lightInk;
}

/** 校验一组核心语义令牌是否全部满足 WCAG 4.5:1 文本与 3.0:1 控件底线。 */
export function evaluatePaletteContrast(palette: {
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
}): PaletteContrastReport {
  const specs: Array<{
    pair: string;
    foreground: string;
    background: string;
    minimum: number;
  }> = [
    {
      pair: "正文 / 主背景",
      foreground: palette.foreground,
      background: palette.background,
      minimum: WCAG_TEXT_CONTRAST_MIN,
    },
    {
      pair: "正文 / 卡片",
      foreground: palette.foreground,
      background: palette.card,
      minimum: WCAG_TEXT_CONTRAST_MIN,
    },
    {
      pair: "正文 / 侧边栏",
      foreground: palette.foreground,
      background: palette.sidebar,
      minimum: WCAG_TEXT_CONTRAST_MIN,
    },
    {
      pair: "次要文本 / 主背景",
      foreground: palette.mutedForeground,
      background: palette.background,
      minimum: WCAG_TEXT_CONTRAST_MIN,
    },
    {
      pair: "主按钮文字 / 主按钮底色",
      foreground: palette.primaryForeground,
      background: palette.primary,
      minimum: WCAG_TEXT_CONTRAST_MIN,
    },
    {
      pair: "危险按钮文字 / 危险按钮底色",
      foreground: palette.destructiveForeground,
      background: palette.destructive,
      minimum: WCAG_TEXT_CONTRAST_MIN,
    },
    {
      pair: "输入框描边 / 主背景",
      foreground: palette.inputBorder,
      background: palette.background,
      minimum: WCAG_UI_CONTRAST_MIN,
    },
    {
      pair: "次要按钮描边 / 卡片底面",
      foreground: palette.inputBorder,
      background: palette.card,
      minimum: WCAG_UI_CONTRAST_MIN,
    },
    {
      pair: "主强调色 / 主背景",
      foreground: palette.primary,
      background: palette.background,
      minimum: WCAG_UI_CONTRAST_MIN,
    },
  ];

  const checks: ContrastCheckItem[] = specs.map((item) => {
    const ratio = getContrastRatio(item.foreground, item.background);
    return {
      ...item,
      ratio: Math.round(ratio * 100) / 100,
      passed: ratio >= item.minimum,
    };
  });

  return {
    passed: checks.every((check) => check.passed),
    checks,
  };
}
