import {
  applicationErrorResponseSchema,
  scheduleCreateRequestSchema,
  scheduledTaskDeleteResponseSchema,
  scheduledTaskListQuerySchema,
  scheduledTaskListResponseSchema,
  scheduledTaskResponseSchema,
  scheduledTaskRunResponseSchema,
  scheduleIdParamsSchema,
  scheduleUpdateRequestSchema,
  unauthenticatedErrorResponseSchema,
} from "@kenfutwork/shared";
import type { FastifyInstance, FastifyReply } from "fastify";
import { ZodError } from "zod";
import type { LocalAccessVerifier } from "../features/local-access/types.js";
import type { ScheduleScheduler } from "../features/schedules/scheduler.js";
import {
  ScheduleError,
  type ScheduleService,
  toScheduledTask,
} from "../features/schedules/types.js";

type RouteErrorCode = "invalid_input" | "application_error";

function sendError(
  reply: FastifyReply,
  code: RouteErrorCode,
  message: string,
  status: number,
) {
  return reply
    .code(status)
    .send(applicationErrorResponseSchema.parse({ error: { code, message } }));
}

function sendUnauthorized(reply: FastifyReply) {
  return reply.code(401).send(
    unauthenticatedErrorResponseSchema.parse({
      error: { code: "unauthorized", message: "本机连接凭据缺失或无效。" },
    }),
  );
}

function handleError(error: unknown, reply: FastifyReply) {
  if (error instanceof ScheduleError)
    return sendError(
      reply,
      error.statusCode >= 400 && error.statusCode < 500
        ? "invalid_input"
        : "application_error",
      error.message,
      error.statusCode,
    );
  if (error instanceof ZodError)
    return sendError(
      reply,
      "invalid_input",
      `请求参数不合法：${error.issues.map((issue) => issue.message).join("；")}`,
      400,
    );
  return sendError(reply, "application_error", "定时任务操作失败。", 500);
}

export async function registerScheduleRoutes(
  app: FastifyInstance,
  options: {
    localAccess: LocalAccessVerifier;
    service: ScheduleService;
    scheduler: Pick<ScheduleScheduler, "runNow">;
  },
) {
  app.get("/api/schedules", async (request, reply) => {
    try {
      const actor = await options.localAccess.authenticate(request);
      if (!actor) return sendUnauthorized(reply);
      const query = scheduledTaskListQuerySchema.parse(request.query);
      const filters =
        query.enabled === undefined
          ? {}
          : { enabled: query.enabled === "true" };
      const records = await options.service.list(actor, filters);
      return reply.code(200).send(
        scheduledTaskListResponseSchema.parse({
          schedules: records.map(toScheduledTask),
        }),
      );
    } catch (error) {
      return handleError(error, reply);
    }
  });

  app.post("/api/schedules", async (request, reply) => {
    try {
      const actor = await options.localAccess.authenticate(request);
      if (!actor) return sendUnauthorized(reply);
      const input = scheduleCreateRequestSchema.parse(request.body);
      const record = await options.service.create(actor, {
        projectId: input.projectId,
        name: input.name,
        prompt: input.prompt,
        scheduleKind: input.scheduleKind,
        ...(input.intervalMs === undefined
          ? {}
          : { intervalMs: input.intervalMs }),
        ...(input.dailyTime === undefined
          ? {}
          : { dailyTime: input.dailyTime }),
        ...(input.cronExpr === undefined ? {} : { cronExpr: input.cronExpr }),
        ...(input.timezone === undefined ? {} : { timezone: input.timezone }),
        ...(input.enabled === undefined ? {} : { enabled: input.enabled }),
      });
      return reply.code(201).send(
        scheduledTaskResponseSchema.parse({
          schedule: toScheduledTask(record),
        }),
      );
    } catch (error) {
      return handleError(error, reply);
    }
  });

  app.patch("/api/schedules/:id", async (request, reply) => {
    try {
      const actor = await options.localAccess.authenticate(request);
      if (!actor) return sendUnauthorized(reply);
      const params = scheduleIdParamsSchema.parse(request.params);
      const input = scheduleUpdateRequestSchema.parse(request.body);
      const record = await options.service.update(actor, params.id, {
        ...(input.projectId === undefined
          ? {}
          : { projectId: input.projectId }),
        ...(input.name === undefined ? {} : { name: input.name }),
        ...(input.prompt === undefined ? {} : { prompt: input.prompt }),
        ...(input.scheduleKind === undefined
          ? {}
          : { scheduleKind: input.scheduleKind }),
        ...(input.intervalMs === undefined
          ? {}
          : { intervalMs: input.intervalMs }),
        ...(input.dailyTime === undefined
          ? {}
          : { dailyTime: input.dailyTime }),
        ...(input.cronExpr === undefined ? {} : { cronExpr: input.cronExpr }),
        ...(input.timezone === undefined ? {} : { timezone: input.timezone }),
        ...(input.enabled === undefined ? {} : { enabled: input.enabled }),
      });
      return reply.code(200).send(
        scheduledTaskResponseSchema.parse({
          schedule: toScheduledTask(record),
        }),
      );
    } catch (error) {
      return handleError(error, reply);
    }
  });

  app.delete("/api/schedules/:id", async (request, reply) => {
    try {
      const actor = await options.localAccess.authenticate(request);
      if (!actor) return sendUnauthorized(reply);
      const params = scheduleIdParamsSchema.parse(request.params);
      await options.service.remove(actor, params.id);
      return reply
        .code(200)
        .send(scheduledTaskDeleteResponseSchema.parse({ ok: true }));
    } catch (error) {
      return handleError(error, reply);
    }
  });

  app.post("/api/schedules/:id/run", async (request, reply) => {
    try {
      const actor = await options.localAccess.authenticate(request);
      if (!actor) return sendUnauthorized(reply);
      const params = scheduleIdParamsSchema.parse(request.params);
      const result = await options.scheduler.runNow(actor, params.id);
      return reply.code(202).send(scheduledTaskRunResponseSchema.parse(result));
    } catch (error) {
      return handleError(error, reply);
    }
  });
}
