// @vitest-environment jsdom

import { registerLiquidGlassLoader } from "@kenfutwork/ui";
import "@testing-library/jest-dom/vitest";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it } from "vitest";

import { ToastProvider, useToast } from "../src/components/toast";

beforeAll(() => {
  if (typeof Element !== "undefined") {
    if (typeof Element.prototype.getAnimations !== "function") {
      Element.prototype.getAnimations = () => [];
    }
  }
});

/**
 * 全站提示条（toast）。这里锁三件事：
 * ① 常规主题下提示消息渲染并可点击关闭；
 * ② 液态玻璃主题下自动委托上游原版 GlassToasterHost，不双栈渲染；
 * ③ 卸载后清理文档属性。
 */
afterEach(() => {
  cleanup();
  document.documentElement.removeAttribute("data-kf-pack");
  document.documentElement.removeAttribute("data-kf-surface");
});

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

  it("液态玻璃主题激活时通过原版 GlassToasterHost 渲染通知且不产生双份提示", async () => {
    registerLiquidGlassLoader(() => import("@kenfutwork/ui/liquid-glass"));
    document.documentElement.setAttribute("data-kf-pack", "liquid-glass");
    document.documentElement.setAttribute("data-kf-surface", "liquid");

    render(
      <ToastProvider>
        <Trigger />
      </ToastProvider>,
    );

    await waitFor(() => {
      expect(document.querySelector('[data-slot="toast-region"]')).toBeTruthy();
    });

    await act(async () => {
      screen.getByRole("button", { name: "弹出" }).click();
    });

    const messages = await screen.findAllByText("已保存");
    expect(messages).toHaveLength(1);
  });
});
