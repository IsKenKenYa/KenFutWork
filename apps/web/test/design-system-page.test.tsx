// @vitest-environment jsdom

import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import DesignSystemPage from "../src/app/design-system/page";
import { Providers } from "../src/components/providers";

const navMock = vi.hoisted(() => ({
  pathname: "/design-system",
}));

vi.mock("next/navigation", () => ({
  usePathname: () => navMock.pathname,
}));

vi.mock("../src/lib/local-access", () => ({
  LOCAL_ACCESS_LOST_EVENT: "kenfutwork:local-access-lost",
  LocalAccessError: class LocalAccessError extends Error {
    constructor(
      readonly status: number,
      message: string,
    ) {
      super(message);
    }
  },
  loadLocalInstance: () => new Promise(() => {}),
}));

afterEach(() => {
  cleanup();
  navMock.pathname = "/design-system";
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

  it("纯静态预览路由 /design-system 跳过本机连接边界，/workbench 仍受本机边界保护", () => {
    navMock.pathname = "/design-system";
    render(
      <Providers>
        <div data-testid="ds-child">设计系统内容</div>
      </Providers>,
    );
    expect(screen.getByTestId("ds-child")).toBeTruthy();

    cleanup();
    navMock.pathname = "/workbench";
    render(
      <Providers>
        <div data-testid="wb-child">工作台内容</div>
      </Providers>,
    );
    expect(screen.queryByTestId("wb-child")).toBeNull();
  });
});
