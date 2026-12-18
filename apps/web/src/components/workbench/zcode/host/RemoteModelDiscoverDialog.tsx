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
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [query, setQuery] = useState("");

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
      setModels(result.models);
      setSelectedIds(new Set());
    } catch (reason) {
      setError(
        reason instanceof Error ? reason.message : "拉取远端模型失败，请重试。",
      );
      setModels([]);
    } finally {
      setLoading(false);
    }
  }, [provider.id]);

  useEffect(() => {
    if (!open) return;
    setQuery("");
    void load();
  }, [open, load]);

  const visibleModels = useMemo(() => {
    const lower = query.trim().toLowerCase();
    if (!lower) return models;
    return models.filter(
      (item) =>
        item.id.toLowerCase().includes(lower) ||
        item.name.toLowerCase().includes(lower),
    );
  }, [models, query]);

  const selectableVisible = useMemo(
    () => visibleModels.filter((item) => !existingIds.has(item.id)),
    [visibleModels, existingIds],
  );

  const toggleModel = (id: string) => {
    if (existingIds.has(id)) return;
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const handleImport = async () => {
    if (saving || selectedIds.size === 0) return;
    setSaving(true);
    setError(null);
    try {
      const additions: ProviderInstanceModel[] = models
        .filter((item) => selectedIds.has(item.id) && !existingIds.has(item.id))
        .map(discoveredToNativeModel);
      await surfaceJson<ProviderInstanceResponse>(
        `/api/provider-instances/${encodeURIComponent(provider.id)}`,
        {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            models: [...provider.models, ...additions],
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
        className="max-h-[84vh] sm:max-w-xl grid-rows-[auto_minmax(0,1fr)_auto] overflow-clip"
      >
        <DialogHeader>
          <DialogTitle>拉取远端模型</DialogTitle>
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
              className="h-8 flex-1 text-ui-sm"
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
              重新拉取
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
              正在拉取模型列表
            </div>
          ) : models.length > 0 ? (
            <div className="space-y-2">
              <div className="flex items-center justify-between text-ui-xs text-foreground-subtle">
                <span>
                  共 {models.length} 个 · 新增可选 {selectableVisible.length} 个
                </span>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    className="hover:text-foreground"
                    onClick={() =>
                      setSelectedIds(
                        new Set(selectableVisible.map((item) => item.id)),
                      )
                    }
                  >
                    全选新增
                  </button>
                  <button
                    type="button"
                    className="hover:text-foreground"
                    onClick={() => setSelectedIds(new Set())}
                  >
                    清空
                  </button>
                </div>
              </div>

              <div className="max-h-72 divide-y divide-border overflow-y-auto rounded-lg border border-border bg-card">
                {visibleModels.map((item) => {
                  const alreadyAdded = existingIds.has(item.id);
                  const checked = alreadyAdded || selectedIds.has(item.id);
                  return (
                    <button
                      key={item.id}
                      type="button"
                      disabled={alreadyAdded}
                      onClick={() => toggleModel(item.id)}
                      className="flex w-full items-center gap-2.5 px-3 py-2 text-left transition-colors hover:bg-hover disabled:opacity-60"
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
                      <span className="min-w-0 flex-1 truncate font-mono text-ui-sm text-foreground">
                        {item.id}
                      </span>
                      <span className="shrink-0 text-ui-xs text-foreground-subtle">
                        {alreadyAdded
                          ? "已添加"
                          : CAPABILITY_LABELS[item.capability]}
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>
          ) : null}
        </div>

        <div className="flex items-center justify-between border-t border-border pt-3">
          <span className="text-ui-xs text-foreground-subtle">
            本次导入 {selectedIds.size} 个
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
              onClick={() => void handleImport()}
            >
              {saving ? (
                <Loader2Icon className="size-3.5 animate-spin" />
              ) : null}
              导入选中模型
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
