import { describe, expect, it, vi } from "vitest";
import { TaskWorkspaceRegistry } from "../src/components/workbench/zcode/host/taskWorkspaceRegistry";

describe("Project默认与Task固定目录", () => {
  it("切换方式的回执只更新对应项目，保留新名称与目录，移除后不再添加", () => {
    const registry = new TaskWorkspaceRegistry();
    const project = {
      projectId: "project",
      kind: "design" as const,
      name: "已改名",
      path: "/new",
      additionalDirectories: [],
    };
    const other = { ...project, projectId: "other", path: "/other" };
    registry.registerProjects([project, other]);
    let updates = 0;
    registry.subscribe(() => updates++);

    const confirm = () =>
      registry.applyProjectModes(project.projectId, ["design", "code"]);
    expect(confirm()).toBe(true);
    expect(confirm()).toBe(true);
    expect(updates).toBe(1);
    expect(registry.projectCatalog()).toEqual([
      { ...project, enabledModes: ["design", "code"] },
      other,
    ]);
    registry.replaceProjects([other]);
    expect(confirm()).toBe(false);
    expect(registry.projectCatalog()).toEqual([other]);
    expect(updates).toBe(2);
  });

  it("重复同步相同Project DTO不通知订阅者，项目内容变化才通知", () => {
    const registry = new TaskWorkspaceRegistry();
    const workspace = {
      projectId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
      name: "项目",
      path: "/project",
      additionalDirectories: [
        { path: "/shared", access: "read-only" as const },
      ],
    };
    const listener = vi.fn();
    registry.subscribe(listener);

    registry.replaceProjects([workspace]);
    registry.replaceProjects([
      {
        ...workspace,
        additionalDirectories: [{ path: "/shared", access: "read-only" }],
      },
    ]);
    expect(listener).toHaveBeenCalledTimes(1);

    registry.replaceProjects([{ ...workspace, name: "新项目" }]);
    expect(listener).toHaveBeenCalledTimes(2);
  });

  it("批量恢复会话只在发现新目录时通知工作台，每个任务仍保留自己的状态", () => {
    const registry = new TaskWorkspaceRegistry();
    registry.registerProjects([
      {
        projectId: "project",
        name: "项目",
        path: "/A",
        additionalDirectories: [],
      },
    ]);
    const snapshots: string[][] = [];
    registry.subscribe(() =>
      snapshots.push(registry.knownWorkspaces().map((w) => w.rootDirectory)),
    );
    for (let i = 0; i < 100; i++) {
      const taskId = `task-${i}`;
      registry.registerTask({
        taskId,
        projectId: "project",
        workspacePath: "/A",
        pinRevision: i,
      });
      expect(registry.task(taskId)?.rootDirectory).toBe("/A");
      expect(registry.taskObservation(taskId)?.pinRevision).toBe(i);
    }
    expect(snapshots).toHaveLength(0);
    const historical = { projectId: "project", workspacePath: "/previous" };
    registry.registerTask({ ...historical, taskId: "old" });
    registry.registerTask({ ...historical, taskId: "other" });
    registry.registerTask({ ...historical, taskId: "old", pinRevision: 4 });
    expect(registry.taskObservation("old")?.pinRevision).toBe(4);
    expect(registry.task("other")?.rootDirectory).toBe("/previous");
    expect(snapshots).toEqual([["/A", "/previous"]]);
  });

  it("默认A改B后旧Task仍A，创建新Task解析到B；重复注册不重绑旧Task", () => {
    const registry = new TaskWorkspaceRegistry();
    const project = {
      projectId: "project",
      name: "项目",
      path: "/A",
      additionalDirectories: [],
    };
    registry.registerProjects([project]);
    registry.registerTask({
      taskId: "old-task",
      projectId: "project",
      workspacePath: "/A",
    });
    registry.registerProjects([{ ...project, path: "/B" }]);
    expect(registry.task("old-task")).toEqual({
      taskId: "old-task",
      projectId: "project",
      rootDirectory: "/A",
    });
    expect(registry.defaultFor("/A", "old-task")?.path).toBe("/B");
    expect(registry.defaultFor("/A")?.path).toBe("/B");
    registry.registerTask({
      taskId: "new-task",
      projectId: "project",
      workspacePath: "/B",
    });
    expect(registry.task("new-task")?.rootDirectory).toBe("/B");
    expect(registry.task("old-task")?.rootDirectory).toBe("/A");
  });
  it("共享同目录的两个Project按实际Task projectId取default，不通过path猜Task", () => {
    const registry = new TaskWorkspaceRegistry();
    registry.registerProjects([
      {
        projectId: "first",
        name: "一",
        path: "/shared",
        additionalDirectories: [],
      },
      {
        projectId: "second",
        name: "二",
        path: "/shared",
        additionalDirectories: [],
      },
    ]);
    expect(registry.projectForPath("/shared")).toBeNull();
    expect(
      registry.projectForPath("/shared", JSON.stringify(["second", "/shared"]))
        ?.projectId,
    ).toBe("second");
    expect(
      registry.projectForPath(
        "/shared",
        JSON.stringify(["unregistered", "/shared"]),
      ),
    ).toBeNull();
    registry.registerTask({
      taskId: "task",
      projectId: "second",
      workspacePath: "/shared",
    });
    registry.registerProjects([
      {
        projectId: "first",
        name: "一",
        path: "/first",
        additionalDirectories: [],
      },
      {
        projectId: "second",
        name: "二",
        path: "/second",
        additionalDirectories: [],
      },
    ]);
    expect(registry.defaultFor("/shared", "task")?.path).toBe("/second");
    expect(registry.task("task")?.projectId).toBe("second");
    expect(
      registry.defaultFor(
        "/shared",
        null,
        JSON.stringify(["second", "/shared"]),
      )?.path,
    ).toBe("/second");
    expect(
      registry.projectForPath(
        "/different",
        JSON.stringify(["second", "/shared"]),
      ),
    ).toBeNull();
  });
  it("Task身份变更拒绝，元信息不完整时不伪造默认目录", () => {
    const registry = new TaskWorkspaceRegistry();
    registry.registerTask({
      taskId: "task",
      projectId: "project",
      workspacePath: "/A",
    });
    expect(() =>
      registry.registerTask({
        taskId: "task",
        projectId: "project",
        workspacePath: "/B",
      }),
    ).toThrow("不合法变化");
    registry.registerTask({ taskId: "missing" });
    expect(registry.task("missing")).toBeNull();
    expect(registry.defaultFor("/unknown", "missing")).toBeNull();
  });
  it("刷新删除项目时不保留旧默认，历史Task目录不成为新项目默认", () => {
    const registry = new TaskWorkspaceRegistry();
    registry.registerProjects([
      { projectId: "old", name: "旧", path: "/A", additionalDirectories: [] },
    ]);
    registry.registerTask({
      taskId: "old-task",
      projectId: "old",
      workspacePath: "/A",
    });
    registry.replaceProjects([]);
    expect(registry.defaultFor("/A", "old-task")).toBeNull();
    expect(registry.defaultFor("/A")).toBeNull();
    registry.replaceProjects([
      { projectId: "new", name: "新", path: "/A", additionalDirectories: [] },
    ]);
    expect(registry.projectForPath("/A")?.projectId).toBe("new");
    expect(registry.defaultFor("/A", "old-task")).toBeNull();
    expect(registry.task("old-task")?.rootDirectory).toBe("/A");
  });
  it("旧草稿保留选中Project身份，另一个项目占用A不会把新Task默认从B抢走", () => {
    const registry = new TaskWorkspaceRegistry();
    registry.registerProjects([
      { projectId: "first", name: "一", path: "/A", additionalDirectories: [] },
      {
        projectId: "second",
        name: "二",
        path: "/A",
        additionalDirectories: [],
      },
    ]);
    registry.selectProject("first", "/A");
    registry.replaceProjects([
      { projectId: "first", name: "一", path: "/B", additionalDirectories: [] },
      {
        projectId: "second",
        name: "二",
        path: "/A",
        additionalDirectories: [],
      },
    ]);
    expect(registry.defaultFor("/A")).toMatchObject({
      projectId: "first",
      path: "/B",
    });
    registry.registerTask({
      taskId: "background",
      projectId: "second",
      workspacePath: "/A",
    });
    expect(registry.defaultFor("/A")).toMatchObject({
      projectId: "first",
      path: "/B",
    });
    registry.selectProject("second", "/A");
    expect(registry.defaultFor("/A")).toMatchObject({
      projectId: "second",
      path: "/A",
    });
  });
});
