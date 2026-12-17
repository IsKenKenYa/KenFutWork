import { randomUUID } from "node:crypto";
import {
  AGENT_GOVERNANCE_DEFAULTS,
  resolveGovernanceEnvOverrides,
} from "@kenfutwork/shared";
import type {
  ImageGenerateParams,
  VideoGenerateParams,
} from "../../generation/types.js";
import {
  GenerationError,
  generationHttpError,
} from "../../generation/utils.js";
import type { InstanceCredentials } from "../types.js";

const DEFAULT_COMFYUI_BASE_URL = "http://127.0.0.1:8188";
const DEFAULT_REQUEST_TIMEOUT_MS =
  AGENT_GOVERNANCE_DEFAULTS.comfyuiRequestTimeoutMs;
const MAX_OUTPUT_DOWNLOAD_BYTES =
  AGENT_GOVERNANCE_DEFAULTS.comfyuiMaxOutputBytes;
const MAX_INPUT_UPLOAD_BYTES = 64 * 1024 * 1024;

export interface ComfyUIOutputArtifact {
  filename: string;
  subfolder?: string;
  type?: string;
}

export interface ComfyUIHistoryEntry {
  status?: {
    status_str?: string;
    completed?: boolean;
    messages?: unknown[];
  };
  outputs?: Record<
    string,
    {
      images?: ComfyUIOutputArtifact[];
      gifs?: ComfyUIOutputArtifact[];
      videos?: ComfyUIOutputArtifact[];
    }
  >;
}

interface ComfyUIQueueResponse {
  queue_running?: unknown[][];
  queue_pending?: unknown[][];
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function parseAspectDimensions(
  aspectRatio: string | undefined,
  explicitWidth?: number,
  explicitHeight?: number,
  defaultWidth = 1024,
  defaultHeight = 1024,
): { width: number; height: number } {
  if (explicitWidth && explicitHeight) {
    return {
      width: Math.max(64, Math.round(explicitWidth)),
      height: Math.max(64, Math.round(explicitHeight)),
    };
  }
  switch (aspectRatio) {
    case "16:9":
      return { width: 1280, height: 720 };
    case "9:16":
      return { width: 720, height: 1280 };
    case "4:3":
      return { width: 1152, height: 896 };
    case "3:4":
      return { width: 896, height: 1152 };
    case "3:2":
      return { width: 1200, height: 800 };
    case "2:3":
      return { width: 800, height: 1200 };
    default:
      return { width: defaultWidth, height: defaultHeight };
  }
}

function parseResolutionDimensions(
  resolution: string | undefined,
  aspectRatio: string | undefined,
): { width: number; height: number } {
  const base =
    resolution === "1080p" ? 1080 : resolution === "480p" ? 480 : 720;
  if (aspectRatio === "9:16") {
    return {
      width: base,
      height: Math.round((base * 16) / 9 / 8) * 8,
    };
  }
  if (aspectRatio === "1:1") {
    return { width: base, height: base };
  }
  return {
    width: Math.round((base * 16) / 9 / 8) * 8,
    height: base,
  };
}

function mimeTypeFromFilename(filename: string, fallback: string): string {
  const lower = filename.toLowerCase();
  if (lower.endsWith(".png")) return "image/png";
  if (lower.endsWith(".jpg") || lower.endsWith(".jpeg")) return "image/jpeg";
  if (lower.endsWith(".webp")) return "image/webp";
  if (lower.endsWith(".gif")) return "image/gif";
  if (lower.endsWith(".mp4")) return "video/mp4";
  if (lower.endsWith(".webm")) return "video/webm";
  return fallback;
}

function extractComfyErrorMessage(entry: ComfyUIHistoryEntry): string {
  const messages = entry.status?.messages;
  if (Array.isArray(messages)) {
    for (const item of messages) {
      if (
        Array.isArray(item) &&
        item[0] === "execution_error" &&
        isPlainRecord(item[1])
      ) {
        const msg = item[1].exception_message;
        if (typeof msg === "string" && msg.trim()) return msg.trim();
      }
    }
  }
  return "ComfyUI 工作流执行失败。";
}

function queueContainsPrompt(
  items: unknown[][] | undefined,
  promptId: string,
): boolean {
  if (!Array.isArray(items)) return false;
  return items.some((entry) => Array.isArray(entry) && entry[1] === promptId);
}

function replacePlaceholders(
  value: unknown,
  vars: Record<string, unknown>,
  usedKeys: Set<string>,
): unknown {
  if (typeof value === "string") {
    const exactMatch = /^\{\{([a-zA-Z0-9_]+)\}\}$/.exec(value);
    if (exactMatch?.[1] && exactMatch[1] in vars) {
      usedKeys.add(exactMatch[1]);
      return vars[exactMatch[1]];
    }
    return value.replace(/\{\{([a-zA-Z0-9_]+)\}\}/g, (full, key: string) => {
      if (!(key in vars)) return full;
      usedKeys.add(key);
      const v = vars[key];
      return v === undefined || v === null ? "" : String(v);
    });
  }
  if (Array.isArray(value)) {
    return value.map((item) => replacePlaceholders(item, vars, usedKeys));
  }
  if (isPlainRecord(value)) {
    return Object.fromEntries(
      Object.entries(value).map(([k, v]) => [
        k,
        replacePlaceholders(v, vars, usedKeys),
      ]),
    );
  }
  return value;
}

function injectWorkflowTemplate(
  template: Record<string, unknown>,
  options: {
    prompt: string;
    model: string;
    width: number;
    height: number;
    batchSize: number;
    seed: number;
    inputImage?: string;
    duration?: number;
    promptNodeId?: string;
    imageNodeId?: string;
  },
): Record<string, unknown> {
  const vars: Record<string, unknown> = {
    prompt: options.prompt,
    model: options.model,
    width: options.width,
    height: options.height,
    batch_size: options.batchSize,
    seed: options.seed,
    ...(options.inputImage !== undefined
      ? { input_image: options.inputImage }
      : {}),
    ...(options.duration !== undefined ? { duration: options.duration } : {}),
  };
  const usedKeys = new Set<string>();
  const cloned = replacePlaceholders(structuredClone(template), vars, usedKeys);
  if (!isPlainRecord(cloned)) {
    throw new GenerationError(
      "comfyui",
      "invalid_input",
      "ComfyUI 工作流模板格式无效（必须是节点映射对象）。",
    );
  }

  // 若模板未显式使用 {{prompt}} 占位符，按节点类型注入提示词与分辨率等常用参数。
  if (!usedKeys.has("prompt")) {
    const targetNode = options.promptNodeId
      ? cloned[options.promptNodeId]
      : undefined;
    if (isPlainRecord(targetNode) && isPlainRecord(targetNode.inputs)) {
      targetNode.inputs.text = options.prompt;
    } else {
      for (const [nodeId, rawNode] of Object.entries(cloned)) {
        if (!isPlainRecord(rawNode) || !isPlainRecord(rawNode.inputs)) continue;
        const metaTitle = isPlainRecord(rawNode._meta)
          ? String(rawNode._meta.title ?? "").toLowerCase()
          : "";
        if (
          metaTitle.includes("negative") ||
          nodeId.toLowerCase().includes("neg")
        ) {
          continue;
        }
        if (
          rawNode.class_type === "CLIPTextEncode" &&
          typeof rawNode.inputs.text === "string"
        ) {
          rawNode.inputs.text = options.prompt;
          break;
        }
      }
    }
  }

  if (!usedKeys.has("input_image") && options.inputImage) {
    const targetNode = options.imageNodeId
      ? cloned[options.imageNodeId]
      : undefined;
    if (isPlainRecord(targetNode) && isPlainRecord(targetNode.inputs)) {
      targetNode.inputs.image = options.inputImage;
    } else {
      for (const rawNode of Object.values(cloned)) {
        if (!isPlainRecord(rawNode) || !isPlainRecord(rawNode.inputs)) continue;
        if (rawNode.class_type === "LoadImage") {
          rawNode.inputs.image = options.inputImage;
          break;
        }
      }
    }
  }

  if (!usedKeys.has("width") || !usedKeys.has("height")) {
    for (const rawNode of Object.values(cloned)) {
      if (!isPlainRecord(rawNode) || !isPlainRecord(rawNode.inputs)) continue;
      if (
        rawNode.class_type === "EmptyLatentImage" ||
        rawNode.class_type === "EmptySD3LatentImage"
      ) {
        if (!usedKeys.has("width")) rawNode.inputs.width = options.width;
        if (!usedKeys.has("height")) rawNode.inputs.height = options.height;
        if (!usedKeys.has("batch_size")) {
          rawNode.inputs.batch_size = options.batchSize;
        }
        break;
      }
    }
  }

  return cloned;
}

/** ComfyUI REST/工作流 API 客户端，支持本地与带鉴权网关实例。 */
export class ComfyUIClient {
  private readonly baseUrl: string;
  private readonly clientId = randomUUID();
  private readonly requestTimeoutMs: number;
  private readonly maxOutputBytes: number;

  constructor(
    private readonly credentials: InstanceCredentials,
    options?: {
      requestTimeoutMs?: number | undefined;
      maxOutputBytes?: number | undefined;
    },
  ) {
    const envOverrides = resolveGovernanceEnvOverrides(process.env);
    this.requestTimeoutMs =
      options?.requestTimeoutMs ??
      envOverrides.comfyuiRequestTimeoutMs ??
      DEFAULT_REQUEST_TIMEOUT_MS;
    this.maxOutputBytes =
      options?.maxOutputBytes ??
      envOverrides.comfyuiMaxOutputBytes ??
      MAX_OUTPUT_DOWNLOAD_BYTES;
    this.baseUrl = (
      credentials.baseUrl?.trim() || DEFAULT_COMFYUI_BASE_URL
    ).replace(/\/+$/, "");
  }

  private authHeaders(extra?: Record<string, string>): Headers {
    const headers = new Headers(this.credentials.headers);
    const key = this.credentials.apiKey.trim();
    if (key && key.toLowerCase() !== "none") {
      headers.set("Authorization", `Bearer ${key}`);
    }
    if (extra) {
      for (const [name, value] of Object.entries(extra)) {
        headers.set(name, value);
      }
    }
    return headers;
  }

  private async requestJson<T>(
    path: string,
    options: {
      method?: string;
      body?: unknown;
      signal?: AbortSignal;
      timeoutMs?: number;
    } = {},
  ): Promise<T> {
    const headers = this.authHeaders();
    const isForm = options.body instanceof FormData;
    if (isForm) {
      headers.delete("Content-Type");
    } else if (options.body !== undefined) {
      headers.set("Content-Type", "application/json");
    }
    const timeout = AbortSignal.timeout(
      options.timeoutMs ?? this.requestTimeoutMs,
    );
    const signal = options.signal
      ? AbortSignal.any([options.signal, timeout])
      : timeout;
    const response = await fetch(`${this.baseUrl}${path}`, {
      method: options.method ?? "GET",
      headers,
      ...(options.body === undefined
        ? {}
        : {
            body: isForm
              ? (options.body as FormData)
              : JSON.stringify(options.body),
          }),
      signal,
      redirect: "error",
    });
    const text = await response.text();
    let parsed: unknown = null;
    if (text) {
      try {
        parsed = JSON.parse(text);
      } catch {
        parsed = text;
      }
    }
    if (!response.ok) {
      const detail = isPlainRecord(parsed)
        ? String(parsed.error ?? parsed.message ?? response.statusText)
        : typeof parsed === "string"
          ? parsed
          : response.statusText;
      throw generationHttpError(
        "comfyui",
        response,
        `ComfyUI API 错误 ${response.status}: ${detail}`,
      );
    }
    return (parsed ?? {}) as T;
  }

  async uploadImage(source: string, signal?: AbortSignal): Promise<string> {
    if (!source.startsWith("data:") && !/^https?:\/\//i.test(source)) {
      return source;
    }
    let bytes: Buffer;
    let mimeType = "image/png";
    if (source.startsWith("data:")) {
      const comma = source.indexOf(",");
      const match = /^data:([^;,]+);base64$/i.exec(source.slice(0, comma));
      if (!match) {
        throw new GenerationError(
          "comfyui",
          "invalid_input",
          "ComfyUI 参考图 data URL 格式无效。",
        );
      }
      mimeType = match[1] ?? "image/png";
      bytes = Buffer.from(source.slice(comma + 1), "base64");
    } else {
      const res = await fetch(source, {
        ...(signal ? { signal } : {}),
        redirect: "error",
      });
      if (!res.ok) {
        throw new GenerationError(
          "comfyui",
          "input_fetch_error",
          `读取参考图失败（HTTP ${res.status}）。`,
        );
      }
      mimeType =
        res.headers.get("content-type")?.split(";")[0]?.trim() || mimeType;
      bytes = Buffer.from(await res.arrayBuffer());
    }
    if (bytes.byteLength > MAX_INPUT_UPLOAD_BYTES) {
      throw new GenerationError(
        "comfyui",
        "unsupported_input",
        "ComfyUI 参考图大小不能超过 64MB。",
      );
    }
    const ext =
      mimeType === "image/jpeg"
        ? "jpg"
        : mimeType === "image/webp"
          ? "webp"
          : "png";
    const form = new FormData();
    form.append(
      "image",
      new Blob([new Uint8Array(bytes)], { type: mimeType }),
      `input-${randomUUID()}.${ext}`,
    );
    form.append("overwrite", "true");
    const uploaded = await this.requestJson<{
      name?: string;
      subfolder?: string;
    }>("/upload/image", {
      method: "POST",
      body: form,
      ...(signal ? { signal } : {}),
    });
    if (!uploaded.name) {
      throw new GenerationError(
        "comfyui",
        "provider_error",
        "ComfyUI /upload/image 未返回文件名。",
      );
    }
    return uploaded.subfolder
      ? `${uploaded.subfolder}/${uploaded.name}`
      : uploaded.name;
  }

  buildImageWorkflow(
    params: ImageGenerateParams,
    extraBody?: Record<string, unknown>,
  ): Record<string, unknown> {
    const { width, height } = parseAspectDimensions(
      params.aspectRatio,
      params.width,
      params.height,
    );
    const seed =
      typeof extraBody?.seed === "number"
        ? extraBody.seed
        : Math.floor(Math.random() * 2 ** 31);
    const batchSize = Math.max(1, params.count ?? 1);
    const inputImage = params.inputImages?.[0];
    const ckptName =
      typeof extraBody?.ckptName === "string" && extraBody.ckptName.trim()
        ? extraBody.ckptName.trim()
        : params.model;

    if (isPlainRecord(extraBody?.workflow)) {
      return injectWorkflowTemplate(extraBody.workflow, {
        prompt: params.prompt,
        model: ckptName,
        width,
        height,
        batchSize,
        seed,
        ...(inputImage ? { inputImage } : {}),
        ...(typeof extraBody.promptNodeId === "string"
          ? { promptNodeId: extraBody.promptNodeId }
          : {}),
        ...(typeof extraBody.imageNodeId === "string"
          ? { imageNodeId: extraBody.imageNodeId }
          : {}),
      });
    }

    const negativePrompt =
      typeof extraBody?.negativePrompt === "string"
        ? extraBody.negativePrompt
        : "";
    const workflow: Record<string, unknown> = {
      "1": {
        class_type: "CheckpointLoaderSimple",
        inputs: { ckpt_name: ckptName },
      },
      "2": {
        class_type: "CLIPTextEncode",
        inputs: { text: params.prompt, clip: ["1", 1] },
      },
      "3": {
        class_type: "CLIPTextEncode",
        inputs: { text: negativePrompt, clip: ["1", 1] },
      },
      "4": inputImage
        ? {
            class_type: "LoadImage",
            inputs: { image: inputImage },
          }
        : {
            class_type: "EmptyLatentImage",
            inputs: { width, height, batch_size: batchSize },
          },
      ...(inputImage
        ? {
            "8": {
              class_type: "VAEEncode",
              inputs: { pixels: ["4", 0], vae: ["1", 2] },
            },
          }
        : {}),
      "5": {
        class_type: "KSampler",
        inputs: {
          seed,
          steps: typeof extraBody?.steps === "number" ? extraBody.steps : 20,
          cfg: typeof extraBody?.cfg === "number" ? extraBody.cfg : 7,
          sampler_name:
            typeof extraBody?.samplerName === "string"
              ? extraBody.samplerName
              : "euler",
          scheduler:
            typeof extraBody?.scheduler === "string"
              ? extraBody.scheduler
              : "normal",
          denoise: inputImage ? 0.75 : 1,
          model: ["1", 0],
          positive: ["2", 0],
          negative: ["3", 0],
          latent_image: [inputImage ? "8" : "4", 0],
        },
      },
      "6": {
        class_type: "VAEDecode",
        inputs: { samples: ["5", 0], vae: ["1", 2] },
      },
      "7": {
        class_type: "SaveImage",
        inputs: { filename_prefix: "kenfutwork", images: ["6", 0] },
      },
    };
    return workflow;
  }

  buildVideoWorkflow(
    params: VideoGenerateParams,
    extraBody?: Record<string, unknown>,
  ): Record<string, unknown> {
    const { width, height } = parseResolutionDimensions(
      params.resolution,
      params.aspectRatio,
    );
    const seed =
      typeof extraBody?.seed === "number"
        ? extraBody.seed
        : Math.floor(Math.random() * 2 ** 31);
    const inputImage = params.inputImages?.[0];
    const ckptName =
      typeof extraBody?.ckptName === "string" && extraBody.ckptName.trim()
        ? extraBody.ckptName.trim()
        : params.model;

    if (isPlainRecord(extraBody?.workflow)) {
      return injectWorkflowTemplate(extraBody.workflow, {
        prompt: params.prompt,
        model: ckptName,
        width,
        height,
        batchSize: 1,
        seed,
        ...(inputImage ? { inputImage } : {}),
        ...(params.duration !== undefined ? { duration: params.duration } : {}),
        ...(typeof extraBody.promptNodeId === "string"
          ? { promptNodeId: extraBody.promptNodeId }
          : {}),
        ...(typeof extraBody.imageNodeId === "string"
          ? { imageNodeId: extraBody.imageNodeId }
          : {}),
      });
    }

    const frameCount = Math.max(8, Math.round((params.duration ?? 4) * 8));
    return {
      "1": {
        class_type: "CheckpointLoaderSimple",
        inputs: { ckpt_name: ckptName },
      },
      "2": {
        class_type: "CLIPTextEncode",
        inputs: { text: params.prompt, clip: ["1", 1] },
      },
      "3": {
        class_type: "CLIPTextEncode",
        inputs: { text: "", clip: ["1", 1] },
      },
      "4": {
        class_type: "EmptyLatentImage",
        inputs: { width, height, batch_size: frameCount },
      },
      "5": {
        class_type: "KSampler",
        inputs: {
          seed,
          steps: typeof extraBody?.steps === "number" ? extraBody.steps : 20,
          cfg: typeof extraBody?.cfg === "number" ? extraBody.cfg : 7,
          sampler_name: "euler",
          scheduler: "normal",
          denoise: 1,
          model: ["1", 0],
          positive: ["2", 0],
          negative: ["3", 0],
          latent_image: ["4", 0],
        },
      },
      "6": {
        class_type: "VAEDecode",
        inputs: { samples: ["5", 0], vae: ["1", 2] },
      },
      "7": {
        class_type: "VHS_VideoCombine",
        inputs: {
          frame_rate: 8,
          format: "video/h264-mp4",
          filename_prefix: "kenfutwork_video",
          images: ["6", 0],
        },
      },
    };
  }

  async submitPrompt(
    workflow: Record<string, unknown>,
    signal?: AbortSignal,
  ): Promise<string> {
    const res = await this.requestJson<{ prompt_id?: string }>("/prompt", {
      method: "POST",
      body: { prompt: workflow, client_id: this.clientId },
      ...(signal ? { signal } : {}),
    });
    if (!res.prompt_id) {
      throw new GenerationError(
        "comfyui",
        "provider_error",
        "ComfyUI /prompt 未返回 prompt_id。",
      );
    }
    return res.prompt_id;
  }

  async getHistory(promptId: string): Promise<ComfyUIHistoryEntry | null> {
    const res = await this.requestJson<Record<string, ComfyUIHistoryEntry>>(
      `/history/${encodeURIComponent(promptId)}`,
    );
    return res[promptId] ?? null;
  }

  async isQueuedOrRunning(promptId: string): Promise<boolean> {
    const queue = await this.requestJson<ComfyUIQueueResponse>("/queue");
    return (
      queueContainsPrompt(queue.queue_running, promptId) ||
      queueContainsPrompt(queue.queue_pending, promptId)
    );
  }

  async cancelPrompt(promptId: string): Promise<void> {
    await this.requestJson("/queue", {
      method: "POST",
      body: { delete: [promptId] },
    }).catch(() => {});
    const queue = await this.requestJson<ComfyUIQueueResponse>("/queue").catch(
      () => null,
    );
    if (queue && queueContainsPrompt(queue.queue_running, promptId)) {
      await this.requestJson("/interrupt", {
        method: "POST",
        body: { prompt_id: promptId },
      }).catch(() => {});
    }
  }

  collectArtifacts(
    entry: ComfyUIHistoryEntry,
    kind: "image" | "video",
  ): ComfyUIOutputArtifact[] {
    if (entry.status?.status_str === "error") {
      throw new GenerationError(
        "comfyui",
        "provider_error",
        extractComfyErrorMessage(entry),
      );
    }
    const items: ComfyUIOutputArtifact[] = [];
    for (const nodeOutput of Object.values(entry.outputs ?? {})) {
      if (kind === "video") {
        items.push(...(nodeOutput.videos ?? []), ...(nodeOutput.gifs ?? []));
      } else {
        items.push(...(nodeOutput.images ?? []));
      }
    }
    return items;
  }

  async downloadAsDataUrl(
    artifact: ComfyUIOutputArtifact,
    fallbackMimeType: string,
  ): Promise<{ dataUrl: string; mimeType: string }> {
    const query = new URLSearchParams({
      filename: artifact.filename,
      subfolder: artifact.subfolder ?? "",
      type: artifact.type ?? "output",
    });
    const response = await fetch(`${this.baseUrl}/view?${query.toString()}`, {
      method: "GET",
      headers: this.authHeaders(),
      signal: AbortSignal.timeout(this.requestTimeoutMs),
      redirect: "error",
    });
    if (!response.ok) {
      throw generationHttpError(
        "comfyui",
        response,
        `ComfyUI 下载产物失败（HTTP ${response.status}）。`,
      );
    }
    const rawMime = response.headers.get("content-type")?.split(";")[0]?.trim();
    const mimeType =
      rawMime && rawMime !== "application/octet-stream"
        ? rawMime
        : mimeTypeFromFilename(artifact.filename, fallbackMimeType);
    const bytes = Buffer.from(await response.arrayBuffer());
    if (bytes.byteLength > this.maxOutputBytes) {
      const limitLabel =
        this.maxOutputBytes >= 1024 * 1024
          ? `${Math.round((this.maxOutputBytes / 1024 / 1024) * 100) / 100}MB`
          : `${this.maxOutputBytes}B`;
      throw new GenerationError(
        "comfyui",
        "provider_error",
        `ComfyUI 返回产物超过 ${limitLabel} 上限。`,
      );
    }
    return {
      dataUrl: `data:${mimeType};base64,${bytes.toString("base64")}`,
      mimeType,
    };
  }
}
