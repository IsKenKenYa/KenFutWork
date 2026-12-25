import {
  dailyTimeSchema,
  SCHEDULE_MAX_INTERVAL_MS,
  SCHEDULE_MIN_INTERVAL_MS,
} from "@kenfutwork/shared";
import { z } from "zod";
import { registerScheduleRoutes } from "../../http/schedules.js";
import type {
  PluginDefinition,
  ToolDefinition,
  ToolExecutionContext,
} from "../../kernel/types.js";
import type { LocalActor } from "../local-instance/types.js";
import { createScheduleRepository } from "./repository.js";
import { createCodeUiScheduleRunner } from "./runner.js";
import { createScheduleScheduler } from "./scheduler.js";
import { createScheduleService } from "./service.js";
import { type ScheduleService, toScheduledTask } from "./types.js";

const recurrenceFields = {
  interval_ms: z
    .number()
    .int()
    .min(SCHEDULE_MIN_INTERVAL_MS)
    .max(SCHEDULE_MAX_INTERVAL_MS)
    .optional(),
  daily_time: dailyTimeSchema.optional(),
  cron_expr: z.string().trim().min(1).max(200).optional(),
} as const;

const createSchema = z
  .object({
    name: z.string().trim().min(1).max(120),
    prompt: z.string().trim().min(1).max(20000),
    project_id: z.uuid().optional(),
    schedule_kind: z.enum(["interval", "daily", "cron"]),
    timezone: z.string().trim().min(1).max(64).optional(),
    enabled: z.boolean().optional(),
    ...recurrenceFields,
  })
  .strict();

const listSchema = z.object({ enabled: z.boolean().optional() }).strict();

const toggleSchema = z
  .object({ schedule_id: z.uuid(), enabled: z.boolean() })
  .strict();

const deleteSchema = z.object({ schedule_id: z.uuid() }).strict();

function requireActor(context: ToolExecutionContext): LocalActor {
  const actor = context.actor ?? context.taskWorkContext?.actor;
  if (!actor) throw new Error("定时任务工具缺少可信本机身份。");
  return actor;
}

/**
 * 创建目标项目：有执行作用域时，只允许落在当前 Task 所属项目。
 *
 * 模型参数里的 project_id 不能跨越 Task 的项目边界：项目 A 的代理不能为项目 B
 * 创建定时任务，否则调度器会在用户没有授权的项目里持续发起运行。
 */
function resolveProjectId(
  context: ToolExecutionContext,
  provided: string | undefined,
): string {
  const scope = context.scopeHandle?.describe();
  if (provided) {
    if (scope && provided !== scope.projectId)
      throw new Error("定时任务只能创建在当前任务所属项目中。");
    return provided;
  }
  if (!scope) throw new Error("定时任务工具需要项目执行作用域。");
  return scope.projectId;
}

export function createScheduleTools(
  service: ScheduleService,
): ToolDefinition[] {
  return [
    {
      name: "schedule_create",
      scope: "shared",
      access: "write",
      description:
        "Create a recurring automation that starts a new Code Task in this project and sends the saved prompt. schedule_kind is interval, daily, or cron; supply exactly one matching field (interval_ms, daily_time HH:mm, or a standard 5-field cron_expr). timezone defaults to the host zone. Disabled tasks keep their rule but do not fire.",
      parameters: z.toJSONSchema(createSchema),
      zodSchema: createSchema,
      async execute(raw, context) {
        const input = createSchema.parse(raw);
        const record = await service.create(requireActor(context), {
          projectId: resolveProjectId(context, input.project_id),
          name: input.name,
          prompt: input.prompt,
          scheduleKind: input.schedule_kind,
          ...(input.interval_ms !== undefined
            ? { intervalMs: input.interval_ms }
            : {}),
          ...(input.daily_time !== undefined
            ? { dailyTime: input.daily_time }
            : {}),
          ...(input.cron_expr !== undefined
            ? { cronExpr: input.cron_expr }
            : {}),
          ...(input.timezone !== undefined ? { timezone: input.timezone } : {}),
          ...(input.enabled !== undefined ? { enabled: input.enabled } : {}),
        });
        return toScheduledTask(record);
      },
    },
    {
      name: "schedule_list",
      scope: "shared",
      access: "read",
      description:
        "List automations for the current instance, optionally filtering by enabled state. Each item includes the next run time and the latest run status or error.",
      parameters: z.toJSONSchema(listSchema),
      zodSchema: listSchema,
      async execute(raw, context) {
        const input = listSchema.parse(raw);
        const records = await service.list(requireActor(context), {
          ...(input.enabled === undefined ? {} : { enabled: input.enabled }),
        });
        return records.map(toScheduledTask);
      },
    },
    {
      name: "schedule_toggle",
      scope: "shared",
      access: "write",
      description:
        "Pause or resume a recurring automation. Resuming computes the next run from the current time instead of replaying missed occurrences.",
      parameters: z.toJSONSchema(toggleSchema),
      zodSchema: toggleSchema,
      async execute(raw, context) {
        const input = toggleSchema.parse(raw);
        const record = await service.setEnabled(
          requireActor(context),
          input.schedule_id,
          input.enabled,
        );
        return toScheduledTask(record);
      },
    },
    {
      name: "schedule_delete",
      scope: "shared",
      access: "write",
      description: "Delete a recurring automation permanently.",
      parameters: z.toJSONSchema(deleteSchema),
      zodSchema: deleteSchema,
      async execute(raw, context) {
        const input = deleteSchema.parse(raw);
        await service.remove(requireActor(context), input.schedule_id);
        return { ok: true };
      },
    },
  ];
}

/**
 * schedules 插件：定时任务持久化、周期扫描与触发。
 *
 * 服务、调度器与工具在本插件内装配；不新增 ctx key（当前没有第二个消费者）。
 * 只有 HTTP 进程启用调度（worker profile 不挂本插件）；到了触发时刻，
 * 调度器以实例服务身份创建 Code Task 并提交保存的提示词。
 */
export function createSchedulesPlugin(): PluginDefinition {
  return {
    name: "schedules",
    enabled: (env) => Boolean(env.databaseUrl),
    inject: [
      "persistence",
      "localInstance",
      "projects",
      "codeUi",
      "executionScopes",
      "tools",
      "localAccess",
    ],
    apply(ctx) {
      const persistence = ctx.get("persistence");
      const repository = createScheduleRepository(persistence);
      const service = createScheduleService({
        repository,
        localInstance: ctx.get("localInstance"),
        projects: ctx.get("projects"),
      });
      const scheduler = createScheduleScheduler({
        service,
        repository,
        runner: createCodeUiScheduleRunner({
          codeUi: ctx.get("codeUi"),
          executionScopes: ctx.get("executionScopes"),
          localInstance: ctx.get("localInstance"),
        }),
        localInstance: ctx.get("localInstance"),
        onError: (error) =>
          ctx.app.log.error({ err: error }, "定时任务扫描失败"),
      });
      for (const tool of createScheduleTools(service))
        ctx.effect(() => ctx.get("tools").register(tool));
      ctx.effect(() => () => scheduler.close());
      void registerScheduleRoutes(ctx.app, {
        localAccess: ctx.get("localAccess"),
        service,
        scheduler,
      });
      ctx.app.addHook("onReady", async () => {
        // 调度器首次扫描在后台启动，不阻塞 HTTP 端口监听；shutdown 时 close() 会等待在途扫描收口。
        void scheduler.start().catch((error: unknown) => {
          ctx.app.log.error({ err: error }, "定时任务调度器启动失败");
        });
      });
    },
  };
}
