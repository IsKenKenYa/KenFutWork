// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { SessionQueryControls } from "../src/components/workbench/zcode/host/SessionQueryControls";

afterEach(cleanup);

it("经典主题的顶栏可选择两种会话格式并用 Esc 关闭菜单", async () => {
  render(<SessionQueryControls sessionId="current-session-1" />);
  expect(screen.queryByRole("button", { name: "跨会话搜索" })).toBeNull();
  const trigger = screen.getByRole("button", { name: "导出会话" });
  fireEvent.click(trigger);
  const markdown = await screen.findByRole("button", { name: /导出 Markdown/ });
  expect(markdown).toBeEnabled();
  expect(screen.getByRole("button", { name: /导出 JSON/ })).toBeEnabled();
  fireEvent.keyDown(markdown, { key: "Escape" });
  await waitFor(() =>
    expect(trigger).toHaveAttribute("aria-expanded", "false"),
  );
});
