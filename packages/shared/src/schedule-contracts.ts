import { z } from "zod";

import { timestampSchema } from "./contracts.js";

/**
 * 固定间隔的下限：1 分钟。
 *
 * 调度器每 30 秒扫描一次到期任务，比扫描周期更短的间隔没有实际意义，
 * 只会每个扫描周期都触发一次；更短的需求改用每日或 cron 表达。
 */
export const SCHEDULE_MIN_INTERVAL_MS = 60_000;

/** 固定间隔的上限：30 天；更长周期用每日或 cron 表达。 */
export const SCHEDULE_MAX_INTERVAL_MS = 2_592_000_000;

export const scheduleKindSchema = z.enum(["interval", "daily", "cron"]);
export type ScheduleKind = z.infer<typeof scheduleKindSchema>;

export const scheduleRunStatusSchema = z.enum([
  "running",
  "succeeded",
  "failed",
]);
export type ScheduleRunStatus = z.infer<typeof scheduleRunStatusSchema>;

export const dailyTimeSchema = z
  .string()
  .regex(/^([01][0-9]|2[0-3]):[0-5][0-9]$/u, "每日时刻使用 HH:mm");

export const scheduleTimezoneSchema = z.string().trim().min(1).max(64);

const recurrenceFieldsSchema = {
  intervalMs: z
    .number()
    .int()
    .min(SCHEDULE_MIN_INTERVAL_MS)
    .max(SCHEDULE_MAX_INTERVAL_MS)
    .nullable()
    .optional(),
  dailyTime: dailyTimeSchema.nullable().optional(),
  cronExpr: z.string().trim().min(1).max(200).nullable().optional(),
} as const;

/** 创建：scheduleKind 必填，且只允许对应的一种时间配置。 */
export const scheduleCreateRequestSchema = z
  .object({
    projectId: z.uuid(),
    name: z.string().trim().min(1).max(120),
    prompt: z.string().trim().min(1).max(20000),
    scheduleKind: scheduleKindSchema,
    timezone: scheduleTimezoneSchema.optional(),
    enabled: z.boolean().optional(),
    ...recurrenceFieldsSchema,
  })
  .strict()
  .superRefine(validateRecurrenceShape);

/** 部分更新：未提供 scheduleKind 时只能改一种时间配置，服务端按合并后的值复核。 */
export const scheduleUpdateRequestSchema = z
  .object({
    projectId: z.uuid().optional(),
    name: z.string().trim().min(1).max(120).optional(),
    prompt: z.string().trim().min(1).max(20000).optional(),
    scheduleKind: scheduleKindSchema.optional(),
    timezone: scheduleTimezoneSchema.optional(),
    enabled: z.boolean().optional(),
    ...recurrenceFieldsSchema,
  })
  .strict()
  .superRefine((value, ctx) => {
    if (value.scheduleKind) {
      validateRecurrenceShape(value, ctx);
      return;
    }
    const provided = [
      value.intervalMs !== undefined && value.intervalMs !== null,
      value.dailyTime !== undefined && value.dailyTime !== null,
      value.cronExpr !== undefined && value.cronExpr !== null,
    ].filter(Boolean).length;
    if (provided > 1)
      ctx.addIssue({
        code: "custom",
        message: "未指定 scheduleKind 时只能提交一种时间配置",
        path: ["scheduleKind"],
      });
  });

function validateRecurrenceShape(
  value: {
    scheduleKind?: ScheduleKind | undefined;
    intervalMs?: number | null | undefined;
    dailyTime?: string | null | undefined;
    cronExpr?: string | null | undefined;
  },
  ctx: z.RefinementCtx,
) {
  const kind = value.scheduleKind;
  if (!kind) return;
  const present = {
    interval: value.intervalMs !== undefined && value.intervalMs !== null,
    daily: value.dailyTime !== undefined && value.dailyTime !== null,
    cron: value.cronExpr !== undefined && value.cronExpr !== null,
  };
  const expected =
    kind === "interval" ? "interval" : kind === "daily" ? "daily" : "cron";
  if (!present[expected])
    ctx.addIssue({
      code: "custom",
      message:
        kind === "interval"
          ? "固定间隔需要 intervalMs"
          : kind === "daily"
            ? "每日任务需要 dailyTime"
            : "cron 任务需要 cronExpr",
      path: [
        kind === "interval"
          ? "intervalMs"
          : kind === "daily"
            ? "dailyTime"
            : "cronExpr",
      ],
    });
  for (const [kind, isPresent] of Object.entries(present)) {
    if (kind !== expected && isPresent)
      ctx.addIssue({
        code: "custom",
        message: "时间配置与 scheduleKind 不一致",
        path: [
          kind === "interval"
            ? "intervalMs"
            : kind === "daily"
              ? "dailyTime"
              : "cronExpr",
        ],
      });
  }
}

/** 列表与详情统一返回视图；时间字段为 ISO 字符串，未触发过时为 null。 */
export const scheduledTaskSchema = z
  .object({
    id: z.uuid(),
    projectId: z.uuid(),
    name: z.string(),
    prompt: z.string(),
    scheduleKind: scheduleKindSchema,
    intervalMs: z.number().int().positive().nullable(),
    dailyTime: z.string().nullable(),
    cronExpr: z.string().nullable(),
    timezone: z.string(),
    enabled: z.boolean(),
    nextRunAt: timestampSchema.nullable(),
    lastRunAt: timestampSchema.nullable(),
    lastStatus: scheduleRunStatusSchema.nullable(),
    lastError: z.string().nullable(),
    createdAt: timestampSchema,
    updatedAt: timestampSchema,
  })
  .strict();

export type ScheduledTask = z.infer<typeof scheduledTaskSchema>;

export const scheduledTaskListResponseSchema = z.object({
  schedules: z.array(scheduledTaskSchema),
});

export const scheduledTaskResponseSchema = z.object({
  schedule: scheduledTaskSchema,
});

export const scheduledTaskRunResponseSchema = z.object({
  schedule: scheduledTaskSchema,
  runId: z.string().min(1),
  sessionId: z.string().min(1),
});

export const scheduledTaskDeleteResponseSchema = z.object({
  ok: z.literal(true),
});

export const scheduleIdParamsSchema = z.object({ id: z.uuid() });

export const scheduledTaskListQuerySchema = z.object({
  enabled: z.enum(["true", "false"]).optional(),
});

export type ScheduleCreateRequest = z.infer<typeof scheduleCreateRequestSchema>;
export type ScheduleUpdateRequest = z.infer<typeof scheduleUpdateRequestSchema>;
