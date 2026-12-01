import {
  applicationErrorResponseSchema,
  sessionExportJsonResponseSchema,
  sessionExportQuerySchema,
  sessionSearchQuerySchema,
  sessionSearchResponseSchema,
  unauthenticatedErrorResponseSchema,
} from "@kenfutwork/shared";
import type { FastifyInstance, FastifyReply } from "fastify";
import type { LocalAccessVerifier } from "../features/local-access/types.js";
import {
  SessionQueryError,
  type SessionQueryService,
} from "../features/session-query/types.js";

/** 跨会话全文搜索与会话导出 HTTP 路由。 */
export async function registerSessionQueryRoutes(
  app: FastifyInstance,
  deps: {
    localAccess: LocalAccessVerifier;
    sessionQuery: SessionQueryService;
  },
) {
  app.get<{
    Querystring: { q?: string; limit?: string };
  }>("/api/agent/sessions/search", async (request, reply) => {
    const actor = await deps.localAccess.authenticate(request);
    if (!actor) return sendUnauthorized(reply);

    const parsed = sessionSearchQuerySchema.safeParse(request.query);
    if (!parsed.success) {
      return reply.code(400).send(
        applicationErrorResponseSchema.parse({
          error: {
            code: "invalid_input",
            message: "搜索关键字不能为空且长度不能超过 200 个字符。",
          },
        }),
      );
    }

    try {
      const result = await deps.sessionQuery.search(
        actor.instanceId,
        parsed.data.q,
        parsed.data.limit,
      );
      return reply.code(200).send(sessionSearchResponseSchema.parse(result));
    } catch (error) {
      return sendSessionQueryError(reply, error);
    }
  });

  app.get<{
    Params: { sessionId: string };
    Querystring: { format?: string };
  }>("/api/agent/sessions/:sessionId/export", async (request, reply) => {
    const actor = await deps.localAccess.authenticate(request);
    if (!actor) return sendUnauthorized(reply);

    const parsedQuery = sessionExportQuerySchema.safeParse(request.query);
    if (!parsedQuery.success) {
      return reply.code(400).send(
        applicationErrorResponseSchema.parse({
          error: {
            code: "invalid_input",
            message: "导出格式只支持 markdown 或 json。",
          },
        }),
      );
    }

    try {
      const result = await deps.sessionQuery.exportSession(
        actor.instanceId,
        request.params.sessionId,
        parsedQuery.data.format,
      );
      if (result.format === "json") {
        return reply
          .code(200)
          .send(sessionExportJsonResponseSchema.parse(result.data));
      }
      return reply
        .code(200)
        .header("content-type", "text/markdown; charset=utf-8")
        .header(
          "content-disposition",
          `attachment; filename="${result.filename}"`,
        )
        .send(result.markdown);
    } catch (error) {
      return sendSessionQueryError(reply, error);
    }
  });
}

function sendUnauthorized(reply: FastifyReply) {
  return reply.code(401).send(
    unauthenticatedErrorResponseSchema.parse({
      error: {
        code: "unauthorized",
        message: "本机连接凭据缺失或无效。",
      },
    }),
  );
}

function sendSessionQueryError(reply: FastifyReply, error: unknown) {
  if (error instanceof SessionQueryError) {
    return reply.code(error.statusCode).send(
      applicationErrorResponseSchema.parse({
        error: { code: error.code, message: error.message },
      }),
    );
  }
  throw error;
}
