import type { AppearanceSettings } from "@kenfutwork/shared";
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
    await userEvent.click(screen.getByRole("button", { name: "星云紫" }));
    await userEvent.click(screen.getByRole("button", { name: "保存并应用" }));
    expect(getUiTheme(getActiveUiThemeId())?.tokens?.dark).toMatchObject({
      "--color-primary": "#a78bfa",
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
    await userEvent.click(screen.getByRole("button", { name: "星云紫" }));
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
});
