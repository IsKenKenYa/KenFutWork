// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { useEffect } from "react";
import { afterEach, describe, expect, it } from "vitest";

import { ToastProvider, useToast } from "../src/components/toast";
import {
  dismissToast,
  toast as showZcodeToast,
  updateToast,
} from "../src/components/workbench/zcode/components/ui/toast";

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
  it("页面首次挂载时的通知可以马上更新和关闭", async () => {
    function Page() {
      useEffect(() => {
        const loading = showZcodeToast("正在打开");
        updateToast(loading, { message: "打开完成" });
        dismissToast(showZcodeToast("已取消"));
      }, []);
      return null;
    }
    render(
      <ToastProvider>
        <Page />
      </ToastProvider>,
    );
    expect(screen.getByText("打开完成")).toBeVisible();
    expect(screen.queryByText("正在打开")).toBeNull();
    expect(screen.queryByText("已取消")).toBeNull();
  });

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

  it("让 ZCode imperative API 复用已挂载的 Host，并支持去重与更新", async () => {
    render(
      <ToastProvider>
        <div />
      </ToastProvider>,
    );

    let secondId = 0;
    act(() => {
      const firstId = showZcodeToast("处理中", { dedupeKey: "job" });
      secondId = showZcodeToast("已完成", { dedupeKey: "job" });
      expect(secondId).not.toBe(firstId);
    });

    expect(await screen.findByText("已完成")).toBeInTheDocument();
    expect(screen.queryByText("处理中")).toBeNull();

    act(() => updateToast(secondId, { message: "已完成并更新" }));
    expect(await screen.findByText("已完成并更新")).toBeInTheDocument();
    expect(screen.queryByText("已完成")).toBeNull();

    act(() => dismissToast(secondId));
    await waitFor(() => expect(screen.queryByText("已完成并更新")).toBeNull());
  });
});
