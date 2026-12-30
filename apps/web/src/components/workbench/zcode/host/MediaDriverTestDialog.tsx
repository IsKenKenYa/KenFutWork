import type {
  InstalledMediaDriver,
  MediaDriverConnection,
  MediaDriverManifest,
  MediaDriverParameterValue,
  MediaDriverTestRequest,
  MediaDriverTestResponse,
} from "@kenfutwork/shared";
import { RangeInput } from "@kenfutwork/ui";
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
  Maximize2Icon,
  PauseIcon,
  PlayIcon,
  RefreshCwIcon,
  SettingsIcon,
  SquareIcon,
  Volume2Icon,
  VolumeXIcon,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { surfaceJson } from "./surfaceApi";

function buildDefaultParameters(
  model: MediaDriverManifest["models"][number] | undefined,
): Record<string, MediaDriverParameterValue> {
  const defaults: Record<string, MediaDriverParameterValue> = {};
  for (const field of model?.parameters ?? []) {
    if (field.default !== undefined) {
      defaults[field.key] = field.default;
    } else if (field.required && field.type === "boolean") {
      defaults[field.key] = false;
    }
  }
  return defaults;
}

function hasMissingRequiredConfig(
  fields: MediaDriverManifest["connectionFields"],
  connection: MediaDriverConnection | null,
): boolean {
  if (!connection) return fields.some((field) => field.required);
  return fields.some((field) => {
    if (!field.required) return false;
    if (field.secret) return !connection.secretKeys.includes(field.key);
    return !(connection.values[field.key] ?? "").trim();
  });
}

function formatMediaTime(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return "0:00";
  const total = Math.floor(seconds);
  const mins = Math.floor(total / 60);
  const secs = total % 60;
  return `${mins}:${String(secs).padStart(2, "0")}`;
}

function DriverVideoPlayer({ src }: { src: string }) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const [playing, setPlaying] = useState(false);
  const [muted, setMuted] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);

  const togglePlay = () => {
    const video = videoRef.current;
    if (!video) return;
    if (video.paused || video.ended) {
      void video.play().catch(() => undefined);
    } else {
      video.pause();
    }
  };

  const toggleMute = () => {
    const video = videoRef.current;
    if (!video) return;
    const nextMuted = !video.muted;
    video.muted = nextMuted;
    setMuted(nextMuted);
  };

  const handleSeek = (value: number) => {
    const video = videoRef.current;
    if (!video || !Number.isFinite(value)) return;
    video.currentTime = value;
    setCurrentTime(value);
  };

  const handleFullscreen = () => {
    const container = containerRef.current;
    const video = videoRef.current as
      | (HTMLVideoElement & { webkitEnterFullscreen?: () => void })
      | null;
    if (container && typeof container.requestFullscreen === "function") {
      void container.requestFullscreen().catch(() => undefined);
      return;
    }
    video?.webkitEnterFullscreen?.();
  };

  const progressPct =
    duration > 0
      ? Math.min(100, Math.max(0, (currentTime / duration) * 100))
      : 0;

  return (
    <div
      ref={containerRef}
      data-testid="driver-video-player"
      className="overflow-hidden rounded-lg border border-border bg-black"
    >
      <video
        ref={videoRef}
        src={src}
        playsInline
        preload="metadata"
        onClick={togglePlay}
        onLoadedMetadata={(event) => {
          const nextDuration = event.currentTarget.duration;
          setDuration(Number.isFinite(nextDuration) ? nextDuration : 0);
        }}
        onTimeUpdate={(event) => {
          setCurrentTime(event.currentTarget.currentTime);
        }}
        onPlay={() => setPlaying(true)}
        onPause={() => setPlaying(false)}
        onEnded={() => setPlaying(false)}
        className="block max-h-72 w-full cursor-pointer bg-black object-contain"
      >
        <track kind="captions" />
      </video>
      <div className="flex items-center gap-2.5 border-t border-white/10 bg-zinc-950 px-3 py-2 text-white">
        <Button
          bare
          type="button"
          aria-label={playing ? "暂停视频" : "播放视频"}
          onClick={togglePlay}
          className="inline-flex size-7 shrink-0 items-center justify-center rounded-md text-white transition-colors hover:bg-white/15"
        >
          {playing ? (
            <PauseIcon className="size-3.5" aria-hidden="true" />
          ) : (
            <PlayIcon className="size-3.5" aria-hidden="true" />
          )}
        </Button>
        <RangeInput
          min={0}
          max={duration > 0 ? duration : 0}
          step={0.05}
          value={Math.min(currentTime, duration || 0)}
          aria-label="播放进度"
          onValueChange={handleSeek}
          style={{
            background: `linear-gradient(to right, #ffffff ${progressPct}%, rgba(255, 255, 255, 0.25) ${progressPct}%)`,
          }}
          className="h-1.5 flex-1 cursor-pointer appearance-none rounded-full accent-white"
        />
        <span className="shrink-0 font-mono text-ui-xs tabular-nums text-white/85">
          {formatMediaTime(currentTime)} / {formatMediaTime(duration)}
        </span>
        <Button
          bare
          type="button"
          aria-label={muted ? "取消静音" : "静音"}
          onClick={toggleMute}
          className="inline-flex size-7 shrink-0 items-center justify-center rounded-md text-white transition-colors hover:bg-white/15"
        >
          {muted ? (
            <VolumeXIcon className="size-3.5" aria-hidden="true" />
          ) : (
            <Volume2Icon className="size-3.5" aria-hidden="true" />
          )}
        </Button>
        <Button
          bare
          type="button"
          aria-label="全屏播放"
          onClick={handleFullscreen}
          className="inline-flex size-7 shrink-0 items-center justify-center rounded-md text-white transition-colors hover:bg-white/15"
        >
          <Maximize2Icon className="size-3.5" aria-hidden="true" />
        </Button>
      </div>
    </div>
  );
}

function getConfigStatusText(
  connection: MediaDriverConnection | null | undefined,
  missingRequired: boolean,
): string {
  if (connection === undefined) return "读取配置中";
  if (!connection) return "未配置";
  if (missingRequired) return "缺少必填项";
  return "已配置";
}

export function MediaDriverTestDialog({
  open,
  driver,
  initialModelId,
  connection,
  connectionError,
  onConfigureConnection,
  onClose,
}: {
  open: boolean;
  driver: InstalledMediaDriver;
  initialModelId?: string | undefined;
  connection: MediaDriverConnection | null | undefined;
  connectionError?: string | null;
  onConfigureConnection?: () => void;
  onClose: () => void;
}) {
  const models = driver.currentVersion.manifest.models;
  const connectionFields = driver.currentVersion.manifest.connectionFields;
  const hasConnectionFields = connectionFields.length > 0;

  const initialModel =
    models.find((item) => item.id === initialModelId) ?? models[0];
  const [modelId, setModelId] = useState(() => initialModel?.id ?? "");
  const [prompt, setPrompt] = useState("一只戴墨镜的橘猫在海边冲浪");
  const [paramValues, setParamValues] = useState<
    Record<string, MediaDriverParameterValue>
  >(() => buildDefaultParameters(initialModel));
  const [running, setRunning] = useState(false);
  const [polling, setPolling] = useState(false);
  const busy = running || polling;
  const [pendingRun, setPendingRun] = useState<MediaDriverTestRequest | null>(
    null,
  );
  const [result, setResult] = useState<MediaDriverTestResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const pollTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  const stopActiveTest = useCallback(() => {
    if (pollTimerRef.current) {
      clearTimeout(pollTimerRef.current);
      pollTimerRef.current = null;
    }
    abortRef.current?.abort();
    abortRef.current = null;
    setRunning(false);
    setPolling(false);
  }, []);

  const clearTestOutput = useCallback(() => {
    stopActiveTest();
    setPendingRun(null);
    setResult(null);
    setError(null);
  }, [stopActiveTest]);

  useEffect(() => () => stopActiveTest(), [stopActiveTest]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: 保存新配置后清除旧测试结果，允许重新试跑。
  useEffect(() => {
    clearTestOutput();
  }, [connection?.id, clearTestOutput]);

  const activeModel = useMemo(
    () => models.find((item) => item.id === modelId) ?? models[0],
    [models, modelId],
  );

  const missingRequired =
    connection !== undefined &&
    hasMissingRequiredConfig(connectionFields, connection);

  const connectionBlocked =
    hasConnectionFields &&
    (Boolean(connectionError) || connection === undefined || missingRequired);

  const runTestRequest = async (request: MediaDriverTestRequest) => {
    if (abortRef.current) return;
    const controller = new AbortController();
    abortRef.current = controller;
    const isPoll = request.handle !== undefined;
    setError(null);
    if (isPoll) {
      setPolling(true);
    } else {
      setRunning(true);
      setResult(null);
      setPendingRun(null);
    }
    try {
      const response = await surfaceJson<MediaDriverTestResponse>(
        `/api/media-drivers/${encodeURIComponent(driver.id)}/test`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(request),
          signal: controller.signal,
        },
      );
      if (controller.signal.aborted) return;
      setResult(response);
      if (response.state === "pending") {
        // 查询也会校验必填参数，始终沿用提交时选定的模型、连接与参数。
        const { prompt: _prompt, ...target } = request;
        const nextPending = { ...target, handle: response.handle };
        setPendingRun(nextPending);
        if (driver.currentVersion.methods.includes("query")) {
          setPolling(true);
          pollTimerRef.current = setTimeout(() => {
            pollTimerRef.current = null;
            void runTestRequest(nextPending);
          }, 3000);
        }
      } else {
        setPendingRun(null);
        setPolling(false);
      }
    } catch (reason) {
      if (controller.signal.aborted) return;
      setError(
        reason instanceof Error
          ? reason.message
          : isPoll
            ? "查询测试状态失败，请重试。"
            : "媒体驱动测试失败，请重试。",
      );
      if (isPoll) setPolling(false);
    } finally {
      if (abortRef.current === controller) {
        abortRef.current = null;
        if (!isPoll) setRunning(false);
      }
    }
  };

  const handleRun = () => {
    if (!activeModel || running || polling || connectionBlocked) return;
    const trimmedPrompt = prompt.trim();
    if (!trimmedPrompt) {
      setError("请输入测试提示词。");
      return;
    }
    const missing = activeModel.parameters.find(
      (field) => field.required && paramValues[field.key] === undefined,
    );
    if (missing) {
      setError(`请填写「${missing.label}」`);
      return;
    }
    void runTestRequest({
      modelId: activeModel.id,
      parameters: paramValues,
      prompt: trimmedPrompt,
    });
  };

  const connectionStatusText = getConfigStatusText(connection, missingRequired);
  const connectionReadyTone =
    Boolean(connection) && !missingRequired && !connectionError;

  return (
    <Dialog
      open={open}
      onOpenChange={(nextOpen) => {
        if (!nextOpen && open) {
          stopActiveTest();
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
            测试驱动 · {driver.currentVersion.manifest.name}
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
              disabled={busy}
              value={activeModel?.id ?? ""}
              onValueChange={(nextId) => {
                clearTestOutput();
                setModelId(nextId);
                setParamValues(
                  buildDefaultParameters(
                    models.find((item) => item.id === nextId),
                  ),
                );
              }}
            >
              <SelectTrigger aria-label="测试模型" className="w-64">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {models.map((item) => (
                  <SelectItem key={item.id} value={item.id}>
                    {item.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          {hasConnectionFields ? (
            <div className="flex items-center justify-between gap-2 rounded-lg border border-border bg-surface/50 px-3 py-2 text-ui-sm">
              <div className="flex items-center gap-2">
                <span className="text-foreground-subtle">驱动配置</span>
                <span
                  className={
                    connectionError
                      ? "text-destructive"
                      : connectionReadyTone
                        ? "text-success"
                        : "text-foreground-subtle"
                  }
                >
                  {connectionError ?? connectionStatusText}
                </span>
              </div>
              {onConfigureConnection ? (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  disabled={busy}
                  onClick={onConfigureConnection}
                >
                  <SettingsIcon className="size-3.5" aria-hidden="true" />
                  编辑配置
                </Button>
              ) : null}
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
              className="w-full rounded-lg border border-input-border bg-input px-3 py-2 text-ui-base text-foreground outline-none focus:border-ring"
            />
          </div>

          {(activeModel?.parameters ?? []).length > 0 ? (
            <div className="space-y-2.5 border-t border-border pt-3">
              <div className="text-ui-caption text-foreground-subtle">
                驱动参数
              </div>
              {(activeModel?.parameters ?? []).map((field) => {
                const current = paramValues[field.key];
                const inputId = `media-driver-test-param-${field.key}`;
                const requiredMark = field.required ? (
                  <span className="ml-0.5 text-destructive" aria-hidden="true">
                    *
                  </span>
                ) : null;
                if (field.type === "boolean") {
                  return (
                    <div
                      key={field.key}
                      className="flex items-center justify-between gap-3"
                    >
                      <span className="text-ui-base text-foreground-subtle">
                        {field.label}
                        {requiredMark}
                      </span>
                      <Switch
                        size="sm"
                        aria-label={field.label}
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
                      <span className="min-w-0 flex-1 text-ui-base text-foreground-subtle">
                        {field.label}
                        {requiredMark}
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
                          className="w-56 shrink-0"
                        >
                          <SelectValue placeholder="请选择" />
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
                    <label
                      htmlFor={inputId}
                      className="min-w-0 flex-1 text-ui-base text-foreground-subtle"
                    >
                      {field.label}
                      {requiredMark}
                    </label>
                    <Input
                      id={inputId}
                      type={field.type === "number" ? "number" : "text"}
                      required={field.required}
                      min={field.type === "number" ? field.min : undefined}
                      max={field.type === "number" ? field.max : undefined}
                      placeholder={
                        field.type === "string-list"
                          ? "多个值用逗号分隔"
                          : field.required
                            ? "必填"
                            : "可选"
                      }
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
                      className="w-56 shrink-0 font-mono text-ui-base"
                    />
                  </div>
                );
              })}
            </div>
          ) : null}

          {error ? (
            <div
              role="alert"
              className="rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-ui-base text-destructive"
            >
              {error}
            </div>
          ) : null}

          {result ? (
            <div className="space-y-2.5 rounded-lg border border-border bg-surface/50 p-3 text-ui-base">
              <div className="flex items-center justify-between gap-2">
                <span className="font-medium text-foreground">
                  {result.state === "succeeded"
                    ? "测试成功"
                    : result.state === "pending"
                      ? "正在生成"
                      : "测试失败"}
                </span>
                <span className="font-mono text-ui-caption text-foreground-subtle">
                  {result.elapsedMs}ms
                </span>
              </div>

              {result.state === "pending" && pendingRun ? (
                <div className="flex items-center justify-between gap-2">
                  <span className="truncate font-mono text-ui-caption text-foreground-subtle">
                    {typeof result.handle === "string"
                      ? result.handle
                      : JSON.stringify(result.handle)}
                  </span>
                  <div className="flex shrink-0 items-center gap-1.5">
                    {polling ? (
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        onClick={stopActiveTest}
                      >
                        <SquareIcon className="size-3" />
                        停止自动查询
                      </Button>
                    ) : (
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        onClick={() => void runTestRequest(pendingRun)}
                      >
                        <RefreshCwIcon className="size-3" />
                        查询状态
                      </Button>
                    )}
                  </div>
                </div>
              ) : null}

              {result.state === "failed" ? (
                <div className="space-y-1 text-ui-caption text-destructive">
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
                          alt="驱动测试结果"
                          className="max-h-64 rounded-lg border border-border object-contain"
                        />
                      ) : (
                        <DriverVideoPlayer key={output.url} src={output.url} />
                      )}
                      <a
                        href={output.url}
                        target="_blank"
                        rel="noreferrer"
                        className="inline-flex items-center gap-1 font-mono text-ui-caption text-primary hover:underline"
                      >
                        <ExternalLinkIcon className="size-3" />
                        打开结果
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
              stopActiveTest();
              onClose();
            }}
          >
            关闭
          </Button>
          <Button
            type="button"
            disabled={busy || !activeModel || connectionBlocked}
            onClick={handleRun}
          >
            {busy ? (
              <Loader2Icon className="size-3.5 animate-spin" />
            ) : (
              <PlayIcon className="size-3.5" />
            )}
            开始测试
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
