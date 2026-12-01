// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import {
  formatWorktreeMergeFeedback,
  summarizeWorktreeChanges,
  type TaskWorktreeChanges,
  type TaskWorktreeItem,
  type TaskWorktreeMergeResult,
} from "@zui/host/taskWorktree.js";
import { WorktreeMenu } from "@zui/host/WorktreeMenu.js";
import { afterEach, describe, expect, it, vi } from "vitest";

function stubWorktreeApi({
  initialWorktrees = [],
  changes,
  mergeResult,
}: {
  initialWorktrees?: TaskWorktreeItem[];
  changes?: TaskWorktreeChanges;
  mergeResult?: TaskWorktreeMergeResult;
} = {}) {
  let worktrees = [...initialWorktrees];
  const calls: Array<{
    path: string;
    method: string;
    query?: string;
    body?: unknown;
  }> = [];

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
      calls.push({ path, method, query: url.search, body });

      const json = (payload: unknown, status = 200) =>
        new Response(JSON.stringify(payload), {
          status,
          headers: { "content-type": "application/json" },
        });

      if (path === "/api/code/git/worktrees" && method === "GET") {
        return json({ worktrees });
      }

      if (path === "/api/code/git/worktrees/task" && method === "POST") {
        const req = body as { path: string; branch: string };
        const created: TaskWorktreeItem = {
          path: `/repo/${req.path}`,
          head: "12345678",
          branch: req.branch,
        };
        worktrees = [...worktrees, created];
        return json({ worktree: created });
      }

      if (path === "/api/code/git/worktrees/task/changes" && method === "GET") {
        return json({
          changes: changes ?? {
            baseBranch: "main",
            branch: "feat-task",
            files: [
              { path: "src/app.ts", status: "M", additions: 12, deletions: 3 },
            ],
            additions: 12,
            deletions: 3,
            dirty: false,
            truncated: false,
          },
        });
      }

      if (path === "/api/code/git/worktrees/task/merge" && method === "POST") {
        return json({
          merge: mergeResult ?? {
            status: "merged",
            strategy: "fast_forward",
            head: "abcdef1234",
          },
        });
      }

      if (path === "/api/code/git/worktrees/task/remove" && method === "POST") {
        const req = body as { path: string };
        worktrees = worktrees.filter((entry) => entry.path !== req.path);
        return json({ removed: true });
      }

      return json({ error: { message: "not found" } }, 404);
    }),
  );

  return { calls };
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("Task 级工作树纯函数与面板", () => {
  it("formatWorktreeMergeFeedback 与 summarizeWorktreeChanges 格式化状态与冲突列表", () => {
    expect(
      formatWorktreeMergeFeedback({
        status: "merged",
        strategy: "fast_forward",
        head: "abcdef123456",
      }),
    ).toEqual({
      status: "merged",
      title: "已快进合回",
      reasonLabel: null,
      message: "合回提交 abcdef12",
      conflictFiles: [],
    });

    expect(
      formatWorktreeMergeFeedback({
        status: "blocked",
        strategy: null,
        reason: "conflict",
        conflictFiles: ["src/index.ts", "README.md"],
        head: "abcdef12",
        message: "合回中止：2 个文件冲突。",
      }),
    ).toEqual({
      status: "blocked",
      title: "合回被阻止",
      reasonLabel: "存在文件冲突",
      message: "合回中止：2 个文件冲突。",
      conflictFiles: ["src/index.ts", "README.md"],
    });

    expect(
      summarizeWorktreeChanges({
        baseBranch: "main",
        branch: "feat-1",
        files: [
          { path: "a.ts", status: "M", additions: 5, deletions: 2 },
          { path: "b.ts", status: "A", additions: 10, deletions: 0 },
        ],
        additions: 15,
        deletions: 2,
        dirty: true,
        truncated: false,
      }),
    ).toEqual({
      fileCount: 2,
      additions: 15,
      deletions: 2,
      dirty: true,
      truncated: false,
    });
  });

  it("支持创建工作树、展示差异摘要、合回成功与清理", async () => {
    const { calls } = stubWorktreeApi({
      changes: {
        baseBranch: "main",
        branch: "feat-alpha",
        files: [
          { path: "src/main.ts", status: "M", additions: 18, deletions: 4 },
        ],
        additions: 18,
        deletions: 4,
        dirty: true,
        truncated: false,
      },
    });
    const onDone = vi.fn();
    const user = userEvent.setup();

    render(
      <WorktreeMenu
        workspacePath="/repo"
        currentBranchName="main"
        taskIdOverride="task-1"
        onDone={onDone}
      />,
    );

    await user.click(screen.getByRole("button", { name: "工作树" }));
    expect(await screen.findByText("暂无工作树")).toBeVisible();

    await user.type(screen.getByLabelText("工作树目录"), "wt-alpha");
    await user.type(screen.getByLabelText("工作树分支"), "feat-alpha");
    await user.click(screen.getByRole("button", { name: "新建" }));

    await waitFor(() =>
      expect(calls).toContainEqual({
        path: "/api/code/git/worktrees/task",
        method: "POST",
        query: "",
        body: {
          taskId: "task-1",
          path: "wt-alpha",
          branch: "feat-alpha",
          baseBranch: "main",
        },
      }),
    );
    expect(await screen.findByText("feat-alpha")).toBeVisible();

    await user.click(
      screen.getByRole("button", { name: "查看改动 feat-alpha" }),
    );
    const summary = await screen.findByTestId("worktree-changes-summary");
    expect(summary).toHaveTextContent("1 个文件");
    expect(summary).toHaveTextContent("+18");
    expect(summary).toHaveTextContent("-4");
    expect(summary).toHaveTextContent("未提交改动");
    expect(summary).toHaveTextContent("src/main.ts");

    await user.click(
      screen.getByRole("button", { name: "合回工作树 feat-alpha" }),
    );
    expect(await screen.findByRole("status")).toHaveTextContent("已快进合回");

    await user.click(
      screen.getByRole("button", { name: "清理工作树 feat-alpha" }),
    );
    await waitFor(() =>
      expect(calls).toContainEqual({
        path: "/api/code/git/worktrees/task/remove",
        method: "POST",
        query: "",
        body: {
          taskId: "task-1",
          path: "/repo/wt-alpha",
          force: false,
        },
      }),
    );
    expect(onDone).toHaveBeenCalled();
  });

  it("合回返回 blocked 时展示明确原因与冲突文件列表", async () => {
    stubWorktreeApi({
      initialWorktrees: [
        {
          path: "/repo/wt-conflict",
          head: "deadbeef",
          branch: "feat-conflict",
        },
      ],
      mergeResult: {
        status: "blocked",
        strategy: null,
        reason: "conflict",
        conflictFiles: ["apps/web/a.ts", "apps/server/b.ts"],
        head: "deadbeef",
        message: "合回中止：2 个文件冲突，目标分支与工作树保持原样。",
      },
    });
    const user = userEvent.setup();

    render(
      <WorktreeMenu
        workspacePath="/repo"
        currentBranchName="main"
        taskIdOverride="task-1"
        onDone={vi.fn()}
      />,
    );

    await user.click(screen.getByRole("button", { name: "工作树" }));
    await user.click(
      await screen.findByRole("button", { name: "合回工作树 feat-conflict" }),
    );

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("合回被阻止");
    expect(alert).toHaveTextContent("存在文件冲突");
    expect(alert).toHaveTextContent("apps/web/a.ts");
    expect(alert).toHaveTextContent("apps/server/b.ts");
  });

  it("工作树路径与当前工作区目录相同时禁用清理按钮", async () => {
    const { calls } = stubWorktreeApi({
      initialWorktrees: [
        { path: "/repo/", head: "11111111", branch: "main" },
        { path: "/repo/wt-side", head: "22222222", branch: "feat-side" },
      ],
    });
    const user = userEvent.setup();

    render(
      <WorktreeMenu
        workspacePath="/repo"
        currentBranchName="main"
        taskIdOverride="task-1"
        onDone={vi.fn()}
      />,
    );

    await user.click(screen.getByRole("button", { name: "工作树" }));
    const currentRemoveButton = await screen.findByRole("button", {
      name: "清理工作树 main",
    });
    const sideRemoveButton = screen.getByRole("button", {
      name: "清理工作树 feat-side",
    });

    expect(currentRemoveButton).toBeDisabled();
    expect(sideRemoveButton).not.toBeDisabled();
    expect(
      calls.some((call) => call.path === "/api/code/git/worktrees/task/remove"),
    ).toBe(false);
  });
});
