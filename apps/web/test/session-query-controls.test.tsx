// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SessionQueryControls } from "../src/components/workbench/zcode/host/SessionQueryControls";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("SessionQueryControls 顶栏导出入口（已移除搜索按钮）", () => {
  it("不再渲染跨会话搜索按钮，并可打开导出菜单下载 Markdown", async () => {
    const fetchMock = vi.fn(
      async () =>
        new Response("# session export", {
          status: 200,
          headers: { "content-type": "text/markdown" },
        }),
    );
    vi.stubGlobal("fetch", fetchMock);
    const createObjectURL = vi.fn(() => "blob:mock-export");
    const revokeObjectURL = vi.fn();
    vi.stubGlobal("URL", {
      ...URL,
      createObjectURL,
      revokeObjectURL,
    });
    const clickSpy = vi
      .spyOn(HTMLAnchorElement.prototype, "click")
      .mockImplementation(() => {});

    render(<SessionQueryControls sessionId="current-session-1" />);

    expect(screen.queryByRole("button", { name: "跨会话搜索" })).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "导出会话" }));
    const exportMdButton = await screen.findByRole("button", {
      name: /导出 Markdown/,
    });
    expect(screen.getByRole("button", { name: /导出 JSON/ })).toBeVisible();

    fireEvent.click(exportMdButton);

    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith(
        expect.stringMatching(
          /\/api\/agent\/sessions\/current-session-1\/export\?format=markdown$/,
        ),
        expect.any(Object),
      ),
    );
    expect(clickSpy).toHaveBeenCalledTimes(1);
    expect(revokeObjectURL).toHaveBeenCalledWith("blob:mock-export");
  });
});
