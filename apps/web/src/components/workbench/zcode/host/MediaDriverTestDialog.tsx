import type {
  InstalledMediaDriver,
  MediaDriverHandle,
  MediaDriverParameterValue,
  MediaDriverTestResponse,
  ProviderInstanceResponse,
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
import { Switch } from "@zui/components/ui/switch.js";
import {
  ExternalLinkIcon,
  Loader2Icon,
  PlayIcon,
  RefreshCwIcon,
  SquareIcon,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { surfaceJson } from "./surfaceApi";

export function MediaDriverTestDialog({
  driver,
  providers,
  onClose,
}: {
  driver: InstalledMediaDriver | null;
  providers: readonly ProviderInstanceResponse[];
  onClose: () => void;
}) {
  const models = driver?.currentVersion.manifest.models ?? [];
  const [modelId, setModelId] = useState("");
  const [providerId, setProviderId] = useState("");
  const [prompt, setPrompt] = useState("一只戴墨镜的橘猫在海边冲浪");
  const [paramValues, setParamValues] = useState<
    Record<string, MediaDriverParameterValue>
  >({});
  const [running, setRunning] = useState(false);
  const [polling, setPolling] = useState(false);
  const [pendingHandle, setPendingHandle] = useState<MediaDriverHandle | null>(
    null,
  );
  const [result, setResult] = useState<MediaDriverTestResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const pollTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const sessionRef = useRef(0);

  const stopPolling = useCallback(() => {
    sessionRef.current += 1;
    if (pollTimerRef.current) {
      clearTimeout(pollTimerRef.current);
      pollTimerRef.current = null;
    }
    setPolling(false);
  }, []);

  useEffect(() => {
    stopPolling();
    if (!driver) return;
    const firstModel = driver.currentVersion.manifest.models[0];
    setModelId(firstModel?.id ?? "");
    setProviderId(providers[0]?.id ?? "");
    setPendingHandle(null);
    setResult(null);
    setError(null);
    const defaults: Record<string, MediaDriverParameterValue> = {};
    for (const field of firstModel?.parameters ?? []) {
      if (field.default !== undefined) {
        defaults[field.key] = field.default;
      }
    }
    setParamValues(defaults);
    return () => stopPolling();
  }, [driver, providers, stopPolling]);

  const activeModel = useMemo(
    () => models.find((item) => item.id === modelId) ?? models[0],
    [models, modelId],
  );

  const pollOnce = async (
    targetDriver: InstalledMediaDriver,
    targetModelId: string,
    handle: MediaDriverHandle,
    sessionId: number,
  ) => {
    setPolling(true);
    try {
      const response = await surfaceJson<MediaDriverTestResponse>(
        `/api/media-drivers/${encodeURIComponent(targetDriver.id)}/test`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            modelId: targetModelId,
            ...(providerId ? { providerId } : {}),
            handle,
          }),
        },
      );
      if (sessionRef.current !== sessionId) return;
      setResult(response);
      if (response.state === "pending") {
        setPendingHandle(response.handle);
        pollTimerRef.current = setTimeout(() => {
          void pollOnce(
            targetDriver,
            targetModelId,
            response.handle,
            sessionId,
          );
        }, 3000);
      } else {
        setPendingHandle(null);
        setPolling(false);
      }
    } catch (reason) {
      if (sessionRef.current !== sessionId) return;
      setError(
        reason instanceof Error ? reason.message : "查询试跑状态失败，请重试。",
      );
      setPolling(false);
    }
  };

  const handleRun = async () => {
    if (!driver || !activeModel || running) return;
    const trimmedPrompt = prompt.trim();
    if (!trimmedPrompt) {
      setError("请输入测试提示词。");
      return;
    }
    stopPolling();
    const sessionId = sessionRef.current;
    setRunning(true);
    setError(null);
    setResult(null);
    setPendingHandle(null);
    try {
      const response = await surfaceJson<MediaDriverTestResponse>(
        `/api/media-drivers/${encodeURIComponent(driver.id)}/test`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            modelId: activeModel.id,
            ...(providerId ? { providerId } : {}),
            prompt: trimmedPrompt,
            parameters: paramValues,
          }),
        },
      );
      if (sessionRef.current !== sessionId) return;
      setResult(response);
      if (response.state === "pending") {
        setPendingHandle(response.handle);
        if (driver.currentVersion.methods.includes("query")) {
          pollTimerRef.current = setTimeout(() => {
            void pollOnce(driver, activeModel.id, response.handle, sessionId);
          }, 3000);
          setPolling(true);
        }
      }
    } catch (reason) {
      if (sessionRef.current !== sessionId) return;
      setError(
        reason instanceof Error ? reason.message : "媒体驱动试跑失败，请重试。",
      );
    } finally {
      if (sessionRef.current === sessionId) {
        setRunning(false);
      }
    }
  };

  return (
    <Dialog
      open={driver !== null}
      onOpenChange={(open) => {
        if (!open) {
          stopPolling();
          onClose();
        }
      }}
    >
      <DialogContent
        data-testid="media-driver-test-dialog"
        className="max-h-[90vh] w-[min(92vw,780px)] sm:max-w-[780px] p-6 gap-5 grid-rows-[auto_minmax(0,1fr)_auto] overflow-clip"
      >
        <DialogHeader>
          <DialogTitle>
            试跑驱动 · {driver?.currentVersion.manifest.name ?? ""}
          </DialogTitle>
          <DialogDescription className="sr-only">
            在隔离沙箱中测试已安装媒体驱动
          </DialogDescription>
        </DialogHeader>

        <div className="min-h-0 space-y-3 overflow-y-auto pr-1">
          <div className="flex items-center justify-between gap-3">
            <span className="text-ui-base text-foreground-subtle">
              测试模型
            </span>
            <Select
              value={activeModel?.id ?? ""}
              onValueChange={(nextId) => {
                setModelId(nextId);
                const nextModel = models.find((item) => item.id === nextId);
                const defaults: Record<string, MediaDriverParameterValue> = {};
                for (const field of nextModel?.parameters ?? []) {
                  if (field.default !== undefined) {
                    defaults[field.key] = field.default;
                  }
                }
                setParamValues(defaults);
              }}
            >
              <SelectTrigger aria-label="测试模型" className="w-64">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {models.map((item) => (
                  <SelectItem key={item.id} value={item.id}>
                    {item.name} ({item.execution === "async" ? "异步" : "同步"})
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          {driver &&
          driver.currentVersion.manifest.connectionFields.length > 0 &&
          providers.length > 0 ? (
            <div className="flex items-center justify-between gap-3">
              <span className="text-ui-base text-foreground-subtle">
                连接来源
              </span>
              <Select value={providerId} onValueChange={setProviderId}>
                <SelectTrigger aria-label="连接来源" className="w-64">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {providers.map((item) => (
                    <SelectItem key={item.id} value={item.id}>
                      {item.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          ) : null}

          <div className="space-y-1.5">
            <label
              htmlFor="media-driver-test-prompt"
              className="text-ui-base text-foreground-subtle"
            >
              提示词
            </label>
            <textarea
              id="media-driver-test-prompt"
              rows={3}
              value={prompt}
              onChange={(event) => setPrompt(event.target.value)}
              placeholder="输入测试提示词"
              className="w-full rounded-lg border border-input-border bg-input px-3 py-2 text-ui-sm text-foreground outline-none focus:border-ring"
            />
          </div>

          {(activeModel?.parameters ?? []).length > 0 ? (
            <div className="space-y-2.5 border-t border-border pt-3">
              <div className="text-ui-xs text-foreground-subtle">驱动参数</div>
              {(activeModel?.parameters ?? []).map((field) => {
                const current = paramValues[field.key];
                if (field.type === "boolean") {
                  return (
                    <div
                      key={field.key}
                      className="flex items-center justify-between gap-3"
                    >
                      <span className="text-ui-base text-foreground-subtle">
                        {field.label}
                      </span>
                      <Switch
                        size="sm"
                        checked={Boolean(current)}
                        onCheckedChange={(checked) =>
                          setParamValues((prev) => ({
                            ...prev,
                            [field.key]: checked,
                          }))
                        }
                      />
                    </div>
                  );
                }
                if (field.type === "select" && field.options?.length) {
                  return (
                    <div
                      key={field.key}
                      className="flex items-center justify-between gap-3"
                    >
                      <span className="text-ui-base text-foreground-subtle">
                        {field.label}
                      </span>
                      <Select
                        value={typeof current === "string" ? current : ""}
                        onValueChange={(value) =>
                          setParamValues((prev) => ({
                            ...prev,
                            [field.key]: value,
                          }))
                        }
                      >
                        <SelectTrigger
                          aria-label={field.label}
                          className="w-56"
                        >
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          {field.options.map((opt) => (
                            <SelectItem key={opt.value} value={opt.value}>
                              {opt.label}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </div>
                  );
                }
                return (
                  <div
                    key={field.key}
                    className="flex items-center justify-between gap-3"
                  >
                    <span className="text-ui-base text-foreground-subtle">
                      {field.label}
                    </span>
                    <Input
                      type={field.type === "number" ? "number" : "text"}
                      value={
                        Array.isArray(current)
                          ? current.join(",")
                          : current === undefined
                            ? ""
                            : String(current)
                      }
                      onChange={(event) => {
                        const raw = event.target.value;
                        setParamValues((prev) => {
                          const next = { ...prev };
                          if (!raw.trim()) {
                            delete next[field.key];
                            return next;
                          }
                          if (field.type === "number") {
                            next[field.key] = Number(raw);
                          } else if (field.type === "string-list") {
                            next[field.key] = raw
                              .replace(/，/g, ",")
                              .split(",")
                              .map((s) => s.trim())
                              .filter(Boolean);
                          } else {
                            next[field.key] = raw;
                          }
                          return next;
                        });
                      }}
                      className="w-56 font-mono text-ui-sm"
                    />
                  </div>
                );
              })}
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

          {result ? (
            <div className="space-y-2.5 rounded-lg border border-border bg-surface/50 p-3 text-ui-sm">
              <div className="flex items-center justify-between gap-2">
                <span className="font-medium text-foreground">
                  {result.state === "succeeded"
                    ? "试跑成功"
                    : result.state === "pending"
                      ? "异步任务进行中"
                      : "试跑返回错误"}
                </span>
                <span className="font-mono text-ui-xs text-foreground-subtle">
                  {result.elapsedMs}ms
                </span>
              </div>

              {result.state === "pending" && pendingHandle ? (
                <div className="flex items-center justify-between gap-2">
                  <span className="truncate font-mono text-ui-xs text-foreground-subtle">
                    {typeof pendingHandle === "string"
                      ? pendingHandle
                      : JSON.stringify(pendingHandle)}
                  </span>
                  <div className="flex shrink-0 items-center gap-1.5">
                    {polling ? (
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        onClick={stopPolling}
                      >
                        <SquareIcon className="size-3" />
                        停止轮询
                      </Button>
                    ) : driver && activeModel ? (
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        onClick={() => {
                          const sid = ++sessionRef.current;
                          void pollOnce(
                            driver,
                            activeModel.id,
                            pendingHandle,
                            sid,
                          );
                        }}
                      >
                        <RefreshCwIcon className="size-3" />
                        查询状态
                      </Button>
                    ) : null}
                  </div>
                </div>
              ) : null}

              {result.state === "failed" ? (
                <div className="space-y-1 text-ui-xs text-destructive">
                  <div className="font-mono">
                    {result.error.code}
                    {result.error.status
                      ? ` · HTTP ${result.error.status}`
                      : ""}
                  </div>
                  <div>{result.error.message}</div>
                </div>
              ) : null}

              {result.state === "succeeded" ? (
                <div className="space-y-2">
                  {result.outputs.map((output) => (
                    <div key={output.url} className="space-y-1.5">
                      {output.kind === "image" ? (
                        // biome-ignore lint/performance/noImgElement: 外部 BYOK 媒体驱动产物域名动态未知，需原生 img 预览。
                        <img
                          src={output.url}
                          alt="驱动试跑结果"
                          className="max-h-64 rounded-lg border border-border object-contain"
                        />
                      ) : (
                        <video
                          src={output.url}
                          controls
                          className="max-h-64 w-full rounded-lg border border-border"
                        >
                          <track kind="captions" />
                        </video>
                      )}
                      <a
                        href={output.url}
                        target="_blank"
                        rel="noreferrer"
                        className="inline-flex items-center gap-1 font-mono text-ui-xs text-primary hover:underline"
                      >
                        <ExternalLinkIcon className="size-3" />
                        打开产物链接
                      </a>
                    </div>
                  ))}
                </div>
              ) : null}
            </div>
          ) : null}
        </div>

        <div className="flex justify-end gap-2 border-t border-border pt-3">
          <Button
            type="button"
            variant="ghost"
            onClick={() => {
              stopPolling();
              onClose();
            }}
          >
            关闭
          </Button>
          <Button
            type="button"
            disabled={running || !activeModel}
            onClick={() => void handleRun()}
          >
            {running || polling ? (
              <Loader2Icon className="size-3.5 animate-spin" />
            ) : (
              <PlayIcon className="size-3.5" />
            )}
            运行试跑
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
