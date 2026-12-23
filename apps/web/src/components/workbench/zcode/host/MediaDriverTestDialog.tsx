import {
  type InstalledMediaDriver,
  type MediaDriverConnection,
  type MediaDriverManifest,
  type MediaDriverParameterValue,
  type MediaDriverTestRequest,
  type MediaDriverTestResponse,
  type ProviderInstanceResponse,
  resolveReusableProviderOrigin,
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
  Link2Icon,
  Loader2Icon,
  PlayIcon,
  RefreshCwIcon,
  SquareIcon,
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

function hasMissingRequiredConnection(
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

function getProviderKeyIssue(
  driver: InstalledMediaDriver,
  provider: ProviderInstanceResponse | undefined,
  connection: MediaDriverConnection | null | undefined,
): string | null {
  if (!connection?.useProviderKey) return null;
  if (
    !driver.currentVersion.manifest.connectionFields.some(
      (field) => field.secret && field.key === "apiKey",
    )
  )
    return null;
  if (!provider) return "供应商不存在";
  if (!provider.enabled) return "供应商已停用";
  if (!provider.hasCredential) return "供应商未配置 API Key";
  const reusableOrigin = resolveReusableProviderOrigin({
    approvedOrigins: driver.currentVersion.approvedOrigins,
    baseUrl: provider.baseUrl,
    connectionFields: driver.currentVersion.manifest.connectionFields,
  });
  if (
    !reusableOrigin ||
    connection.credentialOrigins.length !== 1 ||
    connection.credentialOrigins[0] !== reusableOrigin
  ) {
    return "请重新连接供应商并确认地址";
  }
  return null;
}

function getConnectionStatusText(
  providerId: string,
  connection: MediaDriverConnection | null | undefined,
  missingRequired: boolean,
): string {
  if (!providerId) return "";
  if (connection === undefined) return "检查连接中";
  if (!connection) return "未连接";
  if (missingRequired) return "缺少必填项";
  return connection.useProviderKey ? "已连接 · 使用供应商的 API Key" : "已连接";
}

export function MediaDriverTestDialog({
  open,
  driver,
  providers,
  providerId,
  onProviderChange,
  connection,
  connectionError,
  onConfigureConnection,
  onRequestAddProvider,
  onClose,
}: {
  open: boolean;
  driver: InstalledMediaDriver;
  providers: readonly ProviderInstanceResponse[];
  providerId: string;
  onProviderChange: (providerId: string) => void;
  connection: MediaDriverConnection | null | undefined;
  connectionError?: string | null;
  onConfigureConnection?: () => void;
  onRequestAddProvider?: (() => void) | undefined;
  onClose: () => void;
}) {
  const models = driver.currentVersion.manifest.models;
  const connectionFields = driver.currentVersion.manifest.connectionFields;
  const hasConnectionFields = connectionFields.length > 0;
  const hasRequiredConnectionFields = connectionFields.some(
    (field) => field.required,
  );

  const [modelId, setModelId] = useState(() => models[0]?.id ?? "");
  const [prompt, setPrompt] = useState("一只戴墨镜的橘猫在海边冲浪");
  const [paramValues, setParamValues] = useState<
    Record<string, MediaDriverParameterValue>
  >(() => buildDefaultParameters(models[0]));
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

  // 取消配置后仍能查询原任务，只有换了供应商或保存了新连接才清除结果。
  useEffect(() => {
    clearTestOutput();
  }, [providerId, connection?.id, clearTestOutput]);

  const activeModel = useMemo(
    () => models.find((item) => item.id === modelId) ?? models[0],
    [models, modelId],
  );

  const selectedProvider = useMemo(
    () => providers.find((item) => item.id === providerId),
    [providers, providerId],
  );
  const providerKeyIssue = useMemo(
    () => getProviderKeyIssue(driver, selectedProvider, connection),
    [driver, selectedProvider, connection],
  );
  const missingRequired =
    connection !== undefined &&
    hasMissingRequiredConnection(connectionFields, connection);

  const connectionBlocked =
    hasConnectionFields &&
    (providers.length === 0
      ? hasRequiredConnectionFields
      : !providerId ||
        Boolean(connectionError) ||
        Boolean(providerKeyIssue) ||
        connection === undefined ||
        missingRequired);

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
      ...(hasConnectionFields && providerId ? { providerId } : {}),
      parameters: paramValues,
      prompt: trimmedPrompt,
    });
  };

  const connectionStatusText = getConnectionStatusText(
    providerId,
    connection,
    missingRequired,
  );
  const connectionIssue = connectionError ?? providerKeyIssue;
  const connectionReadyTone =
    Boolean(providerId) &&
    Boolean(connection) &&
    !missingRequired &&
    !connectionIssue;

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
            <div className="space-y-1.5">
              <div className="flex items-center justify-between gap-3">
                <span className="text-ui-base text-foreground-subtle">
                  供应商
                  {hasRequiredConnectionFields ? (
                    <span
                      className="ml-0.5 text-destructive"
                      aria-hidden="true"
                    >
                      *
                    </span>
                  ) : null}
                </span>
                {providers.length > 0 ? (
                  <Select
                    disabled={busy}
                    value={providerId}
                    onValueChange={onProviderChange}
                  >
                    <SelectTrigger aria-label="供应商" className="w-64">
                      <SelectValue placeholder="选择供应商" />
                    </SelectTrigger>
                    <SelectContent>
                      {providers.map((item) => (
                        <SelectItem key={item.id} value={item.id}>
                          {item.name}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                ) : (
                  <div className="flex items-center gap-2">
                    <span className="text-ui-caption text-foreground-subtle">
                      暂无可用供应商
                    </span>
                    {onRequestAddProvider ? (
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        disabled={busy}
                        onClick={onRequestAddProvider}
                      >
                        添加供应商
                      </Button>
                    ) : null}
                  </div>
                )}
              </div>

              {providers.length > 0 ? (
                <div className="flex items-center justify-between gap-2 text-ui-caption">
                  <span
                    className={
                      connectionIssue
                        ? "text-destructive"
                        : connectionReadyTone
                          ? "text-success"
                          : "text-foreground-subtle"
                    }
                  >
                    {connectionIssue ?? connectionStatusText}
                  </span>
                  {onConfigureConnection ? (
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      disabled={busy}
                      onClick={onConfigureConnection}
                    >
                      <Link2Icon className="size-3.5" aria-hidden="true" />
                      连接供应商
                    </Button>
                  ) : null}
                </div>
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
                      <span className="text-ui-base text-foreground-subtle">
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
                          className="w-56"
                        >
                          <SelectValue placeholder={`选择${field.label}`} />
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
                      className="text-ui-base text-foreground-subtle"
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
                          : `输入${field.label}`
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
                      className="w-56 font-mono text-ui-base"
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
