import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  type AppearanceSettings,
  DEFAULT_APPEARANCE_SETTINGS,
} from "@kenfutwork/shared";
import { AppearanceProvider, useAppearance } from "@kenfutwork/ui";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ThemeProvider } from "next-themes";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ZCodeIntlProvider } from "../src/components/workbench/zcode/i18n/IntlProvider";
import { DEFAULT_CODE_PREVIEW_SETTINGS } from "../src/components/workbench/zcode/lib/codePreviewSettings";
import { UI_FONT_SIZE_STORAGE_KEY } from "../src/components/workbench/zcode/lib/uiFontSize";
import { AppearanceSectionContent } from "../src/components/workbench/zcode/settingsCodePreview";
import { applyTheme } from "../src/components/workbench/zcode/useTheme";
import { AppearanceBridge } from "../src/lib/instance-theme";
import { THEME_BOOTSTRAP_SCRIPT } from "../src/lib/theme-bootstrap";
import {
  DEFAULT_UI_THEME_ID,
  deleteCustomUiTheme,
  exportUiThemeJson,
  getActiveUiThemeId,
  getUiTheme,
  importUiThemeJson,
  normalizeFontFamily,
  registerUiTheme,
  saveCustomUiTheme,
  setActiveUiThemeId,
  setUiFontPreferences,
  setUiLayoutPreferences,
  UI_CUSTOM_THEMES_STORAGE_KEY,
  UI_FONT_STORAGE_KEY,
  UI_LAYOUT_STORAGE_KEY,
  UI_THEME_STORAGE_KEY,
  unregisterUiTheme,
} from "../src/lib/ui-themes";

beforeEach(() => {
  window.localStorage.clear();
  document.documentElement.className = "";
  document.documentElement.removeAttribute("data-ui-theme");
  document.documentElement.removeAttribute("style");
  if (!window.matchMedia) {
    vi.stubGlobal(
      "matchMedia",
      vi.fn(() => ({
        matches: true,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      })),
    );
  }
});

afterEach(() => {
  cleanup();
  unregisterUiTheme("cyber-mint");
  setActiveUiThemeId(DEFAULT_UI_THEME_ID);
  setUiFontPreferences({ textFontFamily: "", codeFontFamily: "" });
  setUiLayoutPreferences({ radius: "default", density: "default" });
  window.localStorage.clear();
  vi.unstubAllGlobals();
});

describe("ui-themes extensible skin system", () => {
  it("默认主题保持 zcode 且不写入 data-ui-theme，切换内置皮肤即时更新根属性与持久化", () => {
    applyTheme("zai-dark");
    expect(getActiveUiThemeId()).toBe("zcode");
    expect(document.documentElement.getAttribute("data-ui-theme")).toBeNull();
    expect(document.documentElement.classList.contains("theme-zai-dark")).toBe(
      true,
    );

    setActiveUiThemeId("deepseek-harness");
    expect(getActiveUiThemeId()).toBe("deepseek-harness");
    expect(document.documentElement.getAttribute("data-ui-theme")).toBe(
      "deepseek-harness",
    );
    expect(window.localStorage.getItem(UI_THEME_STORAGE_KEY)).toBe(
      "deepseek-harness",
    );

    setActiveUiThemeId("zcode");
    expect(document.documentElement.getAttribute("data-ui-theme")).toBeNull();
    expect(window.localStorage.getItem(UI_THEME_STORAGE_KEY)).toBeNull();
  });

  it("支持插件注册自定义主题、随明暗切换令牌并在卸载后安全回退，且拦截非法变量", () => {
    expect(() =>
      registerUiTheme({
        id: "zcode",
        name: "非法覆盖",
        tagline: "覆盖内置",
        swatches: {
          light: ["#fff", "#fff", "#fff", "#000"],
          dark: ["#000", "#000", "#000", "#fff"],
        },
      }),
    ).toThrow("禁止覆盖内置主题");

    expect(() =>
      registerUiTheme({
        id: "bad-token-theme",
        name: "危险变量",
        tagline: "注入",
        swatches: {
          light: ["#fff", "#fff", "#fff", "#000"],
          dark: ["#000", "#000", "#000", "#fff"],
        },
        tokens: {
          light: { "--color-primary": "red; background: url(javascript:x)" },
        },
      }),
    ).toThrow("无效的主题 CSS 变量值");

    const dispose = registerUiTheme({
      id: "cyber-mint",
      name: "赛博薄荷",
      tagline: "插件青绿配色",
      swatches: {
        light: ["#f2fbf8", "#e4f6f0", "#ffffff", "#059669"],
        dark: ["#0c1714", "#11221d", "#162d26", "#34d399"],
      },
      tokens: {
        light: { "--color-primary": "#059669" },
        dark: { "--color-primary": "#34d399" },
      },
    });

    applyTheme("zai-dark");
    setActiveUiThemeId("cyber-mint");
    expect(document.documentElement.getAttribute("data-ui-theme")).toBe(
      "cyber-mint",
    );
    expect(
      document.documentElement.style.getPropertyValue("--color-primary"),
    ).toBe("#34d399");

    applyTheme("zai-light");
    expect(
      document.documentElement.style.getPropertyValue("--color-primary"),
    ).toBe("#059669");

    dispose();
    expect(document.documentElement.getAttribute("data-ui-theme")).toBeNull();
    expect(
      document.documentElement.style.getPropertyValue("--color-primary"),
    ).toBe("");
  });

  it.each([
    ["17", "17px"],
    ["9", "12px"],
    ["24", "20px"],
    ["invalid", "14px"],
  ])("首屏按界面字号设置 %s 显示，切换配色保持字号", (stored, size) => {
    window.localStorage.setItem(UI_FONT_SIZE_STORAGE_KEY, stored);
    // biome-ignore lint/security/noGlobalEval: 与 Next 首屏使用同一段内联脚本。
    window.eval(THEME_BOOTSTRAP_SCRIPT);
    const root = document.documentElement;
    expect(root.style.getPropertyValue("--ui-font-size")).toBe(size);
    setActiveUiThemeId("warm-paper");
    expect(root.style.getPropertyValue("--ui-font-size")).toBe(size);
  });

  it("自定义字体列表自动规范化并支持首屏脚本恢复皮肤与字体", () => {
    expect(
      normalizeFontFamily('Inter, "PingFang SC", sans-serif, bad;font'),
    ).toBe('"Inter", "PingFang SC", sans-serif, "badfont"');

    setUiFontPreferences({
      textFontFamily: "PingFang SC, sans-serif",
      codeFontFamily: "JetBrains Mono, monospace",
    });
    expect(
      document.documentElement.style.getPropertyValue("--kenfutwork-font-sans"),
    ).toBe('"PingFang SC", sans-serif');
    expect(
      document.documentElement.style.getPropertyValue("--kenfutwork-font-mono"),
    ).toBe('"JetBrains Mono", monospace');
    expect(window.localStorage.getItem(UI_FONT_STORAGE_KEY)).toContain(
      "JetBrains Mono",
    );

    // 验证首帧引导脚本能同步恢复已保存皮肤和字体变量。
    document.documentElement.removeAttribute("data-ui-theme");
    document.documentElement.removeAttribute("style");
    window.localStorage.setItem("theme", "dark");
    window.localStorage.setItem(UI_THEME_STORAGE_KEY, "deepseek-harness");
    // biome-ignore lint/security/noGlobalEval: 验证首屏内联引导脚本对 documentElement 的同步执行效果。
    window.eval(THEME_BOOTSTRAP_SCRIPT);
    expect(document.documentElement.getAttribute("data-ui-theme")).toBe(
      "deepseek-harness",
    );
    expect(
      document.documentElement.style.getPropertyValue("--kenfutwork-font-sans"),
    ).toBe('"PingFang SC", sans-serif');
  });

  it("外观设置页展示内置与插件皮肤卡片，支持一键换肤和展开字体设置", async () => {
    const onThemeChange = vi.fn();
    registerUiTheme({
      id: "cyber-mint",
      name: "赛博薄荷",
      tagline: "插件青绿配色",
      tokens: {
        light: { "--color-primary": "#027257" },
        dark: { "--color-primary": "#52e3b1", "--color-border": "#334455" },
      },
      swatches: {
        light: ["#f2fbf8", "#e4f6f0", "#ffffff", "#059669"],
        dark: ["#0c1714", "#11221d", "#162d26", "#34d399"],
      },
    });

    render(
      <ZCodeIntlProvider initialLocale="zh-CN">
        <AppearanceSectionContent
          codePreviewSettings={DEFAULT_CODE_PREVIEW_SETTINGS}
          setCodePreviewSettings={vi.fn()}
          theme="zai-dark"
          setTheme={onThemeChange}
          uiFontSizePx={14}
          setUiFontSizePx={vi.fn()}
        />
      </ZCodeIntlProvider>,
    );

    expect(screen.getByTestId("ui-theme-card-zcode")).toBeTruthy();
    expect(screen.getByTestId("ui-theme-card-kenfut-studio")).toBeTruthy();
    expect(screen.getByTestId("ui-theme-card-deepseek-harness")).toBeTruthy();
    expect(screen.getByTestId("ui-theme-card-liquid-glass")).toBeTruthy();
    expect(screen.getByTestId("ui-theme-card-cyber-mint")).toBeTruthy();
    expect(screen.getByText("插件")).toBeTruthy();
    expect(
      screen.getByRole("link", { name: "组件预览" }).getAttribute("href"),
    ).toBe("/design-system");

    // 切换至可选液态玻璃主题，同时写入 data-ui-theme 与 data-kf-pack
    await userEvent.click(screen.getByTestId("ui-theme-card-liquid-glass"));
    expect(document.documentElement.getAttribute("data-ui-theme")).toBe(
      "liquid-glass",
    );
    expect(document.documentElement.getAttribute("data-kf-pack")).toBe(
      "liquid-glass",
    );

    await userEvent.click(screen.getByTestId("ui-theme-card-cyber-mint"));
    await userEvent.click(screen.getByRole("button", { name: "新建主题" }));
    await userEvent.click(screen.getByRole("button", { name: "保存并应用" }));
    const copy = getUiTheme(getActiveUiThemeId());
    expect(copy?.source).toBe("custom");
    expect(copy?.tokens?.light?.["--color-primary"]).toBe("#027257");
    expect(copy?.tokens?.dark?.["--color-primary"]).toBe("#52e3b1");
    await userEvent.click(
      screen.getByRole("button", { name: "编辑 我的主题" }),
    );
    await userEvent.click(screen.getByRole("button", { name: "松石青" }));
    await userEvent.click(screen.getByRole("button", { name: "保存并应用" }));
    expect(getUiTheme(getActiveUiThemeId())?.tokens?.dark).toMatchObject({
      "--color-primary": "#22d3ee",
      "--color-border": "#334455",
    });

    await userEvent.click(screen.getByTestId("ui-theme-card-deepseek-harness"));
    expect(document.documentElement.getAttribute("data-ui-theme")).toBe(
      "deepseek-harness",
    );

    await userEvent.click(screen.getByRole("button", { name: "更多字体设置" }));
    const textFontInput = screen.getByLabelText("正文字体");
    fireEvent.change(textFontInput, { target: { value: "LXGW WenKai" } });
    fireEvent.blur(textFontInput);
    expect(
      document.documentElement.style.getPropertyValue("--kenfutwork-font-sans"),
    ).toBe('"LXGW WenKai"');

    // 跨标签 storage 事件同步更新 DOM 皮肤与卡片状态。
    window.localStorage.setItem(UI_THEME_STORAGE_KEY, "warm-paper");
    fireEvent(
      window,
      new StorageEvent("storage", {
        key: UI_THEME_STORAGE_KEY,
        newValue: "warm-paper",
      }),
    );
    expect(document.documentElement.getAttribute("data-ui-theme")).toBe(
      "warm-paper",
    );

    // 清空自定义字体会移除 CSS 变量与 localStorage 键。
    fireEvent.change(textFontInput, { target: { value: "" } });
    fireEvent.blur(textFontInput);
    expect(
      document.documentElement.style.getPropertyValue("--kenfutwork-font-sans"),
    ).toBe("");
    expect(window.localStorage.getItem(UI_FONT_STORAGE_KEY)).toBeNull();
  });

  it("非对称插件令牌切换无残留、延迟注册插件自动生效，且首屏静态背景色切换后被清除", () => {
    // 1. 模拟刷新前已选插件主题，但刷新后插件尚未完成注册。
    window.localStorage.setItem(UI_THEME_STORAGE_KEY, "cyber-mint");
    applyTheme("zai-dark");
    expect(document.documentElement.getAttribute("data-ui-theme")).toBeNull();
    expect(window.localStorage.getItem(UI_THEME_STORAGE_KEY)).toBe(
      "cyber-mint",
    );

    // 插件延迟注册后自动生效，且 dark 独有变量切换到 light 或内置皮肤时彻底清除。
    const dispose = registerUiTheme({
      id: "cyber-mint",
      name: "赛博薄荷",
      tagline: "插件主题",
      swatches: {
        light: ["#f2fbf8", "#e4f6f0", "#ffffff", "#059669"],
        dark: ["#0c1714", "#11221d", "#162d26", "#34d399"],
      },
      tokens: {
        light: { "--color-primary": "#059669" },
        dark: {
          "--color-primary": "#34d399",
          "--color-accent": "#064e3b",
        },
      },
    });
    expect(document.documentElement.getAttribute("data-ui-theme")).toBe(
      "cyber-mint",
    );
    expect(
      document.documentElement.style.getPropertyValue("--color-accent"),
    ).toBe("#064e3b");

    applyTheme("zai-light");
    expect(
      document.documentElement.style.getPropertyValue("--color-accent"),
    ).toBe("");
    expect(
      document.documentElement.style.getPropertyValue("--color-primary"),
    ).toBe("#059669");

    // 切换内置皮肤时清除所有插件内联变量与首屏静态 background-color。
    document.documentElement.style.backgroundColor = "#151517";
    setActiveUiThemeId("deepseek-harness");
    expect(document.documentElement.style.backgroundColor).toBe("");
    expect(
      document.documentElement.style.getPropertyValue("--color-primary"),
    ).toBe("");
    expect(document.documentElement.getAttribute("data-ui-theme")).toBe(
      "deepseek-harness",
    );
    dispose();
  });

  it("支持创建/导入/导出/删除用户自定义主题以及圆角与密度切换，首屏脚本同步恢复", async () => {
    applyTheme("zai-dark");
    const created = saveCustomUiTheme({
      id: "midnight-violet",
      name: "午夜星紫",
      swatches: {
        light: ["#f8f7fc", "#efedf8", "#ffffff", "#7c3aed"],
        dark: ["#12101a", "#1a1726", "#241f36", "#a78bfa"],
      },
    });
    expect(created.source).toBe("custom");
    expect(getActiveUiThemeId()).toBe("midnight-violet");
    expect(document.documentElement.getAttribute("data-ui-theme")).toBe(
      "midnight-violet",
    );
    expect(
      document.documentElement.style.getPropertyValue("--color-primary"),
    ).toBe("#a78bfa");
    expect(window.localStorage.getItem(UI_CUSTOM_THEMES_STORAGE_KEY)).toContain(
      "午夜星紫",
    );

    const exported = exportUiThemeJson("midnight-violet");
    expect(exported).toContain("midnight-violet");

    setUiLayoutPreferences({ radius: "soft", density: "compact" });
    expect(document.documentElement.getAttribute("data-ui-radius")).toBe(
      "soft",
    );
    expect(document.documentElement.getAttribute("data-ui-density")).toBe(
      "compact",
    );
    expect(window.localStorage.getItem(UI_LAYOUT_STORAGE_KEY)).toContain(
      "soft",
    );

    // 首帧引导脚本恢复自定义主题底色与圆角/密度属性。
    document.documentElement.removeAttribute("data-ui-theme");
    document.documentElement.removeAttribute("data-ui-radius");
    document.documentElement.removeAttribute("data-ui-density");
    document.documentElement.removeAttribute("style");
    window.localStorage.setItem("theme", "dark");
    // biome-ignore lint/security/noGlobalEval: 验证首屏引导脚本同步恢复自定义皮肤与布局属性。
    window.eval(THEME_BOOTSTRAP_SCRIPT);
    expect(document.documentElement.getAttribute("data-ui-theme")).toBe(
      "midnight-violet",
    );
    expect(document.documentElement.getAttribute("data-ui-radius")).toBe(
      "soft",
    );
    expect(document.documentElement.getAttribute("data-ui-density")).toBe(
      "compact",
    );

    // JSON 导入自动创建并激活新皮肤；删除后回退默认 zcode。
    const imported = importUiThemeJson(
      JSON.stringify({
        id: "forest-green",
        name: "森野翠绿",
        swatches: {
          light: ["#f3faf5", "#e6f4ea", "#ffffff", "#15803d"],
          dark: ["#0e1712", "#14221a", "#1c2e24", "#4ade80"],
        },
      }),
    );
    expect(imported.id).toBe("forest-green");
    expect(getActiveUiThemeId()).toBe("forest-green");

    deleteCustomUiTheme("forest-green");
    expect(getActiveUiThemeId()).toBe("zcode");
    expect(document.documentElement.getAttribute("data-ui-theme")).toBeNull();
    deleteCustomUiTheme("midnight-violet");

    // 验证「外观」页新建主题弹窗与圆角/密度按钮交互。
    const appearance = (theme: "zai-dark" | "zai-light") => (
      <ZCodeIntlProvider initialLocale="zh-CN">
        <AppearanceSectionContent
          codePreviewSettings={DEFAULT_CODE_PREVIEW_SETTINGS}
          setCodePreviewSettings={vi.fn()}
          theme={theme}
          setTheme={vi.fn()}
          uiFontSizePx={14}
          setUiFontSizePx={vi.fn()}
        />
      </ZCodeIntlProvider>
    );
    const { rerender } = render(appearance("zai-dark"));
    await userEvent.click(screen.getByRole("button", { name: "紧致" }));
    expect(document.documentElement.getAttribute("data-ui-radius")).toBe(
      "compact",
    );
    await userEvent.click(screen.getByTestId("ui-theme-card-warm-paper"));
    await userEvent.click(screen.getByRole("button", { name: "新建主题" }));
    const studio = await screen.findByTestId("custom-theme-studio-dialog");
    expect(screen.getByLabelText("强调色")).toHaveProperty("value", "#f59e0b");
    await userEvent.click(screen.getByRole("button", { name: "极光青" }));
    fireEvent.change(screen.getByLabelText("主题名称"), {
      target: { value: "海盐蓝" },
    });
    await userEvent.click(screen.getByRole("button", { name: "保存并应用" }));
    expect(studio).toBeTruthy();
    expect(screen.getByText("海盐蓝")).toBeTruthy();
    const selected = getActiveUiThemeId();
    expect(getUiTheme(selected)?.swatches).toEqual({
      light: ["#f7f4ee", "#eee9df", "#fcfbf8", "#b45309"],
      dark: ["#171513", "#1d1a17", "#27231f", "#2dd4bf"],
    });
    await userEvent.click(screen.getByTestId("ui-theme-card-zcode"));
    await userEvent.click(screen.getByTestId(`ui-theme-card-${selected}`));
    expect(
      document.documentElement.style.getPropertyValue("--color-primary"),
    ).toBe("#2dd4bf");
    applyTheme("zai-light");
    rerender(appearance("zai-light"));
    expect(
      document.documentElement.style.getPropertyValue("--color-primary"),
    ).toBe("#b45309");
    await userEvent.click(screen.getByRole("button", { name: "编辑 海盐蓝" }));
    expect(screen.getByLabelText("强调色")).toHaveProperty("value", "#b45309");
    const jsonTab = screen.getByRole("tab", { name: "导入导出 JSON" });
    await userEvent.click(jsonTab);
    const draft = JSON.stringify({ name: "待编辑", tagline: "保留手填内容" });
    fireEvent.change(screen.getByLabelText("主题 JSON"), {
      target: { value: draft },
    });
    await userEvent.click(screen.getByRole("tab", { name: "可视化配色" }));
    await userEvent.click(screen.getByRole("button", { name: "松石青" }));
    await userEvent.click(jsonTab);
    expect(screen.getByLabelText("主题 JSON")).toHaveProperty("value", draft);
    await userEvent.click(screen.getByRole("tab", { name: "可视化配色" }));
    fireEvent.change(screen.getByLabelText("强调色"), {
      target: { value: "#12" },
    });
    await userEvent.click(screen.getByRole("button", { name: "保存并应用" }));
    expect(screen.getByRole("alert").textContent).toContain("强调色");
    await userEvent.click(screen.getByRole("button", { name: "取消" }));
    expect(getUiTheme(selected)?.swatches.dark[3]).toBe("#2dd4bf");
    expect(getUiTheme(selected)?.swatches.light[3]).toBe("#b45309");
    await userEvent.click(screen.getByRole("button", { name: "导入 JSON" }));
    expect(screen.getByLabelText("主题 JSON")).toHaveProperty("value", "");
    await userEvent.click(screen.getByRole("tab", { name: "可视化配色" }));
    await userEvent.click(screen.getByRole("button", { name: "翡翠绿" }));
    await userEvent.click(screen.getByRole("tab", { name: "导入导出 JSON" }));
    const json = screen.getByLabelText<HTMLTextAreaElement>("主题 JSON");
    expect(JSON.parse(json.value).swatches.light[3]).toBe("#16a34a");
  });

  it("从液态玻璃切换回存量皮肤时清除 data-kf-pack、重置已保存风格包并在重载首帧不复现液态玻璃", async () => {
    const persisted: Array<{ lightThemeId?: string; darkThemeId?: string }> =
      [];
    render(
      <AppearanceProvider
        onPersist={(next) => {
          persisted.push({
            lightThemeId: next.lightThemeId,
            darkThemeId: next.darkThemeId,
          });
        }}
      >
        <ZCodeIntlProvider initialLocale="zh-CN">
          <AppearanceSectionContent
            codePreviewSettings={DEFAULT_CODE_PREVIEW_SETTINGS}
            setCodePreviewSettings={vi.fn()}
            theme="zai-dark"
            setTheme={vi.fn()}
            uiFontSizePx={14}
            setUiFontSizePx={vi.fn()}
          />
        </ZCodeIntlProvider>
      </AppearanceProvider>,
    );

    await userEvent.click(screen.getByTestId("ui-theme-card-liquid-glass"));
    expect(document.documentElement.getAttribute("data-ui-theme")).toBe(
      "liquid-glass",
    );
    expect(document.documentElement.getAttribute("data-kf-pack")).toBe(
      "liquid-glass",
    );
    expect(persisted.at(-1)).toEqual({
      lightThemeId: "liquid-glass",
      darkThemeId: "liquid-glass",
    });

    await userEvent.click(screen.getByTestId("ui-theme-card-deepseek-harness"));
    expect(document.documentElement.getAttribute("data-ui-theme")).toBe(
      "deepseek-harness",
    );
    expect(document.documentElement.getAttribute("data-kf-pack")).not.toBe(
      "liquid-glass",
    );
    expect(persisted.at(-1)).toEqual({
      lightThemeId: "zcode-classic",
      darkThemeId: "zcode-classic",
    });

    // 模拟残留的液态玻璃快照 + 已切换的存量皮肤，在重载首帧引导脚本中不得恢复 liquid-glass
    window.localStorage.setItem(
      "kenfutwork-appearance",
      JSON.stringify({
        lightThemeId: "liquid-glass",
        darkThemeId: "liquid-glass",
      }),
    );
    window.localStorage.setItem(UI_THEME_STORAGE_KEY, "deepseek-harness");
    document.documentElement.setAttribute("data-kf-pack", "liquid-glass");
    // biome-ignore lint/security/noGlobalEval: 验证首屏引导脚本对存量皮肤与风格包互斥的恢复效果。
    window.eval(THEME_BOOTSTRAP_SCRIPT);
    expect(document.documentElement.getAttribute("data-ui-theme")).toBe(
      "deepseek-harness",
    );
    expect(document.documentElement.getAttribute("data-kf-pack")).toBeNull();
  });

  it("工作台设置导入标准主题包 JSON 时完整保留 basePack / surface / zones 并持久化到 AppearanceProvider，同时拒绝非法画布预设", async () => {
    const persistedSnapshots: AppearanceSettings[] = [];

    applyTheme("zai-light");
    render(
      <AppearanceProvider
        onPersist={(next) => {
          persistedSnapshots.push(next);
        }}
      >
        <ZCodeIntlProvider initialLocale="zh-CN">
          <AppearanceSectionContent
            codePreviewSettings={DEFAULT_CODE_PREVIEW_SETTINGS}
            setCodePreviewSettings={vi.fn()}
            theme="zai-light"
            setTheme={vi.fn()}
            uiFontSizePx={14}
            setUiFontSizePx={vi.fn()}
          />
        </ZCodeIntlProvider>
      </AppearanceProvider>,
    );

    // 1. 拒绝未知画布预设 ID
    await userEvent.click(screen.getByRole("button", { name: "导入 JSON" }));
    const textarea = screen.getByLabelText("主题 JSON");
    fireEvent.change(textarea, {
      target: {
        value: JSON.stringify({
          schemaVersion: 1,
          id: "invalid-canvas-pack",
          name: "错误画布包",
          basePack: "swiss-grid",
          swatches: {
            light: ["#ffffff", "#f5f5f5", "#ffffff", "#c92a20"],
            dark: ["#0e0e0e", "#141414", "#1a1a1a", "#ff6b57"],
          },
          zones: {
            canvas: { lightThemeId: "unknown-canvas" },
          },
        }),
      },
    });
    await userEvent.click(screen.getByRole("button", { name: "导入并应用" }));
    expect(screen.getByRole("alert")).toBeTruthy();

    // 2. 导入合法标准主题包，完整保留 basePack / surface / zones
    fireEvent.change(textarea, {
      target: {
        value: JSON.stringify({
          schemaVersion: 1,
          id: "frosted-amber",
          name: "暖雾琥珀",
          tagline: "纸面配毛玻璃测试",
          basePack: "warm-paper",
          surface: "frosted",
          swatches: {
            light: ["#f5f2eb", "#ede8dc", "#fcfaf5", "#9a4408"],
            dark: ["#161412", "#1c1916", "#25211c", "#f5a623"],
          },
          zones: {
            global: {
              light: { "--kf-primary": "#7a3606" },
            },
            canvas: {
              lightThemeId: "paper",
              darkThemeId: "darkroom",
            },
          },
        }),
      },
    });
    await userEvent.click(screen.getByRole("button", { name: "导入并应用" }));

    const stored = getUiTheme("frosted-amber");
    expect(stored?.basePack).toBe("warm-paper");
    expect(stored?.surface).toBe("frosted");
    expect(stored?.zones?.canvas?.darkThemeId).toBe("darkroom");
    expect(document.documentElement.getAttribute("data-kf-pack")).toBe(
      "warm-paper",
    );
    expect(document.documentElement.getAttribute("data-kf-surface")).toBe(
      "frosted",
    );
    expect(
      document.documentElement.style.getPropertyValue("--kf-primary"),
    ).toBe("#7a3606");

    const latestPersisted = persistedSnapshots.at(-1);
    expect(latestPersisted?.lightThemeId).toBe("frosted-amber");
    const persistedTheme = latestPersisted?.customThemes.find(
      (item) => item.id === "frosted-amber",
    );
    expect(persistedTheme?.basePack).toBe("warm-paper");
    expect(persistedTheme?.surface).toBe("frosted");
    expect(persistedTheme?.zones?.canvas?.darkThemeId).toBe("darkroom");

    // 3. 首帧引导脚本重载后不丢失自定义主题包的 basePack 与 surface
    document.documentElement.removeAttribute("data-kf-pack");
    document.documentElement.removeAttribute("data-kf-surface");
    window.localStorage.setItem("theme", "light");
    // biome-ignore lint/security/noGlobalEval: 验证首屏引导脚本恢复标准主题包属性。
    window.eval(THEME_BOOTSTRAP_SCRIPT);
    expect(document.documentElement.getAttribute("data-kf-pack")).toBe(
      "warm-paper",
    );
    expect(document.documentElement.getAttribute("data-kf-surface")).toBe(
      "frosted",
    );

    deleteCustomUiTheme("frosted-amber");
  });

  it("桌面端原生窗口材质同步器按当前激活主题与自定义 surface 优先级调用 set_window_material", async () => {
    const calls: Array<{ cmd: string; args?: Record<string, unknown> }> = [];
    const tauriWindow = window as unknown as {
      __TAURI_INTERNALS__?: {
        invoke: (
          cmd: string,
          args?: Record<string, unknown>,
        ) => Promise<unknown>;
      };
    };
    const prevInternals = tauriWindow.__TAURI_INTERNALS__;
    tauriWindow.__TAURI_INTERNALS__ = {
      invoke: async (cmd, args) => {
        calls.push({ cmd, ...(args ? { args } : {}) });
        return typeof args?.material === "string" ? args.material : null;
      },
    };

    function Switcher() {
      const { updateAppearance } = useAppearance();
      return (
        <div>
          <button
            type="button"
            onClick={() =>
              updateAppearance({
                colorMode: "light",
                lightThemeId: "liquid-glass",
              })
            }
          >
            切液态玻璃
          </button>
          <button
            type="button"
            onClick={() =>
              updateAppearance({
                colorMode: "light",
                lightThemeId: "frosted-glass",
              })
            }
          >
            切毛玻璃
          </button>
          <button
            type="button"
            onClick={() =>
              updateAppearance({
                colorMode: "light",
                lightThemeId: "custom-solid-on-liquid",
                customThemes: [
                  {
                    schemaVersion: 1,
                    id: "custom-solid-on-liquid",
                    name: "实色覆盖液态基包",
                    tagline: "surface 优先于 basePack",
                    basePack: "liquid-glass",
                    surface: "solid",
                    swatches: {
                      light: ["#f8f8f8", "#f0f0f0", "#ffffff", "#2563eb"],
                      dark: ["#111111", "#1a1a1a", "#222222", "#60a5fa"],
                    },
                  },
                ],
              })
            }
          >
            切实色覆写
          </button>
        </div>
      );
    }

    try {
      render(
        <ThemeProvider attribute="class" defaultTheme="light">
          <AppearanceBridge>
            <Switcher />
          </AppearanceBridge>
        </ThemeProvider>,
      );

      await waitFor(() =>
        expect(calls.at(-1)).toEqual({
          cmd: "set_window_material",
          args: { material: "solid" },
        }),
      );
      expect(document.documentElement.dataset.kfNativeVibrancy).toBeUndefined();

      await userEvent.click(screen.getByRole("button", { name: "切液态玻璃" }));
      await waitFor(() =>
        expect(document.documentElement.dataset.kfNativeVibrancy).toBe(
          "liquid",
        ),
      );
      expect(calls.at(-1)).toEqual({
        cmd: "set_window_material",
        args: { material: "liquid" },
      });

      await userEvent.click(screen.getByRole("button", { name: "切毛玻璃" }));
      await waitFor(() =>
        expect(document.documentElement.dataset.kfNativeVibrancy).toBe(
          "frosted",
        ),
      );

      // 自定义主题虽以 liquid-glass 为 basePack，但显式声明 surface: "solid" 时必须回落 solid 并清除透明属性。
      await userEvent.click(screen.getByRole("button", { name: "切实色覆写" }));
      await waitFor(() =>
        expect(
          document.documentElement.dataset.kfNativeVibrancy,
        ).toBeUndefined(),
      );
      expect(calls.at(-1)).toEqual({
        cmd: "set_window_material",
        args: { material: "solid" },
      });
    } finally {
      if (prevInternals === undefined) {
        delete tauriWindow.__TAURI_INTERNALS__;
      } else {
        tauriWindow.__TAURI_INTERNALS__ = prevInternals;
      }
      delete document.documentElement.dataset.kfNativeVibrancy;
    }
  });

  it("三栏通透表面在真实 CSS 优先级与级联顺序下严格满足 Web 玻璃 < 原生材质 < 壁纸 < 高对比且左中右透明度一致", () => {
    const webRoot = resolve(import.meta.dirname, "..");
    const repoRoot = resolve(webRoot, "../..");
    const codeShellCss = readFileSync(
      resolve(webRoot, "src/app/code-shell.css"),
      "utf8",
    );
    const tokensCss = readFileSync(
      resolve(repoRoot, "packages/ui/src/styles/tokens.css"),
      "utf8",
    );
    const themesCss = readFileSync(
      resolve(repoRoot, "packages/ui/src/styles/themes.css"),
      "utf8",
    );
    const bridgesCss = readFileSync(
      resolve(repoRoot, "packages/ui/src/styles/bridges.css"),
      "utf8",
    );

    type Specificity = [number, number, number];
    interface ParsedDecl {
      value: string;
      important: boolean;
    }
    interface ParsedCssRule {
      selectors: string[];
      declarations: Record<string, ParsedDecl>;
      media: string | null;
      order: number;
    }

    const splitTopLevel = (input: string, sep: string): string[] => {
      const parts: string[] = [];
      let depth = 0;
      let inQuotes: string | null = null;
      let start = 0;
      for (let i = 0; i < input.length; i++) {
        const ch = input[i];
        if (inQuotes) {
          if (ch === inQuotes && input[i - 1] !== "\\") inQuotes = null;
          continue;
        }
        if (ch === '"' || ch === "'") {
          inQuotes = ch;
        } else if (ch === "(" || ch === "[") {
          depth++;
        } else if (ch === ")" || ch === "]") {
          depth = Math.max(0, depth - 1);
        } else if (depth === 0 && ch === sep) {
          parts.push(input.slice(start, i).trim());
          start = i + 1;
        }
      }
      const tail = input.slice(start).trim();
      if (tail) parts.push(tail);
      return parts;
    };

    const parseRulesFromCss = (source: string): ParsedCssRule[] => {
      const cleaned = source.replace(/\/\*[\s\S]*?\*\//g, "");
      const rules: ParsedCssRule[] = [];
      let order = 0;
      const walk = (chunk: string, media: string | null) => {
        let i = 0;
        while (i < chunk.length) {
          while (i < chunk.length && /\s/.test(chunk[i] ?? "")) i++;
          if (i >= chunk.length) break;
          let headerEnd = i;
          while (
            headerEnd < chunk.length &&
            chunk[headerEnd] !== "{" &&
            chunk[headerEnd] !== ";"
          ) {
            headerEnd++;
          }
          if (chunk[headerEnd] === ";") {
            i = headerEnd + 1;
            continue;
          }
          if (headerEnd >= chunk.length) break;
          const prelude = chunk.slice(i, headerEnd).trim();
          let depth = 1;
          let bodyEnd = headerEnd + 1;
          while (bodyEnd < chunk.length && depth > 0) {
            if (chunk[bodyEnd] === "{") depth++;
            else if (chunk[bodyEnd] === "}") depth--;
            bodyEnd++;
          }
          const body = chunk.slice(headerEnd + 1, bodyEnd - 1);
          i = bodyEnd;
          if (prelude.startsWith("@media")) {
            walk(body, prelude.slice("@media".length).trim());
          } else if (prelude.startsWith("@")) {
            // 跳过 @theme / @keyframes / @layer 等非顶层样式规则
          } else {
            const declarations: Record<string, ParsedDecl> = {};
            for (const decl of splitTopLevel(body, ";")) {
              const colon = decl.indexOf(":");
              if (colon === -1) continue;
              const prop = decl.slice(0, colon).trim().toLowerCase();
              const rawVal = decl
                .slice(colon + 1)
                .trim()
                .replace(/\s+/g, " ");
              const important = /\s*!important$/i.test(rawVal);
              const value = rawVal.replace(/\s*!important$/i, "").trim();
              if (prop) declarations[prop] = { value, important };
            }
            rules.push({
              selectors: splitTopLevel(prelude, ","),
              declarations,
              media,
              order: order++,
            });
          }
        }
      };
      walk(cleaned, null);
      return rules;
    };

    const compareSpec = (a: Specificity, b: Specificity): number => {
      if (a[0] !== b[0]) return a[0] - b[0];
      if (a[1] !== b[1]) return a[1] - b[1];
      return a[2] - b[2];
    };

    // 严格按 W3C Selectors Level 4 计算选择器优先级（:where()=0，:is()/:not() 取参数最大优先级）
    const computeSpecificity = (selector: string): Specificity => {
      let a = 0;
      let b = 0;
      let c = 0;
      let i = 0;
      while (i < selector.length) {
        const ch = selector[i];
        if (ch === "[") {
          b++;
          while (i < selector.length && selector[i] !== "]") i++;
          i++;
        } else if (ch === "#") {
          a++;
          i++;
          while (i < selector.length && /[\w-]/.test(selector[i] ?? "")) i++;
        } else if (ch === ".") {
          b++;
          i++;
          while (i < selector.length && /[\w-]/.test(selector[i] ?? "")) i++;
        } else if (ch === ":") {
          const isPseudoElement = selector[i + 1] === ":";
          i += isPseudoElement ? 2 : 1;
          const start = i;
          while (i < selector.length && /[\w-]/.test(selector[i] ?? "")) i++;
          const name = selector.slice(start, i).toLowerCase();
          if (selector[i] === "(") {
            let depth = 1;
            const argStart = i + 1;
            i++;
            while (i < selector.length && depth > 0) {
              if (selector[i] === "(") depth++;
              else if (selector[i] === ")") depth--;
              i++;
            }
            const arg = selector.slice(argStart, i - 1);
            if (name === "where") {
              // :where() 恒定零优先级
            } else if (name === "is" || name === "not" || name === "has") {
              let maxArg: Specificity = [0, 0, 0];
              for (const part of splitTopLevel(arg, ",")) {
                const s = computeSpecificity(part);
                if (compareSpec(s, maxArg) > 0) maxArg = s;
              }
              a += maxArg[0];
              b += maxArg[1];
              c += maxArg[2];
            } else {
              b++;
            }
          } else if (isPseudoElement) {
            c++;
          } else {
            b++;
          }
        } else if (/[a-zA-Z]/.test(ch ?? "")) {
          c++;
          while (i < selector.length && /[\w-]/.test(selector[i] ?? "")) i++;
        } else {
          i++;
        }
      }
      return [a, b, c];
    };

    const shellSectionStart = codeShellCss.indexOf(
      "/* ── 统一三栏通透表面材质",
    );
    expect(shellSectionStart).toBeGreaterThan(-1);
    const shellSectionEnd = codeShellCss.indexOf(
      "/* 可选圆角风格与界面密度",
      shellSectionStart,
    );
    expect(shellSectionEnd).toBeGreaterThan(shellSectionStart);
    let globalOrder = 0;
    const appendParsedRules = (source: string) =>
      parseRulesFromCss(source).map((rule) => ({
        ...rule,
        order: globalOrder++,
      }));
    const rules = [
      ...appendParsedRules(tokensCss),
      ...appendParsedRules(themesCss),
      ...appendParsedRules(bridgesCss),
      ...appendParsedRules(
        codeShellCss.slice(shellSectionStart, shellSectionEnd),
      ),
    ];

    const resolveWinningProp = (
      el: Element,
      prop: string,
      options: { forcedColors?: boolean } = {},
    ): string | undefined => {
      let best: {
        important: boolean;
        spec: Specificity;
        order: number;
        value: string;
      } | null = null;
      for (const rule of rules) {
        if (rule.media) {
          const isForcedColors = rule.media.includes("forced-colors: active");
          if (!isForcedColors || !options.forcedColors) continue;
        }
        const decl = rule.declarations[prop];
        if (decl === undefined) continue;
        for (const selector of rule.selectors) {
          if (selector.includes("::after") || selector.includes("::before")) {
            continue;
          }
          // 用真实 DOM matches() 检验每个复杂选择器在给定根属性与 DOM 层级下是否命中
          if (!el.matches(selector)) continue;
          const spec = computeSpecificity(selector);
          const wins =
            !best ||
            (decl.important && !best.important) ||
            (decl.important === best.important &&
              (compareSpec(spec, best.spec) > 0 ||
                (compareSpec(spec, best.spec) === 0 &&
                  rule.order >= best.order)));
          if (wins) {
            best = {
              important: decl.important,
              spec,
              order: rule.order,
              value: decl.value,
            };
          }
        }
      }
      return best?.value;
    };

    // 构建真实三栏工作台 DOM 树（含固定定位 Settings 覆盖层、底部终端、独立/跟随画布与独立 /canvas 路由）
    const mountShellDom = () => {
      const container = document.createElement("div");
      container.innerHTML = `
        <div class="kenfutwork-code-shell">
          <div data-desktop-window-frame="true">
            <div data-workspace-shell="true">
              <div data-workspace-sidebar-panel="true" id="sidebar"></div>
              <div id="content">
                <section data-workspace-conversation-frame="true">
                  <div data-workspace-main-view="chat">
                    <main class="bg-background"></main>
                  </div>
                </section>
                <div data-workspace-terminal-frame="true">
                  <section data-testid="terminal" data-workspace-pane-surface="true" class="bg-background"></section>
                </div>
                <div id="browser">
                  <div data-workspace-side-frame="true">
                    <div data-workspace-side-tablist="true"></div>
                    <div class="side-pane-open-tab-shell bg-background"></div>
                    <div data-slot="tabs-content" class="bg-background">
                      <div data-workspace-canvas-surface="true" data-kfc-follow-workbench="true" class="bg-background">
                        <section data-testid="kenfut-canvas-host" data-workspace-canvas-surface="true" data-kfc-follow-workbench="true" class="bg-background">
                          <div class="kfc-canvas-root" data-kfc-host-linked="true" data-kfc-theme="paper"></div>
                          <div data-testid="canvas-list-view" data-workspace-canvas-surface="true" class="bg-background"></div>
                        </section>
                      </div>
                      <div data-testid="override-canvas-wrapper">
                        <div class="kfc-canvas-root" data-kfc-theme="darkroom"></div>
                      </div>
                      <section data-testid="background-bash-details" data-workspace-pane-surface="true" class="bg-panel"></section>
                      <div data-testid="database-side-pane-host" data-workspace-pane-surface="true" class="bg-background">
                        <div data-testid="database-workbench" data-workspace-pane-surface="true" class="bg-background"></div>
                      </div>
                      <div data-testid="glass-card" class="bg-card"></div>
                      <div data-testid="glass-surface" data-slot="surface"></div>
                    </div>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>
        <div class="kenfutwork-code-shell fixed" data-testid="settings-shell"></div>
        <div data-slot="dialog-content" data-glass-frameless="true" data-glass-skip="" data-testid="frameless-dialog"></div>
        <div data-testid="standalone-canvas" data-workspace-canvas-surface="true" data-kfc-follow-workbench="true" class="bg-background">
          <section data-testid="standalone-canvas-host" data-workspace-canvas-surface="true" data-kfc-follow-workbench="true" class="bg-background">
            <div class="kfc-canvas-root" data-kfc-host-linked="true" data-kfc-theme="paper"></div>
            <div data-testid="standalone-list" data-workspace-canvas-surface="true" class="bg-background"></div>
          </section>
        </div>
      `;
      document.body.appendChild(container);
      return container;
    };

    const setRootAttrs = (attrs: {
      dark?: boolean;
      pack?: string;
      uiTheme?: string;
      surface?: string;
      nativeVibrancy?: string;
      wallpaper?: string;
    }) => {
      const root = document.documentElement;
      root.className = attrs.dark ? "dark" : "";
      root.setAttribute("data-kf-root", "true");
      for (const name of [
        "data-kf-pack",
        "data-ui-theme",
        "data-kf-surface",
        "data-kf-native-vibrancy",
        "data-kf-wallpaper",
      ]) {
        root.removeAttribute(name);
      }
      if (attrs.pack) root.setAttribute("data-kf-pack", attrs.pack);
      if (attrs.uiTheme) root.setAttribute("data-ui-theme", attrs.uiTheme);
      if (attrs.surface) root.setAttribute("data-kf-surface", attrs.surface);
      if (attrs.nativeVibrancy) {
        root.setAttribute("data-kf-native-vibrancy", attrs.nativeVibrancy);
      }
      if (attrs.wallpaper) {
        root.setAttribute("data-kf-wallpaper", attrs.wallpaper);
      }
    };

    const mounted = mountShellDom();
    const mustQuery = (selector: string): Element => {
      const node = mounted.querySelector(selector);
      if (!node) throw new Error(`Missing test element: ${selector}`);
      return node;
    };

    try {
      const root = document.documentElement;
      const frame = mustQuery('[data-desktop-window-frame="true"]');
      const shell = mustQuery('[data-workspace-shell="true"]');
      const sidebar = mustQuery('[data-workspace-sidebar-panel="true"]');
      const middle = mustQuery('[data-workspace-conversation-frame="true"]');
      const terminalFrame = mustQuery('[data-workspace-terminal-frame="true"]');
      const terminalInner = mustQuery('[data-testid="terminal"]');
      const right = mustQuery('[data-workspace-side-frame="true"]');
      const tabsContent = mustQuery('[data-slot="tabs-content"]');
      const openTabShell = mustQuery(".side-pane-open-tab-shell");
      const hostCanvasRoot = mustQuery(
        '[data-workspace-side-frame="true"] .kfc-canvas-root[data-kfc-host-linked="true"]',
      );
      const overrideCanvasRoot = mustQuery(
        '[data-testid="override-canvas-wrapper"] .kfc-canvas-root',
      );
      const listView = mustQuery('[data-testid="canvas-list-view"]');
      const bashPane = mustQuery('[data-testid="background-bash-details"]');
      const dbWorkbench = mustQuery('[data-testid="database-workbench"]');
      const glassCard = mustQuery('[data-testid="glass-card"]');
      const glassSurface = mustQuery('[data-testid="glass-surface"]');
      const settingsShell = mustQuery('[data-testid="settings-shell"]');
      const framelessDialog = mustQuery('[data-testid="frameless-dialog"]');
      const standaloneCanvas = mustQuery('[data-testid="standalone-canvas"]');
      const standaloneHost = mustQuery(
        '[data-testid="standalone-canvas-host"]',
      );
      const standaloneRoot = mustQuery(
        '[data-testid="standalone-canvas"] .kfc-canvas-root',
      );
      const standaloneList = mustQuery('[data-testid="standalone-list"]');

      // 1. Web 液态玻璃（浅/深）与毛玻璃（浅/深）：共享单一 --kf-shell-pane-bg，左/中/终端/右及内层结构全透明
      setRootAttrs({ pack: "liquid-glass", uiTheme: "liquid-glass" });
      expect(resolveWinningProp(root, "--kf-shell-pane-bg")).toBe(
        "color-mix(in oklab, var(--kf-bg) 42%, transparent)",
      );
      expect(resolveWinningProp(frame, "background-image")).toBe(
        "var(--kf-bg-gradient)",
      );
      expect(resolveWinningProp(shell, "background-color")).toBe(
        "var(--kf-shell-pane-bg)",
      );
      for (const el of [
        sidebar,
        middle,
        terminalFrame,
        terminalInner,
        right,
        tabsContent,
        openTabShell,
        hostCanvasRoot,
        listView,
        bashPane,
        dbWorkbench,
      ]) {
        expect(resolveWinningProp(el, "background-color")).toBe("transparent");
      }
      expect(resolveWinningProp(hostCanvasRoot, "background-image")).toBe(
        "none",
      );
      // 独立画布预设（非 host-linked）不被透明规则误伤
      expect(
        resolveWinningProp(overrideCanvasRoot, "background-color"),
      ).toBeUndefined();

      setRootAttrs({ dark: true, pack: "frosted-glass" });
      expect(resolveWinningProp(root, "--kf-shell-pane-bg")).toBe(
        "color-mix(in oklab, var(--kf-bg) 56%, transparent)",
      );

      // 2. 桌面原生材质（macOS NSGlassEffectView / Vibrancy）在同时存在 data-kf-pack="liquid-glass" 时必须压过 Web 玻璃及 tokens.css 的 body 渐变
      setRootAttrs({
        pack: "liquid-glass",
        uiTheme: "liquid-glass",
        nativeVibrancy: "liquid",
      });
      expect(resolveWinningProp(root, "--kf-shell-pane-bg")).toBe(
        "color-mix(in oklab, var(--kf-bg) 46%, transparent)",
      );
      expect(resolveWinningProp(root, "background-color")).toBe("transparent");
      expect(resolveWinningProp(root, "background-image")).toBe("none");
      expect(resolveWinningProp(document.body, "background-color")).toBe(
        "transparent",
      );
      expect(resolveWinningProp(document.body, "background-image")).toBe(
        "none",
      );
      expect(resolveWinningProp(frame, "background-color")).toBe("transparent");
      expect(resolveWinningProp(frame, "background-image")).toBe("none");
      expect(resolveWinningProp(settingsShell, "background-color")).toBe(
        "var(--kf-bg)",
      );
      expect(resolveWinningProp(settingsShell, "background-image")).toBe(
        "none",
      );
      // 独立 /canvas 路由由最外层承接唯一面纱，画布与列表共用同一层而不双叠也不裸透
      expect(resolveWinningProp(standaloneCanvas, "background-color")).toBe(
        "var(--kf-shell-pane-bg)",
      );
      expect(resolveWinningProp(standaloneHost, "background-color")).toBe(
        "transparent",
      );
      expect(resolveWinningProp(standaloneRoot, "background-color")).toBe(
        "transparent",
      );
      expect(resolveWinningProp(standaloneRoot, "background-image")).toBe(
        "none",
      );
      expect(resolveWinningProp(standaloneList, "background-color")).toBe(
        "transparent",
      );

      setRootAttrs({
        dark: true,
        pack: "frosted-glass",
        nativeVibrancy: "frosted",
      });
      expect(resolveWinningProp(root, "--kf-shell-pane-bg")).toBe(
        "color-mix(in oklab, var(--kf-bg) 60%, transparent)",
      );

      // 3. 全局壁纸必须压过 Web 玻璃、桌面原生材质与 tokens.css 的 body 渐变，且 Settings 固定壳仍保持不透明
      setRootAttrs({
        dark: true,
        pack: "liquid-glass",
        uiTheme: "liquid-glass",
        nativeVibrancy: "liquid",
        wallpaper: "active",
      });
      expect(resolveWinningProp(root, "--kf-shell-pane-bg")).toBe(
        "color-mix(in oklab, var(--kf-bg) 54%, transparent)",
      );
      expect(resolveWinningProp(document.body, "background-color")).toBe(
        "transparent",
      );
      expect(resolveWinningProp(document.body, "background-image")).toBe(
        "none",
      );
      expect(resolveWinningProp(frame, "background-color")).toBe("transparent");
      expect(resolveWinningProp(frame, "background-image")).toBe("none");
      expect(resolveWinningProp(settingsShell, "background-color")).toBe(
        "var(--kf-bg)",
      );

      // 4. 自定义主题显式 surface 彻底压过 basePack 与遗留 data-ui-theme（禁止跨材质串扰与实色泄漏）
      setRootAttrs({
        pack: "liquid-glass",
        uiTheme: "liquid-glass",
        surface: "frosted",
      });
      expect(resolveWinningProp(root, "--kf-shell-pane-bg")).toBe(
        "color-mix(in oklab, var(--kf-bg) 52%, transparent)",
      );

      setRootAttrs({
        pack: "frosted-glass",
        uiTheme: "frosted-glass",
        surface: "liquid",
      });
      expect(resolveWinningProp(root, "--kf-shell-pane-bg")).toBe(
        "color-mix(in oklab, var(--kf-bg) 42%, transparent)",
      );

      setRootAttrs({
        pack: "liquid-glass",
        uiTheme: "liquid-glass",
        surface: "solid",
      });
      expect(resolveWinningProp(root, "--kf-shell-pane-bg")).toBeUndefined();
      expect(resolveWinningProp(shell, "background-color")).toBeUndefined();

      // 5. 高对比模式（forced-colors: active）在浅色与深色下均强制回落 Canvas，不得被任何玻璃或壁纸规则压过
      setRootAttrs({
        dark: true,
        pack: "liquid-glass",
        wallpaper: "active",
      });
      expect(
        resolveWinningProp(root, "--kf-shell-pane-bg", { forcedColors: true }),
      ).toBe("Canvas");
      expect(
        resolveWinningProp(root, "--kf-shell-pane-divider", {
          forcedColors: true,
        }),
      ).toBe("CanvasText");
      expect(
        resolveWinningProp(glassCard, "background-color", {
          forcedColors: true,
        }),
      ).toBe("Canvas");
      expect(
        resolveWinningProp(glassCard, "backdrop-filter", {
          forcedColors: true,
        }),
      ).toBe("none");
      expect(
        resolveWinningProp(glassSurface, "background-color", {
          forcedColors: true,
        }),
      ).toBe("Canvas");
      expect(
        resolveWinningProp(glassSurface, "backdrop-filter", {
          forcedColors: true,
        }),
      ).toBe("none");

      // 6. 液态玻璃 --glass-tint 与无框搜索弹窗防叠底校验：浅色固定白调防低透明黑底误判，深色不设根级 --glass-tint 保留 GlassCard 抬升炭灰
      setRootAttrs({ pack: "liquid-glass", uiTheme: "liquid-glass" });
      expect(resolveWinningProp(root, "--glass-tint")).toBe("#ffffff");
      expect(
        resolveWinningProp(framelessDialog, "background-color"),
      ).toBeUndefined();
      expect(
        resolveWinningProp(framelessDialog, "backdrop-filter"),
      ).toBeUndefined();

      setRootAttrs({
        dark: true,
        pack: "liquid-glass",
        uiTheme: "liquid-glass",
      });
      expect(resolveWinningProp(root, "--glass-tint")).toBeUndefined();

      const composerSrc = readFileSync(
        resolve(
          webRoot,
          "src/components/workbench/zcode/v4/ConversationComposer.tsx",
        ),
        "utf8",
      );
      expect(composerSrc).not.toContain("bg-black/[0.03]");
      expect(composerSrc).not.toContain("dark:bg-white/[0.05]");

      // 7. 悬浮抽屉不再以 bg-card/95 覆盖 Surface 通透材质
      for (const relPath of [
        "src/components/canvas/canvas-storyboard-studio.tsx",
        "src/components/canvas/canvas-asset-library.tsx",
        "src/components/canvas/canvas-style-lock.tsx",
      ]) {
        expect(readFileSync(resolve(webRoot, relPath), "utf8")).not.toContain(
          "bg-card/95",
        );
      }
    } finally {
      mounted.remove();
      document.documentElement.removeAttribute("data-kf-root");
      document.documentElement.removeAttribute("data-kf-pack");
      document.documentElement.removeAttribute("data-kf-surface");
      document.documentElement.removeAttribute("data-kf-native-vibrancy");
      document.documentElement.removeAttribute("data-kf-wallpaper");
    }
  });

  it("设置页外观工坊与 AppearanceProvider 全维度双向同步（含结构变体、字体字号、独立深浅配对与服务端自建主题）", async () => {
    const persistedSnapshots: AppearanceSettings[] = [];
    const onThemeChange = vi.fn();
    const onFontSizeChange = vi.fn();

    render(
      <AppearanceProvider
        initialSettings={{
          ...DEFAULT_APPEARANCE_SETTINGS,
          customThemes: [
            {
              schemaVersion: 1,
              id: "server-slate-pack",
              name: "服务端石板",
              tagline: "跨端同步验证",
              basePack: "swiss-grid",
              swatches: {
                light: ["#f6f8fa", "#eef1f4", "#ffffff", "#0e7490"],
                dark: ["#101418", "#151a20", "#1c222a", "#22d3ee"],
              },
            },
          ],
        }}
        onPersist={(next) => {
          persistedSnapshots.push(next);
        }}
      >
        <ZCodeIntlProvider initialLocale="zh-CN">
          <AppearanceSectionContent
            codePreviewSettings={DEFAULT_CODE_PREVIEW_SETTINGS}
            setCodePreviewSettings={vi.fn()}
            theme="zai-light"
            setTheme={onThemeChange}
            uiFontSizePx={14}
            setUiFontSizePx={onFontSizeChange}
          />
        </ZCodeIntlProvider>
      </AppearanceProvider>,
    );

    // 服务端自建主题直接呈现在卡片网格中
    expect(screen.getByTestId("ui-theme-card-server-slate-pack")).toBeTruthy();

    // 切换圆角直角、高对比边框、静默动效、紧凑窄轨、浮卡、卡片气泡
    await userEvent.click(screen.getByRole("button", { name: "直角" }));
    await userEvent.click(screen.getByRole("button", { name: "高对比" }));
    await userEvent.click(screen.getByRole("button", { name: "静默" }));
    await userEvent.click(screen.getByRole("button", { name: "紧凑窄轨" }));
    await userEvent.click(screen.getByRole("button", { name: "浮卡" }));
    await userEvent.click(screen.getByRole("button", { name: "卡片气泡" }));

    // 独立深色配对：仅深色设为 warm-paper，不影响浅色主题
    await userEvent.click(screen.getByRole("button", { name: "仅深色" }));
    await userEvent.click(screen.getByTestId("ui-theme-card-warm-paper"));

    // 展开更多字体并写入正文字体
    await userEvent.click(screen.getByRole("button", { name: "更多字体设置" }));
    const textFontInput = screen.getByLabelText("正文字体");
    fireEvent.change(textFontInput, { target: { value: "Inter" } });
    fireEvent.blur(textFontInput);

    // 切换界面字号同步至 AppearanceProvider
    const fontSizeInput = screen.getByLabelText("界面字号");
    fireEvent.change(fontSizeInput, { target: { value: "19" } });
    fireEvent.blur(fontSizeInput);

    const latest = persistedSnapshots.at(-1);
    expect(latest).toBeDefined();
    expect(latest?.geometry).toEqual({
      radius: "sharp",
      borderStyle: "contrast",
      motion: "none",
    });
    expect(latest?.layout).toEqual({
      density: "default",
      sidebar: "rail",
      panelChrome: "floating",
      chatFlow: "cards",
    });
    expect(latest?.darkThemeId).toBe("warm-paper");
    expect(latest?.lightThemeId).toBe("kenfut-studio");
    expect(latest?.typography.textFontFamily).toBe("Inter");
    expect(latest?.typography.baseFontSizePx).toBe(19);
    expect(onFontSizeChange).toHaveBeenCalledWith(19);

    // 恢复默认
    await userEvent.click(screen.getByRole("button", { name: "恢复默认" }));
    const afterReset = persistedSnapshots.at(-1);
    expect(afterReset?.geometry.radius).toBe("default");
    expect(afterReset?.layout.sidebar).toBe("list");
    expect(afterReset?.layout.panelChrome).toBe("hairline");
    expect(afterReset?.layout.chatFlow).toBe("document");
  });
});
