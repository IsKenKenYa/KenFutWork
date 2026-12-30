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
    expect(root.getAttribute("data-kf-surface")).toBe("frosted");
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
    expect(root.getAttribute("data-kf-surface")).toBe("solid");
    expect(root.getAttribute("data-kf-neutral")).toBeNull();
    expect(root.style.getPropertyValue("--kf-primary")).toBe("");
  });

  it("液态玻璃使用明暗两套画布配色并保留工作台所选材质", () => {
    const glass = mergeAppearanceSettings(DEFAULT_APPEARANCE_SETTINGS, {
      lightThemeId: "liquid-glass",
      darkThemeId: "liquid-glass",
    });
    const root = document.createElement("div");
    for (const scheme of ["light", "dark"] as const) {
      applyAppearanceToDocument(glass, scheme, root);
      expect(root.dataset.kfPack).toBe("liquid-glass");
      expect(root.dataset.kfSurface).toBe("liquid");
      expect(resolveCanvasThemeId(glass, scheme)).toBe(
        scheme === "light" ? "paper" : "graphite",
      );
    }
  });

  it("自定义主题显式声明 liquid 表面时写入语义属性，未声明时继承基础风格包", () => {
    const customThemes = [
      {
        schemaVersion: 1 as const,
        id: "custom-liquid",
        name: "自定义液态",
        tagline: "表面材质测试",
        basePack: "kenfut-studio" as const,
        surface: "liquid" as const,
        swatches: {
          light: ["#eef1f5", "#eaeef4", "#ffffff", "#1c2432"] as const,
          dark: ["#0c0f15", "#11151e", "#1a212e", "#f4f7fb"] as const,
        },
      },
      {
        schemaVersion: 1 as const,
        id: "custom-inherit",
        name: "继承表面",
        tagline: "继承基础风格包表面",
        basePack: "frosted-glass" as const,
        swatches: {
          light: ["#eef3f8", "#e6eef6", "#fafcff", "#0a5ec2"] as const,
          dark: ["#0d131b", "#111924", "#192535", "#6cb6ff"] as const,
        },
      },
    ];
    const root = document.createElement("div");

    applyAppearanceToDocument(
      mergeAppearanceSettings(DEFAULT_APPEARANCE_SETTINGS, {
        lightThemeId: "custom-liquid",
        darkThemeId: "custom-liquid",
        customThemes,
      }),
      "light",
      root,
    );
    expect(root.getAttribute("data-kf-pack")).toBe("kenfut-studio");
    expect(root.getAttribute("data-kf-surface")).toBe("liquid");

    applyAppearanceToDocument(
      mergeAppearanceSettings(DEFAULT_APPEARANCE_SETTINGS, {
        lightThemeId: "custom-inherit",
        darkThemeId: "custom-inherit",
        customThemes,
      }),
      "light",
      root,
    );
    expect(root.getAttribute("data-kf-pack")).toBe("frosted-glass");
    expect(root.getAttribute("data-kf-surface")).toBe("frosted");

    applyAppearanceToDocument(
      mergeAppearanceSettings(DEFAULT_APPEARANCE_SETTINGS, {
        lightThemeId: "swiss-grid",
        darkThemeId: "swiss-grid",
      }),
      "light",
      root,
    );
    expect(root.getAttribute("data-kf-pack")).toBe("swiss-grid");
    expect(root.getAttribute("data-kf-surface")).toBe("solid");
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
      swatches: {
        light: ["#f5f2eb", "#ede8dc", "#fcfaf5", "#9a4408"],
        dark: ["#161412", "#1c1916", "#25211c", "#f5a623"],
      },
    });
    expect(importThemePackJson(exported).id).toBe("exported-pack");
    unregister();
  });
});
