import type {
  DiscoveredProviderModel,
  ModelCapability,
  ProviderChatApi,
  ProviderInstanceModel,
  ProviderInstanceResponse,
  ProviderModelDiscoverResponse,
} from "@kenfutwork/shared";
import { Checkbox } from "@kenfutwork/ui";
import { Button } from "@zui/components/ui/button.js";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@zui/components/ui/dialog.js";
import { Input } from "@zui/components/ui/input.js";
import { useServices } from "@zui/hooks/useServices.js";
import { SettingsSegmentedTabs } from "@zui/settings/SettingsSegmentedTabs.js";
import { CheckIcon, Loader2Icon, RefreshCwIcon, ZapIcon } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  mergeProviderCompat,
  ProviderFieldRow,
  protocolToChatApi,
} from "./ProviderEndpoints";
import {
  discoveredToNativeModel,
  isMagpieGatewayUrl,
  MAGPIE_DEFAULT_KEY,
  MAGPIE_PROTOCOL_URLS,
  sanitizeApiKeyInput,
} from "./providerPasteParser";
import { surfaceJson } from "./surfaceApi";

type MagpieProtocol = keyof typeof MAGPIE_PROTOCOL_URLS;

const MAGPIE_PROTOCOL_OPTIONS: readonly {
  value: MagpieProtocol;
  label: string;
}[] = [
  { value: "openai-compatible", label: "OpenAI 兼容" },
  { value: "anthropic", label: "Anthropic" },
  { value: "gemini", label: "Gemini" },
];

const CAPABILITY_LABELS: Record<ModelCapability, string> = {
  chat: "对话",
  image: "图片",
  "image-edit": "修图",
  video: "视频",
  audio: "音频",
  asr: "语音识别",
  tts: "语音合成",
  embedding: "向量",
  rerank: "重排",
};

function formatTokenShort(tokens: number | undefined): string | null {
  if (!tokens) return null;
  if (tokens >= 1_000_000) {
    const value = tokens / 1_000_000;
    return `${Number.isInteger(value) ? value : value.toFixed(1)}M`;
  }
  return `${Math.round(tokens / 1000)}K`;
}

export function MagpieConnectPanel({
  active,
  existingProviders,
  onCancel,
  onConnected,
}: {
  active: boolean;
  existingProviders: readonly ProviderInstanceResponse[];
  onCancel: () => void;
  onConnected: (providerId: string) => void;
}) {
  const { providerSettingsService } = useServices();
  const existingMagpie = useMemo(
    () =>
      existingProviders.find(
        (item) =>
          isMagpieGatewayUrl(item.baseUrl) ||
          item.name.trim().toLowerCase() === "magpie",
      ),
    [existingProviders],
  );
  const [protocol, setProtocol] = useState<MagpieProtocol>("openai-compatible");
  const [baseUrl, setBaseUrl] = useState<string>(
    MAGPIE_PROTOCOL_URLS["openai-compatible"],
  );
  const [apiKey, setApiKey] = useState<string>(MAGPIE_DEFAULT_KEY);
  const [probing, setProbing] = useState(false);
  const probeRequest = useRef<AbortController | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [models, setModels] = useState<DiscoveredProviderModel[]>([]);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [query, setQuery] = useState("");
  const [groupFilter, setGroupFilter] = useState<"all" | "groups" | "models">(
    "all",
  );

  const probe = useCallback(
    async (
      targetProtocol: MagpieProtocol,
      targetUrl: string,
      targetKey: string,
    ) => {
      probeRequest.current?.abort();
      const controller = new AbortController();
      probeRequest.current = controller;
      setProbing(true);
      setModels([]);
      setSelectedIds(new Set());
      setError(null);
      try {
        const cleanUrl = targetUrl.trim();
        const cleanKey = sanitizeApiKeyInput(targetKey);
        const result = await surfaceJson<ProviderModelDiscoverResponse>(
          "/api/provider-instances/discover-models",
          {
            method: "POST",
            signal: controller.signal,
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              protocol: targetProtocol,
              baseUrl: cleanUrl,
              ...(existingMagpie ? { instanceId: existingMagpie.id } : {}),
              ...(cleanKey ? { apiKey: cleanKey } : {}),
            }),
          },
        );
        if (controller.signal.aborted) return;
        setModels(result.models);
        setSelectedIds(new Set(result.models.map((item) => item.id)));
      } catch (reason) {
        if (controller.signal.aborted) return;
        setModels([]);
        setSelectedIds(new Set());
        setError(
          reason instanceof Error
            ? reason.message
            : "无法连接本机 Magpie（127.0.0.1:3425），请先启动 Magpie。",
        );
      } finally {
        if (probeRequest.current === controller) setProbing(false);
      }
    },
    [existingMagpie],
  );

  useEffect(() => {
    if (!active) return;
    const initialProtocol: MagpieProtocol =
      existingMagpie?.protocol === "anthropic" ||
      existingMagpie?.protocol === "gemini"
        ? existingMagpie.protocol
        : "openai-compatible";
    const initialUrl =
      existingMagpie?.baseUrl || MAGPIE_PROTOCOL_URLS[initialProtocol];
    setProtocol(initialProtocol);
    setBaseUrl(initialUrl);
    const initialKey = existingMagpie?.hasCredential ? "" : MAGPIE_DEFAULT_KEY;
    setApiKey(initialKey);
    setQuery("");
    setGroupFilter("all");
    void probe(initialProtocol, initialUrl, initialKey);
    return () => probeRequest.current?.abort();
  }, [active, existingMagpie, probe]);

  const handleProtocolChange = (next: MagpieProtocol) => {
    setProtocol(next);
    const nextUrl = MAGPIE_PROTOCOL_URLS[next];
    if (
      Object.values(MAGPIE_PROTOCOL_URLS).includes(
        baseUrl.trim() as (typeof MAGPIE_PROTOCOL_URLS)[MagpieProtocol],
      )
    ) {
      setBaseUrl(nextUrl);
      void probe(next, nextUrl, apiKey);
    } else {
      void probe(next, baseUrl, apiKey);
    }
  };

  const visibleModels = useMemo(() => {
    const lower = query.trim().toLowerCase();
    return models.filter((item) => {
      const isGroup = item.id.startsWith("group/");
      if (groupFilter === "groups" && !isGroup) return false;
      if (groupFilter === "models" && isGroup) return false;
      if (!lower) return true;
      return (
        item.id.toLowerCase().includes(lower) ||
        item.name.toLowerCase().includes(lower)
      );
    });
  }, [models, query, groupFilter]);

  const existingModelIds = useMemo(
    () => new Set(existingMagpie?.models.map((item) => item.id) ?? []),
    [existingMagpie],
  );
  const newSelectedCount = useMemo(
    () => [...selectedIds].filter((id) => !existingModelIds.has(id)).length,
    [selectedIds, existingModelIds],
  );
  const removedFromMagpieCount = useMemo(() => {
    if (!existingMagpie || models.length === 0) return 0;
    const remoteSet = new Set(models.map((item) => item.id));
    return existingMagpie.models.filter((item) => !remoteSet.has(item.id))
      .length;
  }, [existingMagpie, models]);
  const [pruneRemoved, setPruneRemoved] = useState(false);

  const hasGroups = useMemo(
    () => models.some((item) => item.id.startsWith("group/")),
    [models],
  );

  const toggleModel = (id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const handleConnect = async () => {
    if (saving || selectedIds.size === 0) return;
    setSaving(true);
    setError(null);
    try {
      const cleanUrl = baseUrl.trim();
      const cleanKey = sanitizeApiKeyInput(apiKey);
      const picked = models
        .filter((item) => selectedIds.has(item.id))
        .map(discoveredToNativeModel);

      const existingChatApi = existingMagpie?.compat?.chatApi;
      const activeApi = protocolToChatApi(protocol, existingChatApi);
      const isDefaultMagpieUrl = Object.values(MAGPIE_PROTOCOL_URLS).includes(
        cleanUrl as (typeof MAGPIE_PROTOCOL_URLS)[MagpieProtocol],
      );
      const baseEndpoints: Partial<Record<ProviderChatApi, string>> = {
        ...(existingMagpie?.compat?.endpoints ?? {}),
      };
      if (!existingMagpie && isDefaultMagpieUrl) {
        baseEndpoints.completions = MAGPIE_PROTOCOL_URLS["openai-compatible"];
        baseEndpoints.responses = MAGPIE_PROTOCOL_URLS["openai-compatible"];
        baseEndpoints.anthropic = MAGPIE_PROTOCOL_URLS.anthropic;
        baseEndpoints.gemini = MAGPIE_PROTOCOL_URLS.gemini;
      }
      if (activeApi && cleanUrl) {
        baseEndpoints[activeApi] = cleanUrl;
      }
      const nextCompat = mergeProviderCompat(existingMagpie?.compat, {
        ...(protocol === "openai-compatible" && existingChatApi
          ? { chatApi: existingChatApi }
          : {}),
        endpoints: baseEndpoints,
      });

      let savedId: string;
      if (existingMagpie) {
        const remoteSet = new Set(models.map((item) => item.id));
        const baseModels = pruneRemoved
          ? existingMagpie.models.filter((item) => remoteSet.has(item.id))
          : existingMagpie.models;
        const existingMap = new Map(baseModels.map((item) => [item.id, item]));
        const merged: ProviderInstanceModel[] = [...baseModels];
        for (const item of picked) {
          if (!existingMap.has(item.id)) {
            merged.push(item);
          }
        }
        const updated = await surfaceJson<ProviderInstanceResponse>(
          `/api/provider-instances/${encodeURIComponent(existingMagpie.id)}`,
          {
            method: "PATCH",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              protocol,
              baseUrl: cleanUrl,
              ...(cleanKey ? { apiKey: cleanKey } : {}),
              ...(nextCompat ? { compat: nextCompat } : {}),
              models: merged,
              enabled: true,
              expectedRevision: existingMagpie.configRevision,
            }),
          },
        );
        savedId = updated.id;
      } else {
        const created = await surfaceJson<ProviderInstanceResponse>(
          "/api/provider-instances",
          {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              name: "Magpie",
              protocol,
              baseUrl: cleanUrl,
              ...(cleanKey ? { apiKey: cleanKey } : {}),
              ...(nextCompat ? { compat: nextCompat } : {}),
              models: picked,
              enabled: true,
            }),
          },
        );
        savedId = created.id;
      }

      await providerSettingsService.refresh("magpie-connect");
      onCancel();
      onConnected(savedId);
    } catch (reason) {
      setError(
        reason instanceof Error ? reason.message : "接入 Magpie 失败，请重试。",
      );
    } finally {
      setSaving(false);
    }
  };

  return (
    <div
      data-testid="magpie-connect-panel"
      className="flex min-h-0 flex-1 flex-col gap-5"
    >
      <div className="min-h-0 flex-1 space-y-5 overflow-y-auto pr-1">
        <div className="space-y-3.5 rounded-lg border border-border bg-surface/60 p-4">
          <ProviderFieldRow label="接入协议">
            <SettingsSegmentedTabs<MagpieProtocol>
              value={protocol}
              onValueChange={handleProtocolChange}
              items={MAGPIE_PROTOCOL_OPTIONS}
            />
          </ProviderFieldRow>

          <ProviderFieldRow label="接口地址" htmlFor="magpie-base-url">
            <Input
              id="magpie-base-url"
              value={baseUrl}
              disabled={probing || saving}
              onChange={(event) => {
                setBaseUrl(event.target.value);
                setModels([]);
                setSelectedIds(new Set());
              }}
              className="h-10 w-full font-mono text-ui-base"
              placeholder="http://127.0.0.1:3425/v1"
            />
          </ProviderFieldRow>

          <ProviderFieldRow label="访问密钥" htmlFor="magpie-api-key">
            <div className="flex min-w-0 items-center gap-2">
              <Input
                id="magpie-api-key"
                value={apiKey}
                type="password"
                disabled={probing || saving}
                onChange={(event) => {
                  setApiKey(event.target.value);
                  setModels([]);
                  setSelectedIds(new Set());
                }}
                className="h-10 min-w-0 flex-1 font-mono text-ui-base"
                placeholder={
                  existingMagpie?.hasCredential ? "使用已保存的密钥" : "magpie"
                }
              />
              <Button
                type="button"
                variant="outline"
                size="default"
                disabled={probing}
                onClick={() => void probe(protocol, baseUrl, apiKey)}
              >
                {probing ? (
                  <Loader2Icon className="size-4 animate-spin" />
                ) : (
                  <RefreshCwIcon className="size-4" />
                )}
                获取模型
              </Button>
            </div>
          </ProviderFieldRow>
        </div>

        {error ? (
          <div
            role="alert"
            className="rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-ui-caption text-destructive"
          >
            {error}
          </div>
        ) : null}

        {probing ? (
          <div className="flex items-center justify-center gap-2 py-8 text-ui-caption text-foreground-subtle">
            <Loader2Icon className="size-4 animate-spin" aria-hidden="true" />
            正在连接 Magpie
          </div>
        ) : models.length > 0 ? (
          <div className="space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                <span className="text-ui-base font-medium text-foreground">
                  已发现 {models.length} 个模型
                </span>
                {hasGroups ? (
                  <SettingsSegmentedTabs<typeof groupFilter>
                    value={groupFilter}
                    onValueChange={setGroupFilter}
                    items={[
                      { value: "all", label: "全部" },
                      { value: "groups", label: "路由分组" },
                      { value: "models", label: "单模型" },
                    ]}
                  />
                ) : null}
              </div>
              <div className="flex items-center gap-1">
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="h-7 px-2 text-foreground-subtle hover:text-foreground"
                  onClick={() =>
                    setSelectedIds(
                      new Set(visibleModels.map((item) => item.id)),
                    )
                  }
                >
                  全选当前
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="h-7 px-2 text-foreground-subtle hover:text-foreground"
                  onClick={() => setSelectedIds(new Set())}
                >
                  清空
                </Button>
              </div>
            </div>

            <Input
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="筛选模型或分组"
              className="h-9 text-ui-base"
            />

            <div className="max-h-72 divide-y divide-border overflow-y-auto rounded-lg border border-border bg-card">
              {visibleModels.map((item) => {
                const checked = selectedIds.has(item.id);
                const isGroup = item.id.startsWith("group/");
                const ctx = formatTokenShort(item.contextWindow);
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => toggleModel(item.id)}
                    className="flex w-full items-center gap-2.5 px-3 py-2 text-left transition-colors hover:bg-hover"
                  >
                    <span
                      className={`flex size-4 shrink-0 items-center justify-center rounded border ${
                        checked
                          ? "border-primary bg-primary text-primary-foreground"
                          : "border-input-border bg-input"
                      }`}
                    >
                      {checked ? <CheckIcon className="size-3" /> : null}
                    </span>
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5">
                        <span className="truncate font-mono text-ui-base text-foreground">
                          {item.id}
                        </span>
                        {isGroup ? (
                          <span className="shrink-0 rounded bg-primary/10 px-1.5 py-0.5 text-ui-caption text-primary">
                            分组
                          </span>
                        ) : null}
                        {existingMagpie && !existingModelIds.has(item.id) ? (
                          <span className="shrink-0 rounded bg-success/10 px-1.5 py-0.5 text-ui-caption text-success">
                            新增
                          </span>
                        ) : null}
                      </div>
                    </div>
                    <span className="shrink-0 text-ui-caption text-foreground-subtle">
                      {[
                        CAPABILITY_LABELS[item.capability],
                        ctx,
                        item.vision ? "视觉" : null,
                        item.reasoning ? "推理" : null,
                      ]
                        .filter(Boolean)
                        .join(" · ")}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>
        ) : null}
      </div>

      <div className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-t border-border pt-3">
        <div className="flex flex-wrap items-center gap-3">
          <span className="text-ui-caption text-foreground-subtle">
            {existingMagpie
              ? `已选 ${selectedIds.size} · 新增 ${newSelectedCount}`
              : `已选 ${selectedIds.size} 个模型`}
          </span>
          {removedFromMagpieCount > 0 ? (
            <label
              htmlFor="magpie-prune-removed"
              className="flex cursor-pointer items-center gap-1.5 text-ui-base text-foreground-subtle"
            >
              <Checkbox
                id="magpie-prune-removed"
                checked={pruneRemoved}
                onCheckedChange={(v) => setPruneRemoved(v === true)}
              />
              清理已下线 ({removedFromMagpieCount})
            </label>
          ) : null}
        </div>
        <div className="flex items-center gap-2">
          <Button
            type="button"
            variant="ghost"
            disabled={saving}
            onClick={onCancel}
          >
            取消
          </Button>
          <Button
            type="button"
            disabled={saving || selectedIds.size === 0}
            onClick={() => void handleConnect()}
          >
            {saving ? <Loader2Icon className="size-3.5 animate-spin" /> : null}
            {existingMagpie ? "同步到现有 Magpie" : "接入 Magpie"}
          </Button>
        </div>
      </div>
    </div>
  );
}

export function MagpieConnectDialog({
  open,
  onOpenChange,
  existingProviders,
  onConnected,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  existingProviders: readonly ProviderInstanceResponse[];
  onConnected: (providerId: string) => void;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        data-testid="magpie-connect-dialog"
        className="flex max-h-[90vh] w-[min(92vw,780px)] flex-col gap-5 overflow-clip p-6 sm:max-w-[780px]"
      >
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <ZapIcon className="size-4 text-primary" aria-hidden="true" />
            接入本机 Magpie
          </DialogTitle>
          <DialogDescription className="sr-only">
            Magpie 本地网关连接与模型同步
          </DialogDescription>
        </DialogHeader>
        <MagpieConnectPanel
          active={open}
          existingProviders={existingProviders}
          onCancel={() => onOpenChange(false)}
          onConnected={onConnected}
        />
      </DialogContent>
    </Dialog>
  );
}
