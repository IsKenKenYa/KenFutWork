import type {
  AppearanceCustomTheme,
  AppearanceThemeSurface,
  StylePackId,
  ThemeComponentGroup,
} from "@kenfutwork/shared";
import {
  appearanceComponentsSchema,
  THEME_COMPONENT_GROUPS,
} from "@kenfutwork/shared";
import type { ThemeComponents } from "./component-types.js";
import {
  resolveBuiltinStylePack,
  type StylePackDefinition,
} from "./style-packs.js";

export type { ThemeComponentGroup, ThemeComponents };

type Choices = NonNullable<AppearanceCustomTheme["components"]>;

// 复合控件共享状态，不能把一个包的 Trigger 连接到另一个包的 Root。
export const COMPONENT_GROUP_LABELS: Record<ThemeComponentGroup, string> = {
  Button: "按钮",
  ButtonGroup: "按钮组",
  Select: "选择框",
  Input: "输入框",
  Switch: "开关",
  Checkbox: "复选框",
  Slider: "滑块",
  Tabs: "标签栏",
  Menu: "菜单",
  Popover: "浮层",
  Card: "卡片",
  Badge: "徽标",
  Search: "搜索",
  Dialog: "对话框",
  Accordion: "折叠面板",
  Toast: "通知",
};

const slots = {
  Button: ["Button"],
  ButtonGroup: ["ButtonGroup", "Group"],
  Select: ["Select"],
  Input: ["Input", "composer"],
  Switch: ["Switch"],
  Checkbox: ["Checkbox"],
  Slider: ["Slider"],
  Tabs: ["Tabs", "SegmentedControl"],
  Menu: ["Menu", "DropdownMenu"],
  Popover: ["Popover", "FloatingCard", "floatingTabs"],
  Card: ["Card"],
  Badge: ["StatusBadge"],
  Search: ["Search"],
  Dialog: ["panel"],
  Accordion: ["Accordion"],
  Toast: ["Toast"],
} satisfies Record<ThemeComponentGroup, (keyof ThemeComponents)[]>;

export interface ComponentTheme {
  id: string;
  name: string;
  tagline: string;
  basePack: StylePackId;
  surface?: AppearanceThemeSurface;
  swatches: StylePackDefinition["swatches"];
  groups: readonly ThemeComponentGroup[];
  load: () => Promise<ThemeComponents>;
}

export const classicComponents: ThemeComponents = {};
const classicSwatches: StylePackDefinition["swatches"] = {
  light: ["#f8f8f8", "#f0f0f0", "#ffffff", "#0d0d0d"],
  dark: ["#161616", "#161616", "#2b2b2b", "#ffffff"],
};
const liquidPalette = resolveBuiltinStylePack("liquid-glass");

/** 受信任的组件入口。主题文件只引用已登记的名称，加载路径由应用提供。 */
export const COMPONENT_THEMES: readonly ComponentTheme[] = [
  {
    id: "zcode-classic",
    name: "ZCode 经典",
    tagline: "默认黑白中性工作台",
    basePack: "zcode-classic",
    groups: THEME_COMPONENT_GROUPS,
    swatches: classicSwatches,
    load: async () => classicComponents,
  },
  {
    id: liquidPalette.id,
    name: liquidPalette.name,
    tagline: liquidPalette.tagline,
    swatches: liquidPalette.swatches,
    basePack: liquidPalette.id,
    surface: "liquid",
    groups: THEME_COMPONENT_GROUPS,
    load: async () =>
      (await import("../liquid-glass/index.js")).liquidGlassComponents,
  },
  {
    id: "keycap",
    name: "键帽",
    tagline: "立体按键与滑动拨片",
    basePack: "zcode-classic",
    swatches: classicSwatches,
    groups: ["Button", "Select", "Switch", "Checkbox"],
    load: async () => (await import("../keycap/index.js")).keycapComponents,
  },
];

/** 副本会获得新的 ID，沿用已有配色的包需在副本中保留各组的来源。 */
export function componentThemePreset({
  load: _load,
  groups,
  ...theme
}: ComponentTheme) {
  if (theme.id === theme.basePack) return theme;
  const components: Choices = {};
  for (const group of groups) components[group] = theme.id;
  return { ...theme, components };
}

export const WORKBENCH_THEMES = COMPONENT_THEMES.map(componentThemePreset).map(
  (theme) => ({
    ...theme,
    id: theme.id === "zcode-classic" ? "zcode" : theme.id,
  }),
);

/** 沿用原色板的副本直接继承基础主题的 CSS，只有用户编辑的配色才需要派生变量。 */
export function inheritsThemeColors(
  basePack: StylePackId,
  swatches: StylePackDefinition["swatches"],
  scheme: "light" | "dark",
) {
  const source =
    COMPONENT_THEMES.find((pack) => pack.id === basePack) ??
    resolveBuiltinStylePack(basePack);
  return source.swatches[scheme].every(
    (color, index) => color === swatches[scheme][index],
  );
}

function componentTheme(id: string): ComponentTheme {
  const pack = COMPONENT_THEMES.find((item) => item.id === id);
  if (!pack) throw new Error(`找不到组件包 ${id}，请在主题管理中重新选择`);
  return pack;
}

export function validateComponentChoices(value: unknown) {
  if (value === undefined) return undefined;
  const choices = appearanceComponentsSchema.parse(value);
  for (const group of THEME_COMPONENT_GROUPS) {
    const id = choices[group];
    if (id && !componentTheme(id).groups.includes(group)) {
      throw new Error(
        `组件包 ${id} 没有提供${COMPONENT_GROUP_LABELS[group]}，请重新选择`,
      );
    }
  }
  return choices;
}

function baseComponentTheme(
  theme: Pick<AppearanceCustomTheme, "surface" | "basePack">,
) {
  const inherited = COMPONENT_THEMES.find(
    (pack) =>
      pack.id === pack.basePack &&
      (theme.surface
        ? pack.surface === theme.surface
        : pack.id === theme.basePack),
  );
  return inherited?.id ?? "zcode-classic";
}

export function resolveComponentThemeId(
  theme: Pick<AppearanceCustomTheme, "id" | "surface" | "basePack">,
) {
  return COMPONENT_THEMES.some((pack) => pack.id === theme.id)
    ? theme.id
    : baseComponentTheme(theme);
}

export async function loadThemeComponents(
  id: string,
  choices: Choices = {},
): Promise<ThemeComponents> {
  const pack = componentTheme(id);
  const base = baseComponentTheme(pack);
  if (base === id && !Object.keys(choices).length) return pack.load();
  const ids = new Set([base, id, ...Object.values(choices)]);
  const loaded = new Map(
    await Promise.all(
      Array.from(
        ids,
        async (key) => [key, await componentTheme(key).load()] as const,
      ),
    ),
  );
  const result = { ...loaded.get(base), ...loaded.get(id) };
  for (const group of Object.keys(choices) as ThemeComponentGroup[]) {
    const selected = choices[group];
    if (!selected) continue;
    const source = loaded.get(selected);
    for (const key of slots[group]) {
      if (source?.[key] === undefined) delete result[key];
      else Object.assign(result, { [key]: source[key] });
    }
  }
  return result;
}
