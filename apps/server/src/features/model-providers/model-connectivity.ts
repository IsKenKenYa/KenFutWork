import { randomUUID } from "node:crypto";
import { withLlmRequestRetry } from "../../agent/llm-request-retry.js";
import {
  type HeaderRenderContext,
  renderInstanceHeaders,
} from "../../providers/instance-headers.js";
import {
  resolveInstanceAudioProvider,
  resolveInstanceImageProvider,
  resolveInstanceLlmClient,
  resolveInstanceVideoProvider,
  validateInstanceModelExtraBody,
} from "../../providers/resolve.js";
import { discoverRemoteModels } from "./discover-models.js";
import type { ResolvedInstanceCredentials } from "./model-provider-service.js";

export interface ModelConnectivityInput {
  instanceId: string;
  modelId: string;
  /** 由原生配置编译器验证的选项；禁止覆盖模型身份或凭证。 */
  extraBody?: Record<string, unknown>;
  /** 可信宿主上下文；缺省建立独立probe身份，不制造Task/Run。 */
  headerContext?: HeaderRenderContext;
}
export interface ModelConnectivityOptions {
  signal?: AbortSignal;
  timeoutMs: number | null;
  /** 总尝试次数，含首尝试；0仍只尝试一次。 */
  maxAttempts: number;
  infinite: boolean;
}
export interface ModelConnectivityResult {
  modelId: string;
  success: boolean;
  error?: { code?: string; message: string };
}

function redact(text: string, secrets: string[]): string {
  return secrets
    .filter(Boolean)
    .reduce((value, secret) => value.split(secret).join("[已隐藏]"), text);
}

function failure(
  modelId: string,
  error: unknown,
  secrets: string[],
): ModelConnectivityResult {
  const code =
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    typeof error.code === "string"
      ? error.code
      : "instance_connectivity_failed";
  return {
    modelId,
    success: false,
    error: {
      code: redact(code, secrets),
      message: redact(
        error instanceof Error ? error.message : String(error),
        secrets,
      ),
    },
  };
}

/** 真实协议调用：覆盖对话、向量、重排、图片(IGM)、视频(VGM)与语音模型。 */
async function invoke(
  credentials: ResolvedInstanceCredentials,
  input: ModelConnectivityInput,
  options: ModelConnectivityOptions,
  headers: Record<string, string> | undefined,
  signal: AbortSignal | undefined,
): Promise<void> {
  const selected = credentials.models.find(
    (model) => model.id === input.modelId && model.enabled !== false,
  );
  if (!selected) {
    throw new Error("所选模型未声明或已停用，请刷新供应商设置。");
  }
  validateInstanceModelExtraBody(selected.extraBody);
  validateInstanceModelExtraBody(input.extraBody);

  if (selected.capability === "embedding") {
    if (credentials.protocol !== "openai-compatible") {
      throw new Error(
        `当前协议 ${credentials.protocol} 暂不支持直接探测向量接口，请改用 OpenAI 兼容网关。`,
      );
    }
    const baseUrl = (
      credentials.baseUrl ?? "https://api.openai.com/v1"
    ).replace(/\/+$/, "");
    const response = await fetch(`${baseUrl}/embeddings`, {
      method: "POST",
      headers: {
        ...headers,
        "content-type": "application/json",
        Authorization: `Bearer ${credentials.apiKey}`,
      },
      body: JSON.stringify({
        ...selected.extraBody,
        model: selected.id,
        input: "ping",
      }),
      ...(signal ? { signal } : {}),
    });
    if (!response.ok) {
      throw new Error(`向量接口探测失败：HTTP ${response.status}`);
    }
    const payload = (await response.json().catch(() => null)) as {
      data?: Array<{ embedding?: unknown }>;
    } | null;
    if (!Array.isArray(payload?.data?.[0]?.embedding)) {
      throw new Error("向量接口返回格式异常，未找到 embedding 数组。");
    }
    return;
  }

  if (selected.capability === "rerank") {
    if (credentials.protocol !== "openai-compatible") {
      throw new Error(
        `当前协议 ${credentials.protocol} 暂不支持直接探测重排接口，请改用 OpenAI 兼容网关。`,
      );
    }
    const baseUrl = (
      credentials.baseUrl ?? "https://api.openai.com/v1"
    ).replace(/\/+$/, "");
    const response = await fetch(`${baseUrl}/rerank`, {
      method: "POST",
      headers: {
        ...headers,
        "content-type": "application/json",
        Authorization: `Bearer ${credentials.apiKey}`,
      },
      body: JSON.stringify({
        ...selected.extraBody,
        model: selected.id,
        query: "ping",
        documents: ["pong"],
        top_n: 1,
      }),
      ...(signal ? { signal } : {}),
    });
    if (!response.ok) {
      throw new Error(`重排接口探测失败：HTTP ${response.status}`);
    }
    return;
  }

  if (selected.capability === "image" || selected.capability === "image-edit") {
    const adapter = resolveInstanceImageProvider(credentials.protocol, {
      credentials: {
        apiKey: credentials.apiKey,
        ...(credentials.baseUrl ? { baseUrl: credentials.baseUrl } : {}),
        ...(headers ? { headers } : {}),
      },
      models: [
        {
          id: selected.id,
          name: selected.name,
          ...(selected.extraBody ? { extraBody: selected.extraBody } : {}),
          ...(selected.execution ? { execution: selected.execution } : {}),
        },
      ],
    });
    if (
      selected.execution === "async" &&
      (!adapter.startAsync || !adapter.pollAsync)
    ) {
      throw new Error(
        "当前图片协议仅支持同步直出，请将该模型执行方式设为「自动」或「同步直出」，或改用自定义媒体驱动。",
      );
    }
    if (
      credentials.protocol === "openai-compatible" ||
      credentials.protocol === "google-image"
    ) {
      await discoverRemoteModels(fetch, {
        protocol:
          credentials.protocol === "google-image"
            ? "gemini"
            : credentials.protocol,
        apiKey: credentials.apiKey,
        ...(credentials.baseUrl ? { baseUrl: credentials.baseUrl } : {}),
        ...(headers ? { headers } : {}),
      });
    }
    return;
  }

  if (selected.capability === "video") {
    const adapter = resolveInstanceVideoProvider(credentials.protocol, {
      credentials: {
        apiKey: credentials.apiKey,
        ...(credentials.baseUrl ? { baseUrl: credentials.baseUrl } : {}),
        ...(headers ? { headers } : {}),
      },
      models: [
        {
          id: selected.id,
          name: selected.name,
          ...(selected.extraBody ? { extraBody: selected.extraBody } : {}),
          ...(selected.execution ? { execution: selected.execution } : {}),
        },
      ],
    });
    if (
      selected.execution === "async" &&
      (!adapter.startAsync || !adapter.pollAsync)
    ) {
      throw new Error(
        "当前视频协议不支持异步轮询，请将该模型执行方式设为「自动」或「同步直出」，或改用自定义媒体驱动。",
      );
    }
    if (credentials.protocol === "openai-compatible") {
      await discoverRemoteModels(fetch, {
        protocol: "openai-compatible",
        apiKey: credentials.apiKey,
        ...(credentials.baseUrl ? { baseUrl: credentials.baseUrl } : {}),
        ...(headers ? { headers } : {}),
      });
    }
    return;
  }

  if (
    selected.capability === "asr" ||
    selected.capability === "tts" ||
    selected.capability === "audio"
  ) {
    resolveInstanceAudioProvider(credentials.protocol, {
      credentials: {
        apiKey: credentials.apiKey,
        ...(credentials.baseUrl ? { baseUrl: credentials.baseUrl } : {}),
        ...(headers ? { headers } : {}),
      },
      ...(selected.capability === "asr" || selected.capability === "audio"
        ? { transcribeModel: selected.id }
        : {}),
      ...(selected.capability === "tts" || selected.capability === "audio"
        ? { speechModel: selected.id }
        : {}),
      ...(selected.ttsVoice ? { voice: selected.ttsVoice } : {}),
    });
    if (credentials.protocol === "openai-compatible") {
      await discoverRemoteModels(fetch, {
        protocol: "openai-compatible",
        apiKey: credentials.apiKey,
        ...(credentials.baseUrl ? { baseUrl: credentials.baseUrl } : {}),
        ...(headers ? { headers } : {}),
      });
    }
    return;
  }

  const model = resolveInstanceLlmClient(
    credentials.protocol,
    selected.id,
    {
      apiKey: credentials.apiKey,
      ...(credentials.baseUrl ? { baseUrl: credentials.baseUrl } : {}),
      ...(headers ? { headers } : {}),
      ...(credentials.useResponsesApi !== undefined
        ? { useResponsesApi: credentials.useResponsesApi }
        : {}),
      ...(credentials.responsesApi !== undefined
        ? { responsesApi: credentials.responsesApi }
        : {}),
    },
    { ...selected.extraBody, ...input.extraBody },
  );
  await withLlmRequestRetry(
    async () => {
      const result = await model.complete({
        systemPrompt: "",
        messages: [{ role: "user", content: "请仅回复 OK。" }],
        ...(signal ? { signal } : {}),
      });
      if (result.stopReason !== "stop" && result.stopReason !== "length")
        throw new Error("模型连接测试未正常完成。");
      signal?.throwIfAborted();
    },
    {
      maxAttempts: options.maxAttempts,
      infinite: options.infinite,
      ...(signal ? { signal } : {}),
    },
  );
}

export async function testInstanceModelConnectivity(
  loadCredentials: () => Promise<ResolvedInstanceCredentials>,
  input: ModelConnectivityInput,
  options: ModelConnectivityOptions,
): Promise<ModelConnectivityResult> {
  const secrets: string[] = [];
  const deadline =
    options.timeoutMs === null
      ? undefined
      : AbortSignal.timeout(options.timeoutMs);
  const signals = [options.signal, deadline].filter(
    (signal): signal is AbortSignal => signal !== undefined,
  );
  const signal = signals.length ? AbortSignal.any(signals) : undefined;
  try {
    if (options.infinite && !signal)
      throw new Error("无限连接重试需要取消信号或整体超时设置。");
    signal?.throwIfAborted();
    const credentials = await loadCredentials();
    secrets.push(
      credentials.apiKey,
      ...Object.values(credentials.headers ?? {}),
    );
    const probeId = randomUUID();
    const headers = renderInstanceHeaders(
      credentials.headers,
      input.headerContext ?? { sessionId: probeId, threadId: probeId },
    );
    secrets.push(...Object.values(headers ?? {}));
    await invoke(credentials, input, options, headers, signal);
    return { modelId: input.modelId, success: true };
  } catch (error) {
    return failure(
      input.modelId,
      signal?.aborted ? signal.reason : error,
      secrets,
    );
  }
}
