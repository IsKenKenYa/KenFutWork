import { describe, expect, it } from "vitest";
import { createInMemoryAgentTeamRepository } from "./memory-repository.js";
import { createAgentTeamService } from "./service.js";
import {
  AgentTeamError,
  type AgentTeamScope,
  type AgentTeamService,
} from "./types.js";

const SCOPE: AgentTeamScope = {
  instanceId: "00000000-0000-4000-8000-000000000001",
  rootTaskId: "00000000-0000-4000-8000-000000000002",
};

function setup(): {
  service: AgentTeamService;
  scope: AgentTeamScope;
} {
  return {
    service: createAgentTeamService({
      repository: createInMemoryAgentTeamRepository(),
    }),
    scope: SCOPE,
  };
}

async function create(
  service: AgentTeamService,
  scope: AgentTeamScope,
  title: string,
  extra: { dependsOn?: string[]; writePaths?: string[] } = {},
) {
  const result = await service.createTask(scope, {
    title,
    ...(extra.dependsOn ? { dependsOn: extra.dependsOn } : {}),
    ...(extra.writePaths ? { writePaths: extra.writePaths } : {}),
  });
  return result.task;
}

describe("agent-teams 任务板", () => {
  it("创建与列出：同板任务可见，状态与认领者清楚", async () => {
    const { service, scope } = setup();
    const task = await create(service, scope, "整理素材");
    const views = await service.listTasks(scope, "main");
    expect(views).toHaveLength(1);
    expect(views[0]).toMatchObject({
      ready: true,
      ownedByMe: false,
      task: { id: task.id, status: "pending", ownerAgentId: null },
    });

    const claimed = await service.claimTask(scope, task.id, "agent-a");
    expect(claimed.task).toMatchObject({
      status: "in_progress",
      ownerAgentId: "agent-a",
    });
    expect(claimed.contended).toBe(false);
    expect(claimed.blockedBy).toEqual([]);

    const again = await service.claimTask(scope, task.id, "agent-a");
    expect(again.task?.ownerAgentId).toBe("agent-a");
    expect(again.contended).toBe(false);
  });

  it("前置依赖未完成时认领被阻断，完成后可以认领", async () => {
    const { service, scope } = setup();
    const prerequisite = await create(service, scope, "先准备配置");
    const dependent = await create(service, scope, "再构建产物", {
      dependsOn: [prerequisite.id],
    });

    const blocked = await service.claimTask(scope, dependent.id, "agent-b");
    expect(blocked.task).toBeNull();
    expect(blocked.blockedBy).toEqual([
      { id: prerequisite.id, title: "先准备配置", status: "pending" },
    ]);

    const views = await service.listTasks(scope, "agent-b");
    expect(views.find((view) => view.task.id === dependent.id)).toMatchObject({
      ready: false,
      blockedBy: [{ id: prerequisite.id }],
    });

    await service.claimTask(scope, prerequisite.id, "agent-a");
    await service.updateTask(scope, prerequisite.id, "agent-a", {
      status: "completed",
    });
    const claimed = await service.claimTask(scope, dependent.id, "agent-b");
    expect(claimed.task?.status).toBe("in_progress");
    expect(claimed.blockedBy).toEqual([]);
  });

  it("并发认领同一个任务只有一个代理拿到", async () => {
    const { service, scope } = setup();
    const task = await create(service, scope, "并行写入冲突测试");
    const agents = ["agent-1", "agent-2", "agent-3", "agent-4"];
    const results = await Promise.all(
      agents.map((agent) => service.claimTask(scope, task.id, agent)),
    );
    const winners = results.filter((result) => result.task !== null);
    expect(winners).toHaveLength(1);
    const [winner] = winners;
    expect(winner?.task?.ownerAgentId).toBeDefined();
    const winnerAgent = winner?.task?.ownerAgentId;
    for (const [index, result] of results.entries()) {
      if (agents[index] === winnerAgent) continue;
      expect(result.task).toBeNull();
      expect(result.contended).toBe(true);
    }
    const views = await service.listTasks(scope, winnerAgent ?? "");
    expect(views[0]?.ownedByMe).toBe(true);
  });

  it("写入路径重叠给出提醒：同一路径与上级目录都算重叠", async () => {
    const { service, scope } = setup();
    const first = await create(service, scope, "改页面", {
      writePaths: ["src/pages/home.tsx"],
    });
    const exact = await service.createTask(scope, {
      title: "也改首页",
      writePaths: [".\\src\\pages\\home.tsx"],
    });
    expect(exact.writeConflicts).toEqual([
      expect.objectContaining({
        taskId: first.id,
        paths: [{ mine: "src/pages/home.tsx", theirs: "src/pages/home.tsx" }],
      }),
    ]);

    const prefix = await service.createTask(scope, {
      title: "改整个 pages",
      writePaths: ["src/pages"],
    });
    const [prefixConflict] = prefix.writeConflicts;
    expect(prefixConflict?.paths).toEqual([
      { mine: "src/pages", theirs: "src/pages/home.tsx" },
    ]);

    const sibling = await service.createTask(scope, {
      title: "改另一个文件",
      writePaths: ["src/pages/about.tsx"],
    });
    const [siblingConflict] = sibling.writeConflicts;
    expect(siblingConflict?.paths).toEqual([
      { mine: "src/pages/about.tsx", theirs: "src/pages" },
    ]);
    expect(
      siblingConflict?.paths.some(
        (pair) => pair.theirs === "src/pages/home.tsx",
      ),
    ).toBe(false);

    const unrelated = await create(service, scope, "改文档", {
      writePaths: ["docs/a.md"],
    });
    expect(unrelated.writePaths).toEqual(["docs/a.md"]);
  });

  it("完成、失败与重新打开状态由认领者或主代理控制", async () => {
    const { service, scope } = setup();
    const task = await create(service, scope, "修复类型错误");
    await service.claimTask(scope, task.id, "agent-a");

    await expect(
      service.updateTask(scope, task.id, "agent-b", { status: "completed" }),
    ).rejects.toBeInstanceOf(AgentTeamError);

    const completed = await service.updateTask(scope, task.id, "agent-a", {
      status: "completed",
      resultSummary: "已修复并运行类型检查",
    });
    expect(completed.task).toMatchObject({
      status: "completed",
      ownerAgentId: "agent-a",
      resultSummary: "已修复并运行类型检查",
    });

    const reopened = await service.updateTask(scope, task.id, "main", {
      status: "pending",
      resultSummary: null,
    });
    expect(reopened.task.status).toBe("pending");
    expect(reopened.task.ownerAgentId).toBeNull();
    expect(reopened.task.resultSummary).toBeNull();

    await expect(
      service.updateTask(scope, task.id, "main", { status: "in_progress" }),
    ).rejects.toMatchObject({ code: "invalid_input" });
  });

  it("旧认领者无法覆写已被重新分配的任务", async () => {
    const repository = createInMemoryAgentTeamRepository();
    const service = createAgentTeamService({ repository });
    const task = await create(service, SCOPE, "并行写入任务");
    await service.claimTask(SCOPE, task.id, "agent-a");
    await service.updateTask(SCOPE, task.id, "main", { status: "pending" });
    await service.claimTask(SCOPE, task.id, "agent-b");

    // 模拟 agent-a 在重新分配前读到旧快照：service 的首次读取看到旧主，
    // 真正写入时 WHERE 仍要求 owner_agent_id 是 agent-a，应命中 0 行。
    let staleOnce = true;
    const raced = {
      ...repository,
      async findTask(scope: AgentTeamScope, taskId: string) {
        const current = await repository.findTask(scope, taskId);
        if (!staleOnce || taskId !== task.id) return current;
        staleOnce = false;
        return (
          current &&
          ({
            ...current,
            status: "in_progress",
            ownerAgentId: "agent-a",
          } as const)
        );
      },
    };
    await expect(
      createAgentTeamService({ repository: raced }).updateTask(
        SCOPE,
        task.id,
        "agent-a",
        { status: "completed" },
      ),
    ).rejects.toMatchObject({ code: "forbidden" });
    expect((await repository.findTask(SCOPE, task.id))?.status).toBe(
      "in_progress",
    );
    expect((await repository.findTask(SCOPE, task.id))?.ownerAgentId).toBe(
      "agent-b",
    );
  });

  it("拒绝空标题、缺失依赖与超量写入路径", async () => {
    const { service, scope } = setup();
    await expect(
      service.createTask(scope, { title: "  " }),
    ).rejects.toMatchObject({ code: "invalid_input" });
    await expect(
      service.createTask(scope, {
        title: "依赖不存在",
        dependsOn: ["00000000-0000-4000-8000-00000000ffff"],
      }),
    ).rejects.toMatchObject({ code: "invalid_input" });
    await expect(
      service.createTask(scope, {
        title: "太多路径",
        writePaths: Array.from(
          { length: 51 },
          (_, index) => `file-${index}.ts`,
        ),
      }),
    ).rejects.toMatchObject({ code: "invalid_input" });
  });
});

describe("agent-teams 消息板", () => {
  it("定向消息只到达目标代理，广播到达整棵任务树", async () => {
    const { service, scope } = setup();
    await service.sendMessage(scope, {
      fromAgentId: "agent-a",
      body: "整体进度：第一阶段完成",
    });
    const direct = await service.sendMessage(scope, {
      fromAgentId: "agent-a",
      toAgentId: "agent-b",
      kind: "request",
      body: "请检查首页布局",
    });
    await service.sendMessage(scope, {
      fromAgentId: "agent-a",
      toAgentId: "agent-c",
      kind: "result",
      body: "素材已上传",
    });

    expect(direct.toAgentId).toBe("agent-b");
    expect(direct.kind).toBe("request");

    const inboxB = await service.readMessages(scope, "agent-b");
    expect(inboxB.map((message) => message.body)).toEqual([
      "整体进度：第一阶段完成",
      "请检查首页布局",
    ]);
    const inboxC = await service.readMessages(scope, "agent-c");
    expect(inboxC.map((message) => message.body)).toEqual([
      "整体进度：第一阶段完成",
      "素材已上传",
    ]);
    const inboxD = await service.readMessages(scope, "agent-d");
    expect(inboxD.map((message) => message.body)).toEqual([
      "整体进度：第一阶段完成",
    ]);
  });

  it("消息板按根任务树隔离，别的板读不到", async () => {
    const { service, scope } = setup();
    await service.sendMessage(scope, {
      fromAgentId: "agent-a",
      body: "本板消息",
    });
    const otherScope: AgentTeamScope = {
      instanceId: scope.instanceId,
      rootTaskId: "00000000-0000-4000-8000-000000000003",
    };
    expect(await service.readMessages(otherScope, "agent-a")).toEqual([]);
    expect(await service.listTasks(otherScope, "agent-a")).toEqual([]);
  });

  it("读取条数上限收敛到 200，负数按 1 处理", async () => {
    const { service, scope } = setup();
    for (let index = 0; index < 5; index += 1)
      await service.sendMessage(scope, {
        fromAgentId: "agent-a",
        body: `消息 ${index}`,
      });
    expect(await service.readMessages(scope, "agent-a", 2)).toHaveLength(2);
    expect(await service.readMessages(scope, "agent-a", -1)).toHaveLength(1);
    expect(await service.readMessages(scope, "agent-a", 1000)).toHaveLength(5);
  });

  it("空正文与空发送代理被拒绝", async () => {
    const { service, scope } = setup();
    await expect(
      service.sendMessage(scope, { fromAgentId: "agent-a", body: "   " }),
    ).rejects.toMatchObject({ code: "invalid_input" });
    await expect(
      service.sendMessage(scope, { fromAgentId: " ", body: "内容" }),
    ).rejects.toMatchObject({ code: "invalid_input" });
  });
});
