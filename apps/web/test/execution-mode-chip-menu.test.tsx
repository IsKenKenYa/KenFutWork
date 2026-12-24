import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, test, vi } from "vitest";

const surfaceJson = vi.fn();

vi.mock("@zui/host/surfaceApi.js", () => ({
  surfaceJson: (path: string, init?: RequestInit) => surfaceJson(path, init),
}));

const { ExecutionModeChipProbe: ExecutionModeChip, readyComposerModeTrigger } =
  await import("./setup/execution-mode-chip.js");

/** 合并后的菜单同时读写权限档；各用例只关心执行方式端点，这里补默认 tier。 */
function withPermissionTier(
  inner: (path: string, init?: RequestInit) => Promise<unknown>,
) {
  return async (path: string, init?: RequestInit): Promise<unknown> => {
    if (path === "/api/permissions/tier") {
      if (init?.method === "PUT")
        return { tier: JSON.parse(String(init.body)).tier };
      return { tier: "default", automationTier: "default" };
    }
    return inner(path, init);
  };
}

const MODES = {
  modes: [
    { id: "agent", label: "自主" },
    { id: "plan", label: "计划" },
    { id: "goal", label: "目标" },
    { id: "creative", label: "创造" },
  ],
};

/** 合并后只剩一个触发器：权限档与执行方式同在这个按钮下。 */
async function openModeMenu(user: ReturnType<typeof userEvent.setup>) {
  const trigger = screen.getByTestId("chat-mode-select-trigger");
  await waitFor(() =>
    expect(trigger.getAttribute("aria-expanded")).toBe("false"),
  );
  act(() => trigger.focus());
  await user.keyboard("[Space]");
  await screen.findByRole("menu");
}

afterEach(async () => {
  // 先在 act 内卸载组件，再重置焦点并排空 React 19 scheduler（setImmediate）与 Radix 菜单的残余宏任务，
  // 避免 jsdom 销毁后 performWorkOnRootViaSchedulerTask 触发 window is not defined。
  await act(async () => {
    cleanup();
  });
  // JSDOM移除焦点节点后把Document保留为旧焦点；下次focus会发出伪window.blur。
  // 通过公开focus/blur清理本例的焦点，不修改Radix真实的窗口失焦关层行为。
  const focusReset = document.createElement("button");
  document.body.append(focusReset);
  focusReset.focus();
  focusReset.blur();
  focusReset.remove();
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
    await new Promise((resolve) => setImmediate(resolve));
  });
  surfaceJson.mockReset();
});

test("离开计划策略只关闭规划开关，保留原基础权限", async () => {
  const user = userEvent.setup();
  surfaceJson.mockImplementation(
    withPermissionTier(async (path: string, init?: RequestInit) => {
      if (path === "/api/execution-modes") return MODES;
      if (init?.method === "PUT") return JSON.parse(String(init.body));
      return { mode: "plan" };
    }),
  );
  const onSwitchMode = vi.fn();
  render(
    <ExecutionModeChip
      sessionId="task"
      disabled={false}
      onSwitchMode={onSwitchMode}
    />,
  );
  await user.click(await readyComposerModeTrigger());
  await user.click(await screen.findByRole("menuitemradio", { name: "自主" }));
  await waitFor(() => expect(onSwitchMode).toHaveBeenCalledWith("plan-off"));
  expect(onSwitchMode.mock.calls).toEqual([["plan-off"]]);
});

test("原盾牌菜单：执行方式写入、唯一计划入口联动、失败回退", async () => {
  const user = userEvent.setup();
  const onExecutionModeChange = vi.fn();
  let putFails = false;
  surfaceJson.mockImplementation(
    withPermissionTier(async (path: string, init?: RequestInit) => {
      if (path === "/api/execution-modes") return MODES;
      if (init?.method === "PUT") {
        if (putFails) throw new Error("denied");
        return {
          mode: (JSON.parse(String(init.body)) as { mode: string }).mode,
        };
      }
      return { mode: "agent" };
    }),
  );
  const onSwitchMode = vi.fn();
  render(
    <ExecutionModeChip
      sessionId="s1"
      disabled={false}
      onSwitchMode={onSwitchMode}
      onExecutionModeChange={onExecutionModeChange}
    />,
  );
  const chip = await readyComposerModeTrigger();
  // 触发器文案是权限档（执行方式在同一菜单里，不再单独占一个按钮）。
  expect(chip.textContent).toContain("变更前确认");

  // 创造：PUT 生效，不干预 ZCode 协作档
  await user.click(chip);
  await user.click(await screen.findByRole("menuitemradio", { name: "创造" }));
  await waitFor(() =>
    expect(surfaceJson).toHaveBeenCalledWith(
      "/api/execution-modes/s1",
      expect.objectContaining({
        method: "PUT",
        body: JSON.stringify({ mode: "creative" }),
      }),
    ),
  );
  expect(onSwitchMode).not.toHaveBeenCalled();
  expect(onExecutionModeChange).toHaveBeenLastCalledWith("creative");

  // 计划：联动把 ZCode 协作档切到 plan（Q6 合并规则）
  await openModeMenu(user);
  await user.click(await screen.findByRole("menuitemradio", { name: "计划" }));
  await waitFor(() => expect(onSwitchMode).toHaveBeenCalledWith("plan"));
  expect(onExecutionModeChange).toHaveBeenLastCalledWith("plan");

  // PUT 失败：回退显示原模式
  putFails = true;
  await openModeMenu(user);
  await user.click(await screen.findByRole("menuitemradio", { name: "目标" }));
  await waitFor(() =>
    expect(surfaceJson).toHaveBeenLastCalledWith(
      "/api/execution-modes/s1",
      expect.objectContaining({
        method: "PUT",
        body: JSON.stringify({ mode: "goal" }),
      }),
    ),
  );
  await waitFor(() =>
    expect(
      screen
        .getByTestId("chat-mode-select-trigger")
        .getAttribute("data-execution-mode"),
    ).toBe("plan"),
  );
  expect(onExecutionModeChange).toHaveBeenLastCalledWith("plan");
});

test("权限与执行方式并在同一个菜单里，权限只用文字不带图标", async () => {
  const user = userEvent.setup();
  surfaceJson.mockImplementation(
    withPermissionTier(async (path: string, init?: RequestInit) => {
      if (path === "/api/execution-modes") return MODES;
      if (init?.method === "PUT") return JSON.parse(String(init.body));
      return { mode: "agent" };
    }),
  );
  const onSwitchMode = vi.fn();
  render(
    <ExecutionModeChip
      sessionId="single-menu"
      disabled={false}
      onSwitchMode={onSwitchMode}
    />,
  );
  await readyComposerModeTrigger();
  // 合并后只有一个入口：权限档与执行方式是同一个面板的两组选项。
  const trigger = screen.getByTestId("chat-mode-select-trigger");
  expect(screen.getAllByTestId("chat-mode-select-trigger")).toHaveLength(1);
  expect(screen.queryByTestId("execution-mode-chip")).toBeNull();
  // 权限按钮只写文字，不再带手形/盾牌图标（用户口径：最左边这个手去掉）。
  expect(trigger.textContent).toContain("变更前确认");
  expect(trigger.querySelector("svg.lucide-hand")).toBeNull();
  expect(trigger.querySelector("svg.lucide-shield-alert")).toBeNull();

  await openModeMenu(user);
  // 两组并列在同一面板：都能找到，且各自只列自己那一项。
  const permissions = screen.getByRole("group", { name: "权限" });
  const executionModes = screen.getByRole("group", { name: "执行方式" });
  // 权限项只列三档并带各自图标，不含「自动审查」与长说明文案。
  for (const label of ["变更前确认", "自动审批", "完全访问"]) {
    const item = screen.getByRole("menuitemradio", {
      name: new RegExp(`^${label}`),
    });
    expect(permissions.contains(item)).toBe(true);
    expect(item.querySelector("svg")).not.toBeNull();
  }
  expect(screen.queryByRole("menuitemradio", { name: /^自动审查/ })).toBeNull();
  expect(screen.getByRole("menu").textContent).not.toContain("人工或审批模型");
  for (const [label, icon] of [
    ["自主", "bot"],
    ["计划", "lightbulb"],
    ["目标", "target"],
    ["创造", "puzzle"],
  ] as const) {
    const item = screen.getByRole("menuitemradio", { name: label });
    expect(item.querySelector(`svg.lucide-${icon}`)).not.toBeNull();
    expect(executionModes.contains(item)).toBe(true);
  }

  // 改权限档写服务端 tier 并同步把下一次 Submission 的会话 mode 切到 yolo。
  await user.click(screen.getByRole("menuitemradio", { name: /^完全访问/ }));
  await waitFor(() =>
    expect(surfaceJson).toHaveBeenCalledWith(
      "/api/permissions/tier",
      expect.objectContaining({
        method: "PUT",
        body: JSON.stringify({ tier: "full-access" }),
      }),
    ),
  );
  expect(onSwitchMode).toHaveBeenCalledWith("yolo");
});

test("权限档保存失败时回滚触发器的文案", async () => {
  const user = userEvent.setup();
  let putFails = false;
  surfaceJson.mockImplementation(async (path: string, init?: RequestInit) => {
    if (path === "/api/permissions/tier") {
      if (init?.method === "PUT") {
        if (putFails) throw new Error("denied");
        return { tier: JSON.parse(String(init.body)).tier };
      }
      return { tier: "default", automationTier: "default" };
    }
    if (path === "/api/execution-modes") return MODES;
    return { mode: "agent" };
  });
  render(<ExecutionModeChip sessionId="tier-fail" disabled={false} />);
  await readyComposerModeTrigger();
  await openModeMenu(user);
  await user.click(screen.getByRole("menuitemradio", { name: /^完全访问/ }));
  await waitFor(() =>
    expect(
      screen.getByTestId("chat-mode-select-trigger").textContent,
    ).toContain("完全访问"),
  );

  putFails = true;
  await openModeMenu(user);
  await user.click(screen.getByRole("menuitemradio", { name: /^变更前确认/ }));
  // 保存失败回滚到**上一次成功的档位**（完全访问），不是更早的初值。
  await waitFor(() =>
    expect(
      screen.getByTestId("chat-mode-select-trigger").textContent,
    ).toContain("完全访问"),
  );
});
