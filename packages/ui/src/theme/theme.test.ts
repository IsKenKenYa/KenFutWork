import {
  DEFAULT_APPEARANCE_SETTINGS,
  mergeAppearanceSettings,
} from "@kenfutwork/shared";
import { describe, expect, it } from "vitest";
import {
  evaluatePaletteContrast,
  getContrastRatio,
  pickReadableInk,
  WCAG_TEXT_CONTRAST_MIN,
  WCAG_UI_CONTRAST_MIN,
} from "./contrast.js";
import {
  applyAppearanceToDocument,
  buildAgentThemePrompt,
  buildZoneOverrideCss,
  evaluateResolvedThemeContrast,
  exportThemePackJson,
  importThemePackJson,
  migrateLegacyLocalAppearance,
  registerPluginTheme,
  resolveCanvasThemeId,
} from "./engine.js";
import { BUILTIN_STYLE_PACKS, CURATED_ACCENT_PRESETS } from "./style-packs.js";

describe("KenFut DesignSystem WCAG 对比度门禁", () => {
  for (const pack of BUILTIN_STYLE_PACKS) {
    for (const scheme of ["light", "dark"] as const) {
      it(`内置风格包 ${pack.id} (${scheme}) 全部核心语义色满足 WCAG 4.5:1 / 3:1`, () => {
        const report = evaluatePaletteContrast(pack.palettes[scheme]);
        const failures = report.checks.filter((item) => !item.passed);
        expect(
          failures,
          failures
            .map(
              (f) =>
                `${pack.id}/${scheme} ${f.pair}: ${f.ratio}:1 < ${f.minimum}:1 (${f.foreground} on ${f.background})`,
            )
            .join("\n"),
        ).toEqual([]);
        expect(report.passed).toBe(true);
      });
    }
  }

  it("所有精选强调色在浅色与深色主背景上满足 >= 3:1，且自动前景色 >= 4.5:1", () => {
    const lightBg = BUILTIN_STYLE_PACKS[0].palettes.light.background;
    const darkBg = BUILTIN_STYLE_PACKS[0].palettes.dark.background;

    for (const preset of CURATED_ACCENT_PRESETS) {
      expect(getContrastRatio(preset.light, lightBg)).toBeGreaterThanOrEqual(
        WCAG_UI_CONTRAST_MIN,
      );
      expect(getContrastRatio(preset.dark, darkBg)).toBeGreaterThanOrEqual(
        WCAG_UI_CONTRAST_MIN,
      );
      expect(
        getContrastRatio(pickReadableInk(preset.light), preset.light),
      ).toBeGreaterThanOrEqual(WCAG_TEXT_CONTRAST_MIN);
      expect(
        getContrastRatio(pickReadableInk(preset.dark), preset.dark),
      ).toBeGreaterThanOrEqual(WCAG_TEXT_CONTRAST_MIN);
    }
  });
});

describe("五维外观引擎 DOM 同步与迁移", () => {
  it("单帧写入全部 data-kf-* 属性，切换回内置风格包时清空动态覆写变量", () => {
    const root = document.createElement("div");
    const customSettings = mergeAppearanceSettings(
      DEFAULT_APPEARANCE_SETTINGS,
      {
        darkThemeId: "custom-ocean",
        neutralPalette: "slate",
        accentOverride: "#6cb6ff",
        typography: {
          textFontFamily: "Inter, sans-serif",
          codeFontFamily: "JetBrains Mono",
          baseFontSizePx: 15,
        },
        geometry: {
          radius: "sharp",
          borderStyle: "contrast",
          motion: "reduced",
        },
        layout: {
          density: "compact",
          sidebar: "rail",
          chatFlow: "cards",
          panelChrome: "floating",
        },
        customThemes: [
          {
            schemaVersion: 1,
            id: "custom-ocean",
            name: "深海自定",
            tagline: "自定义测试",
            basePack: "frosted-glass",
            swatches: {
              light: ["#eef3f8", "#e6eef6", "#ffffff", "#0a5ec2"],
              dark: ["#0d131b", "#111924", "#192535", "#6cb6ff"],
            },
          },
        ],
      },
    );

    applyAppearanceToDocument(customSettings, "dark", root);

    expect(root.classList.contains("dark")).toBe(true);
    expect(root.getAttribute("data-kf-pack")).toBe("frosted-glass");
    expect(root.getAttribute("data-kf-neutral")).toBe("slate");
    expect(root.getAttribute("data-kf-radius")).toBe("sharp");
    expect(root.getAttribute("data-kf-border")).toBe("contrast");
    expect(root.getAttribute("data-kf-motion")).toBe("reduced");
    expect(root.getAttribute("data-kf-density")).toBe("compact");
    expect(root.getAttribute("data-kf-sidebar")).toBe("rail");
    expect(root.getAttribute("data-kf-chat")).toBe("cards");
    expect(root.getAttribute("data-kf-chrome")).toBe("floating");
    expect(root.style.getPropertyValue("--kf-primary")).toBe("#6cb6ff");
    expect(root.style.getPropertyValue("--ui-font-size")).toBe("15px");

    applyAppearanceToDocument(DEFAULT_APPEARANCE_SETTINGS, "light", root);
    expect(root.classList.contains("dark")).toBe(false);
    expect(root.getAttribute("data-kf-pack")).toBe("kenfut-studio");
    expect(root.getAttribute("data-kf-neutral")).toBeNull();
    expect(root.style.getPropertyValue("--kf-primary")).toBe("");
  });

  it("支持画布跟随工作台与独立覆写两种模式", () => {
    const swiss = mergeAppearanceSettings(DEFAULT_APPEARANCE_SETTINGS, {
      lightThemeId: "swiss-grid",
      darkThemeId: "warm-paper",
    });
    expect(resolveCanvasThemeId(swiss, "light")).toBe("swiss");
    expect(resolveCanvasThemeId(swiss, "dark")).toBe("darkroom");

    const independent = mergeAppearanceSettings(swiss, {
      canvasSync: { followWorkbench: false, overrideThemeId: "riso" },
    });
    expect(resolveCanvasThemeId(independent, "dark")).toBe("riso");
  });

  it("兼容迁移旧版 localStorage 缓存并支持插件注册与 JSON 往返", () => {
    const store = new Map<string, string>([
      ["theme", "dark"],
      ["kenfutwork-ui-theme", "nordic-slate"],
      [
        "kenfutwork-ui-layout",
        JSON.stringify({ radius: "soft", density: "compact" }),
      ],
    ]);
    const migrated = migrateLegacyLocalAppearance({
      getItem: (key) => store.get(key) ?? null,
    });
    expect(migrated?.colorMode).toBe("dark");
    expect(migrated?.darkThemeId).toBe("kenfut-studio");
    expect(migrated?.neutralPalette).toBe("slate");
    expect(migrated?.accentOverride).toBe("#2563eb");
    expect(migrated?.geometry.radius).toBe("soft");
    expect(migrated?.layout.density).toBe("compact");

    const unregister = registerPluginTheme({
      schemaVersion: 1,
      id: "plugin-carbon",
      name: "插件碳灰",
      tagline: "扩展测试",
      basePack: "swiss-grid",
      swatches: {
        light: ["#ffffff", "#f4f4f4", "#ffffff", "#c92a20"],
        dark: ["#101010", "#161616", "#1f1f1f", "#ff6b57"],
      },
    });
    const exported = exportThemePackJson({
      schemaVersion: 1,
      id: "exported-pack",
      name: "导出包",
      tagline: "测试",
      basePack: "warm-paper",
      surface: "frosted",
      swatches: {
        light: ["#f5f2eb", "#ede8dc", "#fcfaf5", "#9a4408"],
        dark: ["#161412", "#1c1916", "#25211c", "#f5a623"],
      },
      zones: {
        global: { light: { "--kf-primary": "#7a3606" } },
        sidebar: { light: { "--kf-sidebar": "#eae3d5" } },
        canvas: { lightThemeId: "paper", darkThemeId: "darkroom" },
      },
    });
    const imported = importThemePackJson(exported);
    expect(imported.id).toBe("exported-pack");
    expect(imported.surface).toBe("frosted");
    expect(imported.zones?.canvas?.darkThemeId).toBe("darkroom");

    const zonedSettings = mergeAppearanceSettings(DEFAULT_APPEARANCE_SETTINGS, {
      lightThemeId: imported.id,
      darkThemeId: imported.id,
      customThemes: [imported],
    });
    const zonedRoot = document.createElement("div");
    applyAppearanceToDocument(zonedSettings, "light", zonedRoot);
    expect(zonedRoot.style.getPropertyValue("--kf-primary")).toBe("#7a3606");
    expect(zonedRoot.getAttribute("data-kf-surface")).toBe("frosted");
    expect(resolveCanvasThemeId(zonedSettings, "dark")).toBe("darkroom");

    // 切换回内置包时清除 data-kf-surface
    applyAppearanceToDocument(DEFAULT_APPEARANCE_SETTINGS, "light", zonedRoot);
    expect(zonedRoot.getAttribute("data-kf-surface")).toBeNull();

    // zones.global 引入低对比度配色时，真实对比度评估必须报失败
    const lowContrastSettings = mergeAppearanceSettings(
      DEFAULT_APPEARANCE_SETTINGS,
      {
        lightThemeId: "low-contrast-zone",
        customThemes: [
          {
            schemaVersion: 1,
            id: "low-contrast-zone",
            name: "低对比测试",
            tagline: "测试",
            basePack: "warm-paper",
            swatches: {
              light: ["#f5f2eb", "#ede8dc", "#fcfaf5", "#9a4408"],
              dark: ["#161412", "#1c1916", "#25211c", "#f5a623"],
            },
            zones: {
              global: {
                light: {
                  "--kf-bg": "#ffffff",
                  "--kf-fg": "#ffffff",
                },
              },
            },
          },
        ],
      },
    );
    const lowContrastReport = evaluateResolvedThemeContrast(
      lowContrastSettings,
      "light",
    );
    expect(lowContrastReport.passed).toBe(false);

    // 未知的画布预设 ID 在运行时回落到基础包的默认画布映射
    const invalidCanvasSettings = {
      ...DEFAULT_APPEARANCE_SETTINGS,
      lightThemeId: "swiss-custom",
      customThemes: [
        {
          schemaVersion: 1 as const,
          id: "swiss-custom",
          name: "瑞士变种",
          tagline: "测试",
          basePack: "swiss-grid" as const,
          swatches: {
            light: ["#ffffff", "#f5f5f5", "#ffffff", "#c92a20"] as [
              string,
              string,
              string,
              string,
            ],
            dark: ["#0e0e0e", "#141414", "#1a1a1a", "#ff6b57"] as [
              string,
              string,
              string,
              string,
            ],
          },
          zones: {
            canvas: {
              lightThemeId: "typo-canvas" as never,
            },
          },
        },
      ],
    };
    expect(resolveCanvasThemeId(invalidCanvasSettings, "light")).toBe("swiss");

    const prompt = buildAgentThemePrompt({
      basePackId: "liquid-glass",
      basePackName: "液态玻璃",
      requirement: "浅雾白搭配青灰点缀",
    });
    expect(prompt).toContain("liquid-glass");
    expect(prompt).toContain("zones");
    expect(prompt).toContain("4.5:1");
    unregister();
  });

  it("启用壁纸时同步 data-kf-wallpaper 属性与强度/模糊变量，关闭壁纸时彻底清理", () => {
    const root = document.createElement("div");
    const withWallpaper = mergeAppearanceSettings(DEFAULT_APPEARANCE_SETTINGS, {
      wallpaper: {
        kind: "preset",
        presetId: "prism-silk",
        opacity: 75,
        blurPx: 8,
      },
    });

    applyAppearanceToDocument(withWallpaper, "dark", root);
    expect(root.getAttribute("data-kf-wallpaper")).toBe("active");
    expect(root.getAttribute("data-kf-wallpaper-kind")).toBe("preset");
    expect(root.getAttribute("data-kf-wallpaper-id")).toBe("preset:prism-silk");
    expect(root.style.getPropertyValue("--kf-wallpaper-opacity")).toBe("0.75");
    expect(root.style.getPropertyValue("--kf-wallpaper-blur")).toBe("8px");

    // 切换不同预设（同强度/同模糊）时变更 data-kf-wallpaper-id，驱动 WebGL2 引擎立即刷新折射纹理
    const switchedPreset = mergeAppearanceSettings(withWallpaper, {
      wallpaper: { presetId: "aurora-mist" },
    });
    applyAppearanceToDocument(switchedPreset, "dark", root);
    expect(root.getAttribute("data-kf-wallpaper-id")).toBe(
      "preset:aurora-mist",
    );

    applyAppearanceToDocument(DEFAULT_APPEARANCE_SETTINGS, "dark", root);
    expect(root.getAttribute("data-kf-wallpaper")).toBeNull();
    expect(root.getAttribute("data-kf-wallpaper-kind")).toBeNull();
    expect(root.getAttribute("data-kf-wallpaper-id")).toBeNull();
    expect(root.style.getPropertyValue("--kf-wallpaper-opacity")).toBe("");
    expect(root.style.getPropertyValue("--kf-wallpaper-blur")).toBe("");
  });

  it("自定义主题显式覆盖 surface 为 solid 时同步清理遗留的 data-ui-theme 玻璃属性", () => {
    const root = document.createElement("div");
    root.setAttribute("data-ui-theme", "liquid-glass");
    const solidOnLiquid = mergeAppearanceSettings(DEFAULT_APPEARANCE_SETTINGS, {
      lightThemeId: "solid-on-liquid",
      customThemes: [
        {
          schemaVersion: 1,
          id: "solid-on-liquid",
          name: "实色覆盖液态基包",
          tagline: "验证旧玻璃属性清理",
          basePack: "liquid-glass",
          surface: "solid",
          swatches: {
            light: ["#f8f8f8", "#f0f0f0", "#ffffff", "#2563eb"],
            dark: ["#111111", "#1a1a1a", "#222222", "#60a5fa"],
          },
        },
      ],
    });

    applyAppearanceToDocument(solidOnLiquid, "light", root);
    expect(root.getAttribute("data-kf-pack")).toBe("liquid-glass");
    expect(root.getAttribute("data-kf-surface")).toBe("solid");
    expect(root.getAttribute("data-ui-theme")).toBeNull();

    root.setAttribute("data-ui-theme", "frosted-glass");
    applyAppearanceToDocument(solidOnLiquid, "light", root);
    expect(root.getAttribute("data-ui-theme")).toBeNull();
  });

  it("支持分区混搭（zonePacks）与自定义主题 zones.sidebar / zones.conversation / zones.icons 注入与清理", () => {
    const root = document.createElement("div");
    const mixSettings = mergeAppearanceSettings(DEFAULT_APPEARANCE_SETTINGS, {
      lightThemeId: "zoned-custom",
      zonePacks: {
        sidebar: "swiss-grid",
        conversation: "warm-paper",
        canvas: "swiss-grid",
      },
      customThemes: [
        {
          schemaVersion: 1,
          id: "zoned-custom",
          name: "分区自定义",
          tagline: "测试分区注入",
          basePack: "kenfut-studio",
          swatches: {
            light: ["#f7f8fa", "#eff1f5", "#ffffff", "#2e63fa"],
            dark: ["#111317", "#15181f", "#1b2029", "#7ea2ff"],
          },
          zones: {
            sidebar: { light: { "--kf-sidebar": "#e8edf5" } },
            conversation: { light: { "--kf-bg": "#faf8f3" } },
            icons: "thin",
          },
        },
      ],
    });

    const css = buildZoneOverrideCss(mixSettings, "light");
    expect(css).toContain('[data-kf-zone="sidebar"]');
    expect(css).toContain("--kf-sidebar: #e8edf5");
    expect(css).toContain('[data-kf-zone="conversation"]');
    expect(css).toContain("--kf-bg: #faf8f3");
    expect(resolveCanvasThemeId(mixSettings, "light")).toBe("swiss");

    applyAppearanceToDocument(mixSettings, "light", root);
    expect(root.getAttribute("data-kf-icon-pack")).toBe("thin");
    const styleEl = document.getElementById("kf-zone-overrides");
    expect(styleEl?.textContent).toContain("--kf-sidebar: #e8edf5");
    expect(styleEl?.textContent).toContain("--kf-bg: #faf8f3");

    // 切回默认主题后清空分区样式与图标属性
    applyAppearanceToDocument(DEFAULT_APPEARANCE_SETTINGS, "light", root);
    expect(root.getAttribute("data-kf-icon-pack")).toBeNull();
    expect(document.getElementById("kf-zone-overrides")).toBeNull();
  });

  it("对比度评估纳入中性灰阶覆写与分区背景/正文色", () => {
    const lowContrastZone = mergeAppearanceSettings(
      DEFAULT_APPEARANCE_SETTINGS,
      {
        lightThemeId: "low-conv-zone",
        customThemes: [
          {
            schemaVersion: 1,
            id: "low-conv-zone",
            name: "低对比对话区",
            tagline: "验证对话分区对比度",
            basePack: "kenfut-studio",
            swatches: {
              light: ["#f7f8fa", "#eff1f5", "#ffffff", "#2e63fa"],
              dark: ["#111317", "#15181f", "#1b2029", "#7ea2ff"],
            },
            zones: {
              conversation: {
                light: {
                  "--kf-bg": "#f5f5f5",
                  "--kf-fg": "#e5e5e5",
                },
              },
            },
          },
        ],
      },
    );
    expect(evaluateResolvedThemeContrast(lowContrastZone, "light").passed).toBe(
      false,
    );

    const neutralPure = mergeAppearanceSettings(DEFAULT_APPEARANCE_SETTINGS, {
      neutralPalette: "pure",
    });
    expect(evaluateResolvedThemeContrast(neutralPure, "dark").passed).toBe(
      true,
    );
  });
});
