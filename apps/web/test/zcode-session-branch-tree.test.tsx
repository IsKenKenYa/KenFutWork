// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { SessionBranchTreePopover } from "@zui/host/SessionBranchTreePopover.js";
import {
  buildBranchTreeRows,
  type SessionBranchTree,
} from "@zui/host/sessionBranchTree.js";
import { afterEach, describe, expect, it, vi } from "vitest";

const SAMPLE_TREE: SessionBranchTree = {
  rootBranchId: "root-branch",
  activeBranchId: "root-branch",
  branches: [
    {
      branchId: "root-branch",
      parentBranchId: null,
      forkEventSeq: null,
      headSeq: 4,
      active: true,
      label: null,
      messageCount: 4,
      updatedAt: "2026-12-01T00:00:00.000Z",
    },
    {
      branchId: "branch-alpha",
      parentBranchId: "root-branch",
      forkEventSeq: 2,
      headSeq: 3,
      active: false,
      label: "方案甲",
      messageCount: 3,
      updatedAt: "2026-12-01T00:01:00.000Z",
    },
    {
      branchId: "branch-nested",
      parentBranchId: "branch-alpha",
      forkEventSeq: 3,
      headSeq: 5,
      active: false,
      label: null,
      messageCount: 5,
      updatedAt: "2026-12-01T00:02:00.000Z",
    },
  ],
};

function stubBranchApi(initial: SessionBranchTree = SAMPLE_TREE) {
  let currentTree: SessionBranchTree = structuredClone(initial);
  const calls: Array<{ path: string; method: string; body?: unknown }> = [];

  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string | URL, init?: RequestInit) => {
      const url = new URL(String(input), "http://127.0.0.1");
      const path = url.pathname;
      const method = init?.method ?? "GET";
      const body =
        typeof init?.body === "string" && init.body !== "{}"
          ? JSON.parse(init.body)
          : undefined;
      calls.push({ path, method, body });

      const json = (payload: unknown, status = 200) =>
        new Response(JSON.stringify(payload), {
          status,
          headers: { "content-type": "application/json" },
        });

      if (
        path === "/api/agent/threads/session-1/branches" &&
        method === "GET"
      ) {
        return json(currentTree);
      }

      const renameMatch = path.match(
        /^\/api\/agent\/threads\/session-1\/branches\/([^/]+)$/,
      );
      if (renameMatch && method === "PATCH") {
        const branchId = decodeURIComponent(renameMatch[1] ?? "");
        const nextLabel = (body as { label?: string }).label?.trim() || null;
        currentTree = {
          ...currentTree,
          branches: currentTree.branches.map((node) =>
            node.branchId === branchId ? { ...node, label: nextLabel } : node,
          ),
        };
        const updated = currentTree.branches.find(
          (node) => node.branchId === branchId,
        );
        return json({ branch: updated });
      }

      const activateMatch = path.match(
        /^\/api\/agent\/threads\/session-1\/branches\/([^/]+)\/activate$/,
      );
      if (activateMatch && method === "POST") {
        const branchId = decodeURIComponent(activateMatch[1] ?? "");
        currentTree = {
          ...currentTree,
          activeBranchId: branchId,
          branches: currentTree.branches.map((node) => ({
            ...node,
            active: node.branchId === branchId,
          })),
        };
        return json(currentTree);
      }

      return json({ error: { message: "not found" } }, 404);
    }),
  );

  return { calls };
}

afterEach(async () => {
  cleanup();
  await new Promise((resolve) => setTimeout(resolve, 0));
  vi.unstubAllGlobals();
});

describe("会话分支树纯函数与组件", () => {
  it("buildBranchTreeRows 按父子拓扑计算缩进层级，默认根分支为 main 且可同步 Git 分支名", () => {
    const rows = buildBranchTreeRows(SAMPLE_TREE);
    expect(
      rows.map((row) => [row.branch.branchId, row.depth, row.displayName]),
    ).toEqual([
      ["root-branch", 0, "main"],
      ["branch-alpha", 1, "方案甲"],
      ["branch-nested", 2, "branch-n"],
    ]);

    const syncedRows = buildBranchTreeRows(SAMPLE_TREE, "feat/header-ui");
    expect(syncedRows[0]?.displayName).toBe("feat/header-ui");
  });

  it("渲染分支树层级、同步 Git 分支名、执行行内重命名并支持一键切换活跃分支", async () => {
    const { calls } = stubBranchApi();
    const onBranchSwitched = vi.fn();
    const user = userEvent.setup();

    render(
      <SessionBranchTreePopover
        threadId="session-1"
        gitBranchName="feat/git-sync"
        onBranchSwitched={onBranchSwitched}
      />,
    );

    const trigger = await screen.findByTestId("session-branch-tree-trigger");
    expect(trigger).toHaveTextContent("feat/git-sync");
    expect(trigger).toHaveTextContent("3");

    await user.click(trigger);

    expect(await screen.findByText("Git · feat/git-sync")).toBeVisible();
    expect(await screen.findByText("方案甲")).toBeVisible();
    expect(screen.getByText("#2")).toBeVisible();
    expect(screen.getByText("4 条消息")).toBeVisible();
    expect(screen.getByTitle("当前分支")).toBeVisible();

    // 行内重命名 branch-alpha
    await user.click(screen.getByRole("button", { name: "重命名分支 方案甲" }));
    const renameInput = screen.getByRole("textbox", {
      name: "编辑分支名称 方案甲",
    });
    await user.clear(renameInput);
    await user.type(renameInput, "最终方案");
    await user.click(screen.getByRole("button", { name: "保存分支名称" }));

    await waitFor(() =>
      expect(calls).toContainEqual({
        path: "/api/agent/threads/session-1/branches/branch-alpha",
        method: "PATCH",
        body: { label: "最终方案" },
      }),
    );
    expect(await screen.findByText("最终方案")).toBeVisible();

    // 一键切换活跃分支
    await user.click(screen.getByRole("button", { name: "切换分支 最终方案" }));
    await waitFor(() =>
      expect(calls).toContainEqual({
        path: "/api/agent/threads/session-1/branches/branch-alpha/activate",
        method: "POST",
        body: undefined,
      }),
    );
    expect(onBranchSwitched).toHaveBeenCalledTimes(1);
    expect(trigger).toHaveTextContent("最终方案");
  });

  it("慢速刷新晚于分支切换返回时直接丢弃，不把活跃分支覆盖回旧分支", async () => {
    let getCount = 0;
    let resolveSlowRefresh!: (response: Response) => void;
    const staleTree = structuredClone(SAMPLE_TREE);
    const switchedTree: SessionBranchTree = {
      ...structuredClone(SAMPLE_TREE),
      activeBranchId: "branch-alpha",
      branches: SAMPLE_TREE.branches.map((node) => ({
        ...node,
        active: node.branchId === "branch-alpha",
      })),
    };

    const json = (payload: unknown, status = 200) =>
      new Response(JSON.stringify(payload), {
        status,
        headers: { "content-type": "application/json" },
      });

    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string | URL, init?: RequestInit) => {
        const url = new URL(String(input), "http://127.0.0.1");
        const method = init?.method ?? "GET";
        if (
          url.pathname === "/api/agent/threads/session-1/branches" &&
          method === "GET"
        ) {
          getCount += 1;
          if (getCount === 1) return json(staleTree);
          return new Promise<Response>((resolve) => {
            resolveSlowRefresh = resolve;
          });
        }
        if (
          url.pathname ===
            "/api/agent/threads/session-1/branches/branch-alpha/activate" &&
          method === "POST"
        ) {
          return json(switchedTree);
        }
        return json({ error: { message: "not found" } }, 404);
      }),
    );

    const onBranchSwitched = vi.fn();
    const user = userEvent.setup();
    render(
      <SessionBranchTreePopover
        threadId="session-1"
        onBranchSwitched={onBranchSwitched}
      />,
    );

    const trigger = await screen.findByTestId("session-branch-tree-trigger");
    expect(trigger).toHaveTextContent("main");

    // 打开弹窗会发起第 2 次 GET 刷新；先让切换成功返回，再让慢速刷新落地。
    await user.click(trigger);
    await waitFor(() => expect(getCount).toBe(2));

    await user.click(
      await screen.findByRole("button", { name: "切换分支 方案甲" }),
    );
    await waitFor(() => expect(onBranchSwitched).toHaveBeenCalledTimes(1));
    expect(trigger).toHaveTextContent("方案甲");

    resolveSlowRefresh(json(staleTree));
    await waitFor(() =>
      expect(
        screen.getByRole("button", { name: "刷新分支" }),
      ).not.toBeDisabled(),
    );

    expect(trigger).toHaveTextContent("方案甲");
    const branchAlphaItem = screen
      .getByRole("list", { name: "分支列表" })
      .querySelector('[data-branch-id="branch-alpha"]');
    const rootItem = screen
      .getByRole("list", { name: "分支列表" })
      .querySelector('[data-branch-id="root-branch"]');
    expect(branchAlphaItem).toHaveAttribute("data-branch-active", "true");
    expect(rootItem).toHaveAttribute("data-branch-active", "false");
  });
});
