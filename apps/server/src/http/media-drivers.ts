import {
  AGENT_GOVERNANCE_LIMITS,
  applicationErrorResponseSchema,
  mediaDriverAgentChatRequestSchema,
  mediaDriverAgentChatResponseSchema,
  mediaDriverConnectionParamsSchema,
  mediaDriverConnectionResponseSchema,
  mediaDriverConnectionSaveResponseSchema,
  mediaDriverConnectionSaveSchema,
  mediaDriverCredentialsResponseSchema,
  mediaDriverEnabledRequestSchema,
  mediaDriverFetchUrlRequestSchema,
  mediaDriverFetchUrlResponseSchema,
  mediaDriverIdParamsSchema,
  mediaDriverInstallRequestSchema,
  mediaDriverInstallResponseSchema,
  mediaDriverListResponseSchema,
  mediaDriverPreviewRequestSchema,
  mediaDriverPreviewResponseSchema,
  mediaDriverRemoveResponseSchema,
  mediaDriverRevisionRequestSchema,
  mediaDriverSourceResponseSchema,
  mediaDriverTestRequestSchema,
  mediaDriverTestResponseSchema,
  mediaDriverUpdateRequestSchema,
  mediaDriverVersionListResponseSchema,
  mediaDriverVersionParamsSchema,
} from "@kenfutwork/shared";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { BrowserService } from "../features/browser/fetch-page.js";
import type { LocalAccessVerifier } from "../features/local-access/types.js";
import type { LocalActor } from "../features/local-instance/types.js";
import {
  fetchMediaDriverFromUrl,
  runMediaDriverAgentChat,
} from "../features/media-drivers/agent.js";
import {
  isMediaDriverStorageFailure,
  MediaDriverRegistryError,
} from "../features/media-drivers/errors.js";
import { MediaDriverFileError } from "../features/media-drivers/preview.js";
import type { MediaDriverService } from "../features/media-drivers/service.js";
import {
  type ModelProviderService,
  ModelProviderServiceError,
} from "../features/model-providers/model-provider-service.js";
import { isZodError } from "./zod-error.js";

export async function registerMediaDriverRoutes(
  app: FastifyInstance,
  deps: {
    localAccess: LocalAccessVerifier;
    mediaDrivers: MediaDriverService;
    modelProviders?: ModelProviderService;
    browser?: BrowserService;
    webSearch?: (query: string) => Promise<string>;
  },
) {
  const guarded =
    (
      status: number,
      operation: (
        actor: LocalActor,
        request: FastifyRequest,
      ) => Promise<unknown>,
    ) =>
    async (request: FastifyRequest, reply: FastifyReply) => {
      reply.header("cache-control", "no-store");
      const actor = await deps.localAccess.authenticate(request);
      if (!actor)
        return reply.code(401).send({
          error: { code: "unauthorized", message: "请重新连接本机实例" },
        });
      try {
        return reply.code(status).send(await operation(actor, request));
      } catch (error) {
        if (
          error instanceof MediaDriverFileError ||
          error instanceof MediaDriverRegistryError
        )
          return reply.code(error.statusCode).send(
            applicationErrorResponseSchema.parse({
              error: { code: error.code, message: error.message },
            }),
          );
        if (isZodError(error))
          return reply.code(400).send(
            applicationErrorResponseSchema.parse({
              error: {
                code: "invalid_request",
                message: "请检查供应商请求字段",
              },
            }),
          );
        if (isMediaDriverStorageFailure(error))
          return reply.code(503).send(
            applicationErrorResponseSchema.parse({
              error: {
                code: "media_driver_storage_error",
                message: "供应商文件处理失败，请检查应用数据目录",
              },
            }),
          );
        throw error;
      }
    };
  // JSON 转义最多将每字节编码为六字符；文件预算仍由运行期设置检查。
  const fileOptions = {
    bodyLimit: AGENT_GOVERNANCE_LIMITS.mediaDriverMaxSourceBytes.max * 6,
  };
  app.get(
    "/api/media-drivers",
    guarded(200, async (actor) =>
      mediaDriverListResponseSchema.parse({
        drivers: await deps.mediaDrivers.listInstalled(actor),
      }),
    ),
  );
  app.post(
    "/api/media-drivers/fetch-url",
    guarded(200, async (actor, request) => {
      const input = mediaDriverFetchUrlRequestSchema.parse(request.body);
      const maxBytes = await deps.mediaDrivers.maxSourceBytes(actor);
      return mediaDriverFetchUrlResponseSchema.parse(
        await fetchMediaDriverFromUrl(input.url, maxBytes),
      );
    }),
  );
  app.post(
    "/api/media-drivers/agent/chat",
    fileOptions,
    async (request, reply) => {
      reply.header("cache-control", "no-store");
      const actor = await deps.localAccess.authenticate(request);
      if (!actor) {
        return reply.code(401).send({
          error: { code: "unauthorized", message: "请重新连接本机实例" },
        });
      }
      if (!deps.modelProviders) {
        return reply.code(503).send(
          applicationErrorResponseSchema.parse({
            error: {
              code: "media_driver_storage_error",
              message: "当前服务端未装配模型供应商服务，无法启动驱动分析助手。",
            },
          }),
        );
      }
      let input: ReturnType<typeof mediaDriverAgentChatRequestSchema.parse>;
      try {
        input = mediaDriverAgentChatRequestSchema.parse(request.body);
      } catch (error) {
        if (isZodError(error)) {
          return reply.code(400).send(
            applicationErrorResponseSchema.parse({
              error: {
                code: "invalid_request",
                message: "请检查供应商请求字段",
              },
            }),
          );
        }
        throw error;
      }

      const wantsSse = request.headers.accept?.includes("text/event-stream");
      const controller = new AbortController();
      const onDisconnect = () => {
        if (!reply.raw.writableEnded) {
          controller.abort();
        }
      };
      const socket = request.raw.socket;
      reply.raw.once("close", onDisconnect);
      socket?.once("close", onDisconnect);

      if (!wantsSse) {
        try {
          const response = mediaDriverAgentChatResponseSchema.parse(
            await runMediaDriverAgentChat({
              actor,
              input,
              modelProviders: deps.modelProviders,
              mediaDrivers: deps.mediaDrivers,
              browser: deps.browser,
              webSearch: deps.webSearch,
              signal: controller.signal,
            }),
          );
          return reply.code(200).send(response);
        } catch (error) {
          if (
            error instanceof MediaDriverFileError ||
            error instanceof MediaDriverRegistryError ||
            error instanceof ModelProviderServiceError
          ) {
            return reply.code(error.statusCode).send(
              applicationErrorResponseSchema.parse({
                error: { code: error.code, message: error.message },
              }),
            );
          }
          if (isMediaDriverStorageFailure(error)) {
            return reply.code(503).send(
              applicationErrorResponseSchema.parse({
                error: {
                  code: "media_driver_storage_error",
                  message: "供应商文件处理失败，请检查应用数据目录",
                },
              }),
            );
          }
          throw error;
        } finally {
          reply.raw.off("close", onDisconnect);
          socket?.off("close", onDisconnect);
        }
      }

      reply.hijack();
      for (const [key, value] of Object.entries(reply.getHeaders())) {
        if (value !== undefined) reply.raw.setHeader(key, value);
      }
      reply.raw.writeHead(200, {
        "content-type": "text/event-stream; charset=utf-8",
        "cache-control": "no-cache, no-transform",
        connection: "keep-alive",
        "x-accel-buffering": "no",
      });
      reply.raw.write(": connected\n\n");

      const keepAlive = setInterval(() => {
        if (reply.raw.writableEnded || reply.raw.destroyed) return;
        reply.raw.write(": keepalive\n\n");
      }, 10_000);
      keepAlive.unref();

      const writeSse = (event: string, data: unknown) => {
        if (reply.raw.writableEnded || reply.raw.destroyed) return;
        reply.raw.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
      };

      try {
        const result = mediaDriverAgentChatResponseSchema.parse(
          await runMediaDriverAgentChat({
            actor,
            input,
            modelProviders: deps.modelProviders,
            mediaDrivers: deps.mediaDrivers,
            browser: deps.browser,
            webSearch: deps.webSearch,
            signal: controller.signal,
            onEvent: (event) => {
              if (event.type === "delta") {
                writeSse("delta", { text: event.text });
              } else if (event.type === "tool") {
                writeSse("tool", { event: event.event });
              } else if (event.type === "preview") {
                writeSse("preview", {
                  generatedSource: event.generatedSource,
                  preview: event.preview,
                });
              }
            },
          }),
        );
        writeSse("done", result);
      } catch (error) {
        if (!controller.signal.aborted) {
          const message =
            error instanceof Error ? error.message : "助手调用失败，请重试。";
          writeSse("error", { message });
        }
      } finally {
        clearInterval(keepAlive);
        reply.raw.off("close", onDisconnect);
        socket?.off("close", onDisconnect);
        if (!reply.raw.writableEnded) {
          reply.raw.end();
        }
      }
      return reply;
    },
  );
  app.post(
    "/api/media-drivers/preview",
    fileOptions,
    guarded(200, async (actor, request) => {
      const input = mediaDriverPreviewRequestSchema.parse(request.body);
      const { compiledCode: _compiledCode, ...preview } =
        await deps.mediaDrivers.preview(actor, input.source);
      return mediaDriverPreviewResponseSchema.parse(preview);
    }),
  );
  app.post(
    "/api/media-drivers",
    fileOptions,
    guarded(201, async (actor, request) =>
      mediaDriverInstallResponseSchema.parse(
        await deps.mediaDrivers.install(
          actor,
          mediaDriverInstallRequestSchema.parse(request.body),
        ),
      ),
    ),
  );
  app.get(
    "/api/media-drivers/:driverId/versions",
    guarded(200, async (actor, request) => {
      const { driverId } = mediaDriverIdParamsSchema.parse(request.params);
      return mediaDriverVersionListResponseSchema.parse(
        await deps.mediaDrivers.versions(actor, driverId),
      );
    }),
  );
  app.post(
    "/api/media-drivers/:driverId/versions",
    fileOptions,
    guarded(201, async (actor, request) => {
      const { driverId } = mediaDriverIdParamsSchema.parse(request.params);
      return mediaDriverInstallResponseSchema.parse(
        await deps.mediaDrivers.update(
          actor,
          driverId,
          mediaDriverUpdateRequestSchema.parse(request.body),
        ),
      );
    }),
  );
  app.patch(
    "/api/media-drivers/:driverId",
    guarded(200, async (actor, request) => {
      const { driverId } = mediaDriverIdParamsSchema.parse(request.params);
      return mediaDriverInstallResponseSchema.parse(
        await deps.mediaDrivers.setEnabled(
          actor,
          driverId,
          mediaDriverEnabledRequestSchema.parse(request.body),
        ),
      );
    }),
  );
  app.delete(
    "/api/media-drivers/:driverId",
    guarded(200, async (actor, request) => {
      const { driverId } = mediaDriverIdParamsSchema.parse(request.params);
      return mediaDriverRemoveResponseSchema.parse(
        await deps.mediaDrivers.remove(
          actor,
          driverId,
          mediaDriverRevisionRequestSchema.parse(request.body),
        ),
      );
    }),
  );
  app.post(
    "/api/media-drivers/:driverId/test",
    guarded(200, async (actor, request) => {
      const { driverId } = mediaDriverIdParamsSchema.parse(request.params);
      const input = mediaDriverTestRequestSchema.parse(request.body);
      return mediaDriverTestResponseSchema.parse(
        await deps.mediaDrivers.testRun(actor, driverId, input),
      );
    }),
  );
  app.get(
    "/api/media-drivers/:driverId/versions/:versionId/source",
    guarded(200, async (actor, request) => {
      const { driverId, versionId } = mediaDriverVersionParamsSchema.parse(
        request.params,
      );
      return mediaDriverSourceResponseSchema.parse(
        await deps.mediaDrivers.source(actor, driverId, versionId),
      );
    }),
  );
  app.get(
    "/api/media-drivers/:driverId/connections/:providerId",
    guarded(200, async (actor, request) => {
      const { driverId, providerId } = mediaDriverConnectionParamsSchema.parse(
        request.params,
      );
      return mediaDriverConnectionResponseSchema.parse(
        await deps.mediaDrivers.connection(actor, driverId, providerId),
      );
    }),
  );
  app.put(
    "/api/media-drivers/:driverId/connections/:providerId",
    guarded(200, async (actor, request) => {
      const { driverId, providerId } = mediaDriverConnectionParamsSchema.parse(
        request.params,
      );
      return mediaDriverConnectionSaveResponseSchema.parse(
        await deps.mediaDrivers.saveConnection(
          actor,
          driverId,
          providerId,
          mediaDriverConnectionSaveSchema.parse(request.body),
        ),
      );
    }),
  );
  app.get(
    "/api/media-drivers/:driverId/connections/:providerId/credentials",
    guarded(200, async (actor, request) => {
      const { driverId, providerId } = mediaDriverConnectionParamsSchema.parse(
        request.params,
      );
      return mediaDriverCredentialsResponseSchema.parse(
        await deps.mediaDrivers.connectionCredentials(
          actor,
          driverId,
          providerId,
        ),
      );
    }),
  );
}
