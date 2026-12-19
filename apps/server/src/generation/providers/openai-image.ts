import type OpenAI from "openai";

let openAiSdkPromise: Promise<typeof import("openai")> | null = null;
function loadOpenAiSdk() {
  openAiSdkPromise ??= import("openai");
  return openAiSdkPromise;
}

import type {
  GeneratedImage,
  ImageGenerateParams,
  ImageProvider,
} from "../types.js";
import {
  aspectRatioToDimensions,
  GenerationError,
  generationHttpError,
  readGeneratedImage,
} from "../utils.js";

function imageOptions(params: ImageGenerateParams) {
  if ((params.width === undefined) !== (params.height === undefined))
    throw new GenerationError(
      "openai",
      "invalid_input",
      "请同时填写图片宽度和高度。",
    );
  const dimensions =
    params.width !== undefined && params.height !== undefined
      ? { width: params.width, height: params.height }
      : aspectRatioToDimensions(params.aspectRatio ?? "1:1");
  // GPT Image 的标准尺寸不能用通用画布比例生成任意像素值。
  const gptImage =
    params.model.startsWith("gpt-image-") ||
    params.model === "chatgpt-image-latest";
  const { width, height } =
    gptImage && params.width === undefined
      ? dimensions.width === dimensions.height
        ? { width: 1024, height: 1024 }
        : dimensions.width > dimensions.height
          ? { width: 1536, height: 1024 }
          : { width: 1024, height: 1536 }
      : dimensions;
  const legacyDalle =
    params.model === "dall-e-2" || params.model === "dall-e-3";
  const outputFormat: "png" | "jpeg" | "webp" | undefined = legacyDalle
    ? undefined
    : params.outputFormat === "jpg"
      ? "jpeg"
      : params.outputFormat;
  const semanticQuality: Record<string, string> = {
    standard: "low",
    hd: "medium",
    ultra: "high",
  };
  const quality = params.quality
    ? gptImage
      ? (semanticQuality[params.quality] ?? params.quality)
      : params.quality
    : undefined;
  return {
    width,
    height,
    size: `${width}x${height}`,
    mimeType:
      outputFormat === "jpeg"
        ? "image/jpeg"
        : outputFormat === "webp"
          ? "image/webp"
          : "image/png",
    ...(!legacyDalle && quality
      ? { quality: quality as "low" | "medium" | "high" }
      : {}),
    ...(outputFormat ? { output_format: outputFormat } : {}),
  };
}

let sharpPromise: Promise<typeof import("sharp")> | null = null;
async function loadSharp() {
  sharpPromise ??= import("sharp");
  return (await sharpPromise).default;
}

/**
 * 参考图 → 原始字节：URL 先下载、data URL 就地解码、裸 base64 兜底。
 * 编辑路径（/images/edits）只接受文件上传，不接受 URL 字符串。
 */
async function fetchSourceBytes(
  source: string,
): Promise<{ bytes: Buffer; mime: string }> {
  if (source.startsWith("data:")) {
    const commaIndex = source.indexOf(",");
    const meta = source.slice(5, commaIndex);
    const mime = meta.split(";")[0] || "image/png";
    const data = source.slice(commaIndex + 1);
    const bytes = meta.includes(";base64")
      ? Buffer.from(data, "base64")
      : Buffer.from(decodeURIComponent(data), "utf8");
    return { bytes, mime };
  }
  if (/^https?:\/\//.test(source)) {
    const response = await fetch(source);
    if (!response.ok) {
      throw new GenerationError(
        "openai",
        "api_error",
        `参考图下载失败：HTTP ${response.status}`,
      );
    }
    return {
      bytes: Buffer.from(await response.bytes()),
      mime: response.headers.get("content-type")?.split(";")[0] ?? "image/png",
    };
  }
  return { bytes: Buffer.from(source, "base64"), mime: "image/png" };
}

/** 将蒙版对齐主图尺寸并输出 RGBA PNG；仅在 `canvas-strokes` 格式下把涂抹笔迹（alpha > 0）反转为 OpenAI 透明编辑区。 */
async function normalizeMaskForEdit(
  maskBytes: Buffer,
  primaryImageBytes: Buffer,
  maskFormat?: "canvas-strokes" | "openai-alpha",
): Promise<Buffer> {
  const sharp = await loadSharp();
  const baseMeta = await sharp(primaryImageBytes).metadata();
  if (!baseMeta.width || !baseMeta.height) {
    throw new GenerationError(
      "openai",
      "invalid_input",
      "无法读取参考图尺寸以对齐编辑蒙版。",
    );
  }
  const alignedPipeline = sharp(maskBytes)
    .resize(baseMeta.width, baseMeta.height, { fit: "fill" })
    .toColourspace("srgb")
    .ensureAlpha();
  if (maskFormat !== "canvas-strokes") {
    return alignedPipeline.png().toBuffer();
  }
  const { data, info } = await alignedPipeline
    .raw()
    .toBuffer({ resolveWithObject: true });
  for (let i = 3; i < data.length; i += info.channels) {
    data[i] = (data[i] ?? 0) > 0 ? 0 : 255;
  }
  return sharp(data, {
    raw: {
      width: info.width,
      height: info.height,
      channels: info.channels,
    },
  })
    .png()
    .toBuffer();
}

export class OpenAIImageProvider implements ImageProvider {
  readonly name = "openai";
  // TODO: 补充 models 列表后前端 image-models API 才会展示 OpenAI 模型供用户选择
  readonly models = [] as const;
  private client: OpenAI | null = null;
  private openAiCtor: typeof import("openai").default | null = null;
  private apiKey: string;
  private baseURL: string | undefined;
  private rawBaseURL: string | undefined;
  private headers: Record<string, string> | undefined;
  private modelExtraBodies: ReadonlyMap<string, Record<string, unknown>>;

  constructor(
    apiKey: string,
    baseURL?: string,
    headers?: Record<string, string>,
    modelExtraBodies?: ReadonlyMap<string, Record<string, unknown>>,
  ) {
    this.apiKey = apiKey;
    this.rawBaseURL = baseURL;
    this.baseURL = baseURL?.replace(/\/+$/, "");
    this.headers = headers;
    this.modelExtraBodies = modelExtraBodies ?? new Map();
  }

  private async ensureClient(): Promise<{
    client: OpenAI;
    OpenAICtor: typeof import("openai").default;
  }> {
    if (this.client && this.openAiCtor) {
      return { client: this.client, OpenAICtor: this.openAiCtor };
    }
    const OpenAICtor = (await loadOpenAiSdk()).default;
    this.openAiCtor = OpenAICtor;
    this.client = new OpenAICtor({
      apiKey: this.apiKey,
      // 适配器只执行一次请求；可调重试由共享Job引擎统一负责。
      maxRetries: 0,
      ...(this.rawBaseURL ? { baseURL: this.rawBaseURL } : {}),
      // 自定义头（§4.8）：authorization 等保留头由 SDK 按 apiKey 生成，不受其影响
      ...(this.headers ? { defaultHeaders: this.headers } : {}),
    });
    return { client: this.client, OpenAICtor };
  }

  /**
   * 编辑路径（S5 缝）：/images/edits。刻意不走 SDK 的 images.edit——其内部对
   * uploadable 的处理不可控（实测会把 blob 交给全局 fetch 去取），手写
   * multipart 与 volces-image 同风格：自定义头在前、凭证随后、形状可抓包锁定。
   */
  private async generateEdit(
    params: ImageGenerateParams,
    options: ReturnType<typeof imageOptions>,
  ): Promise<GeneratedImage[]> {
    const baseURL = this.baseURL ?? "https://api.openai.com/v1";
    const form = new FormData();
    form.append("model", params.model);
    form.append("prompt", params.prompt);
    form.append("n", String(params.count ?? 1));
    form.append("size", options.size);
    if (options.quality) form.append("quality", options.quality);
    if (options.output_format)
      form.append("output_format", options.output_format);
    const extraBody = this.modelExtraBodies.get(params.model);
    if (extraBody) {
      for (const [key, value] of Object.entries(extraBody)) {
        if (
          value === undefined ||
          key === "model" ||
          key === "prompt" ||
          key === "image" ||
          key === "image[]" ||
          key === "mask"
        ) {
          continue;
        }
        form.append(
          key,
          typeof value === "string" ? value : JSON.stringify(value),
        );
      }
    }
    const inputSources = params.inputImages ?? [];
    const imageField = inputSources.length > 1 ? "image[]" : "image";
    const loadedInputs = await Promise.all(inputSources.map(fetchSourceBytes));
    for (const item of loadedInputs) {
      form.append(
        imageField,
        new File([new Uint8Array(item.bytes)], "input.png", {
          type: item.mime,
        }),
      );
    }
    if (params.maskUrl) {
      const loadedMask = await fetchSourceBytes(params.maskUrl);
      const primaryInput = loadedInputs[0];
      const maskBytes = primaryInput
        ? await normalizeMaskForEdit(
            loadedMask.bytes,
            primaryInput.bytes,
            params.maskFormat,
          )
        : loadedMask.bytes;
      form.append(
        "mask",
        new File([new Uint8Array(maskBytes)], "mask.png", {
          type: primaryInput ? "image/png" : loadedMask.mime,
        }),
      );
    }

    const response = await fetch(`${baseURL}/images/edits`, {
      method: "POST",
      headers: {
        // 自定义头（§4.8）在前，凭证与内容类型随后——保留头永远由适配器说了算
        ...this.headers,
        Authorization: `Bearer ${this.apiKey}`,
      },
      body: form,
    });

    if (!response.ok) {
      const errorBody = (await response.json().catch(() => null)) as {
        error?: { message?: string; code?: string };
      } | null;
      throw generationHttpError(
        "openai",
        response,
        `OpenAI edits error ${response.status}: ${errorBody?.error?.message ?? "Unknown error"}`,
        errorBody?.error?.code,
      );
    }

    const data = (await response.json()) as {
      data: Array<{ url?: string; b64_json?: string }>;
    };
    return this.readImages(data, options);
  }

  private readImages(
    response: Parameters<typeof readGeneratedImage>[1],
    options: ReturnType<typeof imageOptions>,
  ): GeneratedImage[] {
    if (!response.data?.length)
      return [readGeneratedImage("openai", response, options)];
    return response.data.map((image) =>
      readGeneratedImage("openai", { ...response, data: [image] }, options),
    );
  }

  async generate(params: ImageGenerateParams): Promise<GeneratedImage> {
    const images = await this.generateMany({ ...params, count: 1 });
    return images[0]!;
  }

  async generateMany(params: ImageGenerateParams): Promise<GeneratedImage[]> {
    const options = imageOptions(params);

    try {
      // 带参考图或蒙版 → 编辑路径；否则生成路径不变。
      if (params.inputImages?.length || params.maskUrl) {
        return await this.generateEdit(params, options);
      }

      const { client } = await this.ensureClient();
      const extraBody = this.modelExtraBodies.get(params.model);
      const response = await client.images.generate({
        ...extraBody,
        model: params.model,
        prompt: params.prompt,
        size: options.size as "1024x1024",
        n: params.count ?? 1,
        ...(options.quality ? { quality: options.quality } : {}),
        ...(options.output_format
          ? { output_format: options.output_format }
          : {}),
      });
      return this.readImages(response, options);
    } catch (error) {
      if (error instanceof GenerationError) throw error;
      const OpenAICtor = this.openAiCtor;
      throw new GenerationError(
        "openai",
        "api_error",
        error instanceof Error ? error.message : "Unknown OpenAI error",
        OpenAICtor && error instanceof OpenAICtor.APIError
          ? {
              status: error.status,
              retryAfter: error.headers?.get("retry-after"),
              upstreamCode: error.code,
            }
          : {},
      );
    }
  }
}
