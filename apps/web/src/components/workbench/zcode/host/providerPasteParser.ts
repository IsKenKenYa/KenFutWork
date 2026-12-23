import type {
  DiscoveredProviderModel,
  ProviderCompat,
  ProviderInstanceModel,
  ProviderProtocol,
} from "@kenfutwork/shared";
import type { ProviderApiType } from "@zcode/provider";

export interface ParsedProviderPaste {
  protocol?: ProviderProtocol;
  chatApi?: "completions" | "responses";
  baseUrl?: string;
  apiKey?: string;
  modelIds?: string[];
  models?: ProviderInstanceModel[];
  compat?: ProviderCompat;
  headers?: Record<string, string>;
  name?: string;
}

export interface HeaderPresetItem {
  id: string;
  label: string;
  headers: Record<string, string>;
}

export const MAGPIE_DEFAULT_PORT = 3425;
export const MAGPIE_DEFAULT_KEY = "magpie";
export const MAGPIE_PROTOCOL_URLS = {
  "openai-compatible": "http://127.0.0.1:3425/v1",
  anthropic: "http://127.0.0.1:3425",
  gemini: "http://127.0.0.1:3425",
} as const;

export const COMMON_HEADER_PRESETS: readonly HeaderPresetItem[] = [
  {
    id: "openrouter",
    label: "OpenRouter 来源",
    headers: {
      "HTTP-Referer": "https://kenfutwork.local",
      "X-Title": "KenFutWork",
    },
  },
  {
    id: "anthropic-beta",
    label: "Anthropic Beta",
    headers: {
      "anthropic-beta": "interleaved-thinking-2025-05-14",
    },
  },
  {
    id: "cf-gateway",
    label: "Cloudflare Gateway",
    headers: {
      "cf-aig-authorization": "Bearer YOUR_CF_TOKEN",
    },
  },
  {
    id: "session-trace",
    label: "会话追踪",
    headers: {
      "X-Session-Id": "{{sessionId}}",
    },
  },
];

/** 判断地址是否指向本机或局域网 Magpie 网关（默认端口 3425）。 */
export function isMagpieGatewayUrl(baseUrl: string | undefined): boolean {
  if (!baseUrl) return false;
  const trimmed = baseUrl.trim().replace(/#$/, "");
  try {
    const parsed = new URL(trimmed);
    const port = parsed.port;
    const host = parsed.hostname.toLowerCase();
    return (
      port === String(MAGPIE_DEFAULT_PORT) ||
      host.includes("magpie") ||
      parsed.pathname.toLowerCase().includes("/magpie")
    );
  } catch {
    return /:(?:3425)(?:\/|$)/.test(trimmed);
  }
}

/** 清理用户粘贴的 API Key（自动剥离 Bearer、KEY=、引号与换行空白）。 */
export function sanitizeApiKeyInput(raw: string): string {
  let value = raw.trim();
  if (!value) return "";
  const envMatch =
    /^(?:export\s+)?[A-Z0-9_]*(?:KEY|TOKEN)[A-Z0-9_]*\s*=\s*(.+)$/i.exec(value);
  if (envMatch?.[1]) {
    value = envMatch[1].trim();
  }
  value = value.replace(/^authorization\s*:\s*/i, "").trim();
  value = value.replace(/^bearer\s+/i, "").trim();
  if (
    (value.startsWith('"') && value.endsWith('"')) ||
    (value.startsWith("'") && value.endsWith("'")) ||
    (value.startsWith("`") && value.endsWith("`"))
  ) {
    value = value.slice(1, -1).trim();
  }
  return value.replace(/[\r\n]+/g, "").trim();
}

const KNOWN_HOST_NAMES: Readonly<Record<string, string>> = {
  "api.openai.com": "OpenAI",
  "api.anthropic.com": "Anthropic",
  "generativelanguage.googleapis.com": "Google Gemini",
  "api.deepseek.com": "DeepSeek",
  "openrouter.ai": "OpenRouter",
  "api.x.ai": "xAI",
  "api.groq.com": "Groq",
  "api.mistral.ai": "Mistral",
  "api.siliconflow.cn": "SiliconFlow",
  "api.moonshot.cn": "Moonshot",
  "api.moonshot.ai": "Moonshot",
  "api.minimaxi.com": "MiniMax",
  "api.minimax.io": "MiniMax",
  "open.bigmodel.cn": "BigModel",
  "ark.cn-beijing.volces.com": "Volcengine",
  "api.replicate.com": "Replicate",
};

/** 从网关 URL 提取简洁可读的默认供应商名称。 */
export function deriveProviderNameFromUrl(
  baseUrl: string | undefined,
  protocol?: ProviderProtocol,
): string {
  if (isMagpieGatewayUrl(baseUrl)) return "Magpie";
  if (baseUrl?.trim()) {
    try {
      const parsed = new URL(baseUrl.trim().replace(/#$/, ""));
      const host = parsed.hostname.toLowerCase();
      if (KNOWN_HOST_NAMES[host]) return KNOWN_HOST_NAMES[host];
      if (host === "127.0.0.1" || host === "localhost") {
        return parsed.port ? `本机网关 :${parsed.port}` : "本机网关";
      }
      return host.replace(/^(?:api|gateway|relay)\./, "");
    } catch {
      // 地址未输入完整时按协议给兜底名
    }
  }
  if (protocol === "anthropic") return "Anthropic";
  if (protocol === "gemini") return "Gemini";
  if (protocol === "apimart") return "APIMart";
  if (protocol === "grsai") return "GRSAI";
  if (protocol === "volces") return "Volcengine";
  if (protocol === "google-image") return "Google Image";
  if (protocol === "replicate") return "Replicate";
  if (protocol === "metaso") return "Metaso";
  return "自定义供应商";
}

/** 根据协议与 Base URL 计算实际请求地址预览（支持末尾 # 跳过自动补 /v1）。 */
export function computeEffectiveRequestUrl(input: {
  protocol: ProviderProtocol;
  chatApi?: "completions" | "responses" | undefined;
  apiFormat?: ProviderApiType | undefined;
  baseUrl: string;
}): string {
  const raw = input.baseUrl.trim();
  const suppressVersion = raw.endsWith("#");
  const stripped = (suppressVersion ? raw.slice(0, -1) : raw).replace(
    /\/+$/,
    "",
  );
  const protocol = input.protocol;

  if (protocol === "anthropic") {
    const base = stripped || "https://api.anthropic.com";
    if (suppressVersion) return `${base}/messages`;
    if (/\/v\d+(?:alpha|beta)?$/i.test(base)) return `${base}/messages`;
    return `${base}/v1/messages`;
  }
  if (protocol === "gemini") {
    const base = stripped || "https://generativelanguage.googleapis.com/v1beta";
    if (suppressVersion || /\/v\d+(?:alpha|beta)?$/i.test(base)) {
      return `${base}/models/{model}:streamGenerateContent`;
    }
    return `${base}/v1beta/models/{model}:streamGenerateContent`;
  }
  if (protocol === "openai-compatible") {
    const isResponses =
      input.chatApi === "responses" || input.apiFormat === "openai-responses";
    const suffix = isResponses ? "/responses" : "/chat/completions";
    const base = stripped || "https://api.openai.com/v1";
    if (suppressVersion || /\/v\d+(?:alpha|beta)?$/i.test(base)) {
      return `${base}${suffix}`;
    }
    return `${base}/v1${suffix}`;
  }
  if (protocol === "apimart") {
    return `${stripped || "https://api.apimart.ai"}/v1/images/generations`;
  }
  if (protocol === "grsai") {
    return `${stripped || "https://grsai.dakka.com.cn"}/v1/draw/completions`;
  }
  if (protocol === "volces") {
    return `${stripped || "https://ark.cn-beijing.volces.com/api/v3"}/images/generations`;
  }
  if (protocol === "google-image") {
    return `${stripped || "https://generativelanguage.googleapis.com/v1beta"}/models/{model}:generateContent`;
  }
  if (protocol === "replicate") {
    return `${stripped || "https://api.replicate.com/v1"}/predictions`;
  }
  if (protocol === "metaso") {
    return `${stripped || "https://metaso.cn"}/api/v1/search`;
  }
  return stripped || "-";
}

/** 识别粘贴文本中的 URL 路径，提取 baseUrl 与协议。 */
function inferFromEndpointUrl(rawUrl: string): {
  baseUrl: string;
  protocol?: ProviderProtocol;
  chatApi?: "completions" | "responses";
} {
  const cleaned = rawUrl.trim().replace(/^['"`]|['"`]$/g, "");
  if (/\/v\d+\/messages(?:[/?#]|$)/i.test(cleaned)) {
    return {
      baseUrl: cleaned.replace(/\/v\d+\/messages.*$/i, ""),
      protocol: "anthropic",
    };
  }
  if (/\/messages(?:[/?#]|$)/i.test(cleaned) && /anthropic/i.test(cleaned)) {
    return {
      baseUrl: cleaned.replace(/\/messages.*$/i, ""),
      protocol: "anthropic",
    };
  }
  if (/\/chat\/completions(?:[/?#]|$)/i.test(cleaned)) {
    return {
      baseUrl: cleaned.replace(/\/chat\/completions.*$/i, ""),
      protocol: "openai-compatible",
      chatApi: "completions",
    };
  }
  if (/\/responses(?:[/?#]|$)/i.test(cleaned)) {
    return {
      baseUrl: cleaned.replace(/\/responses.*$/i, ""),
      protocol: "openai-compatible",
      chatApi: "responses",
    };
  }
  if (/\/models\/[^/]+:(?:stream)?generateContent/i.test(cleaned)) {
    return {
      baseUrl: cleaned.replace(/\/models\/.*$/i, ""),
      protocol: "gemini",
    };
  }
  if (/\/models(?:[/?#]|$)/i.test(cleaned)) {
    return {
      baseUrl: cleaned.replace(/\/models.*$/i, ""),
      protocol: /anthropic/i.test(cleaned)
        ? "anthropic"
        : /generativelanguage\.googleapis\.com/i.test(cleaned)
          ? "gemini"
          : "openai-compatible",
    };
  }
  if (/generativelanguage\.googleapis\.com/i.test(cleaned)) {
    return { baseUrl: cleaned.replace(/\/+$/, ""), protocol: "gemini" };
  }
  if (/anthropic/i.test(cleaned)) {
    return { baseUrl: cleaned.replace(/\/+$/, ""), protocol: "anthropic" };
  }
  return { baseUrl: cleaned.replace(/\/+$/, "") };
}

function parseJsonPaste(text: string): ParsedProviderPaste | null {
  if (!text.startsWith("{")) return null;
  try {
    const obj = JSON.parse(text) as Record<string, unknown>;
    if (!obj || typeof obj !== "object" || Array.isArray(obj)) return null;
    const result: ParsedProviderPaste = {};
    const rawUrl =
      obj.baseUrl ??
      obj.base_url ??
      obj.apiBase ??
      obj.api_base ??
      obj.endpoint ??
      obj.url;
    if (typeof rawUrl === "string" && rawUrl.trim()) {
      const inferred = inferFromEndpointUrl(rawUrl);
      result.baseUrl = inferred.baseUrl;
      if (inferred.protocol) result.protocol = inferred.protocol;
      if (inferred.chatApi) result.chatApi = inferred.chatApi;
    }
    const rawKey =
      obj.apiKey ?? obj.api_key ?? obj.token ?? obj.key ?? obj.authToken;
    if (typeof rawKey === "string" && rawKey.trim()) {
      result.apiKey = sanitizeApiKeyInput(rawKey);
    }
    if (typeof obj.name === "string" && obj.name.trim()) {
      result.name = obj.name.trim();
    }
    if (typeof obj.model === "string" && obj.model.trim()) {
      result.modelIds = [obj.model.trim()];
    } else if (Array.isArray(obj.models)) {
      const ids = obj.models
        .map((item) =>
          typeof item === "string"
            ? item.trim()
            : typeof item === "object" &&
                item !== null &&
                typeof (item as { id?: unknown }).id === "string"
              ? (item as { id: string }).id.trim()
              : "",
        )
        .filter(Boolean);
      if (ids.length > 0) result.modelIds = [...new Set(ids)];
    }
    if (
      typeof obj.headers === "object" &&
      obj.headers !== null &&
      !Array.isArray(obj.headers)
    ) {
      const headers: Record<string, string> = {};
      for (const [key, value] of Object.entries(
        obj.headers as Record<string, unknown>,
      )) {
        if (typeof value === "string" && key.trim()) {
          headers[key.trim()] = value.trim();
        }
      }
      if (Object.keys(headers).length > 0) result.headers = headers;
    }
    if (!result.baseUrl && !result.apiKey && !result.modelIds?.length) {
      return null;
    }
    if (!result.name && result.baseUrl) {
      result.name = deriveProviderNameFromUrl(result.baseUrl, result.protocol);
    }
    return result;
  } catch {
    return null;
  }
}

function parseCurlPaste(text: string): ParsedProviderPaste | null {
  if (!/(?:^|\s)curl(?:\s|$)/i.test(text)) return null;
  const flat = text.replace(/\\\r?\n/g, " ");
  const result: ParsedProviderPaste = {};

  const urlMatch = /https?:\/\/[^\s'"`\\]+/i.exec(flat);
  if (urlMatch?.[0]) {
    const inferred = inferFromEndpointUrl(urlMatch[0]);
    result.baseUrl = inferred.baseUrl;
    if (inferred.protocol) result.protocol = inferred.protocol;
    if (inferred.chatApi) result.chatApi = inferred.chatApi;
  }

  const headers: Record<string, string> = {};
  const headerRegex = /(?:-H|--header)\s+(?:"([^"]+)"|'([^']+)')/g;
  let headerMatch = headerRegex.exec(flat);
  while (headerMatch) {
    const rawHeader = headerMatch[1] ?? headerMatch[2] ?? "";
    const colon = rawHeader.indexOf(":");
    if (colon > 0) {
      const name = rawHeader.slice(0, colon).trim();
      const value = rawHeader.slice(colon + 1).trim();
      const lower = name.toLowerCase();
      if (lower === "authorization") {
        result.apiKey = sanitizeApiKeyInput(value);
      } else if (lower === "x-api-key") {
        result.apiKey = sanitizeApiKeyInput(value);
        result.protocol ??= "anthropic";
      } else if (lower === "x-goog-api-key") {
        result.apiKey = sanitizeApiKeyInput(value);
        result.protocol ??= "gemini";
      } else if (lower === "anthropic-version") {
        result.protocol ??= "anthropic";
      } else if (lower !== "content-type" && lower !== "accept") {
        headers[name] = value;
      }
    }
    headerMatch = headerRegex.exec(flat);
  }
  if (Object.keys(headers).length > 0) {
    result.headers = headers;
  }

  const dataMatch =
    /(?:-d|--data|--data-raw|--data-binary)\s+(?:'([^']+)'|"([^"]+)")/.exec(
      flat,
    );
  const bodyStr = dataMatch?.[1] ?? dataMatch?.[2]?.replace(/\\"/g, '"');
  if (bodyStr) {
    try {
      const body = JSON.parse(bodyStr) as { model?: unknown };
      if (typeof body.model === "string" && body.model.trim()) {
        result.modelIds = [body.model.trim()];
      }
    } catch {
      const modelMatch = /"model"\s*:\s*"([^"]+)"/.exec(bodyStr);
      if (modelMatch?.[1]) result.modelIds = [modelMatch[1].trim()];
    }
  }

  if (!result.baseUrl && !result.apiKey && !result.modelIds?.length) {
    return null;
  }
  if (result.baseUrl) {
    result.name = deriveProviderNameFromUrl(result.baseUrl, result.protocol);
  }
  return result;
}

function parseEnvPaste(text: string): ParsedProviderPaste | null {
  const lines = text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith("#"));
  const result: ParsedProviderPaste = {};
  let matched = false;

  for (const line of lines) {
    const match = /^(?:export\s+)?([A-Z][A-Z0-9_]*)\s*=\s*(.+)$/.exec(line);
    if (!match?.[1] || !match[2]) continue;
    const key = match[1];
    const value = match[2]
      .trim()
      .replace(/^["'`]|["'`]$/g, "")
      .trim();
    if (!value) continue;

    if (
      /^(?:OPENAI|DEEPSEEK|OPENROUTER|SILICONFLOW|MOONSHOT|XAI|GROQ|LLM|API)_?(?:API_)?BASE(?:_URL)?$/i.test(
        key,
      )
    ) {
      matched = true;
      const inferred = inferFromEndpointUrl(value);
      result.baseUrl = inferred.baseUrl;
      result.protocol ??= inferred.protocol ?? "openai-compatible";
    } else if (/^ANTHROPIC_(?:BASE_URL|API_BASE)$/i.test(key)) {
      matched = true;
      result.baseUrl = value.replace(/\/+$/, "");
      result.protocol = "anthropic";
    } else if (/^(?:GEMINI|GOOGLE)_(?:BASE_URL|API_BASE)$/i.test(key)) {
      matched = true;
      result.baseUrl = value.replace(/\/+$/, "");
      result.protocol = "gemini";
    } else if (/^ANTHROPIC_(?:API_KEY|AUTH_TOKEN)$/i.test(key)) {
      matched = true;
      result.apiKey = sanitizeApiKeyInput(value);
      result.protocol ??= "anthropic";
    } else if (/^(?:GEMINI|GOOGLE)_API_KEY$/i.test(key)) {
      matched = true;
      result.apiKey = sanitizeApiKeyInput(value);
      result.protocol ??= "gemini";
    } else if (
      /^(?:OPENAI|DEEPSEEK|OPENROUTER|SILICONFLOW|MOONSHOT|XAI|GROQ|LLM|API)_?(?:API_KEY|KEY|TOKEN)$/i.test(
        key,
      )
    ) {
      matched = true;
      result.apiKey = sanitizeApiKeyInput(value);
      result.protocol ??= "openai-compatible";
    } else if (/^(?:OPENAI|ANTHROPIC|GEMINI|LLM|DEFAULT)_MODEL$/i.test(key)) {
      matched = true;
      result.modelIds = [value];
    }
  }

  if (!matched) return null;
  if (result.baseUrl) {
    result.name = deriveProviderNameFromUrl(result.baseUrl, result.protocol);
  }
  return result;
}

/** 智能解析粘贴内容（支持 curl、.env / export、JSON 片段）。 */
export function parseProviderPaste(raw: string): ParsedProviderPaste | null {
  const text = raw.trim();
  if (!text) return null;
  return parseJsonPaste(text) ?? parseCurlPaste(text) ?? parseEnvPaste(text);
}

/** 将远端发现的模型（含 Magpie 元信息）映射为标准原生模型声明。 */
export function discoveredToNativeModel(
  item: DiscoveredProviderModel,
): ProviderInstanceModel {
  return {
    id: item.id,
    name: item.name || item.id,
    capability: item.capability,
    ...(item.contextWindow !== undefined
      ? { contextWindow: item.contextWindow }
      : {}),
    ...(item.maxOutputTokens !== undefined
      ? { maxOutputTokens: item.maxOutputTokens }
      : {}),
    ...(item.vision !== undefined ? { vision: item.vision } : {}),
    ...(item.reasoningEfforts?.length
      ? { reasoningEfforts: [...item.reasoningEfforts] }
      : {}),
    enabled: true,
  };
}
