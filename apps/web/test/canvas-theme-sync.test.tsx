import { AppearanceProvider, useAppearance } from "@kenfutwork/ui";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ThemeProvider } from "next-themes";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  buildWorkbenchCanvasHostTheme,
  useKenFutCanvasTheme,
} from "../src/components/canvas/kenfut-canvas-toolbar";
import { ZCodeIntlProvider } from "../src/components/workbench/zcode/i18n/IntlProvider";
import { DEFAULT_CODE_PREVIEW_SETTINGS } from "../src/components/workbench/zcode/lib/codePreviewSettings";
import {
  DEFAULT_UI_THEME_ID,
  setActiveUiThemeId,
} from "../src/components/workbench/zcode/lib/uiThemes";
import { AppearanceSectionContent } from "../src/components/workbench/zcode/settingsCodePreview";

beforeEach(() => {
  window.localStorage.clear();
  document.documentElement.className = "dark";
  document.documentElement.removeAttribute("data-ui-theme");
  document.documentElement.removeAttribute("data-kf-pack");
  document.documentElement.removeAttribute("data-kf-surface");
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
  setActiveUiThemeId(DEFAULT_UI_THEME_ID);
  window.localStorage.clear();
  vi.unstubAllGlobals();
});

function CanvasThemeBridgeProbe() {
  const [
    canvasTheme,
    setCanvasTheme,
    followWorkbench,
    setFollowWorkbench,
    hostTheme,
  ] = useKenFutCanvasTheme();
  const appearance = useAppearance();
  return (
    <div>
      <output data-testid="canvas-theme">{canvasTheme}</output>
      <output data-testid="follow-flag">{String(followWorkbench)}</output>
      <output data-testid="host-label">{hostTheme.label ?? ""}</output>
      <output data-testid="host-surface">{hostTheme.surface ?? ""}</output>
      <output data-testid="host-grid">{hostTheme.grid ?? ""}</output>
      <output data-testid="host-bg">{hostTheme.tokens?.bg ?? ""}</output>
      <output data-testid="host-bg-image">
        {hostTheme.tokens?.bgImage ?? ""}
      </output>
      <button type="button" onClick={() => setActiveUiThemeId("nordic-slate")}>
        切极光石板
      </button>
      <button
        type="button"
        onClick={() => {
          appearance.updateAppearance({
            darkThemeId: "liquid-glass",
            lightThemeId: "liquid-glass",
          });
          setActiveUiThemeId("liquid-glass");
        }}
      >
        切液态玻璃
      </button>
      <button
        type="button"
        onClick={() => {
          appearance.updateAppearance({
            darkThemeId: "swiss-grid",
            lightThemeId: "swiss-grid",
          });
          setActiveUiThemeId("swiss-grid");
        }}
      >
        切瑞士网格
      </button>
      <button type="button" onClick={() => setCanvasTheme("riso")}>
        切独立孔版印刷
      </button>
      <button type="button" onClick={() => setFollowWorkbench(true)}>
        恢复跟随宿主
      </button>
    </div>
  );
}

describe("工作台与独立画布主题双向联动", () => {
  it("buildWorkbenchCanvasHostTheme 为不同风格包生成正确的表面材质、网格与无环 --kf-* 令牌", () => {
    const liquid = buildWorkbenchCanvasHostTheme({
      scheme: "dark",
      label: "液态玻璃",
      themeId: "liquid-glass",
    });
    expect(liquid.surface).toBe("liquid");
    expect(liquid.tokens?.bg).toBe("var(--kf-bg)");
    expect(liquid.tokens?.bgImage).toBe("var(--kf-bg-gradient, none)");
    expect(liquid.tokens?.blur).toBe("20px");

    const swiss = buildWorkbenchCanvasHostTheme({
      scheme: "light",
      label: "瑞士网格",
      themeId: "swiss-grid",
    });
    expect(swiss.basePreset).toBe("swiss");
    expect(swiss.grid).toBe("lines");
    expect(swiss.gridGap).toBe(32);
    expect(swiss.tokens?.radius).toBe("0px");
  });

  it("工作台切极光石板、液态玻璃与瑞士网格时画布宿主联动实时响应，且可在独立预设与恢复跟随间自由切换", async () => {
    const user = userEvent.setup();
    render(
      <ThemeProvider attribute="class" defaultTheme="dark" enableSystem={false}>
        <AppearanceProvider overrideScheme="dark">
          <CanvasThemeBridgeProbe />
        </AppearanceProvider>
      </ThemeProvider>,
    );

    expect(screen.getByTestId("follow-flag").textContent).toBe("true");
    expect(screen.getByTestId("host-bg").textContent).toBe("var(--kf-bg)");

    await user.click(screen.getByRole("button", { name: "切极光石板" }));
    await waitFor(() => {
      expect(screen.getByTestId("host-label").textContent).toBe("极光石板");
      expect(screen.getByTestId("host-surface").textContent).toBe("solid");
    });

    await user.click(screen.getByRole("button", { name: "切液态玻璃" }));
    await waitFor(() => {
      expect(screen.getByTestId("host-label").textContent).toBe("液态玻璃");
      expect(screen.getByTestId("host-surface").textContent).toBe("liquid");
      expect(screen.getByTestId("host-bg-image").textContent).toBe(
        "var(--kf-bg-gradient, none)",
      );
    });

    await user.click(screen.getByRole("button", { name: "切瑞士网格" }));
    await waitFor(() => {
      expect(screen.getByTestId("host-label").textContent).toBe("瑞士网格");
      expect(screen.getByTestId("host-grid").textContent).toBe("lines");
    });

    // 手动选独立画布预设后切为非跟随态
    await user.click(screen.getByRole("button", { name: "切独立孔版印刷" }));
    await waitFor(() => {
      expect(screen.getByTestId("follow-flag").textContent).toBe("false");
      expect(screen.getByTestId("canvas-theme").textContent).toBe("riso");
    });
    expect(window.localStorage.getItem("kenfut-canvas:theme")).toBe("riso");

    // 一键恢复跟随宿主主题后清除独立覆盖
    await user.click(screen.getByRole("button", { name: "恢复跟随宿主" }));
    await waitFor(() => {
      expect(screen.getByTestId("follow-flag").textContent).toBe("true");
    });
    expect(window.localStorage.getItem("kenfut-canvas:theme")).toBeNull();
  });

  it("外观设置页提供「画布跟随工作台主题」开关，关闭后展示并可切换独立画布预设", async () => {
    const user = userEvent.setup();
    render(
      <ThemeProvider attribute="class" defaultTheme="dark" enableSystem={false}>
        <AppearanceProvider overrideScheme="dark">
          <ZCodeIntlProvider initialLocale="zh-CN">
            <AppearanceSectionContent
              theme="zai-dark"
              setTheme={() => {}}
              codePreviewSettings={DEFAULT_CODE_PREVIEW_SETTINGS}
              setCodePreviewSettings={() => {}}
              uiFontSizePx={14}
              setUiFontSizePx={() => {}}
            />
          </ZCodeIntlProvider>
        </AppearanceProvider>
      </ThemeProvider>,
    );

    const followSwitch = screen.getByRole("switch", {
      name: "画布跟随工作台主题",
    });
    expect(followSwitch.getAttribute("data-state")).toBe("checked");
    expect(screen.queryByRole("button", { name: "节点工坊" })).toBeNull();

    await user.click(followSwitch);
    expect(followSwitch.getAttribute("data-state")).toBe("unchecked");

    const blenderBtn = screen.getByRole("button", { name: "节点工坊" });
    await user.click(blenderBtn);
    expect(blenderBtn.getAttribute("aria-pressed")).toBe("true");
    expect(window.localStorage.getItem("kenfut-canvas:theme")).toBe("blender");
  });

  it("启用壁纸时宿主联动画布自动切为半透明透底，且外观设置页可直接切换内置壁纸并调节强度", async () => {
    const user = userEvent.setup();
    const withWallpaperDark = buildWorkbenchCanvasHostTheme({
      scheme: "dark",
      label: "液态玻璃",
      themeId: "liquid-glass",
      wallpaperActive: true,
    });
    expect(withWallpaperDark.tokens?.bg).toBe(
      "color-mix(in oklab, var(--kf-bg) 42%, transparent)",
    );
    expect(withWallpaperDark.tokens?.bgImage).toBe("none");

    const withWallpaperLight = buildWorkbenchCanvasHostTheme({
      scheme: "light",
      label: "液态玻璃",
      themeId: "liquid-glass",
      wallpaperActive: true,
    });
    expect(withWallpaperLight.tokens?.bg).toBe(
      "color-mix(in oklab, var(--kf-bg) 46%, transparent)",
    );

    render(
      <ThemeProvider attribute="class" defaultTheme="dark" enableSystem={false}>
        <AppearanceProvider overrideScheme="dark">
          <ZCodeIntlProvider initialLocale="zh-CN">
            <AppearanceSectionContent
              theme="zai-dark"
              setTheme={() => {}}
              codePreviewSettings={DEFAULT_CODE_PREVIEW_SETTINGS}
              setCodePreviewSettings={() => {}}
              uiFontSizePx={14}
              setUiFontSizePx={() => {}}
            />
          </ZCodeIntlProvider>
        </AppearanceProvider>
      </ThemeProvider>,
    );

    const presetBtn = screen.getByRole("button", { name: "棱镜丝绸" });
    await user.click(presetBtn);
    await waitFor(() => {
      expect(document.documentElement.getAttribute("data-kf-wallpaper")).toBe(
        "active",
      );
      expect(presetBtn.getAttribute("aria-pressed")).toBe("true");
    });

    expect(screen.getByRole("slider", { name: "壁纸强度" })).toBeTruthy();
    expect(screen.getByRole("slider", { name: "壁纸模糊" })).toBeTruthy();

    await user.click(screen.getByRole("button", { name: "清除" }));
    await waitFor(() => {
      expect(
        document.documentElement.getAttribute("data-kf-wallpaper"),
      ).toBeNull();
    });
  });
});
