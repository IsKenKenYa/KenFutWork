import { describe, expect, it } from "vitest";
import {
  createPersistenceFromRunner,
  type PostgresQueryRunner,
} from "../persistence/providers/postgres.js";
import { createScheduleRepository } from "./repository.js";
import type { ScheduleWriteInput } from "./types.js";

const INSTANCE_ID = "00000000-0000-4000-8000-000000000001";
const SCHEDULE_ID = "55555555-5555-4555-8555-555555555555";
const PROJECT_ID = "00000000-0000-4000-8000-000000000010";

type FakeResult = { rowCount: number | null; rows: unknown[] };

function createRunner(respond: (sql: string, values: unknown[]) => FakeResult) {
  const calls: Array<{ sql: string; values: unknown[] }> = [];
  const run = (text: string, values: unknown[]) => {
    calls.push({ sql: text.replace(/\s+/g, " ").trim(), values: values ?? [] });
    return respond(text, values ?? []);
  };
  const runner: PostgresQueryRunner = {
    async query(text, values) {
      return run(text, values ?? []);
    },
    async acquire() {
      return {
        query: async (text, values) => run(text, values ?? []),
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

const ROW = {
  id: SCHEDULE_ID,
  instance_id: INSTANCE_ID,
  project_id: PROJECT_ID,
  name: "每小时整理",
  prompt: "整理任务列表",
  schedule_kind: "interval",
  interval_ms: "3600000",
  daily_time: null,
  cron_expr: null,
  timezone: "Asia/Shanghai",
  enabled: true,
  next_run_at: new Date("2026-12-02T11:00:00.000Z"),
  last_run_at: null,
  last_status: null,
  last_error: null,
  created_at: new Date("2026-12-02T10:00:00.000Z"),
  updated_at: new Date("2026-12-02T10:00:00.000Z"),
};

const WRITE: ScheduleWriteInput = {
  projectId: PROJECT_ID,
  name: "每小时整理",
  prompt: "整理任务列表",
  scheduleKind: "interval",
  intervalMs: 3_600_000,
  dailyTime: null,
  cronExpr: null,
  timezone: "Asia/Shanghai",
  enabled: true,
  nextRunAt: "2026-12-02T11:00:00.000Z",
};

describe("定时任务 Postgres 仓", () => {
  it("插入与读取映射字段，并绑定实例谓词", async () => {
    const { runner, calls } = createRunner(() => ({
      rowCount: 1,
      rows: [ROW],
    }));
    const repository = createScheduleRepository(
      createPersistenceFromRunner(runner),
    );
    const record = await repository.insert(INSTANCE_ID, WRITE);
    expect(record).toEqual({
      id: SCHEDULE_ID,
      instanceId: INSTANCE_ID,
      projectId: PROJECT_ID,
      name: "每小时整理",
      prompt: "整理任务列表",
      scheduleKind: "interval",
      intervalMs: 3_600_000,
      dailyTime: null,
      cronExpr: null,
      timezone: "Asia/Shanghai",
      enabled: true,
      nextRunAt: "2026-12-02T11:00:00.000Z",
      lastRunAt: null,
      lastStatus: null,
      lastError: null,
      createdAt: "2026-12-02T10:00:00.000Z",
      updatedAt: "2026-12-02T10:00:00.000Z",
    });
    const insert = lastCall(calls);
    expect(insert.sql).toContain("insert into public.scheduled_tasks");
    expect(insert.values).toContain(INSTANCE_ID);
  });

  it("到期认领用 next_run_at 条件更新，未命中返回 null", async () => {
    let attempts = 0;
    const { runner, calls } = createRunner(() => {
      attempts += 1;
      return attempts === 1
        ? {
            rowCount: 1,
            rows: [
              {
                ...ROW,
                next_run_at: new Date("2026-12-02T11:00:00.000Z"),
                last_run_at: new Date("2026-12-02T10:00:00.000Z"),
                last_status: "running",
              },
            ],
          }
        : { rowCount: 0, rows: [] };
    });
    const repository = createScheduleRepository(
      createPersistenceFromRunner(runner),
    );
    const first = await repository.claimDue(
      INSTANCE_ID,
      SCHEDULE_ID,
      "2026-12-02T10:00:00.000Z",
      "2026-12-02T11:00:00.000Z",
    );
    expect(first?.lastStatus).toBe("running");
    const claim = lastCall(calls);
    expect(claim.sql).toContain("next_run_at = $2::timestamptz");
    expect(claim.sql).toContain("and enabled");
    expect(claim.values).toEqual([
      SCHEDULE_ID,
      "2026-12-02T10:00:00.000Z",
      "2026-12-02T11:00:00.000Z",
      INSTANCE_ID,
    ]);

    const second = await repository.claimDue(
      INSTANCE_ID,
      SCHEDULE_ID,
      "2026-12-02T10:00:00.000Z",
      "2026-12-02T11:00:00.000Z",
    );
    expect(second).toBeNull();
  });

  it("执行回执与启停筛选参数正确", async () => {
    const { runner, calls } = createRunner((sql) =>
      sql.includes("count") || sql.includes("select")
        ? { rowCount: 1, rows: [ROW] }
        : { rowCount: 1, rows: [ROW] },
    );
    const repository = createScheduleRepository(
      createPersistenceFromRunner(runner),
    );
    await repository.recordRun(INSTANCE_ID, SCHEDULE_ID, {
      runAt: "2026-12-02T11:00:01.000Z",
      status: "succeeded",
      error: null,
    });
    const record = lastCall(calls);
    expect(record.sql).toContain("last_status = $3");
    expect(record.values).toEqual([
      SCHEDULE_ID,
      "2026-12-02T11:00:01.000Z",
      "succeeded",
      null,
      INSTANCE_ID,
    ]);

    await repository.list(INSTANCE_ID, { enabled: true });
    const list = lastCall(calls);
    expect(list.sql).toContain(
      "($1::boolean is null or enabled = $1::boolean)",
    );
    expect(list.values).toEqual([true, INSTANCE_ID]);
  });

  it("更新在同一事务内锁行后合并，回调基于锁定的当前行计算", async () => {
    const { runner, calls } = createRunner((sql) => {
      if (sql.includes("for update"))
        return { rowCount: 1, rows: [{ ...ROW, next_run_at: null }] };
      if (sql.includes("update public.scheduled_tasks"))
        return {
          rowCount: 1,
          rows: [{ ...ROW, name: "新名称", next_run_at: null }],
        };
      return { rowCount: 0, rows: [] };
    });
    const repository = createScheduleRepository(
      createPersistenceFromRunner(runner),
    );
    let lockedName: string | undefined;
    const updated = await repository.update(
      INSTANCE_ID,
      SCHEDULE_ID,
      (current) => {
        lockedName = current.name;
        return { ...WRITE, name: "新名称", nextRunAt: null };
      },
    );
    expect(lockedName).toBe("每小时整理");
    expect(updated).toMatchObject({ name: "新名称", nextRunAt: null });
    const select = calls.find((call) => call.sql.includes("for update"));
    expect(select?.sql).toContain("from public.scheduled_tasks");
    const update = calls.find((call) =>
      call.sql.includes("update public.scheduled_tasks"),
    );
    expect(update?.values[0]).toBe(SCHEDULE_ID);
    expect(update?.values[2]).toBe("新名称");
  });

  it("回调返回 null 时只返回锁定行，不写回同一值", async () => {
    const { runner, calls } = createRunner((sql) =>
      sql.includes("for update")
        ? { rowCount: 1, rows: [ROW] }
        : { rowCount: 0, rows: [] },
    );
    const repository = createScheduleRepository(
      createPersistenceFromRunner(runner),
    );
    const unchanged = await repository.update(
      INSTANCE_ID,
      SCHEDULE_ID,
      () => null,
    );
    expect(unchanged).toMatchObject({ id: SCHEDULE_ID, enabled: true });
    expect(
      calls.some((call) => call.sql.includes("update public.scheduled_tasks")),
    ).toBe(false);
  });

  it("库里的未知类型或执行状态立即报错", async () => {
    const { runner } = createRunner(() => ({
      rowCount: 1,
      rows: [{ ...ROW, schedule_kind: "weekly" }],
    }));
    const repository = createScheduleRepository(
      createPersistenceFromRunner(runner),
    );
    await expect(repository.find(INSTANCE_ID, SCHEDULE_ID)).rejects.toThrow(
      /定时任务类型/,
    );

    const { runner: badStatusRunner } = createRunner(() => ({
      rowCount: 1,
      rows: [{ ...ROW, last_status: "unknown" }],
    }));
    const badStatusRepository = createScheduleRepository(
      createPersistenceFromRunner(badStatusRunner),
    );
    await expect(
      badStatusRepository.find(INSTANCE_ID, SCHEDULE_ID),
    ).rejects.toThrow(/执行状态/);
  });
});
