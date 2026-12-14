// @vitest-environment jsdom

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { cleanup, render, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CodeHttpChannelClient } from "../src/components/workbench/zcode/host/httpChannelClient";
import { ManagementDocumentHost } from "../src/components/workbench/zcode/host/ManagementDocumentHost";
import { refreshOpenDesignEntry } from "../src/components/workbench/zcode/host/openDesignHost";
import { setSurfaceApiBase } from "../src/components/workbench/zcode/host/surfaceApi";
import {
  fetchPluginInventory,
  invalidatePluginInventoryCache,
  PLUGIN_INVENTORY_CHANGED_EVENT,
} from "../src/lib/plugin-inventory";

afterEach(() => {
  cleanup();
  invalidatePluginInventoryCache();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe("插件清单共享去重与前端首屏裁剪", () => {
  it("并发多路探针共享同一次 /api/plugins 请求，库存事件触发后立即失效重拉", async () => {
    setSurfaceApiBase(window.location.origin);
    let pluginCalls = 0;
    let enabled = true;
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith("/api/plugins")) {
        pluginCalls += 1;
        return Response.json({
          plugins: [
            {
              id: "bundled__kenfutwork-open-design",
              name: "kenfutwork-open-design",
              installed: true,
              enabled,
              ui: [],
            },
          ],
        });
      }
      if (url.endsWith("/api/open-design/host/status")) {
        return Response.json({
          enabled: true,
          frontendUrl: "http://127.0.0.1:7456",
          reasons: [],
        });
      }
      return Response.json({});
    });
    vi.stubGlobal("fetch", fetchMock);

    const [a, b] = await Promise.all([
      fetchPluginInventory(),
      fetchPluginInventory(),
      refreshOpenDesignEntry(),
    ]);
    expect(pluginCalls).toBe(1);
    expect(a).toHaveLength(1);
    expect(b[0]?.enabled).toBe(true);

    // TTL 窗口内的后续读取直接复用缓存
    const c = await fetchPluginInventory();
    expect(pluginCalls).toBe(1);
    expect(c[0]?.enabled).toBe(true);

    // 收到插件库存变更事件后缓存清空，下一次读取重新请求服务端
    enabled = false;
    window.dispatchEvent(new Event(PLUGIN_INVENTORY_CHANGED_EVENT));
    const d = await fetchPluginInventory();
    expect(pluginCalls).toBe(2);
    expect(d[0]?.enabled).toBe(false);
  });

  it("隐藏态 ManagementDocumentHost 冷启动不建立第二条 SSE 事件流，首次打开才激活并保持挂载", async () => {
    let eventStreamCalls = 0;
    const fetchMock = vi.fn(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.includes("/api/code-ui/events")) {
          eventStreamCalls += 1;
          const encoder = new TextEncoder();
          const stream = new ReadableStream({
            start(controller) {
              controller.enqueue(
                encoder.encode(
                  `data: ${JSON.stringify({ event: "ready", hello: { connectionId: "mgmt-conn-1" } })}\n\n`,
                ),
              );
              init?.signal?.addEventListener(
                "abort",
                () => {
                  try {
                    controller.close();
                  } catch {
                    // 流已关闭时忽略
                  }
                },
                { once: true },
              );
            },
          });
          return new Response(stream, {
            status: 200,
            headers: { "content-type": "text/event-stream" },
          });
        }
        if (url.endsWith("/api/code-ui/workspaces")) {
          return Response.json({ workspaces: [] });
        }
        if (url.endsWith("/api/plugins")) {
          return Response.json({ plugins: [] });
        }
        if (url.endsWith("/api/instance/settings")) {
          return Response.json({ settings: { commands: [] } });
        }
        if (url.endsWith("/api/code-ui/rpc") && init?.body) {
          const payload = JSON.parse(String(init.body)) as {
            service?: string;
            method?: string;
          };
          if (payload.method === "getHomeDir") {
            return Response.json({ result: "/tmp/home" });
          }
          if (payload.method === "getDataBaseDir") {
            return Response.json({ result: "/tmp/data" });
          }
        }
        return Response.json({ result: {} });
      },
    );
    vi.stubGlobal("fetch", fetchMock);

    const view = render(
      <ManagementDocumentHost
        apiBase="http://127.0.0.1:3001"
        target={{ page: "settings" }}
        visible={false}
        user={null}
        onClose={() => {}}
      />,
    );

    const host = view.getByTestId("management-document-host");
    expect(host.hasAttribute("hidden")).toBe(true);
    await new Promise((r) => setTimeout(r, 30));
    expect(eventStreamCalls).toBe(0);

    view.rerender(
      <ManagementDocumentHost
        apiBase="http://127.0.0.1:3001"
        target={{ page: "settings" }}
        visible={true}
        user={null}
        onClose={() => {}}
      />,
    );
    await waitFor(() => expect(eventStreamCalls).toBe(1));

    // 关闭后保持激活与连接，再次打开不重复建连
    view.rerender(
      <ManagementDocumentHost
        apiBase="http://127.0.0.1:3001"
        target={{ page: "settings" }}
        visible={false}
        user={null}
        onClose={() => {}}
      />,
    );
    view.rerender(
      <ManagementDocumentHost
        apiBase="http://127.0.0.1:3001"
        target={{ page: "plugins" }}
        visible={true}
        user={null}
        onClose={() => {}}
      />,
    );
    await new Promise((r) => setTimeout(r, 30));
    expect(eventStreamCalls).toBe(1);
  });

  it("共享主工作台通道并开启空闲预热时，不建第二条 SSE、空闲后静默就绪且首次点击零等待", async () => {
    let eventStreamCalls = 0;
    const fetchMock = vi.fn(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.includes("/api/code-ui/events")) {
          eventStreamCalls += 1;
          const encoder = new TextEncoder();
          const stream = new ReadableStream({
            start(controller) {
              controller.enqueue(
                encoder.encode(
                  `data: ${JSON.stringify({ event: "ready", hello: { connectionId: "shared-conn-1" } })}\n\n`,
                ),
              );
              init?.signal?.addEventListener(
                "abort",
                () => {
                  try {
                    controller.close();
                  } catch {
                    // 流已关闭时忽略
                  }
                },
                { once: true },
              );
            },
          });
          return new Response(stream, {
            status: 200,
            headers: { "content-type": "text/event-stream" },
          });
        }
        if (url.endsWith("/api/code-ui/workspaces")) {
          return Response.json({ workspaces: [] });
        }
        if (url.endsWith("/api/plugins")) {
          return Response.json({ plugins: [] });
        }
        if (url.endsWith("/api/instance/settings")) {
          return Response.json({ settings: { commands: [] } });
        }
        if (url.endsWith("/api/code-ui/rpc") && init?.body) {
          const payload = JSON.parse(String(init.body)) as {
            method?: string;
          };
          if (payload.method === "getHomeDir") {
            return Response.json({ result: "/tmp/home" });
          }
          if (payload.method === "getDataBaseDir") {
            return Response.json({ result: "/tmp/data" });
          }
        }
        return Response.json({ result: {} });
      },
    );
    vi.stubGlobal("fetch", fetchMock);

    const sharedClient = new CodeHttpChannelClient({
      apiBase: "http://127.0.0.1:3001",
    });
    const disposeSpy = vi.spyOn(sharedClient, "dispose");
    await sharedClient.connect();
    expect(eventStreamCalls).toBe(1);

    try {
      const view = render(
        <ManagementDocumentHost
          apiBase="http://127.0.0.1:3001"
          target={{ page: "settings" }}
          visible={false}
          user={null}
          onClose={() => {}}
          sharedClient={sharedClient}
          idlePrewarm={true}
        />,
      );

      const host = view.getByTestId("management-document-host");
      expect(host.hasAttribute("hidden")).toBe(true);

      // 等待空闲预热把设置页静默挂载完毕（仍保持隐藏，且绝不开第二条 SSE）；
      // Windows 首次按需冷编译 managementDocument（@zcode/ui）实测约 10-12s，给足断言窗口。
      await waitFor(
        () =>
          expect(
            host.querySelector('[data-testid="settings-back-button"]'),
          ).not.toBeNull(),
        { timeout: 25_000 },
      );
      expect(host.hasAttribute("hidden")).toBe(true);
      expect(eventStreamCalls).toBe(1);

      // 首次打开直接同步显现，零等待加载、零新增 SSE
      view.rerender(
        <ManagementDocumentHost
          apiBase="http://127.0.0.1:3001"
          target={{ page: "settings" }}
          visible={true}
          user={null}
          onClose={() => {}}
          sharedClient={sharedClient}
          idlePrewarm={true}
        />,
      );
      expect(host.hasAttribute("hidden")).toBe(false);
      expect(eventStreamCalls).toBe(1);

      // 卸载管理宿主不得销毁主工作台共享通道
      view.unmount();
      expect(disposeSpy).not.toHaveBeenCalled();
    } finally {
      sharedClient.dispose();
    }
  }, 30_000);

  it("plugin-panels.tsx 不再顶层静态导入 xlsx、streamdown 或 dompurify", () => {
    const source = readFileSync(
      resolve(import.meta.dirname, "../src/lib/plugin-panels.tsx"),
      "utf8",
    );
    expect(source).not.toMatch(/^\s*import\s+.*from\s+["']xlsx["']/mu);
    expect(source).not.toMatch(/^\s*import\s+.*from\s+["']streamdown["']/mu);
    expect(source).not.toMatch(/^\s*import\s+.*from\s+["']dompurify["']/mu);
  });
});
