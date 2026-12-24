import {
  applicationErrorResponseSchema,
  databaseAuditListQuerySchema,
  databaseAuditListResponseSchema,
  databaseConnectionCreateRequestSchema,
  databaseConnectionDeleteResponseSchema,
  databaseConnectionListResponseSchema,
  databaseConnectionResponseSchema,
  databaseConnectionTestRequestSchema,
  databaseConnectionTestResponseSchema,
  databaseConnectionUpdateRequestSchema,
  databaseDriverInstallRequestSchema,
  databaseDriverOpenDirRequestSchema,
  databaseDriverOpenDirResponseSchema,
  databaseDriverPickJarResponseSchema,
  databaseDriverRemoveJarRequestSchema,
  databaseDriverStatusResponseSchema,
  databaseDriverUninstallRequestSchema,
  databaseObjectDefinitionQuerySchema,
  databaseObjectDefinitionResponseSchema,
  databaseObjectsQuerySchema,
  databaseObjectsResponseSchema,
  databasePolicyUpdateRequestSchema,
  databaseQueryExecuteRequestSchema,
  databaseQueryExecuteResponseSchema,
  databaseRedisKeyDetailResponseSchema,
  databaseRedisKeyGetQuerySchema,
  databaseRedisKeyMutateRequestSchema,
  databaseRedisKeyMutateResponseSchema,
  databaseRedisScanRequestSchema,
  databaseRedisScanResponseSchema,
  databaseSavedQueryCreateRequestSchema,
  databaseSavedQueryListResponseSchema,
  databaseSavedQuerySchema,
  databaseSchemaOverviewQuerySchema,
  databaseSchemaOverviewResponseSchema,
  databaseStagedMutationRequestSchema,
  databaseStagedMutationResponseSchema,
  databaseStatusResponseSchema,
  databaseTableDataRequestSchema,
  databaseTableDetailQuerySchema,
  databaseTableDetailResponseSchema,
  unauthenticatedErrorResponseSchema,
} from "@kenfutwork/shared";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { ZodError, z } from "zod";
import {
  type DatabaseService,
  DatabaseServiceError,
} from "../features/database/types.js";
import type { LocalActor } from "../features/local-instance/types.js";

/**
 * 数据库插件 HTTP 路由（DEC-27）：
 * 所有接口严格走 `localAccess.authenticate` + `localInstance.resolve` 核验实例身份，
 * 响应经 `@kenfutwork/shared` 契约校验，永不回显连接密码或 SSH 私钥。
 */

type RouteErrorCode =
  | "invalid_input"
  | "service_unavailable"
  | "application_error";

export interface DatabaseRouteDeps {
  localAccess: {
    authenticate(request: FastifyRequest): Promise<LocalActor | null>;
  };
  localInstance: {
    resolve(actor: LocalActor): Promise<{ id: string } | unknown>;
  };
  database: DatabaseService;
  /** 是否为本机桌面运行时（非桌面形态下拒绝打开宿主目录或弹出系统文件框）。 */
  desktop?: boolean;
}

const idParamSchema = z.object({
  id: z.string().uuid("连接或记录 ID 格式非法"),
});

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
  if (error instanceof DatabaseServiceError) {
    const status =
      error.code === "invalid_input"
        ? 400
        : error.code === "not_found"
          ? 404
          : error.code === "forbidden" || error.code === "approval_required"
            ? 403
            : error.code === "service_unavailable"
              ? 503
              : 500;
    const mappedCode: RouteErrorCode =
      error.code === "invalid_input"
        ? "invalid_input"
        : error.code === "service_unavailable"
          ? "service_unavailable"
          : "application_error";
    return sendError(reply, mappedCode, error.message, status);
  }
  if (error instanceof ZodError) {
    return sendError(
      reply,
      "invalid_input",
      `请求参数不合法：${error.issues.map((i) => i.message).join("；")}`,
      400,
    );
  }
  return sendError(
    reply,
    "application_error",
    error instanceof Error ? error.message : "数据库操作失败。",
    500,
  );
}

async function resolveActorInstance(
  request: FastifyRequest,
  reply: FastifyReply,
  deps: DatabaseRouteDeps,
): Promise<string | null> {
  const actor = await deps.localAccess.authenticate(request);
  if (!actor) {
    sendUnauthorized(reply);
    return null;
  }
  await deps.localInstance.resolve(actor);
  return actor.instanceId;
}

export function registerDatabaseRoutes(
  app: FastifyInstance,
  deps: DatabaseRouteDeps,
): void {
  app.get("/api/database/status", async (request, reply) => {
    try {
      const instanceId = await resolveActorInstance(request, reply, deps);
      if (!instanceId) return;
      const status = await deps.database.status(instanceId);
      return reply.code(200).send(databaseStatusResponseSchema.parse(status));
    } catch (error) {
      return handleError(error, reply);
    }
  });

  app.get("/api/database/connections", async (request, reply) => {
    try {
      const instanceId = await resolveActorInstance(request, reply, deps);
      if (!instanceId) return;
      const connections = await deps.database.listConnections(instanceId);
      return reply
        .code(200)
        .send(databaseConnectionListResponseSchema.parse({ connections }));
    } catch (error) {
      return handleError(error, reply);
    }
  });

  app.post("/api/database/connections", async (request, reply) => {
    try {
      const instanceId = await resolveActorInstance(request, reply, deps);
      if (!instanceId) return;
      const body = databaseConnectionCreateRequestSchema.parse(request.body);
      const connection = await deps.database.createConnection(instanceId, body);
      return reply
        .code(201)
        .send(databaseConnectionResponseSchema.parse({ connection }));
    } catch (error) {
      return handleError(error, reply);
    }
  });

  app.post("/api/database/connections/test", async (request, reply) => {
    try {
      const instanceId = await resolveActorInstance(request, reply, deps);
      if (!instanceId) return;
      const body = databaseConnectionTestRequestSchema.parse(request.body);
      const result = await deps.database.testConnection(instanceId, body);
      return reply
        .code(200)
        .send(databaseConnectionTestResponseSchema.parse(result));
    } catch (error) {
      return handleError(error, reply);
    }
  });

  app.patch("/api/database/connections/:id", async (request, reply) => {
    try {
      const instanceId = await resolveActorInstance(request, reply, deps);
      if (!instanceId) return;
      const { id } = idParamSchema.parse(request.params);
      const body = databaseConnectionUpdateRequestSchema.parse(request.body);
      const connection = await deps.database.updateConnection(
        instanceId,
        id,
        body,
      );
      return reply
        .code(200)
        .send(databaseConnectionResponseSchema.parse({ connection }));
    } catch (error) {
      return handleError(error, reply);
    }
  });

  app.delete("/api/database/connections/:id", async (request, reply) => {
    try {
      const instanceId = await resolveActorInstance(request, reply, deps);
      if (!instanceId) return;
      const { id } = idParamSchema.parse(request.params);
      const result = await deps.database.deleteConnection(instanceId, id);
      return reply
        .code(200)
        .send(databaseConnectionDeleteResponseSchema.parse(result));
    } catch (error) {
      return handleError(error, reply);
    }
  });

  app.put("/api/database/connections/:id/policy", async (request, reply) => {
    try {
      const instanceId = await resolveActorInstance(request, reply, deps);
      if (!instanceId) return;
      const { id } = idParamSchema.parse(request.params);
      const body = databasePolicyUpdateRequestSchema.parse(request.body);
      const connection = await deps.database.updateConnectionPolicy(
        instanceId,
        id,
        body,
      );
      return reply
        .code(200)
        .send(databaseConnectionResponseSchema.parse({ connection }));
    } catch (error) {
      return handleError(error, reply);
    }
  });

  app.get("/api/database/connections/:id/schema", async (request, reply) => {
    try {
      const instanceId = await resolveActorInstance(request, reply, deps);
      if (!instanceId) return;
      const { id } = idParamSchema.parse(request.params);
      const query = databaseSchemaOverviewQuerySchema.parse(request.query);
      const overview = await deps.database.inspectSchema(
        { instanceId, actorKind: "human" },
        id,
        query,
      );
      return reply
        .code(200)
        .send(databaseSchemaOverviewResponseSchema.parse(overview));
    } catch (error) {
      return handleError(error, reply);
    }
  });

  app.get(
    "/api/database/connections/:id/table-detail",
    async (request, reply) => {
      try {
        const instanceId = await resolveActorInstance(request, reply, deps);
        if (!instanceId) return;
        const { id } = idParamSchema.parse(request.params);
        const query = databaseTableDetailQuerySchema.parse(request.query);
        const detail = await deps.database.inspectTableDetail(
          { instanceId, actorKind: "human" },
          id,
          query,
        );
        return reply
          .code(200)
          .send(databaseTableDetailResponseSchema.parse(detail));
      } catch (error) {
        return handleError(error, reply);
      }
    },
  );

  app.get("/api/database/connections/:id/objects", async (request, reply) => {
    try {
      const instanceId = await resolveActorInstance(request, reply, deps);
      if (!instanceId) return;
      const { id } = idParamSchema.parse(request.params);
      const query = databaseObjectsQuerySchema.parse(request.query);
      const result = await deps.database.listObjects(
        { instanceId, actorKind: "human" },
        id,
        query,
      );
      return reply.code(200).send(databaseObjectsResponseSchema.parse(result));
    } catch (error) {
      return handleError(error, reply);
    }
  });

  app.get(
    "/api/database/connections/:id/object-definition",
    async (request, reply) => {
      try {
        const instanceId = await resolveActorInstance(request, reply, deps);
        if (!instanceId) return;
        const { id } = idParamSchema.parse(request.params);
        const query = databaseObjectDefinitionQuerySchema.parse(request.query);
        const result = await deps.database.getObjectDefinition(
          { instanceId, actorKind: "human" },
          id,
          query,
        );
        return reply
          .code(200)
          .send(databaseObjectDefinitionResponseSchema.parse(result));
      } catch (error) {
        return handleError(error, reply);
      }
    },
  );

  app.post(
    "/api/database/connections/:id/table-data",
    async (request, reply) => {
      try {
        const instanceId = await resolveActorInstance(request, reply, deps);
        if (!instanceId) return;
        const { id } = idParamSchema.parse(request.params);
        const body = databaseTableDataRequestSchema.parse(request.body);
        const data = await deps.database.readTableData(
          { instanceId, actorKind: "human" },
          id,
          body,
        );
        return reply
          .code(200)
          .send(databaseQueryExecuteResponseSchema.parse(data));
      } catch (error) {
        return handleError(error, reply);
      }
    },
  );

  app.post("/api/database/connections/:id/query", async (request, reply) => {
    const controller = new AbortController();
    const onAborted = () => controller.abort();
    const onReplyClose = () => {
      if (!reply.raw.writableEnded) {
        controller.abort();
      }
    };
    request.raw.once("aborted", onAborted);
    reply.raw.once("close", onReplyClose);
    try {
      const instanceId = await resolveActorInstance(request, reply, deps);
      if (!instanceId) return;
      const { id } = idParamSchema.parse(request.params);
      const body = databaseQueryExecuteRequestSchema.parse(request.body);
      const result = await deps.database.executeQuery(
        { instanceId, actorKind: "human", signal: controller.signal },
        id,
        body,
      );
      if (controller.signal.aborted || reply.raw.writableEnded) return;
      return reply
        .code(200)
        .send(databaseQueryExecuteResponseSchema.parse(result));
    } catch (error) {
      if (reply.raw.writableEnded) return;
      return handleError(error, reply);
    } finally {
      request.raw.off("aborted", onAborted);
      reply.raw.off("close", onReplyClose);
    }
  });

  app.post(
    "/api/database/connections/:id/staged-mutations",
    async (request, reply) => {
      try {
        const instanceId = await resolveActorInstance(request, reply, deps);
        if (!instanceId) return;
        const { id } = idParamSchema.parse(request.params);
        const body = databaseStagedMutationRequestSchema.parse(request.body);
        const result = await deps.database.applyStagedMutations(
          { instanceId, actorKind: "human" },
          id,
          body,
        );
        return reply
          .code(200)
          .send(databaseStagedMutationResponseSchema.parse(result));
      } catch (error) {
        return handleError(error, reply);
      }
    },
  );

  app.post(
    "/api/database/connections/:id/redis/scan",
    async (request, reply) => {
      try {
        const instanceId = await resolveActorInstance(request, reply, deps);
        if (!instanceId) return;
        const { id } = idParamSchema.parse(request.params);
        const body = databaseRedisScanRequestSchema.parse(request.body ?? {});
        const result = await deps.database.redisScan(
          { instanceId, actorKind: "human" },
          id,
          body,
        );
        return reply
          .code(200)
          .send(databaseRedisScanResponseSchema.parse(result));
      } catch (error) {
        return handleError(error, reply);
      }
    },
  );

  app.get("/api/database/connections/:id/redis/key", async (request, reply) => {
    try {
      const instanceId = await resolveActorInstance(request, reply, deps);
      if (!instanceId) return;
      const { id } = idParamSchema.parse(request.params);
      const query = databaseRedisKeyGetQuerySchema.parse(request.query);
      const detail = await deps.database.redisGetKey(
        { instanceId, actorKind: "human" },
        id,
        query,
      );
      return reply
        .code(200)
        .send(databaseRedisKeyDetailResponseSchema.parse(detail));
    } catch (error) {
      return handleError(error, reply);
    }
  });

  app.post(
    "/api/database/connections/:id/redis/key",
    async (request, reply) => {
      try {
        const instanceId = await resolveActorInstance(request, reply, deps);
        if (!instanceId) return;
        const { id } = idParamSchema.parse(request.params);
        const body = databaseRedisKeyMutateRequestSchema.parse(request.body);
        const result = await deps.database.redisMutateKey(
          { instanceId, actorKind: "human" },
          id,
          body,
        );
        return reply
          .code(200)
          .send(databaseRedisKeyMutateResponseSchema.parse(result));
      } catch (error) {
        return handleError(error, reply);
      }
    },
  );

  app.get("/api/database/audit", async (request, reply) => {
    try {
      const instanceId = await resolveActorInstance(request, reply, deps);
      if (!instanceId) return;
      const query = databaseAuditListQuerySchema.parse(request.query);
      const result = await deps.database.listAuditLogs(instanceId, query);
      return reply
        .code(200)
        .send(databaseAuditListResponseSchema.parse(result));
    } catch (error) {
      return handleError(error, reply);
    }
  });

  app.get("/api/database/saved-queries", async (request, reply) => {
    try {
      const instanceId = await resolveActorInstance(request, reply, deps);
      if (!instanceId) return;
      const rawQuery = request.query as { connectionId?: unknown } | undefined;
      const connectionId =
        typeof rawQuery?.connectionId === "string" &&
        rawQuery.connectionId.trim().length > 0
          ? rawQuery.connectionId.trim()
          : undefined;
      const queries = await deps.database.listSavedQueries(
        instanceId,
        connectionId,
      );
      return reply
        .code(200)
        .send(databaseSavedQueryListResponseSchema.parse({ queries }));
    } catch (error) {
      return handleError(error, reply);
    }
  });

  app.post("/api/database/saved-queries", async (request, reply) => {
    try {
      const instanceId = await resolveActorInstance(request, reply, deps);
      if (!instanceId) return;
      const body = databaseSavedQueryCreateRequestSchema.parse(request.body);
      const saved = await deps.database.createSavedQuery(instanceId, body);
      return reply.code(201).send(databaseSavedQuerySchema.parse(saved));
    } catch (error) {
      return handleError(error, reply);
    }
  });

  app.delete("/api/database/saved-queries/:id", async (request, reply) => {
    try {
      const instanceId = await resolveActorInstance(request, reply, deps);
      if (!instanceId) return;
      const { id } = idParamSchema.parse(request.params);
      const deleted = await deps.database.deleteSavedQuery(instanceId, id);
      return reply
        .code(200)
        .send(databaseConnectionDeleteResponseSchema.parse({ deleted, id }));
    } catch (error) {
      return handleError(error, reply);
    }
  });

  app.get("/api/database/drivers", async (request, reply) => {
    try {
      const instanceId = await resolveActorInstance(request, reply, deps);
      if (!instanceId) return;
      const status = await deps.database.getDriverStatus();
      return reply
        .code(200)
        .send(databaseDriverStatusResponseSchema.parse(status));
    } catch (error) {
      return handleError(error, reply);
    }
  });

  app.post("/api/database/drivers/install", async (request, reply) => {
    try {
      const instanceId = await resolveActorInstance(request, reply, deps);
      if (!instanceId) return;
      const body = databaseDriverInstallRequestSchema.parse(request.body);
      const status = await deps.database.installDriver(body);
      return reply
        .code(200)
        .send(databaseDriverStatusResponseSchema.parse(status));
    } catch (error) {
      return handleError(error, reply);
    }
  });

  app.post("/api/database/drivers/uninstall", async (request, reply) => {
    try {
      const instanceId = await resolveActorInstance(request, reply, deps);
      if (!instanceId) return;
      const body = databaseDriverUninstallRequestSchema.parse(request.body);
      const status = await deps.database.uninstallDriver(body.id);
      return reply
        .code(200)
        .send(databaseDriverStatusResponseSchema.parse(status));
    } catch (error) {
      return handleError(error, reply);
    }
  });

  app.post("/api/database/drivers/jdbc-jars/remove", async (request, reply) => {
    try {
      const instanceId = await resolveActorInstance(request, reply, deps);
      if (!instanceId) return;
      const body = databaseDriverRemoveJarRequestSchema.parse(request.body);
      const status = await deps.database.removeJdbcJar(body.path);
      return reply
        .code(200)
        .send(databaseDriverStatusResponseSchema.parse(status));
    } catch (error) {
      return handleError(error, reply);
    }
  });

  app.post("/api/database/drivers/open-dir", async (request, reply) => {
    try {
      const instanceId = await resolveActorInstance(request, reply, deps);
      if (!instanceId) return;
      if (deps.desktop === false) {
        throw new DatabaseServiceError(
          "service_unavailable",
          "当前非本机桌面环境，无法打开服务端目录。",
        );
      }
      const body = databaseDriverOpenDirRequestSchema.parse(request.body ?? {});
      const result = await deps.database.openDriverDirectory(body.id);
      return reply
        .code(200)
        .send(databaseDriverOpenDirResponseSchema.parse(result));
    } catch (error) {
      return handleError(error, reply);
    }
  });

  app.post("/api/database/drivers/pick-jar", async (request, reply) => {
    try {
      const instanceId = await resolveActorInstance(request, reply, deps);
      if (!instanceId) return;
      if (deps.desktop === false) {
        return reply.code(200).send(
          databaseDriverPickJarResponseSchema.parse({
            status: "unavailable",
            reason: "当前非本机桌面环境，请手动填写 JAR 文件路径。",
          }),
        );
      }
      const result = await deps.database.pickDriverJarFile();
      return reply
        .code(200)
        .send(databaseDriverPickJarResponseSchema.parse(result));
    } catch (error) {
      return handleError(error, reply);
    }
  });
}
