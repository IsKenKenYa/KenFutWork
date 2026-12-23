import type {
  ProviderChatApi,
  ProviderCompat,
  ProviderInstanceModel,
  ProviderProtocol,
} from "@kenfutwork/shared";

const OPENAI_ENDPOINT_SUFFIX =
  /\/(?:chat\/completions|responses|completions|models|images\/(?:generations|edits)|videos\/generations|audio\/(?:speech|transcriptions)|embeddings|rerank)$/i;

const MEDIA_ENDPOINT_SUFFIX =
  /\/(?:(?:v1\/)?(?:images\/(?:generations|edits)|videos\/generations)|contents\/generations\/tasks|predictions)$/i;

function hasEmptyPathname(url: string): boolean {
  try {
    const parsed = new URL(url);
    return parsed.pathname === "" || parsed.pathname === "/";
  } catch {
    return false;
  }
}

/** 对话与媒体共用网关时先去掉对话请求路径，保留自定义前缀和显式 # 地址。 */
function gatewayBase(raw: string) {
  const value = raw.trim();
  return value.endsWith("#")
    ? value
    : value
        .replace(/\/+$/, "")
        .replace(
          /\/(chat\/completions|responses|messages|models(?:\/[^/]+:(?:streamGenerateContent|generateContent))?)$/i,
          "",
        )
        .replace(/\/v1beta$/i, "/v1");
}

export function providerChatTarget(api: ProviderChatApi, raw: string) {
  const protocol: ProviderProtocol =
    api === "completions" || api === "responses" ? "openai-compatible" : api;
  const baseUrl = normalizeProviderBaseUrl(protocol, gatewayBase(raw), {
    ensureOpenAiV1: true,
  });
  if (!baseUrl) throw new Error("请填写网关地址");
  return {
    protocol,
    baseUrl,
    ...(protocol === "openai-compatible"
      ? { useResponsesApi: api === "responses" }
      : {}),
  };
}

/** 目录、模型测试和执行共用同一规则。没有配置覆盖时沿用供应商的默认地址。 */
export function providerModelTarget(
  instance: {
    protocol: ProviderProtocol;
    baseUrl?: string | undefined;
    compat?: ProviderCompat | null | undefined;
  },
  model?: ProviderInstanceModel,
): { protocol: ProviderProtocol; baseUrl?: string; useResponsesApi?: boolean } {
  const { protocol, baseUrl, compat } = instance;
  if (model?.capability === "chat" && (model.chatApi || compat?.endpoints)) {
    const api =
      model.chatApi ??
      (protocol === "anthropic" || protocol === "gemini"
        ? protocol
        : (compat?.chatApi ?? "completions"));
    const address = compat?.endpoints?.[api] || baseUrl;
    if (address) return providerChatTarget(api, address);
    if (model.chatApi) {
      const openai = api === "completions" || api === "responses";
      return {
        protocol: openai ? "openai-compatible" : api,
        ...(openai ? { useResponsesApi: api === "responses" } : {}),
      };
    }
  }
  const media =
    model && ["image", "image-edit", "video"].includes(model.capability);
  let target = protocol;
  if (media) {
    const defaultMedia =
      protocol === "gemini" && model.capability !== "video"
        ? "google-image"
        : protocol === "anthropic" || protocol === "gemini"
          ? "openai-compatible"
          : protocol;
    target = model.mediaProtocol ?? compat?.mediaProtocol ?? defaultMedia;
  }
  let address = baseUrl;
  if (media) {
    if (compat?.mediaBaseUrl) address = compat.mediaBaseUrl;
    else if (
      baseUrl &&
      (protocol === "openai-compatible" ||
        protocol === "anthropic" ||
        protocol === "gemini")
    ) {
      address = gatewayBase(baseUrl);
    }
  }
  const normalized = normalizeProviderBaseUrl(
    target === "google-image" ? "gemini" : target,
    address,
    { ensureOpenAiV1: true },
  );
  return {
    protocol: target,
    ...(normalized ? { baseUrl: normalized } : {}),
    ...(target === "openai-compatible" && compat?.chatApi
      ? { useResponsesApi: compat.chatApi === "responses" }
      : {}),
  };
}

/**
 * 归一化供应商网关地址，同时兼容仅填域名/基础路径与粘贴完整请求端点
 * （如 `/v1/chat/completions`、`/v1/responses`、`/v1/messages`、`/v1/images/generations`）。
 * 末尾带 `#` 时按原路径语义保留，不做后缀剥离或 `/v1` 补全。
 */
export function normalizeProviderBaseUrl(
  protocol: ProviderProtocol,
  rawBaseUrl: string | undefined,
  options?: { ensureOpenAiV1?: boolean },
): string | undefined {
  const trimmed = rawBaseUrl?.trim();
  if (!trimmed) return undefined;

  if (trimmed.endsWith("#")) {
    const exact = trimmed.slice(0, -1).replace(/\/+$/, "");
    return exact || undefined;
  }

  let normalized = trimmed.replace(/\/+$/, "");

  if (protocol === "openai-compatible") {
    normalized = normalized.replace(OPENAI_ENDPOINT_SUFFIX, "");
    if (options?.ensureOpenAiV1 && hasEmptyPathname(normalized)) {
      return `${normalized}/v1`;
    }
    return normalized;
  }

  if (protocol === "anthropic") {
    normalized = normalized.replace(/\/(?:v1\/)?messages$/i, "");
    normalized = normalized.replace(/\/(?:v1\/)?models$/i, "");
    normalized = normalized.replace(/\/v1$/i, "");
    return normalized;
  }

  if (protocol === "gemini") {
    normalized = normalized.replace(
      /\/(?:v1(?:beta)?\/)?models(?:\/.*)?$/i,
      "",
    );
    normalized = normalized.replace(/\/v1(?:beta)?$/i, "");
    return normalized;
  }

  normalized = normalized.replace(MEDIA_ENDPOINT_SUFFIX, "");
  return normalized;
}
