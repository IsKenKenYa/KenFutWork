import type { ZCodeTaskMeta } from "@zcode/shared";
import { buildTaskListResult } from "@zui/v4/buildTaskListResultFromSessions";
import { attachTaskListRowActivity } from "@zui/v4/taskListRowActivity";
import { expect, test } from "vitest";

function task(taskId: string, time = 1): ZCodeTaskMeta {
  return {
    taskId,
    traceId: taskId,
    mode: "build",
    title: taskId,
    workspacePath: "/project",
    createdAt: time,
    updatedAt: time,
  };
}

test("侧栏只展示普通任务，旧会话摘要不能恢复已移出列表的任务", () => {
  const taskIndexItems = [
    {
      ...task("已重命名"),
      titleOverridden: true,
      unreadAt: 2,
      cronAutomationId: "daily",
      status: "error" as const,
    },
    task("另一条", 3),
  ];
  const sessions = [
    { ...task("已重命名"), title: "旧标题", status: "completed" as const },
    task("已置顶"),
    task("已归档"),
    task("已删除"),
  ];
  const result = buildTaskListResult({
    taskIndexItems,
    sessions,
    sortBy: "updated",
  });
  expect(result.total).toBe(2);
  expect(result.items).toMatchObject([taskIndexItems[1], taskIndexItems[0]]);
  expect(
    buildTaskListResult({ taskIndexItems: [], sessions, sortBy: "created" })
      .items,
  ).toEqual([]);
});

test("同一目录的不同项目分别更新，活动任务按实时状态排序", () => {
  const row = {
    ...task("任务"),
    workspaceIdentity: "first",
    status: "error" as const,
  };
  const live = attachTaskListRowActivity(
    { ...row, title: "进行中", status: "running" },
    { phase: "running", lastActivityAt: 3, hasBackgroundWork: false },
  );
  const result = buildTaskListResult({
    taskIndexItems: [task("较新", 5), row],
    sessions: [
      live,
      { ...task("任务"), workspaceIdentity: "second", title: "其他项目" },
    ],
    sortBy: "updated",
  });
  expect(result.items).toMatchObject([
    { title: "进行中", status: "running", updatedAt: 3 },
    { title: "较新" },
  ]);
});
