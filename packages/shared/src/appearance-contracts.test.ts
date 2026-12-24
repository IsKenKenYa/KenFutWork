import { describe, expect, it } from "vitest";
import {
  APPEARANCE_CUSTOM_THEMES_MAX,
  APPEARANCE_FONT_SIZE_LIMITS,
  appearanceCustomThemeSchema,
  appearanceSettingsPatchSchema,
  appearanceSettingsSchema,
  DEFAULT_APPEARANCE_SETTINGS,
  DEFAULT_STYLE_PACK_ID,
  mergeAppearanceSettings,
  parseAppearanceSettings,
} from "./appearance-contracts.js";

describe("appearance-contracts", () => {
  it("空对象解析出 KenFut Studio 默认五维外观配置", () => {
    const parsed = appearanceSettingsSchema.parse({});
    expect(parsed).toEqual(DEFAULT_APPEARANCE_SETTINGS);
    expect(parsed.lightThemeId).toBe(DEFAULT_STYLE_PACK_ID);
    expect(parsed.darkThemeId).toBe(DEFAULT_STYLE_PACK_ID);
    expect(parsed.canvasSync.followWorkbench).toBe(true);
  });

  it("三位十六进制颜色在解析与合并时规范化为六位小写，非法颜色被拒绝", () => {
    const parsed = parseAppearanceSettings({
      accentOverride: "#AbC",
    });
    expect(parsed.accentOverride).toBe("#aabbcc");

    for (const bad of ["2e63fa", "#12345", "#gggggg", "rgb(0,0,0)"]) {
      expect(
        appearanceSettingsSchema.safeParse({ accentOverride: bad }).success,
      ).toBe(false);
    }
  });

  it("字号越界与小数被拒绝，边界值 12 与 18 被接受", () => {
    expect(
      appearanceSettingsSchema.parse({
        typography: { baseFontSizePx: APPEARANCE_FONT_SIZE_LIMITS.min },
      }).typography.baseFontSizePx,
    ).toBe(12);
    expect(
      appearanceSettingsSchema.parse({
        typography: { baseFontSizePx: APPEARANCE_FONT_SIZE_LIMITS.max },
      }).typography.baseFontSizePx,
    ).toBe(18);

    for (const invalid of [11, 19, 14.5, Number.NaN]) {
      expect(
        appearanceSettingsPatchSchema.safeParse({
          typography: { baseFontSizePx: invalid },
        }).success,
      ).toBe(false);
    }
  });

  it("自定义主题禁止覆盖内置风格包 ID，且拦截不安全 CSS 变量名与注入值", () => {
    expect(
      appearanceCustomThemeSchema.safeParse({
        id: "kenfut-studio",
        name: "仿冒默认",
        swatches: {
          light: ["#fff", "#eee", "#fff", "#2e63fa"],
          dark: ["#111", "#222", "#333", "#7ea2ff"],
        },
      }).success,
    ).toBe(false);

    expect(
      appearanceCustomThemeSchema.safeParse({
        id: "my-theme",
        name: "带注入",
        swatches: {
          light: ["#fff", "#eee", "#fff", "#2e63fa"],
          dark: ["#111", "#222", "#333", "#7ea2ff"],
        },
        tokens: {
          light: {
            "--background": "#fff; body { display: none }",
          },
        },
      }).success,
    ).toBe(false);

    expect(
      appearanceCustomThemeSchema.safeParse({
        id: "my-theme",
        name: "非法变量名",
        swatches: {
          light: ["#fff", "#eee", "#fff", "#2e63fa"],
          dark: ["#111", "#222", "#333", "#7ea2ff"],
        },
        tokens: {
          dark: {
            background: "#111111",
          },
        },
      }).success,
    ).toBe(false);

    const valid = appearanceCustomThemeSchema.parse({
      id: "ocean-desk",
      name: "海面工坊",
      swatches: {
        light: ["#f5f8fc", "#ebf1f8", "#ffffff", "#0b6bcb"],
        dark: ["#0e141b", "#141d27", "#1b2633", "#66b2ff"],
      },
      tokens: {
        dark: {
          "--kf-accent": "#66b2ff",
        },
      },
    });
    expect(valid.basePack).toBe("kenfut-studio");
    expect(valid.tokens?.dark?.["--kf-accent"]).toBe("#66b2ff");

    expect(
      appearanceCustomThemeSchema.safeParse({
        id: "bad-canvas-zone",
        name: "错误画布预设",
        swatches: {
          light: ["#fff", "#eee", "#fff", "#2e63fa"],
          dark: ["#111", "#222", "#333", "#7ea2ff"],
        },
        zones: {
          canvas: { lightThemeId: "non-existent-canvas" },
        },
      }).success,
    ).toBe(false);
  });

  it("超出自定义主题数量上限时拒绝", () => {
    const tooMany = Array.from(
      { length: APPEARANCE_CUSTOM_THEMES_MAX + 1 },
      (_, index) => ({
        id: `custom-${index}`,
        name: `主题 ${index}`,
        swatches: {
          light: ["#fff", "#eee", "#fff", "#2e63fa"] as [
            string,
            string,
            string,
            string,
          ],
          dark: ["#111", "#222", "#333", "#7ea2ff"] as [
            string,
            string,
            string,
            string,
          ],
        },
      }),
    );
    expect(
      appearanceSettingsSchema.safeParse({ customThemes: tooMany }).success,
    ).toBe(false);
  });

  it("深度局部合并只改传入子项，保留其余维度与已保存的 customThemes", () => {
    const base = appearanceSettingsSchema.parse({
      lightThemeId: "warm-paper",
      darkThemeId: "swiss-grid",
      typography: { textFontFamily: "Inter", baseFontSizePx: 15 },
      customThemes: [
        {
          id: "studio-alt",
          name: "个人工作台",
          swatches: {
            light: ["#fafafa", "#f0f0f0", "#ffffff", "#2e63fa"],
            dark: ["#141517", "#1a1c20", "#22252b", "#7ea2ff"],
          },
        },
      ],
    });

    const merged = mergeAppearanceSettings(base, {
      layout: { sidebar: "rail", chatFlow: "cards" },
      canvasSync: { followWorkbench: false, overrideThemeId: "darkroom" },
    });

    expect(merged.lightThemeId).toBe("warm-paper");
    expect(merged.darkThemeId).toBe("swiss-grid");
    expect(merged.typography.textFontFamily).toBe("Inter");
    expect(merged.typography.baseFontSizePx).toBe(15);
    expect(merged.layout.sidebar).toBe("rail");
    expect(merged.layout.chatFlow).toBe("cards");
    expect(merged.layout.density).toBe("default");
    expect(merged.canvasSync).toEqual({
      followWorkbench: false,
      overrideThemeId: "darkroom",
    });
    expect(merged.customThemes).toHaveLength(1);
  });

  it("损坏或空数据库记录安全回落为默认外观配置", () => {
    expect(parseAppearanceSettings(null)).toEqual(DEFAULT_APPEARANCE_SETTINGS);
    expect(parseAppearanceSettings({ colorMode: "neon-purple" })).toEqual(
      DEFAULT_APPEARANCE_SETTINGS,
    );
  });
});
