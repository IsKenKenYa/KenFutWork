import {
  type MediaDriverInput,
  type MediaDriverMaterial,
  type MediaDriverOutput,
  type MediaDriverParameterValue,
  type MediaDriverVersion,
  mediaDriverQueryResultSchema,
  mediaDriverSubmitResultSchema,
} from "@kenfutwork/shared";
import type {
  GeneratedImage,
  GeneratedVideo,
  ImageAsyncPollResult,
  ImageGenerateParams,
  ImageProvider,
  VideoAsyncPollResult,
  VideoGenerateParams,
  VideoProvider,
} from "../../generation/types.js";
import { GenerationError } from "../../generation/utils.js";
import {
  executeMediaDriverMethod,
  type MediaDriverMaterialSource,
} from "./runner.js";

export interface MediaDriverExecutionContext {
  driverId: string;
  installationId: string;
  version: MediaDriverVersion;
  compiledCode: string;
  connectionValues: Record<string, string>;
  connectionSecrets: Record<string, string>;
  credentialOrigins: string[];
  frozenParameters: Record<string, MediaDriverParameterValue>;
  modelId: string;
  governance?:
    | {
        timeoutMs?: number | undefined;
        requestTimeoutMs?: number | undefined;
        maxRequests?: number | undefined;
        maxResponseBytes?: number | undefined;
      }
    | undefined;
}

function driverError(err: {
  code: string;
  message: string;
  status?: number | undefined;
  retryAfter?: string | undefined;
}): GenerationError {
  const mappedCode =
    err.code === "invalid_input" ||
    err.code === "unsupported_parameter" ||
    err.code === "unsupported_input" ||
    err.code === "auth_error" ||
    err.code === "rate_limited"
      ? err.code
      : "provider_error";
  return new GenerationError("media-driver", mappedCode, err.message, {
    ...(err.status !== undefined ? { statusCode: err.status } : {}),
    ...(err.retryAfter !== undefined ? { retryAfter: err.retryAfter } : {}),
  });
}

function collectMaterials(
  inputImages?: readonly string[],
  inputVideo?: string,
  maskUrl?: string,
): {
  materials: MediaDriverMaterial[];
  sources: MediaDriverMaterialSource[];
} {
  const materials: MediaDriverMaterial[] = [];
  const sources: MediaDriverMaterialSource[] = [];
  (inputImages ?? []).forEach((src, index) => {
    const id = `image_${index}`;
    materials.push({ id, kind: "image", role: "reference" });
    sources.push({ id, kind: "image", role: "reference", source: src });
  });
  if (maskUrl) {
    const id = "mask_0";
    materials.push({ id, kind: "image", role: "mask" });
    sources.push({ id, kind: "image", role: "mask", source: maskUrl });
  }
  if (inputVideo) {
    const id = "video_0";
    materials.push({ id, kind: "video", role: "reference" });
    sources.push({ id, kind: "video", role: "reference", source: inputVideo });
  }
  return { materials, sources };
}

function buildImageDriverInput(
  params: ImageGenerateParams,
  frozenParameters: Record<string, MediaDriverParameterValue>,
): { input: MediaDriverInput; sources: MediaDriverMaterialSource[] } {
  const { materials, sources } = collectMaterials(
    params.inputImages,
    undefined,
    params.maskUrl,
  );
  const parameters: Record<string, MediaDriverParameterValue> = {
    ...frozenParameters,
    ...(params.aspectRatio ? { aspectRatio: params.aspectRatio } : {}),
    ...(params.quality ? { quality: params.quality } : {}),
    ...(params.width !== undefined ? { width: params.width } : {}),
    ...(params.height !== undefined ? { height: params.height } : {}),
    ...(params.outputFormat ? { outputFormat: params.outputFormat } : {}),
  };
  return {
    input: {
      capability: "image",
      model: params.model,
      prompt: params.prompt,
      count: params.count ?? 1,
      parameters,
      materials,
    },
    sources,
  };
}

function buildVideoDriverInput(
  params: VideoGenerateParams,
  frozenParameters: Record<string, MediaDriverParameterValue>,
): { input: MediaDriverInput; sources: MediaDriverMaterialSource[] } {
  const { materials, sources } = collectMaterials(
    params.inputImages,
    params.inputVideo,
  );
  const parameters: Record<string, MediaDriverParameterValue> = {
    ...frozenParameters,
    ...(params.duration !== undefined ? { duration: params.duration } : {}),
    ...(params.resolution ? { resolution: params.resolution } : {}),
    ...(params.aspectRatio ? { aspectRatio: params.aspectRatio } : {}),
    ...(params.enableAudio !== undefined
      ? { enableAudio: params.enableAudio }
      : {}),
  };
  return {
    input: {
      capability: "video",
      model: params.model,
      prompt: params.prompt,
      count: 1,
      parameters,
      materials,
    },
    sources,
  };
}

function mapImageOutputs(
  outputs: readonly MediaDriverOutput[],
): GeneratedImage[] {
  return outputs
    .filter((o) => o.kind === "image")
    .map((o) => ({
      url: o.url,
      mimeType: o.mimeType,
      width: o.width ?? 0,
      height: o.height ?? 0,
    }));
}

function mapVideoOutput(outputs: readonly MediaDriverOutput[]): GeneratedVideo {
  const first = outputs.find((o) => o.kind === "video") ?? outputs[0];
  if (!first) {
    throw new GenerationError(
      "media-driver",
      "provider_error",
      "媒体驱动未返回有效视频产物。",
    );
  }
  return {
    url: first.url,
    mimeType: first.mimeType,
    width: first.width ?? 0,
    height: first.height ?? 0,
    durationSeconds: first.durationSeconds ?? 0,
  };
}

function encodeAsyncToken(
  token: { handle: unknown } | { immediateOutputs: MediaDriverOutput[] },
): string {
  return JSON.stringify(token);
}

function decodeAsyncToken(raw: string): {
  handle?: unknown;
  immediateOutputs?: MediaDriverOutput[];
} {
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      return parsed as {
        handle?: unknown;
        immediateOutputs?: MediaDriverOutput[];
      };
    }
  } catch {
    // fallback treating raw as primitive string handle
  }
  return { handle: raw };
}

export function createMediaDriverImageProvider(
  ctx: MediaDriverExecutionContext,
): ImageProvider {
  const model = ctx.version.manifest.models.find((m) => m.id === ctx.modelId);
  if (model?.capability !== "image") {
    throw new GenerationError(
      "media-driver",
      "invalid_input",
      `媒体驱动 ${ctx.driverId} 未声明图片模型 ${ctx.modelId}。`,
    );
  }
  const hasPrepare = ctx.version.methods.includes("prepareInputs");
  const hasCancel = ctx.version.methods.includes("cancel");
  const isAsync = model.execution === "async";
  let preparedInput: MediaDriverInput | undefined;
  let preparedSources: MediaDriverMaterialSource[] | undefined;

  const runSandbox = <T>(
    method: "prepareInputs" | "submit" | "query" | "cancel",
    arg: unknown,
    materials: MediaDriverMaterialSource[] = [],
    signal?: AbortSignal,
  ) =>
    executeMediaDriverMethod<T>({
      compiledCode: ctx.compiledCode,
      compiledDigest: ctx.version.compiledDigest,
      approvedOrigins: ctx.version.approvedOrigins,
      connectionValues: ctx.connectionValues,
      connectionSecrets: ctx.connectionSecrets,
      credentialOrigins: ctx.credentialOrigins,
      materials,
      method,
      arg,
      ...(ctx.governance?.timeoutMs !== undefined
        ? { timeoutMs: ctx.governance.timeoutMs }
        : {}),
      ...(ctx.governance?.requestTimeoutMs !== undefined
        ? { requestTimeoutMs: ctx.governance.requestTimeoutMs }
        : {}),
      ...(ctx.governance?.maxRequests !== undefined
        ? { maxRequests: ctx.governance.maxRequests }
        : {}),
      ...(ctx.governance?.maxResponseBytes !== undefined
        ? { maxResponseBytes: ctx.governance.maxResponseBytes }
        : {}),
      ...(signal ? { signal } : {}),
    });

  const provider: ImageProvider = {
    name: `driver:${ctx.driverId}`,
    models: [
      {
        id: model.id,
        displayName: model.name,
        description: `${ctx.version.manifest.name} (${model.name})`,
      },
    ],
    ...(isAsync && (model.imageGeneration?.maxOutputs ?? 1) > 1
      ? { supportsAsyncBatch: true as const }
      : {}),
    ...(hasPrepare
      ? {
          async prepareInputs(params: ImageGenerateParams) {
            const built = buildImageDriverInput(params, ctx.frozenParameters);
            const result = await runSandbox<MediaDriverInput | undefined>(
              "prepareInputs",
              built.input,
              built.sources,
              params.signal,
            );
            preparedInput =
              result && typeof result === "object"
                ? { ...built.input, ...result }
                : built.input;
            preparedSources = built.sources;
            return params;
          },
        }
      : {}),
    async generate(params) {
      const built = buildImageDriverInput(params, ctx.frozenParameters);
      const raw = await runSandbox(
        "submit",
        preparedInput ?? built.input,
        preparedSources ?? built.sources,
        params.signal,
      );
      const parsed = mediaDriverSubmitResultSchema.parse(raw);
      if (parsed.state === "failed") throw driverError(parsed.error);
      if (parsed.state !== "succeeded") {
        throw new GenerationError(
          "media-driver",
          "provider_error",
          "同步媒体驱动模型返回了异步 pending 句柄。",
        );
      }
      const images = mapImageOutputs(parsed.outputs);
      if (!images[0]) {
        throw new GenerationError(
          "media-driver",
          "provider_error",
          "媒体驱动未返回图片产物。",
        );
      }
      return images[0];
    },
    async generateMany(params) {
      const built = buildImageDriverInput(params, ctx.frozenParameters);
      const raw = await runSandbox(
        "submit",
        preparedInput ?? built.input,
        preparedSources ?? built.sources,
        params.signal,
      );
      const parsed = mediaDriverSubmitResultSchema.parse(raw);
      if (parsed.state === "failed") throw driverError(parsed.error);
      if (parsed.state !== "succeeded") {
        throw new GenerationError(
          "media-driver",
          "provider_error",
          "同步媒体驱动模型返回了异步 pending 句柄。",
        );
      }
      return mapImageOutputs(parsed.outputs);
    },
    ...(isAsync
      ? {
          async startAsync(params: ImageGenerateParams) {
            const built = buildImageDriverInput(params, ctx.frozenParameters);
            const raw = await runSandbox(
              "submit",
              preparedInput ?? built.input,
              preparedSources ?? built.sources,
              params.signal,
            );
            const parsed = mediaDriverSubmitResultSchema.parse(raw);
            if (parsed.state === "failed") throw driverError(parsed.error);
            if (parsed.state === "succeeded") {
              return {
                providerJobId: encodeAsyncToken({
                  immediateOutputs: parsed.outputs,
                }),
              };
            }
            return {
              providerJobId: encodeAsyncToken({ handle: parsed.handle }),
            };
          },
          async pollAsync(
            providerJobId: string,
          ): Promise<ImageAsyncPollResult> {
            const decoded = decodeAsyncToken(providerJobId);
            if (decoded.immediateOutputs) {
              return {
                state: "succeeded",
                images: mapImageOutputs(decoded.immediateOutputs),
              };
            }
            const raw = await runSandbox("query", decoded.handle);
            const parsed = mediaDriverQueryResultSchema.parse(raw);
            if (parsed.state === "pending") return { state: "in_progress" };
            if (parsed.state === "failed") {
              return { state: "failed", errorMessage: parsed.error.message };
            }
            return {
              state: "succeeded",
              images: mapImageOutputs(parsed.outputs),
            };
          },
          ...(hasCancel
            ? {
                async cancelAsync(providerJobId: string) {
                  const decoded = decodeAsyncToken(providerJobId);
                  if (decoded.immediateOutputs) return;
                  await runSandbox("cancel", decoded.handle);
                },
              }
            : {}),
        }
      : {}),
  };

  return provider;
}

export function createMediaDriverVideoProvider(
  ctx: MediaDriverExecutionContext,
): VideoProvider {
  const model = ctx.version.manifest.models.find((m) => m.id === ctx.modelId);
  if (model?.capability !== "video") {
    throw new GenerationError(
      "media-driver",
      "invalid_input",
      `媒体驱动 ${ctx.driverId} 未声明视频模型 ${ctx.modelId}。`,
    );
  }
  const hasPrepare = ctx.version.methods.includes("prepareInputs");
  const hasCancel = ctx.version.methods.includes("cancel");
  const isAsync = model.execution === "async";
  let preparedInput: MediaDriverInput | undefined;
  let preparedSources: MediaDriverMaterialSource[] | undefined;

  const runSandbox = <T>(
    method: "prepareInputs" | "submit" | "query" | "cancel",
    arg: unknown,
    materials: MediaDriverMaterialSource[] = [],
    signal?: AbortSignal,
  ) =>
    executeMediaDriverMethod<T>({
      compiledCode: ctx.compiledCode,
      compiledDigest: ctx.version.compiledDigest,
      approvedOrigins: ctx.version.approvedOrigins,
      connectionValues: ctx.connectionValues,
      connectionSecrets: ctx.connectionSecrets,
      credentialOrigins: ctx.credentialOrigins,
      materials,
      method,
      arg,
      ...(ctx.governance?.timeoutMs !== undefined
        ? { timeoutMs: ctx.governance.timeoutMs }
        : {}),
      ...(ctx.governance?.requestTimeoutMs !== undefined
        ? { requestTimeoutMs: ctx.governance.requestTimeoutMs }
        : {}),
      ...(ctx.governance?.maxRequests !== undefined
        ? { maxRequests: ctx.governance.maxRequests }
        : {}),
      ...(ctx.governance?.maxResponseBytes !== undefined
        ? { maxResponseBytes: ctx.governance.maxResponseBytes }
        : {}),
      ...(signal ? { signal } : {}),
    });

  return {
    name: `driver:${ctx.driverId}`,
    models: [
      {
        id: model.id,
        displayName: model.name,
        description: `${ctx.version.manifest.name} (${model.name})`,
        ...(model.videoGeneration
          ? { videoGeneration: model.videoGeneration }
          : {}),
        capabilities: {
          textToVideo: true,
          imageToVideo: (model.videoGeneration?.referenceImages ?? 0) > 0,
          videoToVideo: false,
          audio: Boolean(model.videoGeneration?.audio),
        },
        limits: {
          ...(model.videoGeneration?.durations
            ? { allowedDurations: model.videoGeneration.durations }
            : {}),
        },
      },
    ],
    ...(hasPrepare
      ? {
          async prepareInputs(params: VideoGenerateParams) {
            const built = buildVideoDriverInput(params, ctx.frozenParameters);
            const result = await runSandbox<MediaDriverInput | undefined>(
              "prepareInputs",
              built.input,
              built.sources,
              params.signal,
            );
            preparedInput =
              result && typeof result === "object"
                ? { ...built.input, ...result }
                : built.input;
            preparedSources = built.sources;
            return params;
          },
        }
      : {}),
    async generate(params) {
      const built = buildVideoDriverInput(params, ctx.frozenParameters);
      const raw = await runSandbox(
        "submit",
        preparedInput ?? built.input,
        preparedSources ?? built.sources,
        params.signal,
      );
      const parsed = mediaDriverSubmitResultSchema.parse(raw);
      if (parsed.state === "failed") throw driverError(parsed.error);
      if (parsed.state !== "succeeded") {
        throw new GenerationError(
          "media-driver",
          "provider_error",
          "同步媒体驱动视频模型返回了异步 pending 句柄。",
        );
      }
      return mapVideoOutput(parsed.outputs);
    },
    ...(isAsync
      ? {
          async startAsync(params: VideoGenerateParams) {
            const built = buildVideoDriverInput(params, ctx.frozenParameters);
            const raw = await runSandbox(
              "submit",
              preparedInput ?? built.input,
              preparedSources ?? built.sources,
              params.signal,
            );
            const parsed = mediaDriverSubmitResultSchema.parse(raw);
            if (parsed.state === "failed") throw driverError(parsed.error);
            if (parsed.state === "succeeded") {
              return {
                providerJobId: encodeAsyncToken({
                  immediateOutputs: parsed.outputs,
                }),
              };
            }
            return {
              providerJobId: encodeAsyncToken({ handle: parsed.handle }),
            };
          },
          async pollAsync(
            providerJobId: string,
          ): Promise<VideoAsyncPollResult> {
            const decoded = decodeAsyncToken(providerJobId);
            if (decoded.immediateOutputs) {
              return {
                state: "succeeded",
                videoUrl: mapVideoOutput(decoded.immediateOutputs).url,
              };
            }
            const raw = await runSandbox("query", decoded.handle);
            const parsed = mediaDriverQueryResultSchema.parse(raw);
            if (parsed.state === "pending") return { state: "in_progress" };
            if (parsed.state === "failed") {
              return { state: "failed", errorMessage: parsed.error.message };
            }
            return {
              state: "succeeded",
              videoUrl: mapVideoOutput(parsed.outputs).url,
            };
          },
          ...(hasCancel
            ? {
                async cancelAsync(providerJobId: string) {
                  const decoded = decodeAsyncToken(providerJobId);
                  if (decoded.immediateOutputs) return;
                  await runSandbox("cancel", decoded.handle);
                },
              }
            : {}),
        }
      : {}),
  };
}
