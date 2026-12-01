import {
  dailyTimeSchema,
  SCHEDULE_MAX_INTERVAL_MS,
  SCHEDULE_MIN_INTERVAL_MS,
} from "@kenfutwork/shared";
import { Cron } from "croner";
import { ScheduleError, type ScheduleRule } from "./types.js";

/** 系统时区作为未显式传 timezone 时的默认值；无法读取时按 UTC。 */
export function defaultTimezone(): string {
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  return zone?.trim() ? zone : "UTC";
}

/** 时区必须是 Intl 能解析的 IANA 名称；非法值立即报错，不静默回退。 */
export function assertTimezone(timezone: string): string {
  const trimmed = timezone.trim();
  if (!trimmed) throw new ScheduleError("invalid_input", "时区不能为空。");
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: trimmed });
  } catch {
    throw new ScheduleError(
      "invalid_input",
      `无法识别时区：${trimmed}。请使用 IANA 时区名称，例如 Asia/Shanghai。`,
    );
  }
  return trimmed;
}

/** 标准 5 段 cron：必须恰好 5 段，且解析后存在未来触发时刻。 */
export function assertCronExpression(expression: string): string {
  const trimmed = expression.trim();
  const fields = trimmed.split(/\s+/u);
  if (fields.length !== 5)
    throw new ScheduleError(
      "invalid_input",
      "cron 表达式必须是 5 段：分 时 日 月 周。",
    );
  try {
    const job = new Cron(trimmed, {
      paused: true,
      mode: "5-part",
    });
    try {
      if (!job.nextRun(new Date())) {
        throw new ScheduleError(
          "invalid_input",
          "cron 表达式没有未来触发时刻，请检查日期或月份。",
        );
      }
    } finally {
      job.stop();
    }
  } catch (error) {
    if (error instanceof ScheduleError) throw error;
    throw new ScheduleError(
      "invalid_input",
      `cron 表达式不合法：${error instanceof Error ? error.message : String(error)}`,
    );
  }
  return trimmed;
}

export function assertDailyTime(value: string): string {
  const parsed = dailyTimeSchema.safeParse(value.trim());
  if (!parsed.success)
    throw new ScheduleError("invalid_input", "每日时刻必须使用 HH:mm。");
  return parsed.data;
}

export function assertIntervalMs(value: number): number {
  if (
    !Number.isInteger(value) ||
    value < SCHEDULE_MIN_INTERVAL_MS ||
    value > SCHEDULE_MAX_INTERVAL_MS
  )
    throw new ScheduleError(
      "invalid_input",
      `固定间隔必须是 ${SCHEDULE_MIN_INTERVAL_MS} 到 ${SCHEDULE_MAX_INTERVAL_MS} 之间的整数毫秒。`,
    );
  return value;
}

/** 每日时刻转成等价的 5 段 cron，交给统一的时间计算实现。 */
export function dailyCronExpression(dailyTime: string): string {
  const parsed = assertDailyTime(dailyTime);
  const hour = Number(parsed.slice(0, 2));
  const minute = Number(parsed.slice(3, 5));
  return `${minute} ${hour} * * *`;
}

function nextCronOccurrence(
  expression: string,
  timezone: string,
  after: Date,
): Date {
  const job = new Cron(expression, {
    paused: true,
    mode: "5-part",
    timezone,
  });
  try {
    const next = job.nextRun(after);
    if (!next || next.getTime() <= after.getTime())
      throw new ScheduleError(
        "invalid_input",
        "时间规则没有未来触发时刻，请检查表达式。",
      );
    return next;
  } catch (error) {
    if (error instanceof ScheduleError) throw error;
    throw new ScheduleError(
      "invalid_input",
      `时间规则无法计算下一次触发：${error instanceof Error ? error.message : String(error)}`,
    );
  } finally {
    job.stop();
  }
}

/**
 * 计算严格晚于 `after` 的下一次触发时刻。
 *
 * 固定间隔从当前时刻顺延（重启或补跑后不会连发多次）；
 * 每日与 cron 交给 Croner 按 IANA 时区计算，夏令时切换由它处理。
 */
export function nextOccurrence(rule: ScheduleRule, after: Date): Date {
  const timezone = assertTimezone(rule.timezone);
  let next: Date;
  if (rule.scheduleKind === "interval") {
    if (rule.intervalMs === null)
      throw new ScheduleError("invalid_input", "固定间隔缺少 intervalMs。");
    const intervalMs = assertIntervalMs(rule.intervalMs);
    next = new Date(after.getTime() + intervalMs);
  } else if (rule.scheduleKind === "daily") {
    if (rule.dailyTime === null)
      throw new ScheduleError("invalid_input", "每日任务缺少 dailyTime。");
    const dailyTime = assertDailyTime(rule.dailyTime);
    next = nextCronOccurrence(dailyCronExpression(dailyTime), timezone, after);
  } else {
    if (rule.cronExpr === null)
      throw new ScheduleError("invalid_input", "cron 任务缺少 cronExpr。");
    const expression = assertCronExpression(rule.cronExpr);
    next = nextCronOccurrence(expression, timezone, after);
  }
  if (next.getTime() <= after.getTime())
    throw new ScheduleError(
      "invalid_input",
      "时间规则没有未来触发时刻，请检查表达式。",
    );
  return next;
}

/** 合并后的规则自检：合法性、字段唯一与下一时刻都必须成立。 */
export function assertScheduleRule(rule: ScheduleRule): ScheduleRule {
  const timezone = assertTimezone(rule.timezone);
  if (rule.scheduleKind === "interval") {
    if (
      rule.intervalMs === null ||
      rule.dailyTime !== null ||
      rule.cronExpr !== null
    )
      throw new ScheduleError("invalid_input", "固定间隔只能使用 intervalMs。");
    return {
      scheduleKind: "interval",
      intervalMs: assertIntervalMs(rule.intervalMs),
      dailyTime: null,
      cronExpr: null,
      timezone,
    };
  }
  if (rule.scheduleKind === "daily") {
    if (
      rule.dailyTime === null ||
      rule.intervalMs !== null ||
      rule.cronExpr !== null
    )
      throw new ScheduleError("invalid_input", "每日任务只能使用 dailyTime。");
    return {
      scheduleKind: "daily",
      intervalMs: null,
      dailyTime: assertDailyTime(rule.dailyTime),
      cronExpr: null,
      timezone,
    };
  }
  if (
    rule.cronExpr === null ||
    rule.intervalMs !== null ||
    rule.dailyTime !== null
  )
    throw new ScheduleError("invalid_input", "cron 任务只能使用 cronExpr。");
  return {
    scheduleKind: "cron",
    intervalMs: null,
    dailyTime: null,
    cronExpr: assertCronExpression(rule.cronExpr),
    timezone,
  };
}
