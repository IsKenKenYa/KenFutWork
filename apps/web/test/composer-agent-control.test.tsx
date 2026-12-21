// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { ComposerAgentControl } from "../src/components/workbench/zcode/v4/composer/ComposerAgentControl";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function settings(defaultHarnessId: string) {
  return { settings: { defaultHarnessId, terminalShell: "auto" } };
}

function harnessProviders() {
  return {
    providers: [
      {
        id: "first-party",
        displayName: "内置引擎",
        capabilities: {
          context: "host",
          compaction: true,
          branch: true,
          subagents: true,
          nativeTools: false,
        },
      },
      {
        id: "mausbot:bot-1",
        displayName: "MausBot · 负责人",
        capabilities: {
          context: "native",
          compaction: false,
          branch: false,
          subagents: false,
          nativeTools: false,
        },
      },
    ],
  };
}

describe("Composer 智能体切换", () => {
  it("只有内置引擎且未切换时保持隐藏", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string | URL) => {
        const url = String(input);
        if (url.includes("/api/instance/harness-providers"))
          return jsonResponse({ providers: [harnessProviders().providers[0]] });
        if (url.includes("/api/instance/settings"))
          return jsonResponse(settings("first-party"));
        return jsonResponse({}, 404);
      }),
    );
    const { container } = render(<ComposerAgentControl disabled={false} />);
    await waitFor(() => {
      expect(vi.mocked(fetch)).toHaveBeenCalled();
    });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(
      container.querySelector("[data-testid=composer-agent-trigger]"),
    ).toBeNull();
  });

  it("有插件 Bot 时显示选择器，可切换智能体并写回实例设置", async () => {
    const requests: Array<{ url: string; method: string; body: unknown }> = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string | URL, init?: RequestInit) => {
        const url = String(input);
        const method = init?.method ?? "GET";
        const body =
          typeof init?.body === "string" ? JSON.parse(init.body) : undefined;
        requests.push({ url, method, body });
        if (url.includes("/api/instance/harness-providers"))
          return jsonResponse(harnessProviders());
        if (url.includes("/api/instance/settings")) {
          if (method === "PATCH")
            return jsonResponse(settings(body.defaultHarnessId));
          return jsonResponse(settings("first-party"));
        }
        return jsonResponse({}, 404);
      }),
    );
    render(<ComposerAgentControl disabled={false} />);
    const trigger = await screen.findByTestId("composer-agent-trigger");
    expect(trigger).toHaveTextContent("内置引擎");
    // 打开 Radix 菜单需要 isPrimary 的 pointerDown
    const { fireEvent } = await import("@testing-library/react");
    fireEvent.pointerDown(trigger, {
      button: 0,
      ctrlKey: false,
      pointerType: "mouse",
    });
    const item = await screen.findByRole("menuitemradio", {
      name: "MausBot · 负责人",
    });
    fireEvent.click(item);
    await waitFor(() => {
      expect(
        requests.some(
          (request) =>
            request.url.includes("/api/instance/settings") &&
            request.method === "PATCH" &&
            (request.body as { defaultHarnessId?: string })
              ?.defaultHarnessId === "mausbot:bot-1",
        ),
      ).toBe(true);
    });
    await waitFor(() => {
      expect(screen.getByTestId("composer-agent-trigger")).toHaveTextContent(
        "MausBot · 负责人",
      );
    });
  });
});
