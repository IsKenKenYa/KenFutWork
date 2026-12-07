// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SessionQueryControls } from "../src/components/workbench/zcode/host/SessionQueryControls";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("SessionQueryControls 跨会话搜索跳转", () => {
  it("点击搜索命中项后触发 onSelectSession 并关闭弹窗", async () => {
    const fetchMock = vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            query: "部署",
            matches: [
              {
                sessionId: "target-session-2",
                threadId: "thread-2",
                projectId: "proj-1",
                mode: "code",
                title: "生产部署排障",
                snippet: "检查 PG 连接池与部署脚本",
                matchedField: "message",
                eventId: "ev-1",
                eventType: "user_message",
                seq: 3,
                highlights: [{ start: 9, end: 11 }],
                createdAt: "2026-12-07T00:00:00.000Z",
              },
            ],
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        ),
    );
    vi.stubGlobal("fetch", fetchMock);

    const onSelectSession = vi.fn();
    render(
      <SessionQueryControls
        sessionId="current-session-1"
        onSelectSession={onSelectSession}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "跨会话搜索" }));
    const input = screen.getByPlaceholderText("搜索历史会话");
    fireEvent.change(input, { target: { value: "部署" } });
    fireEvent.submit(input.closest("form") as HTMLFormElement);

    const hitButton = await screen.findByRole("button", {
      name: /生产部署排障/,
    });
    fireEvent.click(hitButton);

    expect(onSelectSession).toHaveBeenCalledTimes(1);
    expect(onSelectSession).toHaveBeenCalledWith("target-session-2");
    expect(screen.queryByRole("dialog", { name: "跨会话搜索" })).toBeNull();
  });
});
