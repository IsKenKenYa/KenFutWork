import {
  PROVIDER_DETECTION_BATCH_SIZE,
  type ProviderApiDetectionResponse,
  type ProviderChatApi,
  type ProviderCompat,
  type ProviderInstanceModel,
  type ProviderMediaProtocol,
  type ProviderProtocol,
} from "@kenfutwork/shared";
import type { ProviderApiType } from "@zcode/provider";
import { Button } from "@zui/components/ui/button.js";
import { Input } from "@zui/components/ui/input.js";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@zui/components/ui/select.js";
import {
  ActivityIcon,
  CheckIcon,
  Loader2Icon,
  SquareIcon,
  XCircleIcon,
} from "lucide-react";
import {
  type ReactNode,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";
import { sanitizeApiKeyInput } from "./providerPasteParser";
import { surfaceJson } from "./surfaceApi";

export const CHAT_APIS = [
  {
    api: "completions",
    label: "OpenAI Chat",
    apiFormat: "openai-chat-completions",
    defaultBaseUrl: "https://api.openai.com/v1",
  },
  {
    api: "responses",
    label: "OpenAI Responses",
    apiFormat: "openai-responses",
    defaultBaseUrl: "https://api.openai.com/v1",
  },
  {
    api: "anthropic",
    label: "Anthropic",
    apiFormat: "anthropic-messages",
    defaultBaseUrl: "https://api.anthropic.com",
  },
  {
    api: "gemini",
    label: "Gemini",
    apiFormat: "google-generative-language",
    defaultBaseUrl: "https://generativelanguage.googleapis.com/v1beta",
  },
] as const satisfies readonly {
  api: ProviderChatApi;
  label: string;
  apiFormat: ProviderApiType;
  defaultBaseUrl: string;
}[];

export const MEDIA_PROTOCOLS: readonly {
  value: ProviderMediaProtocol;
  label: string;
  defaultBaseUrl: string;
}[] = [
  {
    value: "openai-compatible",
    label: "OpenAI 兼容",
    defaultBaseUrl: "https://api.openai.com/v1",
  },
  {
    value: "apimart",
    label: "APIMart",
    defaultBaseUrl: "https://api.apimart.ai",
  },
  {
    value: "grsai",
    label: "GRSAI",
    defaultBaseUrl: "https://grsai.dakka.com.cn",
  },
  {
    value: "volces",
    label: "火山方舟",
    defaultBaseUrl: "https://ark.cn-beijing.volces.com/api/v3",
  },
  {
    value: "google-image",
    label: "Google Image",
    defaultBaseUrl: "https://generativelanguage.googleapis.com/v1beta",
  },
  {
    value: "replicate",
    label: "Replicate",
    defaultBaseUrl: "https://api.replicate.com/v1",
  },
  { value: "metaso", label: "Metaso", defaultBaseUrl: "https://metaso.cn" },
  {
    value: "comfyui",
    label: "ComfyUI",
    defaultBaseUrl: "http://127.0.0.1:8188",
  },
];

export const DEDICATED_MEDIA_PROTOCOLS = MEDIA_PROTOCOLS.filter(
  (item) => item.value !== "openai-compatible",
);

const MODEL_API_AUTO = "__auto__";

const MEDIA_FORMAT_PILLS: readonly {
  value: ProviderMediaProtocol | "";
  label: string;
}[] = [
  { value: "", label: "自动" },
  { value: "openai-compatible", label: "OpenAI" },
  { value: "volces", label: "火山方舟" },
];

export function modelProtocolOverrideLabel(
  model: ProviderInstanceModel,
): string | null {
  if (model.capability === "chat" && model.chatApi) {
    return chatApiLabel(model.chatApi);
  }
  if (model.capability !== "chat" && model.mediaProtocol) {
    return protocolLabel(model.mediaProtocol);
  }
  return null;
}

export function chatApiLabel(api: ProviderChatApi): string {
  return CHAT_APIS.find((item) => item.api === api)?.label ?? api;
}

export function protocolLabel(protocol: ProviderProtocol): string {
  if (protocol === "dify-engine") return "Dify";
  if (protocol === "anthropic") return "Anthropic";
  if (protocol === "gemini") return "Gemini";
  return (
    MEDIA_PROTOCOLS.find((item) => item.value === protocol)?.label ?? protocol
  );
}

export function defaultBaseUrlForProtocol(protocol: ProviderProtocol): string {
  if (protocol === "anthropic") return "https://api.anthropic.com";
  if (protocol === "gemini") {
    return "https://generativelanguage.googleapis.com/v1beta";
  }
  return (
    MEDIA_PROTOCOLS.find((item) => item.value === protocol)?.defaultBaseUrl ??
    ""
  );
}

export function isChatProviderProtocol(protocol: ProviderProtocol): boolean {
  return (
    protocol === "openai-compatible" ||
    protocol === "anthropic" ||
    protocol === "gemini"
  );
}

export function protocolToChatApi(
  protocol: ProviderProtocol,
  chatApi?: "completions" | "responses" | undefined,
): ProviderChatApi | undefined {
  if (protocol === "anthropic") return "anthropic";
  if (protocol === "gemini") return "gemini";
  if (protocol === "openai-compatible") {
    return chatApi === "responses" ? "responses" : "completions";
  }
  return undefined;
}

export function chatApiToProviderProtocol(api: ProviderChatApi): {
  protocol: ProviderProtocol;
  chatApi?: "completions" | "responses";
} {
  if (api === "anthropic") return { protocol: "anthropic" };
  if (api === "gemini") return { protocol: "gemini" };
  return {
    protocol: "openai-compatible",
    chatApi: api === "responses" ? "responses" : "completions",
  };
}

export function providerApiTypeToChatApi(
  type: ProviderApiType | null | undefined,
): ProviderChatApi {
  return (
    CHAT_APIS.find((item) => item.apiFormat === type)?.api ?? "completions"
  );
}

/** 按现有媒体解析规则过滤模型可用协议：图片不支持 metaso，视频不支持 google-image。 */
export function mediaProtocolsForCapability(
  capability: ProviderInstanceModel["capability"],
): readonly { value: ProviderMediaProtocol; label: string }[] {
  if (capability === "image" || capability === "image-edit") {
    return MEDIA_PROTOCOLS.filter((item) => item.value !== "metaso");
  }
  if (capability === "video") {
    return MEDIA_PROTOCOLS.filter((item) => item.value !== "google-image");
  }
  return [];
}

/** 单模型协议选择器（收口在模型编辑弹窗内，默认自动跟随供应商）。 */
export function ModelApiSelect({
  model,
  disabled = false,
  className,
  onChange,
}: {
  model: ProviderInstanceModel;
  disabled?: boolean | undefined;
  className?: string | undefined;
  onChange: (nextModel: ProviderInstanceModel) => void;
}) {
  const isChat = model.capability === "chat";
  const mediaOptions = isChat
    ? []
    : mediaProtocolsForCapability(model.capability);
  if (!isChat && mediaOptions.length === 0) return null;

  const currentValue = isChat
    ? (model.chatApi ?? MODEL_API_AUTO)
    : (model.mediaProtocol ?? MODEL_API_AUTO);

  const handleChange = (nextValue: string) => {
    if (isChat) {
      if (nextValue === MODEL_API_AUTO) {
        const { chatApi: _removed, ...rest } = model;
        onChange(rest);
      } else {
        onChange({ ...model, chatApi: nextValue as ProviderChatApi });
      }
      return;
    }
    if (nextValue === MODEL_API_AUTO) {
      const { mediaProtocol: _removed, ...rest } = model;
      onChange(rest);
    } else {
      onChange({
        ...model,
        mediaProtocol: nextValue as ProviderMediaProtocol,
      });
    }
  };

  return (
    <Select
      disabled={disabled}
      value={currentValue}
      onValueChange={handleChange}
    >
      <SelectTrigger
        aria-label={`模型 ${model.id || "当前"} 协议`}
        className={className ?? "h-10 w-56 text-ui-base"}
      >
        <SelectValue />
      </SelectTrigger>
      <SelectContent align="end">
        <SelectItem value={MODEL_API_AUTO}>自动</SelectItem>
        {isChat
          ? CHAT_APIS.map((item) => (
              <SelectItem key={item.api} value={item.api}>
                {item.label}
              </SelectItem>
            ))
          : mediaOptions.map((item) => (
              <SelectItem key={item.value} value={item.value}>
                {item.label}
              </SelectItem>
            ))}
      </SelectContent>
    </Select>
  );
}

export function extractUrlOrigin(url: string | undefined): string | null {
  const trimmed = url?.trim().replace(/#$/, "");
  if (!trimmed) return null;
  try {
    return new URL(trimmed).origin.toLowerCase();
  } catch {
    return null;
  }
}

/** 切换网关 host 时过滤掉指向旧网关的端点，避免把新 Key 发往旧网关。 */
export function pruneStaleOriginEndpoints(
  endpoints: Partial<Record<ProviderChatApi, string>> | undefined,
  previousBaseUrl: string | undefined,
  nextBaseUrl: string | undefined,
): Partial<Record<ProviderChatApi, string>> {
  if (!endpoints) return {};
  const prevOrigin = extractUrlOrigin(previousBaseUrl);
  const nextOrigin = extractUrlOrigin(nextBaseUrl);
  if (!prevOrigin || prevOrigin === nextOrigin) {
    return { ...endpoints };
  }
  const kept: Partial<Record<ProviderChatApi, string>> = {};
  for (const item of CHAT_APIS) {
    const val = endpoints[item.api]?.trim();
    if (val && extractUrlOrigin(val) !== prevOrigin) {
      kept[item.api] = val;
    }
  }
  return kept;
}

export function cleanEndpointsMap(
  endpoints: Partial<Record<ProviderChatApi, string>> | undefined,
): Partial<Record<ProviderChatApi, string>> | undefined {
  if (!endpoints) return undefined;
  const cleaned: Partial<Record<ProviderChatApi, string>> = {};
  for (const item of CHAT_APIS) {
    const value = endpoints[item.api]?.trim();
    if (value) cleaned[item.api] = value;
  }
  return Object.keys(cleaned).length > 0 ? cleaned : undefined;
}

/** 仅提取对话模型用于接口探测，不把媒体模型发给对话协议探测。 */
export function extractChatModelIdsForDetection(
  models: readonly ProviderInstanceModel[],
): string[] {
  const chatModels = models.filter((item) => item.capability === "chat");
  const enabled = chatModels.filter((item) => item.enabled !== false);
  const source = enabled.length > 0 ? enabled : chatModels;
  return [...new Set(source.map((item) => item.id.trim()).filter(Boolean))];
}

/**
 * 将检测结果显式应用到草稿或已有供应商：
 * 1. 成功行写入对应 endpoints，不改写未确认的地址；
 * 2. 仅当 perModel 为 true（逐个检测）时，把只通过一种协议的对话模型设为 chatApi 并保留其余属性；
 * 3. 至少一个协议可用且原默认协议未通过时，切换为已通过的一种。
 */
export function applyDetectionResultsToDraft(input: {
  results: ProviderApiDetectionResponse["results"];
  primaryBaseUrl?: string | undefined;
  currentEndpoints?: Partial<Record<ProviderChatApi, string>> | undefined;
  currentProtocol: ProviderProtocol;
  currentChatApi?: "completions" | "responses" | undefined;
  models: readonly ProviderInstanceModel[];
  perModel: boolean;
}): {
  endpoints: Partial<Record<ProviderChatApi, string>>;
  protocol: ProviderProtocol;
  chatApi?: "completions" | "responses";
  models: ProviderInstanceModel[];
  appliedCount: number;
} {
  const okRows = input.results.filter((row) => row.ok);
  const nextEndpoints: Partial<Record<ProviderChatApi, string>> = {
    ...(input.currentEndpoints ?? {}),
  };
  if (okRows.length === 0) {
    return {
      endpoints: nextEndpoints,
      protocol: input.currentProtocol,
      ...(input.currentChatApi ? { chatApi: input.currentChatApi } : {}),
      models: [...input.models],
      appliedCount: 0,
    };
  }

  const passedApis = new Set<ProviderChatApi>();
  const modelPassedApis = new Map<string, Set<ProviderChatApi>>();
  for (const row of okRows) {
    passedApis.add(row.api);
    const trimmedUrl = row.baseUrl.trim();
    if (
      trimmedUrl &&
      !input.primaryBaseUrl?.trim() &&
      !nextEndpoints[row.api]
    ) {
      nextEndpoints[row.api] = trimmedUrl;
    }
    if (input.perModel) {
      const modelId = row.model.trim();
      if (modelId) {
        const apis = modelPassedApis.get(modelId) ?? new Set<ProviderChatApi>();
        apis.add(row.api);
        modelPassedApis.set(modelId, apis);
      }
    }
  }

  const nextModels = input.perModel
    ? input.models.map((model) => {
        if (model.capability !== "chat") return model;
        const apis = modelPassedApis.get(model.id);
        if (!apis || apis.size !== 1) return model;
        const [onlyApi] = apis;
        return onlyApi && model.chatApi !== onlyApi
          ? { ...model, chatApi: onlyApi }
          : model;
      })
    : [...input.models];

  const currentApi = protocolToChatApi(
    input.currentProtocol,
    input.currentChatApi,
  );
  let nextProtocol = input.currentProtocol;
  let nextChatApi = input.currentChatApi;
  if (!currentApi || !passedApis.has(currentApi)) {
    const preferredApi =
      CHAT_APIS.find((item) => passedApis.has(item.api))?.api ?? okRows[0]?.api;
    if (preferredApi) {
      const mapped = chatApiToProviderProtocol(preferredApi);
      nextProtocol = mapped.protocol;
      nextChatApi = mapped.chatApi;
    }
  }

  return {
    endpoints: nextEndpoints,
    protocol: nextProtocol,
    ...(nextChatApi ? { chatApi: nextChatApi } : {}),
    models: nextModels,
    appliedCount: okRows.length,
  };
}

/** 合并更新 compat 字段，保留 codeUi 与其他既有兼容性开关。 */
export function mergeProviderCompat(
  base: ProviderCompat | undefined,
  patch: {
    chatApi?: "completions" | "responses" | undefined;
    endpoints?: Partial<Record<ProviderChatApi, string>> | undefined;
    mediaBaseUrl?: string | undefined;
    mediaProtocol?: ProviderMediaProtocol | "" | undefined;
    codeUi?: ProviderCompat["codeUi"] | undefined;
  },
): ProviderCompat | undefined {
  const next: ProviderCompat = { ...(base ?? {}) };
  if ("chatApi" in patch) {
    if (patch.chatApi) next.chatApi = patch.chatApi;
    else delete next.chatApi;
  }
  if ("endpoints" in patch) {
    const cleaned = cleanEndpointsMap(patch.endpoints);
    if (cleaned) next.endpoints = cleaned;
    else delete next.endpoints;
  }
  if ("mediaBaseUrl" in patch) {
    const trimmed = patch.mediaBaseUrl?.trim();
    if (trimmed) next.mediaBaseUrl = trimmed;
    else delete next.mediaBaseUrl;
  }
  if ("mediaProtocol" in patch) {
    if (patch.mediaProtocol) next.mediaProtocol = patch.mediaProtocol;
    else delete next.mediaProtocol;
  }
  if ("codeUi" in patch && patch.codeUi) {
    next.codeUi = patch.codeUi;
  }
  return Object.keys(next).length > 0 ? next : undefined;
}

export function ProviderApiDetectionControls({
  instanceId,
  protocol,
  baseUrl,
  savedBaseUrl,
  apiKey,
  headers,
  endpoints,
  models,
  disabled = false,
  applying = false,
  onApplyResults,
  renderExtraActions,
}: {
  instanceId?: string | undefined;
  protocol: ProviderProtocol;
  baseUrl?: string | undefined;
  /** 已有供应商已保存地址：切换网关 host 探测时不把新 Key 发往旧网关端点。 */
  savedBaseUrl?: string | undefined;
  apiKey?: string | undefined;
  headers?: Record<string, string> | undefined;
  endpoints?: Partial<Record<ProviderChatApi, string>> | undefined;
  models: readonly ProviderInstanceModel[];
  disabled?: boolean | undefined;
  applying?: boolean | undefined;
  onApplyResults: (
    results: ProviderApiDetectionResponse["results"],
    options: { perModel: boolean },
  ) => void | Promise<void>;
  renderExtraActions?: ReactNode | undefined;
}) {
  const [probeModel, setProbeModel] = useState("");
  const [detectingMode, setDetectingMode] = useState<
    "protocol" | "models" | null
  >(null);
  const [progress, setProgress] = useState<{
    done: number;
    total: number;
  } | null>(null);
  const [detectError, setDetectError] = useState<string | null>(null);
  const [results, setResults] = useState<
    ProviderApiDetectionResponse["results"] | null
  >(null);
  const [resultPerModel, setResultPerModel] = useState(false);
  const [appliedNotice, setAppliedNotice] = useState(false);

  const abortRef = useRef<AbortController | null>(null);

  const chatModelIds = useMemo(
    () => extractChatModelIdsForDetection(models),
    [models],
  );
  const chatModelKey = chatModelIds.join("\0");
  const trimmedBaseUrl = baseUrl?.trim() ?? "";
  const cleanKey = apiKey ? sanitizeApiKeyInput(apiKey) : "";
  const effectiveEndpoints = useMemo(
    () =>
      cleanEndpointsMap(
        savedBaseUrl
          ? pruneStaleOriginEndpoints(endpoints, savedBaseUrl, baseUrl)
          : endpoints,
      ),
    [endpoints, savedBaseUrl, baseUrl],
  );
  const endpointsKey = CHAT_APIS.map(
    (item) => effectiveEndpoints?.[item.api] ?? "",
  ).join("\0");

  const headersKey = JSON.stringify(headers);
  // biome-ignore lint/correctness/useExhaustiveDependencies: 检测输入变化时结果失效，忽略等值对象的引用变化。
  useEffect(() => {
    abortRef.current?.abort();
    abortRef.current = null;
    setDetectingMode(null);
    setProgress(null);
    setResults(null);
    setDetectError(null);
    setAppliedNotice(false);
  }, [
    instanceId,
    protocol,
    trimmedBaseUrl,
    cleanKey,
    endpointsKey,
    chatModelKey,
    headersKey,
    probeModel,
  ]);

  useEffect(() => () => abortRef.current?.abort(), []);

  const okCount = results ? results.filter((row) => row.ok).length : 0;
  const detecting = detectingMode !== null;

  const handleStop = () => {
    abortRef.current?.abort();
    abortRef.current = null;
    setDetectingMode(null);
    setProgress(null);
  };

  const handleDetect = async (perModel: boolean) => {
    if (detecting) return;
    if (!instanceId && !cleanKey) {
      setDetectError("请先填写 API Key 再检测接口。");
      return;
    }

    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    setDetectingMode(perModel ? "models" : "protocol");
    setDetectError(null);
    setAppliedNotice(false);
    setResults(null);
    setResultPerModel(perModel);

    const baseBody = {
      ...(instanceId ? { instanceId } : {}),
      ...(trimmedBaseUrl ? { baseUrl: trimmedBaseUrl } : {}),
      ...(cleanKey ? { apiKey: cleanKey } : {}),
      ...(headers ? { headers } : {}),
      protocol,
      endpoints: effectiveEndpoints ?? {},
    };

    try {
      if (perModel && chatModelIds.length > 0) {
        const batchSize = Math.max(1, PROVIDER_DETECTION_BATCH_SIZE);
        const collected: ProviderApiDetectionResponse["results"] = [];
        setProgress({ done: 0, total: chatModelIds.length });
        for (
          let offset = 0;
          offset < chatModelIds.length;
          offset += batchSize
        ) {
          if (controller.signal.aborted) return;
          const batch = chatModelIds.slice(offset, offset + batchSize);
          const response = await surfaceJson<ProviderApiDetectionResponse>(
            "/api/provider-instances/detect-apis",
            {
              method: "POST",
              headers: { "content-type": "application/json" },
              body: JSON.stringify({ ...baseBody, models: batch }),
              signal: controller.signal,
            },
          );
          if (controller.signal.aborted) return;
          collected.push(...response.results);
          setResults([...collected]);
          setProgress({
            done: Math.min(offset + batch.length, chatModelIds.length),
            total: chatModelIds.length,
          });
        }
      } else {
        const customModel = probeModel.trim();
        const response = await surfaceJson<ProviderApiDetectionResponse>(
          "/api/provider-instances/detect-apis",
          {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              ...baseBody,
              ...(customModel
                ? { model: customModel }
                : chatModelIds.length > 0
                  ? { picked: chatModelIds }
                  : {}),
            }),
            signal: controller.signal,
          },
        );
        if (controller.signal.aborted) return;
        setResults(response.results);
      }
    } catch (reason) {
      if (controller.signal.aborted) return;
      setDetectError(
        reason instanceof Error ? reason.message : "检测接口失败，请重试。",
      );
    } finally {
      if (abortRef.current === controller) {
        abortRef.current = null;
        setDetectingMode(null);
        setProgress(null);
      }
    }
  };

  const handleApply = async () => {
    if (!results || okCount === 0 || applying || detecting) return;
    setDetectError(null);
    try {
      await onApplyResults(results, { perModel: resultPerModel });
      setAppliedNotice(true);
    } catch (reason) {
      setDetectError(
        reason instanceof Error ? reason.message : "应用检测结果失败，请重试。",
      );
    }
  };

  return (
    <div className="space-y-2.5">
      <div className="flex flex-wrap items-center gap-2">
        <Input
          aria-label="测试模型"
          value={probeModel}
          disabled={disabled || detecting || applying}
          onChange={(event) => setProbeModel(event.target.value)}
          placeholder="指定模型名（可选）"
          className="h-9 w-48 font-mono text-ui-base"
        />
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={disabled || detecting || applying}
          onClick={() => void handleDetect(false)}
        >
          {detectingMode === "protocol" ? (
            <Loader2Icon className="size-3.5 animate-spin" aria-hidden="true" />
          ) : (
            <ActivityIcon className="size-3.5" aria-hidden="true" />
          )}
          检测协议
        </Button>
        {chatModelIds.length > 0 ? (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            disabled={disabled || detecting || applying}
            onClick={() => void handleDetect(true)}
          >
            {detectingMode === "models" ? (
              <Loader2Icon
                className="size-3.5 animate-spin"
                aria-hidden="true"
              />
            ) : null}
            逐个测模型
            {chatModelIds.length > PROVIDER_DETECTION_BATCH_SIZE
              ? ` (${chatModelIds.length})`
              : ""}
          </Button>
        ) : null}
        {detecting ? (
          <Button type="button" variant="ghost" size="sm" onClick={handleStop}>
            <SquareIcon className="size-3" aria-hidden="true" />
            停止
            {progress ? ` ${progress.done}/${progress.total}` : ""}
          </Button>
        ) : null}
        {renderExtraActions}
      </div>

      {detectError ? (
        <div
          role="alert"
          className="rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-ui-caption text-destructive"
        >
          {detectError}
        </div>
      ) : null}

      {results ? (
        <div
          data-testid="provider-api-detection-results"
          className="space-y-2 rounded-lg border border-border bg-surface/50 p-3 text-ui-caption"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-ui-base font-medium text-foreground">
              {resultPerModel ? "模型测试" : "协议检测"}：{okCount} 项可用 ·{" "}
              {results.length - okCount} 项失败
            </span>
            <div className="flex items-center gap-2">
              {appliedNotice ? (
                <span className="text-success">已应用</span>
              ) : null}
              <Button
                type="button"
                variant="secondary"
                size="sm"
                data-testid="apply-api-detection-button"
                disabled={okCount === 0 || applying || detecting}
                onClick={() => void handleApply()}
              >
                {applying ? (
                  <Loader2Icon
                    className="size-3.5 animate-spin"
                    aria-hidden="true"
                  />
                ) : (
                  <CheckIcon className="size-3.5" aria-hidden="true" />
                )}
                应用检测结果
              </Button>
            </div>
          </div>

          <div className="max-h-56 divide-y divide-border/60 overflow-y-auto rounded-md border border-border/70 bg-card/60 px-2.5 py-1">
            {results.map((row, idx) => (
              <div
                key={`${row.model}-${row.api}-${idx}`}
                className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 py-1.5"
              >
                <div className="flex min-w-0 items-center gap-2">
                  <span
                    className={`inline-flex shrink-0 items-center gap-1 rounded px-1.5 py-0.5 font-medium ${
                      row.ok
                        ? "bg-success/10 text-success"
                        : "bg-destructive/10 text-destructive"
                    }`}
                  >
                    {row.ok ? (
                      <CheckIcon className="size-3" aria-hidden="true" />
                    ) : (
                      <XCircleIcon className="size-3" aria-hidden="true" />
                    )}
                    {chatApiLabel(row.api)}
                  </span>
                  {row.model ? (
                    <span className="shrink-0 font-mono text-foreground">
                      {row.model}
                    </span>
                  ) : null}
                  <span
                    className="min-w-0 truncate font-mono text-foreground-subtle"
                    title={row.baseUrl}
                  >
                    {row.baseUrl}
                  </span>
                </div>
                <div className="flex shrink-0 items-center gap-2">
                  <span className="font-mono text-foreground-subtlest">
                    {row.elapsedMs}ms
                  </span>
                  {!row.ok && row.error ? (
                    <span
                      className="max-w-56 truncate text-destructive"
                      title={row.error}
                    >
                      {row.error}
                    </span>
                  ) : null}
                </div>
              </div>
            ))}
          </div>
        </div>
      ) : null}
    </div>
  );
}

/** 供应商表单共用字段行：统一标签排版，宽屏双列、小窗单列，避免长标签挤压。 */
export function ProviderFieldRow({
  label,
  htmlFor,
  labelWidth = "compact",
  children,
}: {
  label: ReactNode;
  htmlFor?: string | undefined;
  labelWidth?: "compact" | "wide" | undefined;
  children: ReactNode;
}) {
  const width = labelWidth === "wide" ? "w-46" : "w-24";
  const labelClass = `${width} max-w-full text-ui-base font-medium leading-snug text-foreground-subtle`;

  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5">
      {htmlFor ? (
        <label htmlFor={htmlFor} className={labelClass}>
          {label}
        </label>
      ) : (
        <span className={labelClass}>{label}</span>
      )}
      <div className="min-w-0 flex-[1_1_14rem]">{children}</div>
    </div>
  );
}

/** 共用的更多端点折叠面板（参考 Magpie：隐藏主协议，图片和视频收口为格式分段 + 地址一行）。 */
export function ProviderEndpoints({
  primaryChatApi,
  endpoints,
  mediaBaseUrl,
  mediaProtocol,
  onEndpointsChange,
  onMediaBaseUrlChange,
  onMediaProtocolChange,
  disabled = false,
  showChatEndpoints = true,
  showMediaOptions = showChatEndpoints,
  dirty = false,
  saving = false,
  saveError = null,
  onSave,
  extraContent,
}: {
  primaryChatApi?: ProviderChatApi | undefined;
  endpoints: Partial<Record<ProviderChatApi, string>>;
  mediaBaseUrl: string;
  mediaProtocol: ProviderMediaProtocol | "";
  onEndpointsChange: (next: Partial<Record<ProviderChatApi, string>>) => void;
  onMediaBaseUrlChange: (value: string) => void;
  onMediaProtocolChange: (value: ProviderMediaProtocol | "") => void;
  disabled?: boolean | undefined;
  showChatEndpoints?: boolean | undefined;
  showMediaOptions?: boolean | undefined;
  dirty?: boolean | undefined;
  saving?: boolean | undefined;
  saveError?: string | null | undefined;
  onSave?: (() => void | Promise<void>) | undefined;
  extraContent?: ReactNode | undefined;
}) {
  const idPrefix = useId();
  const otherChatApis = showChatEndpoints
    ? CHAT_APIS.filter((item) => item.api !== primaryChatApi)
    : [];
  if (
    otherChatApis.length === 0 &&
    !showMediaOptions &&
    !extraContent &&
    !saveError
  ) {
    return null;
  }

  const configuredCount =
    otherChatApis.filter((item) => endpoints[item.api]?.trim()).length +
    (showMediaOptions && mediaBaseUrl.trim() ? 1 : 0) +
    (showMediaOptions && mediaProtocol ? 1 : 0);

  const hasCustomMediaProtocol =
    mediaProtocol !== "" &&
    !MEDIA_FORMAT_PILLS.some((pill) => pill.value === mediaProtocol);
  const mediaPills = hasCustomMediaProtocol
    ? [
        ...MEDIA_FORMAT_PILLS,
        { value: mediaProtocol, label: protocolLabel(mediaProtocol) },
      ]
    : MEDIA_FORMAT_PILLS;
  const mediaUrlId = `${idPrefix}-media-base-url`;

  return (
    <details
      data-testid="provider-endpoints-details"
      className="rounded-lg border border-border bg-surface/40 px-3.5 py-2.5 text-ui-base"
    >
      <summary className="cursor-pointer select-none text-ui-base font-medium text-foreground-subtle hover:text-foreground">
        更多端点
        {configuredCount > 0 ? `（已填 ${configuredCount} 项）` : ""}
        {dirty ? " · 未保存" : ""}
      </summary>

      <div className="mt-3 space-y-2.5">
        {otherChatApis.map((item) => {
          const inputId = `${idPrefix}-endpoint-${item.api}`;
          return (
            <ProviderFieldRow
              key={item.api}
              label={`${item.label} 地址`}
              htmlFor={inputId}
              labelWidth="wide"
            >
              <Input
                id={inputId}
                value={endpoints[item.api] ?? ""}
                disabled={disabled || saving}
                placeholder="留空沿用上方地址"
                className="h-10 w-full font-mono text-ui-base"
                onChange={(event) =>
                  onEndpointsChange({
                    ...endpoints,
                    [item.api]: event.target.value,
                  })
                }
              />
            </ProviderFieldRow>
          );
        })}

        {showMediaOptions ? (
          <div
            className={
              otherChatApis.length > 0 ? "border-t border-border/70 pt-3" : ""
            }
          >
            <ProviderFieldRow
              label="图片和视频地址"
              htmlFor={mediaUrlId}
              labelWidth="wide"
            >
              <div className="flex flex-wrap items-center gap-2">
                <fieldset
                  aria-label="图片和视频格式"
                  className="inline-flex shrink-0 items-center rounded-lg border border-border bg-surface p-0.5"
                >
                  {mediaPills.map((pill) => {
                    const active = mediaProtocol === pill.value;
                    return (
                      <button
                        key={pill.value || "auto"}
                        type="button"
                        disabled={disabled || saving}
                        aria-pressed={active}
                        onClick={() => onMediaProtocolChange(pill.value)}
                        className={`rounded-md px-2.5 py-1.5 text-ui-sm transition-colors ${
                          active
                            ? "bg-card font-medium text-foreground shadow-2xs"
                            : "text-foreground-subtle hover:text-foreground"
                        }`}
                      >
                        {pill.label}
                      </button>
                    );
                  })}
                </fieldset>
                <Input
                  id={mediaUrlId}
                  value={mediaBaseUrl}
                  disabled={disabled || saving}
                  placeholder="留空沿用上方地址"
                  className="h-10 min-w-44 flex-1 font-mono text-ui-base"
                  onChange={(event) => onMediaBaseUrlChange(event.target.value)}
                />
              </div>
            </ProviderFieldRow>
          </div>
        ) : null}

        {extraContent}

        {saveError ? (
          <p role="alert" className="text-ui-caption text-destructive">
            {saveError}
          </p>
        ) : null}

        {onSave ? (
          <div className="flex justify-end pt-1">
            <Button
              type="button"
              variant="secondary"
              size="sm"
              disabled={disabled || saving || !dirty}
              onClick={() => void onSave()}
            >
              {saving ? (
                <Loader2Icon
                  className="size-3.5 animate-spin"
                  aria-hidden="true"
                />
              ) : null}
              保存端点
            </Button>
          </div>
        ) : null}
      </div>
    </details>
  );
}
