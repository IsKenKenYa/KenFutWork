import {
  codeUiWorkspaceSchema,
  flowHostStatusResponseSchema,
  instanceResponseSchema,
  instanceSettingsSchema,
  openDesignHostStatusResponseSchema,
  pluginMarketEntrySchema,
  unauthenticatedErrorResponseSchema,
  voiceSettingsSchema,
  workbenchBootstrapResponseSchema,
  workHostStatusResponseSchema,
} from "@kenfutwork/shared";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import type { LocalAccessVerifier } from "../features/local-access/types.js";

const FORWARDED_HEADER_KEYS = [
  "cookie",
  "authorization",
  "host",
  "x-forwarded-host",
  "x-forwarded-proto",
] as const;

function buildForwardedHeaders(
  request: FastifyRequest,
): Record<string, string> {
  const headers: Record<string, string> = {};
  for (const key of FORWARDED_HEADER_KEYS) {
    const raw = request.headers[key];
    if (typeof raw === "string" && raw) {
      headers[key] = raw;
    } else if (Array.isArray(raw) && raw.length > 0) {
      headers[key] = raw.join("; ");
    }
  }
  return headers;
}

async function fetchInternalJson<T>(
  app: FastifyInstance,
  url: string,
  headers: Record<string, string>,
  parse: (value: unknown) => T | null,
): Promise<T | null> {
  try {
    const response = await app.inject({
      method: "GET",
      url,
      headers,
    });
    if (response.statusCode !== 200) return null;
    return parse(response.json());
  } catch {
    return null;
  }
}

const pluginsArraySchema = z.array(pluginMarketEntrySchema);
const workspacesArraySchema = z.array(codeUiWorkspaceSchema);

/**
 * 工作台首屏聚合启动路由（`GET /api/workbench/bootstrap`）。
 *
 * 在服务端进程内并行汇聚 8 路只读冷启动元数据，零 TCP 开销且完全复用各子路由的权威实现与鉴权；
 * 任一子域在精简 profile 中未挂载时返回 `null`，不阻断其余就绪状态。
 */
export async function registerWorkbenchBootstrapRoutes(
  app: FastifyInstance,
  options: {
    localAccess: LocalAccessVerifier;
  },
): Promise<void> {
  app.get("/api/workbench/bootstrap", async (request, reply) => {
    reply.header("Cache-Control", "no-store");
    const actor = await options.localAccess.authenticate(request);
    if (!actor) {
      return reply.code(401).send(
        unauthenticatedErrorResponseSchema.parse({
          error: {
            code: "unauthorized",
            message: "本机连接凭据缺失或已失效，请从桌面重新打开浏览器入口。",
          },
        }),
      );
    }

    const headers = buildForwardedHeaders(request);
    const [
      instance,
      settings,
      plugins,
      voiceSettings,
      flowStatus,
      workStatus,
      openDesignStatus,
      workspaces,
    ] = await Promise.all([
      fetchInternalJson(app, "/api/instance", headers, (body) => {
        const parsed = instanceResponseSchema.safeParse(body);
        return parsed.success ? parsed.data : null;
      }),
      fetchInternalJson(app, "/api/instance/settings", headers, (body) => {
        const raw =
          body && typeof body === "object"
            ? (body as { settings?: unknown }).settings
            : undefined;
        const parsed = instanceSettingsSchema.safeParse(raw);
        return parsed.success ? parsed.data : null;
      }),
      fetchInternalJson(app, "/api/plugins", headers, (body) => {
        const raw =
          body && typeof body === "object"
            ? (body as { plugins?: unknown }).plugins
            : undefined;
        const parsed = pluginsArraySchema.safeParse(raw);
        return parsed.success ? parsed.data : null;
      }),
      fetchInternalJson(app, "/api/voice/settings", headers, (body) => {
        const raw =
          body && typeof body === "object"
            ? (body as { settings?: unknown }).settings
            : undefined;
        const parsed = voiceSettingsSchema.safeParse(raw);
        return parsed.success ? parsed.data : null;
      }),
      fetchInternalJson(app, "/api/flow/host/status", headers, (body) => {
        const parsed = flowHostStatusResponseSchema.safeParse(body);
        return parsed.success ? parsed.data : null;
      }),
      fetchInternalJson(app, "/api/work/host/status", headers, (body) => {
        const parsed = workHostStatusResponseSchema.safeParse(body);
        return parsed.success ? parsed.data : null;
      }),
      fetchInternalJson(
        app,
        "/api/open-design/host/status",
        headers,
        (body) => {
          const parsed = openDesignHostStatusResponseSchema.safeParse(body);
          return parsed.success ? parsed.data : null;
        },
      ),
      fetchInternalJson(app, "/api/code-ui/workspaces", headers, (body) => {
        const raw =
          body && typeof body === "object"
            ? (body as { workspaces?: unknown }).workspaces
            : undefined;
        const parsed = workspacesArraySchema.safeParse(raw);
        return parsed.success ? parsed.data : null;
      }),
    ]);

    return reply.send(
      workbenchBootstrapResponseSchema.parse({
        instance,
        settings,
        plugins,
        voiceSettings,
        flowStatus,
        workStatus,
        openDesignStatus,
        workspaces,
      }),
    );
  });
}
