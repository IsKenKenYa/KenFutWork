import { AppearanceProvider, readCachedAppearance } from "@kenfutwork/ui";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ZCodeIntlProvider } from "../src/components/workbench/zcode/i18n/IntlProvider";
import { DEFAULT_CODE_PREVIEW_SETTINGS } from "../src/components/workbench/zcode/lib/codePreviewSettings";
import { ThemeManagerDialog } from "../src/components/workbench/zcode/settings/ThemeManagerDialog";
import { AppearanceSectionContent } from "../src/components/workbench/zcode/settingsCodePreview";
import { applyTheme } from "../src/components/workbench/zcode/useTheme";
import { THEME_BOOTSTRAP_SCRIPT } from "../src/lib/theme-bootstrap";
import {
  BUILTIN_UI_THEMES,
  DEFAULT_UI_THEME_ID,
  deleteCustomUiTheme,
  exportUiThemeJson,
  getActiveUiThemeId,
  getUiTheme,
  importUiThemeJson,
  listUiThemes,
  parseUiThemePackJson,
  registerUiTheme,
  saveCustomUiTheme,
  setActiveUiThemeId,
  toAppearanceCustomTheme,
  UI_CUSTOM_THEMES_STORAGE_KEY,
  unregisterUiTheme,
} from "../src/lib/ui-themes";

const CUSTOM_SWATCHES = {
  light: ["#f4f9ff", "#e8f2fb", "#ffffff", "#0b6bcb"],
  dark: ["#0d1720", "#122131", "#192b3d", "#6cc4ff"],
} as const;

beforeEach(() => {
  window.localStorage.clear();
  document.documentElement.className = "";
  document.documentElement.removeAttribute("data-ui-theme");
  document.documentElement.removeAttribute("data-kf-pack");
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
  window.localStorage.clear();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("简化主题系统", () => {
  it("默认使用 ZCode 经典，液态玻璃沿用主题管理入口", () => {
    expect(getActiveUiThemeId()).toBe("zcode");
    const ids = ["zcode", "liquid-glass"];
    expect(BUILTIN_UI_THEMES.map((item) => item.id)).toEqual(ids);
    expect(listUiThemes().map((item) => item.id)).toEqual(ids);
    expect(getUiTheme("liquid-glass")).toMatchObject({
      name: "液态玻璃",
      basePack: "liquid-glass",
      surface: "liquid",
    });
    expect(getUiTheme("deepseek-harness")).toBeUndefined();
    expect(getUiTheme("warm-paper")).toBeUndefined();
    expect(getUiTheme("nordic-slate")).toBeUndefined();
  });

  it("支持插件注册主题并在切换后安全回退", () => {
    const dispose = registerUiTheme({
      id: "cyber-mint",
      name: "赛博薄荷",
      tagline: "插件青绿配色",
      swatches: CUSTOM_SWATCHES,
      tokens: {
        light: { "--color-primary": "#027257" },
        dark: { "--color-primary": "#52e3b1" },
      },
    });
    expect(getUiTheme("cyber-mint")?.source).toBe("plugin");
    setActiveUiThemeId("cyber-mint");
    expect(getActiveUiThemeId()).toBe("cyber-mint");
    expect(document.documentElement.getAttribute("data-ui-theme")).toBe(
      "cyber-mint",
    );
    applyTheme("zai-dark");
    expect(
      document.documentElement.style.getPropertyValue("--color-primary"),
    ).toBe("#52e3b1");
    dispose();
    expect(getUiTheme("cyber-mint")).toBeUndefined();
  });

  it("自定义主题保留主题包字段并支持 JSON 导出导入", () => {
    const saved = saveCustomUiTheme(
      {
        id: "ocean-blue",
        name: "深海蓝",
        tagline: "海盐与钴蓝",
        basePack: "zcode-classic",
        surface: "solid",
        author: "tester",
        version: "1.0",
        swatches: CUSTOM_SWATCHES,
        tokens: {
          light: { "--color-primary": "#0b6bcb" },
          dark: { "--color-primary": "#6cc4ff" },
        },
      },
      { activate: false },
    );
    expect(saved.basePack).toBe("zcode-classic");
    expect(saved.surface).toBe("solid");
    expect(getUiTheme("ocean-blue")?.source).toBe("custom");
    expect(getActiveUiThemeId()).toBe("zcode");

    const exported = exportUiThemeJson("ocean-blue");
    expect(JSON.parse(exported)).toMatchObject({
      id: "ocean-blue",
      name: "深海蓝",
      basePack: "zcode-classic",
      surface: "solid",
      author: "tester",
      version: "1.0",
    });

    const pack = parseUiThemePackJson(
      JSON.stringify({
        id: "zcode",
        name: "自定义 ZCode",
        swatches: CUSTOM_SWATCHES,
      }),
    );
    expect(pack.id).toBe("zcode-custom");
    expect(pack.basePack).toBe("zcode-classic");

    const imported = importUiThemeJson(
      JSON.stringify({
        id: "forest-green",
        name: "森野翠绿",
        swatches: CUSTOM_SWATCHES,
      }),
    );
    expect(imported.id).toBe("forest-green");
    expect(getActiveUiThemeId()).toBe("forest-green");
    expect(toAppearanceCustomTheme(imported).basePack).toBe("zcode-classic");

    deleteCustomUiTheme("forest-green");
    expect(getActiveUiThemeId()).toBe("zcode");
    expect(window.localStorage.getItem(UI_CUSTOM_THEMES_STORAGE_KEY)).toContain(
      "ocean-blue",
    );
  });

  it("首屏引导在无外观快照时默认 ZCode 经典，并恢复自定义主题底色", () => {
    window.localStorage.setItem("theme", "dark");
    document.documentElement.removeAttribute("data-kf-pack");
    document.documentElement.removeAttribute("style");
    // biome-ignore lint/security/noGlobalEval: 验证首屏引导脚本的默认 ZCode 主题恢复。
    window.eval(THEME_BOOTSTRAP_SCRIPT);
    expect(document.documentElement.getAttribute("data-kf-pack")).toBe(
      "zcode-classic",
    );
    expect(document.documentElement.style.backgroundColor).toBe(
      "rgb(22, 22, 22)",
    );

    window.localStorage.setItem(
      "kenfutwork-appearance",
      JSON.stringify({
        colorMode: "dark",
        lightThemeId: "midnight-violet",
        darkThemeId: "midnight-violet",
        customThemes: [
          {
            schemaVersion: 1,
            id: "midnight-violet",
            name: "午夜星紫",
            tagline: "自定义皮肤",
            basePack: "zcode-classic",
            swatches: {
              light: ["#f8f7fc", "#efedf8", "#ffffff", "#7c3aed"],
              dark: ["#12101a", "#1a1726", "#241f36", "#a78bfa"],
            },
          },
        ],
      }),
    );
    // biome-ignore lint/security/noGlobalEval: 验证首屏引导脚本恢复主题包与自定义底色。
    window.eval(THEME_BOOTSTRAP_SCRIPT);
    expect(document.documentElement.getAttribute("data-kf-pack")).toBe(
      "zcode-classic",
    );
    expect(document.documentElement.style.backgroundColor).toBe(
      "rgb(18, 16, 26)",
    );
  });

  it("切换液态玻璃后重开外观、切换明暗和恢复经典都沿用同一选择", async () => {
    function openAppearance() {
      return render(
        <AppearanceProvider overrideScheme="dark">
          <ZCodeIntlProvider initialLocale="zh-CN">
            <AppearanceSectionContent
              codePreviewSettings={DEFAULT_CODE_PREVIEW_SETTINGS}
              setCodePreviewSettings={() => {}}
              theme="zai-dark"
              setTheme={() => {}}
              uiFontSizePx={14}
              setUiFontSizePx={() => {}}
            />
          </ZCodeIntlProvider>
        </AppearanceProvider>,
      );
    }
    const choose = async (name: string) => {
      await userEvent.click(screen.getByRole("combobox", { name: "主题选择" }));
      await userEvent.click(screen.getByRole("option", { name }));
    };
    const view = openAppearance();
    await choose("液态玻璃");
    const root = document.documentElement;
    await waitFor(() => expect(root.dataset.kfPack).toBe("liquid-glass"));
    expect(readCachedAppearance(window.localStorage)).toMatchObject({
      lightThemeId: "liquid-glass",
      darkThemeId: "liquid-glass",
      geometry: { radius: "soft" },
    });
    view.unmount();
    for (const [mode, background] of [
      ["light", "rgb(238, 241, 245)"],
      ["dark", "rgb(12, 15, 21)"],
    ] as const) {
      root.removeAttribute("data-kf-pack");
      window.localStorage.setItem("theme", mode);
      // biome-ignore lint/security/noGlobalEval: 执行产品在首帧使用的原始脚本。
      window.eval(THEME_BOOTSTRAP_SCRIPT);
      expect(root.dataset.kfPack).toBe("liquid-glass");
      expect(root.style.backgroundColor).toBe(background);
    }
    openAppearance();
    expect(screen.getByRole("combobox", { name: "主题选择" }).textContent).toBe(
      "液态玻璃",
    );
    await choose("ZCode 经典");
    expect(root.dataset.kfPack).toBe("zcode-classic");
    expect(readCachedAppearance(window.localStorage)).toMatchObject({
      lightThemeId: "zcode-classic",
      darkThemeId: "zcode-classic",
      geometry: { radius: "compact" },
    });
  });

  it("外观设置只保留主题选择下拉框与主题管理按钮", async () => {
    render(
      <ZCodeIntlProvider initialLocale="zh-CN">
        <AppearanceSectionContent
          codePreviewSettings={DEFAULT_CODE_PREVIEW_SETTINGS}
          setCodePreviewSettings={vi.fn()}
          theme="zai-dark"
          setTheme={vi.fn()}
          uiFontSizePx={14}
          setUiFontSizePx={vi.fn()}
        />
      </ZCodeIntlProvider>,
    );

    expect(screen.getByRole("combobox", { name: "主题选择" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "管理主题" })).toBeTruthy();
    expect(screen.queryByText("主题配色")).toBeNull();
    expect(screen.queryByText("圆角风格")).toBeNull();
    expect(screen.queryByText("界面密度")).toBeNull();
    expect(screen.queryByText("更多字体设置")).toBeNull();

    await userEvent.click(screen.getByRole("button", { name: "管理主题" }));
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText("管理主题")).toBeTruthy();
    expect(
      within(dialog).getByRole("button", { name: "用 Agent 创建" }),
    ).toBeTruthy();
    expect(within(dialog).getByRole("button", { name: "导入" })).toBeTruthy();
    expect(within(dialog).getByRole("button", { name: "导出" })).toBeTruthy();
    expect(
      within(dialog).getByRole("checkbox", { name: "全选主题" }),
    ).toBeTruthy();
    expect(
      within(dialog).getByRole("checkbox", { name: "选择主题 ZCode 经典" }),
    ).toBeTruthy();
  });

  it("主题选择下拉框列出受管主题并切换当前主题", async () => {
    saveCustomUiTheme(
      {
        id: "sea-salt",
        name: "海盐青",
        swatches: CUSTOM_SWATCHES,
      },
      { activate: false },
    );
    render(
      <ZCodeIntlProvider initialLocale="zh-CN">
        <AppearanceSectionContent
          codePreviewSettings={DEFAULT_CODE_PREVIEW_SETTINGS}
          setCodePreviewSettings={vi.fn()}
          theme="zai-dark"
          setTheme={vi.fn()}
          uiFontSizePx={14}
          setUiFontSizePx={vi.fn()}
        />
      </ZCodeIntlProvider>,
    );

    const trigger = screen.getByRole("combobox", { name: "主题选择" });
    await userEvent.click(trigger);
    await userEvent.click(
      screen.getByRole("option", { name: "海盐青（自定）" }),
    );
    await waitFor(() => {
      expect(getActiveUiThemeId()).toBe("sea-salt");
      expect(document.documentElement.getAttribute("data-ui-theme")).toBe(
        "sea-salt",
      );
    });
  });

  it("主题管理弹窗支持勾选单主题导出 JSON 与多主题导出 ZIP", async () => {
    const downloads: string[] = [];
    vi.stubGlobal("URL", {
      ...URL,
      createObjectURL: vi.fn(() => "blob:theme"),
      revokeObjectURL: vi.fn(),
    });
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(
      function captureDownload(this: HTMLAnchorElement) {
        downloads.push(this.download);
      },
    );
    saveCustomUiTheme(
      { id: "sea-salt", name: "海盐青", swatches: CUSTOM_SWATCHES },
      { activate: false },
    );

    render(
      <ThemeManagerDialog
        open
        onOpenChange={vi.fn()}
        themes={listUiThemes()}
        activeThemeId="zcode"
        onSelectTheme={vi.fn()}
        onDuplicateTheme={vi.fn()}
        onImportThemes={vi.fn()}
        onDeleteTheme={vi.fn()}
      />,
    );

    await userEvent.click(
      screen.getByRole("button", { name: "导出主题 ZCode 经典" }),
    );
    expect(downloads.at(-1)).toBe("zcode.json");

    await userEvent.click(
      screen.getByRole("checkbox", { name: "选择主题 ZCode 经典" }),
    );
    await userEvent.click(
      screen.getByRole("checkbox", { name: "选择主题 海盐青" }),
    );
    const exportSelected = screen.getByRole("button", { name: "导出 (2)" });
    expect(exportSelected).toBeTruthy();
    await userEvent.click(exportSelected);
    expect(downloads.at(-1)).toBe("kenfutwork-themes.zip");
  });

  it("主题管理弹窗通过 Agent 创建与修改主题，并支持复制与删除", async () => {
    const onCreateTask = vi.fn();
    const onDuplicateTheme = vi.fn();
    const onDeleteTheme = vi.fn();
    saveCustomUiTheme(
      { id: "sea-salt", name: "海盐青", swatches: CUSTOM_SWATCHES },
      { activate: false },
    );

    render(
      <ThemeManagerDialog
        open
        onOpenChange={vi.fn()}
        themes={listUiThemes()}
        activeThemeId="zcode"
        onSelectTheme={vi.fn()}
        onDuplicateTheme={onDuplicateTheme}
        onImportThemes={vi.fn()}
        onDeleteTheme={onDeleteTheme}
        onCreateTask={onCreateTask}
      />,
    );

    const createButton = screen.getByRole("button", {
      name: "用 Agent 创建",
    });
    expect(createButton.querySelector("svg.lucide-wand-sparkles")).toBeTruthy();
    await userEvent.click(createButton);
    expect(onCreateTask).toHaveBeenCalledWith(
      expect.objectContaining({
        executionMode: "creative",
        initialPrompt: expect.stringContaining('basePack: "zcode-classic"'),
      }),
    );

    await userEvent.click(
      screen.getByRole("button", { name: "用 Agent 修改 海盐青" }),
    );
    expect(onCreateTask).toHaveBeenLastCalledWith(
      expect.objectContaining({
        initialPrompt: expect.stringContaining("修改主题「海盐青」"),
      }),
    );

    await userEvent.click(
      screen.getByRole("button", { name: "复制主题 ZCode 经典" }),
    );
    expect(onDuplicateTheme).toHaveBeenCalledWith(
      expect.objectContaining({ id: "zcode" }),
      "zcode-copy",
      "ZCode 经典 副本",
    );

    await userEvent.click(
      screen.getByRole("button", { name: "删除主题 海盐青" }),
    );
    expect(onDeleteTheme).toHaveBeenCalledWith("sea-salt");
  });

  it("主题管理弹窗支持导入单个 JSON 主题", async () => {
    const onImportThemes = vi.fn();
    render(
      <ThemeManagerDialog
        open
        onOpenChange={vi.fn()}
        themes={listUiThemes()}
        activeThemeId="zcode"
        onSelectTheme={vi.fn()}
        onDuplicateTheme={vi.fn()}
        onImportThemes={onImportThemes}
        onDeleteTheme={vi.fn()}
      />,
    );

    const content = JSON.stringify({
      id: "imported-theme",
      name: "导入主题",
      swatches: CUSTOM_SWATCHES,
    });
    const file = new File([content], "imported.json", {
      type: "application/json",
    });
    if (typeof file.text !== "function") {
      Object.defineProperty(file, "text", {
        value: async () => content,
      });
    }
    const input = screen.getByLabelText("选择主题文件");
    fireEvent.change(input, { target: { files: [file] } });
    await waitFor(() => {
      expect(onImportThemes).toHaveBeenCalledTimes(1);
    });
    const imported = onImportThemes.mock.calls[0]?.[0]?.[0];
    expect(imported).toMatchObject({
      id: "imported-theme",
      name: "导入主题",
      basePack: "zcode-classic",
    });
  });
});
