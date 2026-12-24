// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  FilterBar,
  PanelHeader,
  SettingsGroup,
  SettingsRow,
  SettingsShell,
  SplitPane,
  StatusBadge,
} from "./workbench.js";

afterEach(cleanup);

describe("Layer 2 工作台结构模式", () => {
  it("SettingsShell 切换分区并屏蔽禁用项", () => {
    const onSelect = vi.fn();
    render(
      <SettingsShell
        items={[
          { id: "general", label: "常规" },
          { id: "appearance", label: "外观" },
          { id: "locked", label: "受限", disabled: true },
        ]}
        activeId="general"
        onSelect={onSelect}
        header={<PanelHeader title="工作台设置" subtitle="实例配置" />}
      >
        <SettingsGroup title="界面偏好">
          <SettingsRow label="深浅色" control={<span>跟随系统</span>} />
        </SettingsGroup>
      </SettingsShell>,
    );

    expect(
      screen.getByRole("button", { name: "常规" }).getAttribute("aria-current"),
    ).toBe("page");
    fireEvent.click(screen.getByRole("button", { name: "外观" }));
    expect(onSelect).toHaveBeenCalledWith("appearance");

    fireEvent.click(screen.getByRole("button", { name: "受限" }));
    expect(onSelect).toHaveBeenCalledTimes(1);
  });

  it("FilterBar 支持输入检索、清空按钮与分类切换", () => {
    const onSearch = vi.fn();
    const onFilter = vi.fn();
    const { rerender } = render(
      <FilterBar
        searchValue=""
        onSearchChange={onSearch}
        searchPlaceholder="搜索插件"
        filters={[
          { value: "all", label: "全部", count: 8 },
          { value: "enabled", label: "已启用", count: 3 },
        ]}
        activeFilter="all"
        onFilterChange={onFilter}
      />,
    );

    expect(screen.queryByRole("button", { name: "清空搜索" })).toBeNull();
    fireEvent.change(screen.getByRole("searchbox", { name: "搜索" }), {
      target: { value: "flow" },
    });
    expect(onSearch).toHaveBeenCalledWith("flow");

    rerender(
      <FilterBar
        searchValue="flow"
        onSearchChange={onSearch}
        filters={[
          { value: "all", label: "全部", count: 8 },
          { value: "enabled", label: "已启用", count: 3 },
        ]}
        activeFilter="all"
        onFilterChange={onFilter}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "清空搜索" }));
    expect(onSearch).toHaveBeenLastCalledWith("");

    fireEvent.click(screen.getByRole("tab", { name: /已启用/ }));
    expect(onFilter).toHaveBeenCalledWith("enabled");
  });

  it("SplitPane 支持键盘方向键调节并按上下限截断", () => {
    const onRatioChange = vi.fn();
    render(
      <SplitPane
        defaultRatio={40}
        minRatio={30}
        maxRatio={50}
        onRatioChange={onRatioChange}
        primary={<div>左侧面板</div>}
        secondary={<div>右侧主区</div>}
      />,
    );

    const handle = screen.getByRole("separator", { name: "调整分栏比例" });
    expect(handle.getAttribute("aria-valuenow")).toBe("40");

    fireEvent.keyDown(handle, { key: "ArrowRight" });
    expect(handle.getAttribute("aria-valuenow")).toBe("44");
    expect(onRatioChange).toHaveBeenLastCalledWith(44);

    fireEvent.keyDown(handle, { key: "ArrowRight", shiftKey: true });
    expect(handle.getAttribute("aria-valuenow")).toBe("50");

    fireEvent.keyDown(handle, { key: "ArrowLeft", shiftKey: true });
    fireEvent.keyDown(handle, { key: "ArrowLeft", shiftKey: true });
    fireEvent.keyDown(handle, { key: "ArrowLeft", shiftKey: true });
    expect(handle.getAttribute("aria-valuenow")).toBe("30");
  });

  it("StatusBadge 输出真实语义状态与标签", () => {
    render(
      <div>
        <StatusBadge status="running" label="执行中" />
        <StatusBadge status="error" />
      </div>,
    );

    const running = screen
      .getByText("执行中")
      .closest("[data-slot='status-badge']");
    expect(running?.getAttribute("data-status")).toBe("running");
    expect(screen.getByText("失败")).toBeTruthy();
  });

  it("SplitPane 在 pointercancel 或组件卸载时清理全局拖拽监听", () => {
    const onRatioChange = vi.fn();
    const { unmount } = render(
      <SplitPane
        defaultRatio={40}
        onRatioChange={onRatioChange}
        primary={<div>左</div>}
        secondary={<div>右</div>}
      />,
    );

    const handle = screen.getByRole("separator", { name: "调整分栏比例" });
    fireEvent.pointerDown(handle, { pointerId: 7, clientX: 100 });
    fireEvent.pointerCancel(window, { pointerId: 7 });
    fireEvent.pointerMove(window, { pointerId: 7, clientX: 250 });
    expect(onRatioChange).not.toHaveBeenCalled();

    fireEvent.pointerDown(handle, { pointerId: 8, clientX: 100 });
    unmount();
    fireEvent.pointerMove(window, { pointerId: 8, clientX: 250 });
    expect(onRatioChange).not.toHaveBeenCalled();
  });
});
