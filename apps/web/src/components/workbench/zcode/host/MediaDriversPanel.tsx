import type {
  InstalledMediaDriver,
  MediaDriverConnection,
  MediaDriverListResponse,
  MediaDriverPreview,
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
import { useProviderSettingsServiceView } from "@zui/hooks/useProviderSettingsView.js";
import { useServices } from "@zui/hooks/useServices.js";
import { projectProviderSettingsViewToFormProviders } from "@zui/lib/providerSettingsFormProjection.js";
import {
  Code2,
  Loader2,
  Plus,
  RefreshCw,
  ShieldCheck,
  Trash2,
  Upload,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { surfaceJson } from "./surfaceApi";

/** 异构图片/视频中转站媒体驱动管理面板（预览、安装、启停、源码与显式连接绑定）。 */
export function MediaDriversPanel() {
  const { providerSettingsService } = useServices();
  const providerView = useProviderSettingsServiceView(providerSettingsService);
  const providers = useMemo(
    () =>
      providerView.state.status === "ready"
        ? projectProviderSettingsViewToFormProviders(providerView.state.view)
        : [],
    [providerView.state],
  );

  const [drivers, setDrivers] = useState<InstalledMediaDriver[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [showSource, setShowSource] = useState(false);
  const [sourceText, setSourceText] = useState<string | null>(null);
  const [sourceLoading, setSourceLoading] = useState(false);
  const [busyAction, setBusyAction] = useState(false);

  // 连接绑定状态
  const [boundProviderId, setBoundProviderId] = useState<string>("");
  const [connectionRev, setConnectionRev] = useState<number>(0);
  const [connValues, setConnValues] = useState<Record<string, string>>({});
  const [connSecrets, setConnSecrets] = useState<Record<string, string>>({});
  const [configuredSecrets, setConfiguredSecrets] = useState<string[]>([]);
  const [connSaving, setConnSaving] = useState(false);
  const [connFeedback, setConnFeedback] = useState<string | null>(null);

  // 导入弹窗状态
  const [importOpen, setImportOpen] = useState(false);
  const [importSource, setImportSource] = useState("");
  const [preview, setPreview] = useState<MediaDriverPreview | null>(null);
  const [approvedOrigins, setApprovedOrigins] = useState(false);
  const [importBusy, setImportBusy] = useState(false);
  const [importError, setImportError] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const loadDrivers = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const response =
        await surfaceJson<MediaDriverListResponse>("/api/media-drivers");
      setDrivers(response.drivers);
      setSelectedId((prev) =>
        prev && response.drivers.some((d) => d.id === prev)
          ? prev
          : (response.drivers[0]?.id ?? null),
      );
    } catch (reason) {
      setError(
        reason instanceof Error ? reason.message : "加载媒体驱动失败，请重试。",
      );
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadDrivers();
  }, [loadDrivers]);

  const selected = useMemo(
    () => drivers.find((item) => item.id === selectedId) ?? drivers[0] ?? null,
    [drivers, selectedId],
  );

  // 默认选中第一个已启用的本地供应商用于连接绑定查看
  useEffect(() => {
    if (!boundProviderId && providers[0]?.providerId) {
      setBoundProviderId(providers[0].providerId);
    }
  }, [boundProviderId, providers]);

  const loadConnection = useCallback(
    async (driverId: string, providerId: string) => {
      if (!driverId || !providerId) return;
      setConnFeedback(null);
      try {
        const result = await surfaceJson<{
          connection: MediaDriverConnection | null;
        }>(
          `/api/media-drivers/${encodeURIComponent(driverId)}/connections/${encodeURIComponent(providerId)}`,
        );
        if (result.connection) {
          setConnectionRev(result.connection.revision);
          setConnValues(result.connection.values);
          setConfiguredSecrets(result.connection.secretKeys);
        } else {
          setConnectionRev(0);
          setConnValues({});
          setConfiguredSecrets([]);
        }
        setConnSecrets({});
      } catch {
        setConnectionRev(0);
        setConnValues({});
        setConfiguredSecrets([]);
        setConnSecrets({});
      }
    },
    [],
  );

  useEffect(() => {
    if (selected && boundProviderId) {
      void loadConnection(selected.id, boundProviderId);
    }
  }, [boundProviderId, loadConnection, selected]);

  const handleToggleEnabled = async (driver: InstalledMediaDriver) => {
    if (busyAction) return;
    setBusyAction(true);
    setError(null);
    try {
      await surfaceJson(`/api/media-drivers/${encodeURIComponent(driver.id)}`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          installationId: driver.installationId,
          expectedGeneration: driver.generation,
          expectedRevision: driver.revision,
          enabled: !driver.enabled,
        }),
      });
      await loadDrivers();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "切换状态失败。");
    } finally {
      setBusyAction(false);
    }
  };

  const handleRemove = async (driver: InstalledMediaDriver) => {
    if (busyAction) return;
    setBusyAction(true);
    setError(null);
    try {
      await surfaceJson(`/api/media-drivers/${encodeURIComponent(driver.id)}`, {
        method: "DELETE",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          installationId: driver.installationId,
          expectedGeneration: driver.generation,
          expectedRevision: driver.revision,
        }),
      });
      setShowSource(false);
      setSourceText(null);
      await loadDrivers();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "卸载驱动失败。");
    } finally {
      setBusyAction(false);
    }
  };

  const handleOpenSource = async (driver: InstalledMediaDriver) => {
    if (showSource) {
      setShowSource(false);
      return;
    }
    setShowSource(true);
    setSourceLoading(true);
    try {
      const response = await surfaceJson<{
        source: string;
        sourceDigest: string;
      }>(
        `/api/media-drivers/${encodeURIComponent(driver.id)}/versions/${encodeURIComponent(driver.currentVersion.id)}/source`,
      );
      setSourceText(response.source);
    } catch (reason) {
      setSourceText(
        reason instanceof Error ? reason.message : "无法读取驱动源码。",
      );
    } finally {
      setSourceLoading(false);
    }
  };

  const handleSaveConnection = async () => {
    if (!selected || !boundProviderId || connSaving) return;
    setConnSaving(true);
    setConnFeedback(null);
    setError(null);
    try {
      const secretsPatch: Record<string, string> = {};
      for (const [k, v] of Object.entries(connSecrets)) {
        if (v.trim()) secretsPatch[k] = v.trim();
      }
      await surfaceJson(
        `/api/media-drivers/${encodeURIComponent(selected.id)}/connections/${encodeURIComponent(boundProviderId)}`,
        {
          method: "PUT",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            installationId: selected.installationId,
            expectedGeneration: selected.generation,
            expectedRevision: selected.revision,
            expectedConnectionRevision: connectionRev,
            values: connValues,
            ...(Object.keys(secretsPatch).length > 0
              ? { secrets: secretsPatch }
              : {}),
            credentialOrigins: selected.currentVersion.approvedOrigins,
          }),
        },
      );
      await loadConnection(selected.id, boundProviderId);
      setConnFeedback("连接绑定已保存");
    } catch (reason) {
      setError(
        reason instanceof Error ? reason.message : "保存驱动连接失败，请重试。",
      );
    } finally {
      setConnSaving(false);
    }
  };

  const handlePreviewImport = async () => {
    if (!importSource.trim() || importBusy) return;
    setImportBusy(true);
    setImportError(null);
    setPreview(null);
    setApprovedOrigins(false);
    try {
      const response = await surfaceJson<MediaDriverPreview>(
        "/api/media-drivers/preview",
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ source: importSource }),
        },
      );
      setPreview(response);
    } catch (reason) {
      setImportError(
        reason instanceof Error ? reason.message : "驱动语法校验失败。",
      );
    } finally {
      setImportBusy(false);
    }
  };

  const handleInstallImport = async () => {
    if (!preview || !approvedOrigins || importBusy) return;
    setImportBusy(true);
    setImportError(null);
    try {
      const inst = preview.installation;
      const isUpdate = inst?.state === "installed";
      const path = isUpdate
        ? `/api/media-drivers/${encodeURIComponent(preview.manifest.id)}/versions`
        : "/api/media-drivers";
      await surfaceJson(path, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          installationId: inst?.installationId ?? crypto.randomUUID(),
          source: importSource,
          sourceDigest: preview.sourceDigest,
          compiledDigest: preview.compiledDigest,
          expectedGeneration: inst?.generation ?? 0,
          expectedRevision: inst?.revision ?? 0,
          approvedOrigins: preview.manifest.origins,
        }),
      });
      setImportOpen(false);
      setImportSource("");
      setPreview(null);
      await loadDrivers();
      setSelectedId(preview.manifest.id);
    } catch (reason) {
      setImportError(
        reason instanceof Error ? reason.message : "安装媒体驱动失败。",
      );
    } finally {
      setImportBusy(false);
    }
  };

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-end gap-2">
        <Button
          type="button"
          variant="ghost"
          size="sm"
          disabled={loading}
          onClick={() => void loadDrivers()}
        >
          <RefreshCw className={`size-3.5 ${loading ? "animate-spin" : ""}`} />
          刷新
        </Button>
        <Button
          type="button"
          size="sm"
          onClick={() => {
            setImportError(null);
            setPreview(null);
            setApprovedOrigins(false);
            setImportOpen(true);
          }}
        >
          <Plus className="size-3.5" />
          导入媒体驱动
        </Button>
      </div>

      {error ? (
        <div
          role="alert"
          className="rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-ui-sm text-destructive"
        >
          {error}
        </div>
      ) : null}

      <div className="overflow-clip rounded-xl border border-border bg-card">
        <div className="grid min-h-[24rem] grid-cols-1 md:grid-cols-[240px_minmax(0,1fr)]">
          <aside className="border-b border-border p-2 md:border-r md:border-b-0">
            {loading ? (
              <div className="flex h-40 items-center justify-center gap-2 text-ui-sm text-foreground-subtle">
                <Loader2 className="size-4 animate-spin" />
                <span>加载中</span>
              </div>
            ) : drivers.length === 0 ? (
              <div className="flex h-40 flex-col items-center justify-center gap-2 px-3 text-center text-ui-sm text-foreground-subtle">
                <span>暂无已安装驱动</span>
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  onClick={() => setImportOpen(true)}
                >
                  导入 .ts 驱动
                </Button>
              </div>
            ) : (
              <div className="flex flex-col gap-1">
                {drivers.map((driver) => {
                  const active = selected?.id === driver.id;
                  return (
                    <button
                      key={driver.id}
                      type="button"
                      onClick={() => {
                        setSelectedId(driver.id);
                        setShowSource(false);
                        setSourceText(null);
                      }}
                      className={`flex w-full flex-col gap-1 rounded-lg border px-2.5 py-2 text-left transition-colors ${
                        active
                          ? "border-border-hover bg-card-selected text-foreground"
                          : "border-transparent text-foreground hover:border-border-hover/60"
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="truncate text-ui-base font-medium">
                          {driver.currentVersion.manifest.name}
                        </span>
                        <span
                          className={`size-2 shrink-0 rounded-full ${
                            driver.enabled
                              ? "bg-emerald-500"
                              : "bg-foreground-subtlest"
                          }`}
                        />
                      </div>
                      <div className="flex items-center gap-2 font-mono text-ui-xs text-foreground-subtle">
                        <span>v{driver.currentVersion.manifest.version}</span>
                        <span>
                          {driver.currentVersion.manifest.models.length} 模型
                        </span>
                        {!driver.enabled ? <span>已停用</span> : null}
                      </div>
                    </button>
                  );
                })}
              </div>
            )}
          </aside>

          <div className="min-w-0 p-4 sm:p-6">
            {!selected ? (
              <div className="flex h-full min-h-48 flex-col items-center justify-center gap-2 text-ui-sm text-foreground-subtle">
                <span>选择或导入媒体驱动文件</span>
              </div>
            ) : (
              <div className="space-y-5">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="min-w-0">
                    <div className="truncate text-ui-lg font-semibold text-foreground">
                      {selected.currentVersion.manifest.name}
                    </div>
                    <div className="font-mono text-ui-xs text-foreground-subtle">
                      {selected.id} · v
                      {selected.currentVersion.manifest.version}
                    </div>
                  </div>
                  <div className="flex items-center gap-2">
                    <Switch
                      checked={selected.enabled}
                      disabled={busyAction}
                      aria-label="启用媒体驱动"
                      onCheckedChange={() => void handleToggleEnabled(selected)}
                    />
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() => void handleOpenSource(selected)}
                    >
                      <Code2 className="size-3.5" />
                      {showSource ? "返回配置" : "查看源码"}
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-sm"
                      disabled={busyAction}
                      aria-label="卸载驱动"
                      onClick={() => void handleRemove(selected)}
                    >
                      <Trash2 className="size-3.5 text-destructive" />
                    </Button>
                  </div>
                </div>

                {showSource ? (
                  <pre className="max-h-96 overflow-auto rounded-lg border border-border bg-input p-3 font-mono text-ui-xs text-foreground">
                    {sourceLoading ? "读取中..." : (sourceText ?? "")}
                  </pre>
                ) : (
                  <>
                    <div className="space-y-3 rounded-lg border border-border bg-surface p-3.5">
                      <div className="text-ui-sm font-medium text-foreground">
                        授权访问域名
                      </div>
                      <div className="flex flex-wrap gap-1.5">
                        {selected.currentVersion.approvedOrigins.map(
                          (origin) => (
                            <span
                              key={origin}
                              className="inline-flex items-center gap-1 rounded-md border border-border bg-input px-2 py-0.5 font-mono text-ui-xs text-foreground-subtle"
                            >
                              <ShieldCheck className="size-3 text-emerald-500" />
                              {origin}
                            </span>
                          ),
                        )}
                      </div>
                    </div>

                    <div className="space-y-3 rounded-lg border border-border bg-surface p-3.5">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-ui-sm font-medium text-foreground">
                          连接与凭据绑定
                        </span>
                        {connFeedback ? (
                          <span className="text-ui-xs text-emerald-600 dark:text-emerald-400">
                            {connFeedback}
                          </span>
                        ) : null}
                      </div>

                      <div className="flex items-center justify-between gap-4">
                        <span className="text-ui-base text-foreground-subtle">
                          所属供应商
                        </span>
                        <Select
                          value={boundProviderId}
                          onValueChange={setBoundProviderId}
                        >
                          <SelectTrigger
                            aria-label="所属供应商"
                            className="w-60"
                          >
                            <SelectValue placeholder="选择供应商实例" />
                          </SelectTrigger>
                          <SelectContent>
                            {providers.map((item) => (
                              <SelectItem
                                key={item.providerId}
                                value={item.providerId}
                              >
                                {item.providerName || item.providerId}
                              </SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                      </div>

                      {selected.currentVersion.manifest.connectionFields.map(
                        (field) => (
                          <div
                            key={field.key}
                            className="flex items-center justify-between gap-4"
                          >
                            <span className="text-ui-base text-foreground-subtle">
                              {field.label}
                              {field.required ? " *" : ""}
                            </span>
                            <Input
                              type={field.secret ? "password" : "text"}
                              className="w-60 font-mono"
                              value={
                                field.secret
                                  ? (connSecrets[field.key] ?? "")
                                  : (connValues[field.key] ??
                                    field.default ??
                                    "")
                              }
                              placeholder={
                                field.secret
                                  ? configuredSecrets.includes(field.key)
                                    ? "已保存"
                                    : "填写密钥"
                                  : field.default || "填写参数"
                              }
                              onChange={(event) => {
                                const val = event.target.value;
                                if (field.secret) {
                                  setConnSecrets((prev) => ({
                                    ...prev,
                                    [field.key]: val,
                                  }));
                                } else {
                                  setConnValues((prev) => ({
                                    ...prev,
                                    [field.key]: val,
                                  }));
                                }
                              }}
                            />
                          </div>
                        ),
                      )}

                      <div className="flex justify-end pt-1">
                        <Button
                          type="button"
                          size="sm"
                          disabled={!boundProviderId || connSaving}
                          onClick={() => void handleSaveConnection()}
                        >
                          {connSaving ? "保存中" : "保存绑定"}
                        </Button>
                      </div>
                    </div>

                    <div className="space-y-2">
                      <div className="text-ui-sm font-medium text-foreground">
                        声明模型（
                        {selected.currentVersion.manifest.models.length}）
                      </div>
                      <div className="divide-y divide-border overflow-hidden rounded-lg border border-border bg-input">
                        {selected.currentVersion.manifest.models.map(
                          (model) => (
                            <div
                              key={model.id}
                              className="flex flex-wrap items-center justify-between gap-2 px-3 py-2"
                            >
                              <div className="min-w-0">
                                <div className="truncate text-ui-base font-medium text-foreground">
                                  {model.name}
                                </div>
                                <div className="truncate font-mono text-ui-xs text-foreground-subtle">
                                  {model.id}
                                </div>
                              </div>
                              <div className="flex items-center gap-1.5">
                                <span className="rounded bg-surface px-1.5 py-0.5 text-ui-xs text-foreground-subtle">
                                  {model.capability === "video"
                                    ? "视频"
                                    : "图片"}
                                </span>
                                <span className="rounded bg-surface px-1.5 py-0.5 text-ui-xs text-foreground-subtle">
                                  {model.execution === "async"
                                    ? "异步轮询"
                                    : "同步直返"}
                                </span>
                                <span className="rounded bg-surface px-1.5 py-0.5 text-ui-xs text-foreground-subtle">
                                  {model.parameters.length} 参数
                                </span>
                              </div>
                            </div>
                          ),
                        )}
                      </div>
                    </div>
                  </>
                )}
              </div>
            )}
          </div>
        </div>
      </div>

      <Dialog open={importOpen} onOpenChange={setImportOpen}>
        <DialogContent className="flex max-h-[85vh] flex-col sm:max-w-2xl">
          <DialogHeader>
            <DialogTitle>导入媒体驱动</DialogTitle>
            <DialogDescription className="sr-only">
              导入自包含 TypeScript 媒体驱动文件
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-3 overflow-y-auto">
            <div className="flex items-center justify-between gap-2">
              <span className="text-ui-sm text-foreground-subtle">
                驱动源码 (.ts)
              </span>
              <input
                ref={fileInputRef}
                type="file"
                accept=".ts,.mts"
                className="hidden"
                onChange={(event) => {
                  const file = event.target.files?.[0];
                  if (!file) return;
                  void file.text().then((text) => {
                    setImportSource(text);
                    setPreview(null);
                  });
                }}
              />
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => fileInputRef.current?.click()}
              >
                <Upload className="size-3.5" />
                选择文件
              </Button>
            </div>

            <textarea
              value={importSource}
              placeholder="粘贴 .ts 媒体驱动源码"
              aria-label="驱动源码"
              spellCheck={false}
              className="min-h-40 w-full rounded-lg border border-input-border bg-input px-3 py-2 font-mono text-ui-xs outline-none focus:border-input-border-focused"
              onChange={(event) => {
                setImportSource(event.target.value);
                setPreview(null);
              }}
            />

            {importError ? (
              <div
                role="alert"
                className="rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-ui-sm text-destructive"
              >
                {importError}
              </div>
            ) : null}

            {preview ? (
              <div className="space-y-2.5 rounded-lg border border-border bg-surface p-3.5 text-ui-sm">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-medium text-foreground">
                    静态预览通过
                  </span>
                  <span className="font-mono text-ui-xs text-foreground-subtle">
                    {preview.manifest.id} · v{preview.manifest.version}
                  </span>
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {preview.manifest.models.map((item) => (
                    <span
                      key={item.id}
                      className="rounded bg-input px-2 py-0.5 text-ui-xs text-foreground"
                    >
                      {item.name} (
                      {item.execution === "async" ? "异步" : "同步"})
                    </span>
                  ))}
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {preview.manifest.origins.map((origin) => (
                    <span
                      key={origin}
                      className="rounded border border-border bg-input px-2 py-0.5 font-mono text-ui-xs text-foreground-subtle"
                    >
                      {origin}
                    </span>
                  ))}
                </div>
                <label className="flex cursor-pointer items-center gap-2 pt-1 text-ui-sm text-foreground">
                  <input
                    type="checkbox"
                    checked={approvedOrigins}
                    onChange={(event) =>
                      setApprovedOrigins(event.target.checked)
                    }
                  />
                  <span>允许驱动访问上述域名</span>
                </label>
              </div>
            ) : null}
          </div>

          <div className="flex items-center justify-between gap-2 pt-2">
            <Button
              type="button"
              variant="outline"
              disabled={importBusy || !importSource.trim()}
              onClick={() => void handlePreviewImport()}
            >
              {importBusy ? "校验中" : "安全预览"}
            </Button>
            <div className="flex items-center gap-2">
              <Button
                type="button"
                variant="ghost"
                disabled={importBusy}
                onClick={() => setImportOpen(false)}
              >
                取消
              </Button>
              <Button
                type="button"
                disabled={!preview || !approvedOrigins || importBusy}
                onClick={() => void handleInstallImport()}
              >
                确认安装
              </Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
