import type { GenerateContentResponse, GoogleGenAI } from "@google/genai";

let googleGenAiPromise: Promise<typeof import("@google/genai")> | null = null;
function loadGoogleGenAi() {
  googleGenAiPromise ??= import("@google/genai");
  return googleGenAiPromise;
}

import type {
  GeneratedImage,
  ImageGenerateParams,
  ImageProvider,
  ModelInfo,
} from "../types.js";
import {
  aspectRatioToDimensions,
  fetchAsBase64,
  GenerationError,
} from "../utils.js";

// ── Constants ────────────────────────────────────────────────────────────

const PROVIDER_NAME = "google-vertex";

const ICON_GOOGLE =
  "https://tjzk.replicate.delivery/models_organizations_avatar/27e1e3fe-f766-4748-83b3-777bc282d8dd/1342004.png";

/**
 * Maps internal model IDs (with `google-vertex/` prefix) to the
 * actual Gemini API model name.
 */
const MODEL_MAP: Record<string, string> = {
  "google-vertex/gemini-2.5-flash-image": "gemini-2.5-flash-image",
  "google-vertex/gemini-3.1-flash-image-preview":
    "gemini-3.1-flash-image-preview",
  "google-vertex/gemini-3-pro-image-preview": "gemini-3-pro-image-preview",
};

const GOOGLE_VERTEX_IMAGE_MODELS: readonly ModelInfo[] = [
  {
    id: "google-vertex/gemini-3-pro-image-preview",
    displayName: "Nano Banana Pro (Vertex)",
    description:
      "Google Gemini 3 Pro image generation & editing preview via Vertex AI. Image input: up to 14 images. Up to 4K resolution. Best quality with advanced reasoning.",
    iconUrl: ICON_GOOGLE,
  },
  {
    id: "google-vertex/gemini-3.1-flash-image-preview",
    displayName: "Nano Banana 2 (Vertex)",
    description:
      "Google Gemini 3.1 image generation & editing preview via Vertex AI. Image input: up to 14 images. Faster generation, newest capabilities.",
    iconUrl: ICON_GOOGLE,
  },
  {
    id: "google-vertex/gemini-2.5-flash-image",
    displayName: "Nano Banana (Vertex)",
    description:
      "Google Gemini native image generation & editing via Vertex AI. Image input: up to 14 images. Best balance of speed and quality.",
    iconUrl: ICON_GOOGLE,
  },
];

/** Semantic quality → Gemini imageSize param. */
const QUALITY_TO_IMAGE_SIZE: Record<string, string> = {
  standard: "1K",
  hd: "2K",
  ultra: "4K",
};

/** Gemini finish reasons that indicate content policy / safety blocks. */
const SAFETY_FINISH_REASONS = new Set([
  "SAFETY",
  "IMAGE_SAFETY",
  "PROHIBITED_CONTENT",
  "IMAGE_PROHIBITED_CONTENT",
  "IMAGE_RECITATION",
]);

// ── Provider ─────────────────────────────────────────────────────────────

export interface GoogleVertexConfig {
  project: string;
  location: string;
}

export class GoogleVertexImageProvider implements ImageProvider {
  readonly name = PROVIDER_NAME;
  readonly models = GOOGLE_VERTEX_IMAGE_MODELS;

  private client: GoogleGenAI | null = null;
  private config: GoogleVertexConfig;

  constructor(config: GoogleVertexConfig) {
    this.config = config;
    console.log(
      `[google-vertex-image] Initialized Vertex AI provider (project=${config.project}, location=${config.location})`,
    );
  }

  private async ensureClient(): Promise<GoogleGenAI> {
    if (this.client) return this.client;
    const { GoogleGenAI: GoogleGenAICtor } = await loadGoogleGenAi();
    this.client = new GoogleGenAICtor({
      vertexai: true,
      project: this.config.project,
      location: this.config.location,
    });
    return this.client;
  }

  async generate(params: ImageGenerateParams): Promise<GeneratedImage> {
    const apiModel = MODEL_MAP[params.model];
    if (!apiModel) {
      throw new GenerationError(
        PROVIDER_NAME,
        "model_not_found",
        `Unknown Google Vertex image model: ${params.model}`,
      );
    }

    const aspectRatio = params.aspectRatio ?? "1:1";
    const imageSize = QUALITY_TO_IMAGE_SIZE[params.quality ?? "hd"] ?? "2K";

    // Build content parts: text prompt + optional input images.
    const parts: Array<
      { text: string } | { inlineData: { mimeType: string; data: string } }
    > = [{ text: params.prompt }];

    if (params.inputImages?.length) {
      const fetched = await Promise.all(
        params.inputImages.map((url) => fetchAsBase64(PROVIDER_NAME, url)),
      );
      for (const img of fetched) {
        parts.push({
          inlineData: { mimeType: img.mimeType, data: img.data },
        });
      }
    }

    // 120s timeout — prevent Vertex AI from hanging indefinitely
    const VERTEX_IMAGE_TIMEOUT = 120_000;
    let response: GenerateContentResponse;
    try {
      response = await Promise.race([
        (await this.ensureClient()).models.generateContent({
          model: apiModel,
          contents: [{ role: "user", parts }],
          config: {
            responseModalities: ["IMAGE"],
            imageConfig: {
              aspectRatio,
              imageSize,
            },
          },
        }),
        new Promise<never>((_, reject) =>
          setTimeout(
            () =>
              reject(
                new Error("Vertex AI image generation timed out after 120s"),
              ),
            VERTEX_IMAGE_TIMEOUT,
          ),
        ),
      ]);
    } catch (err) {
      throw new GenerationError(
        PROVIDER_NAME,
        "api_error",
        `Vertex AI Gemini API error: ${err instanceof Error ? err.message : String(err)}`,
      );
    }

    // Check for safety blocks.
    const candidate = response.candidates?.[0];
    if (
      candidate?.finishReason &&
      SAFETY_FINISH_REASONS.has(candidate.finishReason)
    ) {
      throw new GenerationError(
        PROVIDER_NAME,
        "safety_filter",
        `Image generation blocked by safety filter (reason: ${candidate.finishReason})`,
      );
    }

    if (response.promptFeedback?.blockReason) {
      throw new GenerationError(
        PROVIDER_NAME,
        "safety_filter",
        `Prompt blocked by safety filter (reason: ${response.promptFeedback.blockReason})`,
      );
    }

    // Extract base64 image from response parts.
    const imagePart = candidate?.content?.parts?.find(
      (p) => p.inlineData?.data,
    );
    const inlineData = imagePart?.inlineData;

    if (!inlineData?.data) {
      throw new GenerationError(
        PROVIDER_NAME,
        "no_output",
        "Vertex AI Gemini returned no image data in response",
      );
    }

    const mimeType = inlineData.mimeType ?? "image/png";
    const dataUri = `data:${mimeType};base64,${inlineData.data}`;
    const { width, height } = aspectRatioToDimensions(aspectRatio);

    return { url: dataUri, mimeType, width, height };
  }
}
