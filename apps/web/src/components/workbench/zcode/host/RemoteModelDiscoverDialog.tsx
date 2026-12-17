import type {
  DiscoveredProviderModel,
  ModelCapability,
  ProviderInstanceModel,
  ProviderInstanceResponse,
  ProviderModelDiscoverResponse,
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
import { useServices } from "@zui/hooks/useServices.js";
import { Check, Loader2, RefreshCw } from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { MODEL_KIND_LABELS } from "./ModelSettingsSummary";
import { surfaceJson } from "./surfaceApi";

const CAP_OPTIONS: readonly { value: "all" | ModelCapability; label: string }[] =
  [
    { value: "all", label: "全部" },
    { value: "chat", label: "对话" },
    { value: "image", label: "图片" },
    { value: "video", label: "视频" },
    { value: "asr", label: "语音识别" },
    { value: "tts", label: "语音合成" },
    { value: "embedding", label: "向量" },
    { value: "rerank", label: "重排" },
  ];

function capabilityLabel(capability: ModelCapability): string {
  const key = capability === "image-edit" ? "image" : capability;
  return MODEL_KIND_LABELS[key] ?? capability;
}

function toInstanceModel(
  discovered: DiscoveredProviderModel,
): ProviderInstanceModel {
  return {
    id: discovered.id,
    name: discovered.name,
    capability: discovered.capability,
    enabled: true,
    ...(discovered.contextWindow
      ? { contextWindow: discovered.contextWindow }
      : {}),
    ...(discovered.maxOutputTokens
      ? { maxOutputTokens: discovered.maxOutputTokens }
      : {}),
    ...(discovered.vision ? { vision: true } : {}),
  };
}

/** 远端模型拉取与差异同步弹窗：仅追加选中新模型，保留本地已有模型的微调。 */
export function RemoteModelDiscoverDialog({
  open,
  onOpenChange,
  provider,
}: {
  open: boolean;
  onOpenChange(open: boolean): void;
  provider: ProviderInstanceResponse;
}) {
  const { providerSettingsService } = useServices();
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [endpoint, setEndpoint] = useState("");
  const [discovered, setDiscovered] = useState<DiscoveredProviderModel[]>([]);
  const [query, setQuery] = useState("");
  const [capFilter, setCapFilter] = useState<"all" | ModelCapability>("all");
  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set());

  const existingIds = useMemo(
    () => new Set(provider.models.map((item) => item.id)),
    [provider.models],
  );

  const fetchRemote = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const response = await surfaceJson<ProviderModelDiscoverResponse>(
        "/api/provider-instances/discover-models",
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ instanceId: provider.id }),
        },
      );
      setEndpoint(response.endpoint);
      setDiscovered(response.models);
      setSelectedIds(new Set());
    } catch (reason) {
      setError(
        reason instanceof Error ? reason.message : "拉取远端模型失败，请重试。",
      );
    } finally {
      setLoading(false);
    }
  }, [provider.id]);

  useEffect(() => {
    if (!open) return;
    void fetchRemote();
  }, [fetchRemote, open]);

  const visibleModels = useMemo(() => {
    const q = query.trim().toLowerCase();
    return discovered.filter(
      (item) =>
        (capFilter === "all" || item.capability === capFilter) &&
        (!q ||
          item.id.toLowerCase().includes(q) ||
          item.name.toLowerCase().includes(q)),
    );
  }, [capFilter, discovered, query]);

  const selectableVisible = useMemo(
    () => visibleModels.filter((item) => !existingIds.has(item.id)),
    [existingIds, visibleModels],
  );

  const toggleId = (id: string) => {
    if (existingIds.has(id)) return;
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const handleSync = async () => {
    if (saving || selectedIds.size === 0) return;
    setSaving(true);
    setError(null);
    try {
      const toAdd = discovered
        .filter((item) => selectedIds.has(item.id) && !existingIds.has(item.id))
        .map(toInstanceModel);
      const nextModels = [...provider.models, ...toAdd];
      await surfaceJson<ProviderInstanceResponse>(
        `/api/provider-instances/${encodeURIComponent(provider.id)}`,
        {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            expectedRevision: provider.configRevision,
            models: nextModels,
          }),
        },
      );
      await providerSettingsService.refresh();
      onOpenChange(false);
    } catch (reason) {
      setError(
        reason instanceof Error ? reason.message : "同步模型失败，请重试。",
      );
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="flex max-h-[82vh] flex-col sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>拉取远端模型</DialogTitle>
          <DialogDescription className="sr-only">
            {provider.name}
          </DialogDescription>
        </DialogHeader>

        <div className="flex flex-wrap items-center justify-between gap-2">
          <Input
            size="lg"
            value={query}
            placeholder="筛选模型名称或 ID"
            aria-label="筛选远端模型"
            className="w-60 max-w-full"
            onChange={(event) => setQuery(event.target.value)}
          />
          <div className="flex items-center gap-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={loading || selectableVisible.length === 0}
              onClick={() =>
                setSelectedIds((prev) => {
                  const next = new Set(prev);
                  for (const item of selectableVisible) next.add(item.id);
                  return next;
                })
              }
            >
              全选新增
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={selectedIds.size === 0}
              onClick={() => setSelectedIds(new Set())}
            >
              清空选择
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={loading}
              onClick={() => void fetchRemote()}
            >
              <RefreshCw
                className={`size-3.5 ${loading ? "animate-spin" : ""}`}
              />
              重新拉取
            </Button>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {CAP_OPTIONS.map((option) => {
            const count =
              option.value === "all"
                ? discovered.length
                : discovered.filter((m) => m.capability === option.value)
                    .length;
            if (option.value !== "all" && count === 0) return null;
            const active = capFilter === option.value;
            return (
              <Button
                key={option.value}
                type="button"
                variant={active ? "secondary" : "ghost"}
                size="sm"
                onClick={() => setCapFilter(option.value)}
              >
                {option.label} {count}
              </Button>
            );
          })}
        </div>

        {endpoint ? (
          <div className="truncate font-mono text-ui-xs text-foreground-subtlest">
            {endpoint}
          </div>
        ) : null}

        {error ? (
          <div
            role="alert"
            className="rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-ui-sm text-destructive"
          >
            {error}
          </div>
        ) : null}

        <div className="min-h-48 flex-1 overflow-y-auto rounded-lg border border-border bg-input">
          {loading ? (
            <div className="flex h-48 items-center justify-center gap-2 text-ui-sm text-foreground-subtle">
              <Loader2 className="size-4 animate-spin" />
              <span>正在拉取模型</span>
            </div>
          ) : visibleModels.length === 0 ? (
            <div className="flex h-48 items-center justify-center text-ui-sm text-foreground-subtle">
              没有可显示的远端模型
            </div>
          ) : (
            <div className="divide-y divide-border">
              {visibleModels.map((item) => {
                const existed = existingIds.has(item.id);
                const checked = existed || selectedIds.has(item.id);
                return (
                  <button
                    key={item.id}
                    type="button"
                    disabled={existed}
                    onClick={() => toggleId(item.id)}
                    className={`flex w-full items-center gap-3 px-3 py-2 text-left transition-colors ${
                      existed
                        ? "cursor-default opacity-60"
                        : "hover:bg-hover"
                    }`}
                  >
                    <span
                      className={`flex size-4 shrink-0 items-center justify-center rounded border ${
                        checked
                          ? "border-brand bg-brand text-primary-foreground"
                          : "border-border-hover bg-transparent"
                      }`}
                    >
                      {checked ? <Check className="size-3" /> : null}
                    </span>
                    <div className="min-w-0 flex-1">
                      <div className="truncate text-ui-sm font-medium text-foreground">
                        {item.name}
                      </div>
                      <div className="truncate font-mono text-ui-xs text-foreground-subtle">
                        {item.id}
                      </div>
                    </div>
                    <span className="rounded bg-surface px-1.5 py-0.5 text-ui-xs text-foreground-subtle">
                      {capabilityLabel(item.capability)}
                    </span>
                    {item.contextWindow ? (
                      <span className="font-mono text-ui-xs text-foreground-subtlest">
                        {Math.round(item.contextWindow / 1000)}K
                      </span>
                    ) : null}
                    <span
                      className={`text-ui-xs ${
                        existed ? "text-foreground-subtlest" : "text-brand"
                      }`}
                    >
                      {existed ? "已有" : "新增"}
                    </span>
                  </button>
                );
              })}
            </div>
          )}
        </div>

        <div className="flex items-center justify-between gap-3 pt-1">
          <span className="text-ui-sm text-foreground-subtle">
            已选 {selectedIds.size} 个新增模型
          </span>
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
              disabled={saving || selectedIds.size === 0}
              onClick={() => void handleSync()}
            >
              {saving ? "同步中" : `同步所选 (${selectedIds.size})`}
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
