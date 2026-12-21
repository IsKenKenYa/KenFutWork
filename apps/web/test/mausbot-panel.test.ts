// @vitest-environment jsdom

import { readFileSync } from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

/**
 * MausBot 侧边栏面板（自带静态 HTML）行为验证：
 * - 读取宿主 MCP 状态与插件私有路由的 hasToken；
 * - 保存令牌经插件路由写入，不把令牌写进页面与响应，保存后触发重连；
 * - 清除令牌走 clear-token 并再次重连。
 */
const PANEL_HTML = readFileSync(
  path.resolve(
    import.meta.dirname,
    "../../../plugins/mausbot/assets/panel.html",
  ),
  "utf8",
);

const PLUGIN_ID = "bundled__kenfutwork-mausbot";
const PLUGIN_PATH = `/api/plugins/${PLUGIN_ID}/assets/panel.html`;

type MockCall = { url: string; method: string; body: unknown };

function installPanel(
  options: {
    hasToken?: boolean;
    mcpServer?: Record<string, unknown> | null;
  } = {},
): {
  calls: MockCall[];
} {
  const parsed = new DOMParser().parseFromString(PANEL_HTML, "text/html");
  const script = parsed.querySelector("script")?.textContent ?? "";
  document.head.innerHTML = parsed.head.innerHTML;
  document.body.innerHTML = parsed.body.innerHTML;
  window.history.replaceState({}, "", PLUGIN_PATH);

  let hasToken = options.hasToken ?? false;
  const mcpServer: Record<string, unknown> | null =
    options.mcpServer !== undefined
      ? options.mcpServer
      : {
          name: "mausbot",
          source: "plugin",
          enabled: true,
          status: "connected",
          toolCount: 20,
          error: null,
        };
  const calls: MockCall[] = [];
  const fetchMock = vi.fn(async (input: string | URL, init?: RequestInit) => {
    const url = String(input);
    const method = (init?.method ?? "GET").toUpperCase();
    const body =
      typeof init?.body === "string" ? JSON.parse(init.body) : undefined;
    calls.push({ url, method, body });
    const json = (status: number, payload: unknown) => ({
      ok: status >= 200 && status < 300,
      status,
      json: async () => payload,
    });
    if (url === "/api/mcp/servers" && method === "GET") {
      return json(200, { servers: mcpServer ? [mcpServer] : [] });
    }
    if (url === `/api/plugins/${PLUGIN_ID}/state` && method === "GET") {
      return json(200, { hasToken });
    }
    if (url === `/api/plugins/${PLUGIN_ID}/token` && method === "POST") {
      if (!body?.token) {
        return json(400, { error: "令牌不能为空。", code: "invalid_token" });
      }
      hasToken = true;
      return json(200, { hasToken: true });
    }
    if (url === `/api/plugins/${PLUGIN_ID}/clear-token` && method === "POST") {
      hasToken = false;
      return json(200, { hasToken: false });
    }
    if (url === "/api/mcp/servers/mausbot/reconnect" && method === "POST") {
      return json(200, { status: mcpServer ? "connected" : null });
    }
    return json(404, { error: "not found" });
  });
  vi.stubGlobal("fetch", fetchMock);
  // 面板脚本不是 ES module，与宿主 iframe 一致按经典脚本执行
  new Function(script)();
  return { calls };
}

async function waitFor(check: () => boolean, timeoutMs = 3_000): Promise<void> {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    if (check()) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error("等待面板状态更新超时");
}

function text(id: string): string {
  return document.getElementById(id)?.textContent?.trim() ?? "";
}

afterEach(() => {
  vi.unstubAllGlobals();
  document.body.innerHTML = "";
});

describe("MausBot 侧边栏面板", () => {
  it("读取连接状态与令牌状态，不回显令牌内容", async () => {
    installPanel();
    await waitFor(() => text("status") === "已连接（20 个工具）");
    expect(text("token-state")).toBe("未配置");

    const input = document.getElementById("token") as HTMLInputElement;
    input.value = "  secret-token-A  ";
    (document.getElementById("save") as HTMLButtonElement).click();
    await waitFor(() => text("token-state") === "已配置");
    expect(text("note")).toBe("已保存");
    expect(input.value).toBe("");
    expect(document.body.textContent ?? "").not.toContain("secret-token-A");
    expect(
      (document.getElementById("status") as HTMLElement).textContent,
    ).toContain("已连接");
  });

  it("保存触发令牌路由与重连，清除同样触发重连", async () => {
    const panel = installPanel();
    await waitFor(() => text("token-state") === "未配置");

    const input = document.getElementById("token") as HTMLInputElement;
    input.value = "secret-token-A";
    (document.getElementById("save") as HTMLButtonElement).click();
    await waitFor(
      () =>
        text("token-state") === "已配置" &&
        panel.calls.some(
          (call) =>
            call.url === "/api/mcp/servers/mausbot/reconnect" &&
            call.method === "POST",
        ),
    );
    const tokenCall = panel.calls.find(
      (call) => call.url === `/api/plugins/${PLUGIN_ID}/token`,
    );
    expect(tokenCall).toEqual({
      url: `/api/plugins/${PLUGIN_ID}/token`,
      method: "POST",
      body: { token: "secret-token-A" },
    });

    const beforeClear = panel.calls.length;
    (document.getElementById("clear") as HTMLButtonElement).click();
    await waitFor(() => text("token-state") === "未配置");
    const clearCalls = panel.calls.slice(beforeClear);
    expect(
      clearCalls.some(
        (call) =>
          call.url === `/api/plugins/${PLUGIN_ID}/clear-token` &&
          call.method === "POST",
      ),
    ).toBe(true);
    expect(
      clearCalls.some(
        (call) =>
          call.url === "/api/mcp/servers/mausbot/reconnect" &&
          call.method === "POST",
      ),
    ).toBe(true);
    expect(text("note")).toBe("已清除");
  });

  it("连接失败时显示失败状态与原因", async () => {
    installPanel({
      mcpServer: {
        name: "mausbot",
        source: "plugin",
        enabled: true,
        status: "error",
        toolCount: 0,
        error: "MCP连接断开，自动重启未恢复，请在设置里重连。",
      },
    });
    await waitFor(() => text("status") === "连接失败");
    expect(text("note")).toContain("自动重启未恢复");
    expect(document.getElementById("status")?.classList.contains("error")).toBe(
      true,
    );
  });

  it("令牌为空时不发保存请求并给出提示", async () => {
    const panel = installPanel();
    await waitFor(() => text("token-state") === "未配置");
    const before = panel.calls.length;
    (document.getElementById("save") as HTMLButtonElement).click();
    await waitFor(() => text("note") === "令牌不能为空。");
    expect(
      panel.calls.slice(before).some((call) => call.url.endsWith("/token")),
    ).toBe(false);
  });
});
