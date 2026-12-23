import type { LocalActor } from "../features/local-instance/types.js";
import { resolveModelInputCapabilities } from "../features/model-providers/input-capabilities.js";
import type { ModelCatalogService } from "../features/model-providers/model-catalog-service.js";
import { parseInstanceSpecifier } from "../features/model-providers/model-catalog-service.js";
import type { ModelProviderService } from "../features/model-providers/model-provider-service.js";
import {
  type HeaderRenderContext,
  instanceHeadersOption,
} from "../providers/instance-headers.js";
import { DEFAULT_ANTHROPIC_MAX_TOKENS } from "../providers/llm/anthropic.js";
import type { LlmClient } from "../providers/llm/types.js";
import { resolveInstanceLlmClient } from "../providers/resolve.js";
import type { ModelInvocationSnapshot } from "../providers/types.js";
import { ClientFacingRunError } from "../utils/error-sanitizer.js";
import type { ModelUsageOwner } from "./model-call-usage.js";
import type { AgentRunModelControl } from "./run-extension.js";

const responsesFallback = new WeakMap<object, Map<string, number>>();
const modelFacts = new WeakMap<
  LlmClient,
  { owner: ModelUsageOwner; effectiveOutputTokens: number | null }
>();
export const getModelExecutionFacts = (model: LlmClient) =>
  modelFacts.get(model);

function resolveEffectiveOutputTokens(
  protocol: LlmClient["protocol"],
  body?: Record<string, unknown>,
): number | null {
  const generation = body?.generationConfig as
    | Record<string, unknown>
    | undefined;
  const values = [
    body?.max_tokens,
    body?.max_completion_tokens,
    body?.max_output_tokens,
    generation?.maxOutputTokens,
  ].filter((value) => value !== undefined && value !== null);
  if (!values.length)
    return protocol === "anthropic" ? DEFAULT_ANTHROPIC_MAX_TOKENS : null;
  if (
    values.some(
      (value) =>
        typeof value !== "number" || !Number.isSafeInteger(value) || value <= 0,
    ) ||
    new Set(values).size !== 1
  )
    throw new Error("模型实际输出上限无效或冲突，请检查模型设置。");
  return values[0] as number;
}

/** 可信Run的冻结模型解析；凭据只交协议适配器，不进入调用归属或持久意图。 */
export async function resolveInstanceModelExecution(options: {
  actor: LocalActor;
  specifier: string;
  invocation?: ModelInvocationSnapshot | undefined;
  providers: Pick<ModelProviderService, "resolveCredentials">;
  catalog?: Pick<ModelCatalogService, "validateSpecifier"> | undefined;
  headers: HeaderRenderContext;
}): Promise<{
  model: LlmClient;
  owner: ModelUsageOwner;
  capabilities: { image: boolean; pdf: boolean };
  /** Concrete native invocation output cap; null means no verified wire limit. */
  effectiveOutputTokens: number | null;
}> {
  const spec = parseInstanceSpecifier(options.specifier);
  if (!spec) throw new ClientFacingRunError("请先选择供应商和模型再发送。");
  if (options.catalog) {
    const verdict = await options.catalog.validateSpecifier(
      options.actor,
      options.specifier,
    );
    if (!verdict.ok)
      throw new ClientFacingRunError(
        "所选模型已不可用，请在供应商设置中确认模型已启用。",
        { cause: new Error(verdict.message) },
      );
  }
  const credentials = await options.providers.resolveCredentials(
    options.actor,
    spec.instanceId,
    spec.model,
  );
  const invocation = options.invocation;
  if (
    invocation &&
    (invocation.providerId !== credentials.instanceId ||
      invocation.modelId !== spec.model ||
      invocation.configRevision !== credentials.configRevision)
  )
    throw new ClientFacingRunError(
      "本轮供应商或模型配置已改变，请重新确认模型选择后发送。",
    );
  const row = credentials.models?.find((model) => model.id === spec.model);
  const useResponsesApi =
    invocation?.useResponsesApi ?? credentials.useResponsesApi;
  let fallback = responsesFallback.get(options.providers);
  if (!fallback) {
    fallback = new Map();
    responsesFallback.set(options.providers, fallback);
  }
  const fallbackKey = `${options.actor.instanceId}/${credentials.instanceId}/${spec.model}`;
  const probeResponses =
    credentials.responsesApi &&
    fallback.get(fallbackKey) !== credentials.configRevision;
  const model = resolveInstanceLlmClient(
    credentials.protocol,
    spec.model,
    {
      apiKey: credentials.apiKey,
      // SDK 不独立重试；宿主按本轮治理设置执行每次实际模型请求。
      invocationMaxRetries: 0,
      ...(useResponsesApi === undefined ? {} : { useResponsesApi }),
      ...(credentials.responsesApi === undefined
        ? {}
        : { responsesApi: probeResponses }),
      ...(credentials.baseUrl ? { baseUrl: credentials.baseUrl } : {}),
      ...instanceHeadersOption(credentials.headers, options.headers),
    },
    structuredClone(invocation?.body ?? row?.extraBody),
    () => {
      fallback.set(fallbackKey, credentials.configRevision);
    },
  );
  const effectiveOutputTokens = resolveEffectiveOutputTokens(
    credentials.protocol,
    invocation?.body ?? row?.extraBody,
  );
  const owner: ModelUsageOwner = {
    provider: "instance",
    model: spec.model,
    providerInstanceId: spec.instanceId,
    ...(invocation ? { configRevision: invocation.configRevision } : {}),
    ...(invocation?.contextWindow === undefined
      ? {}
      : {
          contextWindowTokens: invocation.contextWindow,
          maxOutputTokens: effectiveOutputTokens,
        }),
  };
  modelFacts.set(model, { owner, effectiveOutputTokens });
  return {
    model,
    owner,
    effectiveOutputTokens,
    capabilities: {
      ...(invocation?.inputCapabilities ??
        resolveModelInputCapabilities(row ?? {})),
    },
  };
}

/** 单Run的当前模型；选择先冻结，模型请求入口在native输入提交后激活。 */
export function createRunModelControl(options: {
  initialModel: LlmClient;
  initialInvocation?: ModelInvocationSnapshot | undefined;
  resolve(
    invocation: ModelInvocationSnapshot,
  ): ReturnType<typeof resolveInstanceModelExecution>;
  validate(): Promise<void>;
  apply(
    execution: Awaited<ReturnType<typeof resolveInstanceModelExecution>>,
    invocation: ModelInvocationSnapshot,
  ): Promise<void>;
}): AgentRunModelControl {
  let activeModel = options.initialModel;
  let active = options.initialInvocation;
  let desired = active;
  return {
    selectInvocation(invocation) {
      desired = structuredClone(invocation);
    },
    async resolveCurrent() {
      const selected = desired;
      if (!selected || JSON.stringify(selected) === JSON.stringify(active))
        return activeModel;
      await options.validate();
      const execution = await options.resolve(selected);
      await options.validate();
      await options.apply(execution, selected);
      activeModel = execution.model;
      active = selected;
      return activeModel;
    },
  };
}
