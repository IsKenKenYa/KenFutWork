import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { Film, LayoutGrid, List } from "lucide-react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  Badge,
  Button,
  badgeVariants,
  buttonVariants,
  Input,
  Label,
  SegmentedControl,
  Skeleton,
  Surface,
  surfaceVariants,
} from "../src/components/ui";

afterEach(() => {
  cleanup();
});

describe("统一 UI 基础组件与语义主题令牌", () => {
  it("从统一入口导出全部基础组件与样式构造器", () => {
    expect(typeof Button).toBe("function");
    expect(typeof buttonVariants).toBe("function");
    expect(typeof Badge).toBe("function");
    expect(typeof badgeVariants).toBe("function");
    expect(typeof Input).toBe("function");
    expect(typeof SegmentedControl).toBe("function");
    expect(typeof Surface).toBe("function");
    expect(typeof surfaceVariants).toBe("function");
    expect(typeof Label).toBe("function");
    expect(typeof Skeleton).toBe("function");
  });

  it("Badge 支持语义 variant 与 size 并输出稳定 data 属性", () => {
    const { rerender } = render(<Badge>默认</Badge>);
    let badge = screen.getByText("默认");
    expect(badge.getAttribute("data-slot")).toBe("badge");
    expect(badge.getAttribute("data-variant")).toBe("default");
    expect(badge.getAttribute("data-size")).toBe("default");
    expect(badge.className).toContain("bg-[var(--kf-accent)]");
    expect(badge.className).toContain("text-[var(--kf-accent-fg)]");

    const cases = [
      ["secondary", "bg-[var(--kf-bg-alt)]", "text-[var(--kf-fg-muted)]"],
      ["outline", "border-[var(--kf-border-strong)]", "text-[var(--kf-fg)]"],
      [
        "destructive",
        "bg-[var(--kf-destructive-surface)]",
        "text-[var(--kf-destructive)]",
      ],
      ["success", "bg-[var(--kf-success-surface)]", "text-[var(--kf-success)]"],
      ["warning", "bg-[var(--kf-warning-surface)]", "text-[var(--kf-warning)]"],
    ] as const;

    for (const [variant, expectedBg, expectedText] of cases) {
      rerender(
        <Badge variant={variant} size="sm">
          {variant}
        </Badge>,
      );
      badge = screen.getByText(variant);
      expect(badge.getAttribute("data-variant")).toBe(variant);
      expect(badge.getAttribute("data-size")).toBe("sm");
      expect(badge.className).toContain(expectedBg);
      expect(badge.className).toContain(expectedText);
    }
  });

  it("Input 支持 sm 与 default 尺寸并透传输入事件", () => {
    const handleChange = vi.fn();
    const { rerender } = render(
      <Input
        aria-label="搜索"
        placeholder="输入关键词"
        onChange={handleChange}
      />,
    );
    const input = screen.getByRole("textbox", { name: "搜索" });
    expect(input.getAttribute("data-slot")).toBe("input");
    expect(input.getAttribute("data-size")).toBe("default");
    expect(input.className).toContain("border-[var(--kf-input-border)]");
    expect(input.className).toContain("bg-[var(--kf-input)]");
    expect(input.className).toContain(
      "focus-visible:border-[var(--kf-focus-ring)]",
    );

    fireEvent.change(input, { target: { value: "分镜" } });
    expect(handleChange).toHaveBeenCalledTimes(1);

    rerender(<Input aria-label="入点" size="sm" type="number" />);
    const smallInput = screen.getByRole("spinbutton", { name: "入点" });
    expect(smallInput.getAttribute("data-size")).toBe("sm");
    expect(smallInput.className).toContain("min-h-[var(--kf-control-h-sm)]");
  });

  it("Surface 渲染四种语义表面样式并支持 asChild 保留语义标签", () => {
    const variants = [
      ["default", "bg-[var(--kf-card)]"],
      ["elevated", "bg-[var(--kf-popover)]"],
      ["muted", "bg-[var(--kf-bg-alt)]"],
      ["glass", "kf-glass-surface"],
    ] as const;

    const { rerender } = render(<Surface data-testid="surface">内容</Surface>);
    for (const [variant, expectedClass] of variants) {
      rerender(
        <Surface data-testid="surface" variant={variant} padding="md">
          内容
        </Surface>,
      );
      const node = screen.getByTestId("surface");
      expect(node.getAttribute("data-slot")).toBe("surface");
      expect(node.getAttribute("data-variant")).toBe(variant);
      expect(node.getAttribute("data-padding")).toBe("md");
      expect(node.className).toContain(expectedClass);
    }

    rerender(
      <Surface asChild variant="elevated" padding="sm">
        <aside aria-label="侧栏">侧栏内容</aside>
      </Surface>,
    );
    const aside = screen.getByLabelText("侧栏");
    expect(aside.tagName).toBe("ASIDE");
    expect(aside.getAttribute("data-slot")).toBe("surface");
    expect(aside.getAttribute("data-variant")).toBe("elevated");
    expect(aside.getAttribute("data-padding")).toBe("sm");
  });

  it("SegmentedControl 维护 tablist/tab 语义并触发受控切换回调", () => {
    const handleValueChange = vi.fn();
    render(
      <SegmentedControl
        ariaLabel="视图切换"
        value="canvas"
        onValueChange={handleValueChange}
        size="sm"
        options={[
          {
            value: "canvas",
            label: "画布",
            icon: <LayoutGrid />,
            testId: "tab-canvas",
          },
          { value: "list", label: "列表", icon: <List />, testId: "tab-list" },
          {
            value: "timeline",
            label: "剪辑",
            icon: <Film />,
            testId: "tab-timeline",
          },
        ]}
      />,
    );

    const tablist = screen.getByRole("tablist", { name: "视图切换" });
    expect(tablist.getAttribute("data-slot")).toBe("segmented-control");
    expect(tablist.getAttribute("data-size")).toBe("sm");

    const canvasTab = screen.getByTestId("tab-canvas");
    const listTab = screen.getByTestId("tab-list");
    const timelineTab = screen.getByTestId("tab-timeline");

    expect(canvasTab.getAttribute("role")).toBe("tab");
    expect(canvasTab.getAttribute("aria-selected")).toBe("true");
    expect(listTab.getAttribute("aria-selected")).toBe("false");
    expect(timelineTab.getAttribute("aria-selected")).toBe("false");

    fireEvent.click(listTab);
    expect(handleValueChange).toHaveBeenCalledTimes(1);
    expect(handleValueChange).toHaveBeenCalledWith("list");
  });
});
