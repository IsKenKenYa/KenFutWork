// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AppearanceProvider, useAppearance } from "./appearance-context.js";
import { AppearanceStudio } from "./appearance-studio.js";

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

    fireEvent.click(screen.getByRole("tab", { name: "浮层卡片" }));
    expect(document.documentElement.getAttribute("data-kf-chrome")).toBe(
      "floating",
    );
  });

  it("低对比度自定义主色触发 WCAG 警告，非法 HEX 拒绝生效", () => {
    render(
      <AppearanceProvider>
        <AppearanceStudio />
      </AppearanceProvider>,
    );

    expect(screen.getByText("WCAG AA 通过")).toBeTruthy();

    const accentInput = screen.getByLabelText("主强调色");
    fireEvent.change(accentInput, { target: { value: "not-a-hex" } });
    fireEvent.click(screen.getByRole("button", { name: "应用" }));
    expect(screen.getByRole("alert").textContent).toContain("6 位十六进制");

    fireEvent.change(accentInput, { target: { value: "#e5e7eb" } });
    fireEvent.click(screen.getByRole("button", { name: "应用" }));
    expect(screen.getByText(/低对比度/)).toBeTruthy();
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
});
