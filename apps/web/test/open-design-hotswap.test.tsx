import {
  buildWarmSandboxShellDocument,
  extractHotSwapDocument,
  hasUserScriptTags,
  OPEN_DESIGN_BRIDGE_SOURCE,
  OPEN_DESIGN_BRIDGE_SOURCE_TEXT,
} from "@zui/host/openDesignRuntime.js";
import { describe, expect, it, vi } from "vitest";

describe("OpenDesign 预热不透明源沙箱热替换（Tier 3B）", () => {
  it("静态 HTML+CSS 解析为热替换载荷；含 <script> 的交互稿件强制返回 null 回退独立 srcdoc", () => {
    const cleanHtml =
      '<!doctype html><html lang="zh-CN" class="theme-a"><head><title>A</title><base href="http://old/"><style>.hero{color:red}</style></head><body data-page="landing"><main><h1>Hello</h1></main></body></html>';
    expect(hasUserScriptTags(cleanHtml)).toBe(false);

    const payload = extractHotSwapDocument(
      cleanHtml,
      "http://127.0.0.1:3001/api/open-design/host/local-preview/p1/tok/",
    );
    expect(payload).not.toBeNull();
    expect(payload?.baseUrl).toBe(
      "http://127.0.0.1:3001/api/open-design/host/local-preview/p1/tok/",
    );
    expect(payload?.headHtml).toContain(".hero{color:red}");
    expect(payload?.headHtml).not.toContain("<base");
    expect(payload?.bodyHtml).toContain("<h1>Hello</h1>");
    expect(payload?.htmlAttrs).toEqual([
      ["lang", "zh-CN"],
      ["class", "theme-a"],
    ]);
    expect(payload?.bodyAttrs).toEqual([["data-page", "landing"]]);

    expect(
      extractHotSwapDocument(
        "<html><body><script>window.x=1</script></body></html>",
        "http://127.0.0.1:3001/preview/",
      ),
    ).toBeNull();
    expect(
      extractHotSwapDocument(
        '<html><head><SCRIPT type="module" src="app.js"></SCRIPT></head><body></body></html>',
        "http://127.0.0.1:3001/preview/",
      ),
    ).toBeNull();
  });

  it("预热沙箱壳文档极轻且保留唯一 <base> 与桥脚本标记", () => {
    const shell = buildWarmSandboxShellDocument(
      "http://127.0.0.1:3001/preview/",
    );
    expect(shell).toContain('data-kfw-od="base"');
    expect(shell).toContain('data-kfw-od="bridge"');
    expect(shell.length).toBeLessThan(12_000);
  });

  it("真实桥脚本原地热替换 A→B 时彻底清理旧样式/属性、更新 base、剥离 head 注入脚本并回发 ready", async () => {
    const posted: Array<{ type?: string; rev?: number }> = [];
    const onMessage = (ev: MessageEvent) => {
      const data = ev.data as { source?: string; type?: string; rev?: number };
      if (data?.source === OPEN_DESIGN_BRIDGE_SOURCE && data.type === "ready") {
        posted.push(data);
      }
    };
    window.addEventListener("message", onMessage);
    const originalScrollTo = window.scrollTo;
    window.scrollTo = vi.fn();

    try {
      document.head.innerHTML =
        '<base data-kfw-od="base" href="http://a.local/">';
      document.body.innerHTML = "";
      new Function(OPEN_DESIGN_BRIDGE_SOURCE_TEXT)();
      await new Promise((r) => setTimeout(r, 20));
      expect(posted.length).toBeGreaterThanOrEqual(1);

      // 第一次热替换：设计稿 A
      window.dispatchEvent(
        new MessageEvent("message", {
          data: {
            source: OPEN_DESIGN_BRIDGE_SOURCE,
            type: "render",
            rev: 1,
            baseUrl: "http://127.0.0.1:3001/preview/design-a/",
            headHtml: '<style id="style-a">body{background:red}</style>',
            bodyHtml: '<section id="card-a">设计 A</section>',
            htmlAttrs: [["class", "from-a"]],
            bodyAttrs: [["data-doc", "a"]],
          },
        }),
      );

      expect(document.documentElement.getAttribute("class")).toBe("from-a");
      expect(document.body.getAttribute("data-doc")).toBe("a");
      expect(document.querySelector("#style-a")).not.toBeNull();
      expect(document.querySelector("#card-a")?.textContent).toBe("设计 A");
      expect(
        document
          .querySelector('base[data-kfw-od="base"]')
          ?.getAttribute("href"),
      ).toBe("http://127.0.0.1:3001/preview/design-a/");

      // 第二次热替换：设计稿 B（故意在 headHtml 混入恶意 <script> 验证防御性剥离）
      window.dispatchEvent(
        new MessageEvent("message", {
          data: {
            source: OPEN_DESIGN_BRIDGE_SOURCE,
            type: "render",
            rev: 2,
            baseUrl: "http://127.0.0.1:3001/preview/design-b/",
            headHtml:
              '<style id="style-b">body{background:blue}</style><script>window.__pwned=true</script>',
            bodyHtml: '<section id="card-b">设计 B</section>',
            htmlAttrs: [["data-theme", "dark"]],
            bodyAttrs: [],
          },
        }),
      );

      // 设计 A 的样式、DOM 和 html/body 属性必须 100% 清除，零串染
      expect(document.querySelector("#style-a")).toBeNull();
      expect(document.querySelector("#card-a")).toBeNull();
      expect(document.documentElement.getAttribute("class")).toBeNull();
      expect(document.body.getAttribute("data-doc")).toBeNull();

      // 设计 B 生效且恶意 script 被剥离
      expect(document.documentElement.getAttribute("data-theme")).toBe("dark");
      expect(document.querySelector("#style-b")).not.toBeNull();
      expect(document.querySelector("#card-b")?.textContent).toBe("设计 B");
      expect(document.head.querySelector("script")).toBeNull();
      expect(
        (window as unknown as { __pwned?: boolean }).__pwned,
      ).toBeUndefined();
      expect(
        document
          .querySelector('base[data-kfw-od="base"]')
          ?.getAttribute("href"),
      ).toBe("http://127.0.0.1:3001/preview/design-b/");

      await new Promise((r) => setTimeout(r, 20));
      const lastReady = posted.at(-1);
      expect(lastReady?.type).toBe("ready");
      expect(lastReady?.rev).toBe(2);
    } finally {
      window.removeEventListener("message", onMessage);
      window.scrollTo = originalScrollTo;
      document.head.innerHTML = "";
      document.body.innerHTML = "";
      document.documentElement.removeAttribute("data-theme");
      document.documentElement.removeAttribute("class");
    }
  });
});
