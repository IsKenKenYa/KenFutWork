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

if (typeof HTMLElement !== "undefined") {
  const measureAxis = (el: HTMLElement, axis: "width" | "height"): number => {
    const raw = el.style?.[axis];
    if (raw?.endsWith("px")) {
      const parsed = Number.parseFloat(raw);
      if (Number.isFinite(parsed) && parsed > 0) return parsed;
    }
    if (
      el.classList?.contains("react-flow") ||
      el.dataset?.testid === "kenfut-canvas-root" ||
      raw === "100%"
    ) {
      return axis === "width" ? 1280 : 800;
    }
    return axis === "width" ? 280 : 220;
  };

  Object.defineProperties(HTMLElement.prototype, {
    offsetWidth: {
      configurable: true,
      get() {
        return measureAxis(this as HTMLElement, "width");
      },
    },
    offsetHeight: {
      configurable: true,
      get() {
        return measureAxis(this as HTMLElement, "height");
      },
    },
  });
}

if (typeof window !== "undefined") {
  window.ResizeObserver = class ResizeObserver {
    private readonly callback: ResizeObserverCallback;
    private readonly observed = new Set<Element>();
    private disconnected = false;

    constructor(callback: ResizeObserverCallback) {
      this.callback = callback;
    }

    observe(target: Element) {
      if (this.disconnected) return;
      this.observed.add(target);
      queueMicrotask(() => {
        if (this.disconnected || !this.observed.has(target)) return;
        const el = target as HTMLElement;
        const width = el.offsetWidth || 280;
        const height = el.offsetHeight || 220;
        this.callback(
          [
            {
              target,
              contentRect: {
                width,
                height,
                x: 0,
                y: 0,
                top: 0,
                left: 0,
                bottom: height,
                right: width,
                toJSON: () => ({}),
              } as DOMRectReadOnly,
              borderBoxSize: [{ inlineSize: width, blockSize: height }],
              contentBoxSize: [{ inlineSize: width, blockSize: height }],
              devicePixelContentBoxSize: [
                { inlineSize: width, blockSize: height },
              ],
            },
          ],
          this,
        );
      });
    }

    unobserve(target: Element) {
      this.observed.delete(target);
    }

    disconnect() {
      this.disconnected = true;
      this.observed.clear();
    }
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
  if (typeof setImmediate === "function" && !vi.isFakeTimers()) {
    await new Promise<void>((resolve) => setImmediate(resolve));
    await new Promise<void>((resolve) => setImmediate(resolve));
  }
});
