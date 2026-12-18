import type {
  InstalledMediaDriver,
  MediaDriverConnection,
  MediaDriverListResponse,
  mediaDriverPreviewResponseSchema,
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
  CodeIcon,
  FileCode2Icon,
  Link2Icon,
  Loader2Icon,
  PlusIcon,
  RefreshCwIcon,
  Trash2Icon,
} from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { surfaceJson } from "./surfaceApi";

type MediaDriverPreview = ReturnType<
  typeof mediaDriverPreviewResponseSchema.parse
>;

export function MediaDriversPanel({
  providers,
}: {
  providers: readonly ProviderInstanceResponse[];
}) {
  const [drivers, setDrivers] = useState<InstalledMediaDriver[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busyDriverId, setBusyDriverId] = useState<string | null>(null);

  const [installOpen, setInstallOpen] = useState(false);
  const [sourceDraft, setSourceDraft] = useState("");
  const [preview, setPreview] = useState<MediaDriverPreview | null>(null);
  const [originsApproved, setOriginsApproved] = useState(false);
  const [previewing, setPreviewing] = useState(false);
  const [installing, setInstalling] = useState(false);
  const [installError, setInstallError] = useState<string | null>(null);

  const [sourceModal, setSourceModal] = useState<{
    title: string;
    source: string;
  } | null>(null);

  const [connectionDriver, setConnectionDriver] =
    useState<InstalledMediaDriver | null>(null);
  const [selectedProviderId, setSelectedProviderId] = useState<string>("");
  const [connectionData, setConnectionData] =
    useState<MediaDriverConnection | null>(null);
  const [connectionValues, setConnectionValues] = useState<
    Record<string, string>
  >({});
  const [connectionSecrets, setConnectionSecrets] = useState<
    Record<string, string>
  >({});
  const [connectionBusy, setConnectionBusy] = useState(false);
  const [connectionError, setConnectionError] = useState<string | null>(null);

  const loadDrivers = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const result =
        await surfaceJson<MediaDriverListResponse>("/api/media-drivers");
      setDrivers(result.drivers);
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

  const handlePreview = async () => {
    if (!sourceDraft.trim()) {
      setInstallError("请先粘贴或选择驱动源码。");
      return;
    }
    setPreviewing(true);
    setInstallError(null);
    setPreview(null);
    setOriginsApproved(false);
    try {
      const result = await surfaceJson<MediaDriverPreview>(
        "/api/media-drivers/preview",
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ source: sourceDraft }),
        },
      );
      setPreview(result);
    } catch (reason) {
      setInstallError(
        reason instanceof Error ? reason.message : "预览驱动失败，请检查源码。",
      );
    } finally {
      setPreviewing(false);
    }
  };

  const handleInstall = async () => {
    if (!preview || !originsApproved || installing) return;
    setInstalling(true);
    setInstallError(null);
    try {
      const installation = preview.installation;
      const isUpdate = installation?.state === "installed";
      const payload = {
        installationId: installation?.installationId ?? crypto.randomUUID(),
        source: sourceDraft,
        sourceDigest: preview.sourceDigest,
        compiledDigest: preview.compiledDigest,
        expectedGeneration: installation?.generation ?? 0,
        expectedRevision: isUpdate ? installation.revision : 0,
        approvedOrigins: preview.manifest.origins,
      };
      const path = isUpdate
        ? `/api/media-drivers/${encodeURIComponent(preview.manifest.id)}/versions`
        : "/api/media-drivers";
      await surfaceJson(path, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(payload),
      });
      setInstallOpen(false);
      setSourceDraft("");
      setPreview(null);
      await loadDrivers();
    } catch (reason) {
      setInstallError(
        reason instanceof Error ? reason.message : "安装驱动失败，请重试。",
      );
    } finally {
      setInstalling(false);
    }
  };

  const handleToggleEnabled = async (
    driver: InstalledMediaDriver,
    enabled: boolean,
  ) => {
    setBusyDriverId(driver.id);
    setError(null);
    try {
      await surfaceJson(`/api/media-drivers/${encodeURIComponent(driver.id)}`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          installationId: driver.installationId,
          expectedGeneration: driver.generation,
          expectedRevision: driver.revision,
          enabled,
        }),
      });
      await loadDrivers();
    } catch (reason) {
      setError(
        reason instanceof Error ? reason.message : "切换状态失败，请重试。",
      );
    } finally {
      setBusyDriverId(null);
    }
  };

  const handleRemove = async (driver: InstalledMediaDriver) => {
    setBusyDriverId(driver.id);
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
      await loadDrivers();
    } catch (reason) {
      setError(
        reason instanceof Error ? reason.message : "卸载驱动失败，请重试。",
      );
    } finally {
      setBusyDriverId(null);
    }
  };

  const handleViewSource = async (driver: InstalledMediaDriver) => {
    setBusyDriverId(driver.id);
    try {
      const result = await surfaceJson<{ source: string }>(
        `/api/media-drivers/${encodeURIComponent(driver.id)}/versions/${encodeURIComponent(driver.currentVersion.id)}/source`,
      );
      setSourceModal({
        title: `${driver.currentVersion.manifest.name} (${driver.id})`,
        source: result.source,
      });
    } catch (reason) {
      setError(
        reason instanceof Error ? reason.message : "读取源码失败，请重试。",
      );
    } finally {
      setBusyDriverId(null);
    }
  };

  const loadConnection = useCallback(
    async (driver: InstalledMediaDriver, providerId: string) => {
      if (!providerId) return;
      setConnectionBusy(true);
      setConnectionError(null);
      try {
        const result = await surfaceJson<{
          connection: MediaDriverConnection | null;
        }>(
          `/api/media-drivers/${encodeURIComponent(driver.id)}/connections/${encodeURIComponent(providerId)}`,
        );
        setConnectionData(result.connection);
        const nextValues: Record<string, string> = {};
        for (const field of driver.currentVersion.manifest.connectionFields) {
          if (!field.secret) {
            const existing = result.connection?.values[field.key];
            nextValues[field.key] = existing ?? field.default ?? "";
          }
        }
        setConnectionValues(nextValues);
        setConnectionSecrets({});
      } catch (reason) {
        setConnectionError(
          reason instanceof Error ? reason.message : "读取连接失败，请重试。",
        );
      } finally {
        setConnectionBusy(false);
      }
    },
    [],
  );

  const openConnectionDialog = (driver: InstalledMediaDriver) => {
    const initialProvider = providers[0]?.id ?? "";
    setConnectionDriver(driver);
    setSelectedProviderId(initialProvider);
    setConnectionData(null);
    setConnectionValues({});
    setConnectionSecrets({});
    setConnectionError(null);
    if (initialProvider) {
      void loadConnection(driver, initialProvider);
    }
  };

  const handleSaveConnection = async () => {
    if (!connectionDriver || !selectedProviderId || connectionBusy) return;
    setConnectionBusy(true);
    setConnectionError(null);
    try {
      const fields = connectionDriver.currentVersion.manifest.connectionFields;
      const values: Record<string, string> = {};
      const secrets: Record<string, string> = {};
      for (const field of fields) {
        if (field.secret) {
          const val = (connectionSecrets[field.key] ?? "").trim();
          if (val) secrets[field.key] = val;
        } else {
          const raw = (connectionValues[field.key] ?? "").trim();
          if (raw) values[field.key] = raw;
        }
      }
      await surfaceJson(
        `/api/media-drivers/${encodeURIComponent(connectionDriver.id)}/connections/${encodeURIComponent(selectedProviderId)}`,
        {
          method: "PUT",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            installationId: connectionDriver.installationId,
            expectedGeneration: connectionDriver.generation,
            expectedDriverRevision: connectionDriver.revision,
            expectedRevision: connectionData?.revision ?? 0,
            values,
            secrets,
          }),
        },
      );
      setConnectionDriver(null);
    } catch (reason) {
      setConnectionError(
        reason instanceof Error ? reason.message : "保存连接失败，请重试。",
      );
    } finally {
      setConnectionBusy(false);
    }
  };

  return (
    <section
      data-testid="media-drivers-panel"
      aria-label="媒体驱动"
      className="space-y-4"
    >
      <div className="flex items-center justify-between gap-3">
        <div className="text-ui-sm text-foreground-subtle">
          已安装 {drivers.length} 个驱动
        </div>
        <div className="flex items-center gap-2">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            disabled={loading}
            onClick={() => void loadDrivers()}
          >
            <RefreshCwIcon
              className={`size-3.5 ${loading ? "animate-spin" : ""}`}
            />
            刷新
          </Button>
          <Button
            type="button"
            size="sm"
            onClick={() => {
              setSourceDraft("");
              setPreview(null);
              setOriginsApproved(false);
              setInstallError(null);
              setInstallOpen(true);
            }}
          >
            <PlusIcon className="size-3.5" />
            安装驱动
          </Button>
        </div>
      </div>

      {error ? (
        <div
          role="alert"
          className="rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-ui-sm text-destructive"
        >
          {error}
        </div>
      ) : null}

      {loading ? (
        <div className="flex items-center justify-center gap-2 rounded-xl border border-border bg-card py-10 text-ui-sm text-foreground-subtle">
          <Loader2Icon className="size-4 animate-spin" />
          正在加载媒体驱动
        </div>
      ) : drivers.length === 0 ? (
        <div className="flex flex-col items-center justify-center gap-3 rounded-xl border border-border bg-card px-6 py-10 text-center">
          <FileCode2Icon className="size-6 text-foreground-subtlest" />
          <div className="text-ui-base font-medium text-foreground">
            还没有安装媒体驱动
          </div>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => setInstallOpen(true)}
          >
            <PlusIcon className="size-3.5" />
            安装 .ts 驱动
          </Button>
        </div>
      ) : (
        <div className="divide-y divide-border overflow-hidden rounded-xl border border-border bg-card">
          {drivers.map((driver) => {
            const manifest = driver.currentVersion.manifest;
            const busy = busyDriverId === driver.id;
            return (
              <div
                key={driver.id}
                className="flex flex-wrap items-center justify-between gap-3 px-4 py-3"
              >
                <div className="min-w-0 flex-1 space-y-0.5">
                  <div className="flex items-center gap-2">
                    <span className="truncate text-ui-base font-medium text-foreground">
                      {manifest.name}
                    </span>
                    <span className="font-mono text-ui-xs text-foreground-subtle">
                      {driver.id}
                    </span>
                    <span className="rounded bg-surface px-1.5 py-0.5 text-ui-xs text-foreground-subtle">
                      v{driver.revision}
                    </span>
                    {!driver.enabled ? (
                      <span className="rounded bg-surface px-1.5 py-0.5 text-ui-xs text-foreground-subtlest">
                        已停用
                      </span>
                    ) : null}
                  </div>
                  <div className="truncate text-ui-xs text-foreground-subtle">
                    {[
                      `${manifest.models.length} 个模型`,
                      manifest.origins.join(" · "),
                    ]
                      .filter(Boolean)
                      .join(" · ")}
                  </div>
                </div>
                <div className="flex shrink-0 items-center gap-1.5">
                  {manifest.connectionFields.length > 0 &&
                  providers.length > 0 ? (
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      disabled={busy}
                      onClick={() => openConnectionDialog(driver)}
                    >
                      <Link2Icon className="size-3.5" />
                      连接绑定
                    </Button>
                  ) : null}
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    disabled={busy}
                    onClick={() => void handleViewSource(driver)}
                  >
                    <CodeIcon className="size-3.5" />
                    源码
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-sm"
                    aria-label={`卸载 ${manifest.name}`}
                    disabled={busy}
                    onClick={() => void handleRemove(driver)}
                  >
                    <Trash2Icon className="size-3.5 text-foreground-subtle" />
                  </Button>
                  <Switch
                    size="sm"
                    checked={driver.enabled}
                    disabled={busy}
                    aria-label={driver.enabled ? "停用驱动" : "启用驱动"}
                    onCheckedChange={(checked) =>
                      void handleToggleEnabled(driver, checked)
                    }
                  />
                </div>
              </div>
            );
          })}
        </div>
      )}

      <Dialog open={installOpen} onOpenChange={setInstallOpen}>
        <DialogContent className="max-h-[85vh] sm:max-w-xl grid-rows-[auto_minmax(0,1fr)_auto] overflow-clip">
          <DialogHeader>
            <DialogTitle>安装媒体驱动</DialogTitle>
            <DialogDescription className="sr-only">
              预览并安装媒体驱动文件
            </DialogDescription>
          </DialogHeader>
          <div className="min-h-0 space-y-3 overflow-y-auto pr-1">
            <div className="flex items-center justify-between gap-2">
              <span className="text-ui-sm text-foreground-subtle">
                TypeScript 驱动源码
              </span>
              <label className="cursor-pointer rounded-md border border-border bg-surface px-2.5 py-1 text-ui-xs text-foreground hover:bg-hover">
                选择 .ts 文件
                <input
                  type="file"
                  accept=".ts,.mts,text/plain"
                  className="sr-only"
                  onChange={(event) => {
                    const file = event.target.files?.[0];
                    if (!file) return;
                    void file.text().then((text) => {
                      setSourceDraft(text);
                      setPreview(null);
                      setOriginsApproved(false);
                    });
                  }}
                />
              </label>
            </div>
            <textarea
              aria-label="驱动源码"
              value={sourceDraft}
              onChange={(event) => {
                setSourceDraft(event.target.value);
                setPreview(null);
                setOriginsApproved(false);
              }}
              placeholder="粘贴驱动 .ts 源码"
              spellCheck={false}
              className="min-h-36 w-full rounded-lg border border-input-border bg-input p-3 font-mono text-ui-xs outline-none focus:border-input-border-focused"
            />
            <div className="flex justify-end">
              <Button
                type="button"
                variant="secondary"
                size="sm"
                disabled={previewing || !sourceDraft.trim()}
                onClick={() => void handlePreview()}
              >
                {previewing ? (
                  <Loader2Icon className="size-3.5 animate-spin" />
                ) : null}
                校验并预览
              </Button>
            </div>

            {preview ? (
              <div className="space-y-2.5 rounded-lg border border-border bg-surface/60 p-3 text-ui-sm">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-medium text-foreground">
                    {preview.manifest.name}
                  </span>
                  <span className="font-mono text-ui-xs text-foreground-subtle">
                    {preview.manifest.id}
                  </span>
                </div>
                <div className="text-ui-xs text-foreground-subtle">
                  静态校验通过 · {preview.manifest.models.length} 个模型 ·{" "}
                  {preview.methods.join(" / ")}
                </div>
                <div className="space-y-1">
                  <div className="text-ui-xs text-foreground-subtle">
                    声明访问域名
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {preview.manifest.origins.map((origin) => (
                      <span
                        key={origin}
                        className="rounded border border-border bg-card px-2 py-0.5 font-mono text-ui-xs text-foreground"
                      >
                        {origin}
                      </span>
                    ))}
                  </div>
                </div>
                <label className="flex items-center gap-2 pt-1 text-ui-sm text-foreground">
                  <input
                    type="checkbox"
                    checked={originsApproved}
                    onChange={(event) =>
                      setOriginsApproved(event.target.checked)
                    }
                  />
                  授权访问以上域名
                </label>
              </div>
            ) : null}

            {installError ? (
              <div
                role="alert"
                className="rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-ui-sm text-destructive"
              >
                {installError}
              </div>
            ) : null}
          </div>
          <div className="flex justify-end gap-2 border-t border-border pt-3">
            <Button
              type="button"
              variant="ghost"
              onClick={() => setInstallOpen(false)}
            >
              取消
            </Button>
            <Button
              type="button"
              disabled={!preview || !originsApproved || installing}
              onClick={() => void handleInstall()}
            >
              {installing ? (
                <Loader2Icon className="size-3.5 animate-spin" />
              ) : null}
              确认安装
            </Button>
          </div>
        </DialogContent>
      </Dialog>

      <Dialog
        open={sourceModal !== null}
        onOpenChange={(open) => {
          if (!open) setSourceModal(null);
        }}
      >
        <DialogContent className="max-h-[85vh] sm:max-w-2xl grid-rows-[auto_minmax(0,1fr)] overflow-clip">
          <DialogHeader>
            <DialogTitle>{sourceModal?.title ?? "驱动源码"}</DialogTitle>
            <DialogDescription className="sr-only">
              已安装驱动源码只读查看
            </DialogDescription>
          </DialogHeader>
          <pre className="min-h-0 overflow-auto rounded-lg border border-border bg-surface p-3 font-mono text-ui-xs text-foreground">
            {sourceModal?.source ?? ""}
          </pre>
        </DialogContent>
      </Dialog>

      <Dialog
        open={connectionDriver !== null}
        onOpenChange={(open) => {
          if (!open) setConnectionDriver(null);
        }}
      >
        <DialogContent className="max-h-[85vh] sm:max-w-lg grid-rows-[auto_minmax(0,1fr)_auto] overflow-clip">
          <DialogHeader>
            <DialogTitle>连接绑定</DialogTitle>
            <DialogDescription className="sr-only">
              {connectionDriver?.currentVersion.manifest.name ?? "驱动连接"}
            </DialogDescription>
          </DialogHeader>
          <div className="min-h-0 space-y-3 overflow-y-auto pr-1">
            <div className="flex items-center justify-between gap-3">
              <span className="text-ui-base text-foreground-subtle">
                绑定供应商
              </span>
              <Select
                value={selectedProviderId}
                onValueChange={(value) => {
                  setSelectedProviderId(value);
                  if (connectionDriver) {
                    void loadConnection(connectionDriver, value);
                  }
                }}
              >
                <SelectTrigger aria-label="绑定供应商" className="w-60">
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
            {connectionDriver?.currentVersion.manifest.connectionFields.map(
              (field) => {
                const configuredSecret =
                  field.secret &&
                  connectionData?.secretKeys.includes(field.key);
                return (
                  <div
                    key={field.key}
                    className="flex items-center justify-between gap-3"
                  >
                    <span className="text-ui-base text-foreground-subtle">
                      {field.label}
                    </span>
                    <Input
                      type={field.secret ? "password" : "text"}
                      value={
                        field.secret
                          ? (connectionSecrets[field.key] ?? "")
                          : (connectionValues[field.key] ?? "")
                      }
                      placeholder={configuredSecret ? "已配置" : field.key}
                      onChange={(event) => {
                        const value = event.target.value;
                        if (field.secret) {
                          setConnectionSecrets((prev) => ({
                            ...prev,
                            [field.key]: value,
                          }));
                        } else {
                          setConnectionValues((prev) => ({
                            ...prev,
                            [field.key]: value,
                          }));
                        }
                      }}
                      className="w-60 font-mono text-ui-sm"
                    />
                  </div>
                );
              },
            )}
            {connectionError ? (
              <div
                role="alert"
                className="rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-ui-sm text-destructive"
              >
                {connectionError}
              </div>
            ) : null}
          </div>
          <div className="flex justify-end gap-2 border-t border-border pt-3">
            <Button
              type="button"
              variant="ghost"
              onClick={() => setConnectionDriver(null)}
            >
              取消
            </Button>
            <Button
              type="button"
              disabled={connectionBusy || !selectedProviderId}
              onClick={() => void handleSaveConnection()}
            >
              {connectionBusy ? (
                <Loader2Icon className="size-3.5 animate-spin" />
              ) : null}
              保存连接
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </section>
  );
}
