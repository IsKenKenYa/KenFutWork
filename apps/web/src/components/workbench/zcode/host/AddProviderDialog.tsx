import type {
  DiscoveredProviderModel,
  ModelCapability,
  ProviderInstanceModel,
  ProviderInstanceResponse,
  ProviderModelDiscoverResponse,
  ProviderProtocol,
} from "@kenfutwork/shared";
import { Button } from "@zui/components/ui/button.js";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@zui/components/ui/dialog.js";
import { Input } from "@zui/components/ui/input.js";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@zui/components/ui/select.js";
import { useServices } from "@zui/hooks/useServices.js";
import {
  ActivityIcon,
  ClipboardPasteIcon,
  EyeIcon,
  EyeOffIcon,
  LayoutGridIcon,
  Loader2Icon,
  PlusIcon,
  RefreshCwIcon,
  XIcon,
  ZapIcon,
} from "lucide-react";
import { useEffect, useId, useMemo, useState } from "react";
import {
  computeEffectiveRequestUrl,
  deriveProviderNameFromUrl,
  discoveredToNativeModel,
  type ParsedProviderPaste,
  parseProviderPaste,
  sanitizeApiKeyInput,
} from "./providerPasteParser";
import { surfaceJson } from "./surfaceApi";

type ChatProtocolOption =
  | "openai-chat"
  | "openai-responses"
  | "anthropic"
  | "gemini";

const CHAT_PROTOCOL_OPTIONS: readonly {
  value: ChatProtocolOption;
  label: string;
}[] = [
  { value: "openai-chat", label: "OpenAI Chat" },
  { value: "openai-responses", label: "OpenAI Responses" },
  { value: "anthropic", label: "Anthropic" },
  { value: "gemini", label: "Gemini" },
];

const MEDIA_PROTOCOL_OPTIONS: readonly {
  value: ProviderProtocol;
  label: string;
}[] = [
  { value: "apimart", label: "APIMart" },
  { value: "grsai", label: "GRSAI" },
  { value: "volces", label: "Volcengine" },
  { value: "google-image", label: "Google Image" },
  { value: "replicate", label: "Replicate" },
  { value: "metaso", label: "Metaso" },
];

const DEFAULT_BASE_URLS: Partial<Record<ProviderProtocol, string>> = {
  "openai-compatible": "https://api.openai.com/v1",
  anthropic: "https://api.anthropic.com",
  gemini: "https://generativelanguage.googleapis.com/v1beta",
  apimart: "https://api.apimart.ai",
  grsai: "https://grsai.dakka.com.cn",
  volces: "https://ark.cn-beijing.volces.com/api/v3",
  "google-image": "https://generativelanguage.googleapis.com/v1beta",
  replicate: "https://api.replicate.com/v1",
  metaso: "https://metaso.cn",
};

function resolveSelectionProtocol(
  selection: ChatProtocolOption | ProviderProtocol,
): { protocol: ProviderProtocol; chatApi?: "completions" | "responses" } {
  if (selection === "openai-chat") {
    return { protocol: "openai-compatible", chatApi: "completions" };
  }
  if (selection === "openai-responses") {
    return { protocol: "openai-compatible", chatApi: "responses" };
  }
  if (selection === "anthropic") return { protocol: "anthropic" };
  if (selection === "gemini") return { protocol: "gemini" };
  return { protocol: selection };
}

function defaultModelCapability(protocol: ProviderProtocol): ModelCapability {
  if (
    protocol === "openai-compatible" ||
    protocol === "anthropic" ||
    protocol === "gemini"
  ) {
    return "chat";
  }
  return "image";
}

export function AddProviderDialog({
  open,
  onOpenChange,
  initialPaste,
  onCreated,
  onOpenTemplates,
  onOpenMagpie,
  hasTemplates,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  initialPaste?: ParsedProviderPaste | null | undefined;
  onCreated: (providerId: string, modelCount: number) => void;
  onOpenTemplates: () => void;
  onOpenMagpie: () => void;
  hasTemplates: boolean;
}) {
  const { providerSettingsService } = useServices();
  const baseUrlId = useId();
  const apiKeyId = useId();
  const nameId = useId();
  const modelInputId = useId();

  const [selection, setSelection] = useState<
    ChatProtocolOption | ProviderProtocol
  >("openai-chat");
  const [name, setName] = useState("");
  const [baseUrl, setBaseUrl] = useState("");
  const [apiKey, setApiKey] = useState("");
  const [apiKeyVisible, setApiKeyVisible] = useState(false);
  const [headers, setHeaders] = useState<Record<string, string> | undefined>(
    undefined,
  );
  const [models, setModels] = useState<ProviderInstanceModel[]>([]);
  const [modelInput, setModelInput] = useState("");
  const [pasteNotice, setPasteNotice] = useState<string | null>(null);
  const [discovering, setDiscovering] = useState(false);
  const [testingConn, setTestingConn] = useState(false);
  const [connFeedback, setConnFeedback] = useState<string | null>(null);
  const [discovered, setDiscovered] = useState<DiscoveredProviderModel[]>([]);
  const [discoverFilter, setDiscoverFilter] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const applyParsed = (parsed: ParsedProviderPaste) => {
    const tags: string[] = [];
    if (parsed.protocol) {
      if (parsed.protocol === "openai-compatible") {
        setSelection(
          parsed.chatApi === "responses" ? "openai-responses" : "openai-chat",
        );
      } else {
        setSelection(parsed.protocol);
      }
      tags.push("协议");
    }
    if (parsed.baseUrl) {
      setBaseUrl(parsed.baseUrl);
      tags.push("地址");
    }
    if (parsed.apiKey) {
      setApiKey(parsed.apiKey);
      tags.push("Key");
    }
    if (parsed.name) {
      setName(parsed.name);
    }
    if (parsed.headers && Object.keys(parsed.headers).length > 0) {
      setHeaders(parsed.headers);
      tags.push("请求头");
    }
    if (parsed.modelIds?.length) {
      const cap = defaultModelCapability(
        parsed.protocol ?? "openai-compatible",
      );
      setModels((prev) => {
        const existing = new Set(prev.map((item) => item.id));
        const next = [...prev];
        for (const id of parsed.modelIds ?? []) {
          if (!existing.has(id)) {
            next.push({ id, name: id, capability: cap, enabled: true });
          }
        }
        return next;
      });
      tags.push("模型");
    }
    if (tags.length > 0) {
      setPasteNotice(`已识别 ${tags.join(" · ")}`);
    }
  };

  // biome-ignore lint/correctness/useExhaustiveDependencies: 每次打开弹窗时重置草稿并按需应用外部粘贴解析结果。
  useEffect(() => {
    if (!open) return;
    setSelection("openai-chat");
    setName("");
    setBaseUrl("");
    setApiKey("");
    setApiKeyVisible(false);
    setHeaders(undefined);
    setModels([]);
    setModelInput("");
    setPasteNotice(null);
    setConnFeedback(null);
    setDiscovered([]);
    setDiscoverFilter("");
    setError(null);
    if (initialPaste) {
      applyParsed(initialPaste);
    }
  }, [open, initialPaste]);

  const { protocol, chatApi } = resolveSelectionProtocol(selection);
  const isChatProtocol =
    protocol === "openai-compatible" ||
    protocol === "anthropic" ||
    protocol === "gemini";
  const selectedMediaProtocol = isChatProtocol ? "" : protocol;

  const previewUrl = useMemo(
    () =>
      computeEffectiveRequestUrl({
        protocol,
        chatApi,
        baseUrl: baseUrl || DEFAULT_BASE_URLS[protocol] || "",
      }),
    [protocol, chatApi, baseUrl],
  );

  const derivedName = useMemo(
    () => deriveProviderNameFromUrl(baseUrl, protocol),
    [baseUrl, protocol],
  );

  const selectedModelIds = useMemo(
    () => new Set(models.map((item) => item.id)),
    [models],
  );

  const addManualModel = () => {
    const id = modelInput.trim();
    if (!id) return;
    if (!selectedModelIds.has(id)) {
      setModels((prev) => [
        ...prev,
        {
          id,
          name: id,
          capability: defaultModelCapability(protocol),
          enabled: true,
        },
      ]);
    }
    setModelInput("");
  };

  const toggleDiscoveredModel = (item: DiscoveredProviderModel) => {
    setModels((prev) => {
      if (prev.some((existing) => existing.id === item.id)) {
        return prev.filter((existing) => existing.id !== item.id);
      }
      return [...prev, discoveredToNativeModel(item)];
    });
  };

  const handleTestConnection = async () => {
    const cleanKey = sanitizeApiKeyInput(apiKey);
    if (!cleanKey) {
      setError("请先填写 API Key 再测试连接。");
      return;
    }
    setTestingConn(true);
    setError(null);
    setConnFeedback(null);
    const started = Date.now();
    try {
      const effectiveBase =
        baseUrl.trim() || DEFAULT_BASE_URLS[protocol] || undefined;
      const response = await surfaceJson<ProviderModelDiscoverResponse>(
        "/api/provider-instances/discover-models",
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            protocol,
            ...(effectiveBase ? { baseUrl: effectiveBase } : {}),
            apiKey: cleanKey,
            ...(headers ? { headers } : {}),
          }),
        },
      );
      const elapsed = Math.max(1, Date.now() - started);
      setConnFeedback(`连通 · ${response.models.length} 个模型 · ${elapsed}ms`);
      if (discovered.length === 0 && response.models.length > 0) {
        setDiscovered(response.models);
      }
    } catch (reason) {
      setError(
        reason instanceof Error
          ? reason.message
          : "测试连接失败，请核对地址与密钥。",
      );
    } finally {
      setTestingConn(false);
    }
  };

  const handleDiscover = async () => {
    const cleanKey = sanitizeApiKeyInput(apiKey);
    if (!cleanKey) {
      setError("请先填写 API Key 再拉取模型列表。");
      return;
    }
    setDiscovering(true);
    setError(null);
    try {
      const effectiveBase =
        baseUrl.trim() || DEFAULT_BASE_URLS[protocol] || undefined;
      const response = await surfaceJson<ProviderModelDiscoverResponse>(
        "/api/provider-instances/discover-models",
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            protocol,
            ...(effectiveBase ? { baseUrl: effectiveBase } : {}),
            apiKey: cleanKey,
            ...(headers ? { headers } : {}),
          }),
        },
      );
      setDiscovered(response.models);
      setDiscoverFilter("");
    } catch (reason) {
      setError(
        reason instanceof Error ? reason.message : "拉取远端模型失败，请重试。",
      );
    } finally {
      setDiscovering(false);
    }
  };

  const filteredDiscovered = useMemo(() => {
    const lower = discoverFilter.trim().toLowerCase();
    return lower
      ? discovered.filter(
          (item) =>
            item.id.toLowerCase().includes(lower) ||
            item.name.toLowerCase().includes(lower),
        )
      : discovered;
  }, [discovered, discoverFilter]);

  const visibleDiscovered = useMemo(
    () => filteredDiscovered.slice(0, 60),
    [filteredDiscovered],
  );

  const handleSave = async () => {
    if (saving) return;
    const cleanUrl = baseUrl.trim() || DEFAULT_BASE_URLS[protocol] || "";
    const cleanKey = sanitizeApiKeyInput(apiKey);
    if (protocol === "openai-compatible" && !cleanUrl) {
      setError("请填写网关地址。");
      return;
    }
    const finalModels = [...models];
    const pendingId = modelInput.trim();
    if (pendingId && !finalModels.some((item) => item.id === pendingId)) {
      finalModels.push({
        id: pendingId,
        name: pendingId,
        capability: defaultModelCapability(protocol),
        enabled: true,
      });
    }
    setSaving(true);
    setError(null);
    try {
      const created = await surfaceJson<ProviderInstanceResponse>(
        "/api/provider-instances",
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            name: name.trim() || derivedName,
            protocol,
            ...(cleanUrl ? { baseUrl: cleanUrl } : {}),
            ...(cleanKey ? { apiKey: cleanKey } : {}),
            ...(headers ? { headers } : {}),
            ...(chatApi ? { compat: { chatApi } } : {}),
            models: finalModels,
            enabled: true,
          }),
        },
      );
      await providerSettingsService.refresh("add-provider");
      onOpenChange(false);
      onCreated(created.id, finalModels.length);
    } catch (reason) {
      setError(
        reason instanceof Error ? reason.message : "创建供应商失败，请重试。",
      );
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        data-testid="add-provider-dialog"
        className="max-h-[90vh] w-[min(92vw,780px)] sm:max-w-[780px] p-6 gap-5 grid-rows-[auto_minmax(0,1fr)_auto] overflow-clip"
      >
        <DialogHeader>
          <DialogTitle>添加供应商</DialogTitle>
          <DialogDescription className="sr-only">
            手动填写供应商连接与模型
          </DialogDescription>
        </DialogHeader>

        <div className="min-h-0 space-y-5 overflow-y-auto pr-1">
          <div className="flex items-center gap-2.5 rounded-lg border border-dashed border-border bg-surface/50 px-3.5 py-2.5">
            <ClipboardPasteIcon
              className="size-4 shrink-0 text-foreground-subtle"
              aria-hidden="true"
            />
            <input
              type="text"
              aria-label="智能粘贴导入"
              placeholder="粘贴 curl / .env / JSON 自动填表"
              value=""
              onChange={(event) => {
                const parsed = parseProviderPaste(event.target.value);
                if (parsed) applyParsed(parsed);
              }}
              onPaste={(event) => {
                const text = event.clipboardData.getData("text");
                const parsed = parseProviderPaste(text);
                if (parsed) {
                  event.preventDefault();
                  applyParsed(parsed);
                }
              }}
              className="min-w-0 flex-1 bg-transparent text-ui-base text-foreground placeholder:text-foreground-subtlest outline-none"
            />
            {pasteNotice ? (
              <span className="shrink-0 rounded bg-primary/10 px-2 py-0.5 text-ui-sm text-primary">
                {pasteNotice}
              </span>
            ) : null}
          </div>

          <div className="space-y-4">
            <div className="grid grid-cols-[88px_minmax(0,1fr)] items-start gap-x-4">
              <span className="pt-2 text-ui-base text-foreground-subtle">
                协议
              </span>
              <div className="flex flex-wrap items-center gap-2">
                <div className="flex flex-wrap items-center gap-1 rounded-lg border border-border bg-surface p-1">
                  {CHAT_PROTOCOL_OPTIONS.map((option) => (
                    <button
                      key={option.value}
                      type="button"
                      onClick={() => setSelection(option.value)}
                      className={`rounded-md px-3.5 py-1.5 text-ui-base font-medium transition-colors ${
                        selection === option.value
                          ? "bg-card text-foreground shadow-xs"
                          : "text-foreground-subtle hover:text-foreground"
                      }`}
                    >
                      {option.label}
                    </button>
                  ))}
                </div>
                <Select
                  value={selectedMediaProtocol}
                  onValueChange={(value) =>
                    setSelection(value as ProviderProtocol)
                  }
                >
                  <SelectTrigger
                    aria-label="媒体协议"
                    className="h-9 w-36 text-ui-base"
                  >
                    <SelectValue placeholder="媒体协议" />
                  </SelectTrigger>
                  <SelectContent>
                    {MEDIA_PROTOCOL_OPTIONS.map((option) => (
                      <SelectItem key={option.value} value={option.value}>
                        {option.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            </div>

            <div className="space-y-1.5">
              <div className="grid grid-cols-[88px_minmax(0,1fr)] items-center gap-x-4">
                <label
                  htmlFor={baseUrlId}
                  className="text-ui-base text-foreground-subtle"
                >
                  网关地址
                </label>
                <Input
                  id={baseUrlId}
                  value={baseUrl}
                  onChange={(event) => setBaseUrl(event.target.value)}
                  placeholder={DEFAULT_BASE_URLS[protocol] ?? "https://..."}
                  className="h-10 w-full font-mono text-ui-base"
                />
              </div>
              <div className="grid grid-cols-[88px_minmax(0,1fr)] gap-x-4">
                <span />
                <span
                  className="truncate font-mono text-ui-sm text-foreground-subtlest"
                  title={previewUrl}
                >
                  {previewUrl}
                </span>
              </div>
            </div>

            <div className="grid grid-cols-[88px_minmax(0,1fr)] items-center gap-x-4">
              <label
                htmlFor={apiKeyId}
                className="text-ui-base text-foreground-subtle"
              >
                API Key
              </label>
              <div className="relative min-w-0">
                <Input
                  id={apiKeyId}
                  type={apiKeyVisible ? "text" : "password"}
                  value={apiKey}
                  onChange={(event) => setApiKey(event.target.value)}
                  onPaste={(event) => {
                    const text = event.clipboardData.getData("text");
                    const cleaned = sanitizeApiKeyInput(text);
                    if (cleaned !== text) {
                      event.preventDefault();
                      setApiKey(cleaned);
                    }
                  }}
                  placeholder="sk-..."
                  className="h-10 w-full pr-10 font-mono text-ui-base"
                />
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  aria-label={apiKeyVisible ? "隐藏密钥" : "显示密钥"}
                  className="absolute top-1/2 right-1.5 -translate-y-1/2"
                  onClick={() => setApiKeyVisible((value) => !value)}
                >
                  {apiKeyVisible ? (
                    <EyeOffIcon className="size-4" />
                  ) : (
                    <EyeIcon className="size-4" />
                  )}
                </Button>
              </div>
            </div>

            <div className="grid grid-cols-[88px_minmax(0,1fr)] items-center gap-x-4">
              <label
                htmlFor={nameId}
                className="text-ui-base text-foreground-subtle"
              >
                名称
              </label>
              <Input
                id={nameId}
                value={name}
                onChange={(event) => setName(event.target.value)}
                placeholder={derivedName}
                className="h-10 w-full text-ui-base"
              />
            </div>
          </div>

          <div className="space-y-3 border-t border-border pt-4">
            <div className="flex items-center justify-between gap-2">
              <label
                htmlFor={modelInputId}
                className="text-ui-base font-medium text-foreground"
              >
                模型列表
              </label>
              {isChatProtocol ? (
                <div className="flex items-center gap-2">
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    disabled={testingConn || discovering}
                    onClick={() => void handleTestConnection()}
                  >
                    {testingConn ? (
                      <Loader2Icon className="size-3.5 animate-spin" />
                    ) : (
                      <ActivityIcon className="size-3.5" />
                    )}
                    测试连接
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={discovering || testingConn}
                    onClick={() => void handleDiscover()}
                  >
                    {discovering ? (
                      <Loader2Icon className="size-3.5 animate-spin" />
                    ) : (
                      <RefreshCwIcon className="size-3.5" />
                    )}
                    拉取模型
                  </Button>
                </div>
              ) : null}
            </div>
            {connFeedback ? (
              <div className="text-ui-sm text-success">{connFeedback}</div>
            ) : null}

            <div className="flex items-center gap-2">
              <Input
                id={modelInputId}
                value={modelInput}
                onChange={(event) => setModelInput(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Enter") {
                    event.preventDefault();
                    addManualModel();
                  }
                }}
                placeholder="输入模型 ID 回车添加"
                className="h-10 min-w-0 flex-1 font-mono text-ui-base"
              />
              <Button
                type="button"
                variant="secondary"
                size="default"
                onClick={addManualModel}
              >
                <PlusIcon className="size-4" />
                添加
              </Button>
            </div>

            {models.length > 0 ? (
              <div className="flex flex-wrap gap-2">
                {models.map((item) => (
                  <span
                    key={item.id}
                    className="inline-flex items-center gap-1.5 rounded-md border border-border bg-surface px-2.5 py-1 font-mono text-ui-sm text-foreground"
                  >
                    {item.id}
                    <button
                      type="button"
                      aria-label={`移除 ${item.id}`}
                      onClick={() =>
                        setModels((prev) =>
                          prev.filter((entry) => entry.id !== item.id),
                        )
                      }
                      className="text-foreground-subtle hover:text-foreground"
                    >
                      <XIcon className="size-3.5" />
                    </button>
                  </span>
                ))}
              </div>
            ) : null}

            {discovered.length > 0 ? (
              <div className="space-y-2.5 rounded-lg border border-border bg-surface/40 p-3">
                <div className="flex items-center justify-between gap-2">
                  <Input
                    value={discoverFilter}
                    onChange={(event) => setDiscoverFilter(event.target.value)}
                    placeholder={`筛选已发现 ${discovered.length} 个模型`}
                    className="h-8 flex-1 text-ui-sm"
                  />
                  <button
                    type="button"
                    className="shrink-0 text-ui-sm text-foreground-subtle hover:text-foreground"
                    onClick={() => {
                      const additions = visibleDiscovered
                        .filter((item) => !selectedModelIds.has(item.id))
                        .map(discoveredToNativeModel);
                      setModels((prev) => [...prev, ...additions]);
                    }}
                  >
                    全选显示
                  </button>
                </div>
                <div className="flex max-h-48 flex-wrap gap-2 overflow-y-auto">
                  {visibleDiscovered.map((item) => {
                    const active = selectedModelIds.has(item.id);
                    return (
                      <button
                        key={item.id}
                        type="button"
                        onClick={() => toggleDiscoveredModel(item)}
                        className={`rounded-md border px-2.5 py-1 font-mono text-ui-sm transition-colors ${
                          active
                            ? "border-primary bg-primary/10 text-primary"
                            : "border-border bg-card text-foreground-subtle hover:text-foreground"
                        }`}
                      >
                        {item.id}
                      </button>
                    );
                  })}
                </div>
                {filteredDiscovered.length > visibleDiscovered.length ? (
                  <div className="text-ui-sm text-foreground-subtle">
                    显示前 {visibleDiscovered.length} / 共{" "}
                    {filteredDiscovered.length} 个
                  </div>
                ) : null}
              </div>
            ) : null}
          </div>

          {error ? (
            <div
              role="alert"
              className="rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-ui-sm text-destructive"
            >
              {error}
            </div>
          ) : null}
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border pt-3">
          <div className="flex items-center gap-1.5">
            {hasTemplates ? (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                data-testid="add-provider-open-templates"
                onClick={() => {
                  onOpenChange(false);
                  onOpenTemplates();
                }}
              >
                <LayoutGridIcon className="size-3.5" aria-hidden="true" />
                从模板选择
              </Button>
            ) : null}
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => {
                onOpenChange(false);
                onOpenMagpie();
              }}
            >
              <ZapIcon className="size-3.5" aria-hidden="true" />
              接入 Magpie
            </Button>
          </div>
          <div className="flex items-center gap-2">
            <Button
              type="button"
              variant="ghost"
              disabled={saving}
              onClick={() => onOpenChange(false)}
            >
              取消
            </Button>
            <Button
              type="button"
              disabled={saving}
              onClick={() => void handleSave()}
            >
              {saving ? (
                <Loader2Icon className="size-3.5 animate-spin" />
              ) : null}
              保存供应商
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
