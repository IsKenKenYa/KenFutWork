import type {
  GeneratedVideo,
  VideoAsyncPollResult,
  VideoGenerateParams,
  VideoProvider,
} from "../../generation/types.js";
import {
  GenerationError,
  generationHttpError,
} from "../../generation/utils.js";
import { validateInstanceModelExtraBody } from "../request-options.js";
import type { InstanceVideoAdapterOptions } from "../types.js";

const DEFAULT_OPENAI_BASE = "https://api.openai.com/v1";

function extractVideoUrl(payload: Record<string, unknown>): string | undefined {
  if (typeof payload.video_url === "string" && payload.video_url) {
    return payload.video_url;
  }
  if (typeof payload.url === "string" && payload.url) {
    return payload.url;
  }
  const data = payload.data;
  if (Array.isArray(data)) {
    const first = data[0] as Record<string, unknown> | undefined;
    if (typeof first?.url === "string" && first.url) return first.url;
    if (typeof first?.video_url === "string" && first.video_url) {
      return first.video_url;
    }
  }
  const output = payload.output as Record<string, unknown> | undefined;
  if (output && typeof output.url === "string" && output.url) {
    return output.url;
  }
  if (output && typeof output.video_url === "string" && output.video_url) {
    return output.video_url;
  }
  return undefined;
}

function extractTaskId(payload: Record<string, unknown>): string | undefined {
  if (typeof payload.id === "string" && payload.id) return payload.id;
  if (typeof payload.task_id === "string" && payload.task_id) {
    return payload.task_id;
  }
  const data = payload.data as Record<string, unknown> | undefined;
  if (data && !Array.isArray(data)) {
    if (typeof data.id === "string" && data.id) return data.id;
    if (typeof data.task_id === "string" && data.task_id) return data.task_id;
  }
  return undefined;
}

function extractErrorMessage(payload: Record<string, unknown>): string {
  const err = payload.error;
  if (typeof err === "string" && err.trim()) return err.trim();
  if (err && typeof err === "object" && "message" in err) {
    const message = (err as { message?: unknown }).message;
    if (typeof message === "string" && message.trim()) return message.trim();
  }
  if (typeof payload.message === "string" && payload.message.trim()) {
    return payload.message.trim();
  }
  return "视频生成任务失败";
}

function buildVideoBody(
  params: VideoGenerateParams,
  extraBody: Record<string, unknown> | undefined,
): Record<string, unknown> {
  return {
    ...extraBody,
    model: params.model,
    prompt: params.prompt,
    ...(params.duration !== undefined
      ? { seconds: String(params.duration), duration: params.duration }
      : {}),
    ...(params.resolution ? { resolution: params.resolution } : {}),
    ...(params.aspectRatio ? { aspect_ratio: params.aspectRatio } : {}),
    ...(params.inputImages?.length
      ? {
          input_reference: params.inputImages[0],
          image_urls: params.inputImages,
        }
      : {}),
    ...(params.enableAudio !== undefined
      ? { enable_audio: params.enableAudio }
      : {}),
  };
}

/**
 * OpenAI 兼容视频适配器（支持 `/v1/videos` 异步提交/轮询与同步直出中转站，并透传模型级 `extraBody`）。
 */
export function createInstanceVideoProvider(
  options: InstanceVideoAdapterOptions,
): VideoProvider {
  const baseUrl = (options.credentials.baseUrl ?? DEFAULT_OPENAI_BASE).replace(
    /\/+$/,
    "",
  );
  const modelExtraBodies = new Map<string, Record<string, unknown>>();
  for (const model of options.models) {
    if (model.extraBody) {
      validateInstanceModelExtraBody(model.extraBody);
      modelExtraBodies.set(model.id, model.extraBody);
    }
  }

  const requestJson = async (
    url: string,
    init: RequestInit,
  ): Promise<Record<string, unknown>> => {
    const response = await fetch(url, {
      ...init,
      headers: {
        ...options.credentials.headers,
        Authorization: `Bearer ${options.credentials.apiKey}`,
        ...(init.headers as Record<string, string> | undefined),
      },
    });
    const parsed = (await response.json().catch(() => null)) as Record<
      string,
      unknown
    > | null;
    if (!response.ok) {
      const msg = parsed
        ? extractErrorMessage(parsed)
        : `HTTP ${response.status}`;
      throw generationHttpError("openai-compatible", response, msg);
    }
    if (!parsed || typeof parsed !== "object") {
      throw new GenerationError(
        "openai-compatible",
        "api_error",
        "视频接口返回了非 JSON 响应。",
      );
    }
    return parsed;
  };

  return {
    name: "openai-compatible",
    models: options.models.map((m) => ({
      id: m.id,
      displayName: m.name,
      description: "BYOK OpenAI-compatible video model",
      capabilities: {
        textToVideo: true,
        imageToVideo: true,
      },
      limits: {},
    })),
    async generate(params: VideoGenerateParams): Promise<GeneratedVideo> {
      const payload = await requestJson(`${baseUrl}/videos`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(
          buildVideoBody(params, modelExtraBodies.get(params.model)),
        ),
        ...(params.signal ? { signal: params.signal } : {}),
      });
      const videoUrl = extractVideoUrl(payload);
      if (!videoUrl) {
        const taskId = extractTaskId(payload);
        throw new GenerationError(
          "openai-compatible",
          "invalid_input",
          taskId
            ? `该中转站返回了异步任务句柄（${taskId}），请将此模型的执行方式设为「自动」或「异步轮询」。`
            : "视频接口未返回视频链接，请确认该中转站是否需使用异步轮询或自定义媒体驱动。",
        );
      }
      return {
        url: videoUrl,
        mimeType: "video/mp4",
        width: 1280,
        height: 720,
        durationSeconds: params.duration ?? 5,
      };
    },
    async startAsync(
      params: VideoGenerateParams,
    ): Promise<{ providerJobId: string }> {
      const payload = await requestJson(`${baseUrl}/videos`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(
          buildVideoBody(params, modelExtraBodies.get(params.model)),
        ),
        ...(params.signal ? { signal: params.signal } : {}),
      });
      const immediateUrl = extractVideoUrl(payload);
      if (immediateUrl) {
        return { providerJobId: `sync-url:${immediateUrl}` };
      }
      const taskId = extractTaskId(payload);
      if (!taskId) {
        throw new GenerationError(
          "openai-compatible",
          "api_error",
          "视频异步接口未返回任务 ID，请检查网关协议或改用自定义媒体驱动。",
        );
      }
      return { providerJobId: taskId };
    },
    async pollAsync(providerJobId: string): Promise<VideoAsyncPollResult> {
      if (providerJobId.startsWith("sync-url:")) {
        return {
          state: "succeeded",
          videoUrl: providerJobId.slice("sync-url:".length),
        };
      }
      const payload = await requestJson(
        `${baseUrl}/videos/${encodeURIComponent(providerJobId)}`,
        { method: "GET" },
      );
      const rawStatus =
        typeof payload.status === "string"
          ? payload.status.toLowerCase()
          : typeof (payload.data as Record<string, unknown> | undefined)
                ?.status === "string"
            ? String(
                (payload.data as Record<string, unknown>).status,
              ).toLowerCase()
            : "";
      if (
        rawStatus === "failed" ||
        rawStatus === "error" ||
        rawStatus === "cancelled" ||
        rawStatus === "canceled"
      ) {
        return { state: "failed", errorMessage: extractErrorMessage(payload) };
      }
      const url = extractVideoUrl(payload);
      if (
        url &&
        (!rawStatus ||
          rawStatus === "completed" ||
          rawStatus === "succeeded" ||
          rawStatus === "success" ||
          rawStatus === "done")
      ) {
        return { state: "succeeded", videoUrl: url };
      }
      if (
        rawStatus === "completed" ||
        rawStatus === "succeeded" ||
        rawStatus === "success" ||
        rawStatus === "done"
      ) {
        return {
          state: "failed",
          errorMessage: "视频任务已完成但未返回可下载的视频地址。",
        };
      }
      return { state: "in_progress" };
    },
  };
}
