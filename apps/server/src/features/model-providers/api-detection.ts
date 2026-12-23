import {
  type ProviderApiDetectionResponse,
  type ProviderChatApi,
  providerChatApiSchema,
} from "@kenfutwork/shared";
import { providerChatTarget } from "../../providers/base-url.js";
import { DISCOVER_TIMEOUT_MS } from "./discover-models.js";

/**
 * 四协议（completions / responses / anthropic / gemini）按需检测：
 * 极小无工具真实请求，按协议校验响应并拦截重定向，错误不回显密钥、请求头或上游正文。
 */

export type ApiDetectionFetch = (
  url: string,
  init?: RequestInit,
) => Promise<Response>;

export interface ApiDetectionTarget {
  apiKey: string;
  baseUrl?: string;
  endpoints?: Partial<Record<ProviderChatApi, string>>;
  headers?: Record<string, string>;
  models?: string[];
  modelByApi?: Partial<Record<ProviderChatApi, string>>;
  timeoutMs?: number;
}

type ApiDetectionItem = ProviderApiDetectionResponse["results"][number];

function buildTargetRequest(
  api: ProviderChatApi,
  targetBaseUrl: string,
  apiKey: string,
  model: string,
  headers?: Record<string, string>,
): {
  url: string;
  headers: Record<string, string>;
  body: Record<string, unknown>;
} {
  const base = targetBaseUrl.replace(/\/+$/, "");
  const common: Record<string, string> = {
    ...(headers ?? {}),
    "content-type": "application/json",
    accept: "application/json",
  };
  switch (api) {
    case "completions":
      return {
        url: `${base}/chat/completions`,
        headers: { ...common, Authorization: `Bearer ${apiKey}` },
        body: {
          model,
          messages: [{ role: "user", content: "hi" }],
          ...(/^(?:[^/]+\/)?(?:o[134]|gpt-[5-9])(?:$|[.-])/i.test(model)
            ? { max_completion_tokens: 16 }
            : { max_tokens: 1 }),
          stream: false,
        },
      };
    case "responses":
      return {
        url: `${base}/responses`,
        headers: { ...common, Authorization: `Bearer ${apiKey}` },
        body: { model, input: "hi", max_output_tokens: 16, stream: false },
      };
    case "anthropic":
      return {
        url: `${base}/v1/messages`,
        headers: {
          ...common,
          "x-api-key": apiKey,
          "anthropic-version": "2023-06-01",
        },
        body: {
          model,
          max_tokens: 1,
          messages: [{ role: "user", content: "hi" }],
          stream: false,
        },
      };
    case "gemini":
      return {
        url: `${base}/v1beta/models/${encodeURIComponent(model)}:generateContent`,
        headers: { ...common, "x-goog-api-key": apiKey },
        body: {
          contents: [{ role: "user", parts: [{ text: "hi" }] }],
          generationConfig: { maxOutputTokens: 1 },
        },
      };
  }
}

function validateResponse(
  api: ProviderChatApi,
  status: number,
  contentType: string | null,
  rawText: string,
): string | undefined {
  if (status >= 300 && status < 400) return `HTTP ${status}（拒绝跟随重定向）`;
  if (status < 200 || status >= 300) return `HTTP ${status}`;

  const type = (contentType ?? "").toLowerCase();
  if (
    type.includes("text/html") ||
    type.includes("application/xhtml") ||
    /^<!doctype\s+html\b|^<html\b/i.test(rawText.trimStart())
  ) {
    return "上游返回了 HTML 页面。";
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    return "上游返回的不是有效 JSON。";
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return "上游响应结构无效。";
  }
  const body = parsed as Record<string, unknown>;
  if (
    (body.error !== undefined && body.error !== null && body.error !== false) ||
    body.type === "error" ||
    body.status === "failed"
  ) {
    return "上游返回了错误响应。";
  }

  switch (api) {
    case "completions":
      return Array.isArray(body.choices) && body.choices.length > 0
        ? undefined
        : "响应缺少有效的 choices。";
    case "responses":
      return body.object === "response" ||
        Array.isArray(body.output) ||
        typeof body.output_text === "string"
        ? undefined
        : "响应不符合 Responses API 格式。";
    case "anthropic":
      return Array.isArray(body.content) &&
        (body.type === "message" || body.role === "assistant")
        ? undefined
        : "响应不符合 Anthropic Messages 格式。";
    case "gemini":
      return Array.isArray(body.candidates) && body.candidates.length > 0
        ? undefined
        : "响应缺少有效的 candidates。";
  }
}

async function detectOne(
  fetchFn: ApiDetectionFetch,
  api: ProviderChatApi,
  model: string,
  rawBaseUrl: string,
  apiKey: string,
  timeoutMs: number,
  headers?: Record<string, string>,
): Promise<ApiDetectionItem> {
  const startedAt = performance.now();
  const target = providerChatTarget(api, rawBaseUrl);
  const req = buildTargetRequest(api, target.baseUrl, apiKey, model, headers);
  const elapsed = () => Math.max(0, Math.round(performance.now() - startedAt));

  try {
    const response = await fetchFn(req.url, {
      method: "POST",
      headers: req.headers,
      body: JSON.stringify(req.body),
      redirect: "manual",
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (response.type === "opaqueredirect") {
      return {
        api,
        model,
        baseUrl: target.baseUrl,
        ok: false,
        elapsedMs: elapsed(),
        error: "上游返回重定向，已拒绝跟随。",
      };
    }
    const rawText =
      response.status >= 200 && response.status < 300
        ? await response.text()
        : "";
    if (response.status < 200 || response.status >= 300) {
      await response.body?.cancel();
    }
    const error = validateResponse(
      api,
      response.status,
      response.headers.get("content-type"),
      rawText,
    );
    return {
      api,
      model,
      baseUrl: target.baseUrl,
      ok: error === undefined,
      elapsedMs: elapsed(),
      ...(error !== undefined ? { error } : {}),
    };
  } catch (error) {
    const isTimeout =
      error instanceof Error &&
      (error.name === "TimeoutError" || error.name === "AbortError");
    return {
      api,
      model,
      baseUrl: target.baseUrl,
      ok: false,
      elapsedMs: elapsed(),
      error: isTimeout ? "请求超时。" : "网络请求失败。",
    };
  }
}

/** 按模型顺序执行，每个模型并发探测四种对话协议。 */
export async function detectProviderApis(
  fetchFn: ApiDetectionFetch,
  target: ApiDetectionTarget,
  signal?: AbortSignal,
): Promise<ProviderApiDetectionResponse> {
  const timeoutMs =
    target.timeoutMs !== undefined && target.timeoutMs > 0
      ? target.timeoutMs
      : DISCOVER_TIMEOUT_MS;
  const results: ApiDetectionItem[] = [];

  const runBatch = async (
    modelForApi: (api: ProviderChatApi) => string | undefined,
  ) => {
    signal?.throwIfAborted();
    const entries = providerChatApiSchema.options.flatMap((api) => {
      const model = modelForApi(api);
      const rawBaseUrl =
        target.endpoints?.[api]?.trim() || target.baseUrl?.trim();
      return model && rawBaseUrl ? [{ api, model, rawBaseUrl }] : [];
    });
    results.push(
      ...(await Promise.all(
        entries.map(({ api, model, rawBaseUrl }) =>
          detectOne(
            fetchFn,
            api,
            model,
            rawBaseUrl,
            target.apiKey,
            timeoutMs,
            target.headers,
          ),
        ),
      )),
    );
  };

  if (target.models && target.models.length > 0) {
    for (const model of target.models) await runBatch(() => model);
  } else if (target.modelByApi) {
    await runBatch((api) => target.modelByApi?.[api]);
  }
  return { results };
}
