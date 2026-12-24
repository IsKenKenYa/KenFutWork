// @vitest-environment jsdom

import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it } from "vitest";
import DesignSystemPage from "../src/app/design-system/page";

afterEach(() => {
  cleanup();
});

describe("/design-system 活体组件矩阵与对比度检验页", () => {
  it("渲染五套内置风格包、实时切换深浅色与壳层变体，并展示 WCAG 对比度表", async () => {
    const user = userEvent.setup();
    render(<DesignSystemPage />);

    expect(
      screen.getByRole("heading", { name: "KenFut DesignSystem" }),
    ).toBeTruthy();
    expect(screen.getByText("WCAG 对比度全部通过")).toBeTruthy();

    // 切换瑞士网格风格包与深色模式
    await user.click(screen.getByRole("button", { name: /瑞士网格/ }));
    await user.click(screen.getByRole("tab", { name: "深色" }));
    expect(screen.getByText(/瑞士网格 · 深色/)).toBeTruthy();

    // 切换壳层对话流变体（文档流 -> 卡片气泡）
    await user.click(screen.getByRole("tab", { name: "卡片气泡" }));
    expect(screen.getByText("会话流（卡片气泡）")).toBeTruthy();

    // 打开标准 lg 规格弹窗
    await user.click(screen.getByRole("button", { name: "Dialog · LG" }));
    const dialog = screen.getByRole("dialog");
    expect(dialog.getAttribute("data-size")).toBe("lg");
    expect(screen.getByText("标准弹窗规格：LG")).toBeTruthy();
  });
});
