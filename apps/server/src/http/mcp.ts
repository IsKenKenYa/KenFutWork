import {
  type applicationErrorCodeSchema,
  applicationErrorResponseSchema,
  claudeMcpMarketplaceAddRequestSchema,
  localAccessErrorResponseSchema,
  marketSourceValidateRequestSchema,
  marketSourceValidateResponseSchema,
  mcpOAuthAuthorizeRequestSchema,
  mcpOAuthAuthorizeResponseSchema,
  mcpOAuthCallbackQuerySchema,
  mcpOAuthStatusQuerySchema,
  mcpOAuthStatusResponseSchema,
  mcpOAuthTokenResponseSchema,
  mcpServerCreateRequestSchema,
  mcpServerUpdateRequestSchema,
} from "@kenfutwork/shared";
import type { FastifyInstance, FastifyReply } from "fastify";
import type { z } from "zod";

import type { LocalAccessVerifier } from "../features/local-access/types.js";
import { LocalAccessError } from "../features/local-access/types.js";
import { LocalInstanceError } from "../features/local-instance/service.js";
import type { LocalInstanceService } from "../features/local-instance/types.js";
import {
  ClaudeMarketplaceError,
  instantiateMarketplaceServer,
} from "../features/mcp/claude-marketplace.js";
import type { ClaudeMarketplaceService } from "../features/mcp/claude-marketplace-service.js";
import { CURATED_MCP_SERVERS } from "../features/mcp/curated-catalog.js";
import type { McpService } from "../features/mcp/mcp-service.js";
import {
  type McpOAuthBroker,
  McpOAuthError,
} from "../features/mcp/oauth-broker.js";
import {
  clearRegistryCache,
  searchOfficialRegistry,
} from "../features/mcp/registry-client.js";
import { redactSecrets } from "../utils/redact-secrets.js";

/**
 * MCP server 管理路由（新增：此前只能改环境变量）。
 *
 * 权限模型与插件市场同口径：读取与变更均验证本机接入凭据与稳定实例——MCP server 以 stdio 子进程
 * 在本机执行任意命令，属实例级危险操作。
 */

export interface McpRoutesDeps {
  localAccess: LocalAccessVerifier;
  localInstance: LocalInstanceService;
  service: McpService;
  /** Claude Code 官方市场的 MCP 服务（随插件分发）；未装配时不出现市场路由。 */
  marketplace?: ClaudeMarketplaceService;
  /** OAuth 2.0 授权底座（远程 MCP 授权）；未装配时不出现授权路由。 */
  oauth?: McpOAuthBroker;
}

function sendUnauthenticated(reply: FastifyReply) {
  return reply.code(401).send(
    localAccessErrorResponseSchema.parse({
      error: { code: "unauthorized", message: "本机访问未授权。" },
    }),
  );
}

function sendError(
  reply: FastifyReply,
  code: z.infer<typeof applicationErrorCodeSchema>,
  message: string,
  status: number,
) {
  return reply
    .code(status)
    .send(applicationErrorResponseSchema.parse({ error: { code, message } }));
}

export async function registerMcpRoutes(
  app: FastifyInstance,
  options: McpRoutesDeps,
) {
  const requireLocalAccess = async (
    request: Parameters<LocalAccessVerifier["authenticate"]>[0],
    reply: FastifyReply,
  ): Promise<boolean> => {
    try {
      const actor = await options.localAccess.authenticate(request);
      if (!actor) {
        void sendUnauthenticated(reply);
        return false;
      }
      await options.localInstance.resolve(actor);
    } catch (error) {
      // 本机接入错误有它自己的契约（码集与实例错误不同），按来源分别序列化
      if (error instanceof LocalAccessError) {
        void reply.code(error.statusCode).send(
          localAccessErrorResponseSchema.parse({
            error: { code: error.code, message: error.message },
          }),
        );
        return false;
      }
      if (error instanceof LocalInstanceError) {
        void reply.code(error.statusCode).send(
          applicationErrorResponseSchema.parse({
            error: { code: error.code, message: error.message },
          }),
        );
        return false;
      }
      throw error;
    }
    return true;
  };

  // GET /api/mcp/servers — 列表与运行状态（env 键名，不含值）
  app.get("/api/mcp/servers", async (request, reply) => {
    if (!(await requireLocalAccess(request, reply))) return;
    return reply
      .code(200)
      .send({ servers: await options.service.listStatuses() });
  });

  // GET /api/mcp/catalog — 内置精选目录（离线可用，一键添加）
  app.get("/api/mcp/catalog", async (request, reply) => {
    if (!(await requireLocalAccess(request, reply))) return;
    return reply.code(200).send({ servers: CURATED_MCP_SERVERS });
  });

  // GET /api/mcp/registry — 官方 MCP Registry 检索（代理；无需密钥）
  // 只读：验证本机访问。检索词走官方 `search`（对名称做子串匹配）。
  app.get("/api/mcp/registry", async (request, reply) => {
    if (!(await requireLocalAccess(request, reply))) return;
    const {
      q = "",
      limit = "20",
      refresh = "",
    } = request.query as Record<string, string>;
    if (refresh === "1" || refresh === "true") clearRegistryCache();
    try {
      const result = await searchOfficialRegistry(
        q,
        Number.parseInt(limit, 10) || 20,
      );
      return reply.code(200).send(result);
    } catch (error) {
      return sendError(
        reply,
        "mcp_registry_unavailable",
        `官方 MCP 注册表暂不可用：${
          error instanceof Error ? error.message : String(error)
        }`,
        502,
      );
    }
  });

  // GET /api/mcp/claude-marketplace — Claude Code 官方市场的 MCP 服务快照
  // 首次调用在后台开始读取，先等持久缓存读取完再返回快照。
  app.get("/api/mcp/claude-marketplace", async (request, reply) => {
    if (!(await requireLocalAccess(request, reply))) return;
    if (!options.marketplace) {
      return sendError(
        reply,
        "service_unavailable",
        "MCP 市场未装配，请重启应用。",
        503,
      );
    }
    const refresh = (request.query as Record<string, string>).refresh === "1";
    await options.marketplace.ready();
    const snapshot = refresh
      ? options.marketplace.refresh()
      : options.marketplace.read();
    // unreadablePlugins 只进日志与诊断，不下发（里面可能有上游错误细节）
    const { unreadablePlugins: _diagnostics, ...visible } = snapshot;
    return reply.code(200).send(visible);
  });

  // POST /api/mcp/claude-marketplace/sources/validate — 校验自定义 MCP 市场清单（不落盘）
  app.post(
    "/api/mcp/claude-marketplace/sources/validate",
    async (request, reply) => {
      if (!(await requireLocalAccess(request, reply))) return;
      if (!options.marketplace) {
        return sendError(
          reply,
          "service_unavailable",
          "MCP 市场未装配，请重启应用。",
          503,
        );
      }
      const parsed = marketSourceValidateRequestSchema.safeParse(request.body);
      if (!parsed.success) {
        return sendError(
          reply,
          "invalid_request",
          parsed.error.issues[0]?.message ?? "市场地址必须是 http(s) 地址。",
          400,
        );
      }
      try {
        const result = await options.marketplace.probe(parsed.data.url);
        return reply
          .code(200)
          .send(marketSourceValidateResponseSchema.parse(result));
      } catch (error) {
        return sendError(
          reply,
          "mcp_marketplace_failed",
          error instanceof Error ? error.message : "MCP 市场清单校验失败。",
          400,
        );
      }
    },
  );

  // POST /api/mcp/claude-marketplace/servers — 按市场里的服务定义一键添加
  app.post("/api/mcp/claude-marketplace/servers", async (request, reply) => {
    if (!(await requireLocalAccess(request, reply))) return;
    if (!options.marketplace) {
      return sendError(
        reply,
        "service_unavailable",
        "MCP 市场未装配，请重启应用。",
        503,
      );
    }
    const parsed = claudeMcpMarketplaceAddRequestSchema.safeParse(request.body);
    if (!parsed.success) {
      return sendError(
        reply,
        "invalid_request",
        parsed.error.issues[0]?.message ?? "填写的内容不符合要求。",
        400,
      );
    }
    try {
      const compiled = options.marketplace.find(parsed.data.id);
      const raw = instantiateMarketplaceServer(compiled, parsed.data);
      const server = await options.service.create(raw);
      return reply.code(201).send({ server });
    } catch (error) {
      if (error instanceof ClaudeMarketplaceError) {
        return sendError(reply, "mcp_marketplace_failed", error.message, 400);
      }
      const message = error instanceof Error ? error.message : String(error);
      if (/duplicate|unique/i.test(message)) {
        return sendError(
          reply,
          "mcp_server_exists",
          "同名 MCP server 已存在。",
          409,
        );
      }
      return sendError(
        reply,
        "mcp_marketplace_failed",
        `添加失败：${message}`,
        500,
      );
    }
  });

  // POST /api/mcp/servers — 新增（连接失败不报错：状态里可查原因）
  app.post("/api/mcp/servers", async (request, reply) => {
    if (!(await requireLocalAccess(request, reply))) return;
    const parsed = mcpServerCreateRequestSchema.safeParse(request.body);
    if (!parsed.success) {
      return sendError(reply, "invalid_request", "配置格式不正确。", 400);
    }
    try {
      const server = await options.service.create(parsed.data);
      return reply.code(201).send({ server });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      // 唯一约束：同名 server 已存在
      if (/duplicate|unique/i.test(message)) {
        return sendError(
          reply,
          "mcp_server_exists",
          "同名 MCP server 已存在。",
          409,
        );
      }
      return sendError(reply, "mcp_server_create_failed", message, 500);
    }
  });

  // PATCH /api/mcp/servers/:id — 改配置/启停（改完自动重连收敛）
  app.patch("/api/mcp/servers/:id", async (request, reply) => {
    if (!(await requireLocalAccess(request, reply))) return;
    const parsed = mcpServerUpdateRequestSchema.safeParse(request.body);
    if (!parsed.success) {
      return sendError(reply, "invalid_request", "配置格式不正确。", 400);
    }
    const { id } = request.params as { id: string };
    const server = await options.service.update(id, parsed.data);
    if (!server) {
      return sendError(
        reply,
        "mcp_server_not_found",
        "MCP server 不存在。",
        404,
      );
    }
    return reply.code(200).send({ server });
  });

  // DELETE /api/mcp/servers/:id — 删除并断开
  app.delete("/api/mcp/servers/:id", async (request, reply) => {
    if (!(await requireLocalAccess(request, reply))) return;
    const { id } = request.params as { id: string };
    const removed = await options.service.remove(id);
    if (removed === 0) {
      return sendError(
        reply,
        "mcp_server_not_found",
        "MCP server 不存在。",
        404,
      );
    }
    return reply.code(204).send();
  });

  // POST /api/mcp/servers/:id/reconnect — 手动重连
  app.post("/api/mcp/servers/:id/reconnect", async (request, reply) => {
    if (!(await requireLocalAccess(request, reply))) return;
    const { id } = request.params as { id: string };
    const status = await options.service.reconnect(id);
    if (!status) {
      return sendError(
        reply,
        "mcp_server_not_found",
        "MCP server 不存在。",
        404,
      );
    }
    return reply.code(200).send({ server: status });
  });

  // ---- MCP OAuth 2.0（Authorization Code + PKCE）：远程 MCP 的授权底座 ----

  // POST /api/mcp/oauth/authorize — 生成 state/PKCE 与浏览器要打开的授权地址
  app.post("/api/mcp/oauth/authorize", async (request, reply) => {
    if (!(await requireLocalAccess(request, reply))) return;
    if (!options.oauth) {
      return sendError(reply, "service_unavailable", "OAuth 授权未启用。", 503);
    }
    const parsed = mcpOAuthAuthorizeRequestSchema.safeParse(request.body);
    if (!parsed.success) {
      return sendError(reply, "invalid_request", "请求参数不合法。", 400);
    }
    try {
      const scopes = parsed.data.scope
        ? parsed.data.scope.split(/\s+/u).filter(Boolean)
        : undefined;
      const pending = await options.oauth.begin({
        serverUrl: parsed.data.serverUrl,
        redirectUri: parsed.data.redirectUri,
        ...(parsed.data.clientId ? { clientId: parsed.data.clientId } : {}),
        ...(parsed.data.clientSecret
          ? { clientSecret: parsed.data.clientSecret }
          : {}),
        ...(scopes ? { scopes } : {}),
        ...(parsed.data.authorizationEndpoint && parsed.data.tokenEndpoint
          ? {
              endpoints: {
                authorizationEndpoint: parsed.data.authorizationEndpoint,
                tokenEndpoint: parsed.data.tokenEndpoint,
              },
            }
          : {}),
      });
      return reply
        .code(200)
        .send(mcpOAuthAuthorizeResponseSchema.parse(pending));
    } catch (error) {
      request.log.warn({ err: error }, "mcp oauth authorize failed");
      return sendError(
        reply,
        "mcp_oauth_failed",
        oauthMessage(error),
        error instanceof McpOAuthError ? 400 : 502,
      );
    }
  });

  // GET /api/mcp/oauth/callback — 授权服务器回跳：state 一次性校验 + 换令牌
  // 不要求本机接入：state 不可猜测、一次性、限时，且已绑定 redirect_uri 与 PKCE。
  // 浏览器从授权服务器跳回来时不带本机 Cookie（会话 Cookie 是 SameSite=Strict），
  // 因此路由声明 skipLocalAccess 跳过本机接入总门，只认一次性 state。
  app.get(
    "/api/mcp/oauth/callback",
    { config: { skipLocalAccess: true } },
    async (request, reply) => {
      if (!options.oauth) {
        return sendError(
          reply,
          "service_unavailable",
          "OAuth 授权未启用。",
          503,
        );
      }
      const parsed = mcpOAuthCallbackQuerySchema.safeParse(request.query);
      if (!parsed.success) {
        return sendError(reply, "invalid_request", "回调参数不合法。", 400);
      }
      try {
        const tokens = await options.oauth.complete({
          state: parsed.data.state,
          ...(parsed.data.code ? { code: parsed.data.code } : {}),
          ...(parsed.data.error ? { error: parsed.data.error } : {}),
        });
        return reply.code(200).send(mcpOAuthTokenResponseSchema.parse(tokens));
      } catch (error) {
        request.log.warn({ err: error }, "mcp oauth callback failed");
        return sendError(reply, "mcp_oauth_failed", oauthMessage(error), 400);
      }
    },
  );

  // GET /api/mcp/oauth/status — 本地授权状态（不含令牌值）
  app.get("/api/mcp/oauth/status", async (request, reply) => {
    if (!(await requireLocalAccess(request, reply))) return;
    if (!options.oauth) {
      return sendError(reply, "service_unavailable", "OAuth 授权未启用。", 503);
    }
    const parsed = mcpOAuthStatusQuerySchema.safeParse(request.query);
    if (!parsed.success) {
      return sendError(reply, "invalid_request", "请求参数不合法。", 400);
    }
    try {
      const status = await options.oauth.status(parsed.data.serverUrl);
      return reply.code(200).send(
        mcpOAuthStatusResponseSchema.parse({
          serverUrl: parsed.data.serverUrl,
          ...status,
        }),
      );
    } catch (error) {
      return sendError(reply, "mcp_oauth_failed", oauthMessage(error), 400);
    }
  });
}

/** 授权错误的可读文本；令牌值与授权码不进错误消息，上游回显的凭据先脱敏。 */
function oauthMessage(error: unknown): string {
  if (error instanceof McpOAuthError) return redactSecrets(error.message);
  return `OAuth 授权失败：${redactSecrets(
    error instanceof Error ? error.message : String(error),
  )}`;
}
