import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { DesktopWorkbenchTitlebar } from "../src/components/workbench/zcode/host/DesktopWorkbenchTitlebar";
import {
  createMacDesktopChrome,
  installDesktopTitlebarDrag,
} from "../src/components/workbench/zcode/host/desktopChrome";

let release: (() => void) | undefined;
afterEach(() => {
  cleanup();
  release?.();
  vi.unstubAllGlobals();
});

it("原标题栏按钮与红绿灯安全区共行，拖动不吞按钮，全屏恢复原边距并释放原生订阅", async () => {
  let fullscreen = false;
  let resize: (() => void) | undefined;
  const unlisten = vi.fn();
  const native = {
    startDragging: vi.fn(async () => {}),
    toggleMaximize: vi.fn(async () => {}),
    setTheme: vi.fn(async () => {}),
    isFullscreen: vi.fn(async () => fullscreen),
    onResized: vi.fn(async (handler: () => void) => {
      resize = handler;
      return unlisten;
    }),
  };
  vi.stubGlobal("navigator", {
    userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X)",
  });
  vi.stubGlobal("__TAURI__", { window: { getCurrentWindow: () => native } });
  release = installDesktopTitlebarDrag(document);
  const toggle = vi.fn();
  const view = render(
    <DesktopWorkbenchTitlebar isSidebarVisible onToggleSidebar={toggle} />,
  );
  const button = screen.getByRole("button", { name: "切换侧边栏" });
  fireEvent.mouseDown(button, { button: 0 });
  fireEvent.click(button);
  expect(toggle).toHaveBeenCalledOnce();
  expect(native.startDragging).not.toHaveBeenCalled();
  const region = screen.getByTestId("desktop-titlebar-drag-region");
  fireEvent.mouseDown(region, { button: 0 });
  expect(native.startDragging).toHaveBeenCalledOnce();
  fireEvent.doubleClick(region);
  expect(native.toggleMaximize).toHaveBeenCalledOnce();
  await waitFor(() =>
    expect(
      view.container
        .querySelector('[style*="padding-left"]')
        ?.getAttribute("style"),
    ).toContain("96px"),
  );
  await act(async () => {
    fullscreen = true;
    resize?.();
  });
  expect(view.container.querySelector('[style*="padding-left"]')).toBeNull();
  await act(async () => {
    fullscreen = false;
    resize?.();
  });
  expect(
    view.container
      .querySelector('[style*="padding-left"]')
      ?.getAttribute("style"),
  ).toContain("96px");
  const chrome = createMacDesktopChrome();
  await chrome?.setTitleBarTheme("dark");
  await chrome?.setTitleBarTheme("system");
  expect(native.setTheme.mock.calls).toEqual([["dark"], [null]]);
  view.unmount();
  expect(unlisten).toHaveBeenCalledOnce();
  release();
  release = undefined;
  fireEvent.mouseDown(region, { button: 0 });
  expect(native.startDragging).toHaveBeenCalledOnce();
});

it("普通浏览器保留原布局，不渲染原生工具栏或接管页面鼠标", () => {
  vi.stubGlobal("__TAURI__", undefined);
  expect(createMacDesktopChrome()).toBeNull();
  const { container } = render(
    <DesktopWorkbenchTitlebar isSidebarVisible onToggleSidebar={vi.fn()} />,
  );
  expect(container.childElementCount).toBe(0);
});

it("顶部拖拽区空白处触发窗口拖动，页签元素不误触发拖动", () => {
  const native = {
    startDragging: vi.fn(async () => {}),
    toggleMaximize: vi.fn(async () => {}),
    setTheme: vi.fn(async () => {}),
    isFullscreen: vi.fn(async () => false),
    onResized: vi.fn(async () => () => {}),
  };
  vi.stubGlobal("navigator", {
    userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X)",
  });
  vi.stubGlobal("__TAURI__", { window: { getCurrentWindow: () => native } });
  release = installDesktopTitlebarDrag(document);

  render(
    <header className="flex h-12 [app-region:drag]" data-testid="drag-header">
      <div
        role="tab"
        tabIndex={0}
        data-side-pane-tab-id="tab-1"
        data-testid="side-tab"
      >
        <span>页签</span>
      </div>
    </header>,
  );

  fireEvent.mouseDown(screen.getByTestId("side-tab"), { button: 0 });
  expect(native.startDragging).not.toHaveBeenCalled();

  fireEvent.mouseDown(screen.getByTestId("drag-header"), { button: 0 });
  expect(native.startDragging).toHaveBeenCalledOnce();
});

it("同一 document 重复注册顶栏拖拽时，双击只触发一次最大化切换且引用计数归零才解绑", () => {
  const native = {
    startDragging: vi.fn(async () => {}),
    toggleMaximize: vi.fn(async () => {}),
    setTheme: vi.fn(async () => {}),
    isFullscreen: vi.fn(async () => false),
    onResized: vi.fn(async () => () => {}),
  };
  vi.stubGlobal("navigator", {
    userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X)",
  });
  vi.stubGlobal("__TAURI__", { window: { getCurrentWindow: () => native } });

  const releaseOuter = installDesktopTitlebarDrag(document);
  const releaseInner = installDesktopTitlebarDrag(document);
  release = () => {
    releaseInner();
    releaseOuter();
  };

  render(
    <header
      className="flex h-12 [app-region:drag]"
      data-testid="drag-header"
    />,
  );

  const header = screen.getByTestId("drag-header");
  fireEvent.doubleClick(header, { button: 0 });
  expect(native.toggleMaximize).toHaveBeenCalledTimes(1);

  fireEvent.mouseDown(header, { button: 0 });
  expect(native.startDragging).toHaveBeenCalledTimes(1);

  // 释放其中一方后，另一方仍保持生效；重复调用同一个 release 不会误减计数。
  releaseInner();
  releaseInner();
  fireEvent.doubleClick(header, { button: 0 });
  expect(native.toggleMaximize).toHaveBeenCalledTimes(2);

  releaseOuter();
  release = undefined;
  fireEvent.doubleClick(header, { button: 0 });
  expect(native.toggleMaximize).toHaveBeenCalledTimes(2);
});

it("macOS 桌面态在草稿页、扩展主区与侧栏顶栏均启用顶部窗口拖拽区", () => {
  const shellSource = readFileSync(
    resolve(
      process.cwd(),
      "src/components/workbench/zcode/app-shell/WorkspaceShellLayout.tsx",
    ),
    "utf8",
  );
  const sidePaneSource = readFileSync(
    resolve(
      process.cwd(),
      "src/components/workbench/zcode/app-shell/AnimatedSidePanePanel.tsx",
    ),
    "utf8",
  );

  expect(shellSource).toContain(
    "const hasDesktopTitlebar = Boolean(isDesktop || isMacDesktop);",
  );
  expect(shellSource).toContain(
    "shouldRenderMainViewHeader && (activeTaskId !== null || hasDesktopTitlebar);",
  );
  expect(sidePaneSource).toContain(
    "const hasDesktopTitlebar = Boolean(isDesktop || isMacDesktop);",
  );
});
