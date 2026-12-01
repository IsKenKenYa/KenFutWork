import { describe, expect, it } from "vitest";
import {
  scheduleCreateRequestSchema,
  scheduledTaskListQuerySchema,
  scheduledTaskSchema,
  scheduleUpdateRequestSchema,
} from "./schedule-contracts.js";

const PROJECT_ID = "00000000-0000-4000-8000-000000000010";

describe("定时任务契约", () => {
  it("创建固定间隔与每日任务：只允许对应的一种时间配置", () => {
    expect(
      scheduleCreateRequestSchema.parse({
        projectId: PROJECT_ID,
        name: "每小时",
        prompt: "整理任务",
        scheduleKind: "interval",
        intervalMs: 60_000,
      }),
    ).toMatchObject({ scheduleKind: "interval", intervalMs: 60_000 });

    expect(
      scheduleCreateRequestSchema.safeParse({
        projectId: PROJECT_ID,
        name: "过快",
        prompt: "整理任务",
        scheduleKind: "interval",
        intervalMs: 30_000,
      }).success,
    ).toBe(false);
    expect(
      scheduleCreateRequestSchema.safeParse({
        projectId: PROJECT_ID,
        name: "刚好一分钟",
        prompt: "整理任务",
        scheduleKind: "interval",
        intervalMs: 60_000,
      }).success,
    ).toBe(true);

    expect(
      scheduleCreateRequestSchema.safeParse({
        projectId: PROJECT_ID,
        name: "每日",
        prompt: "整理任务",
        scheduleKind: "daily",
        dailyTime: "09:30",
      }).success,
    ).toBe(true);

    expect(
      scheduleCreateRequestSchema.safeParse({
        projectId: PROJECT_ID,
        name: "混用",
        prompt: "整理任务",
        scheduleKind: "daily",
        intervalMs: 60_000,
      }).success,
    ).toBe(false);
    expect(
      scheduleCreateRequestSchema.safeParse({
        projectId: PROJECT_ID,
        name: "缺字段",
        prompt: "整理任务",
        scheduleKind: "cron",
      }).success,
    ).toBe(false);
  });

  it("部分更新在未指定类型时拒绝两种时间配置同时出现", () => {
    expect(
      scheduleUpdateRequestSchema.safeParse({ enabled: false }).success,
    ).toBe(true);
    expect(
      scheduleUpdateRequestSchema.safeParse({
        dailyTime: "09:30",
        cronExpr: "0 9 * * *",
      }).success,
    ).toBe(false);
    expect(
      scheduleUpdateRequestSchema.safeParse({
        scheduleKind: "cron",
        cronExpr: "0 9 * * *",
      }).success,
    ).toBe(true);
  });

  it("查询与视图字段使用 HH:mm、ISO 时间与可空状态", () => {
    expect(scheduledTaskListQuerySchema.parse({ enabled: "true" })).toEqual({
      enabled: "true",
    });
    expect(
      scheduledTaskSchema.parse({
        id: "55555555-5555-4555-8555-555555555555",
        projectId: PROJECT_ID,
        name: "每小时",
        prompt: "整理任务",
        scheduleKind: "interval",
        intervalMs: 60_000,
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
      }),
    ).toMatchObject({ enabled: true, intervalMs: 60_000 });
  });
});
