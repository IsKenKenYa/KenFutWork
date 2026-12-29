// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { ToastProvider, useToast } from "../src/components/toast";

/**
 * 全站提示条（toast）。这里锁两件事：
 * ① 提示消息真正渲染到页面；
 * ② 点击提示条即关闭，退出动画结束后节点从页面移除。
 */
afterEach(cleanup);

function Trigger() {
  const { success } = useToast();
  return (
    <button type="button" onClick={() => success("已保存")}>
      弹出
    </button>
  );
}

describe("ToastProvider", () => {
  it("调用成功提示后显示消息，点击提示条后消失", async () => {
    render(
      <ToastProvider>
        <Trigger />
      </ToastProvider>,
    );

    await act(async () => {
      screen.getByRole("button", { name: "弹出" }).click();
    });
    const message = await screen.findByText("已保存");
    expect(message).toBeTruthy();

    await act(async () => {
      message.click();
    });
    await waitFor(() => expect(screen.queryByText("已保存")).toBeNull());
  });
});
