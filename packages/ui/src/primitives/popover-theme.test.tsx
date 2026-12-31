import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createRef, useState } from "react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { loadThemeComponents } from "../theme/component-themes.js";
import { ThemeComponentsContext } from "../theme/components.js";
import { Button } from "./actions.js";
import {
  Popover,
  PopoverAnchor,
  PopoverContent,
  PopoverTrigger,
} from "./overlays.js";

beforeAll(() => {
  // jsdom 未实现 Web Animations API，UI SDK 关闭动画会读取 getAnimations。
  if (typeof Element !== "undefined" && !Element.prototype.getAnimations) {
    Element.prototype.getAnimations = () => [];
  }
});

afterEach(cleanup);

async function liquidTheme() {
  return loadThemeComponents("liquid-glass");
}

describe("主题 Popover 兼容层", () => {
  it("玻璃浮层保留按钮和触发器各自的引用与点击操作", async () => {
    const user = userEvent.setup();
    const theme = await liquidTheme();
    const trigger = createRef<HTMLButtonElement>();
    const child = createRef<HTMLButtonElement>();
    const actions: string[] = [];
    render(
      <ThemeComponentsContext.Provider value={theme}>
        <Popover>
          <PopoverTrigger
            asChild
            ref={trigger}
            onClick={() => actions.push("触发器")}
          >
            <Button bare ref={child} onClick={() => actions.push("按钮")}>
              对话分支
            </Button>
          </PopoverTrigger>
          <PopoverContent>分支列表</PopoverContent>
        </Popover>
      </ThemeComponentsContext.Provider>,
    );
    const button = screen.getByRole("button", { name: "对话分支" });
    expect(trigger.current).toBe(button);
    expect(child.current).toBe(button);
    await user.click(button);
    expect(button).toHaveAttribute("aria-expanded", "true");
    const panel = (await screen.findByText("分支列表")).closest(
      '[role="dialog"]',
    );
    expect(panel).toHaveAttribute("id", button.getAttribute("aria-controls"));
    expect(actions).toEqual(["按钮", "触发器"]);
  });

  it("主题下受控开关只通知一次，并能从内容关闭", async () => {
    const user = userEvent.setup();
    const theme = await liquidTheme();
    const onOpenChange = vi.fn();

    function Harness() {
      const [open, setOpen] = useState(false);
      return (
        <ThemeComponentsContext.Provider value={theme}>
          <Popover
            open={open}
            onOpenChange={(next) => {
              onOpenChange(next);
              setOpen(next);
            }}
          >
            <PopoverTrigger>打开</PopoverTrigger>
            <PopoverContent>
              <div>浮层内容</div>
            </PopoverContent>
          </Popover>
        </ThemeComponentsContext.Provider>
      );
    }

    render(<Harness />);
    const trigger = screen.getByRole("button", { name: "打开" });
    await user.click(trigger);
    const found = await screen.findByText("浮层内容");
    expect(found.closest('[role="dialog"]')).toBeTruthy();
    expect(onOpenChange).toHaveBeenCalledTimes(1);
    expect(onOpenChange).toHaveBeenLastCalledWith(true);

    await user.keyboard("{Escape}");
    expect(onOpenChange).toHaveBeenCalledTimes(2);
    expect(onOpenChange).toHaveBeenLastCalledWith(false);
    expect(trigger).toHaveFocus();
  });

  it("主题下 PopoverAnchor asChild 与虚拟锚点都能作为锚点工作", async () => {
    const theme = await liquidTheme();
    const { unmount } = render(
      <ThemeComponentsContext.Provider value={theme}>
        <Popover open>
          <PopoverAnchor asChild>
            <button type="button">锚点按钮</button>
          </PopoverAnchor>
          <PopoverContent>
            <div>锚点内容</div>
          </PopoverContent>
        </Popover>
      </ThemeComponentsContext.Provider>,
    );
    expect(await screen.findByText("锚点内容")).toBeTruthy();
    expect(screen.getByRole("button", { name: "锚点按钮" })).toBeTruthy();
    unmount();

    const virtualRef = {
      current: {
        getBoundingClientRect: () => new DOMRect(10, 20, 100, 30),
      },
    };
    render(
      <ThemeComponentsContext.Provider value={theme}>
        <Popover open>
          <PopoverAnchor virtualRef={virtualRef} />
          <PopoverContent>
            <div>虚拟锚点内容</div>
          </PopoverContent>
        </Popover>
      </ThemeComponentsContext.Provider>,
    );
    expect(await screen.findByText("虚拟锚点内容")).toBeTruthy();
  });

  it("主题下保留外部点击、Escape 与自动聚焦回调的阻止语义", async () => {
    const user = userEvent.setup();
    const theme = await liquidTheme();
    const onOpenChange = vi.fn();
    const focusedPanels: (EventTarget | null)[] = [];
    function onOpenAutoFocus(event: Event) {
      focusedPanels.push(event.currentTarget);
      event.preventDefault();
    }
    const onInteractOutside = vi.fn((event: Event) => event.preventDefault());
    const onEscapeKeyDown = vi.fn((event: Event) => event.preventDefault());

    render(
      <div>
        <button type="button">外部</button>
        <ThemeComponentsContext.Provider value={theme}>
          <Popover open onOpenChange={onOpenChange} modal={false}>
            <PopoverTrigger>打开</PopoverTrigger>
            <PopoverContent
              onOpenAutoFocus={onOpenAutoFocus}
              onInteractOutside={onInteractOutside}
              onEscapeKeyDown={onEscapeKeyDown}
            >
              <div>阻止关闭的内容</div>
            </PopoverContent>
          </Popover>
        </ThemeComponentsContext.Provider>
      </div>,
    );

    const content = await screen.findByText("阻止关闭的内容");
    expect(focusedPanels).toEqual([content.closest('[role="dialog"]')]);

    await user.click(screen.getByRole("button", { name: "外部" }));
    expect(onInteractOutside).toHaveBeenCalled();
    expect(onOpenChange).not.toHaveBeenCalledWith(false);

    await user.keyboard("{Escape}");
    expect(onEscapeKeyDown).toHaveBeenCalled();
    expect(onOpenChange).not.toHaveBeenCalledWith(false);
  });
});
