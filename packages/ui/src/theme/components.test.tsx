import { parseAppearanceSettings } from "@kenfutwork/shared";
import { describe, expect, it } from "vitest";
import {
  COMPONENT_THEMES,
  componentThemePreset,
  loadThemeComponents,
  validateComponentChoices,
} from "./component-themes.js";
import { withoutUndefined } from "./components.js";
import { applyAppearanceToDocument, importThemePackJson } from "./engine.js";

describe("可组合的工作台组件", () => {
  const classic = COMPONENT_THEMES.find((pack) => pack.id === "zcode-classic");
  if (!classic) throw new Error("未登记 ZCode 经典");

  it("菜单和浮层省略未指定的参数，保留显式关闭、空值和零间距", () => {
    expect(
      withoutUndefined({
        side: undefined,
        sideOffset: 0,
        open: false,
        anchor: null,
        className: "",
      }),
    ).toStrictEqual({
      sideOffset: 0,
      open: false,
      anchor: null,
      className: "",
    });
  });

  it("独立选择框包使用已有配色时只记录自己提供的组件", () => {
    const preset = componentThemePreset({
      ...classic,
      id: "standalone-select",
      name: "独立选择框",
      groups: ["Select"],
      load: async () => ({
        Select: (await import("../liquid-glass/index.js")).liquidGlassComponents
          .Select,
      }),
    });
    expect(JSON.parse(JSON.stringify(preset))).toEqual({
      id: "standalone-select",
      name: "独立选择框",
      tagline: classic.tagline,
      basePack: classic.id,
      swatches: classic.swatches,
      components: { Select: "standalone-select" },
    });
  });
  it("键帽与经典共用明暗配色，四组控件能单独与玻璃主题组合", async () => {
    const pack = COMPONENT_THEMES.find((item) => item.id === "keycap");
    if (!pack) throw new Error("未登记键帽");
    const preset = componentThemePreset(pack);
    const copy = importThemePackJson(
      JSON.stringify({ ...preset, id: "keycap-copy" }),
    );
    expect(copy.swatches).toEqual(classic.swatches);
    expect(copy.basePack).toBe(classic.id);
    expect(copy.components).toEqual({
      Button: pack.id,
      Select: pack.id,
      Switch: pack.id,
      Checkbox: pack.id,
    });
    const keys = await loadThemeComponents(pack.id);
    const glass = await loadThemeComponents("liquid-glass");
    expect(Object.keys(keys).sort()).toEqual([
      "Button",
      "Checkbox",
      "Select",
      "Switch",
    ]);
    for (const group of ["Button", "Select", "Switch", "Checkbox"] as const) {
      const override = validateComponentChoices({ [group]: pack.id });
      const single = await loadThemeComponents(classic.id, override);
      expect(single).toEqual({ [group]: keys[group] });
      const mixed = await loadThemeComponents("liquid-glass", override);
      expect(mixed).toEqual({ ...glass, ...single });
    }
    expect(() => validateComponentChoices({ Input: pack.id })).toThrow(
      /输入框/,
    );
  });
  it("只替换选择框的经典副本沿用两种明暗下的主线配色", () => {
    expect(classic.swatches).toEqual({
      light: ["#f8f8f8", "#f0f0f0", "#ffffff", "#0d0d0d"],
      dark: ["#161616", "#161616", "#2b2b2b", "#ffffff"],
    });
    const custom = {
      id: "select-only",
      name: "选择框",
      basePack: classic.id,
      components: { Select: "liquid-glass" },
      swatches: classic.swatches,
    };
    const root = document.createElement("div");
    for (const scheme of ["light", "dark"] as const) {
      const settings = (id: string) =>
        parseAppearanceSettings({
          lightThemeId: id,
          darkThemeId: id,
          customThemes: [custom],
        });
      applyAppearanceToDocument(settings(classic.id), scheme, root);
      const original = root.outerHTML;
      applyAppearanceToDocument(settings(custom.id), scheme, root);
      expect(root.outerHTML).toBe(original);
    }
  });
  it("导入时指出尚未安装的组件包，保留普通配色主题", () => {
    const theme = {
      id: "custom-workspace",
      name: "自定义",
      swatches: COMPONENT_THEMES[0].swatches,
    };
    expect(
      importThemePackJson(JSON.stringify(theme)).components,
    ).toBeUndefined();
    expect(() =>
      importThemePackJson(
        JSON.stringify({
          ...theme,
          components: { Select: "missing-package" },
        }),
      ),
    ).toThrow(/missing-package/);
  });
  it("经典界面只换选择框时，同步选用组合表单和普通列表，保留其他经典控件", async () => {
    const onlySelect = await loadThemeComponents("zcode-classic", {
      Select: "liquid-glass",
    });
    const liquid = await loadThemeComponents("liquid-glass");
    expect(Object.keys(onlySelect)).toEqual(["Select"]);
    expect(onlySelect.Select?.Trigger).toBe(liquid.Select?.Trigger);
    const withClassic = await loadThemeComponents("liquid-glass", {
      Select: "zcode-classic",
    });
    expect(withClassic.Select).toBeUndefined();
    expect(withClassic.Button).toBe(liquid.Button);
    expect(Object.keys(await loadThemeComponents("zcode-classic"))).toEqual([]);
  });
});
