// @vitest-environment jsdom

import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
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

beforeAll(() => {
  if (typeof globalThis.ResizeObserver === "undefined") {
    globalThis.ResizeObserver = class ResizeObserver {
      observe() {}
      unobserve() {}
      disconnect() {}
    };
  }
  if (typeof globalThis.IntersectionObserver === "undefined") {
    globalThis.IntersectionObserver = class IntersectionObserver {
      root = null;
      rootMargin = "";
      thresholds = [];
      observe() {}
      unobserve() {}
      disconnect() {}
      takeRecords() {
        return [];
      }
    } as unknown as typeof IntersectionObserver;
  }
  if (
    typeof window !== "undefined" &&
    typeof window.matchMedia !== "function"
  ) {
    window.matchMedia = ((query: string) => ({
      matches: false,
      media: query,
      onchange: null,
      addListener: () => {},
      removeListener: () => {},
      addEventListener: () => {},
      removeEventListener: () => {},
      dispatchEvent: () => false,
    })) as typeof window.matchMedia;
  }
  if (typeof Element !== "undefined") {
    if (typeof Element.prototype.setPointerCapture !== "function") {
      Element.prototype.setPointerCapture = () => {};
    }
    if (typeof Element.prototype.releasePointerCapture !== "function") {
      Element.prototype.releasePointerCapture = () => {};
    }
    if (typeof Element.prototype.getAnimations !== "function") {
      Element.prototype.getAnimations = () => [];
    }
    if (typeof Element.prototype.scrollIntoView !== "function") {
      Element.prototype.scrollIntoView = () => {};
    }
  }
});

afterEach(() => {
  cleanup();
  navMock.pathname = "/design-system";
});

describe("/design-system 活体组件矩阵与对比度检验页", () => {
  it("渲染六套内置风格包、实时切换深浅色与壳层变体，并支持按需加载液态玻璃光学实验室", async () => {
    const user = userEvent.setup();
    render(<DesignSystemPage />);

    expect(
      screen.getByRole("heading", { name: "KenFut DesignSystem" }),
    ).toBeTruthy();
    expect(screen.getByText("WCAG 对比度全部通过")).toBeTruthy();

    // 默认 KenFut 工坊下，液态玻璃光学实验室尚未加载，但全部 22 组多主题原语均可交互
    expect(screen.getByText("按需加载 · 0 KB 首屏占用")).toBeTruthy();
    expect(screen.getByRole("combobox", { name: "演示多层搜索" })).toBeTruthy();
    expect(screen.getByRole("slider", { name: "折射与采样精度" })).toBeTruthy();
    expect(
      screen.getByText("22 组多主题基础原语已全部接入同一设计系统。"),
    ).toBeTruthy();
    await user.click(screen.getByRole("tab", { name: "动效" }));
    expect(
      screen.getByText("液态玻璃下切换明暗模式可体验全屏光带扫屏转场。"),
    ).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "AlertDialog" }));
    expect(screen.getByText("应用主题更改？")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "取消" }));

    // 切换瑞士网格风格包与深色模式，并验证同步到 documentElement 以便 Portal 浮层共享主题色
    await user.click(screen.getByRole("button", { name: /瑞士网格/ }));
    await user.click(screen.getByRole("tab", { name: "深色" }));
    expect(screen.getByText(/瑞士网格 · 深色/)).toBeTruthy();
    expect(document.documentElement.getAttribute("data-kf-pack")).toBe(
      "swiss-grid",
    );

    // 切换至可选的液态玻璃风格包并按需渲染浅白折射光学实验室，同时全页基础原语升级为液态玻璃宿主
    await user.click(screen.getByRole("button", { name: /液态玻璃.*WebGL2/ }));
    expect(screen.getByText(/液态玻璃 · 深色/)).toBeTruthy();
    expect(screen.getByText("WebGL2 光学折射已激活")).toBeTruthy();
    expect(
      document.querySelectorAll("[data-glass-host]").length,
    ).toBeGreaterThan(5);
    const playBtn = await screen.findByRole(
      "button",
      { name: "播放预览" },
      { timeout: 5000 },
    );
    await user.click(playBtn);
    expect(screen.getByRole("button", { name: "暂停预览" })).toBeTruthy();

    // 切换壳层对话流变体（文档流 -> 卡片气泡）
    await user.click(screen.getByRole("tab", { name: "卡片气泡" }));
    expect(screen.getByText("会话流（卡片气泡）")).toBeTruthy();

    // 打开标准 lg 规格弹窗
    await user.click(screen.getByRole("button", { name: "Dialog · LG" }));
    const dialog = screen.getByRole("dialog");
    expect(dialog.getAttribute("data-size")).toBe("lg");
    expect(screen.getByText("标准弹窗规格：LG")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "确认" }));

    // 打开「从 Agent 创建主题」弹窗，生成带分区规范的指令
    await user.click(screen.getByRole("button", { name: "从 Agent 创建主题" }));
    expect(
      screen.getByRole("textbox", { name: "Agent 主题创建指令" }),
    ).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "关闭" }));

    // 导入覆盖 --kf-primary 且设置低对比度的主题包：
    // 1) 页面容器不再重复声明 data-kf-pack 遮蔽根变量（与 Portal 共享同一 documentElement 变量源）
    // 2) data-kf-surface 写入文档根节点
    // 3) WCAG 徽章按导入后的真实配色标红告警
    await user.click(screen.getByRole("button", { name: "导入 / 导出主题包" }));
    const jsonBox = screen.getByRole("textbox", { name: "标准主题包 JSON" });
    fireEvent.change(jsonBox, {
      target: {
        value: JSON.stringify({
          schemaVersion: 1,
          id: "white-on-white",
          name: "低对比测试包",
          basePack: "warm-paper",
          surface: "frosted",
          swatches: {
            light: ["#f5f2eb", "#ede8dc", "#fcfaf5", "#9a4408"],
            dark: ["#161412", "#1c1916", "#25211c", "#f5a623"],
          },
          zones: {
            global: {
              light: {
                "--kf-bg": "#ffffff",
                "--kf-fg": "#ffffff",
                "--kf-primary": "#0a5ec2",
              },
            },
          },
        }),
      },
    });
    await user.click(screen.getByRole("button", { name: "导入并应用" }));

    // 切回浅色态触发 zones.global.light 生效与 WCAG 检查
    await user.keyboard("{Escape}");
    await user.click(screen.getByRole("tab", { name: "浅色" }));
    expect(document.documentElement.getAttribute("data-kf-pack")).toBe(
      "warm-paper",
    );
    expect(document.documentElement.getAttribute("data-kf-surface")).toBe(
      "frosted",
    );
    expect(
      document.documentElement.style.getPropertyValue("--kf-primary"),
    ).toBe("#0a5ec2");
    expect(document.body.querySelector("[data-kf-pack]")).toBeNull();
    expect(screen.getByText("存在低对比风险")).toBeTruthy();

    // 剪贴板写入被拒绝时显示明确错误提示而非伪造成功
    const originalClipboard = navigator.clipboard;
    const originalExecCommand = document.execCommand;
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: {
        writeText: vi.fn().mockRejectedValue(new Error("denied")),
      },
    });
    document.execCommand = vi.fn().mockReturnValue(false);
    try {
      await user.click(
        screen.getByRole("button", { name: "导入 / 导出主题包" }),
      );
      await user.click(screen.getByRole("button", { name: "复制 JSON" }));
      expect(
        within(screen.getByRole("dialog")).getByRole("alert").textContent,
      ).toContain("复制失败");
    } finally {
      Object.defineProperty(navigator, "clipboard", {
        configurable: true,
        value: originalClipboard,
      });
      document.execCommand = originalExecCommand;
    }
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
