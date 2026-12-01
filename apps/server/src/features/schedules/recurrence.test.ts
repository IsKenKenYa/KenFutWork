import { describe, expect, it } from "vitest";
import {
  assertCronExpression,
  assertScheduleRule,
  assertTimezone,
  defaultTimezone,
  nextOccurrence,
} from "./recurrence.js";
import { ScheduleError } from "./types.js";

const AFTER = new Date("2026-12-02T10:00:00.000Z");

describe("定时规则计算", () => {
  it("固定间隔从基准时刻顺延", () => {
    const next = nextOccurrence(
      {
        scheduleKind: "interval",
        intervalMs: 90 * 60 * 1000,
        dailyTime: null,
        cronExpr: null,
        timezone: "UTC",
      },
      AFTER,
    );
    expect(next.toISOString()).toBe("2026-12-02T11:30:00.000Z");
  });

  it("每日时刻按 UTC 计算下一次", () => {
    const next = nextOccurrence(
      {
        scheduleKind: "daily",
        intervalMs: null,
        dailyTime: "09:30",
        cronExpr: null,
        timezone: "UTC",
      },
      AFTER,
    );
    expect(next.toISOString()).toBe("2026-12-03T09:30:00.000Z");
  });

  it("每日时刻按指定时区换算成 UTC", () => {
    const next = nextOccurrence(
      {
        scheduleKind: "daily",
        intervalMs: null,
        dailyTime: "09:30",
        cronExpr: null,
        timezone: "Asia/Shanghai",
      },
      AFTER,
    );
    expect(next.toISOString()).toBe("2026-12-03T01:30:00.000Z");
  });

  it("5 段 cron 按指定时区计算下一次", () => {
    const next = nextOccurrence(
      {
        scheduleKind: "cron",
        intervalMs: null,
        dailyTime: null,
        cronExpr: "0 9 * * 1-5",
        timezone: "Asia/Shanghai",
      },
      new Date("2026-12-02T02:00:00.000Z"),
    );
    expect(next.toISOString()).toBe("2026-12-03T01:00:00.000Z");
  });

  it("非法 cron 表达式与非法时区立即报错", () => {
    expect(() => assertCronExpression("0 9 * *")).toThrow(ScheduleError);
    expect(() => assertCronExpression("0 0 9 * * *")).toThrow(ScheduleError);
    expect(() => assertCronExpression("0 25 9 * *")).toThrow(ScheduleError);
    expect(() => assertTimezone("Mars/Olympus")).toThrow(ScheduleError);
    expect(defaultTimezone().length).toBeGreaterThan(0);
  });

  it("合并规则拒绝与类型不匹配的字段", () => {
    expect(() =>
      assertScheduleRule({
        scheduleKind: "interval",
        intervalMs: 60_000,
        dailyTime: "09:30",
        cronExpr: null,
        timezone: "UTC",
      }),
    ).toThrow(ScheduleError);
    expect(() =>
      assertScheduleRule({
        scheduleKind: "daily",
        intervalMs: null,
        dailyTime: "9:5",
        cronExpr: null,
        timezone: "UTC",
      }),
    ).toThrow(ScheduleError);
    expect(() =>
      assertScheduleRule({
        scheduleKind: "interval",
        intervalMs: 500,
        dailyTime: null,
        cronExpr: null,
        timezone: "UTC",
      }),
    ).toThrow(ScheduleError);
  });

  it("固定间隔下限为 1 分钟", () => {
    expect(() =>
      assertScheduleRule({
        scheduleKind: "interval",
        intervalMs: 30_000,
        dailyTime: null,
        cronExpr: null,
        timezone: "UTC",
      }),
    ).toThrow(ScheduleError);
    expect(
      assertScheduleRule({
        scheduleKind: "interval",
        intervalMs: 60_000,
        dailyTime: null,
        cronExpr: null,
        timezone: "UTC",
      }),
    ).toEqual({
      scheduleKind: "interval",
      intervalMs: 60_000,
      dailyTime: null,
      cronExpr: null,
      timezone: "UTC",
    });
  });

  it("规则合法时清理非当前类型的字段", () => {
    expect(
      assertScheduleRule({
        scheduleKind: "cron",
        intervalMs: null,
        dailyTime: null,
        cronExpr: "  0 9 * * * ",
        timezone: "Asia/Shanghai",
      }),
    ).toEqual({
      scheduleKind: "cron",
      intervalMs: null,
      dailyTime: null,
      cronExpr: "0 9 * * *",
      timezone: "Asia/Shanghai",
    });
  });
});
