import {
  type BackgroundJob,
  hasImageGenerationInput,
} from "@kenfutwork/shared";
import type {
  GeneratedImage,
  ImageGenerateParams,
} from "../../../generation/types.js";
import { type ExecutorContext, registerExecutor } from "../job-executor.js";
import { resolveJobMediaInputs } from "../job-inputs.js";
import { readJobExecution } from "../job-progress.js";
import {
  resolveInstanceImageProviderFromPayload,
  resolveMediaDriverImageProviderFromPayload,
} from "./instance-provider.js";
import { completeMediaJob } from "./media-result.js";

type ImageJobPayload = {
  count?: number;
  prompt: string;
  model: string;
  provider_instance_id?: string;
  provider_config_revision?: number;
  _media_driver?: Record<string, unknown>;
  aspect_ratio?: string;
  quality?: string;
  width?: number;
  height?: number;
  output_format?: "png" | "jpg" | "webp";
  mask_format?: "canvas-strokes" | "openai-alpha";
};
type ImageProviderSnapshot = NonNullable<
  Awaited<ReturnType<typeof resolveInstanceImageProviderFromPayload>>
>;

function jobError(code: string, message: string): Error {
  return Object.assign(new Error(message), { code });
}

async function imageParams(
  job: BackgroundJob,
  payload: ImageJobPayload,
  ctx: ExecutorContext,
  instance: ImageProviderSnapshot,
  abortable = true,
): Promise<ImageGenerateParams> {
  const resolvedInputs = await resolveJobMediaInputs(job, ctx.uploads);
  const params: ImageGenerateParams = {
    prompt: payload.prompt,
    count: payload.count ?? 1,
    model: payload.model,
    ...(payload.aspect_ratio ? { aspectRatio: payload.aspect_ratio } : {}),
    ...(payload.quality ? { quality: payload.quality } : {}),
    ...(payload.width !== undefined ? { width: payload.width } : {}),
    ...(payload.height !== undefined ? { height: payload.height } : {}),
    ...(payload.output_format ? { outputFormat: payload.output_format } : {}),
    ...(resolvedInputs.inputImages
      ? { inputImages: resolvedInputs.inputImages }
      : {}),
    ...(resolvedInputs.maskUrl ? { maskUrl: resolvedInputs.maskUrl } : {}),
    ...(payload.mask_format ? { maskFormat: payload.mask_format } : {}),
    ...(abortable && ctx.signal ? { signal: ctx.signal } : {}),
  };
  if (
    !hasImageGenerationInput(
      params.prompt,
      params.inputImages,
      instance.modelConfig?.imageGeneration,
    )
  )
    throw jobError(
      "invalid_input",
      "请输入提示词；无需提示词的模型请添加参考图。",
    );
  return params;
}

async function generateImage(
  job: BackgroundJob,
  payload: ImageJobPayload,
  instance: ImageProviderSnapshot,
  ctx: ExecutorContext,
): Promise<GeneratedImage[]> {
  const provider = instance.provider;
  if (
    job.provider_job_id &&
    (payload.provider_config_revision == null ||
      payload.provider_config_revision !== instance.configRevision ||
      !provider.startAsync ||
      !provider.pollAsync)
  ) {
    throw jobError(
      "provider_config_stale",
      "图片供应商配置已变更，无法续查原任务，请核对供应商记录。",
    );
  }
  const startAsync = provider.startAsync;
  const pollAsync = provider.pollAsync;
  const declaredExecution = instance.modelConfig?.execution;
  if (declaredExecution === "async" && (!startAsync || !pollAsync)) {
    throw jobError(
      "unsupported_parameter",
      "当前图片协议仅支持同步直出，请将该模型执行方式设为「自动」或「同步直出」，或改用自定义媒体驱动。",
    );
  }
  const useSync =
    !startAsync ||
    !pollAsync ||
    (declaredExecution === "sync" && !job.provider_job_id);
  if (useSync) {
    let params = await imageParams(job, payload, ctx, instance);
    if (provider.prepareInputs) params = await provider.prepareInputs(params);
    await ctx.assertExecution?.();
    await ctx.jobService.beginSubmission(job.id, instance.configRevision);
    return provider.generateMany
      ? provider.generateMany(params)
      : [await provider.generate(params)];
  }
  if (!Number.isInteger(instance.configRevision)) {
    throw jobError(
      "provider_config_stale",
      "图片供应商配置版本缺失，无法保存可恢复的任务。",
    );
  }
  if (job.provider_job_id) {
    await ctx.assertExecution?.();
    const result = await pollAsync(job.provider_job_id);
    if (result.state === "failed")
      throw jobError("provider_task_failed", result.errorMessage);
    if (result.state === "succeeded") {
      if (!result.images.length)
        throw jobError("no_output", "图片供应商未返回生成结果。");
      return result.images;
    }
  } else {
    // 云端可能已接纳后才取消，本次响应仍须保留以登记句柄和补发远端取消。
    let params = await imageParams(job, payload, ctx, instance, false);
    if (provider.prepareInputs) params = await provider.prepareInputs(params);
    await ctx.assertExecution?.();
    const attemptId = await ctx.jobService.beginSubmission(
      job.id,
      instance.configRevision,
    );
    const { providerJobId } = await startAsync(params);
    await ctx.jobService.recordSubmission(job.id, attemptId, providerJobId);
    await ctx.assertExecution?.();
  }
  await ctx.jobService.scheduleJob(job.id, 10);
  throw jobError("provider_poll_scheduled", "图片任务已提交，等待供应商结果。");
}

registerExecutor(
  "image_generation",
  async (jobId, _message, ctx: ExecutorContext) => {
    const job = await ctx.jobService.getJobForWorker(jobId);
    await ctx.generationTargets.resolve(job);
    const execution = readJobExecution(job);
    if (execution.generated || execution.stored || execution.outputs?.length)
      return completeMediaJob(job, undefined, ctx);
    const payload = job.payload as ImageJobPayload;
    if (
      typeof payload.prompt !== "string" ||
      !payload.model ||
      (!payload.provider_instance_id && !payload._media_driver)
    )
      throw jobError("invalid_input", "请先选择供应商和图片模型。");
    const instance = payload._media_driver
      ? await resolveMediaDriverImageProviderFromPayload(
          job.payload,
          job.instance_id,
          payload.model,
          ctx,
        )
      : await resolveInstanceImageProviderFromPayload(
          payload.provider_instance_id,
          ctx,
          {
            ...(job.session_id ? { sessionId: job.session_id } : {}),
            ...(job.thread_id ? { threadId: job.thread_id } : {}),
          },
          payload.model,
        );
    if (!instance) throw jobError("invalid_input", "图片供应商不可用。");
    return completeMediaJob(
      job,
      await generateImage(job, payload, instance, ctx),
      ctx,
    );
  },
);
