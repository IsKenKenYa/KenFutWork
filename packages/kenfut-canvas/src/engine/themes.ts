export type KenFutCanvasThemeId =
  | "graphite"
  | "paper"
  | "blender"
  | "riso"
  | "darkroom"
  | "swiss";

/** 宿主可向画布传递的表面材质提示，画布自身纯 CSS 实现，不依赖外部 UI 库。 */
export type KenFutCanvasThemeSurface =
  | "solid"
  | "gradient"
  | "frosted"
  | "liquid";

/**
 * 宿主向独立画布注入的 --kfc-* 语义令牌表（可传实色值，也可传宿主根级 CSS 变量表达式）。
 */
export interface KenFutCanvasThemeTokens {
  bg?: string | undefined;
  bgImage?: string | undefined;
  grid?: string | undefined;
  surface?: string | undefined;
  surfaceElevated?: string | undefined;
  fieldBg?: string | undefined;
  chromeBg?: string | undefined;
  border?: string | undefined;
  borderSubtle?: string | undefined;
  borderHover?: string | undefined;
  borderActive?: string | undefined;
  borderWidth?: string | undefined;
  text?: string | undefined;
  textMuted?: string | undefined;
  accent?: string | undefined;
  accentRing?: string | undefined;
  primaryBg?: string | undefined;
  primaryText?: string | undefined;
  danger?: string | undefined;
  success?: string | undefined;
  warning?: string | undefined;
  noteBg?: string | undefined;
  noteBorder?: string | undefined;
  groupBg?: string | undefined;
  groupBorder?: string | undefined;
  edge?: string | undefined;
  edgeWidth?: string | undefined;
  radius?: string | undefined;
  radiusSm?: string | undefined;
  chromeRadius?: string | undefined;
  blur?: string | undefined;
  shadow?: string | undefined;
  shadowFloat?: string | undefined;
  fontUi?: string | undefined;
  fontMono?: string | undefined;
}

/**
 * 独立画布的宿主联动主题描述：任意外部宿主均可通过此纯数据结构将自身主题同步至画布，
 * 同时允许用户在画布内随时切回独立的 6 套画布预设。
 */
export interface KenFutCanvasHostTheme {
  /** 宿主当前主题名称（用于主题选择器「跟随宿主主题」说明）。 */
  label?: string | undefined;
  /** 明暗模式，用于回退未显式覆盖的节点/端口基线预设。 */
  scheme: "dark" | "light";
  /** 可选基线预设（继承端口分类色与节点形态细节，默认深色 graphite、浅色 paper）。 */
  basePreset?: KenFutCanvasThemeId | undefined;
  /** 宿主材质提示（solid / gradient / frosted / liquid）。 */
  surface?: KenFutCanvasThemeSurface | undefined;
  /** 可选网格形态覆盖（如瑞士网格采用 lines）。 */
  grid?: "dots" | "lines" | undefined;
  /** 可选网格间距覆盖。 */
  gridGap?: number | undefined;
  /** 宿主 5 色预览条（底色、表面、强调色、两种辅助色）。 */
  swatch?: readonly [string, string, string, string, string] | undefined;
  /** 宿主语义令牌覆写（映射到 --kfc-*）。 */
  tokens?: KenFutCanvasThemeTokens | undefined;
}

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

const CANVAS_TOKEN_TO_CSS_VAR: ReadonlyArray<
  readonly [keyof KenFutCanvasThemeTokens, string]
> = [
  ["bg", "--kfc-bg"],
  ["bgImage", "--kfc-bg-image"],
  ["grid", "--kfc-grid"],
  ["surface", "--kfc-surface"],
  ["surfaceElevated", "--kfc-surface-elevated"],
  ["fieldBg", "--kfc-field-bg"],
  ["chromeBg", "--kfc-chrome-bg"],
  ["border", "--kfc-border"],
  ["borderSubtle", "--kfc-border-subtle"],
  ["borderHover", "--kfc-border-hover"],
  ["borderActive", "--kfc-border-active"],
  ["borderWidth", "--kfc-border-width"],
  ["text", "--kfc-text"],
  ["textMuted", "--kfc-text-muted"],
  ["accent", "--kfc-accent"],
  ["accentRing", "--kfc-accent-ring"],
  ["primaryBg", "--kfc-primary-bg"],
  ["primaryText", "--kfc-primary-text"],
  ["danger", "--kfc-danger"],
  ["success", "--kfc-success"],
  ["warning", "--kfc-warning"],
  ["noteBg", "--kfc-note-bg"],
  ["noteBorder", "--kfc-note-border"],
  ["groupBg", "--kfc-group-bg"],
  ["groupBorder", "--kfc-group-border"],
  ["edge", "--kfc-edge"],
  ["edgeWidth", "--kfc-edge-width"],
  ["radius", "--kfc-radius"],
  ["radiusSm", "--kfc-radius-sm"],
  ["chromeRadius", "--kfc-chrome-radius"],
  ["blur", "--kfc-blur"],
  ["shadow", "--kfc-shadow"],
  ["shadowFloat", "--kfc-shadow-float"],
  ["fontUi", "--kfc-font-ui"],
  ["fontMono", "--kfc-font-mono"],
];

/** 将类型化画布令牌对象转换为可直接挂在容器 style 上的 --kfc-* CSS 变量字典。 */
export function canvasThemeTokensToCssVars(
  tokens?: KenFutCanvasThemeTokens,
): Record<string, string> {
  if (!tokens) return {};
  const vars: Record<string, string> = {};
  for (const [key, cssVar] of CANVAS_TOKEN_TO_CSS_VAR) {
    const value = tokens[key];
    if (typeof value === "string" && value.trim().length > 0) {
      vars[cssVar] = value.trim();
    }
  }
  return vars;
}

export interface ResolvedCanvasThemeState {
  isHostLinked: boolean;
  /** 写入 data-kfc-theme 的基线预设；未联动且未传 theme 时为 undefined（继承祖先）。 */
  dataTheme: KenFutCanvasThemeId | undefined;
  scheme: "dark" | "light";
  grid: "dots" | "lines";
  gridGap: number;
  surface: KenFutCanvasThemeSurface | undefined;
  cssVars: Record<string, string>;
}

/** 统一解析画布当前生效的主题状态（宿主联动态优先消费 hostTheme，独立态消费 preset）。 */
export function resolveCanvasThemeState(params: {
  theme?: KenFutCanvasThemeId | undefined;
  hostTheme?: KenFutCanvasHostTheme | undefined;
  followHostTheme?: boolean | undefined;
}): ResolvedCanvasThemeState {
  const { theme, hostTheme, followHostTheme } = params;
  if (followHostTheme && hostTheme) {
    const basePreset: KenFutCanvasThemeId =
      getCanvasTheme(hostTheme.basePreset)?.id ??
      (hostTheme.scheme === "light" ? "paper" : "graphite");
    const baseMeta = getCanvasTheme(basePreset);
    return {
      isHostLinked: true,
      dataTheme: basePreset,
      scheme: hostTheme.scheme,
      grid: hostTheme.grid ?? baseMeta?.grid ?? "dots",
      gridGap: hostTheme.gridGap ?? baseMeta?.gridGap ?? 24,
      surface: hostTheme.surface,
      cssVars: canvasThemeTokensToCssVars(hostTheme.tokens),
    };
  }
  const themeMeta = getCanvasTheme(theme);
  return {
    isHostLinked: false,
    dataTheme: themeMeta?.id,
    scheme: themeMeta?.scheme ?? "dark",
    grid: themeMeta?.grid ?? "dots",
    gridGap: themeMeta?.gridGap ?? 24,
    surface: undefined,
    cssVars: {},
  };
}

/** 按 id 取主题元信息；兼容旧值 dark / light，未知值返回 undefined */
export function getCanvasTheme(
  id: string | undefined,
): KenFutCanvasThemeMeta | undefined {
  if (!id) return undefined;
  const resolved = THEME_ALIASES[id] ?? id;
  return KFC_THEMES.find((theme) => theme.id === resolved);
}
