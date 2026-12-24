import type {
  DiscoveredProviderModel,
  ProviderModelDiscoverResponse,
  ProviderProtocol,
} from "@kenfutwork/shared";
import { inferModelCapability, knownContextWindow } from "@kenfutwork/shared";
import { parseZCodeBuiltinModelConfigRules } from "@zcode/provider";
import { normalizeProviderBaseUrl } from "../../providers/base-url.js";
import { loadBundledModelsDevSnapshot } from "./models-dev-bundled.js";
import { findModelsDevModel } from "./models-dev-snapshot.js";
import modelRules from "./zcode-model-config-rules.json" with { type: "json" };

const builtinModelRules = parseZCodeBuiltinModelConfigRules(modelRules);
const wildcardFallbackRule = builtinModelRules.resolve({
  providerId: "__fallback__",
  modelId: "__unmatched_wildcard_probe__",
});

export interface DiscoverModelsTarget {
  protocol: ProviderProtocol;
  baseUrl?: string;
  apiKey?: string;
  headers?: Record<string, string>;
}

export type DiscoverFetch = (
  url: string,
  init?: RequestInit,
) => Promise<Response>;

export const DISCOVER_TIMEOUT_MS = 15_000;

export const DEFAULT_DISCOVER_BASE_URLS: Partial<
  Record<ProviderProtocol, string>
> = {
  "openai-compatible": "https://api.openai.com/v1",
  anthropic: "https://api.anthropic.com/v1",
  gemini: "https://generativelanguage.googleapis.com/v1beta",
  volces: "https://ark.cn-beijing.volces.com/api/v3",
};

/** 归一化拉取模型的最终端点地址；末尾 `#` 表示保持原路径不补 `/v1`。 */
export function resolveDiscoverModelsEndpoint(
  protocol: ProviderProtocol,
  rawBaseUrl?: string,
): string {
  const candidate = (
    rawBaseUrl?.trim() || DEFAULT_DISCOVER_BASE_URLS[protocol]
  )?.trim();
  if (!candidate) {
    throw new Error(`协议 ${protocol} 需要先填写网关地址才能拉取模型。`);
  }
  const forceRaw = candidate.endsWith("#");
  const stripped = (
    forceRaw
      ? candidate.slice(0, -1)
      : (normalizeProviderBaseUrl(protocol, candidate) ?? candidate)
  ).replace(/\/+$/, "");
  if (forceRaw) return `${stripped}/models`;

  if (protocol === "anthropic") {
    return stripped.endsWith("/v1")
      ? `${stripped}/models`
      : `${stripped}/v1/models`;
  }
  if (protocol === "gemini") {
    return /\/v1(?:beta)?$/i.test(stripped)
      ? `${stripped}/models`
      : `${stripped}/v1beta/models`;
  }
  // 网关可在版本段后再分协议路径，如 /v1/openai。
  return /\/v\d+(?:alpha|beta)?(?:\/|$)/i.test(new URL(stripped).pathname)
    ? `${stripped}/models`
    : `${stripped}/v1/models`;
}

function preferredSnapshotProvider(
  protocol: ProviderProtocol,
): string | undefined {
  if (protocol === "anthropic") return "anthropic";
  if (protocol === "gemini") return "google";
  if (protocol === "volces") return "volcengine";
  return undefined;
}

interface RawRemoteModel {
  id: string;
  name?: string;
  ownedBy?: string;
}

function extractRemoteModels(
  protocol: ProviderProtocol,
  payload: unknown,
): RawRemoteModel[] {
  if (!payload || typeof payload !== "object") return [];
  const obj = payload as Record<string, unknown>;
  const list = Array.isArray(obj.data)
    ? obj.data
    : Array.isArray(obj.models)
      ? obj.models
      : Array.isArray(payload)
        ? payload
        : [];
  const results: RawRemoteModel[] = [];
  const seen = new Set<string>();
  for (const item of list) {
    if (!item || typeof item !== "object") continue;
    const record = item as Record<string, unknown>;
    let rawId =
      typeof record.id === "string"
        ? record.id.trim()
        : typeof record.name === "string"
          ? record.name.trim()
          : "";
    if (protocol === "gemini" && rawId.startsWith("models/")) {
      rawId = rawId.slice("models/".length);
    }
    if (!rawId || seen.has(rawId)) continue;
    seen.add(rawId);
    const displayName =
      typeof record.display_name === "string" && record.display_name.trim()
        ? record.display_name.trim()
        : typeof record.displayName === "string" && record.displayName.trim()
          ? record.displayName.trim()
          : undefined;
    const ownedBy =
      typeof record.owned_by === "string" && record.owned_by.trim()
        ? record.owned_by.trim()
        : undefined;
    results.push({
      id: rawId,
      ...(displayName ? { name: displayName } : {}),
      ...(ownedBy ? { ownedBy } : {}),
    });
  }
  return results;
}

export async function discoverRemoteModels(
  fetchFn: DiscoverFetch,
  target: DiscoverModelsTarget,
): Promise<ProviderModelDiscoverResponse> {
  if (target.protocol === "dify-engine" || target.protocol === "comfyui") {
    throw new Error(
      `协议 ${target.protocol} 不支持通过 /models 自动拉取模型。`,
    );
  }
  const endpoint = resolveDiscoverModelsEndpoint(
    target.protocol,
    target.baseUrl,
  );
  const headers: Record<string, string> = {
    ...(target.headers ?? {}),
    accept: "application/json",
  };
  if (target.apiKey) {
    if (target.protocol === "anthropic") {
      headers["x-api-key"] = target.apiKey;
      headers["anthropic-version"] = "2023-06-01";
    } else if (target.protocol === "gemini") {
      headers["x-goog-api-key"] = target.apiKey;
    } else {
      headers.Authorization = `Bearer ${target.apiKey}`;
    }
  } else if (target.protocol === "anthropic") {
    headers["anthropic-version"] = "2023-06-01";
  }

  let response: Response;
  try {
    response = await fetchFn(endpoint, {
      method: "GET",
      redirect: "error",
      headers,
      signal: AbortSignal.timeout(DISCOVER_TIMEOUT_MS),
    });
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    throw new Error(`拉取模型请求失败（${endpoint}）：${reason}`);
  }
  const text = await response.text();
  if (!response.ok) {
    const snippet = text.trim().slice(0, 180);
    const safeSnippet = target.apiKey
      ? snippet.split(target.apiKey).join("[已隐藏]")
      : snippet;
    throw new Error(
      `远端返回 HTTP ${response.status}${safeSnippet ? `：${safeSnippet}` : ""}`,
    );
  }
  let payload: unknown;
  try {
    payload = JSON.parse(text);
  } catch {
    throw new Error("远端 /models 返回的不是合法 JSON，请检查网关地址。");
  }

  const snapshot = loadBundledModelsDevSnapshot() ?? {};
  const preferred = preferredSnapshotProvider(target.protocol);
  const rawModels = extractRemoteModels(target.protocol, payload);

  const models: DiscoveredProviderModel[] = rawModels
    .map((item) => {
      const hit = findModelsDevModel(snapshot, item.id, preferred)?.model;
      const capability = inferModelCapability(item.id, hit?.modalities?.output);
      const resolvedRule =
        capability === "chat"
          ? builtinModelRules.resolve({
              providerId: "__discover__",
              modelId: item.id,
            })
          : undefined;
      const ruleMatchedSpecific =
        resolvedRule !== undefined &&
        JSON.stringify(resolvedRule.toJSON()) !==
          JSON.stringify(wildcardFallbackRule.toJSON());
      const ruleContext = ruleMatchedSpecific
        ? resolvedRule?.properties?.contextWindow
        : undefined;
      const ruleMaxOutput = ruleMatchedSpecific
        ? resolvedRule?.optionSpecs?.maxOutputTokens?.max
        : undefined;
      const ruleVision = ruleMatchedSpecific
        ? resolvedRule?.properties?.inputFormat?.supportsImage
        : undefined;
      const ruleReasoningValues = ruleMatchedSpecific
        ? resolvedRule?.optionSpecs?.reasoningLevel?.values?.filter(
            (v) => v !== "disabled" && v !== "none" && v !== "off",
          )
        : undefined;
      const contextWindow =
        hit?.limit?.context ??
        ruleContext ??
        (capability === "chat"
          ? (knownContextWindow(item.id) ?? undefined)
          : undefined);
      const maxOutputTokens = hit?.limit?.output ?? ruleMaxOutput;
      const vision =
        hit?.modalities?.input?.includes("image") || ruleVision === true
          ? true
          : undefined;
      const reasoning =
        hit?.reasoning ||
        (ruleReasoningValues && ruleReasoningValues.length > 0)
          ? true
          : undefined;
      const model: DiscoveredProviderModel = {
        id: item.id,
        name: item.name ?? hit?.name ?? item.id,
        capability,
        ...(contextWindow ? { contextWindow } : {}),
        ...(maxOutputTokens ? { maxOutputTokens } : {}),
        ...(vision ? { vision: true } : {}),
        ...(reasoning ? { reasoning: true } : {}),
        ...(ruleReasoningValues?.length
          ? { reasoningEfforts: [...ruleReasoningValues] }
          : {}),
        ...(item.ownedBy ? { ownedBy: item.ownedBy } : {}),
      };
      return model;
    })
    .sort((a, b) => a.id.localeCompare(b.id));

  return { endpoint, models };
}
