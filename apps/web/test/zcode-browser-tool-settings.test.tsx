// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { BrowserSettingsSection } from "@zui/settings/BrowserSettingsSection.js";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

/**
 * ZCode 设置 → 浏览器分区（KenFutWork 口径）。
 *
 * 锁的是**同一数据面**：旧工作台浏览器设置并入后仍读写原来的存储与服务端端点，
 * 不造第二份真相——
 * - 服务端开关 GET/PUT `/api/permissions/tier`（browser* 字段逐一对应）；
 * - CDP 外部浏览器 `/api/browser/cdp/status|connect|disconnect`；
 * - 「AI 任务默认浏览器」读写 localStorage `workbench:browser-open-target`
 *   （与 web 端 markdown-renderer 同一份偏好）。
 */

const OPEN_TARGET_KEY = "workbench:browser-open-target";

const defaultTierView = {
  browserControlEnabled: false,
  browserAutoScreenshot: false,
  browserHeadless: false,
  browserDevtoolsReadEnabled: true,
  browserEvalEnabled: false,
};

function stubApi({
  tierView = defaultTierView,
  cdp = { status: "disconnected" },
  putError,
  targetsPayload,
  targetsError,
  attachCdp,
}: {
  tierView?: typeof defaultTierView;
  cdp?: unknown;
  putError?: string;
  targetsPayload?: {
    endpoint: string;
    port: number;
    browser: string;
    targets: Array<{ id: string; type: string; title: string; url: string }>;
  };
  targetsError?: string;
  attachCdp?: unknown;
} = {}) {
  const calls: Array<{
    path: string;
    method: string;
    query?: string;
    body?: unknown;
  }> = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string | URL, init?: RequestInit) => {
      const url = new URL(String(input), "http://127.0.0.1");
      const path = url.pathname;
      const method = init?.method ?? "GET";
      const body =
        typeof init?.body === "string" && init.body !== "{}"
          ? JSON.parse(init.body)
          : undefined;
      calls.push({
        path,
        method,
        ...(url.search ? { query: url.search } : {}),
        body,
      });
      const json = (payload: unknown, status = 200) =>
        new Response(JSON.stringify(payload), {
          status,
          headers: { "content-type": "application/json" },
        });
      if (path === "/api/permissions/tier") {
        if (method === "PUT") {
          if (putError) return json({ error: { message: putError } }, 400);
          return json({ ...tierView, ...(body as object) });
        }
        return json(tierView);
      }
      if (path === "/api/browser/cdp/status") return json({ cdp });
      if (path === "/api/browser/cdp/browsers")
        return json({
          browsers: [
            { brand: "chrome", executable: "/Applications/Chrome.app" },
          ],
        });
      if (path === "/api/browser/cdp/connect") {
        return json({
          cdp: {
            status: "connected",
            browser: "Chrome/120",
            tabs: 3,
            currentUrl: "about:blank",
            headless: false,
          },
        });
      }
      if (path === "/api/browser/cdp/disconnect")
        return json({ cdp: { status: "disconnected" } });
      if (path === "/api/browser/cdp/targets") {
        if (targetsError) {
          return json(
            { error: { code: "cdp_discover_failed", message: targetsError } },
            502,
          );
        }
        return json(
          targetsPayload ?? {
            endpoint: "http://127.0.0.1:9222",
            port: 9222,
            browser: "Chrome/132",
            targets: [
              {
                id: "tab-login-1",
                type: "page",
                title: "GitHub 工作台",
                url: "https://github.com/settings",
              },
            ],
          },
        );
      }
      if (path === "/api/browser/cdp/attach") {
        return json({
          cdp: attachCdp ?? {
            status: "connected",
            browser: "Chrome/132",
            port: 9222,
            tabs: 2,
            currentUrl: "https://github.com/settings",
            owned: false,
            headless: false,
          },
        });
      }
      return json({ error: { message: "not found" } }, 404);
    }),
  );
  return calls;
}

function renderSection() {
  render(<BrowserSettingsSection isDesktop={false} />);
  return userEvent.setup();
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  window.localStorage.clear();
});

// jsdom 没有 Pointer Capture / scrollIntoView / ResizeObserver，Select 弹层交互需要（radix 底层）
beforeAll(() => {
  window.HTMLElement.prototype.hasPointerCapture = () => false;
  window.HTMLElement.prototype.setPointerCapture = () => {};
  window.HTMLElement.prototype.releasePointerCapture = () => {};
  window.HTMLElement.prototype.scrollIntoView = () => {};
  // 不用 vi.stubGlobal：afterEach 的 unstubAllGlobals 会把它拆掉，后面的用例就打不开弹层
  window.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
});

// Select 弹层用例放最前：userEvent 在同文件更早的用例里留下的 pointer 状态
// 会让 radix 弹层在后续用例打不开（实测），这里控制在任何 userEvent 交互之前执行。
describe("浏览器分区（宿主适配）：AI 任务默认浏览器（localStorage 同一数据面）", () => {
  it("读旧键 workbench:browser-open-target 呈现当前值", async () => {
    window.localStorage.setItem(OPEN_TARGET_KEY, "system");
    stubApi();
    renderSection();

    const trigger = await screen.findByLabelText("AI 任务默认浏览器");
    expect(trigger.textContent).toContain("外部浏览器");
  });

  it("改选写回同一个键（与 web 端 markdown-renderer 共享）", async () => {
    stubApi();
    renderSection();

    const trigger = await screen.findByLabelText("AI 任务默认浏览器");
    expect(trigger.textContent).toContain("内置浏览器");
    // radix Select 弹层在 jsdom 里要用带 isPrimary 的 pointerDown 打开（userEvent 不带）
    fireEvent.pointerDown(trigger, {
      button: 0,
      pointerId: 1,
      pointerType: "mouse",
      ctrlKey: false,
      isPrimary: true,
    });
    fireEvent.click(await screen.findByRole("option", { name: "外部浏览器" }));

    expect(window.localStorage.getItem(OPEN_TARGET_KEY)).toBe("system");
  });
});

describe("浏览器分区（宿主适配）：服务端开关", () => {
  it("五个开关按服务端真值呈现；点开关写 PUT /api/permissions/tier", async () => {
    const calls = stubApi();
    const user = renderSection();

    const devtools = await screen.findByRole("switch", {
      name: "允许 AI 读取开发者工具数据",
    });
    expect(devtools).toHaveAttribute("aria-checked", "true");
    expect(
      screen.getByRole("switch", { name: "允许 AI 控制浏览器" }),
    ).toHaveAttribute("aria-checked", "false");

    await user.click(devtools);
    await waitFor(() =>
      expect(calls).toContainEqual({
        path: "/api/permissions/tier",
        method: "PUT",
        body: { browserDevtoolsReadEnabled: false },
      }),
    );
    expect(
      screen.getByRole("switch", { name: "允许 AI 读取开发者工具数据" }),
    ).toHaveAttribute("aria-checked", "false");
  });

  it("写入失败回滚开关，服务端原因原样透出", async () => {
    stubApi({ putError: "写入失败" });
    const user = renderSection();

    const toggle = await screen.findByRole("switch", { name: "自动截图" });
    await user.click(toggle);

    expect(
      await screen.findByRole("switch", { name: "自动截图" }),
    ).toHaveAttribute("aria-checked", "false");
    expect(await screen.findByText("写入失败")).toBeVisible();
  });
});

describe("浏览器分区（宿主适配）：外部浏览器（CDP）", () => {
  it("已连接时显示状态与「断开」，点击真发 disconnect", async () => {
    const calls = stubApi({
      cdp: {
        status: "connected",
        browser: "Chrome/120",
        tabs: 3,
        currentUrl: "",
        headless: false,
      },
    });
    const user = renderSection();

    const statusText = await screen.findByText(/Chrome\/120 · 3 个标签/);
    const disconnectBtn = await screen.findByRole("button", { name: "断开" });
    expect(statusText).toBeVisible();
    // 正常连接态文案与「断开」按钮并排在同一行，不再落到下方换行 detail 区块。
    expect(statusText.parentElement).toBe(disconnectBtn.parentElement);
    await user.click(disconnectBtn);
    await waitFor(() =>
      expect(calls).toContainEqual({
        path: "/api/browser/cdp/disconnect",
        method: "POST",
      }),
    );
  });

  it("外部浏览器连接报错时将长原因换行放入详情区，不挤占按钮行", async () => {
    stubApi({
      cdp: {
        status: "error",
        message: "连不上浏览器调试端口 9222（ECONNREFUSED）",
      },
    });
    renderSection();

    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("连不上浏览器调试端口 9222");
    const connectBtn = screen.getByRole("button", { name: "连接" });
    expect(alert.parentElement).not.toBe(connectBtn.parentElement);
  });

  it("未连接时给「连接」，成功后状态行更新", async () => {
    const calls = stubApi();
    const user = renderSection();

    await user.click(await screen.findByRole("button", { name: "连接" }));
    await waitFor(() =>
      expect(calls).toContainEqual({
        path: "/api/browser/cdp/connect",
        method: "POST",
        // 连哪个品牌由「外部浏览器」下拉决定，随请求一并提交。
        body: { brand: "chrome" },
      }),
    );
    expect(await screen.findByRole("button", { name: "断开" })).toBeVisible();
  });
});

describe("浏览器分区（宿主适配）：连接已登录浏览器（CDP 附着）", () => {
  it("发现标签页并展示标题与地址，点击附着调用 /api/browser/cdp/attach", async () => {
    const calls = stubApi({
      targetsPayload: {
        endpoint: "http://127.0.0.1:9333",
        port: 9333,
        browser: "Chrome/132",
        targets: [
          {
            id: "tab-auth-1",
            type: "page",
            title: "公司内部看板",
            url: "https://portal.example.com/dashboard",
          },
        ],
      },
      attachCdp: {
        status: "connected",
        browser: "Chrome/132",
        port: 9333,
        tabs: 1,
        currentUrl: "https://portal.example.com/dashboard",
        owned: false,
        headless: false,
      },
    });
    const user = renderSection();

    const portInput = await screen.findByLabelText("调试端口");
    await user.clear(portInput);
    await user.type(portInput, "9333");
    await user.click(screen.getByRole("button", { name: "发现标签页" }));

    await waitFor(() =>
      expect(calls).toContainEqual({
        path: "/api/browser/cdp/targets",
        method: "GET",
        query: "?port=9333",
        body: undefined,
      }),
    );

    expect(await screen.findByText("公司内部看板")).toBeVisible();
    expect(
      screen.getByText("https://portal.example.com/dashboard"),
    ).toBeVisible();

    await user.click(screen.getByRole("button", { name: "附着 公司内部看板" }));
    await waitFor(() =>
      expect(calls).toContainEqual({
        path: "/api/browser/cdp/attach",
        method: "POST",
        body: { port: 9333, targetId: "tab-auth-1" },
      }),
    );
    expect(await screen.findByText(/Chrome\/132 · 1 个标签/)).toBeVisible();
  });

  it("未开启远程调试端口时直接展示服务端中文指引", async () => {
    stubApi({
      targetsError:
        "未在端口 9222 检测到调试浏览器，请使用 --remote-debugging-port=9222 启动。",
    });
    const user = renderSection();

    await user.click(await screen.findByRole("button", { name: "发现标签页" }));
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent(
      "未在端口 9222 检测到调试浏览器，请使用 --remote-debugging-port=9222 启动。",
    );
  });

  it("修改调试端口清空旧标签与报错，附着失败后同步刷新连接状态", async () => {
    let statusCalls = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string | URL, init?: RequestInit) => {
        const url = new URL(String(input), "http://127.0.0.1");
        const path = url.pathname;
        const method = init?.method ?? "GET";
        const json = (payload: unknown, status = 200) =>
          new Response(JSON.stringify(payload), {
            status,
            headers: { "content-type": "application/json" },
          });

        if (path === "/api/permissions/tier") return json(defaultTierView);
        if (path === "/api/browser/cdp/browsers")
          return json({
            browsers: [
              { brand: "chrome", executable: "/Applications/Chrome.app" },
            ],
          });
        if (path === "/api/browser/cdp/status") {
          statusCalls += 1;
          return json({
            cdp:
              statusCalls === 1
                ? {
                    status: "connected",
                    browser: "Chrome/120",
                    tabs: 2,
                    currentUrl: "",
                    headless: false,
                  }
                : { status: "disconnected" },
          });
        }
        if (path === "/api/browser/cdp/targets" && method === "GET") {
          return json({
            endpoint: "http://127.0.0.1:9222",
            port: 9222,
            browser: "Chrome/132",
            targets: [
              {
                id: "tab-stale-1",
                type: "page",
                title: "旧端口标签页",
                url: "https://stale.example.com",
              },
            ],
          });
        }
        if (path === "/api/browser/cdp/attach" && method === "POST") {
          return json(
            { error: { code: "cdp_attach_failed", message: "附着目标失败" } },
            502,
          );
        }
        return json({ error: { message: "not found" } }, 404);
      }),
    );

    const user = renderSection();
    expect(await screen.findByText(/Chrome\/120 · 2 个标签/)).toBeVisible();

    await user.click(screen.getByRole("button", { name: "发现标签页" }));
    expect(await screen.findByText("旧端口标签页")).toBeVisible();

    // 1. 修改调试端口立即清空旧标签列表
    const portInput = screen.getByLabelText("调试端口");
    await user.clear(portInput);
    expect(screen.queryByText("旧端口标签页")).toBeNull();
    await user.type(portInput, "9333");

    // 2. 重新发现后点附着失败，必须同步重新拉取 /api/browser/cdp/status
    await user.click(screen.getByRole("button", { name: "发现标签页" }));
    await user.click(
      await screen.findByRole("button", { name: "附着 旧端口标签页" }),
    );

    expect(await screen.findByRole("alert")).toHaveTextContent("附着目标失败");
    await waitFor(() => expect(statusCalls).toBe(2));
    expect(screen.queryByText(/Chrome\/120 · 2 个标签/)).toBeNull();
    expect(await screen.findByRole("button", { name: "连接" })).toBeVisible();
  });
});
