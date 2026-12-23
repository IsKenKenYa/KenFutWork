import type {
  CanvasGenerationAdapter,
  CanvasModality,
  CanvasModelDescriptor,
  CanvasModelsAdapter,
  GenerationJobStatus,
  GenerationReferenceInput,
  GenerationSubmitInput,
  NodeOutputItem,
} from "@kenfut/canvas";
import type {
  BackgroundJob,
  MediaDriverParameter,
  MediaDriverParameterValue,
  WsJobStatus,
} from "@kenfutwork/shared";
import { mapBackgroundJobToNodeOutputs } from "../../hooks/use-canvas-generation-jobs";
import {
  cancelBackgroundJob,
  fetchGenerationRequest,
  fetchImageModels,
  fetchJob,
  fetchModels,
  fetchVideoModels,
  generateImageDirect,
  generateVideoDirect,
} from "../../lib/server-api";

function splitColonSpecifier(
  specifier: string,
): { prefix: string; rest: string } | null {
  const colon = specifier.indexOf(":");
  if (colon <= 0 || colon === specifier.length - 1) return null;
  return {
    prefix: specifier.slice(0, colon),
    rest: specifier.slice(colon + 1),
  };
}

function splitDriverSpecifier(specifier: string): {
  mediaDriverId: string;
  model: string;
  providerInstanceId?: string;
} | null {
  if (!specifier.startsWith("driver:")) return null;
  const parsed = splitColonSpecifier(specifier.slice("driver:".length));
  if (!parsed) return null;
  const [mediaDriverId, providerInstanceId] = parsed.prefix.split("@");
  if (!mediaDriverId) return null;
  return {
    mediaDriverId,
    model: parsed.rest,
    ...(providerInstanceId ? { providerInstanceId } : {}),
  };
}

function buildDriverParamsSchema(
  parameters?: MediaDriverParameter[],
): Record<string, unknown> | undefined {
  if (!parameters?.length) return undefined;
  const properties: Record<string, unknown> = {};
  const required: string[] = [];
  for (const field of parameters) {
    const base: Record<string, unknown> = {
      title: field.label,
      ...(field.default !== undefined ? { default: field.default } : {}),
    };
    const schemaByType: Record<
      MediaDriverParameter["type"],
      Record<string, unknown>
    > = {
      number: {
        type: "number",
        ...(field.min !== undefined ? { minimum: field.min } : {}),
        ...(field.max !== undefined ? { maximum: field.max } : {}),
      },
      boolean: { type: "boolean" },
      "string-list": { type: "array", items: { type: "string" } },
      select: {
        type: "string",
        ...(field.options
          ? { enum: field.options.map((opt) => opt.value) }
          : {}),
      },
      string: { type: "string" },
    };
    properties[field.key] = { ...schemaByType[field.type], ...base };
    if (field.required) required.push(field.key);
  }
  return {
    type: "object",
    properties,
    ...(required.length > 0 ? { required } : {}),
  };
}

function sanitizeDriverParameters(
  raw?: Record<string, unknown>,
): Record<string, MediaDriverParameterValue> | undefined {
  if (!raw) return undefined;
  const cleaned: Record<string, MediaDriverParameterValue> = {};
  for (const [key, value] of Object.entries(raw)) {
    if (
      typeof value === "string" ||
      typeof value === "boolean" ||
      (typeof value === "number" && Number.isFinite(value))
    ) {
      cleaned[key] = value;
    } else if (
      Array.isArray(value) &&
      value.every((entry) => typeof entry === "string")
    ) {
      cleaned[key] = value;
    }
  }
  return Object.keys(cleaned).length > 0 ? cleaned : undefined;
}

function mapJobStatus(
  status: BackgroundJob["status"],
): GenerationJobStatus["status"] {
  if (status === "canceled") return "cancelled";
  if (status === "dead_letter") return "failed";
  return status;
}

function isTerminalJob(job: BackgroundJob): boolean {
  return (
    job.status === "succeeded" ||
    job.status === "failed" ||
    job.status === "dead_letter" ||
    job.status === "canceled"
  );
}

export interface TrackedGenerationSubmission {
  requestId: string;
  jobIds: string[];
  modality: CanvasModality;
}

/** 构造画布模型目录与媒体驱动/BYOK 多模态生成适配器。 */
export function createKenFutModelsAndGenerationAdapters(options: {
  canvasId: string;
  projectId: string;
  accessToken: string | null;
  sessionId?: string | undefined;
  rpcGrantId?: string | undefined;
  onJobStatus?: ((cb: (status: WsJobStatus) => void) => () => void) | undefined;
  activeAwaitedJobIds?: Set<string> | undefined;
  trackedSubmissions?: Map<string, TrackedGenerationSubmission> | undefined;
}): {
  models: CanvasModelsAdapter;
  generation: CanvasGenerationAdapter;
} {
  const MODEL_CACHE_TTL_MS = 15_000;
  const modelCache = new Map<
    CanvasModality | "all",
    { expiresAt: number; data: CanvasModelDescriptor[] }
  >();
  const modelInflight = new Map<
    CanvasModality | "all",
    Promise<CanvasModelDescriptor[]>
  >();
  const modelSchemaCache = new Map<
    string,
    { expiresAt: number; data: Record<string, unknown> | null }
  >();
  const modelSchemaInflight = new Map<
    string,
    Promise<Record<string, unknown> | null>
  >();
  const trackedSubmissions =
    options.trackedSubmissions ??
    new Map<string, TrackedGenerationSubmission>();

  async function fetchAllModelsForModality(
    modality?: CanvasModality,
  ): Promise<CanvasModelDescriptor[]> {
    const key = modality ?? "all";
    const now = Date.now();
    const cached = modelCache.get(key);
    if (cached && cached.expiresAt > now) return cached.data;

    const existing = modelInflight.get(key);
    if (existing) return existing;

    const load = (async (): Promise<CanvasModelDescriptor[]> => {
      const results: CanvasModelDescriptor[] = [];
      if (!modality || modality === "text") {
        const res = await fetchModels(options.accessToken).catch(() => ({
          models: [],
        }));
        for (const model of res.models) {
          results.push({
            id: model.id,
            name: model.name,
            provider: model.providerName ?? model.provider,
            modalities: ["text"],
            source: "provider",
          });
        }
      }
      if (!modality || modality === "image") {
        const res = await fetchImageModels().catch(() => ({ models: [] }));
        for (const model of res.models) {
          const isDriver =
            model.source === "driver" || Boolean(model.mediaDriverId);
          const paramsSchema = buildDriverParamsSchema(model.parameters);
          results.push({
            id: model.id,
            name: model.displayName,
            provider: model.provider,
            modalities: ["image"],
            capabilities: ["image-gen"],
            source: isDriver ? "driver" : "provider",
            ...(model.mediaDriverId
              ? { mediaDriverId: model.mediaDriverId }
              : {}),
            ...(paramsSchema ? { paramsSchema } : {}),
          });
        }
      }
      if (!modality || modality === "video") {
        const res = await fetchVideoModels().catch(() => ({ models: [] }));
        for (const model of res.models) {
          const isDriver =
            model.source === "driver" || Boolean(model.mediaDriverId);
          const paramsSchema = buildDriverParamsSchema(model.parameters);
          const capabilities: string[] = [];
          if (model.capabilities?.textToVideo) {
            capabilities.push("text-to-video");
          }
          if (model.capabilities?.imageToVideo) {
            capabilities.push("image-to-video");
          }
          if (model.capabilities?.audio) capabilities.push("audio");
          results.push({
            id: model.id,
            name: model.displayName,
            provider: model.provider,
            modalities: ["video"],
            source: isDriver ? "driver" : "provider",
            ...(model.mediaDriverId
              ? { mediaDriverId: model.mediaDriverId }
              : {}),
            ...(paramsSchema ? { paramsSchema } : {}),
            ...(capabilities.length > 0 ? { capabilities } : {}),
          });
        }
      }
      modelCache.set(key, {
        expiresAt: Date.now() + MODEL_CACHE_TTL_MS,
        data: results,
      });
      return results;
    })();

    modelInflight.set(key, load);
    try {
      return await load;
    } finally {
      modelInflight.delete(key);
    }
  }

  function findFreshCachedModel(
    modelId: string,
  ): CanvasModelDescriptor | undefined {
    const now = Date.now();
    for (const entry of modelCache.values()) {
      if (entry.expiresAt <= now) continue;
      const matched = entry.data.find((item) => item.id === modelId);
      if (matched) return matched;
    }
    return undefined;
  }

  const models: CanvasModelsAdapter = {
    async listModels(modality?: CanvasModality) {
      const list = await fetchAllModelsForModality(modality);
      return modality
        ? list.filter((item) => item.modalities.includes(modality))
        : list;
    },
    async getModelSchema(modelId: string) {
      const now = Date.now();
      const cached = modelSchemaCache.get(modelId);
      if (cached && cached.expiresAt > now) {
        return cached.data ? structuredClone(cached.data) : null;
      }

      const existing = modelSchemaInflight.get(modelId);
      if (existing) {
        const schema = await existing;
        return schema ? structuredClone(schema) : null;
      }

      const load = (async (): Promise<Record<string, unknown> | null> => {
        const hit = findFreshCachedModel(modelId);
        const matched =
          hit ??
          (await fetchAllModelsForModality()).find(
            (item) => item.id === modelId,
          );
        const schema = matched?.paramsSchema ?? null;
        modelSchemaCache.set(modelId, {
          expiresAt: Date.now() + MODEL_CACHE_TTL_MS,
          data: schema,
        });
        return schema;
      })();

      modelSchemaInflight.set(modelId, load);
      try {
        const schema = await load;
        return schema ? structuredClone(schema) : null;
      } finally {
        modelSchemaInflight.delete(modelId);
      }
    },
  };

  async function resolveSubmissionModel(
    modality: CanvasModality,
    requestedModelId: string,
    explicitMediaDriverId?: string,
  ): Promise<{
    providerInstanceId?: string;
    mediaDriverId?: string;
    model: string;
  }> {
    const driverSpec = splitDriverSpecifier(requestedModelId);
    if (driverSpec) {
      return {
        ...driverSpec,
        mediaDriverId: explicitMediaDriverId ?? driverSpec.mediaDriverId,
      };
    }
    if (explicitMediaDriverId) {
      return { mediaDriverId: explicitMediaDriverId, model: requestedModelId };
    }
    const direct = splitColonSpecifier(requestedModelId);
    if (direct) {
      return { providerInstanceId: direct.prefix, model: direct.rest };
    }

    const available = await models.listModels(modality);
    const matched = available.find(
      (item) => item.id === requestedModelId || item.name === requestedModelId,
    );
    const candidate =
      matched ??
      (requestedModelId.startsWith("demo-") ? available[0] : undefined);
    if (candidate) {
      const candDriver = splitDriverSpecifier(candidate.id);
      const resolvedDriverId =
        candidate.mediaDriverId ?? candDriver?.mediaDriverId;
      if (resolvedDriverId) {
        return {
          ...candDriver,
          mediaDriverId: resolvedDriverId,
          model: candDriver?.model ?? candidate.id,
        };
      }
      const parsed = splitColonSpecifier(candidate.id);
      if (parsed) {
        return { providerInstanceId: parsed.prefix, model: parsed.rest };
      }
    }
    throw new Error("请先配置并选择模型");
  }

  async function readSubmissionJobs(
    jobId: string,
  ): Promise<{ jobs: BackgroundJob[]; modality: "image" | "video" }> {
    const tracked = trackedSubmissions.get(jobId);
    const modality = tracked?.modality === "video" ? "video" : "image";
    if (tracked && tracked.jobIds.length > 1) {
      const res = await fetchGenerationRequest(
        options.accessToken,
        tracked.requestId,
      );
      if (res.jobs.length > 0) return { jobs: res.jobs, modality };
    }
    const { job } = await fetchJob(options.accessToken, jobId);
    return {
      jobs: [job],
      modality: job.job_type === "video_generation" ? "video" : modality,
    };
  }

  const generation: CanvasGenerationAdapter = {
    async submitGeneration(
      input: GenerationSubmitInput,
    ): Promise<{ jobId: string }> {
      if (input.modality !== "image" && input.modality !== "video") {
        throw new Error("暂不支持该模态生成");
      }
      const { providerInstanceId, mediaDriverId, model } =
        await resolveSubmissionModel(
          input.modality,
          input.modelId,
          input.mediaDriverId,
        );
      const inputImages: string[] = [];
      let inputVideo: string | undefined;
      for (const ref of input.references ?? []) {
        const refWithHandle = ref as GenerationReferenceInput & {
          targetHandle?: string;
        };
        if (refWithHandle.targetHandle === "mask") continue;
        if (ref.kind === "image" && ref.url) inputImages.push(ref.url);
        else if (ref.kind === "video" && ref.url && !inputVideo) {
          inputVideo = ref.url;
        }
      }

      const targetCanvasId = input.canvasId || options.canvasId;
      const params = input.params ?? {};
      const driverParameters = sanitizeDriverParameters(input.driverParameters);
      const common = {
        canvasId: targetCanvasId,
        projectId: options.projectId,
        generatorId: input.nodeId,
        model,
        ...(providerInstanceId ? { providerInstanceId } : {}),
        ...(mediaDriverId ? { mediaDriverId } : {}),
        ...(driverParameters ? { driverParameters } : {}),
        ...(typeof params.aspectRatio === "string"
          ? { aspectRatio: params.aspectRatio }
          : {}),
        ...(inputImages.length > 0 ? { inputImages } : {}),
        ...(options.sessionId ? { sessionId: options.sessionId } : {}),
        ...(options.rpcGrantId ? { rpcGrantId: options.rpcGrantId } : {}),
      };

      const negativePrompt =
        typeof params.negativePrompt === "string"
          ? params.negativePrompt.trim()
          : "";
      const imagePrompt =
        negativePrompt.length > 0 && !input.prompt.includes(negativePrompt)
          ? `${input.prompt}\n负向约束：${negativePrompt}`
          : input.prompt;

      const submission =
        input.modality === "image"
          ? await generateImageDirect(options.accessToken, imagePrompt, {
              ...common,
              ...(typeof params.count === "number"
                ? { count: params.count }
                : {}),
              ...(typeof params.quality === "string"
                ? { quality: params.quality }
                : {}),
              ...(typeof params.width === "number"
                ? { width: params.width }
                : {}),
              ...(typeof params.height === "number"
                ? { height: params.height }
                : {}),
              ...(input.maskUrl ? { maskUrl: input.maskUrl } : {}),
              ...(input.maskFormat ? { maskFormat: input.maskFormat } : {}),
            })
          : await generateVideoDirect(options.accessToken, input.prompt, {
              ...common,
              ...(typeof params.durationSec === "number"
                ? { duration: params.durationSec }
                : typeof params.duration === "number"
                  ? { duration: params.duration }
                  : {}),
              ...(typeof params.resolution === "string"
                ? { resolution: params.resolution }
                : {}),
              ...(typeof params.withAudio === "boolean"
                ? { enableAudio: params.withAudio }
                : {}),
              ...(inputVideo ? { inputVideo } : {}),
            });

      const jobIds = submission.jobs.map((job) => job.job_id);
      const primaryJobId = jobIds[0] ?? submission.request_id;
      trackedSubmissions.set(primaryJobId, {
        requestId: submission.request_id,
        jobIds: jobIds.length > 0 ? jobIds : [primaryJobId],
        modality: input.modality,
      });
      return { jobId: primaryJobId };
    },

    async getGenerationStatus(jobId: string): Promise<GenerationJobStatus> {
      const tracked = trackedSubmissions.get(jobId);
      const watchedIds = new Set(tracked?.jobIds ?? [jobId]);
      for (const id of watchedIds) options.activeAwaitedJobIds?.add(id);

      try {
        while (true) {
          const { jobs, modality } = await readSubmissionJobs(jobId);
          if (jobs.length > 0 && jobs.every(isTerminalJob)) {
            if (jobs.every((job) => job.status === "succeeded")) {
              const outputs: Record<string, NodeOutputItem> =
                mapBackgroundJobToNodeOutputs(jobs, modality);
              return { jobId, status: "succeeded", progress: 100, outputs };
            }
            if (jobs.some((job) => job.status === "canceled")) {
              return { jobId, status: "cancelled" };
            }
            const error =
              jobs.find((job) => job.error_message)?.error_message ??
              "生成任务失败";
            return { jobId, status: "failed", error };
          }

          await new Promise<void>((resolve) => {
            let settled = false;
            const finish = () => {
              if (settled) return;
              settled = true;
              clearTimeout(timer);
              unsubscribe?.();
              resolve();
            };
            const timer = setTimeout(finish, 1500);
            const unsubscribe = options.onJobStatus?.((wsStatus) => {
              if (!watchedIds.has(wsStatus.jobId)) return;
              if (
                wsStatus.status === "succeeded" ||
                wsStatus.status === "failed" ||
                wsStatus.status === "dead_letter" ||
                wsStatus.status === "canceled"
              ) {
                finish();
              }
            });
          });
        }
      } finally {
        for (const id of watchedIds) options.activeAwaitedJobIds?.delete(id);
      }
    },

    async cancelGeneration(jobId: string): Promise<void> {
      const tracked = trackedSubmissions.get(jobId);
      const ids = tracked?.jobIds ?? [jobId];
      await Promise.all(
        ids.map((id) => cancelBackgroundJob(options.accessToken, id)),
      );
    },

    subscribeGeneration(
      jobId: string,
      onEvent: (s: GenerationJobStatus) => void,
    ) {
      const tracked = trackedSubmissions.get(jobId);
      const watchedIds = new Set(tracked?.jobIds ?? [jobId]);
      const unsubscribe = options.onJobStatus?.((wsStatus) => {
        if (!watchedIds.has(wsStatus.jobId)) return;
        onEvent({
          jobId,
          status: mapJobStatus(wsStatus.status),
          ...(wsStatus.progress !== undefined
            ? { progress: wsStatus.progress }
            : {}),
          ...(wsStatus.error ? { error: wsStatus.error } : {}),
        });
      });
      return () => {
        unsubscribe?.();
      };
    },
  };

  return { models, generation };
}
