export type KenFutCanvasThemeId =
  | "graphite"
  | "paper"
  | "blender"
  | "riso"
  | "darkroom"
  | "swiss";

export interface KenFutCanvasThemeMeta {
  id: KenFutCanvasThemeId;
  label: string;
  description: string;
  scheme: "dark" | "light";
  /** 背景网格样式，交给 React Flow Background */
  grid: "dots" | "lines";
  gridGap: number;
  /** 主题选择器里的色样：画布底色、卡片色、强调色、两种分类色 */
  swatch: [string, string, string, string, string];
}

/**
 * 内置主题。视觉值全部在 styles.css 的 [data-kfc-theme] 中，这里只放选择器与网格需要的元信息。
 */
export const KFC_THEMES: readonly KenFutCanvasThemeMeta[] = [
  {
    id: "graphite",
    label: "石墨",
    description: "暖灰深色，单色界面，颜色只留给作品",
    scheme: "dark",
    grid: "dots",
    gridGap: 24,
    swatch: ["#121211", "#1b1b1a", "#f2f0ea", "#d9a15b", "#7fa7a0"],
  },
  {
    id: "paper",
    label: "纸面",
    description: "暖白纸色，墨黑文字，适合剧本与分镜梳理",
    scheme: "light",
    grid: "dots",
    gridGap: 24,
    swatch: ["#f3f1ec", "#fffefb", "#1c1b18", "#b8572f", "#3f6f8f"],
  },
  {
    id: "blender",
    label: "节点工坊",
    description: "纯色节点头与类型色端口，高密度编排",
    scheme: "dark",
    grid: "lines",
    gridGap: 28,
    swatch: ["#1f1f1f", "#2f2f2f", "#ff9a2e", "#3e7a55", "#3f6a96"],
  },
  {
    id: "riso",
    label: "孔版印刷",
    description: "米色纸、墨线描边与荧光套色，多彩但不花哨",
    scheme: "light",
    grid: "dots",
    gridGap: 22,
    swatch: ["#efe9dc", "#fbf8f1", "#1e1c17", "#ff4fa3", "#1f7bc1"],
  },
  {
    id: "darkroom",
    label: "暗房",
    description: "暖黑底与安全灯红，适合影像、MV 与调色",
    scheme: "dark",
    grid: "dots",
    gridGap: 26,
    swatch: ["#13100e", "#1d1916", "#e2553f", "#c79a52", "#6f9488"],
  },
  {
    id: "swiss",
    label: "瑞士",
    description: "纯白网格、黑色细线与信号红，零圆角",
    scheme: "light",
    grid: "lines",
    gridGap: 32,
    swatch: ["#ffffff", "#ffffff", "#ff3b1f", "#111111", "#2457ff"],
  },
];

const THEME_ALIASES: Record<string, KenFutCanvasThemeId> = {
  dark: "graphite",
  light: "paper",
};

/** 按 id 取主题元信息；兼容旧值 dark / light，未知值返回 undefined */
export function getCanvasTheme(
  id: string | undefined,
): KenFutCanvasThemeMeta | undefined {
  if (!id) return undefined;
  const resolved = THEME_ALIASES[id] ?? id;
  return KFC_THEMES.find((theme) => theme.id === resolved);
}
