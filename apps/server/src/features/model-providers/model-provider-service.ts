import { randomUUID } from "node:crypto";
import type {
  InstanceContext,
  ProviderApiDetectionRequest,
  ProviderApiDetectionResponse,
  ProviderChatApi,
  ProviderCompat,
  ProviderInstanceCreateRequest,
  ProviderInstanceModel,
  ProviderInstanceResponse,
  ProviderInstanceUpdateRequest,
  ProviderModelDiscoverRequest,
  ProviderModelDiscoverResponse,
  ProviderPreset,
  ProviderProbeResult,
  ProviderProtocol,
} from "@kenfutwork/shared";
import {
  inferModelCapability,
  providerChatApiSchema,
  providerCompatSchema,
  providerInstanceModelSchema,
} from "@kenfutwork/shared";
import { providerModelTarget } from "../../providers/base-url.js";
import { renderInstanceHeaders } from "../../providers/instance-headers.js";
import type {
  LocalActor,
  LocalInstanceService,
} from "../local-instance/types.js";
import { detectProviderApis } from "./api-detection.js";
import {
  DEFAULT_DISCOVER_BASE_URLS,
  type DiscoverFetch,
  discoverRemoteModels,
} from "./discover-models.js";
import {
  createLocalCredentialStore,
  type LocalCredentialStore,
} from "./local-credential-store.js";
import {
  type ModelConnectivityInput,
  type ModelConnectivityOptions,
  type ModelConnectivityResult,
  testInstanceModelConnectivity,
} from "./model-connectivity.js";
import { loadBundledModelsDevSnapshot } from "./models-dev-bundled.js";
import { listProviderPresets } from "./models-dev-snapshot.js";
import { type ProbeFetch, type ProbeTarget, probeInstance } from "./probe.js";
import type {
  ModelProviderRepository,
  ProviderInstancePatch,
  ProviderInstanceRecord,
} from "./repository.js";

/**
 * modelProviders 缝（DEC-7 / DEC-20）：本地实例供应商 CRUD + 凭据解析。
 * 元数据唯一保存在 Postgres，Key 由实例数据目录的 LocalCredentialStore 持有。
 * 普通响应不含 Key；授权设置通过 readCredential 按需读取。
 */

export class ModelProviderServiceError extends Error {
  readonly exposeToClient = true;
  readonly statusCode: number;
  readonly code:
    | "instance_not_found"
    | "instance_create_failed"
    | "instance_update_failed"
    | "instance_delete_failed"
    | "instance_query_failed"
    | "instance_probe_failed"
    | "instance_revision_conflict"
    | "instance_model_unavailable"
    | "credential_unavailable";

  constructor(
    code: ModelProviderServiceError["code"],
    message: string,
    statusCode = 500,
  ) {
    super(message);
    this.name = "ModelProviderServiceError";
    this.code = code;
    this.statusCode = statusCode;
  }
}

/** 实例运行时凭据供适配器使用；普通目录与持久事件不携带 Key。 */
export interface ResolvedInstanceCredentials {
  instanceId: string;
  name: string;
  protocol: ProviderProtocol;
  baseUrl?: string;
  apiKey: string;
  useResponsesApi?: boolean;
  responsesApi?: boolean;
  compat?: Record<string, unknown>;
  /** 自定义请求头（原值，含占位符）：调用方按会话上下文渲染后再交给适配器。 */
  headers?: Record<string, string>;
  models: ProviderInstanceModel[];
  /** 实例配置修订号：异步任务落盘修订与当前不一致即拒（跨修订防护）。 */
  configRevision: number;
}

function mapModels(row: ProviderInstanceRecord) {
  return (row.models ?? []).map((model) =>
    providerInstanceModelSchema.parse(model),
  );
}

function parseHttpOrigin(raw: string | null | undefined): string | null {
  const trimmed = raw?.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(
      trimmed.endsWith("#") ? trimmed.slice(0, -1) : trimmed,
    );
    return parsed.protocol === "http:" || parsed.protocol === "https:"
      ? parsed.origin
      : null;
  } catch {
    return null;
  }
}

function effectiveBaseUrl(row: ProviderInstanceRecord) {
  return (
    row.base_url?.trim() ||
    DEFAULT_DISCOVER_BASE_URLS[row.protocol as ProviderProtocol]
  );
}

/** 检测草稿与正式保存都要移除从旧网关沿用的接口，保留用户单独配置的地址。 */
function withoutOldEndpoints(
  endpoints: ProviderCompat["endpoints"],
  stored: ProviderCompat["endpoints"],
  oldOrigin: string,
) {
  const next = { ...endpoints };
  for (const api of providerChatApiSchema.options) {
    if (next[api] === stored?.[api] && parseHttpOrigin(next[api]) === oldOrigin)
      delete next[api];
  }
  return next;
}

function checkProbeOrigins(row: ProviderInstanceRecord, targets: string[]) {
  const saved = providerCompatSchema.parse(row.compat ?? {});
  const origins = [
    effectiveBaseUrl(row),
    ...Object.values(saved.endpoints ?? {}),
  ].map(parseHttpOrigin);
  for (const url of targets) {
    const origin = parseHttpOrigin(url);
    if (!origin || !origins.includes(origin)) {
      throw new ModelProviderServiceError(
        "instance_probe_failed",
        "已保存的凭据或请求头只能用于同源地址。请先保存新地址或重新填写凭据。",
        403,
      );
    }
  }
}

function pickModelForApi(
  api: ProviderChatApi,
  chatModels: string[],
): string | undefined {
  const pattern =
    api === "gemini"
      ? /gemini/i
      : api === "anthropic"
        ? /claude/i
        : /^(?:gpt|o[134]|chatgpt)/i;
  return chatModels.find((id) => pattern.test(id)) ?? chatModels[0];
}

function toResponse(row: ProviderInstanceRecord): ProviderInstanceResponse {
  return {
    id: row.id,
    scope: "local",
    name: row.name,
    protocol: row.protocol as ProviderProtocol,
    ...(row.base_url !== null ? { baseUrl: row.base_url } : {}),
    hasCredential: Boolean(row.api_key_ref),
    configRevision: Number(row.config_revision),
    models: mapModels(row),
    ...(row.compat ? { compat: row.compat } : {}),
    // 自定义头只回键名，值不回显（与 MCP env/envKeys 同口径）。
    headerKeys: Object.keys(row.headers ?? {}),
    enabled: row.enabled,
    ...(row.probe_result
      ? { probe: row.probe_result as ProviderProbeResult }
      : {}),
  };
}

function toCredentials(
  row: ProviderInstanceRecord,
  apiKey: string,
  modelId?: string,
) {
  const models = mapModels(row);
  const target = providerModelTarget(
    {
      protocol: row.protocol as ProviderProtocol,
      baseUrl: row.base_url ?? undefined,
      compat: row.compat,
    },
    modelId ? models.find((model) => model.id === modelId) : undefined,
  );
  if (target.protocol !== row.protocol && !target.baseUrl) {
    throw new ModelProviderServiceError(
      "instance_model_unavailable",
      "请在供应商设置中填写所选模型的接口地址。",
      400,
    );
  }
  return {
    instanceId: row.id,
    name: row.name,
    ...target,
    apiKey,
    ...(row.compat ? { compat: row.compat } : {}),
    ...(row.headers ? { headers: row.headers } : {}),
    models,
    configRevision: Number(row.config_revision),
    // 已声明的格式走精确 native API，未声明格式由能力探测辅助。
    ...((row.probe_result as { responsesApi?: boolean } | null)
      ?.responsesApi === true
      ? { responsesApi: true }
      : {}),
  };
}

/** 请求体 → 列补丁（仅含显式给出的字段）。 */
function toPatch(input: ProviderInstanceUpdateRequest) {
  const patch: ProviderInstancePatch = {};
  if (input.name !== undefined) patch.name = input.name;
  if (input.protocol !== undefined) patch.protocol = input.protocol;
  if (input.baseUrl !== undefined) patch.base_url = input.baseUrl;
  if (input.models !== undefined) patch.models = input.models;
  if (input.compat !== undefined) patch.compat = input.compat;
  // 自定义头整体覆盖：显式 `{}` 即清空。
  if (input.headers !== undefined) patch.headers = input.headers;
  if (input.enabled !== undefined) patch.enabled = input.enabled;
  return patch;
}

/** 配置提交后的失效信号；不携带凭据、自定义头或模型请求内容。 */
export interface ModelProviderChangeEvent {
  readonly instanceId: string;
  readonly providerId: string;
  /** 删除后不存在新修订。 */
  readonly configRevision?: number;
}

export interface ModelProviderService {
  /** 注入替身可省略；真实服务在更新、删除或探测改变修订后同步通知。 */
  onChanged?(
    listener: (event: ModelProviderChangeEvent) => void | Promise<void>,
  ): () => void;
  testModelConnectivity(
    actor: LocalActor,
    input: ModelConnectivityInput,
    options: ModelConnectivityOptions,
  ): Promise<ModelConnectivityResult>;
  listInstances(actor: LocalActor): Promise<ProviderInstanceResponse[]>;
  createInstance(
    actor: LocalActor,
    input: ProviderInstanceCreateRequest,
  ): Promise<ProviderInstanceResponse>;
  updateInstance(
    actor: LocalActor,
    providerId: string,
    input: ProviderInstanceUpdateRequest,
  ): Promise<ProviderInstanceResponse>;
  deleteInstance(actor: LocalActor, providerId: string): Promise<void>;
  /** 授权设置按需读取明文；未配置返回 null，磁盘与格式故障照常上抛。 */
  readCredential(actor: LocalActor, providerId: string): Promise<string | null>;
  resolveCredentials(
    actor: LocalActor,
    providerId: string,
    modelId?: string,
  ): Promise<ResolvedInstanceCredentials>;
  /** 后台路径也限定当前本地实例，不依赖接入客户端或访问令牌。 */
  resolveCredentialsById(
    providerId: string,
    modelId?: string,
  ): Promise<ResolvedInstanceCredentials>;
  probeInstance(
    actor: LocalActor,
    providerId: string,
    fetchFn?: ProbeFetch,
  ): Promise<ProviderProbeResult>;
  detectApis(
    actor: LocalActor,
    input: ProviderApiDetectionRequest,
    signal?: AbortSignal,
  ): Promise<ProviderApiDetectionResponse>;
  discoverModels(
    actor: LocalActor,
    input: ProviderModelDiscoverRequest,
    fetchFn?: DiscoverFetch,
  ): Promise<ProviderModelDiscoverResponse>;
  listProviderPresets(): ProviderPreset[];
}

export function createModelProviderService(options: {
  repository: ModelProviderRepository;
  localInstance: LocalInstanceService;
}): ModelProviderService {
  const { repository, localInstance } = options;
  const stores = new Map<string, LocalCredentialStore>();
  const listeners = new Set<
    (event: ModelProviderChangeEvent) => void | Promise<void>
  >();

  async function notifyChanged(event: ModelProviderChangeEvent): Promise<void> {
    const notified = await Promise.allSettled(
      [...listeners].map((listener) =>
        Promise.resolve().then(() => listener({ ...event })),
      ),
    );
    for (const result of notified)
      if (result.status === "rejected")
        console.warn("[model-providers] 配置已提交，变更通知失败。");
  }

  function credentials(context: InstanceContext): LocalCredentialStore {
    let store = stores.get(context.dataDir);
    if (!store) {
      store = createLocalCredentialStore(context.dataDir);
      stores.set(context.dataDir, store);
    }
    return store;
  }

  async function findProvider(
    context: InstanceContext,
    providerId: string,
  ): Promise<ProviderInstanceRecord> {
    const row = await repository.findInstance(context.instanceId, providerId);
    if (!row) {
      throw new ModelProviderServiceError(
        "instance_not_found",
        "找不到该供应商实例。",
        404,
      );
    }
    return row;
  }

  async function readKey(
    context: InstanceContext,
    row: ProviderInstanceRecord,
  ): Promise<string | null> {
    return row.api_key_ref === null
      ? null
      : credentials(context).get(row.api_key_ref);
  }

  async function resolveRow(
    context: InstanceContext,
    row: ProviderInstanceRecord,
    modelId?: string,
  ): Promise<ResolvedInstanceCredentials> {
    if (!row.enabled) {
      throw new ModelProviderServiceError(
        "credential_unavailable",
        `供应商实例 ${row.name} 已停用。`,
        409,
      );
    }
    const apiKey = await readKey(context, row);
    if (apiKey === null) {
      throw new ModelProviderServiceError(
        "credential_unavailable",
        "该供应商尚未配置 API Key，请先在供应商设置中配置。",
        409,
      );
    }
    return toCredentials(row, apiKey, modelId);
  }

  function validateKey(
    key: string | null | undefined,
    code: "instance_create_failed" | "instance_update_failed",
  ): void {
    if (key === "") {
      throw new ModelProviderServiceError(
        code,
        "API Key 不能为空字符串；清除凭据请使用 null。",
        400,
      );
    }
  }

  async function updateMetadata(
    context: InstanceContext,
    providerId: string,
    patch: ProviderInstancePatch,
    expectedRevision: number | undefined,
  ): Promise<ProviderInstanceRecord> {
    const row = await repository.updateInstance(
      context.instanceId,
      providerId,
      patch,
      expectedRevision,
    );
    if (row) return row;
    if (
      expectedRevision !== undefined &&
      (await repository.findInstance(context.instanceId, providerId))
    ) {
      throw new ModelProviderServiceError(
        "instance_revision_conflict",
        "供应商配置已发生变化，请刷新后重新保存。",
        409,
      );
    }
    throw new ModelProviderServiceError(
      "instance_not_found",
      "找不到该供应商实例。",
      404,
    );
  }

  const service: ModelProviderService = {
    onChanged(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    async testModelConnectivity(actor, input, options) {
      return testInstanceModelConnectivity(
        () =>
          service.resolveCredentials(actor, input.instanceId, input.modelId),
        input,
        options,
      );
    },

    async listInstances(actor) {
      const context = await localInstance.resolve(actor);
      return (await repository.listInstances(context.instanceId)).map(
        toResponse,
      );
    },

    async createInstance(actor, input) {
      const context = await localInstance.resolve(actor);
      validateKey(input.apiKey, "instance_create_failed");
      const providerId = randomUUID();
      const key = input.apiKey ?? null;
      const row = await credentials(context).change(
        providerId,
        key,
        async () => {
          const created = await repository.insertInstance({
            id: providerId,
            instanceId: context.instanceId,
            ...(input.baseUrl !== undefined ? { baseUrl: input.baseUrl } : {}),
            ...(input.compat !== undefined ? { compat: input.compat } : {}),
            ...(input.headers !== undefined ? { headers: input.headers } : {}),
            apiKeyRef: key === null ? null : providerId,
            enabled: input.enabled ?? true,
            models: input.models,
            name: input.name,
            protocol: input.protocol,
          });
          if (!created) {
            throw new ModelProviderServiceError(
              "instance_create_failed",
              "无法创建供应商实例。",
            );
          }
          return created;
        },
      );
      return toResponse(row);
    },

    async updateInstance(actor, providerId, input) {
      const context = await localInstance.resolve(actor);
      validateKey(input.apiKey, "instance_update_failed");
      const patch = toPatch(input);
      let revision = input.expectedRevision;
      if (input.baseUrl !== undefined || input.protocol !== undefined) {
        const current = await findProvider(context, providerId);
        const origin = parseHttpOrigin(effectiveBaseUrl(current));
        const nextBase =
          (input.baseUrl ?? current.base_url)?.trim() ||
          DEFAULT_DISCOVER_BASE_URLS[
            input.protocol ?? (current.protocol as ProviderProtocol)
          ];
        if (origin && origin !== parseHttpOrigin(nextBase) && current.compat) {
          const saved = providerCompatSchema.parse(current.compat);
          const next = { ...(input.compat ?? saved) };
          if (next.endpoints) {
            const endpoints = withoutOldEndpoints(
              next.endpoints,
              saved.endpoints,
              origin,
            );
            if (Object.keys(endpoints).length) next.endpoints = endpoints;
            else delete next.endpoints;
          }
          if (
            next.mediaBaseUrl === saved.mediaBaseUrl &&
            parseHttpOrigin(next.mediaBaseUrl) === origin
          )
            delete next.mediaBaseUrl;
          patch.compat = next;
          revision ??= Number(current.config_revision);
        }
      }
      if (input.apiKey !== undefined) {
        patch.api_key_ref = input.apiKey === null ? null : providerId;
      }
      if (Object.keys(patch).length === 0) {
        throw new ModelProviderServiceError(
          "instance_update_failed",
          "没有要更新的字段。",
          400,
        );
      }
      const commit = (credentialChanged = false) =>
        updateMetadata(
          context,
          providerId,
          { ...patch, credential_changed: credentialChanged },
          revision,
        );
      const row =
        input.apiKey === undefined
          ? await commit()
          : await credentials(context).change(providerId, input.apiKey, commit);
      await notifyChanged({
        instanceId: context.instanceId,
        providerId,
        configRevision: Number(row.config_revision),
      });
      return toResponse(row);
    },

    async deleteInstance(actor, providerId) {
      const context = await localInstance.resolve(actor);
      const row = await repository.findInstance(context.instanceId, providerId);
      if (!row) return;
      const deleted = await credentials(context).change(
        row.api_key_ref ?? providerId,
        null,
        () => repository.deleteInstance(context.instanceId, providerId),
      );
      if (deleted > 0)
        await notifyChanged({ instanceId: context.instanceId, providerId });
    },

    async readCredential(actor, providerId) {
      const context = await localInstance.resolve(actor);
      return readKey(context, await findProvider(context, providerId));
    },

    async resolveCredentials(actor, providerId, modelId) {
      const context = await localInstance.resolve(actor);
      return resolveRow(
        context,
        await findProvider(context, providerId),
        modelId,
      );
    },

    async resolveCredentialsById(providerId, modelId) {
      const context = await localInstance.getContext();
      return resolveRow(
        context,
        await findProvider(context, providerId),
        modelId,
      );
    },

    listProviderPresets() {
      return listProviderPresets(loadBundledModelsDevSnapshot() ?? {});
    },

    async probeInstance(actor, providerId, fetchFn) {
      const context = await localInstance.resolve(actor);
      const row = await findProvider(context, providerId);
      const previousRevision = Number(row.config_revision);
      const resolved = await resolveRow(context, row);
      const chatModel = resolved.models.find(
        (model) => model.capability === "chat" && model.enabled !== false,
      )?.id;
      if (
        !chatModel &&
        (resolved.protocol === "openai-compatible" ||
          resolved.protocol === "anthropic")
      ) {
        throw new ModelProviderServiceError(
          "instance_model_unavailable",
          "该供应商尚未声明启用的聊天模型，无法探测。",
          409,
        );
      }
      const baseUrl =
        resolved.baseUrl ??
        (resolved.protocol === "anthropic"
          ? "https://api.anthropic.com/v1"
          : null);
      if (!baseUrl) {
        throw new ModelProviderServiceError(
          "instance_probe_failed",
          "该实例未声明 baseUrl，无法探测（openai-compatible 协议必须显式配置）。",
        );
      }
      const probeId = randomUUID();
      const renderedHeaders = renderInstanceHeaders(resolved.headers, {
        sessionId: probeId,
        threadId: probeId,
      });
      const target: ProbeTarget = {
        protocol: resolved.protocol,
        baseUrl,
        apiKey: resolved.apiKey,
        ...(chatModel ? { model: chatModel } : {}),
        ...(renderedHeaders ? { headers: renderedHeaders } : {}),
      };
      const result = await probeInstance(fetchFn ?? fetch, target);
      const updated = await repository.setProbeResult(
        context.instanceId,
        providerId,
        result,
      );
      if (updated && Number(updated.config_revision) !== previousRevision)
        await notifyChanged({
          instanceId: context.instanceId,
          providerId,
          configRevision: Number(updated.config_revision),
        });
      return result;
    },

    async detectApis(actor, input, signal) {
      let row: ProviderInstanceRecord | null = null;
      let storedKey: string | null = null;
      let storedHeaders: Record<string, string> | undefined;

      if (input.instanceId) {
        const context = await localInstance.resolve(actor);
        row = await findProvider(context, input.instanceId);
        if (input.apiKey === undefined) storedKey = await readKey(context, row);
        storedHeaders = row.headers ?? undefined;
      }

      const usingStoredKey = input.apiKey === undefined && storedKey !== null;
      const apiKey = input.apiKey ?? storedKey ?? undefined;
      if (!apiKey) {
        throw new ModelProviderServiceError(
          "credential_unavailable",
          "请先填写 API Key 再执行协议检测。",
          400,
        );
      }

      const usingStoredHeaders =
        input.headers === undefined &&
        storedHeaders !== undefined &&
        Object.keys(storedHeaders).length > 0;
      const rawHeaders = input.headers ?? storedHeaders;

      const protocol =
        input.protocol ?? (row?.protocol as ProviderProtocol | undefined);
      const savedBaseUrl = row?.base_url?.trim() || undefined;
      const inputBaseUrl = input.baseUrl?.trim() || undefined;
      const baseUrl =
        inputBaseUrl ??
        savedBaseUrl ??
        (protocol && DEFAULT_DISCOVER_BASE_URLS[protocol]);
      const savedEndpoints = row
        ? providerCompatSchema.parse(row.compat ?? {}).endpoints
        : undefined;

      const oldOrigin = row && parseHttpOrigin(effectiveBaseUrl(row));
      const requestedEndpoints = input.endpoints ?? savedEndpoints ?? {};
      const endpoints =
        oldOrigin && oldOrigin !== parseHttpOrigin(baseUrl)
          ? withoutOldEndpoints(requestedEndpoints, savedEndpoints, oldOrigin)
          : requestedEndpoints;

      const targetUrls = providerChatApiSchema.options
        .map((api) => endpoints[api] ?? baseUrl)
        .filter((url): url is string => Boolean(url));
      if (targetUrls.length === 0) {
        throw new ModelProviderServiceError(
          "instance_probe_failed",
          "请先填写网关地址再执行协议检测。",
          400,
        );
      }

      if (row && (usingStoredKey || usingStoredHeaders)) {
        checkProbeOrigins(row, targetUrls);
      }

      const probeId = randomUUID();
      let renderedHeaders: Record<string, string> | undefined;
      try {
        renderedHeaders = renderInstanceHeaders(rawHeaders, {
          sessionId: probeId,
          threadId: probeId,
        });
      } catch (error) {
        throw new ModelProviderServiceError(
          "instance_probe_failed",
          error instanceof Error ? error.message : "自定义请求头无效。",
          400,
        );
      }

      const savedModels = row ? mapModels(row) : [];
      const isChat = (id: string) => {
        const saved = savedModels.find((model) => model.id === id);
        return saved
          ? saved.capability === "chat"
          : inferModelCapability(id) === "chat";
      };
      const transport: DiscoverFetch = (url, init) =>
        fetch(url, {
          ...init,
          signal:
            signal && init?.signal
              ? AbortSignal.any([signal, init.signal])
              : (init?.signal ?? signal ?? null),
        });
      const commonTarget = {
        apiKey,
        ...(baseUrl ? { baseUrl } : {}),
        ...(Object.keys(endpoints).length > 0 ? { endpoints } : {}),
        ...(renderedHeaders ? { headers: renderedHeaders } : {}),
      };

      const requested = input.model ? [input.model] : input.models;
      if (requested) {
        const models = [...new Set(requested)].filter(isChat);
        if (models.length === 0) {
          throw new ModelProviderServiceError(
            "instance_model_unavailable",
            "所选模型均非对话模型，无法用于对话协议检测。",
            400,
          );
        }
        return detectProviderApis(
          transport,
          { ...commonTarget, models },
          signal,
        );
      }

      let chatModels = input.picked?.length
        ? input.picked.filter(isChat)
        : savedModels
            .filter(
              (model) => model.capability === "chat" && model.enabled !== false,
            )
            .map((model) => model.id);

      if (chatModels.length === 0) {
        const discoverProtocol: ProviderProtocol =
          protocol === "anthropic" ||
          protocol === "gemini" ||
          protocol === "openai-compatible"
            ? protocol
            : "openai-compatible";
        const discoverBaseUrl =
          discoverProtocol === "anthropic"
            ? (endpoints.anthropic ?? baseUrl)
            : discoverProtocol === "gemini"
              ? (endpoints.gemini ?? baseUrl)
              : (endpoints.completions ?? endpoints.responses ?? baseUrl);
        if (!discoverBaseUrl) {
          throw new ModelProviderServiceError(
            "instance_model_unavailable",
            "请填写网关地址或指定测试模型。",
            400,
          );
        }
        try {
          const discovered = await discoverRemoteModels(transport, {
            protocol: discoverProtocol,
            baseUrl: discoverBaseUrl,
            apiKey,
            ...(renderedHeaders ? { headers: renderedHeaders } : {}),
          });
          chatModels = discovered.models
            .filter((model) => model.capability === "chat")
            .map((model) => model.id);
        } catch {
          throw new ModelProviderServiceError(
            "instance_model_unavailable",
            "无法自动获取对话模型，请手动指定对话模型后重试。",
            400,
          );
        }
      }

      if (chatModels.length === 0) {
        throw new ModelProviderServiceError(
          "instance_model_unavailable",
          "未找到可用的对话模型，请手动指定对话模型后重试。",
          400,
        );
      }

      const modelByApi: Partial<Record<ProviderChatApi, string>> = {};
      for (const api of providerChatApiSchema.options) {
        const chosen = pickModelForApi(api, chatModels);
        if (chosen) modelByApi[api] = chosen;
      }
      return detectProviderApis(
        transport,
        { ...commonTarget, modelByApi },
        signal,
      );
    },

    async discoverModels(actor, input, fetchFn) {
      let protocol = input.protocol;
      let baseUrl = input.baseUrl;
      let apiKey = input.apiKey;
      let rawHeaders = input.headers;

      if (input.instanceId) {
        const context = await localInstance.resolve(actor);
        const row = await findProvider(context, input.instanceId);
        protocol = protocol ?? (row.protocol as ProviderProtocol);
        baseUrl =
          baseUrl?.trim() ||
          row.base_url ||
          DEFAULT_DISCOVER_BASE_URLS[protocol];
        if (
          (!apiKey && row.api_key_ref) ||
          (!rawHeaders && Object.keys(row.headers ?? {}).length)
        ) {
          checkProbeOrigins(row, [baseUrl ?? ""]);
        }
        apiKey ??= (await readKey(context, row)) ?? undefined;
        rawHeaders = rawHeaders ?? row.headers ?? undefined;
      }
      if (!protocol) {
        throw new ModelProviderServiceError(
          "instance_probe_failed",
          "请先选择接口协议再拉取模型。",
          400,
        );
      }
      const probeId = randomUUID();
      const renderedHeaders = renderInstanceHeaders(rawHeaders, {
        sessionId: probeId,
        threadId: probeId,
      });
      try {
        return await discoverRemoteModels(fetchFn ?? fetch, {
          protocol,
          ...(baseUrl ? { baseUrl } : {}),
          ...(apiKey ? { apiKey } : {}),
          ...(renderedHeaders ? { headers: renderedHeaders } : {}),
        });
      } catch (error) {
        throw new ModelProviderServiceError(
          "instance_probe_failed",
          error instanceof Error ? error.message : "拉取远端模型失败。",
          502,
        );
      }
    },
  };
  return service;
}
