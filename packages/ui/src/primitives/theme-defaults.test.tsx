import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { loadThemeComponents } from "../theme/component-themes.js";
import { ThemeComponentsContext } from "../theme/components.js";
import { Button } from "./actions.js";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "./navigation.js";
import { Popover, PopoverContent, PopoverTrigger } from "./overlays.js";

afterEach(cleanup);

describe("菜单与浮层默认读取主题组件", () => {
  it.each([
    ["两种菜单", undefined, false],
    ["两种菜单", "grow", false],
    ["两种菜单", "stretch", true],
    ["仅 Menu", "stretch", false],
    ["仅 DropdownMenu", undefined, true],
    ["仅 DropdownMenu", "grow", true],
  ] as const)("%s，展示方式 %s", async (available, presentation, stagger) => {
    const { Menu, DropdownMenu: Stretch } = await loadThemeComponents(
      "zcode-classic",
      { Menu: "liquid-glass" },
    );
    if (!Menu || !Stretch) throw new Error("缺少玻璃菜单");
    const components = {
      ...(available !== "仅 DropdownMenu" && { Menu }),
      ...(available !== "仅 Menu" && { DropdownMenu: Stretch }),
    };
    render(
      <ThemeComponentsContext.Provider value={components}>
        <Button>普通按钮</Button>
        <DropdownMenu defaultOpen {...(presentation && { presentation })}>
          <DropdownMenuTrigger>操作</DropdownMenuTrigger>
          <DropdownMenuContent>
            <DropdownMenuItem>复制</DropdownMenuItem>
            <DropdownMenuItem>粘贴</DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </ThemeComponentsContext.Provider>,
    );
    expect(
      screen.getByRole("button", { name: "普通按钮" }),
    ).not.toHaveAttribute("data-glass-host");
    const trigger = screen.getByRole("button", { name: "操作" });
    const item = await screen.findByText("粘贴");
    const menu = item.closest('[role="menu"]');
    expect(menu).toHaveAttribute("data-glass-popup");
    expect(menu).toHaveAttribute("id", trigger.getAttribute("aria-controls"));
    expect(item).toHaveAttribute("role", "menuitem");
    // 拉伸菜单依次显示各项，普通菜单整体展开。
    expect(item.style.getPropertyValue("--glass-i")).toBe(stagger ? "1" : "");
  });

  it("同一菜单只有触发按钮连接到面板，旁边的操作保留自己的样式", async () => {
    const components = await loadThemeComponents("liquid-glass");
    render(
      <ThemeComponentsContext.Provider value={components}>
        <DropdownMenu>
          <Button variant="ghost">刷新</Button>
          <DropdownMenuTrigger asChild>
            <Button variant="ghost">更多</Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent>
            <DropdownMenuItem>导出</DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </ThemeComponentsContext.Provider>,
    );
    const trigger = screen.getByRole("button", { name: "更多" });
    expect(trigger).toHaveAttribute("aria-haspopup", "menu");
    expect(trigger).toHaveAttribute("data-glass-host");
    expect(screen.getByRole("button", { name: "刷新" })).not.toHaveAttribute(
      "data-glass-host",
    );
  });

  it("只替换浮层时使用玻璃面板并保留经典按钮", async () => {
    const components = await loadThemeComponents("zcode-classic", {
      Popover: "liquid-glass",
    });
    render(
      <ThemeComponentsContext.Provider value={components}>
        <Button>普通按钮</Button>
        <Popover defaultOpen>
          <PopoverTrigger>打开浮层</PopoverTrigger>
          <PopoverContent>浮层内容</PopoverContent>
        </Popover>
      </ThemeComponentsContext.Provider>,
    );
    const trigger = screen.getByRole("button", { name: "打开浮层" });
    const content = await screen.findByText("浮层内容");
    const panel = content.closest('[role="dialog"]');
    expect(panel).toHaveAttribute("data-glass-popup");
    expect(panel).toHaveAttribute("id", trigger.getAttribute("aria-controls"));
    expect(
      screen.getByRole("button", { name: "普通按钮" }),
    ).not.toHaveAttribute("data-glass-host");
  });
});
