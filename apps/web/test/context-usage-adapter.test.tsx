import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, test } from "vitest";

// @zui/chat-input-toolbar/contextUsage.js 指向 zcode 层实现的 16px 圆环 + HoverCard（G6 旧版形态）。
// dist-types 可能比运行时签名窄（cache 只声明 hitRate、intl/locale 等必填），
// 测试按运行时传参，类型断言放宽。
const module = await import("@zui/chat-input-toolbar/contextUsage.js");
const ChatContextUsage =
  module.ChatContextUsage as unknown as React.ComponentType<{
    taskUsage: unknown;
  }>;
const getRenderableTaskUsage = module.getRenderableTaskUsage as <
  T extends { used: number; size: number },
>(
  taskUsage: T | null,
) => T | null;

afterEach(() => cleanup());

test("圆环随占用渲染，读数走旧口径（两位小数百分比）", () => {
  render(
    <ChatContextUsage
      taskUsage={{
        used: 45_000,
        size: 1_000_000,
        cache: {
          inputTokens: 45_000,
          cacheReadTokens: 30_000,
          cacheWriteTokens: 0,
          totalInputTokens: 80_000,
          totalCacheReadTokens: 60_000,
          totalCacheWriteTokens: 0,
          hitRate: 0.75,
        },
      }}
    />,
  );
  const ring = screen.getByTestId("context-usage-ring");
  expect(ring.getAttribute("title")).toContain("4.5万/100万");
  expect(ring.getAttribute("title")).toContain("4.5%");
});

test("窗口未知（size=0）不编分母，占位读数只给绝对量", () => {
  render(<ChatContextUsage taskUsage={{ used: 45_000, size: 0 }} />);
  expect(screen.getByTestId("context-usage-ring").getAttribute("title")).toBe(
    "4.5万（窗口未知）",
  );
});

test("无数据渲染空环（不画假弧），非法 taskUsage 判不可渲染", () => {
  render(<ChatContextUsage taskUsage={null} />);
  expect(screen.getByTestId("context-usage-ring").getAttribute("title")).toBe(
    "上下文容量",
  );
  expect(getRenderableTaskUsage(null)).toBeNull();
  expect(getRenderableTaskUsage({ used: 0, size: 100 })).toBeNull();
  expect(getRenderableTaskUsage({ used: 10, size: 100 })).toEqual({
    used: 10,
    size: 100,
  });
});

test("有占用时圆环弧与进度条都用蓝色（sky-500），空环只画轨道", () => {
  // 空数据：只有轨道，不画蓝弧。
  const empty = render(<ChatContextUsage taskUsage={null} />);
  const emptyCircles = empty.container.querySelectorAll("circle");
  expect(emptyCircles).toHaveLength(1);
  expect(emptyCircles[0]?.getAttribute("class")).toContain("stroke-border");
  empty.unmount();

  // 有占用：弧用 sky-500，并带圆端帽。
  const filled = render(
    <ChatContextUsage taskUsage={{ used: 45_000, size: 1_000_000 }} />,
  );
  const circles = Array.from(filled.container.querySelectorAll("circle"));
  expect(circles).toHaveLength(2);
  expect(circles[1]?.getAttribute("class")).toContain("stroke-sky-500");
  expect(circles[1]?.getAttribute("stroke-linecap")).toBe("round");
});

test("悬停面板展示模型平均速度与最近一次速度，缺省时显示暂无数据", async () => {
  render(
    <ChatContextUsage
      taskUsage={{
        used: 45_000,
        size: 1_000_000,
        speed: {
          avgTokensPerSecond: 58.4,
          lastTokensPerSecond: 42.1,
        },
      }}
    />,
  );
  const ring = screen.getByTestId("context-usage-ring");
  fireEvent.pointerEnter(ring);
  fireEvent.mouseEnter(ring);
  expect(await screen.findByText("模型平均速度")).toBeTruthy();
  expect(screen.getByText("58.4 tok/s")).toBeTruthy();
  expect(screen.getByText("最近一次速度")).toBeTruthy();
  expect(screen.getByText("42.1 tok/s")).toBeTruthy();

  cleanup();
  render(<ChatContextUsage taskUsage={{ used: 45_000, size: 1_000_000 }} />);
  const emptyRing = screen.getByTestId("context-usage-ring");
  fireEvent.pointerEnter(emptyRing);
  fireEvent.mouseEnter(emptyRing);
  expect(await screen.findAllByText("暂无数据")).toHaveLength(2);
});
