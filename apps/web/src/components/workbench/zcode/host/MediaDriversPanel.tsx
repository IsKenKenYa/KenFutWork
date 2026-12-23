import {
  buildMediaDriverPrompt,
  type InstalledMediaDriver,
  type MediaDriverConnection,
  type MediaDriverFetchUrlResponse,
  type MediaDriverListResponse,
  type MediaDriverPreview,
  type MediaDriverVersion,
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
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@zui/components/ui/dropdown-menu.js";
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
  CheckIcon,
  CodeIcon,
  CopyIcon,
  FileCode2Icon,
  FolderOpenIcon,
  HistoryIcon,
  Link2Icon,
  LinkIcon,
  Loader2Icon,
  MoreHorizontalIcon,
  PencilIcon,
  PlayIcon,
  PlusIcon,
  RefreshCwIcon,
  SparklesIcon,
  Trash2Icon,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AddProviderDialog } from "./AddProviderDialog";
import {
  clearMediaDriverAgentDraft,
  MediaDriverAgentDialog,
} from "./MediaDriverAgentDialog";
import { MediaDriverTestDialog } from "./MediaDriverTestDialog";
import { surfaceJson } from "./surfaceApi";

type ImportTab = "file" | "code" | "url";

const PROVIDER_API_KEY_FIELD = "apiKey";

function buildConnectionForm(
  driver: InstalledMediaDriver,
  connection: MediaDriverConnection | null,
) {
  const values: Record<string, string> = {};
  for (const field of driver.currentVersion.manifest.connectionFields) {
    if (!field.secret) {
      values[field.key] = connection?.values[field.key] ?? field.default ?? "";
    }
  }
  const allowed = new Set(driver.currentVersion.approvedOrigins);
  const origins = (connection?.credentialOrigins ?? []).filter((origin) =>
    allowed.has(origin),
  );
  return { values, origins };
}

function resolveDefaultProviderId(
  driver: InstalledMediaDriver | null,
  providers: readonly ProviderInstanceResponse[],
): string {
  if (providers.length === 1) return providers[0]?.id ?? "";
  if (!driver || providers.length === 0) return "";
  const connected = (driver.providers ?? []).filter((item) =>
    providers.some((provider) => provider.id === item.id),
  );
  // 多个供应商时，仅在存在唯一已连接供应商时自动定位，避免误绑。
  return connected.length === 1 ? (connected[0]?.id ?? "") : "";
}

/** 供应商、添加窗口及驱动页共用已安装列表。连接变更后只刷新这一份。 */
export function useMediaDrivers() {
  const [drivers, setDrivers] = useState<InstalledMediaDriver[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const request = useRef<AbortController | null>(null);
  const loadDrivers = useCallback(async () => {
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    setLoading(true);
    setError(null);
    try {
      const result = await surfaceJson<MediaDriverListResponse>(
        "/api/media-drivers",
        { signal: controller.signal },
      );
      if (!Array.isArray(result.drivers)) throw new Error("无法读取驱动列表");
      if (!controller.signal.aborted) setDrivers(result.drivers);
    } catch (reason) {
      if (!controller.signal.aborted)
        setError(
          reason instanceof Error
            ? reason.message
            : "加载媒体驱动失败，请重试。",
        );
    } finally {
      if (!controller.signal.aborted) setLoading(false);
    }
  }, []);
  useEffect(() => {
    void loadDrivers();
    return () => request.current?.abort();
  }, [loadDrivers]);
  return { drivers, loading, error, loadDrivers };
}

export function MediaDriversPanel({
  driverList,
  providers: allProviders,
  forProvider,
  initialConnectionDriver,
}: {
  driverList: ReturnType<typeof useMediaDrivers>;
  providers: readonly ProviderInstanceResponse[];
  forProvider?: ProviderInstanceResponse;
  initialConnectionDriver?: InstalledMediaDriver | undefined;
}) {
  const providers = useMemo(
    () => (forProvider ? [forProvider] : allProviders),
    [forProvider, allProviders],
  );
  const { drivers, loading, loadDrivers } = driverList;
  const [error, setError] = useState<string | null>(null);
  const [busyDriverId, setBusyDriverId] = useState<string | null>(null);

  const [installOpen, setInstallOpen] = useState(false);
  const [editingDriver, setEditingDriver] =
    useState<InstalledMediaDriver | null>(null);
  const [importTab, setImportTab] = useState<ImportTab>("file");
  const [fileName, setFileName] = useState("");
  const [sourceUrl, setSourceUrl] = useState("");
  const [fetchingUrl, setFetchingUrl] = useState(false);
  const [sourceDraft, setSourceDraft] = useState("");
  const [preview, setPreview] = useState<MediaDriverPreview | null>(null);
  const [originsApproved, setOriginsApproved] = useState(false);
  const [previewing, setPreviewing] = useState(false);
  const [installing, setInstalling] = useState(false);
  const [installError, setInstallError] = useState<string | null>(null);
  const [promptCopied, setPromptCopied] = useState(false);
  const [agentOpen, setAgentOpen] = useState(false);

  const [sourceModal, setSourceModal] = useState<{
    title: string;
    source: string;
  } | null>(null);
  const [testingDriver, setTestingDriver] =
    useState<InstalledMediaDriver | null>(null);
  const [versionsModal, setVersionsModal] = useState<{
    driver: InstalledMediaDriver;
    versions: MediaDriverVersion[];
  } | null>(null);

  const [addingFor, setAddingFor] = useState<InstalledMediaDriver | null>(null);
  const [connectionDriver, setConnectionDriver] =
    useState<InstalledMediaDriver | null>(() =>
      forProvider && initialConnectionDriver ? initialConnectionDriver : null,
    );
  const [selectedProviderId, setSelectedProviderId] = useState<string>(() =>
    forProvider && initialConnectionDriver ? forProvider.id : "",
  );
  const [connectionData, setConnectionData] = useState<
    MediaDriverConnection | null | undefined
  >(undefined);
  const [connectionValues, setConnectionValues] = useState<
    Record<string, string>
  >({});
  const [connectionSecrets, setConnectionSecrets] = useState<
    Record<string, string>
  >({});
  const [connectionCredentialOrigins, setConnectionCredentialOrigins] =
    useState<string[]>([]);
  const [connectionUseProviderKey, setConnectionUseProviderKey] =
    useState(false);
  const [connectionSaving, setConnectionSaving] = useState(false);
  const [connectionError, setConnectionError] = useState<string | null>(null);
  const installSessionRef = useRef(0);
  const fetchUrlAbortRef = useRef<AbortController | null>(null);

  const cancelPendingUrlFetch = useCallback(() => {
    installSessionRef.current += 1;
    fetchUrlAbortRef.current?.abort();
    fetchUrlAbortRef.current = null;
    setFetchingUrl(false);
  }, []);

  const hasChatModel = useMemo(
    () =>
      allProviders.some(
        (provider) =>
          provider.enabled &&
          provider.hasCredential &&
          (provider.protocol === "openai-compatible" ||
            provider.protocol === "anthropic" ||
            provider.protocol === "gemini") &&
          provider.models.some(
            (model) => model.capability === "chat" && model.enabled !== false,
          ),
      ),
    [allProviders],
  );

  const developmentPrompt = useMemo(
    () =>
      buildMediaDriverPrompt(
        editingDriver
          ? { editingDriverId: editingDriver.id, currentSource: sourceDraft }
          : undefined,
      ),
    [editingDriver, sourceDraft],
  );

  const openInstallDialog = (tab: ImportTab = "file") => {
    cancelPendingUrlFetch();
    setEditingDriver(null);
    setImportTab(tab);
    setFileName("");
    setSourceUrl("");
    setSourceDraft("");
    setPreview(null);
    setOriginsApproved(false);
    setInstallError(null);
    setInstallOpen(true);
  };

  const openEditDialog = async (driver: InstalledMediaDriver) => {
    cancelPendingUrlFetch();
    setBusyDriverId(driver.id);
    setError(null);
    try {
      const result = await surfaceJson<{ source: string }>(
        `/api/media-drivers/${encodeURIComponent(driver.id)}/versions/${encodeURIComponent(driver.currentVersion.id)}/source`,
      );
      setEditingDriver(driver);
      setImportTab("code");
      setFileName(`${driver.id}.ts`);
      setSourceUrl("");
      setSourceDraft(result.source);
      setPreview(null);
      setOriginsApproved(false);
      setInstallError(null);
      setInstallOpen(true);
    } catch (reason) {
      setError(
        reason instanceof Error ? reason.message : "读取驱动源码失败，请重试。",
      );
    } finally {
      setBusyDriverId(null);
    }
  };

  const handleCopyPrompt = async (includeEditingSource: boolean) => {
    try {
      const text = includeEditingSource
        ? developmentPrompt
        : buildMediaDriverPrompt();
      await navigator.clipboard?.writeText(text);
      setPromptCopied(true);
      setTimeout(() => setPromptCopied(false), 1800);
    } catch {
      setInstallError("无法写入剪贴板，请展开下方完整提示词手动复制。");
    }
  };

  const handleFetchFromUrl = async () => {
    const trimmed = sourceUrl.trim();
    if (!trimmed || fetchingUrl) return;
    cancelPendingUrlFetch();
    const sessionId = installSessionRef.current;
    const controller = new AbortController();
    fetchUrlAbortRef.current = controller;
    setFetchingUrl(true);
    setInstallError(null);
    setPreview(null);
    setOriginsApproved(false);
    try {
      const result = await surfaceJson<MediaDriverFetchUrlResponse>(
        "/api/media-drivers/fetch-url",
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ url: trimmed }),
          signal: controller.signal,
        },
      );
      if (installSessionRef.current !== sessionId) return;
      setSourceDraft(result.source);
      setFileName(result.fileName);
      setImportTab("code");
      await runPreview(result.source);
    } catch (reason) {
      if (
        controller.signal.aborted ||
        installSessionRef.current !== sessionId
      ) {
        return;
      }
      setInstallError(
        reason instanceof Error ? reason.message : "拉取驱动链接失败，请重试。",
      );
    } finally {
      if (fetchUrlAbortRef.current === controller) {
        fetchUrlAbortRef.current = null;
      }
      if (installSessionRef.current === sessionId) {
        setFetchingUrl(false);
      }
    }
  };

  const runPreview = async (sourceText: string) => {
    if (!sourceText.trim()) {
      setInstallError("请先选择文件、粘贴代码或拉取直链。");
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
          body: JSON.stringify({ source: sourceText }),
        },
      );
      if (editingDriver && result.manifest.id !== editingDriver.id) {
        throw new Error(
          `修改驱动时 manifest.id 必须保持为 ${editingDriver.id}`,
        );
      }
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
      const isUpdate =
        Boolean(editingDriver) || installation?.state === "installed";
      const payload = {
        installationId:
          editingDriver?.installationId ??
          installation?.installationId ??
          crypto.randomUUID(),
        source: sourceDraft,
        sourceDigest: preview.sourceDigest,
        compiledDigest: preview.compiledDigest,
        expectedGeneration:
          editingDriver?.generation ?? installation?.generation ?? 0,
        expectedRevision: isUpdate
          ? (editingDriver?.revision ?? installation?.revision ?? 0)
          : 0,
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
      clearMediaDriverAgentDraft(editingDriver?.id);
      clearMediaDriverAgentDraft(preview.manifest.id);
      setInstallOpen(false);
      setEditingDriver(null);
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

  const handleViewVersions = async (driver: InstalledMediaDriver) => {
    setBusyDriverId(driver.id);
    setError(null);
    try {
      const result = await surfaceJson<{ versions: MediaDriverVersion[] }>(
        `/api/media-drivers/${encodeURIComponent(driver.id)}/versions`,
      );
      setVersionsModal({ driver, versions: result.versions });
    } catch (reason) {
      setError(
        reason instanceof Error ? reason.message : "读取版本历史失败，请重试。",
      );
    } finally {
      setBusyDriverId(null);
    }
  };

  const handleViewVersionSource = async (
    driver: InstalledMediaDriver,
    version: MediaDriverVersion,
  ) => {
    setBusyDriverId(driver.id);
    setError(null);
    try {
      const result = await surfaceJson<{ source: string }>(
        `/api/media-drivers/${encodeURIComponent(driver.id)}/versions/${encodeURIComponent(version.id)}/source`,
      );
      setSourceModal({
        title: `${version.manifest.name} v${version.revision}`,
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

  const activeConnectionDriver = connectionDriver ?? testingDriver;
  const selectedProvider = useMemo(
    () => providers.find((item) => item.id === selectedProviderId),
    [providers, selectedProviderId],
  );
  const connectionLoading =
    Boolean(selectedProvider) &&
    !connectionError &&
    connectionData === undefined;
  const formDriver =
    selectedProvider && connectionData !== undefined ? connectionDriver : null;
  const driverHasApiKey = Boolean(
    connectionDriver?.currentVersion.manifest.connectionFields.some(
      (field) => field.key === PROVIDER_API_KEY_FIELD && field.secret,
    ),
  );
  const reusableOrigin = useMemo(
    () =>
      connectionDriver &&
      selectedProvider?.enabled &&
      selectedProvider.hasCredential
        ? resolveReusableProviderOrigin({
            approvedOrigins: connectionDriver.currentVersion.approvedOrigins,
            baseUrl: selectedProvider.baseUrl,
            connectionFields:
              connectionDriver.currentVersion.manifest.connectionFields,
          })
        : undefined,
    [connectionDriver, selectedProvider],
  );
  const canUseProviderKey = Boolean(reusableOrigin);

  const selectProvider = useCallback((providerId: string) => {
    setSelectedProviderId(providerId);
    setConnectionData(undefined);
    setConnectionError(null);
    setConnectionSecrets({});
    setConnectionValues({});
    setConnectionCredentialOrigins([]);
    setConnectionUseProviderKey(false);
  }, []);

  useEffect(() => {
    if (!activeConnectionDriver || !connectionLoading) return;
    const controller = new AbortController();
    void (async () => {
      try {
        const result = await surfaceJson<{
          connection: MediaDriverConnection | null;
        }>(
          `/api/media-drivers/${encodeURIComponent(activeConnectionDriver.id)}/connections/${encodeURIComponent(selectedProviderId)}`,
          { signal: controller.signal },
        );
        if (controller.signal.aborted) return;
        setConnectionData(result.connection);
      } catch (reason) {
        if (controller.signal.aborted) return;
        setConnectionError(
          reason instanceof Error ? reason.message : "读取连接失败，请重试。",
        );
      }
    })();
    return () => {
      controller.abort();
    };
  }, [activeConnectionDriver, selectedProviderId, connectionLoading]);

  // 绑定窗口独占编辑草稿，试跑只使用已保存的连接。
  useEffect(() => {
    if (!connectionDriver || connectionData === undefined) return;
    const form = buildConnectionForm(connectionDriver, connectionData);
    setConnectionValues(form.values);
    const reuse =
      driverHasApiKey &&
      (connectionData
        ? Boolean(connectionData.useProviderKey)
        : canUseProviderKey);
    setConnectionCredentialOrigins(
      reuse
        ? form.origins.filter((origin) => origin === reusableOrigin)
        : form.origins,
    );
    setConnectionUseProviderKey(reuse);
  }, [
    connectionDriver,
    connectionData,
    canUseProviderKey,
    driverHasApiKey,
    reusableOrigin,
  ]);

  const openTestDialog = (driver: InstalledMediaDriver) => {
    setTestingDriver(driver);
    selectProvider(
      driver.currentVersion.manifest.connectionFields.length > 0
        ? resolveDefaultProviderId(driver, providers)
        : "",
    );
  };

  const openConnectionDialog = (driver: InstalledMediaDriver) => {
    if (!providers.length && !forProvider && driver.enabled) {
      setAddingFor(driver);
      return;
    }
    if (!testingDriver) {
      selectProvider(resolveDefaultProviderId(driver, providers));
    }
    setConnectionError(null);
    setConnectionDriver(driver);
  };

  const closeConnectionDialog = () => {
    if (connectionSaving) return;
    setConnectionDriver(null);
    setConnectionSecrets({});
    setConnectionUseProviderKey(false);
    if (connectionData !== undefined) setConnectionError(null);
    if (!testingDriver) selectProvider("");
  };

  const handleToggleUseProviderKey = (checked: boolean) => {
    setConnectionError(null);
    setConnectionUseProviderKey(checked);
    if (checked) {
      setConnectionSecrets((prev) => {
        if (!Object.hasOwn(prev, PROVIDER_API_KEY_FIELD)) return prev;
        const next = { ...prev };
        delete next[PROVIDER_API_KEY_FIELD];
        return next;
      });
      setConnectionCredentialOrigins((prev) =>
        reusableOrigin
          ? prev.filter((origin) => origin === reusableOrigin)
          : [],
      );
    }
  };

  const handleSaveConnection = async () => {
    if (
      !connectionDriver ||
      !selectedProvider ||
      connectionSaving ||
      connectionData === undefined
    ) {
      return;
    }
    if (connectionUseProviderKey && !reusableOrigin) {
      setConnectionError("无法使用供应商的密钥，请关闭开关并单独填写 API Key");
      return;
    }
    if (!connectionCredentialOrigins.length) {
      setConnectionError(
        connectionUseProviderKey && reusableOrigin
          ? `请勾选允许使用密钥的地址：${reusableOrigin}`
          : `请勾选允许使用密钥的地址（${connectionDriver.currentVersion.approvedOrigins.join("、")}）`,
      );
      return;
    }
    if (
      connectionUseProviderKey &&
      reusableOrigin &&
      (connectionCredentialOrigins.length !== 1 ||
        connectionCredentialOrigins[0] !== reusableOrigin)
    ) {
      setConnectionError(`供应商的密钥只能发往 ${reusableOrigin}`);
      return;
    }
    const fields = connectionDriver.currentVersion.manifest.connectionFields;
    const values: Record<string, string> = {};
    const secrets: Record<string, string> = {};
    const missingLabels: string[] = [];
    for (const field of fields) {
      if (field.secret) {
        if (field.key === PROVIDER_API_KEY_FIELD && connectionUseProviderKey) {
          continue;
        }
        const val = (connectionSecrets[field.key] ?? "").trim();
        if (val) {
          secrets[field.key] = val;
        } else if (field.required) {
          const hasStoredIndependent =
            Boolean(connectionData?.secretKeys.includes(field.key)) &&
            !(
              field.key === PROVIDER_API_KEY_FIELD &&
              connectionData?.useProviderKey
            );
          if (!hasStoredIndependent) {
            missingLabels.push(field.label);
          }
        }
      } else {
        const raw = (connectionValues[field.key] ?? "").trim();
        if (raw) {
          values[field.key] = raw;
        } else if (field.required) {
          missingLabels.push(field.label);
        }
      }
    }
    if (missingLabels.length > 0) {
      setConnectionError(`请填写${missingLabels.join("、")}`);
      return;
    }
    setConnectionSaving(true);
    setConnectionError(null);
    try {
      const saved = await surfaceJson<{
        connection: MediaDriverConnection;
        replayed: boolean;
      }>(
        `/api/media-drivers/${encodeURIComponent(connectionDriver.id)}/connections/${encodeURIComponent(selectedProviderId)}`,
        {
          method: "PUT",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            installationId: connectionDriver.installationId,
            expectedGeneration: connectionDriver.generation,
            expectedRevision: connectionDriver.revision,
            expectedConnectionRevision: connectionData?.revision ?? 0,
            credentialOrigins: connectionCredentialOrigins,
            values,
            secrets,
            ...(driverHasApiKey
              ? { useProviderKey: connectionUseProviderKey }
              : {}),
          }),
        },
      );
      if (testingDriver) setConnectionData(saved.connection);
      closeConnectionDialog();
      void loadDrivers();
    } catch (reason) {
      setConnectionError(
        reason instanceof Error ? reason.message : "保存连接失败，请重试。",
      );
    } finally {
      setConnectionSaving(false);
    }
  };

  return (
    <section
      data-testid="media-drivers-panel"
      aria-label="媒体驱动"
      className="space-y-4"
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="text-ui-base text-foreground-subtle">
          {forProvider ? forProvider.name : `已安装 ${drivers.length} 个驱动`}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            variant="outline"
            size="sm"
            data-testid="media-drivers-open-agent-button"
            onClick={() => {
              setEditingDriver(null);
              setAgentOpen(true);
            }}
          >
            <SparklesIcon className="size-3.5" aria-hidden="true" />
            AI 生成驱动
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            data-testid="media-drivers-copy-prompt-button"
            onClick={() => void handleCopyPrompt(false)}
          >
            {promptCopied ? (
              <CheckIcon className="size-3.5 text-success" aria-hidden="true" />
            ) : (
              <CopyIcon className="size-3.5" aria-hidden="true" />
            )}
            {promptCopied ? "已复制提示词" : "复制提示词"}
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            disabled={loading}
            onClick={() => {
              setError(null);
              void loadDrivers();
            }}
          >
            <RefreshCwIcon
              className={`size-3.5 ${loading ? "animate-spin" : ""}`}
              aria-hidden="true"
            />
            刷新
          </Button>
          <Button
            type="button"
            size="sm"
            onClick={() => openInstallDialog("file")}
          >
            <PlusIcon className="size-3.5" aria-hidden="true" />
            安装驱动
          </Button>
        </div>
      </div>

      {error || driverList.error ? (
        <div
          role="alert"
          className="rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-ui-base text-destructive"
        >
          {error ?? driverList.error}
        </div>
      ) : null}

      {loading ? (
        <div className="flex items-center justify-center gap-2 rounded-xl border border-border bg-card py-10 text-ui-base text-foreground-subtle">
          <Loader2Icon className="size-4 animate-spin" aria-hidden="true" />
          正在加载媒体驱动
        </div>
      ) : drivers.length === 0 ? (
        <div className="flex flex-col items-center justify-center gap-4 rounded-xl border border-border bg-card px-6 py-10 text-center">
          <FileCode2Icon
            className="size-7 text-foreground-subtlest"
            aria-hidden="true"
          />
          <div className="space-y-1">
            <div className="text-ui-base font-medium text-foreground">
              还没有安装媒体驱动
            </div>
            <div className="text-ui-caption text-foreground-subtle">
              提供接口文档即可让 AI 生成驱动
            </div>
          </div>
          <div className="flex flex-wrap items-center justify-center gap-2">
            <Button
              type="button"
              size="sm"
              onClick={() => {
                setEditingDriver(null);
                setAgentOpen(true);
              }}
            >
              <SparklesIcon className="size-3.5" aria-hidden="true" />
              AI 生成驱动
            </Button>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => openInstallDialog("file")}
            >
              <PlusIcon className="size-3.5" aria-hidden="true" />
              安装 .ts 驱动
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => void handleCopyPrompt(false)}
            >
              {promptCopied ? (
                <CheckIcon
                  className="size-3.5 text-success"
                  aria-hidden="true"
                />
              ) : (
                <CopyIcon className="size-3.5" aria-hidden="true" />
              )}
              {promptCopied ? "已复制提示词" : "复制提示词给其他 AI"}
            </Button>
          </div>
        </div>
      ) : (
        <div className="divide-y divide-border overflow-hidden rounded-xl border border-border bg-card">
          {drivers.map((driver) => {
            const manifest = driver.currentVersion.manifest;
            const busy = busyDriverId === driver.id;
            const requiresConnection = manifest.connectionFields.length > 0;
            const connectedProviders = driver.providers ?? [];
            const isConnected = forProvider
              ? connectedProviders.some((item) => item.id === forProvider.id)
              : connectedProviders.length > 0;
            let connectionSummary = requiresConnection ? "未连接" : "无需连接";
            if (requiresConnection && isConnected) {
              const names =
                forProvider?.name ??
                connectedProviders.map((item) => item.name).join("、");
              connectionSummary = `已连接：${names}`;
            }
            return (
              <div
                key={driver.id}
                className="flex flex-wrap items-center justify-between gap-3 px-4 py-3"
              >
                <div className="min-w-0 flex-[1_1_16rem] space-y-1 wrap-anywhere">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-ui-base font-medium text-foreground">
                      {manifest.name}
                    </span>
                    {!driver.enabled ? (
                      <span className="rounded bg-surface px-1.5 py-0.5 text-ui-caption text-foreground-subtlest">
                        已停用
                      </span>
                    ) : null}
                  </div>
                  <details className="text-ui-caption text-foreground-subtle">
                    <summary className="cursor-pointer hover:text-foreground">
                      {manifest.models.length} 个模型 · {connectionSummary}
                    </summary>
                    <div className="mt-1 leading-relaxed">
                      {manifest.models.map((model) => model.name).join("、")}
                    </div>
                    <div className="mt-1 font-mono">
                      {manifest.origins.join(" · ")} · v{manifest.version}
                    </div>
                  </details>
                </div>
                <div className="flex flex-wrap items-center gap-1.5">
                  {requiresConnection ? (
                    <Button
                      type="button"
                      variant={isConnected ? "ghost" : "outline"}
                      size="sm"
                      disabled={busy || !driver.enabled}
                      onClick={() => openConnectionDialog(driver)}
                    >
                      <Link2Icon className="size-3.5" aria-hidden="true" />
                      {isConnected ? "管理连接" : "连接供应商"}
                    </Button>
                  ) : null}
                  {driver.enabled ? (
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      disabled={busy}
                      onClick={() => openTestDialog(driver)}
                    >
                      <PlayIcon className="size-3.5" aria-hidden="true" />
                      测试
                    </Button>
                  ) : null}
                  <Switch
                    size="sm"
                    checked={driver.enabled}
                    disabled={busy}
                    aria-label={driver.enabled ? "停用驱动" : "启用驱动"}
                    onCheckedChange={(checked) =>
                      void handleToggleEnabled(driver, checked)
                    }
                  />
                  <DropdownMenu>
                    <DropdownMenuTrigger asChild>
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon-sm"
                        disabled={busy}
                        aria-label={`更多操作 · ${manifest.name}`}
                      >
                        <MoreHorizontalIcon
                          className="size-4"
                          aria-hidden="true"
                        />
                      </Button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="end">
                      <DropdownMenuItem
                        disabled={busy}
                        onSelect={() => void openEditDialog(driver)}
                      >
                        <PencilIcon className="size-3.5" aria-hidden="true" />
                        编辑代码
                      </DropdownMenuItem>
                      <DropdownMenuItem
                        disabled={busy}
                        onSelect={() => void handleViewVersions(driver)}
                      >
                        <HistoryIcon className="size-3.5" aria-hidden="true" />
                        版本历史
                      </DropdownMenuItem>
                      <DropdownMenuItem
                        disabled={busy}
                        onSelect={() => void handleViewSource(driver)}
                      >
                        <CodeIcon className="size-3.5" aria-hidden="true" />
                        查看源码
                      </DropdownMenuItem>
                      <DropdownMenuSeparator />
                      <DropdownMenuItem
                        variant="destructive"
                        disabled={busy}
                        onSelect={() => void handleRemove(driver)}
                      >
                        <Trash2Icon className="size-3.5" aria-hidden="true" />
                        卸载
                      </DropdownMenuItem>
                    </DropdownMenuContent>
                  </DropdownMenu>
                </div>
              </div>
            );
          })}
        </div>
      )}

      <Dialog
        open={installOpen}
        onOpenChange={(open) => {
          if (!open) {
            cancelPendingUrlFetch();
          }
          setInstallOpen(open);
        }}
      >
        <DialogContent
          data-testid="media-driver-install-dialog"
          className="max-h-[90vh] w-[min(92vw,840px)] sm:max-w-[840px] p-6 gap-5 grid-rows-[auto_minmax(0,1fr)_auto] overflow-clip"
        >
          <DialogHeader>
            <DialogTitle>
              {editingDriver
                ? `编辑驱动代码 · ${editingDriver.currentVersion.manifest.name}`
                : "安装媒体驱动"}
            </DialogTitle>
            <DialogDescription className="sr-only">
              导入或编辑媒体驱动 TypeScript 文件
            </DialogDescription>
          </DialogHeader>

          <div className="min-h-0 space-y-4 overflow-y-auto pr-1">
            {!editingDriver ? (
              <div className="grid grid-cols-3 rounded-lg border border-border bg-surface p-1">
                {(
                  [
                    { value: "file", label: "文件导入", icon: FileCode2Icon },
                    { value: "code", label: "粘贴代码", icon: CodeIcon },
                    { value: "url", label: "通过链接获取", icon: LinkIcon },
                  ] as const
                ).map((tab) => {
                  const Icon = tab.icon;
                  return (
                    <button
                      key={tab.value}
                      type="button"
                      onClick={() => {
                        cancelPendingUrlFetch();
                        setImportTab(tab.value);
                        setInstallError(null);
                      }}
                      className={`inline-flex items-center justify-center gap-2 rounded-md px-3 py-2 text-ui-base font-medium transition-colors ${
                        importTab === tab.value
                          ? "bg-card text-foreground shadow-xs"
                          : "text-foreground-subtle hover:text-foreground"
                      }`}
                    >
                      <Icon className="size-4" aria-hidden="true" />
                      {tab.label}
                    </button>
                  );
                })}
              </div>
            ) : null}

            {importTab === "file" && !editingDriver ? (
              <div className="space-y-2">
                <div className="flex items-center gap-2">
                  <Input
                    readOnly
                    value={fileName}
                    placeholder="尚未选择 .ts 驱动文件"
                    className="min-w-0 flex-1 font-mono text-ui-sm"
                  />
                  <label className="inline-flex h-8 shrink-0 cursor-pointer items-center gap-1.5 rounded-lg border border-border bg-surface px-3 text-ui-sm text-foreground hover:bg-hover">
                    <FolderOpenIcon className="size-3.5" aria-hidden="true" />
                    选择文件
                    <input
                      type="file"
                      accept=".ts,.mts,text/plain"
                      className="sr-only"
                      onChange={(event) => {
                        const file = event.target.files?.[0];
                        if (!file) return;
                        setFileName(file.name);
                        void file.text().then((text) => {
                          setSourceDraft(text);
                          setPreview(null);
                          setOriginsApproved(false);
                        });
                      }}
                    />
                  </label>
                </div>
                <div className="text-ui-xs text-foreground-subtle">
                  支持自包含 .ts 文件 · 最大 1 MB
                </div>
              </div>
            ) : importTab === "url" && !editingDriver ? (
              <div className="space-y-2">
                <div className="flex items-center gap-2">
                  <Input
                    aria-label="驱动文件直链"
                    value={sourceUrl}
                    onChange={(event) => setSourceUrl(event.target.value)}
                    placeholder="https://.../driver.ts"
                    className="min-w-0 flex-1 font-mono text-ui-sm"
                  />
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    disabled={fetchingUrl || !sourceUrl.trim()}
                    onClick={() => void handleFetchFromUrl()}
                  >
                    {fetchingUrl ? (
                      <Loader2Icon className="size-3.5 animate-spin" />
                    ) : null}
                    获取源码
                  </Button>
                </div>
                <div className="text-ui-xs text-foreground-subtle">
                  仅填 .ts 文件直链 · 勿填中转站或文档页地址
                </div>
              </div>
            ) : (
              <div className="space-y-2">
                <textarea
                  aria-label="驱动源码"
                  value={sourceDraft}
                  onChange={(event) => {
                    setSourceDraft(event.target.value);
                    setPreview(null);
                    setOriginsApproved(false);
                  }}
                  placeholder="粘贴完整自包含 .ts 驱动源码"
                  spellCheck={false}
                  className="min-h-40 w-full rounded-lg border border-input-border bg-input p-3 font-mono text-ui-xs outline-none focus:border-input-border-focused"
                />
              </div>
            )}

            <div className="flex justify-end">
              <Button
                type="button"
                variant="secondary"
                size="sm"
                disabled={previewing || !sourceDraft.trim()}
                onClick={() => void runPreview(sourceDraft)}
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

            <div className="space-y-2.5 border-t border-border pt-3">
              <div className="text-ui-sm font-medium text-foreground">
                {editingDriver ? "使用 AI 修改驱动" : "还没有驱动文件？"}
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  data-testid="media-driver-dialog-open-agent"
                  onClick={() => setAgentOpen(true)}
                >
                  <SparklesIcon className="size-3.5" aria-hidden="true" />
                  {editingDriver ? "AI 修改驱动" : "AI 生成驱动"}
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  data-testid="media-driver-dialog-copy-prompt"
                  onClick={() => void handleCopyPrompt(true)}
                >
                  {promptCopied ? (
                    <CheckIcon
                      className="size-3.5 text-success"
                      aria-hidden="true"
                    />
                  ) : (
                    <CopyIcon className="size-3.5" aria-hidden="true" />
                  )}
                  {promptCopied ? "已复制提示词" : "复制提示词给其他 AI"}
                </Button>
                {!hasChatModel ? (
                  <span className="text-ui-xs text-foreground-subtle">
                    内置助手需先配置对话模型
                  </span>
                ) : null}
              </div>

              <details className="space-y-2 text-ui-xs">
                <summary className="w-fit cursor-pointer text-foreground-subtle hover:text-foreground">
                  查看完整提示词
                </summary>
                <textarea
                  readOnly
                  aria-label="媒体驱动开发提示词"
                  value={developmentPrompt}
                  rows={8}
                  className="w-full rounded-lg border border-border bg-surface p-2.5 font-mono text-ui-xs text-foreground outline-none"
                />
              </details>
            </div>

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
              {editingDriver ? "保存新版本" : "确认安装"}
            </Button>
          </div>
        </DialogContent>
      </Dialog>

      <MediaDriverAgentDialog
        open={agentOpen}
        onOpenChange={setAgentOpen}
        providers={allProviders}
        editingDriverId={editingDriver?.id}
        initialSource={editingDriver ? sourceDraft : undefined}
        onApplySource={({ source, preview: nextPreview }) => {
          setSourceDraft(source);
          setImportTab("code");
          setPreview(nextPreview);
          setOriginsApproved(false);
          setInstallError(null);
          setInstallOpen(true);
        }}
      />

      <Dialog
        open={sourceModal !== null}
        onOpenChange={(open) => {
          if (!open) setSourceModal(null);
        }}
      >
        <DialogContent className="max-h-[88vh] w-[min(92vw,860px)] sm:max-w-[860px] p-6 grid-rows-[auto_minmax(0,1fr)] overflow-clip">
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
        open={connectionDriver !== null && !addingFor}
        onOpenChange={(open) => {
          if (!open) closeConnectionDialog();
        }}
      >
        <DialogContent className="max-h-[88vh] w-[min(92vw,720px)] sm:max-w-[720px] p-6 gap-5 grid-rows-[auto_minmax(0,1fr)_auto] overflow-clip">
          <DialogHeader>
            <DialogTitle>连接供应商</DialogTitle>
            <DialogDescription className="text-ui-caption text-foreground-subtle">
              {connectionDriver
                ? connectionDriver.currentVersion.manifest.name
                : ""}
            </DialogDescription>
          </DialogHeader>
          <div className="min-h-0 space-y-3 overflow-y-auto pr-1">
            <div className="flex items-center justify-between gap-3">
              <span className="text-ui-base text-foreground-subtle">
                供应商
              </span>
              {forProvider ? (
                <span className="text-ui-base font-medium text-foreground">
                  {forProvider.name}
                </span>
              ) : (
                <div className="flex items-center gap-2">
                  {providers.length > 0 ? (
                    <Select
                      disabled={connectionSaving}
                      value={selectedProvider?.id ?? ""}
                      onValueChange={selectProvider}
                    >
                      <SelectTrigger
                        aria-label="供应商"
                        className="min-w-0 max-w-full sm:w-60"
                      >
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
                    <span className="text-ui-caption text-foreground-subtle">
                      暂无可用供应商
                    </span>
                  )}
                  {connectionDriver ? (
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      disabled={connectionSaving}
                      onClick={() => setAddingFor(connectionDriver)}
                    >
                      添加供应商
                    </Button>
                  ) : null}
                </div>
              )}
            </div>
            {formDriver?.currentVersion.manifest.connectionFields.map(
              (field) => {
                const isProviderApiKeyField =
                  field.secret && field.key === PROVIDER_API_KEY_FIELD;
                const showProviderKeyToggle =
                  isProviderApiKeyField &&
                  (canUseProviderKey || connectionUseProviderKey);
                const configuredSecret =
                  field.secret &&
                  Boolean(connectionData?.secretKeys.includes(field.key)) &&
                  !(isProviderApiKeyField && connectionData?.useProviderKey);
                return (
                  <div key={field.key} className="space-y-2">
                    {showProviderKeyToggle ? (
                      <div className="flex items-center justify-between gap-3">
                        <span className="text-ui-base text-foreground-subtle">
                          使用供应商的 API Key
                        </span>
                        <Switch
                          size="sm"
                          aria-label="使用供应商的 API Key"
                          disabled={
                            connectionSaving ||
                            (!connectionUseProviderKey && !canUseProviderKey)
                          }
                          checked={connectionUseProviderKey}
                          onCheckedChange={handleToggleUseProviderKey}
                        />
                      </div>
                    ) : null}
                    {isProviderApiKeyField &&
                    connectionUseProviderKey ? null : (
                      <div className="flex items-center justify-between gap-3">
                        <span className="text-ui-base text-foreground-subtle">
                          {field.label}
                        </span>
                        <Input
                          aria-label={field.label}
                          disabled={connectionSaving}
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
                          className="w-60 font-mono text-ui-base"
                        />
                      </div>
                    )}
                  </div>
                );
              },
            )}
            {connectionData !== undefined &&
            connectionDriver &&
            connectionDriver.currentVersion.approvedOrigins.length > 0 ? (
              <div className="space-y-2 border-t border-border pt-3">
                <div className="space-y-0.5">
                  <div className="text-ui-base text-foreground-subtle">
                    允许使用密钥的地址
                  </div>
                </div>
                <div className="space-y-1.5">
                  {connectionDriver.currentVersion.approvedOrigins.map(
                    (origin) => {
                      const restrictedByProviderKey =
                        connectionUseProviderKey && origin !== reusableOrigin;
                      const checked =
                        !restrictedByProviderKey &&
                        connectionCredentialOrigins.includes(origin);
                      return (
                        <label
                          key={origin}
                          className={`flex items-center gap-2 font-mono text-ui-base wrap-anywhere ${
                            restrictedByProviderKey
                              ? "text-foreground-subtlest"
                              : "text-foreground"
                          }`}
                        >
                          <input
                            type="checkbox"
                            disabled={
                              connectionSaving || restrictedByProviderKey
                            }
                            checked={checked}
                            onChange={(event) => {
                              const nextChecked = event.target.checked;
                              setConnectionCredentialOrigins((prev) =>
                                nextChecked
                                  ? [...new Set([...prev, origin])]
                                  : prev.filter((item) => item !== origin),
                              );
                            }}
                          />
                          {origin}
                        </label>
                      );
                    },
                  )}
                </div>
              </div>
            ) : null}
            {connectionError ? (
              <div
                role="alert"
                className="rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-ui-base text-destructive"
              >
                {connectionError}
                {connectionData === undefined ? (
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    onClick={() => setConnectionError(null)}
                  >
                    重新读取
                  </Button>
                ) : null}
              </div>
            ) : null}
          </div>
          <div className="flex justify-end gap-2 border-t border-border pt-3">
            <Button
              type="button"
              variant="ghost"
              disabled={connectionSaving}
              onClick={closeConnectionDialog}
            >
              取消
            </Button>
            <Button
              type="button"
              disabled={
                connectionSaving ||
                !selectedProvider ||
                connectionData === undefined
              }
              onClick={() => void handleSaveConnection()}
            >
              {connectionLoading || connectionSaving ? (
                <Loader2Icon className="size-3.5 animate-spin" />
              ) : null}
              保存连接
            </Button>
          </div>
        </DialogContent>
      </Dialog>
      {addingFor ? (
        <AddProviderDialog
          open
          initialMode="custom"
          initialDriver={addingFor}
          drivers={[]}
          onOpenChange={() => setAddingFor(null)}
          onCreated={(providerId) => {
            selectProvider(providerId);
            setConnectionDriver(addingFor);
          }}
        />
      ) : null}
      {testingDriver ? (
        <MediaDriverTestDialog
          key={`${testingDriver.id}:${testingDriver.currentVersion.id}`}
          open={!connectionDriver && !addingFor}
          driver={testingDriver}
          providers={providers}
          providerId={selectedProvider?.id ?? ""}
          onProviderChange={selectProvider}
          connection={connectionData}
          connectionError={connectionError}
          onConfigureConnection={() => openConnectionDialog(testingDriver)}
          onRequestAddProvider={
            forProvider ? undefined : () => setAddingFor(testingDriver)
          }
          onClose={() => {
            setTestingDriver(null);
            selectProvider("");
          }}
        />
      ) : null}

      <Dialog
        open={versionsModal !== null}
        onOpenChange={(open) => {
          if (!open) setVersionsModal(null);
        }}
      >
        <DialogContent className="max-h-[84vh] w-[min(92vw,720px)] sm:max-w-[720px] p-6 gap-5 grid-rows-[auto_minmax(0,1fr)] overflow-clip">
          <DialogHeader>
            <DialogTitle>
              版本历史 ·{" "}
              {versionsModal?.driver.currentVersion.manifest.name ?? ""}
            </DialogTitle>
            <DialogDescription className="sr-only">
              查看媒体驱动的历史不可变版本
            </DialogDescription>
          </DialogHeader>
          <div className="min-h-0 divide-y divide-border overflow-y-auto rounded-lg border border-border bg-card">
            {(versionsModal?.versions ?? []).map((version) => (
              <div
                key={version.id}
                className="flex items-center justify-between gap-3 px-3.5 py-2.5"
              >
                <div className="min-w-0 space-y-0.5">
                  <div className="flex items-center gap-2 text-ui-sm font-medium text-foreground">
                    <span>v{version.revision}</span>
                    <span className="font-mono text-ui-xs text-foreground-subtle">
                      {version.manifest.version}
                    </span>
                    {version.id === versionsModal?.driver.currentVersion.id ? (
                      <span className="rounded bg-primary/10 px-1.5 py-0.5 text-ui-xs text-primary">
                        当前
                      </span>
                    ) : null}
                  </div>
                  <div className="text-ui-xs text-foreground-subtle">
                    {version.manifest.models.length} 个模型 ·{" "}
                    {version.createdAt.slice(0, 19).replace("T", " ")}
                  </div>
                </div>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={() => {
                    if (versionsModal) {
                      void handleViewVersionSource(
                        versionsModal.driver,
                        version,
                      );
                    }
                  }}
                >
                  查看源码
                </Button>
              </div>
            ))}
          </div>
        </DialogContent>
      </Dialog>
    </section>
  );
}
