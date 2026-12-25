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
import type { CodeUiService } from "../features/code-ui/service.js";
import type { LocalAccessVerifier } from "../features/local-access/types.js";
import type { LocalInstanceService } from "../features/local-instance/types.js";
import type { PluginRegistryService } from "../features/plugins/plugin-registry-service.js";
import type { SettingsService } from "../features/settings/settings-service.js";
import type { VoiceService } from "../features/voice/voice-service.js";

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

export interface WorkbenchBootstrapDirectDeps {
  localInstance?: LocalInstanceService;
  settings?: SettingsService;
  plugins?: PluginRegistryService;
  codeUi?: CodeUiService;
  voice?: VoiceService;
}

/**
 * 工作台首屏聚合启动路由（`GET /api/workbench/bootstrap`）。
 *
 * 已装配核心领域服务时在进程内直接并行读取（零嵌套 `app.inject`、零重复鉴权与双次序列化），
 * 仅对宿主状态路由或未注入服务的测试夹具回退到 `app.inject`；任一子域未挂载或失败返回 `null`。
 */
export async function registerWorkbenchBootstrapRoutes(
  app: FastifyInstance,
  options: {
    localAccess: LocalAccessVerifier;
    direct?: WorkbenchBootstrapDirectDeps;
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
    const direct = options.direct;
    const directPlugins = direct?.plugins;
    const directVoice = direct?.voice;
    const directLocalInstance = direct?.localInstance;

    const settingsPromise = direct?.settings
      ? direct.settings
          .getInstanceSettings(actor, actor.instanceId)
          .then((value) => {
            const parsed = instanceSettingsSchema.safeParse(value);
            return parsed.success ? parsed.data : null;
          })
          .catch(() => null)
      : fetchInternalJson(app, "/api/instance/settings", headers, (body) => {
          const raw =
            body && typeof body === "object"
              ? (body as { settings?: unknown }).settings
              : undefined;
          const parsed = instanceSettingsSchema.safeParse(raw);
          return parsed.success ? parsed.data : null;
        });

    const instancePromise = direct?.localInstance
      ? direct.localInstance
          .resolve(actor)
          .then((value) => {
            const parsed = instanceResponseSchema.safeParse(value);
            return parsed.success ? parsed.data : null;
          })
          .catch(() => null)
      : fetchInternalJson(app, "/api/instance", headers, (body) => {
          const parsed = instanceResponseSchema.safeParse(body);
          return parsed.success ? parsed.data : null;
        });

    const pluginsPromise =
      directPlugins && direct?.settings
        ? settingsPromise
            .then(async (resolvedSettings) => {
              const list = await directPlugins.list(
                resolvedSettings
                  ? {
                      maxFields: resolvedSettings.pluginCardMaxFields,
                      maxValueCharacters:
                        resolvedSettings.pluginCardFieldValueMaxChars,
                    }
                  : undefined,
              );
              const parsed = pluginsArraySchema.safeParse(list);
              return parsed.success ? parsed.data : null;
            })
            .catch(() => null)
        : fetchInternalJson(app, "/api/plugins", headers, (body) => {
            const raw =
              body && typeof body === "object"
                ? (body as { plugins?: unknown }).plugins
                : undefined;
            const parsed = pluginsArraySchema.safeParse(raw);
            return parsed.success ? parsed.data : null;
          });

    const voiceSettingsPromise =
      directVoice && directLocalInstance
        ? directLocalInstance
            .resolve(actor)
            .then(() => directVoice.getSettings(actor, actor.instanceId))
            .then((value) => {
              const parsed = voiceSettingsSchema.safeParse(value);
              return parsed.success ? parsed.data : null;
            })
            .catch(() => null)
        : fetchInternalJson(app, "/api/voice/settings", headers, (body) => {
            const raw =
              body && typeof body === "object"
                ? (body as { settings?: unknown }).settings
                : undefined;
            const parsed = voiceSettingsSchema.safeParse(raw);
            return parsed.success ? parsed.data : null;
          });

    const workspacesPromise = direct?.codeUi
      ? direct.codeUi
          .listWorkspaces(actor)
          .then((value) => {
            const parsed = workspacesArraySchema.safeParse(value);
            return parsed.success ? parsed.data : null;
          })
          .catch(() => null)
      : fetchInternalJson(app, "/api/code-ui/workspaces", headers, (body) => {
          const raw =
            body && typeof body === "object"
              ? (body as { workspaces?: unknown }).workspaces
              : undefined;
          const parsed = workspacesArraySchema.safeParse(raw);
          return parsed.success ? parsed.data : null;
        });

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
      instancePromise,
      settingsPromise,
      pluginsPromise,
      voiceSettingsPromise,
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
      workspacesPromise,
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
