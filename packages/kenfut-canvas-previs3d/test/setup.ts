import "@testing-library/jest-dom/vitest";
import { cleanup, configure } from "@testing-library/react";
import { afterAll, afterEach, vi } from "vitest";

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

if (
  typeof window !== "undefined" &&
  typeof window.DOMMatrixReadOnly !== "function"
) {
  window.DOMMatrixReadOnly = class DOMMatrixReadOnly {
    m11 = 1;
    m22 = 1;
    m41 = 0;
    m42 = 0;
  } as unknown as typeof DOMMatrixReadOnly;
}

if (typeof Element !== "undefined") {
  if (typeof Element.prototype.scrollIntoView !== "function") {
    Element.prototype.scrollIntoView = () => {};
  }
}

configure({ asyncUtilTimeout: 5000 });

afterEach(() => {
  if (typeof document !== "undefined") {
    cleanup();
  }
});

afterAll(async () => {
  const maybeSetImmediate = (
    globalThis as { setImmediate?: (cb: () => void) => unknown }
  ).setImmediate;
  if (typeof maybeSetImmediate === "function" && !vi.isFakeTimers()) {
    await new Promise<void>((resolve) => {
      maybeSetImmediate(resolve);
    });
    await new Promise<void>((resolve) => {
      maybeSetImmediate(resolve);
    });
  }
});
