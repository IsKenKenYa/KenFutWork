import type { ProviderProtocol } from "@kenfutwork/shared";
import type { ProviderApiType } from "@zcode/provider";

export interface ParsedProviderConfig {
  name: string;
  protocol: ProviderProtocol;
  apiFormat: ProviderApiType;
  baseUrl: string;
  apiKey?: string;
  modelId?: string;
  sourceKind: "curl" | "env" | "json";
}

export interface SanitizedApiKeyResult {
  cleaned: string;
  changed: boolean;
  reason?: string;
}

const PLACEHOLDER_KEY_PATTERN =
  /^\$|%\w+%$|^<.*>$|^\{\{.*\}\}$|^\[.*\]$|your[_-]?|api[_-]?key|replace[_-]?me|x{6,}|\.\.\.|…/i;

/** 清理从文档或聊天中复制时附带的零宽字符、全角符号与弯引号。 */
export function cleanPastedText(text: string): string {
  return text
    .replace(/[\u200b-\u200d\u2060\ufeff]/g, "")
    .replace(/[\u00a0\u2000-\u200a\u202f\u3000]/g, " ")
    .replace(/＝/g, "=")
    .replace(/：/g, ":")
    .replace(/[“”„]/g, '"')
    .replace(/[‘’]/g, "'")
    .trim();
}

/** 清理 API Key 粘贴中常见的 Bearer 前缀、环境变量赋值、引号与空白。 */
export function sanitizeApiKeyInput(raw: string): SanitizedApiKeyResult {
  const original = raw;
  let value = cleanPastedText(raw);
  const reasons: string[] = [];

  const envMatch =
    /^(?:export\s+|set\s+|\$env:)?[A-Za-z_][A-Za-z0-9_]*\s*=\s*(.+)$/i.exec(
      value,
    );
  if (envMatch?.[1]) {
    value = envMatch[1].trim();
    reasons.push("变量名");
  }

  if (
    (value.startsWith('"') && value.endsWith('"') && value.length >= 2) ||
    (value.startsWith("'") && value.endsWith("'") && value.length >= 2)
  ) {
    value = value.slice(1, -1).trim();
    reasons.push("引号");
  }

  if (/^bearer\s+/i.test(value)) {
    value = value.replace(/^bearer\s+/i, "").trim();
    reasons.push("Bearer 前缀");
  }

  if (/[\r\n]/.test(value)) {
    value = value.replace(/[\r\n\s]+/g, "");
    reasons.push("换行");
  }

  const changed = value !== original;
  return {
    cleaned: value,
    changed,
    ...(reasons.length > 0 ? { reason: reasons.join(" / ") } : {}),
  };
}

function isPlaceholderKey(value: string): boolean {
  const trimmed = value.trim();
  return !trimmed || trimmed.length < 6 || PLACEHOLDER_KEY_PATTERN.test(trimmed);
}

function deriveProviderName(baseUrl: string, fallback: string): string {
  try {
    const parsed = new URL(baseUrl);
    const host = parsed.hostname.replace(/^api\.|^www\./i, "");
    const first = host.split(".")[0];
    if (first) {
      return first.charAt(0).toUpperCase() + first.slice(1);
    }
  } catch {
    // 非法 URL 时使用传入名称
  }
  return fallback;
}

function normalizeEndpointUrl(
  rawUrl: string,
): {
  baseUrl: string;
  protocol: ProviderProtocol;
  apiFormat: ProviderApiType;
} | null {
  const trimmed = rawUrl.trim();
  if (!trimmed) return null;
  const withScheme = /^https?:\/\//i.test(trimmed)
    ? trimmed
    : /^[^\s/]+\.[^\s/]+|^localhost\b/i.test(trimmed)
      ? `https://${trimmed}`
      : "";
  if (!withScheme) return null;

  const clean = withScheme.replace(/[?#].*$/, "").replace(/\/+$/, "");
  if (/\/messages$/i.test(clean)) {
    return {
      baseUrl: clean.replace(/\/messages$/i, "").replace(/\/v1$/i, ""),
      protocol: "anthropic",
      apiFormat: "anthropic-messages",
    };
  }
  if (/\/responses$/i.test(clean)) {
    return {
      baseUrl: clean.replace(/\/responses$/i, ""),
      protocol: "openai-compatible",
      apiFormat: "openai-responses",
    };
  }
  if (/\/chat\/completions$/i.test(clean)) {
    return {
      baseUrl: clean.replace(/\/chat\/completions$/i, ""),
      protocol: "openai-compatible",
      apiFormat: "openai-chat-completions",
    };
  }
  if (/\/anthropic(?:\/v1)?$/i.test(clean)) {
    return {
      baseUrl: clean,
      protocol: "anthropic",
      apiFormat: "anthropic-messages",
    };
  }
  if (/generativelanguage\.googleapis\.com/i.test(clean)) {
    return {
      baseUrl: clean,
      protocol: "gemini",
      apiFormat: "google-generative-language",
    };
  }
  return {
    baseUrl: clean,
    protocol: "openai-compatible",
    apiFormat: "openai-chat-completions",
  };
}

function tokenizeShellWords(input: string): string[] {
  const words: string[] = [];
  let current: string | null = null;
  for (let i = 0; i < input.length; ) {
    const ch = input[i]!;
    if (/\s/.test(ch)) {
      if (current !== null) {
        words.push(current);
        current = null;
      }
      i += 1;
      continue;
    }
    current ??= "";
    if (ch === "'" || ch === '"') {
      const quote = ch;
      i += 1;
      while (i < input.length && input[i] !== quote) {
        if (quote === '"' && input[i] === "\\" && i + 1 < input.length) {
          i += 1;
        }
        current += input[i] ?? "";
        i += 1;
      }
      i += 1;
    } else if (ch === "\\" && i + 1 < input.length) {
      current += input[i + 1] ?? "";
      i += 2;
    } else {
      current += ch;
      i += 1;
    }
  }
  if (current !== null) words.push(current);
  return words;
}

function parseCurlSnippet(text: string): ParsedProviderConfig | null {
  const head = /^curl(?:\.exe)?(?=\s)/i.exec(text);
  if (!head) return null;
  const flattened = text
    .slice(head[0].length)
    .replace(/(?:\\|\^|`)[ \t]*\r?\n/g, " ");
  const words = tokenizeShellWords(flattened);

  let rawUrl = "";
  let body = "";
  const headers: string[] = [];
  const valuedFlags =
    /^(-[HdXuo]|--(header|data|data-raw|data-binary|json|request|url))$/;

  for (let i = 0; i < words.length; i += 1) {
    const token = words[i]!;
    let flag = token;
    let value: string | null = null;
    if (/^-[Hd]./.test(token)) {
      flag = token.slice(0, 2);
      value = token.slice(2);
    } else if (valuedFlags.test(token)) {
      value = words[i + 1] ?? "";
      i += 1;
    } else if (token.startsWith("-")) {
      continue;
    } else {
      if (!rawUrl && /^https?:\/\//i.test(token)) rawUrl = token;
      continue;
    }
    if (flag === "-H" || flag === "--header") {
      if (value) headers.push(value);
    } else if (flag === "--url") {
      if (value) rawUrl = value;
    } else if (/^(-d|--data(-raw|-binary)?|--json)$/.test(flag) && value) {
      body = value;
    }
  }

  const endpoint = normalizeEndpointUrl(rawUrl);
  if (!endpoint) return null;

  let apiKey: string | undefined;
  for (const line of headers) {
    const match =
      /^\s*(authorization|x-api-key|api-key|x-goog-api-key)\s*:\s*(.+)\s*$/i.exec(
        line,
      );
    if (!match) continue;
    const rawKey =
      match[1]?.toLowerCase() === "authorization"
        ? (match[2] ?? "").replace(/^bearer\s+/i, "").trim()
        : (match[2] ?? "").trim();
    if (!isPlaceholderKey(rawKey)) {
      apiKey = rawKey;
      break;
    }
  }

  let modelId: string | undefined;
  for (const candidate of [body, body.replace(/\\"/g, '"')]) {
    if (!candidate) continue;
    try {
      const parsed = JSON.parse(candidate) as Record<string, unknown>;
      if (typeof parsed.model === "string" && parsed.model.trim()) {
        modelId = parsed.model.trim();
        break;
      }
    } catch {
      // 非 JSON 请求体跳过
    }
  }

  return {
    name: deriveProviderName(endpoint.baseUrl, "自定义供应商"),
    protocol: endpoint.protocol,
    apiFormat: endpoint.apiFormat,
    baseUrl: endpoint.baseUrl,
    ...(apiKey ? { apiKey } : {}),
    ...(modelId ? { modelId } : {}),
    sourceKind: "curl",
  };
}

function parseJsonSnippet(text: string): ParsedProviderConfig | null {
  let parsed: unknown = null;
  for (const candidate of [text, `{${text}}`]) {
    try {
      parsed = JSON.parse(candidate.replace(/,\s*([}\]])/g, "$1"));
      break;
    } catch {
      // 尝试下一形式
    }
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return null;
  }

  const flat: Record<string, string> = {};
  const collect = (obj: Record<string, unknown>, depth: number) => {
    if (depth > 3) return;
    for (const [k, v] of Object.entries(obj)) {
      if (typeof v === "string" && v.trim() && !(k in flat)) {
        flat[k] = v.trim();
      } else if (v && typeof v === "object" && !Array.isArray(v)) {
        collect(v as Record<string, unknown>, depth + 1);
      }
    }
  };
  collect(parsed as Record<string, unknown>, 0);

  return extractFromKeyValues(flat, "json");
}

function extractFromKeyValues(
  entries: Record<string, string>,
  sourceKind: "env" | "json",
): ParsedProviderConfig | null {
  let baseUrl = "";
  let protocol: ProviderProtocol = "openai-compatible";
  let apiFormat: ProviderApiType = "openai-chat-completions";
  let apiKey: string | undefined;
  let modelId: string | undefined;
  let explicitName: string | undefined;

  for (const [rawKey, rawVal] of Object.entries(entries)) {
    const key = rawKey.trim();
    const val = rawVal.trim();
    if (!val) continue;

    if (/^(?:name|providerName)$/i.test(key) && !explicitName) {
      explicitName = val;
      continue;
    }

    if (
      /^(?:(\w+?)_)?(?:BASE_URL|API_BASE|API_URL|API_BASE_URL|ENDPOINT|BASEURL)$/i.test(
        key,
      ) &&
      !/PROXY$/i.test(key)
    ) {
      const normalized = normalizeEndpointUrl(val);
      if (!normalized) continue;
      baseUrl = normalized.baseUrl;
      if (/^(ANTHROPIC|CLAUDE)/i.test(key)) {
        protocol = "anthropic";
        apiFormat = "anthropic-messages";
      } else if (/^(GEMINI|GOOGLE)/i.test(key)) {
        protocol = "gemini";
        apiFormat = "google-generative-language";
      } else {
        protocol = normalized.protocol;
        apiFormat = normalized.apiFormat;
      }
      continue;
    }

    if (
      /^(?:(\w+?)_)?(?:API_KEY|AUTH_TOKEN|API_TOKEN|ACCESS_TOKEN|APIKEY|TOKEN)$/i.test(
        key,
      ) &&
      !/^(GITHUB|GH|NPM|AWS|HF)/i.test(key)
    ) {
      const cleaned = sanitizeApiKeyInput(val).cleaned;
      if (!isPlaceholderKey(cleaned) && !apiKey) {
        apiKey = cleaned;
      }
      continue;
    }

    if (/^(?:(\w+?)_)?MODEL$/i.test(key) && !modelId) {
      modelId = val;
    }
  }

  if (!baseUrl) return null;
  return {
    name: explicitName || deriveProviderName(baseUrl, "自定义供应商"),
    protocol,
    apiFormat,
    baseUrl,
    ...(apiKey ? { apiKey } : {}),
    ...(modelId ? { modelId } : {}),
    sourceKind,
  };
}

function parseEnvSnippet(text: string): ParsedProviderConfig | null {
  const entries: Record<string, string> = {};
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const multi = [
      ...line.matchAll(
        /(?:\b(?:export|set|setx)\s+|\$env:)?\b([A-Za-z_][A-Za-z0-9_]*)\s*=\s*("[^"]*"|'[^']*'|[^\s"';&]+)/gi,
      ),
    ];
    if (multi.length > 0) {
      for (const match of multi) {
        const key = match[1];
        const rawValue = match[2] ?? "";
        if (!key) continue;
        entries[key] = rawValue.replace(/^(["'])(.*)\1$/, "$2").trim();
      }
      continue;
    }
  }
  return extractFromKeyValues(entries, "env");
}

/** 识别粘贴的 curl 命令、环境变量或 JSON 配置，自动提取供应商连接参数。 */
export function parsePastedProviderConfig(
  raw: string,
): ParsedProviderConfig | null {
  const cleaned = cleanPastedText(raw);
  if (!cleaned) return null;
  return (
    parseCurlSnippet(cleaned) ??
    parseJsonSnippet(cleaned) ??
    parseEnvSnippet(cleaned)
  );
}

/** 根据协议、接口格式与网关地址预览最终请求路径（末尾 # 表示禁用自动补 /v1）。 */
export function computeEffectiveRequestUrl(
  protocol: ProviderProtocol | undefined,
  apiFormat: ProviderApiType,
  rawBaseUrl: string,
): string {
  const trimmed = rawBaseUrl.trim();
  if (!trimmed) return "";
  const forceRaw = trimmed.endsWith("#");
  const base = (forceRaw ? trimmed.slice(0, -1) : trimmed).replace(/\/+$/, "");
  if (!base) return "";

  if (protocol === "volces") return `${base}/contents/generations/tasks`;
  if (protocol === "apimart") return `${base}/v1/images/generations`;
  if (protocol === "grsai") return `${base}/v1/draw/nano-banana`;
  if (protocol === "comfyui") return `${base}/prompt`;
  if (protocol === "replicate") return `${base}/v1/predictions`;
  if (protocol === "dify-engine") return `${base}/v1/workflows/run`;

  if (apiFormat === "anthropic-messages" || protocol === "anthropic") {
    if (forceRaw) return `${base}/messages`;
    return base.endsWith("/v1") ? `${base}/messages` : `${base}/v1/messages`;
  }
  if (apiFormat === "google-generative-language" || protocol === "gemini") {
    if (forceRaw) return `${base}/models/{model}:streamGenerateContent`;
    return /\/v1(?:beta)?$/i.test(base)
      ? `${base}/models/{model}:streamGenerateContent`
      : `${base}/v1beta/models/{model}:streamGenerateContent`;
  }
  const suffix =
    apiFormat === "openai-responses" ? "/responses" : "/chat/completions";
  if (forceRaw) return `${base}${suffix}`;
  return /\/v\d+(?:alpha|beta)?$/i.test(base) || /\/api\/v\d+$/i.test(base)
    ? `${base}${suffix}`
    : `${base}/v1${suffix}`;
}

export interface HeaderPresetOption {
  id: string;
  label: string;
  headers: Record<string, string>;
}

/** 常用中转网关自定义请求头模板（不覆盖受保留的认证头）。 */
export const COMMON_HEADER_PRESETS: readonly HeaderPresetOption[] = [
  {
    id: "session-affinity",
    label: "会话缓存亲和头",
    headers: {
      "x-session-id": "{{sessionId}}",
      "x-thread-id": "{{threadId}}",
    },
  },
  {
    id: "openrouter-app",
    label: "OpenRouter 来源标识",
    headers: {
      "HTTP-Referer": "https://kenfutwork.app",
      "X-Title": "KenFutWork",
    },
  },
];
