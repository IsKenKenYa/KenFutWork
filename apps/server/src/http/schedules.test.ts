import Fastify from "fastify";
import { describe, expect, it } from "vitest";
import type { LocalActor } from "../features/local-instance/types.js";
import type { ScheduleScheduler } from "../features/schedules/scheduler.js";
import {
  type ScheduledTaskRecord,
  type ScheduleService,
  toScheduledTask,
} from "../features/schedules/types.js";
import { registerScheduleRoutes } from "./schedules.js";

const ACTOR: LocalActor = {
  instanceId: "00000000-0000-4000-8000-000000000001",
  accessClientId: "client-1",
};
const PROJECT_ID = "00000000-0000-4000-8000-000000000010";
const SCHEDULE_ID = "55555555-5555-4555-8555-555555555555";

const RECORD: ScheduledTaskRecord = {
  id: SCHEDULE_ID,
  instanceId: ACTOR.instanceId,
  projectId: PROJECT_ID,
  name: "每小时整理",
  prompt: "整理任务列表",
  scheduleKind: "interval",
  intervalMs: 3_600_000,
  dailyTime: null,
  cronExpr: null,
  timezone: "UTC",
  enabled: true,
  nextRunAt: "2026-12-02T11:00:00.000Z",
  lastRunAt: null,
  lastStatus: null,
  lastError: null,
  createdAt: "2026-12-02T10:00:00.000Z",
  updatedAt: "2026-12-02T10:00:00.000Z",
};

async function build(options: { authenticated?: boolean } = {}) {
  const app = Fastify({ logger: false });
  const records: ScheduledTaskRecord[] = [{ ...RECORD }];
  const service: ScheduleService = {
    async create(_actor, input) {
      const record = {
        ...RECORD,
        name: input.name,
        prompt: input.prompt,
        projectId: input.projectId,
        scheduleKind: input.scheduleKind,
        intervalMs: input.intervalMs ?? null,
        dailyTime: input.dailyTime ?? null,
        cronExpr: input.cronExpr ?? null,
        ...(input.timezone ? { timezone: input.timezone } : {}),
      };
      records.push(record);
      return record;
    },
    async list(_actor, filters = {}) {
      return records.filter(
        (record) =>
          filters.enabled === undefined || record.enabled === filters.enabled,
      );
    },
    async get(_actor, id) {
      const record = records.find((entry) => entry.id === id);
      if (!record)
        throw Object.assign(new Error("not found"), {
          code: "schedule_not_found",
          statusCode: 404,
        });
      return record;
    },
    async update(_actor, id, input) {
      const record = records.find((entry) => entry.id === id);
      if (!record)
        throw Object.assign(new Error("not found"), {
          code: "schedule_not_found",
          statusCode: 404,
        });
      return { ...record, ...input } as ScheduledTaskRecord;
    },
    async remove(_actor, id) {
      const index = records.findIndex((entry) => entry.id === id);
      if (index < 0)
        throw Object.assign(new Error("not found"), {
          code: "schedule_not_found",
          statusCode: 404,
        });
      records.splice(index, 1);
    },
    async setEnabled(_actor, id, enabled) {
      const record = records.find((entry) => entry.id === id);
      if (!record)
        throw Object.assign(new Error("not found"), {
          code: "schedule_not_found",
          statusCode: 404,
        });
      return { ...record, enabled };
    },
  };
  const scheduler: Pick<ScheduleScheduler, "runNow"> = {
    async runNow() {
      return {
        schedule: toScheduledTask({ ...RECORD, lastStatus: "succeeded" }),
        runId: "run-1",
        sessionId: "session-1",
      };
    },
  };
  await registerScheduleRoutes(app, {
    localAccess: {
      authenticate: async () =>
        options.authenticated === false ? null : ACTOR,
    },
    service,
    scheduler,
  });
  return app;
}

describe("定时任务 HTTP 路由", () => {
  it("未认证返回 401，已认证返回列表与启停筛选", async () => {
    const unauthorized = await build({ authenticated: false });
    const denied = await unauthorized.inject({
      method: "GET",
      url: "/api/schedules",
    });
    expect(denied.statusCode).toBe(401);
    await unauthorized.close();

    const app = await build();
    const response = await app.inject({
      method: "GET",
      url: "/api/schedules?enabled=true",
    });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({
      schedules: [expect.objectContaining({ id: SCHEDULE_ID })],
    });
    await app.close();
  });

  it("创建校验时间配置，成功返回 201", async () => {
    const app = await build();
    const invalid = await app.inject({
      method: "POST",
      url: "/api/schedules",
      payload: {
        projectId: PROJECT_ID,
        name: "无效",
        prompt: "提示词",
        scheduleKind: "daily",
        intervalMs: 60_000,
      },
    });
    expect(invalid.statusCode).toBe(400);
    expect(invalid.json().error.code).toBe("invalid_input");

    const created = await app.inject({
      method: "POST",
      url: "/api/schedules",
      payload: {
        projectId: PROJECT_ID,
        name: "新任务",
        prompt: "提示词",
        scheduleKind: "interval",
        intervalMs: 60_000,
        timezone: "UTC",
      },
    });
    expect(created.statusCode).toBe(201);
    expect(created.json().schedule).toMatchObject({
      name: "新任务",
      scheduleKind: "interval",
      intervalMs: 60_000,
    });
    await app.close();
  });

  it("更新、删除与立即触发；不存在的任务映射为 404", async () => {
    const app = await build();
    const updated = await app.inject({
      method: "PATCH",
      url: `/api/schedules/${SCHEDULE_ID}`,
      payload: { enabled: false },
    });
    expect(updated.statusCode).toBe(200);
    expect(updated.json().schedule.enabled).toBe(false);

    const run = await app.inject({
      method: "POST",
      url: `/api/schedules/${SCHEDULE_ID}/run`,
    });
    expect(run.statusCode).toBe(202);
    expect(run.json()).toMatchObject({
      runId: "run-1",
      sessionId: "session-1",
    });

    const deleted = await app.inject({
      method: "DELETE",
      url: `/api/schedules/${SCHEDULE_ID}`,
    });
    expect(deleted.statusCode).toBe(200);
    expect(deleted.json()).toEqual({ ok: true });

    const missing = await app.inject({
      method: "DELETE",
      url: `/api/schedules/${SCHEDULE_ID}`,
    });
    expect(missing.statusCode).not.toBe(200);
    await app.close();
  });
});
