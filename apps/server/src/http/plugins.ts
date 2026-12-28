import { createHash } from "node:crypto";
import { Readable } from "node:stream";
import {
  type ApplicationErrorCode,
  applicationErrorResponseSchema,
  marketSourceValidateRequestSchema,
  marketSourceValidateResponseSchema,
  pluginExportRequestSchema,
  pluginInspectRequestSchema,
  pluginInspectResponseSchema,
  pluginInstallBuiltinRequestSchema,
  pluginInstallRequestSchema,
  pluginInstallResponseSchema,
  pluginMarketSourcesResponseSchema,
  pluginThemesResponseSchema,
  pluginToggleResponseSchema,
  sandboxPluginBundleListResponseSchema,
  sandboxPluginInstallRequestSchema,
  unauthenticatedErrorResponseSchema,
  workDirectoryTargetSchema,
} from "@kenfutwork/shared";
import type {
  FastifyContextConfig,
  FastifyInstance,
  FastifyReply,
  FastifyRequest,
} from "fastify";
import type { CanvasRepository } from "../features/canvas/repository.js";
import type { ExecutionScopes } from "../features/execution/scope-service.js";
import type { LocalAccessVerifier } from "../features/local-access/types.js";
import type {
  LocalActor,
  LocalInstanceService,
} from "../features/local-instance/types.js";
import {
  BundleSourceError,
  createScopedBundleSource,
  readArchiveBundleFiles,
} from "../features/plugins/bundle-source.js";
import type { PluginMarketSourceService } from "../features/plugins/market-source.js";
import type { PluginRegistryService } from "../features/plugins/plugin-registry-service.js";
import { PluginRegistryError } from "../features/plugins/plugin-registry-service.js";
import {
  listSandboxPluginBundles,
  listScopedPluginBundles,
} from "../features/plugins/sandbox-plugin-bundles.js";
import type { ProjectService } from "../features/projects/project-service.js";
import type { SettingsService } from "../features/settings/settings-service.js";
import { resolveInsideRoot } from "../utils/inside-root.js";
import { resolveWorkDirectoryTarget } from "./sandbox-scope.js";

/**
 * 插件市场与安装路由。
 *
 * 权限模型：**读取**（列表/校验/导出）只需登录；**变更**（安装/卸载/启停）额外要求
 * 管理员——安装会拉取并在本机执行第三方代码，是实例级危险操作，不能给普通用户。
 * 安装前一律先过兼容性门禁，未通过即 422 并回传完整报告（不落盘、不装载）。
 */

export interface PluginRoutesDeps {
  localAccess: LocalAccessVerifier;
  registry: PluginRegistryService;
  /** 「从工作目录安装」需要：画布归属校验 + 沙箱目录解析（与技能/agent 同一处）。 */
  canvasRepository: CanvasRepository;
  projects: Pick<ProjectService, "getProject">;
  executionScopes: Pick<ExecutionScopes, "openTask">;
  localInstance: LocalInstanceService;
  /** 插件卡片键值上限来自实例设置（治理值），列表按当前值裁剪后返回。 */
  settings: Pick<SettingsService, "getInstanceSettings">;
  sandboxRoot?: string | undefined;
  canvasWorkDirs?: Record<string, string> | undefined;
  /** 项目绑定的本机工作目录（`projects.work_dir`）；界面绑定优先于环境变量映射。 */
  projectWorkDirLoader?:
    | ((instanceId: string, canvasId: string) => Promise<string | null>)
    | undefined;
  /**
   * 卸载前置钩子（引擎托管缝）：卸载某插件前先做它的引擎清理（flow 插件 = purge
   * 容器/卷/镜像 + 本地 env/日志/记录，保留插件代码）。失败即**取消卸载**并如实回原因——
   * 插件没了但引擎还在跑，界面上就再也没有能停它的入口了。
   */
  enginePurge?:
    | ((pluginId: string) => Promise<{ ok: boolean; error?: string }>)
    | undefined;
  /** 外部插件市场源（Claude Code / Pi / DSH）；未配置来源时不出现该路由。 */
  marketSources?: PluginMarketSourceService | undefined;
}

function sendUnauthenticated(reply: FastifyReply) {
  return reply.code(401).send(
    unauthenticatedErrorResponseSchema.parse({
      error: { code: "unauthorized", message: "请从桌面重新建立本机连接。" },
    }),
  );
}

/**
 * 插件路由的工作区上下文：与其它聚合同一口径（viewer 解析当前用户的工作区）。
 *
 * 解析失败（例如身份已建但个人工作区缺失）**不在这里 500**：公共面板路由本就没有身份，
 * 而插件真的读写存储时，存储层会因缺工作区 fail loud——报错点离出错点更近，更好排查。
 */
async function resolveId(
  localInstance: LocalInstanceService,
  user: LocalActor,
): Promise<string | undefined> {
  try {
    const workspace = await localInstance.resolve(user);
    return workspace.instanceId;
  } catch {
    return undefined;
  }
}

/**
 * 统一错误响应。`code` 收窄成契约里的封闭枚举——写一个不在枚举里的码（历史上是 `not_found`）
 * 会让 `parse` 抛错、响应退化成 ZodError 转储，可读原因当场丢失。
 */
function sendError(
  reply: FastifyReply,
  code: ApplicationErrorCode,
  message: string,
  status: number,
) {
  return reply.code(status).send(
    applicationErrorResponseSchema.parse({
      error: { code, message },
    }),
  );
}

export async function registerPluginRoutes(
  app: FastifyInstance,
  options: PluginRoutesDeps,
) {
  /** 本机接入验证（变更类端点用）。 */
  const requireAccess = async (
    request: Parameters<LocalAccessVerifier["authenticate"]>[0],
    reply: FastifyReply,
  ): Promise<boolean> => {
    const user = await options.localAccess.authenticate(request);
    if (!user) {
      void sendUnauthenticated(reply);
      return false;
    }
    return true;
  };

  /** 读取插件压缩包上传并在内存中解成 bundle 文件集合；支持 ZIP、RAR、TAR、TAR.GZ。 */
  const readArchiveUpload = async (
    request: FastifyRequest,
    reply: FastifyReply,
    user: LocalActor,
  ) => {
    const settings = await options.settings.getInstanceSettings(
      user,
      user.instanceId,
    );
    const maxBytes = settings.pluginZipMaxBytes;
    const tooLargeMessage = `插件压缩包超过 ${Math.round(maxBytes / 1_048_576)} MB 上限。`;
    let upload: Awaited<ReturnType<FastifyRequest["file"]>>;
    try {
      upload = await request.file({
        limits: { files: 1, fileSize: maxBytes },
      });
    } catch (error) {
      request.log.warn({ err: error }, "plugin archive upload failed");
      const tooLarge =
        error instanceof Error &&
        "statusCode" in error &&
        (error as { statusCode?: unknown }).statusCode === 413;
      sendError(
        reply,
        "invalid_request",
        tooLarge ? tooLargeMessage : "插件压缩包上传失败。",
        tooLarge ? 413 : 400,
      );
      return null;
    }
    if (!upload) {
      sendError(reply, "invalid_request", "请选择插件压缩包。", 400);
      return null;
    }
    const label = upload.filename?.trim() || "plugin.zip";
    try {
      const files = await readArchiveBundleFiles({
        stream: upload.file,
        maxBytes,
      });
      if (upload.file.truncated) {
        sendError(reply, "invalid_request", tooLargeMessage, 413);
        return null;
      }
      return { files, label };
    } catch (error) {
      if (upload.file.truncated) {
        sendError(reply, "invalid_request", tooLargeMessage, 413);
        return null;
      }
      if (error instanceof BundleSourceError) {
        sendError(
          reply,
          "invalid_request",
          error.message,
          error.reason === "too_large" ? 413 : 400,
        );
        return null;
      }
      request.log.warn({ err: error }, "plugin archive read failed");
      sendError(
        reply,
        "invalid_request",
        "插件压缩包无法解压，请确认压缩包完整。",
        400,
      );
      return null;
    }
  };

  app.get("/api/plugins", async (request, reply) => {
    const user = await options.localAccess.authenticate(request);
    if (!user) return sendUnauthenticated(reply);
    const settings = await options.settings.getInstanceSettings(
      user,
      user.instanceId,
    );
    return reply.code(200).send({
      plugins: await options.registry.list({
        maxFields: settings.pluginCardMaxFields,
        maxValueCharacters: settings.pluginCardFieldValueMaxChars,
      }),
    });
  });

  app.get("/api/plugins/themes", async (request, reply) => {
    const user = await options.localAccess.authenticate(request);
    if (!user) return sendUnauthenticated(reply);
    const themes = await options.registry.listThemes();
    return reply.code(200).send(pluginThemesResponseSchema.parse({ themes }));
  });

  // GET /api/plugins/market-sources — 外部市场源快照（Claude Code / Pi / DSH）
  app.get("/api/plugins/market-sources", async (request, reply) => {
    const user = await options.localAccess.authenticate(request);
    if (!user) return sendUnauthenticated(reply);
    const service = options.marketSources;
    if (!service) {
      return sendError(
        reply,
        "service_unavailable",
        "没有配置外部插件市场源（KENFUTWORK_PLUGIN_MARKET_SOURCES）。",
        503,
      );
    }
    const { refresh } =
      (request.query as Record<string, string> | undefined) ?? {};
    const sources = await service.list({
      refresh: refresh === "1" || refresh === "true",
    });
    return reply
      .code(200)
      .send(pluginMarketSourcesResponseSchema.parse({ sources }));
  });

  // POST /api/plugins/market-sources/validate — 校验外部插件市场清单地址（不落盘）
  app.post("/api/plugins/market-sources/validate", async (request, reply) => {
    const user = await options.localAccess.authenticate(request);
    if (!user) return sendUnauthenticated(reply);
    const service = options.marketSources;
    if (!service) {
      return sendError(
        reply,
        "service_unavailable",
        "外部插件市场源未装配，请重启应用。",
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
      const probed = await service.probe(parsed.data.url);
      return reply.code(200).send(
        marketSourceValidateResponseSchema.parse({
          url: probed.url,
          name: probed.name,
          description: probed.description,
          count: probed.entries.length,
          kind: probed.kind,
        }),
      );
    } catch (error) {
      return sendError(
        reply,
        "plugin_source_failed",
        error instanceof Error ? error.message : "市场清单校验失败。",
        400,
      );
    }
  });

  // 只校验不安装：让 UI 在用户点「安装」前就能看到门禁结论
  app.post("/api/plugins/inspect", async (request, reply) => {
    const user = await options.localAccess.authenticate(request);
    if (!user) return sendUnauthenticated(reply);

    const parsed = pluginInspectRequestSchema.safeParse(request.body);
    if (!parsed.success) {
      return sendError(reply, "invalid_request", "请求参数不合法。", 400);
    }
    try {
      const result = await options.registry.inspect(parsed.data);
      return reply.code(200).send(pluginInspectResponseSchema.parse(result));
    } catch (error) {
      request.log.warn({ err: error }, "plugin inspect failed");
      return sendError(
        reply,
        "plugin_source_failed",
        error instanceof Error ? error.message : "无法获取插件来源。",
        502,
      );
    }
  });

  app.post("/api/plugins/install", async (request, reply) => {
    if (!(await requireAccess(request, reply))) return reply;

    const body = (request.body ?? {}) as Record<string, unknown>;
    const parsed =
      "builtin" in body
        ? pluginInstallBuiltinRequestSchema.safeParse(request.body)
        : pluginInstallRequestSchema.safeParse(request.body);
    if (!parsed.success) {
      return sendError(reply, "invalid_request", "请求参数不合法。", 400);
    }
    try {
      const result = await options.registry.install(parsed.data);
      return reply.code(201).send(pluginInstallResponseSchema.parse(result));
    } catch (error) {
      if (error instanceof PluginRegistryError) {
        if (error.report) {
          return reply.code(422).send({
            error: { code: "plugin_incompatible", message: error.message },
            report: error.report,
          });
        }
        const status = error.code === "system_plugin" ? 403 : 400;
        return sendError(reply, error.code, error.message, status);
      }
      request.log.error({ err: error }, "plugin install failed");
      return sendError(reply, "install_failed", "安装失败。", 500);
    }
  });

  // 上传压缩包插件包（兼容路径 inspect-zip）：在服务端解压后走同一兼容性门禁，只校验不落盘。
  app.post("/api/plugins/inspect-zip", async (request, reply) => {
    const user = await options.localAccess.authenticate(request);
    if (!user) return sendUnauthenticated(reply);
    const upload = await readArchiveUpload(request, reply, user);
    if (!upload) return reply;
    try {
      const result = options.registry.inspectBundle(upload);
      return reply.code(200).send(pluginInspectResponseSchema.parse(result));
    } catch (error) {
      request.log.warn({ err: error }, "plugin archive inspect failed");
      return sendError(
        reply,
        "invalid_request",
        error instanceof Error ? error.message : "插件压缩包校验失败。",
        400,
      );
    }
  });

  // 上传压缩包插件包到本机安装（兼容路径 install-zip）：解压校验通过后才落盘装载，生命周期脚本一律拒绝。
  app.post("/api/plugins/install-zip", async (request, reply) => {
    const user = await options.localAccess.authenticate(request);
    if (!user) return sendUnauthenticated(reply);
    const upload = await readArchiveUpload(request, reply, user);
    if (!upload) return reply;
    try {
      const result = await options.registry.installBundle({
        ...upload,
        allowLifecycleScripts: false,
      });
      return reply.code(201).send(pluginInstallResponseSchema.parse(result));
    } catch (error) {
      if (error instanceof PluginRegistryError) {
        if (error.report) {
          return reply.code(422).send({
            error: { code: "plugin_incompatible", message: error.message },
            report: error.report,
          });
        }
        const status = error.code === "system_plugin" ? 403 : 400;
        return sendError(reply, error.code, error.message, status);
      }
      request.log.error({ err: error }, "plugin archive install failed");
      return sendError(reply, "install_failed", "安装失败。", 500);
    }
  });

  // GET /api/plugins/sandbox-bundles?canvasId=… — 列出工作目录里的插件 bundle 候选
  // 「从工作目录安装」从 Agent 的授权目录发现插件 bundle。
  app.get<{ Querystring: { canvasId?: string; taskId?: string } }>(
    "/api/plugins/sandbox-bundles",
    async (request, reply) => {
      const user = await options.localAccess.authenticate(request);
      if (!user) return sendUnauthenticated(reply);
      const target = workDirectoryTargetSchema.safeParse(request.query);
      if (!target.success)
        return sendError(
          reply,
          "invalid_request",
          "请明确提供 Task 或可视化 Canvas 身份。",
          400,
        );
      try {
        const directory = await resolveWorkDirectoryTarget(
          options,
          user,
          target.data,
        );
        const bundles = directory.scope
          ? await listScopedPluginBundles(directory.scope)
          : listSandboxPluginBundles(directory.rootDirectory);
        return reply
          .code(200)
          .send(sandboxPluginBundleListResponseSchema.parse({ bundles }));
      } catch (error) {
        return sendError(
          reply,
          "invalid_request",
          error instanceof Error ? error.message : "目录读取失败。",
          error && typeof error === "object" && "statusCode" in error
            ? Number(error.statusCode)
            : 400,
        );
      }
    },
  );

  // POST /api/plugins/sandbox-install — 把工作目录里的 bundle 目录安装到本实例
  // 与 /api/plugins/install 同一本机接入门：插件会加载执行第三方代码（本机目录也不例外）
  app.post("/api/plugins/sandbox-install", async (request, reply) => {
    if (!(await requireAccess(request, reply))) return reply;

    const parsed = sandboxPluginInstallRequestSchema.safeParse(request.body);
    if (!parsed.success) {
      return sendError(reply, "invalid_request", "请求参数不合法。", 400);
    }
    const user = await options.localAccess.authenticate(request);
    if (!user) return sendUnauthenticated(reply);

    let directory: Awaited<ReturnType<typeof resolveWorkDirectoryTarget>>;
    let bundleDir: string;
    try {
      const target =
        "taskId" in parsed.data
          ? { taskId: parsed.data.taskId }
          : { canvasId: parsed.data.canvasId };
      directory = await resolveWorkDirectoryTarget(options, user, target);
      bundleDir = directory.scope
        ? await directory.scope.resolvePath(parsed.data.path, "read")
        : resolveInsideRoot(directory.rootDirectory, parsed.data.path);
    } catch (error) {
      return sendError(
        reply,
        "invalid_request",
        error instanceof Error ? error.message : "目录授权不可用。",
        error && typeof error === "object" && "statusCode" in error
          ? Number(error.statusCode)
          : 400,
      );
    }

    try {
      // 本机目录安装：url 传绝对路径（bundle-source 认本地路径），生命周期脚本默认拒绝
      const result = await options.registry.install({
        allowLifecycleScripts: false,
        url: bundleDir,
        ...(directory.scope
          ? { localSource: createScopedBundleSource(directory.scope) }
          : {}),
      });
      // 响应形状与 /api/plugins/install 一致：{installed, report}
      return reply.code(201).send(pluginInstallResponseSchema.parse(result));
    } catch (error) {
      if (error instanceof PluginRegistryError) {
        if (error.report) {
          return reply.code(422).send({
            error: { code: "plugin_incompatible", message: error.message },
            report: error.report,
          });
        }
        const status = error.code === "system_plugin" ? 403 : 400;
        return sendError(reply, error.code, error.message, status);
      }
      request.log.error({ err: error }, "sandbox plugin install failed");
      return sendError(reply, "install_failed", "安装失败。", 500);
    }
  });

  /**
   * 插件自带路由：`/api/plugins/<pluginId>/<path>`。
   *
   * 派发而不是注册到 Fastify：插件可以在运行时装卸，Fastify 的路由表注册后不可撤——
   * 一张每次都现查的派发表才能做到「卸载即失效」。默认要求登录，插件可用
   * `public: true` 显式开放（UI 面板 iframe 带不上 Authorization 头）。
   */
  const dispatchPluginRoute = async (
    request: FastifyRequest,
    reply: FastifyReply,
  ) => {
    const params = request.params as { pluginId?: string; "*"?: string };
    const pluginId = params.pluginId ?? "";
    const routePath = params["*"] ?? "";
    const query = (request.query ?? {}) as Record<string, string>;
    if (!pluginId) {
      return sendError(reply, "invalid_request", "缺少插件 id。", 404);
    }
    const user = await options.localAccess.authenticate(request);
    const instanceId = user
      ? await resolveId(options.localInstance, user)
      : undefined;
    const controller = new AbortController();
    const onAborted = () => controller.abort();
    const onReplyClose = () => {
      if (!reply.raw.writableFinished) {
        controller.abort();
      }
    };
    request.raw.once("aborted", onAborted);
    reply.raw.once("close", onReplyClose);
    const cleanupListeners = () => {
      request.raw.off("aborted", onAborted);
      reply.raw.off("close", onReplyClose);
    };
    const result = await options.registry.dispatchRoute({
      pluginId,
      method: request.method,
      path: routePath,
      query,
      body: request.body,
      headers: request.headers as Record<string, string | undefined>,
      isAuthenticated: Boolean(user),
      signal: controller.signal,
      ...(instanceId ? { instanceId } : {}),
    });
    if (!result) {
      cleanupListeners();
      return sendError(
        reply,
        "plugin_not_found",
        "插件路由不存在（插件可能未安装或未启用）。",
        404,
      );
    }
    for (const [name, value] of Object.entries(result.headers ?? {})) {
      reply.header(name, value);
    }
    if (result.body instanceof Readable) {
      const stream = result.body;
      const destroyOnAbort = () => {
        if (!stream.destroyed) stream.destroy();
      };
      if (controller.signal.aborted) {
        destroyOnAbort();
      } else {
        controller.signal.addEventListener("abort", destroyOnAbort, {
          once: true,
        });
      }
      stream.once("close", () => {
        controller.signal.removeEventListener("abort", destroyOnAbort);
        cleanupListeners();
      });
      if (!result.headers?.["content-type"]) {
        reply.type("application/octet-stream");
      }
      return reply.code(result.status).send(stream);
    }
    cleanupListeners();
    if (typeof result.body === "string") {
      // HTML/文本（面板页面）原样下发；plugin 自管的 content-type
      return reply
        .code(result.status)
        .type(result.headers?.["content-type"] ?? "text/html; charset=utf-8")
        .send(result.body);
    }
    return reply.code(result.status).send(result.body);
  };

  /**
   * 插件静态资源：`/api/plugins/<id>/assets/<path>`（只读、公开）。
   *
   * 面板页面若由插件自带，iframe 可以直接加载这里（无需鉴权头）。仅在清单声明
   * `kenfutwork.assets: true` 时开放；越界/点文件/node_modules/超限一律 404。
   */
  const assetsRouteConfig: FastifyContextConfig & { skipLocalAccess: true } = {
    skipLocalAccess: true,
  };
  app.get(
    "/api/plugins/:pluginId/assets/*",
    // 面板 iframe 直接加载本路由，不带任何鉴权头；声明 skipLocalAccess 才不会被
    // 本机总门拦成 401（否则「面板白屏/报错」）。资源本身只读、只暴露已安装插件
    // 清单内的静态文件，且仅 `assets: true` 时开放。
    { config: assetsRouteConfig },
    async (request, reply) => {
      const params = request.params as { pluginId: string; "*": string };
      const asset = await options.registry.readAsset({
        pluginId: params.pluginId,
        relativePath: params["*"] ?? "",
      });
      if (!asset) {
        return sendError(reply, "plugin_asset_not_found", "资源不存在。", 404);
      }
      const etag = `W/"${asset.content.byteLength}-${createHash("sha1").update(asset.content).digest("hex").slice(0, 16)}"`;
      if (request.headers["if-none-match"] === etag) {
        return reply
          .code(304)
          .header("etag", etag)
          .header("cache-control", "no-cache")
          .send();
      }
      return reply
        .code(200)
        .header("etag", etag)
        .header("cache-control", "no-cache")
        .type(asset.contentType)
        .send(asset.content);
    },
  );

  app.get("/api/plugins/:pluginId/*", dispatchPluginRoute);
  app.post("/api/plugins/:pluginId/*", dispatchPluginRoute);

  app.post("/api/plugins/:id/uninstall", async (request, reply) => {
    if (!(await requireAccess(request, reply))) return reply;
    const { id } = request.params as { id: string };
    try {
      // 引擎托管缝：卸载 flow 插件先清引擎（删容器/卷/镜像；插件代码保留，可二次安装）。
      // 清理失败即取消卸载——卸载后引擎页随之消失，留下的容器就没人能停了。
      const purge = await options.enginePurge?.(id);
      if (purge && !purge.ok) {
        return sendError(
          reply,
          "service_unavailable",
          purge.error ?? "引擎清理失败，已取消卸载。",
          503,
        );
      }
      await options.registry.uninstall(id);
      return reply.code(200).send({ id, installed: false });
    } catch (error) {
      if (error instanceof PluginRegistryError) {
        const status =
          error.code === "system_plugin"
            ? 403
            : error.code === "not_installed"
              ? 404
              : 400;
        return sendError(reply, error.code, error.message, status);
      }
      request.log.error({ err: error }, "plugin uninstall failed");
      return sendError(reply, "uninstall_failed", "卸载失败。", 500);
    }
  });

  app.post("/api/plugins/:id/toggle", async (request, reply) => {
    if (!(await requireAccess(request, reply))) return reply;
    const { id } = request.params as { id: string };
    const body = request.body as { enabled?: unknown } | undefined;
    if (typeof body?.enabled !== "boolean") {
      return sendError(reply, "invalid_request", "enabled 必须是布尔值。", 400);
    }
    try {
      const updated = await options.registry.setEnabled(id, body.enabled);
      return reply.code(200).send(
        pluginToggleResponseSchema.parse({
          id: updated.id,
          installed: true,
          enabled: updated.enabled,
        }),
      );
    } catch (error) {
      if (error instanceof PluginRegistryError) {
        return sendError(
          reply,
          error.code,
          error.message,
          error.code === "not_installed" ? 404 : 400,
        );
      }
      request.log.error({ err: error }, "plugin toggle failed");
      return sendError(reply, "toggle_failed", "切换失败。", 500);
    }
  });

  // 导出产出 bundle 骨架（双声明，两端可装）；不落盘，由客户端决定保存位置
  app.post("/api/plugins/export", async (request, reply) => {
    const user = await options.localAccess.authenticate(request);
    if (!user) return sendUnauthenticated(reply);

    const parsed = pluginExportRequestSchema.safeParse(request.body);
    if (!parsed.success) {
      return sendError(reply, "invalid_request", "请求参数不合法。", 400);
    }
    return reply
      .code(200)
      .send(
        options.registry.exportPlugin(parsed.data.name, parsed.data.format),
      );
  });
}
