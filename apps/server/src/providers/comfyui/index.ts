import type {
  GeneratedImage,
  ImageProvider,
  VideoProvider,
} from "../../generation/types.js";
import { GenerationError } from "../../generation/utils.js";
import type {
  InstanceImageAdapterOptions,
  InstanceVideoAdapterOptions,
} from "../types.js";
import { ComfyUIClient, type ComfyUIOutputArtifact } from "./client.js";

function resolveExtraBody(
  models: InstanceImageAdapterOptions["models"],
  modelId: string,
): Record<string, unknown> | undefined {
  return models.find((m) => m.id === modelId)?.extraBody;
}

type ComfyPollOutcome =
  | { state: "in_progress" }
  | { state: "failed"; errorMessage: string }
  | { state: "ready"; artifacts: ComfyUIOutputArtifact[] };

async function pollComfyUIArtifacts(
  client: ComfyUIClient,
  providerJobId: string,
  kind: "image" | "video",
): Promise<ComfyPollOutcome> {
  const entry = await client.getHistory(providerJobId);
  if (!entry) {
    const active = await client.isQueuedOrRunning(providerJobId);
    return active
      ? { state: "in_progress" }
      : {
          state: "failed",
          errorMessage: `ComfyUI 任务 ${providerJobId} 未出现在队列或历史记录中。`,
        };
  }
  if (entry.status?.status_str === "error") {
    try {
      client.collectArtifacts(entry, kind);
    } catch (error) {
      return {
        state: "failed",
        errorMessage: error instanceof Error ? error.message : String(error),
      };
    }
  }
  const artifacts = client.collectArtifacts(entry, kind);
  if (artifacts.length === 0) {
    return entry.status?.completed === true
      ? {
          state: "failed",
          errorMessage:
            kind === "image"
              ? "ComfyUI 工作流完成但未产出图片。"
              : "ComfyUI 工作流完成但未产出视频。",
        }
      : { state: "in_progress" };
  }
  return { state: "ready", artifacts };
}

export function createInstanceImageProvider(
  options: InstanceImageAdapterOptions,
): ImageProvider {
  const client = new ComfyUIClient(options.credentials, {
    requestTimeoutMs: options.comfyuiRequestTimeoutMs,
    maxOutputBytes: options.comfyuiMaxOutputBytes,
  });
  return {
    name: "comfyui",
    supportsAsyncBatch: true,
    models: options.models.map((model) => ({
      id: model.id,
      displayName: model.name,
      description: "ComfyUI 工作流图片模型",
    })),
    async prepareInputs(params) {
      if (!params.inputImages?.length) return params;
      const uploaded = await Promise.all(
        params.inputImages.map((src) => client.uploadImage(src, params.signal)),
      );
      return { ...params, inputImages: uploaded };
    },
    async generate() {
      throw new GenerationError(
        "comfyui",
        "invalid_input",
        "ComfyUI 图片需通过异步 Job 生成。",
      );
    },
    async startAsync(params) {
      const extraBody = resolveExtraBody(options.models, params.model);
      const workflow = client.buildImageWorkflow(params, extraBody);
      const promptId = await client.submitPrompt(workflow, params.signal);
      return { providerJobId: promptId };
    },
    async pollAsync(providerJobId) {
      const outcome = await pollComfyUIArtifacts(
        client,
        providerJobId,
        "image",
      );
      if (outcome.state !== "ready") return outcome;
      const images: GeneratedImage[] = await Promise.all(
        outcome.artifacts.map(async (artifact) => {
          const { dataUrl, mimeType } = await client.downloadAsDataUrl(
            artifact,
            "image/png",
          );
          return {
            url: dataUrl,
            mimeType,
            width: 0,
            height: 0,
          };
        }),
      );
      return { state: "succeeded", images };
    },
    async cancelAsync(providerJobId) {
      await client.cancelPrompt(providerJobId);
    },
  };
}

export function createInstanceVideoProvider(
  options: InstanceVideoAdapterOptions,
): VideoProvider {
  const client = new ComfyUIClient(options.credentials, {
    requestTimeoutMs: options.comfyuiRequestTimeoutMs,
    maxOutputBytes: options.comfyuiMaxOutputBytes,
  });
  return {
    name: "comfyui",
    models: options.models.map((model) => ({
      id: model.id,
      displayName: model.name,
      description: "ComfyUI 工作流视频模型",
      capabilities: {
        textToVideo: true,
        imageToVideo: true,
      },
      limits: {},
    })),
    async prepareInputs(params) {
      if (!params.inputImages?.length) return params;
      const uploaded = await Promise.all(
        params.inputImages.map((src) => client.uploadImage(src, params.signal)),
      );
      return { ...params, inputImages: uploaded };
    },
    async generate() {
      throw new GenerationError(
        "comfyui",
        "invalid_input",
        "ComfyUI 视频需通过异步 Job 生成。",
      );
    },
    async startAsync(params) {
      const extraBody = resolveExtraBody(options.models, params.model);
      const workflow = client.buildVideoWorkflow(params, extraBody);
      const promptId = await client.submitPrompt(workflow, params.signal);
      return { providerJobId: promptId };
    },
    async pollAsync(providerJobId) {
      const outcome = await pollComfyUIArtifacts(
        client,
        providerJobId,
        "video",
      );
      if (outcome.state !== "ready") return outcome;
      const first = outcome.artifacts[0];
      if (!first) {
        return {
          state: "failed",
          errorMessage: "ComfyUI 工作流完成但未产出视频。",
        };
      }
      const { dataUrl } = await client.downloadAsDataUrl(first, "video/mp4");
      return { state: "succeeded", videoUrl: dataUrl };
    },
    async cancelAsync(providerJobId) {
      await client.cancelPrompt(providerJobId);
    },
  };
}
