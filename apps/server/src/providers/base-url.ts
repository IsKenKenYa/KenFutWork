import type { ProviderProtocol } from "@kenfutwork/shared";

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
