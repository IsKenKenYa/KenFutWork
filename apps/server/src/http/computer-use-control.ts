import {
  computerUseControlCancelRequestSchema,
  computerUseControlPauseRequestSchema,
  computerUseControlResumeRequestSchema,
  computerUseControlStatusQuerySchema,
} from "@kenfutwork/shared";
import type { FastifyInstance } from "fastify";
import type { createComputerUseService } from "../features/computer-use/service.js";
import type { LocalAccessService } from "../features/local-access/types.js";
import type { LocalInstanceService } from "../features/local-instance/types.js";

type ComputerUseControlService = Pick<
  ReturnType<typeof createComputerUseService>,
  "getControlStatus" | "pauseControl" | "resumeControl" | "cancelControl"
>;

export function registerComputerUseControlRoutes(
  app: FastifyInstance,
  deps: {
    service: ComputerUseControlService;
    localAccess: Pick<LocalAccessService, "authenticate">;
    localInstance: Pick<LocalInstanceService, "resolve">;
    findActiveRun?: (filter: {
      instanceId: string;
      runId?: string | undefined;
      taskId?: string | undefined;
    }) => { runId: string; taskId?: string | undefined } | undefined;
  },
) {
  app.get("/api/computer-use/control/status", async (request, reply) => {
    const actor = await deps.localAccess.authenticate(request);
    if (!actor) {
      return reply.code(401).send({
        error: { code: "unauthenticated", message: "请重新建立本机连接。" },
      });
    }
    const instance = await deps.localInstance.resolve(actor);
    const parsed = computerUseControlStatusQuerySchema.safeParse(request.query);
    if (!parsed.success) {
      return reply.code(400).send({
        error: {
          code: "invalid_request",
          message: "状态查询参数无效。",
        },
      });
    }
    const status = deps.service.getControlStatus({
      instanceId: instance.instanceId,
    });
    if (
      parsed.data.taskId &&
      status.taskId &&
      status.taskId !== parsed.data.taskId
    ) {
      return reply.code(200).send({
        status: "idle",
        runId: null,
        taskId: null,
        pausedReason: null,
        pausedAt: null,
        inFlightAction: false,
        updatedAt: status.updatedAt,
      });
    }
    if (
      parsed.data.runId &&
      status.runId &&
      status.runId !== parsed.data.runId
    ) {
      return reply.code(200).send({
        status: "idle",
        runId: null,
        taskId: null,
        pausedReason: null,
        pausedAt: null,
        inFlightAction: false,
        updatedAt: status.updatedAt,
      });
    }
    return reply.code(200).send(status);
  });

  app.post("/api/computer-use/control/pause", async (request, reply) => {
    const actor = await deps.localAccess.authenticate(request);
    if (!actor) {
      return reply.code(401).send({
        error: { code: "unauthenticated", message: "请重新建立本机连接。" },
      });
    }
    const instance = await deps.localInstance.resolve(actor);
    const parsed = computerUseControlPauseRequestSchema.safeParse(
      request.body ?? {},
    );
    if (!parsed.success) {
      return reply.code(400).send({
        error: {
          code: "invalid_request",
          message: "暂停参数无效。",
        },
      });
    }
    const matched = deps.findActiveRun?.({
      instanceId: instance.instanceId,
      ...(parsed.data.runId ? { runId: parsed.data.runId } : {}),
      ...(parsed.data.taskId ? { taskId: parsed.data.taskId } : {}),
    });
    const result = await deps.service.pauseControl({
      instanceId: instance.instanceId,
      runId: parsed.data.runId,
      taskId: parsed.data.taskId ?? matched?.taskId,
      reason: parsed.data.reason,
      fallbackRunId: matched?.runId,
    });
    if (!result.ok) {
      return reply.code(result.statusCode).send({
        error: { code: result.code, message: result.message },
      });
    }
    return reply.code(200).send(result.state);
  });

  app.post("/api/computer-use/control/resume", async (request, reply) => {
    const actor = await deps.localAccess.authenticate(request);
    if (!actor) {
      return reply.code(401).send({
        error: { code: "unauthenticated", message: "请重新建立本机连接。" },
      });
    }
    const instance = await deps.localInstance.resolve(actor);
    const parsed = computerUseControlResumeRequestSchema.safeParse(
      request.body ?? {},
    );
    if (!parsed.success) {
      return reply.code(400).send({
        error: {
          code: "invalid_request",
          message: "恢复参数无效。",
        },
      });
    }
    const result = await deps.service.resumeControl({
      instanceId: instance.instanceId,
      runId: parsed.data.runId,
      taskId: parsed.data.taskId,
    });
    if (!result.ok) {
      return reply.code(result.statusCode).send({
        error: { code: result.code, message: result.message },
      });
    }
    return reply.code(200).send(result.state);
  });

  app.post("/api/computer-use/control/cancel", async (request, reply) => {
    const actor = await deps.localAccess.authenticate(request);
    if (!actor) {
      return reply.code(401).send({
        error: { code: "unauthenticated", message: "请重新建立本机连接。" },
      });
    }
    const instance = await deps.localInstance.resolve(actor);
    const parsed = computerUseControlCancelRequestSchema.safeParse(
      request.body ?? {},
    );
    if (!parsed.success) {
      return reply.code(400).send({
        error: {
          code: "invalid_request",
          message: "取消参数无效。",
        },
      });
    }
    const matched = deps.findActiveRun?.({
      instanceId: instance.instanceId,
      ...(parsed.data.runId ? { runId: parsed.data.runId } : {}),
      ...(parsed.data.taskId ? { taskId: parsed.data.taskId } : {}),
    });
    const result = await deps.service.cancelControl({
      instanceId: instance.instanceId,
      runId: parsed.data.runId,
      taskId: parsed.data.taskId ?? matched?.taskId,
      reason: parsed.data.reason,
      fallbackRunId: matched?.runId,
    });
    if (!result.ok) {
      return reply.code(result.statusCode).send({
        error: { code: result.code, message: result.message },
      });
    }
    return reply.code(200).send({
      cancelled: result.cancelled,
      state: result.state,
    });
  });
}
