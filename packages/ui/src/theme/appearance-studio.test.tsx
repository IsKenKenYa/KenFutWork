// @vitest-environment jsdom
import {
  type AppearanceCustomTheme,
  DEFAULT_APPEARANCE_SETTINGS,
} from "@kenfutwork/shared";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AppearanceProvider, useAppearance } from "./appearance-context.js";
import { AppearanceStudio } from "./appearance-studio.js";
import { migrateLegacyLocalAppearance } from "./engine.js";
import {
  clearLocalWallpaperDataUrl,
  WallpaperBackdrop,
  WallpaperSelector,
} from "./wallpapers.js";

afterEach(() => {
  cleanup();
  localStorage.clear();
  document.documentElement.className = "";
  document.documentElement.removeAttribute("data-kf-pack");
  document.documentElement.removeAttribute("data-kf-chat");
  document.documentElement.removeAttribute("data-kf-sidebar");
  document.documentElement.removeAttribute("data-kf-chrome");
});

function ThemeProbe() {
  const { activeThemeId, canvasThemeId, resolvedScheme } = useAppearance();
  return (
    <div data-testid="probe">
      {`${activeThemeId}|${canvasThemeId}|${resolvedScheme}`}
    </div>
  );
}

describe("AppearanceProvider 与 AppearanceStudio", () => {
  it("切换风格包、独立深浅色配对与结构变体时单帧同步到根元素并回调持久化", () => {
    const onPersist = vi.fn();
    render(
      <AppearanceProvider onPersist={onPersist}>
        <ThemeProbe />
        <AppearanceStudio />
      </AppearanceProvider>,
    );

    expect(document.documentElement.getAttribute("data-kf-pack")).toBe(
      "kenfut-studio",
    );

    fireEvent.click(screen.getByRole("button", { name: /瑞士网格/ }));
    expect(document.documentElement.getAttribute("data-kf-pack")).toBe(
      "swiss-grid",
    );
    expect(screen.getByTestId("probe").textContent).toContain("swiss");
    expect(onPersist).toHaveBeenCalled();

    fireEvent.click(screen.getByRole("tab", { name: "卡片气泡" }));
    expect(document.documentElement.getAttribute("data-kf-chat")).toBe("cards");

    fireEvent.click(screen.getByRole("tab", { name: "紧凑窄轨" }));
    expect(document.documentElement.getAttribute("data-kf-sidebar")).toBe(
      "rail",
    );

    fireEvent.click(screen.getByRole("tab", { name: "浮卡" }));
    expect(document.documentElement.getAttribute("data-kf-chrome")).toBe(
      "floating",
    );
  });

  it("支持从 Agent 创建主题并按标准规范生成带分区字段的提示词", () => {
    const onCreateWithAgent = vi.fn();
    render(
      <AppearanceProvider>
        <AppearanceStudio onCreateWithAgent={onCreateWithAgent} />
      </AppearanceProvider>,
    );

    expect(screen.getByText("WCAG AA 通过")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "从 Agent 创建" }));
    const reqInput = screen.getByLabelText("期望的主题风格描述");
    fireEvent.change(reqInput, {
      target: { value: "基于液态玻璃改一套浅雾白变种" },
    });
    fireEvent.click(screen.getByRole("button", { name: "生成主题创建指令" }));
    expect(onCreateWithAgent).toHaveBeenCalledTimes(1);
    const prompt = onCreateWithAgent.mock.calls[0]?.[0] as string;
    expect(prompt).toContain("schemaVersion: 1");
    expect(prompt).toContain("zones");
    expect(prompt).toContain("基于液态玻璃改一套浅雾白变种");
  });

  it("支持画布独立预设覆写与主题包 JSON 导出导入闭环", () => {
    render(
      <AppearanceProvider>
        <ThemeProbe />
        <AppearanceStudio />
      </AppearanceProvider>,
    );

    const syncSwitch = screen.getByRole("switch", {
      name: /画布跟随全局风格/,
    });
    fireEvent.click(syncSwitch);
    fireEvent.click(screen.getByRole("button", { name: "暗房深色" }));
    expect(screen.getByTestId("probe").textContent).toContain("darkroom");

    fireEvent.click(screen.getByRole("button", { name: "导出 JSON" }));
    const textarea = screen.getByRole("textbox", { name: "主题包 JSON" });
    const exported = (textarea as HTMLTextAreaElement).value;
    expect(exported).toContain('"schemaVersion": 1');

    fireEvent.click(screen.getByRole("button", { name: "恢复默认" }));
    expect(screen.getByTestId("probe").textContent).toContain("kenfut-studio");

    fireEvent.change(textarea, { target: { value: "{bad json" } });
    fireEvent.click(screen.getByRole("button", { name: "应用主题包" }));
    expect(screen.getByRole("alert").textContent).toContain("导入失败");

    fireEvent.change(textarea, { target: { value: exported } });
    fireEvent.click(screen.getByRole("button", { name: "应用主题包" }));
    expect(screen.getByTestId("probe").textContent).toContain(
      "custom-kenfut-studio",
    );
  });

  it("导入低对比度自定义主题时按实际色板与令牌报警，超 32 个主题上限优雅报错", () => {
    const existing32: AppearanceCustomTheme[] = Array.from(
      { length: 32 },
      (_, index) => ({
        schemaVersion: 1,
        id: `saved-${index + 1}`,
        name: `主题 ${index + 1}`,
        tagline: "已保存主题",
        basePack: "kenfut-studio",
        swatches: {
          light: ["#f7f8fa", "#eff1f5", "#ffffff", "#2e63fa"],
          dark: ["#111317", "#15181f", "#1b2029", "#7ea2ff"],
        },
      }),
    );

    render(
      <AppearanceProvider
        initialSettings={{
          ...DEFAULT_APPEARANCE_SETTINGS,
          customThemes: existing32,
        }}
      >
        <AppearanceStudio />
      </AppearanceProvider>,
    );

    fireEvent.click(screen.getByRole("button", { name: "导入 JSON" }));
    const textarea = screen.getByRole("textbox", { name: "主题包 JSON" });

    fireEvent.change(textarea, {
      target: {
        value: JSON.stringify({
          schemaVersion: 1,
          id: "overflow-33",
          name: "第 33 个主题",
          tagline: "超上限",
          basePack: "kenfut-studio",
          swatches: {
            light: ["#f7f8fa", "#eff1f5", "#ffffff", "#2e63fa"],
            dark: ["#111317", "#15181f", "#1b2029", "#7ea2ff"],
          },
        }),
      },
    });
    fireEvent.click(screen.getByRole("button", { name: "应用主题包" }));
    expect(screen.getByRole("alert").textContent).toContain("导入失败");

    fireEvent.change(textarea, {
      target: {
        value: JSON.stringify({
          schemaVersion: 1,
          id: "saved-1",
          name: "低对比测试",
          tagline: "背景与正文同色",
          basePack: "kenfut-studio",
          swatches: {
            light: ["#111318", "#111318", "#111318", "#111318"],
            dark: ["#111317", "#15181f", "#1b2029", "#7ea2ff"],
          },
          tokens: {
            light: { "--kf-fg": "#111318" },
          },
        }),
      },
    });
    fireEvent.click(screen.getByRole("button", { name: "应用主题包" }));
    expect(screen.getByText(/低对比度/)).toBeTruthy();
  });

  it("保留旧版画布预设与外部字号设置：切画布不覆盖外部 --ui-font-size 且自动迁移旧缓存", () => {
    localStorage.setItem("kenfut-canvas:theme", "darkroom");
    localStorage.setItem("zcode-ui-font-size-px", "17");
    const migrated = migrateLegacyLocalAppearance(localStorage);
    expect(migrated?.canvasSync).toEqual({
      followWorkbench: false,
      overrideThemeId: "darkroom",
    });
    expect(migrated?.typography.baseFontSizePx).toBe(17);

    localStorage.clear();
    render(
      <AppearanceProvider initialSettings={DEFAULT_APPEARANCE_SETTINGS}>
        <AppearanceStudio />
      </AppearanceProvider>,
    );

    document.documentElement.style.setProperty("--ui-font-size", "18px");

    fireEvent.click(screen.getByRole("switch", { name: /画布跟随全局风格/ }));
    expect(
      document.documentElement.style.getPropertyValue("--ui-font-size"),
    ).toBe("18px");
  });

  it("WallpaperBackdrop 与 WallpaperSelector 支持无壁纸零节点、内置预设、安全图片链接校验与滑块调节", () => {
    void clearLocalWallpaperDataUrl();
    const { container, rerender } = render(
      <WallpaperBackdrop
        wallpaper={DEFAULT_APPEARANCE_SETTINGS.wallpaper}
        scheme="light"
      />,
    );
    expect(container.querySelector('[data-slot="wallpaper-backdrop"]')).toBe(
      null,
    );

    rerender(
      <WallpaperBackdrop
        wallpaper={{
          kind: "preset",
          presetId: "prism-silk",
          customUrl: null,
          hasLocalImage: false,
          opacity: 80,
          blurPx: 4,
        }}
        scheme="dark"
      />,
    );
    const presetLayer = container.querySelector(
      '[data-slot="wallpaper-backdrop"]',
    );
    expect(presetLayer?.getAttribute("data-kf-wallpaper-preset")).toBe(
      "prism-silk",
    );
    expect(presetLayer?.hasAttribute("data-glass-backdrop")).toBe(true);
    // 必须使用 -z-10 垫底，不遮挡静态流路由与错误边界页
    expect(presetLayer?.className).toContain("-z-10");
    expect(presetLayer?.className).not.toContain("z-0");

    rerender(
      <WallpaperBackdrop
        wallpaper={{
          kind: "custom",
          presetId: "none",
          customUrl: "https://example.test/bg.webp",
          hasLocalImage: false,
          opacity: 70,
          blurPx: 6,
        }}
        scheme="light"
      />,
    );
    const img = container.querySelector("img");
    expect(img?.getAttribute("src")).toBe("https://example.test/bg.webp");
    expect(img?.hasAttribute("crossorigin")).toBe(false);

    // 非法协议链接不渲染任何背景节点
    rerender(
      <WallpaperBackdrop
        wallpaper={{
          kind: "custom",
          presetId: "none",
          customUrl: "javascript:alert(1)",
          hasLocalImage: false,
          opacity: 80,
          blurPx: 0,
        }}
        scheme="light"
      />,
    );
    expect(container.querySelector('[data-slot="wallpaper-backdrop"]')).toBe(
      null,
    );

    cleanup();
    const onChange = vi.fn();
    render(
      <WallpaperSelector
        wallpaper={DEFAULT_APPEARANCE_SETTINGS.wallpaper}
        scheme="dark"
        onChange={onChange}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "棱镜丝绸" }));
    expect(onChange).toHaveBeenCalledWith({
      kind: "preset",
      presetId: "prism-silk",
      customUrl: null,
      hasLocalImage: false,
    });

    fireEvent.click(screen.getByRole("button", { name: "图片链接" }));
    const urlInput = screen.getByRole("textbox", { name: "壁纸图片链接" });
    fireEvent.change(urlInput, { target: { value: "javascript:alert(1)" } });
    fireEvent.click(screen.getByRole("button", { name: "应用" }));
    expect(screen.getByRole("alert").textContent).toContain("有效");

    fireEvent.change(urlInput, {
      target: { value: "https://example.test/studio.png" },
    });
    fireEvent.click(screen.getByRole("button", { name: "应用" }));
    expect(onChange).toHaveBeenCalledWith({
      kind: "custom",
      presetId: "none",
      customUrl: "https://example.test/studio.png",
      hasLocalImage: false,
    });

    // 孤儿 hasLocalImage: true 且本机图片缺失时：提示失效、提供清除按钮且不触发全局透底
    cleanup();
    const isolatedChange = vi.fn();
    render(
      <WallpaperSelector
        wallpaper={{
          kind: "custom",
          presetId: "none",
          customUrl: null,
          hasLocalImage: true,
          opacity: 80,
          blurPx: 0,
        }}
        scheme="dark"
        localDataUrl={null}
        onLocalImageChange={isolatedChange}
        onChange={onChange}
      />,
    );
    expect(screen.getByRole("status").textContent).toContain("已失效");
    fireEvent.click(screen.getByRole("button", { name: "清除" }));
    expect(isolatedChange).toHaveBeenCalledWith(null);

    // AppearanceProvider.resetAppearance() 必须同步重置壁纸并清除 data-kf-wallpaper
    cleanup();
    render(
      <AppearanceProvider
        initialSettings={{
          ...DEFAULT_APPEARANCE_SETTINGS,
          wallpaper: {
            kind: "preset",
            presetId: "prism-silk",
            customUrl: null,
            hasLocalImage: false,
            opacity: 80,
            blurPx: 4,
          },
        }}
      >
        <AppearanceStudio />
      </AppearanceProvider>,
    );
    expect(document.documentElement.getAttribute("data-kf-wallpaper")).toBe(
      "active",
    );
    fireEvent.click(screen.getByRole("button", { name: "恢复默认" }));
    expect(
      document.documentElement.getAttribute("data-kf-wallpaper"),
    ).toBeNull();
  });
});
