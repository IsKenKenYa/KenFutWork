import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen } from "@testing-library/react";
import type { ComponentProps, ReactNode } from "react";
import { createContext } from "react";
import { afterEach, describe, expect, it } from "vitest";
import {
  type ThemeComponents,
  ThemeComponentsContext,
} from "../theme/components.js";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "./navigation.js";
import { Popover, PopoverContent, PopoverTrigger } from "./overlays.js";

afterEach(cleanup);

function MenuRoot({ children }: ComponentProps<"div">) {
  return <div data-testid="theme-menu-root">{children}</div>;
}

function MenuTrigger({ children, ...props }: ComponentProps<"button">) {
  return (
    <button type="button" {...props}>
      {children}
    </button>
  );
}

function MenuContent({ children }: ComponentProps<"div">) {
  return (
    <div role="menu" data-testid="theme-menu-content">
      {children}
    </div>
  );
}

function MenuItem({ children }: ComponentProps<"div">) {
  return (
    <div role="menuitem" tabIndex={-1}>
      {children}
    </div>
  );
}

const MenuGroup = ({ children }: { children?: ReactNode }) => (
  <div>{children}</div>
);

// 只替换 Root/Trigger/Content/Item，验证未传 presentation 时也会走主题菜单。
const menuTheme = {
  Root: MenuRoot,
  Trigger: MenuTrigger,
  Content: MenuContent,
  Item: MenuItem,
  Group: MenuGroup,
  Label: MenuGroup,
  CheckboxItem: MenuItem,
  RadioGroup: MenuGroup,
  RadioItem: MenuItem,
  Separator: MenuGroup,
  Shortcut: MenuGroup,
  Sub: MenuRoot,
  SubContent: MenuContent,
  SubTrigger: MenuTrigger,
  TriggerSlot: createContext(false),
} as unknown as NonNullable<ThemeComponents["Menu"]>;

function PopoverRoot({ children }: { children?: ReactNode }) {
  return <div data-testid="theme-popover-root">{children}</div>;
}

function PopoverTriggerPart({ children, ...props }: ComponentProps<"button">) {
  return (
    <button type="button" {...props}>
      {children}
    </button>
  );
}

function PopoverContentPart({ children, ...props }: ComponentProps<"div">) {
  return (
    <div data-testid="theme-popover-content" {...props}>
      {children}
    </div>
  );
}

const popoverTheme = {
  Root: PopoverRoot,
  Trigger: PopoverTriggerPart,
  Content: PopoverContentPart,
} as unknown as NonNullable<ThemeComponents["Popover"]>;

describe("菜单与浮层默认读取主题组件", () => {
  it("DropdownMenu 未传 presentation 时使用 theme.Menu", () => {
    render(
      <ThemeComponentsContext.Provider value={{ Menu: menuTheme }}>
        <DropdownMenu>
          <DropdownMenuTrigger>打开菜单</DropdownMenuTrigger>
          <DropdownMenuContent>
            <DropdownMenuItem>复制</DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </ThemeComponentsContext.Provider>,
    );

    expect(screen.getByTestId("theme-menu-root")).toBeTruthy();
    expect(screen.getByRole("menu")).toBeTruthy();
    expect(screen.getByRole("menuitem", { name: "复制" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "打开菜单" })).toBeTruthy();
  });

  it("DropdownMenu 同时提供 Menu 和 DropdownMenu 时按 presentation 选择并默认回退", () => {
    const dropdownRoot = ({ children }: ComponentProps<"div">) => (
      <div data-testid="theme-dropdown-root">{children}</div>
    );
    const dropdownTheme = { ...menuTheme, Root: dropdownRoot };

    const { rerender } = render(
      <ThemeComponentsContext.Provider
        value={{ Menu: menuTheme, DropdownMenu: dropdownTheme }}
      >
        <DropdownMenu>
          <DropdownMenuTrigger>默认</DropdownMenuTrigger>
          <DropdownMenuContent>
            <DropdownMenuItem>项</DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </ThemeComponentsContext.Provider>,
    );
    expect(screen.getByTestId("theme-menu-root")).toBeTruthy();

    rerender(
      <ThemeComponentsContext.Provider
        value={{ Menu: menuTheme, DropdownMenu: dropdownTheme }}
      >
        <DropdownMenu presentation="stretch">
          <DropdownMenuTrigger>拉伸</DropdownMenuTrigger>
          <DropdownMenuContent>
            <DropdownMenuItem>项</DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </ThemeComponentsContext.Provider>,
    );
    expect(screen.getByTestId("theme-dropdown-root")).toBeTruthy();

    rerender(
      <ThemeComponentsContext.Provider value={{ Menu: menuTheme }}>
        <DropdownMenu presentation="stretch">
          <DropdownMenuTrigger>回退</DropdownMenuTrigger>
          <DropdownMenuContent>
            <DropdownMenuItem>项</DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </ThemeComponentsContext.Provider>,
    );
    expect(screen.getByTestId("theme-menu-root")).toBeTruthy();
  });

  it("Popover 未传 presentation 时使用 theme.Popover", () => {
    render(
      <ThemeComponentsContext.Provider value={{ Popover: popoverTheme }}>
        <Popover>
          <PopoverTrigger>打开浮层</PopoverTrigger>
          <PopoverContent>浮层内容</PopoverContent>
        </Popover>
      </ThemeComponentsContext.Provider>,
    );

    expect(screen.getByTestId("theme-popover-root")).toBeTruthy();
    expect(screen.getByTestId("theme-popover-content")).toBeTruthy();
    expect(screen.getByRole("button", { name: "打开浮层" })).toBeTruthy();
  });
});
