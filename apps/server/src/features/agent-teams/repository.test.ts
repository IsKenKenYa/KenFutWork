import { describe, expect, it } from "vitest";
import {
  createPersistenceFromRunner,
  type PostgresQueryRunner,
} from "../persistence/providers/postgres.js";
import { createAgentTeamRepository } from "./repository.js";
import type { AgentTeamScope } from "./types.js";

const SCOPE: AgentTeamScope = {
  instanceId: "00000000-0000-4000-8000-000000000001",
  rootTaskId: "00000000-0000-4000-8000-000000000002",
};

type FakeResult = { rowCount: number | null; rows: unknown[] };

function createRunner(respond: (sql: string, values: unknown[]) => FakeResult) {
  const calls: Array<{ sql: string; values: unknown[] }> = [];
  const runner: PostgresQueryRunner = {
    async query(text, values) {
      calls.push({
        sql: text.replace(/\s+/g, " ").trim(),
        values: values ?? [],
      });
      return respond(text, values ?? []);
    },
    async acquire() {
      return {
        query: async (text, values) => {
          calls.push({
            sql: text.replace(/\s+/g, " ").trim(),
            values: values ?? [],
          });
          return respond(text, values ?? []);
        },
        release: () => {},
      };
    },
    async acquireSession() {
      throw new Error("本夹具不提供真实会话连接。");
    },
    async end() {},
  };
  return { runner, calls };
}

function lastCall(calls: Array<{ sql: string; values: unknown[] }>) {
  const call = calls.at(-1);
  if (!call) throw new Error("缺少 SQL 调用记录。");
  return call;
}

const TASK_ROW = {
  id: "11111111-1111-4111-8111-111111111111",
  title: "整理素材",
  description: "把素材放到 assets",
  status: "pending",
  owner_agent_id: null,
  depends_on: ["22222222-2222-4222-8222-222222222222"],
  write_paths: ["assets/", "src/pages/home.tsx"],
  result_summary: null,
  created_at: new Date("2026-12-02T10:00:00.000Z"),
  updated_at: new Date("2026-12-02T10:00:00.000Z"),
};

describe("agent-teams Postgres 仓", () => {
  it("插入任务绑定实例与根任务，并把 JSONB 路径还原为数组", async () => {
    const { runner, calls } = createRunner(() => ({
      rowCount: 1,
      rows: [TASK_ROW],
    }));
    const repository = createAgentTeamRepository(
      createPersistenceFromRunner(runner),
    );
    const task = await repository.insertTask(SCOPE, {
      title: "整理素材",
      description: "把素材放到 assets",
      dependsOn: ["22222222-2222-4222-8222-222222222222"],
      writePaths: ["assets/", "src/pages/home.tsx"],
    });
    expect(task).toEqual({
      id: TASK_ROW.id,
      title: "整理素材",
      description: "把素材放到 assets",
      status: "pending",
      ownerAgentId: null,
      dependsOn: ["22222222-2222-4222-8222-222222222222"],
      writePaths: ["assets/", "src/pages/home.tsx"],
      resultSummary: null,
      createdAt: "2026-12-02T10:00:00.000Z",
      updatedAt: "2026-12-02T10:00:00.000Z",
    });
    const insert = lastCall(calls);
    expect(insert.sql).toContain("insert into public.agent_team_tasks");
    expect(insert.sql).toContain(
      "values ($6, $1, $2, $3, $4::jsonb, $5::jsonb)",
    );
    expect(insert.values[0]).toBe(SCOPE.rootTaskId);
    expect(insert.values[3]).toBe(
      JSON.stringify(["22222222-2222-4222-8222-222222222222"]),
    );
    expect(insert.values[4]).toBe(
      JSON.stringify(["assets/", "src/pages/home.tsx"]),
    );
  });

  it("认领是条件更新：只允许无主且未完成的任务", async () => {
    const { runner, calls } = createRunner(() => ({
      rowCount: 1,
      rows: [{ ...TASK_ROW, status: "in_progress", owner_agent_id: "agent-a" }],
    }));
    const repository = createAgentTeamRepository(
      createPersistenceFromRunner(runner),
    );
    const claimed = await repository.claimTask(SCOPE, TASK_ROW.id, "agent-a");
    expect(claimed?.ownerAgentId).toBe("agent-a");
    const claim = lastCall(calls);
    expect(claim.sql).toContain("status in ('pending', 'blocked')");
    expect(claim.sql).toContain("owner_agent_id is null");
    expect(claim.sql).toContain("instance_id = $4");
    expect(claim.values).toContain(SCOPE.rootTaskId);
    expect(claim.values).toContain("agent-a");
  });

  it("并发认领时条件更新没有命中就返回 null，不覆盖已有认领者", async () => {
    let updateCalls = 0;
    const { runner } = createRunner(() => {
      updateCalls += 1;
      return updateCalls === 1
        ? {
            rowCount: 1,
            rows: [
              { ...TASK_ROW, status: "in_progress", owner_agent_id: "agent-a" },
            ],
          }
        : { rowCount: 0, rows: [] };
    });
    const repository = createAgentTeamRepository(
      createPersistenceFromRunner(runner),
    );
    const first = await repository.claimTask(SCOPE, TASK_ROW.id, "agent-a");
    const second = await repository.claimTask(SCOPE, TASK_ROW.id, "agent-b");
    expect(first?.ownerAgentId).toBe("agent-a");
    expect(second).toBeNull();
  });

  it("消息板只返回发给指定代理或广播的记录，并按时间正序", async () => {
    const { runner, calls } = createRunner(() => ({
      rowCount: 2,
      rows: [
        {
          id: "33333333-3333-4333-8333-333333333333",
          from_agent_id: "agent-b",
          to_agent_id: "agent-a",
          kind: "note",
          body: "新消息",
          created_at: new Date("2026-12-02T10:01:00.000Z"),
        },
        {
          id: "44444444-4444-4444-8444-444444444444",
          from_agent_id: "agent-c",
          to_agent_id: null,
          kind: "note",
          body: "旧广播",
          created_at: new Date("2026-12-02T10:00:00.000Z"),
        },
      ],
    }));
    const repository = createAgentTeamRepository(
      createPersistenceFromRunner(runner),
    );
    const messages = await repository.listInbox(SCOPE, "agent-a", 10);
    expect(messages.map((message) => message.body)).toEqual([
      "旧广播",
      "新消息",
    ]);
    const list = lastCall(calls);
    expect(list.sql).toContain("to_agent_id is null or to_agent_id = $2");
    expect(list.values).toContain("agent-a");
    expect(list.values).toContain(10);
  });

  it("更新任务时显式 null 可以清空结果摘要", async () => {
    const { runner, calls } = createRunner(() => ({
      rowCount: 1,
      rows: [{ ...TASK_ROW, result_summary: null }],
    }));
    const repository = createAgentTeamRepository(
      createPersistenceFromRunner(runner),
    );
    await repository.updateTask(SCOPE, TASK_ROW.id, { resultSummary: null });
    const update = lastCall(calls);
    expect(update.sql).toContain("case when $5::boolean then $4");
    expect(update.values[4]).toBe(true);
    expect(update.values[3]).toBeNull();
    expect(update.values[8]).toBeNull();
  });

  it("非主代理更新的 WHERE 校验认领者仍是调用方", async () => {
    const { runner, calls } = createRunner(() => ({
      rowCount: 0,
      rows: [],
    }));
    const repository = createAgentTeamRepository(
      createPersistenceFromRunner(runner),
    );
    const updated = await repository.updateTask(
      SCOPE,
      TASK_ROW.id,
      { status: "completed" },
      { ownerAgentId: "agent-a" },
    );
    expect(updated).toBeNull();
    const update = lastCall(calls);
    expect(update.sql).toContain("($9::text is null or owner_agent_id = $9)");
    expect(update.values[8]).toBe("agent-a");
  });
});
