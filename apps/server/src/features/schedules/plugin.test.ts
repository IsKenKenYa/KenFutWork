import { realpath } from "node:fs/promises";
import type { ScheduledTask } from "@kenfutwork/shared";
import Fastify from "fastify";
import { describe, expect, it } from "vitest";
import { createRuntimeTestInstance } from "../../agent/runtime-test-fixtures.js";
import type { ServerEnv } from "../../config/env.js";
import { composePlugins } from "../../kernel/compose.js";
import { createExecutionScopes } from "../execution/scope-service.js";
import type { LocalInstanceService } from "../local-instance/types.js";
import { createPersistenceFromRunner } from "../persistence/providers/postgres.js";
import type { ProjectService } from "../projects/project-service.js";
import { createInMemoryScheduleRepository } from "./memory-repository.js";
import { createSchedulesPlugin, createScheduleTools } from "./plugin.js";
import { createScheduleService } from "./service.js";

const ENV: ServerEnv = {
  agentBackendMode: "state",
  agentModel: "test-model",
  databaseUrl: "postgres://fake/test",
  port: 0,
  version: "test",
  webOrigin: "http://localhost:3000",
};

const emptyRunner = {
  async query() {
    return { rowCount: 0, rows: [] as unknown[] };
  },
  async acquire() {
    return {
      query: async () => ({ rowCount: 0, rows: [] as unknown[] }),
      release: () => {},
    };
  },
  async acquireSession(): Promise<never> {
    throw new Error("not available");
  },
  async end() {},
};

describe("schedules 插件装配", () => {
  it("注册四个工具与本机路由，调度器随内核关闭", async () => {
    const app = Fastify({ logger: false });
    const kernel = composePlugins(ENV, [createSchedulesPlugin()], {
      app,
      overrides: {
        persistence: createPersistenceFromRunner(emptyRunner),
        localInstance: {
          serviceActor: async () => ({
            instanceId: "00000000-0000-4000-8000-000000000001",
            accessClientId: null,
          }),
        } as never,
        projects: { getProject: async () => ({}) } as never,
        codeUi: {
          createSession: async () => ({ status: "accepted" }),
          admitExternalRun: async () => ({ publish: async () => {} }),
        } as never,
        executionScopes: { openTask: async () => ({}) } as never,
        localAccess: { authenticate: async () => null } as never,
      },
    });
    expect(
      kernel
        .get("tools")
        .list()
        .map((tool) => tool.name),
    ).toEqual([
      "schedule_create",
      "schedule_list",
      "schedule_toggle",
      "schedule_delete",
    ]);

    const response = await app.inject({ method: "GET", url: "/api/schedules" });
    expect(response.statusCode).toBe(401);
    await kernel.dispose();
    await app.close();
  });
});

async function toolHarness() {
  const scope = {
    instanceId: "00000000-0000-4000-8000-000000000001",
    projectId: "00000000-0000-4000-8000-000000000010",
    taskId: "00000000-0000-4000-8000-000000000011",
    generation: 1,
    rootDirectory: await realpath(process.cwd()),
    additionalDirectories: [],
    sandboxMode: "workspace-write" as const,
  };
  const actor = { instanceId: scope.instanceId, accessClientId: null };
  const repository = createInMemoryScheduleRepository();
  const service = createScheduleService({
    repository,
    localInstance: {
      resolve: async () => ({ instanceId: scope.instanceId }),
    } as unknown as Pick<LocalInstanceService, "resolve">,
    projects: {
      getProject: async (_actor, projectId) =>
        ({ id: projectId, kind: "code", enabled_modes: ["code"] }) as never,
    } as Pick<ProjectService, "getProject">,
  });
  const tools = new Map(
    createScheduleTools(service).map((tool) => [tool.name, tool]),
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
  const handle = await scopes.openTask(actor, scope.taskId);

  async function call(name: string, args: Record<string, unknown>) {
    const tool = tools.get(name);
    if (!tool) throw new Error(`未注册工具：${name}`);
    return await tool.execute(args, { actor, scopeHandle: handle });
  }

  return { call, repository, scope };
}

describe("定时任务工具的项目边界", () => {
  const base = {
    name: "每小时巡检",
    prompt: "检查构建结果",
    schedule_kind: "interval" as const,
    interval_ms: 60_000,
    timezone: "UTC",
  };

  it("拒绝为其他项目创建定时任务", async () => {
    const { call, repository } = await toolHarness();
    await expect(
      call("schedule_create", {
        ...base,
        project_id: "00000000-0000-4000-8000-000000000012",
      }),
    ).rejects.toThrow(/当前任务所属项目/);
    expect(
      await repository.list("00000000-0000-4000-8000-000000000001"),
    ).toEqual([]);
  });

  it("省略项目时绑定当前任务所属项目，显式同项目也可创建", async () => {
    const { call, scope } = await toolHarness();
    const implicit = (await call("schedule_create", base)) as ScheduledTask;
    expect(implicit.projectId).toBe(scope.projectId);

    const explicit = (await call("schedule_create", {
      ...base,
      name: "显式项目",
      project_id: scope.projectId,
    })) as ScheduledTask;
    expect(explicit.projectId).toBe(scope.projectId);
  });
});
