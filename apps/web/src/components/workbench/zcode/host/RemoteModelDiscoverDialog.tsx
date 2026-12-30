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
import { CheckIcon, Loader2Icon, RefreshCwIcon } from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { discoveredToNativeModel } from "./providerPasteParser";
import { surfaceJson } from "./surfaceApi";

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

const CAPABILITY_FILTERS = [
  { value: "all", label: "全部" },
  { value: "chat", label: "对话" },
  { value: "voice", label: "语音" },
  { value: "retrieval", label: "向量" },
] as const;
type CapabilityFilter = (typeof CAPABILITY_FILTERS)[number]["value"];

function isTextProviderCapability(cap: ModelCapability): boolean {
  return cap !== "image" && cap !== "image-edit" && cap !== "video";
}

function matchesCapabilityFilter(
  cap: ModelCapability,
  filter: CapabilityFilter,
): boolean {
  if (filter === "all") return true;
  if (filter === "chat") return cap === "chat";
  if (filter === "voice")
    return cap === "asr" || cap === "tts" || cap === "audio";
  return cap === "embedding" || cap === "rerank";
}

export function RemoteModelDiscoverDialog({
  open,
  onOpenChange,
  provider,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  provider: ProviderInstanceResponse;
}) {
  const { providerSettingsService } = useServices();
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [endpoint, setEndpoint] = useState<string>("");
  const [models, setModels] = useState<DiscoveredProviderModel[]>([]);
  const [checkedIds, setCheckedIds] = useState<Set<string>>(new Set());
  const [query, setQuery] = useState("");
  const [capFilter, setCapFilter] = useState<CapabilityFilter>("all");

  const existingIds = useMemo(
    () => new Set(provider.models.map((item) => item.id)),
    [provider.models],
  );

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const result = await surfaceJson<ProviderModelDiscoverResponse>(
        "/api/provider-instances/discover-models",
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ instanceId: provider.id }),
        },
      );
      setEndpoint(result.endpoint);
      const textModels = result.models.filter((item) =>
        isTextProviderCapability(item.capability),
      );
      setModels(textModels);
      const remoteSet = new Set(textModels.map((item) => item.id));
      setCheckedIds(
        new Set([...existingIds].filter((id) => remoteSet.has(id))),
      );
    } catch (reason) {
      setError(
        reason instanceof Error ? reason.message : "获取模型失败，请重试。",
      );
      setModels([]);
    } finally {
      setLoading(false);
    }
  }, [provider.id, existingIds]);

  useEffect(() => {
    if (!open) return;
    setQuery("");
    setCapFilter("all");
    void load();
  }, [open, load]);

  const visibleModels = useMemo(() => {
    const lower = query.trim().toLowerCase();
    return models.filter((item) => {
      if (!matchesCapabilityFilter(item.capability, capFilter)) return false;
      if (!lower) return true;
      return (
        item.id.toLowerCase().includes(lower) ||
        item.name.toLowerCase().includes(lower)
      );
    });
  }, [models, query, capFilter]);

  const addedIds = useMemo(
    () => [...checkedIds].filter((id) => !existingIds.has(id)),
    [checkedIds, existingIds],
  );
  const remoteIdSet = useMemo(
    () => new Set(models.map((item) => item.id)),
    [models],
  );
  const removedIds = useMemo(
    () =>
      [...existingIds].filter(
        (id) => remoteIdSet.has(id) && !checkedIds.has(id),
      ),
    [existingIds, remoteIdSet, checkedIds],
  );

  const toggleModel = (id: string) => {
    setCheckedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const handleImport = async () => {
    if (saving || (addedIds.length === 0 && removedIds.length === 0)) return;
    setSaving(true);
    setError(null);
    try {
      const removeSet = new Set(removedIds);
      const kept = provider.models.filter((item) => !removeSet.has(item.id));
      const addSet = new Set(addedIds);
      const additions: ProviderInstanceModel[] = models
        .filter((item) => addSet.has(item.id))
        .map(discoveredToNativeModel);
      await surfaceJson<ProviderInstanceResponse>(
        `/api/provider-instances/${encodeURIComponent(provider.id)}`,
        {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            models: [...kept, ...additions],
            expectedRevision: provider.configRevision,
          }),
        },
      );
      await providerSettingsService.refresh("discover-models");
      onOpenChange(false);
    } catch (reason) {
      setError(
        reason instanceof Error ? reason.message : "保存模型失败，请重试。",
      );
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        data-testid="remote-model-discover-dialog"
        className="max-h-[88vh] w-[min(92vw,780px)] sm:max-w-[780px] p-6 gap-5 grid-rows-[auto_minmax(0,1fr)_auto] overflow-clip"
      >
        <DialogHeader>
          <DialogTitle>同步模型</DialogTitle>
          <DialogDescription className="sr-only">
            {provider.name}
          </DialogDescription>
        </DialogHeader>

        <div className="min-h-0 space-y-3 overflow-y-auto pr-1">
          <div className="flex items-center justify-between gap-2">
            <Input
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="筛选模型 ID"
              className="h-9 flex-1 text-ui-base"
            />
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={loading}
              onClick={() => void load()}
            >
              {loading ? (
                <Loader2Icon className="size-3.5 animate-spin" />
              ) : (
                <RefreshCwIcon className="size-3.5" />
              )}
              重新获取
            </Button>
          </div>

          {endpoint ? (
            <div className="truncate font-mono text-ui-xs text-foreground-subtle">
              GET {endpoint}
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

          {loading ? (
            <div className="flex items-center justify-center gap-2 py-8 text-ui-sm text-foreground-subtle">
              <Loader2Icon className="size-4 animate-spin" aria-hidden="true" />
              正在获取模型
            </div>
          ) : models.length > 0 ? (
            <div className="space-y-2">
              <div className="flex flex-wrap items-center gap-1.5">
                {CAPABILITY_FILTERS.map((item) => (
                  <Button
                    bare
                    key={item.value}
                    type="button"
                    onClick={() => setCapFilter(item.value)}
                    className={`rounded-md border px-3 py-1 text-ui-sm transition-colors ${
                      capFilter === item.value
                        ? "border-primary bg-primary/10 text-primary"
                        : "border-border bg-surface text-foreground-subtle hover:text-foreground"
                    }`}
                  >
                    {item.label}
                  </Button>
                ))}
              </div>
              <div className="flex items-center justify-between text-ui-sm text-foreground-subtle">
                <span>
                  共 {models.length} 个 · 当前 {visibleModels.length} 个
                </span>
                <div className="flex items-center gap-2">
                  <Button
                    bare
                    type="button"
                    className="hover:text-foreground"
                    onClick={() =>
                      setCheckedIds((prev) => {
                        const next = new Set(prev);
                        for (const item of visibleModels) next.add(item.id);
                        return next;
                      })
                    }
                  >
                    全选当前
                  </Button>
                  <Button
                    bare
                    type="button"
                    className="hover:text-foreground"
                    onClick={() =>
                      setCheckedIds((prev) => {
                        const next = new Set(prev);
                        for (const item of visibleModels) next.delete(item.id);
                        return next;
                      })
                    }
                  >
                    取消当前
                  </Button>
                </div>
              </div>

              <div className="max-h-96 divide-y divide-border overflow-y-auto rounded-lg border border-border bg-card">
                {visibleModels.map((item) => {
                  const alreadyAdded = existingIds.has(item.id);
                  const checked = checkedIds.has(item.id);
                  const statusLabel =
                    alreadyAdded && !checked
                      ? "将移除"
                      : alreadyAdded
                        ? "已添加"
                        : checked
                          ? "新增"
                          : CAPABILITY_LABELS[item.capability];
                  return (
                    <Button
                      bare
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
                      <span className="min-w-0 flex-1 truncate font-mono text-ui-base text-foreground">
                        {item.id}
                      </span>
                      <span
                        className={`shrink-0 text-ui-sm ${
                          alreadyAdded && !checked
                            ? "text-destructive"
                            : !alreadyAdded && checked
                              ? "text-primary"
                              : "text-foreground-subtle"
                        }`}
                      >
                        {statusLabel}
                      </span>
                    </Button>
                  );
                })}
              </div>
            </div>
          ) : null}
        </div>

        <div className="flex items-center justify-between border-t border-border pt-3">
          <span className="text-ui-xs text-foreground-subtle">
            新增 {addedIds.length} · 移除 {removedIds.length}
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
              disabled={
                saving || (addedIds.length === 0 && removedIds.length === 0)
              }
              onClick={() => void handleImport()}
            >
              {saving ? (
                <Loader2Icon className="size-3.5 animate-spin" />
              ) : null}
              应用更改
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
