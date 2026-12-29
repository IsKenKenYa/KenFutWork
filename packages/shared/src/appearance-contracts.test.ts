import { describe, expect, it } from "vitest";
import {
  APPEARANCE_CUSTOM_THEMES_MAX,
  APPEARANCE_FONT_SIZE_LIMITS,
  APPEARANCE_WALLPAPER_LIMITS,
  appearanceCustomThemeSchema,
  appearanceSettingsPatchSchema,
  appearanceSettingsSchema,
  DEFAULT_APPEARANCE_SETTINGS,
  DEFAULT_STYLE_PACK_ID,
  isSafeAppearanceWallpaperUrl,
  mergeAppearanceSettings,
  parseAppearanceSettings,
} from "./appearance-contracts.js";

describe("appearance-contracts", () => {
  it("主题可单独指定选择框的组件包，保留其余风格且拒绝脚本路径", () => {
    const theme = {
      id: "select-only",
      name: "下拉框",
      basePack: "zcode-classic",
      swatches: {
        light: ["#fff", "#eee", "#fff", "#111"],
        dark: ["#111", "#222", "#333", "#fff"],
      },
      components: { Select: "liquid-glass" },
    };
    const saved = appearanceSettingsPatchSchema.parse({
      customThemes: [theme],
    });
    expect(saved.customThemes?.[0].components).toEqual(theme.components);
    for (const components of [
      { Select: "../local.js" },
      { Other: "zcode-classic" },
    ]) {
      expect(
        appearanceCustomThemeSchema.safeParse({ ...theme, components }).success,
      ).toBe(false);
    }
  });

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

  it("字号越界与小数被拒绝，边界值 12 与 20 被接受", () => {
    expect(
      appearanceSettingsSchema.parse({
        typography: { baseFontSizePx: APPEARANCE_FONT_SIZE_LIMITS.min },
      }).typography.baseFontSizePx,
    ).toBe(12);
    expect(
      appearanceSettingsSchema.parse({
        typography: { baseFontSizePx: APPEARANCE_FONT_SIZE_LIMITS.max },
      }).typography.baseFontSizePx,
    ).toBe(20);

    for (const invalid of [11, 21, 14.5, Number.NaN]) {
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
      zonePacks: { sidebar: "swiss-grid", conversation: "warm-paper" },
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
    expect(merged.zonePacks).toEqual({
      sidebar: "swiss-grid",
      conversation: "warm-paper",
      canvas: null,
    });
    expect(merged.customThemes).toHaveLength(1);

    const clearedSidebarZone = mergeAppearanceSettings(merged, {
      zonePacks: { sidebar: null },
    });
    expect(clearedSidebarZone.zonePacks).toEqual({
      sidebar: null,
      conversation: "warm-paper",
      canvas: null,
    });
  });

  it("损坏或空数据库记录安全回落为默认外观配置", () => {
    expect(parseAppearanceSettings(null)).toEqual(DEFAULT_APPEARANCE_SETTINGS);
    expect(parseAppearanceSettings({ colorMode: "neon-purple" })).toEqual(
      DEFAULT_APPEARANCE_SETTINGS,
    );
  });

  it("壁纸配置校验安全 URL、强度与模糊边界，局部合并保留其余字段", () => {
    expect(isSafeAppearanceWallpaperUrl("https://example.test/bg.jpg")).toBe(
      true,
    );
    expect(isSafeAppearanceWallpaperUrl("/wallpapers/studio.webp")).toBe(true);
    for (const unsafe of [
      "javascript:alert(1)",
      "data:image/png;base64,AAAA",
      "//evil.example.test/x.png",
      'https://example.test/a.png")',
      "https://example.test/a.png;background:red",
    ]) {
      expect(isSafeAppearanceWallpaperUrl(unsafe)).toBe(false);
    }

    const base = appearanceSettingsSchema.parse({
      wallpaper: {
        kind: "preset",
        presetId: "prism-silk",
        opacity: 80,
        blurPx: 4,
      },
    });
    const merged = mergeAppearanceSettings(base, {
      wallpaper: { blurPx: 12 },
    });
    expect(merged.wallpaper).toEqual({
      kind: "preset",
      presetId: "prism-silk",
      customUrl: null,
      hasLocalImage: false,
      opacity: 80,
      blurPx: 12,
    });

    expect(
      appearanceSettingsPatchSchema.safeParse({
        wallpaper: { opacity: APPEARANCE_WALLPAPER_LIMITS.minOpacity - 1 },
      }).success,
    ).toBe(false);
    expect(
      appearanceSettingsPatchSchema.safeParse({
        wallpaper: { blurPx: APPEARANCE_WALLPAPER_LIMITS.maxBlurPx + 1 },
      }).success,
    ).toBe(false);
  });
});
