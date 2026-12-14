import { cleanup, configure } from "@testing-library/react";
import { afterAll, vi } from "vitest";

// jsdom 不实现 matchMedia；Streamdown/MessageResponse 在 system 主题下会读它。
if (typeof window !== "undefined" && typeof window.matchMedia !== "function") {
  Object.defineProperty(window, "matchMedia", {
    writable: true,
    value: (query: string) => ({
      matches: false,
      media: query,
      onchange: null,
      addListener: () => {},
      removeListener: () => {},
      addEventListener: () => {},
      removeEventListener: () => {},
      dispatchEvent: () => false,
    }),
  });
}

// jsdom 未实现 PointerCapture 与 scrollIntoView；Radix Select 等组件在交互时会调用它们。
if (typeof Element !== "undefined") {
  if (typeof Element.prototype.hasPointerCapture !== "function") {
    Element.prototype.hasPointerCapture = () => false;
  }
  if (typeof Element.prototype.setPointerCapture !== "function") {
    Element.prototype.setPointerCapture = () => {};
  }
  if (typeof Element.prototype.releasePointerCapture !== "function") {
    Element.prototype.releasePointerCapture = () => {};
  }
  if (typeof Element.prototype.scrollIntoView !== "function") {
    Element.prototype.scrollIntoView = () => {};
  }
}

// jsdom 未实现 ResizeObserver；Radix Switch（表单内 SwitchBubbleInput）与 Select 依赖它。
if (
  typeof window !== "undefined" &&
  typeof window.ResizeObserver !== "function"
) {
  window.ResizeObserver = class ResizeObserver {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
}

/**
 * 全仓测试的异步查询预算。
 *
 * 背景：组件用例（面板 / 图谱 / 权限等）单个跑都在 1-3 秒，但 `turbo run test` 会把各包并行拉起来，
 * 本机高负载时默认 1 秒的异步查询预算会偶发超时（表现为「单跑绿、全量红」；
 * 逐个文件加超时是打地鼠）。这里统一给到 5 秒：真出错仍然会失败，只是不再被机器负载判红。
 */
configure({ asyncUtilTimeout: 5000 });

// 文件收尾前先卸载残留 React 树并排空 React 19 scheduler 挂在 Node 上的 setImmediate，
// 避免 Vitest 拆除 jsdom（删除 globalThis.window）后残余调度任务报 `window is not defined`。
afterAll(async () => {
  if (typeof document !== "undefined") {
    cleanup();
  }
  if (typeof setImmediate === "function" && !vi.isFakeTimers()) {
    await new Promise<void>((resolve) => setImmediate(resolve));
    await new Promise<void>((resolve) => setImmediate(resolve));
  }
});
