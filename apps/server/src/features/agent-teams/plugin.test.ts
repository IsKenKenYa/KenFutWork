import { realpath } from "node:fs/promises";
import Fastify from "fastify";
import { describe, expect, it } from "vitest";
import { createRuntimeTestInstance } from "../../agent/runtime-test-fixtures.js";
import type { ServerEnv } from "../../config/env.js";
import { composePlugins } from "../../kernel/compose.js";
import type { ExecutionScopeHandle } from "../execution/scope-service.js";
import { createExecutionScopes } from "../execution/scope-service.js";
import { createPersistenceFromRunner } from "../persistence/providers/postgres.js";
import { createInMemoryAgentTeamRepository } from "./memory-repository.js";
import { createAgentTeamsPlugin, createTeamTools } from "./plugin.js";
import { createAgentTeamService } from "./service.js";
import type {
  AgentTeamClaimResult,
  AgentTeamCreateResult,
  AgentTeamMessage,
  AgentTeamTaskView,
  AgentTeamUpdateResult,
} from "./types.js";

const ENV: ServerEnv = {
  agentBackendMode: "state",
  agentModel: "test-model",
  port: 0,
  version: "test",
  webOrigin: "http://localhost:3000",
};

describe("agent-teams 插件装配", () => {
  it("注册六个共享工具，卸载时注销", async () => {
    const app = Fastify({ logger: false });
    const persistence = createPersistenceFromRunner({
      async query() {
        return { rowCount: 0, rows: [] };
      },
      async acquire() {
        return {
          query: async () => ({ rowCount: 0, rows: [] }),
          release: () => {},
        };
      },
      async acquireSession() {
        throw new Error("not available");
      },
      async end() {},
    });
    const kernel = composePlugins(ENV, [createAgentTeamsPlugin()], {
      app,
      overrides: { persistence },
    });
    const tools = kernel
      .get("tools")
      .list()
      .map((tool) => `${tool.name}:${tool.scope}:${tool.access}`);
    expect(tools).toEqual([
      "team_task_create:shared:write",
      "team_task_claim:shared:write",
      "team_task_update:shared:write",
      "team_task_list:shared:read",
      "team_message_send:shared:write",
      "team_message_read:shared:read",
    ]);
    await kernel.dispose();
    await app.close();
  });
});

async function boardTools() {
  const scope = {
    instanceId: "00000000-0000-4000-8000-000000000001",
    projectId: "00000000-0000-4000-8000-000000000002",
    taskId: "00000000-0000-4000-8000-000000000003",
    generation: 1,
    rootDirectory: await realpath(process.cwd()),
    additionalDirectories: [],
    sandboxMode: "workspace-write" as const,
  };
  const actor = { instanceId: scope.instanceId, accessClientId: null };
  const repository = createInMemoryAgentTeamRepository();
  const service = createAgentTeamService({ repository });
  const tools = new Map(
    createTeamTools(service).map((tool) => [tool.name, tool]),
  );
  const scopes = createExecutionScopes({
    repository: {
      async load() {
        return {
          preset: "code",
          state: "ready",
          branchGeneration: 1,
          scope,
        } as const;
      },
    },
    localInstance: createRuntimeTestInstance(scope.instanceId),
  });
  const main = await scopes.openTask(actor, scope.taskId);

  async function call<T>(
    name: string,
    args: Record<string, unknown>,
    handle: ExecutionScopeHandle,
  ): Promise<T> {
    const tool = tools.get(name);
    if (!tool) throw new Error(`未注册工具：${name}`);
    return (await tool.execute(args, { scopeHandle: handle })) as T;
  }

  return {
    main,
    call,
    workerA: main.derive("worker", "agent-a"),
    workerB: main.derive("worker", "agent-b"),
  };
}

describe("agent-teams 工具参数映射", () => {
  it("snake_case 参数真实传递：依赖阻断、写入冲突与结果摘要全部生效", async () => {
    const { main, workerA, workerB, call } = await boardTools();

    const prerequisite = await call<AgentTeamCreateResult>(
      "team_task_create",
      { title: "准备接口定义", write_paths: ["src/api"] },
      main,
    );
    expect(prerequisite.task.writePaths).toEqual(["src/api"]);

    const dependent = await call<AgentTeamCreateResult>(
      "team_task_create",
      {
        title: "接入页面",
        depends_on: [prerequisite.task.id],
        write_paths: ["./src/api/index.ts", "src/pages/home.tsx"],
      },
      main,
    );
    expect(dependent.task.dependsOn).toEqual([prerequisite.task.id]);
    expect(dependent.task.writePaths).toEqual([
      "src/api/index.ts",
      "src/pages/home.tsx",
    ]);
    expect(dependent.writeConflicts).toEqual([
      expect.objectContaining({
        taskId: prerequisite.task.id,
        paths: [{ mine: "src/api/index.ts", theirs: "src/api" }],
      }),
    ]);

    const blocked = await call<AgentTeamClaimResult>(
      "team_task_claim",
      { task_id: dependent.task.id },
      workerA,
    );
    expect(blocked.task).toBeNull();
    expect(blocked.blockedBy).toEqual([
      {
        id: prerequisite.task.id,
        title: "准备接口定义",
        status: "pending",
      },
    ]);

    const completed = await call<AgentTeamUpdateResult>(
      "team_task_update",
      {
        task_id: prerequisite.task.id,
        status: "completed",
        result_summary: "接口已合并",
      },
      main,
    );
    expect(completed.task.resultSummary).toBe("接口已合并");

    const claimed = await call<AgentTeamClaimResult>(
      "team_task_claim",
      { task_id: dependent.task.id },
      workerA,
    );
    expect(claimed.task?.status).toBe("in_progress");
    expect(claimed.task?.ownerAgentId).toBe("agent-a");

    const updated = await call<AgentTeamUpdateResult>(
      "team_task_update",
      {
        task_id: dependent.task.id,
        status: "completed",
        result_summary: "页面已接入",
        write_paths: ["src/pages/home.tsx"],
      },
      workerA,
    );
    expect(updated.task).toMatchObject({
      status: "completed",
      resultSummary: "页面已接入",
      writePaths: ["src/pages/home.tsx"],
    });

    await call(
      "team_task_update",
      { task_id: dependent.task.id, status: "pending" },
      main,
    );
    const reassigned = await call<AgentTeamClaimResult>(
      "team_task_claim",
      { task_id: dependent.task.id },
      workerB,
    );
    expect(reassigned.task?.ownerAgentId).toBe("agent-b");
    await expect(
      call(
        "team_task_update",
        { task_id: dependent.task.id, status: "completed" },
        workerA,
      ),
    ).rejects.toMatchObject({ code: "forbidden" });

    const views = await call<AgentTeamTaskView[]>(
      "team_task_list",
      {},
      workerB,
    );
    expect(
      views.find((view) => view.task.id === dependent.task.id),
    ).toMatchObject({ ownedByMe: true, blockedBy: [] });
  });

  it("消息工具映射 to_agent_id 与 kind：定向消息与广播分开到达", async () => {
    const { workerA, workerB, call } = await boardTools();
    await call(
      "team_message_send",
      { to_agent_id: "agent-b", kind: "request", body: "请检查页面" },
      workerA,
    );
    await call("team_message_send", { body: "整体进度已过半" }, workerA);
    await call(
      "team_message_send",
      { to_agent_id: "agent-c", body: "只给 C 的备注" },
      workerA,
    );

    const inbox = await call<AgentTeamMessage[]>(
      "team_message_read",
      { limit: 10 },
      workerB,
    );
    expect(inbox.map((message) => message.body)).toEqual([
      "请检查页面",
      "整体进度已过半",
    ]);
    expect(inbox[0]).toMatchObject({ toAgentId: "agent-b", kind: "request" });
  });
});
