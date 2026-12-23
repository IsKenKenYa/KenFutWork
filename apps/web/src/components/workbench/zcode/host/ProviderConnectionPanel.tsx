import type {
  ModelManagementService,
  ProviderApiDetectionResponse,
  ProviderChatApi,
  ProviderCompat,
  ProviderInstanceModel,
  ProviderMediaProtocol,
  ProviderProbeResult,
  ProviderProtocol,
} from "@kenfutwork/shared";
import type { ProviderApiType } from "@zcode/provider";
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
import { useZCodeIntl } from "@zui/i18n/IntlProvider.js";
import type { ProviderSettingsFormProvider } from "@zui/lib/providerSettingsFormTypes.js";
import { resolveProviderConnectionApiFormatDisplayLabel } from "@zui/settings/model-provider-section/ProviderApiFormatSelect.js";
import { parseHeadersDraft } from "@zui/settings/model-provider-section/ProviderDraftSave.js";
import {
  ActivityIcon,
  KeyRound,
  Loader2Icon,
  PlusIcon,
  SlidersHorizontal,
  Trash2Icon,
} from "lucide-react";
import type { ReactNode } from "react";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import {
  applyDetectionResultsToDraft,
  defaultBaseUrlForProtocol,
  isChatProviderProtocol,
  mergeProviderCompat,
  ProviderApiDetectionControls,
  ProviderEndpoints,
  protocolToChatApi,
  providerApiTypeToChatApi,
} from "./ProviderEndpoints";
import { COMMON_HEADER_PRESETS } from "./providerPasteParser";
import { surfaceJson } from "./surfaceApi";

interface HeaderPair {
  id: number;
  key: string;
  value: string;
}

interface EndpointDraft {
  baseRevision: number;
  endpoints: Partial<Record<ProviderChatApi, string>>;
  mediaBaseUrl: string;
  mediaProtocol: ProviderMediaProtocol | "";
}

function parseHeadersToPairs(raw: string): HeaderPair[] | null {
  const trimmed = raw.trim();
  if (!trimmed) return [];
  try {
    const parsed = JSON.parse(trimmed) as unknown;
    if (
      typeof parsed !== "object" ||
      parsed === null ||
      Array.isArray(parsed)
    ) {
      return null;
    }
    return Object.entries(parsed as Record<string, unknown>).map(
      ([key, value], index) => ({
        id: index + 1,
        key,
        value: String(value ?? ""),
      }),
    );
  } catch {
    return null;
  }
}

function pairsToHeadersJson(pairs: readonly HeaderPair[]): string {
  const obj: Record<string, string> = {};
  for (const pair of pairs) {
    const key = pair.key.trim();
    if (key) obj[key] = pair.value;
  }
  return Object.keys(obj).length > 0 ? JSON.stringify(obj, null, 2) : "";
}

function isRevisionConflict(reason: unknown): boolean {
  const message = reason instanceof Error ? reason.message : String(reason);
  return /409|revision|冲突|已变化/i.test(message);
}

function ProbeChip({
  label,
  value,
}: {
  label: string;
  value: boolean | undefined;
}) {
  const tone =
    value === true
      ? "border-success/30 bg-success/10 text-success"
      : value === false
        ? "border-destructive/30 bg-destructive/10 text-destructive"
        : "border-border bg-surface text-foreground-subtle";
  const status = value === true ? "支持" : value === false ? "不支持" : "未测";
  return (
    <span
      className={`inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-ui-caption ${tone}`}
    >
      <span>{label}</span>
      <span>{status}</span>
    </span>
  );
}

function AdvancedConfigBlock({
  provider,
  headersId,
  headersText,
  onHeadersChange,
}: {
  provider: ProviderSettingsFormProvider;
  headersId: string;
  headersText: string;
  onHeadersChange: (next: string) => void;
}) {
  const { providerSettingsService } = useServices();
  const [kvMode, setKvMode] = useState(false);
  const [pairs, setPairs] = useState<HeaderPair[]>([]);
  const nextIdRef = useRef(1);
  const [probing, setProbing] = useState(false);
  const [probeError, setProbeError] = useState<string | null>(null);
  const [probeResult, setProbeResult] = useState<ProviderProbeResult | null>(
    provider.native?.probe ?? null,
  );

  const supportsProbe =
    provider.native?.protocol === "openai-compatible" ||
    provider.native?.protocol === "anthropic";
  const activeProbe = probeResult ?? provider.native?.probe ?? null;

  const toggleMode = () => {
    if (!kvMode) {
      const parsed = parseHeadersToPairs(headersText);
      if (parsed !== null) {
        nextIdRef.current = parsed.length + 1;
        setPairs(parsed.length > 0 ? parsed : [{ id: 1, key: "", value: "" }]);
        setKvMode(true);
      }
    } else {
      setKvMode(false);
    }
  };

  const applyPreset = (presetHeaders: Record<string, string>) => {
    const existing = parseHeadersToPairs(headersText) ?? [];
    const merged: Record<string, string> = {};
    for (const pair of existing) {
      if (pair.key.trim()) merged[pair.key.trim()] = pair.value;
    }
    Object.assign(merged, presetHeaders);
    onHeadersChange(JSON.stringify(merged, null, 2));
    if (kvMode) {
      const nextPairs = Object.entries(merged).map(([key, value], index) => ({
        id: index + 1,
        key,
        value,
      }));
      nextIdRef.current = nextPairs.length + 1;
      setPairs(nextPairs);
    }
  };

  const updatePairs = (nextPairs: HeaderPair[]) => {
    setPairs(nextPairs);
    onHeadersChange(pairsToHeadersJson(nextPairs));
  };

  const runProbe = async () => {
    if (!provider.native || probing) return;
    setProbing(true);
    setProbeError(null);
    try {
      const result = await surfaceJson<ProviderProbeResult>(
        `/api/provider-instances/${encodeURIComponent(provider.native.id)}/probe`,
        { method: "POST" },
      );
      setProbeResult(result);
      await providerSettingsService.refresh("provider-probe");
    } catch (reason) {
      setProbeError(
        reason instanceof Error ? reason.message : "检查失败，请重试。",
      );
    } finally {
      setProbing(false);
    }
  };

  return (
    <details className="space-y-3 text-ui-base">
      <summary className="cursor-pointer select-none text-ui-base font-medium text-foreground-subtle hover:text-foreground">
        高级
      </summary>

      <div className="space-y-3 pt-2">
        {supportsProbe && provider.native ? (
          <div className="space-y-2 rounded-lg border border-border bg-surface/50 p-3">
            <div className="flex items-center justify-between gap-2">
              <span className="text-ui-base font-medium text-foreground">
                特性检测
              </span>
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={probing}
                onClick={() => void runProbe()}
              >
                {probing ? (
                  <Loader2Icon className="size-3.5 animate-spin" />
                ) : (
                  <ActivityIcon className="size-3.5" />
                )}
                检测
              </Button>
            </div>
            <div className="flex flex-wrap gap-1.5">
              {provider.native.protocol === "openai-compatible" ? (
                <>
                  <ProbeChip
                    label="流式用量"
                    value={activeProbe?.streamUsage}
                  />
                  <ProbeChip
                    label="工具严格校验"
                    value={activeProbe?.strictToolSchema}
                  />
                  <ProbeChip
                    label="Responses"
                    value={activeProbe?.responsesApi}
                  />
                </>
              ) : (
                <ProbeChip
                  label="提示词缓存"
                  value={activeProbe?.cacheControl}
                />
              )}
            </div>
            {probeError ? (
              <p role="alert" className="text-ui-caption text-destructive">
                {probeError}
              </p>
            ) : null}
          </div>
        ) : null}

        <div className="space-y-2">
          <div className="flex items-center justify-between gap-2">
            <label
              htmlFor={headersId}
              className="block text-ui-base font-medium text-foreground-subtle"
            >
              自定义请求头
            </label>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={toggleMode}
              className="h-7 px-2 text-foreground-subtle hover:text-foreground"
            >
              {kvMode ? "切换 JSON" : "切换表单"}
            </Button>
          </div>

          <div className="flex flex-wrap gap-1.5">
            {COMMON_HEADER_PRESETS.map((preset) => (
              <Button
                key={preset.id}
                type="button"
                variant="outline"
                size="sm"
                onClick={() => applyPreset(preset.headers)}
                className="h-7 px-2.5 font-normal text-foreground-subtle hover:text-foreground"
              >
                + {preset.label}
              </Button>
            ))}
          </div>

          {kvMode ? (
            <div className="space-y-2">
              {pairs.map((pair) => (
                <div key={pair.id} className="flex items-center gap-2">
                  <Input
                    value={pair.key}
                    placeholder="Header"
                    className="h-10 w-40 font-mono text-ui-base"
                    onChange={(event) =>
                      updatePairs(
                        pairs.map((item) =>
                          item.id === pair.id
                            ? { ...item, key: event.target.value }
                            : item,
                        ),
                      )
                    }
                  />
                  <Input
                    value={pair.value}
                    placeholder="Value"
                    className="h-10 min-w-0 flex-1 font-mono text-ui-base"
                    onChange={(event) =>
                      updatePairs(
                        pairs.map((item) =>
                          item.id === pair.id
                            ? { ...item, value: event.target.value }
                            : item,
                        ),
                      )
                    }
                  />
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-sm"
                    aria-label="删除请求头"
                    onClick={() =>
                      updatePairs(pairs.filter((item) => item.id !== pair.id))
                    }
                  >
                    <Trash2Icon className="size-3.5" />
                  </Button>
                </div>
              ))}
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => {
                  nextIdRef.current += 1;
                  setPairs((prev) => [
                    ...prev,
                    { id: nextIdRef.current, key: "", value: "" },
                  ]);
                }}
              >
                <PlusIcon className="size-3.5" />
                新增一行
              </Button>
            </div>
          ) : (
            <textarea
              id={headersId}
              value={headersText}
              placeholder="留空则不改"
              spellCheck={false}
              className="min-h-24 w-full rounded-lg border border-input-border bg-input px-3 py-2 font-mono text-ui-base outline-none focus:border-input-border-focused"
              onChange={(event) => onHeadersChange(event.target.value)}
            />
          )}

          {provider.native?.headerKeys.length ? (
            <p className="text-ui-caption text-foreground-subtle">
              已存：{provider.native.headerKeys.join(" · ")}
            </p>
          ) : null}
        </div>
      </div>
    </details>
  );
}

/** 折叠仅改变原连接表单的承载位置；保存、凭据与修订仍归原卡片。 */
export function ProviderConnectionPanel({
  provider,
  collapsed,
  baseUrlDraft,
  apiKeyDraft,
  apiFormatDraft,
  onCommit,
  onHeadersChange,
  children,
}: {
  provider: ProviderSettingsFormProvider;
  collapsed: boolean;
  baseUrlDraft?: string | undefined;
  apiKeyDraft?: string | undefined;
  apiFormatDraft?: ProviderApiType | undefined;
  onCommit(): Promise<void>;
  onHeadersChange(value: string): void;
  children: ReactNode;
}) {
  const { intl } = useZCodeIntl();
  const { providerSettingsService } = useServices();
  const [open, setOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const busy = useRef(false);
  const headersId = useId();
  const [headersText, setHeadersText] = useState("");
  const [draft, setDraft] = useState<EndpointDraft | null>(null);
  const [savingManaged, setSavingManaged] = useState(false);
  const [managedError, setManagedError] = useState<string | null>(null);

  const native = provider.native;
  const isChatNative = Boolean(
    native && isChatProviderProtocol(native.protocol),
  );
  const primaryChatApi =
    isChatNative && native
      ? apiFormatDraft
        ? providerApiTypeToChatApi(apiFormatDraft)
        : protocolToChatApi(native.protocol, native.compat?.chatApi)
      : undefined;

  const lastProviderIdRef = useRef(provider.providerId);
  useEffect(() => {
    if (lastProviderIdRef.current === provider.providerId) return;
    lastProviderIdRef.current = provider.providerId;
    setHeadersText("");
    setDraft(null);
    setManagedError(null);
  }, [provider.providerId]);

  const endpoints = draft ? draft.endpoints : (native?.compat?.endpoints ?? {});
  const mediaBaseUrl = draft
    ? draft.mediaBaseUrl
    : (native?.compat?.mediaBaseUrl ?? "");
  const mediaProtocol = draft
    ? draft.mediaProtocol
    : (native?.compat?.mediaProtocol ?? "");

  const parsedHeadersDraft = useMemo(() => {
    try {
      return { headers: parseHeadersDraft(headersText) };
    } catch (reason) {
      return {
        error: reason instanceof Error ? reason.message : "请检查请求头。",
      };
    }
  }, [headersText]);

  const effectiveDetectionProtocol = useMemo(() => {
    if (!native) return "openai-compatible" as const;
    if (!isChatProviderProtocol(native.protocol)) return native.protocol;
    if (!apiFormatDraft) return native.protocol;
    const api = providerApiTypeToChatApi(apiFormatDraft);
    if (api === "anthropic") return "anthropic" as const;
    if (api === "gemini") return "gemini" as const;
    return "openai-compatible" as const;
  }, [native, apiFormatDraft]);

  const updateDraft = (updater: (current: EndpointDraft) => EndpointDraft) => {
    if (!native) return;
    setManagedError(null);
    setDraft((prev) =>
      updater(
        prev ?? {
          baseRevision: native.configRevision,
          endpoints: native.compat?.endpoints ?? {},
          mediaBaseUrl: native.compat?.mediaBaseUrl ?? "",
          mediaProtocol: native.compat?.mediaProtocol ?? "",
        },
      ),
    );
  };

  /** 统一原生提交动作：固定首次编辑修订，复用 saveManagedProvider 并刷新视图。 */
  const commitManagedPatch = async (patch: {
    protocol?: ProviderProtocol;
    compat?: ProviderCompat;
    models?: ProviderInstanceModel[];
  }): Promise<boolean> => {
    if (!native || savingManaged) return false;
    const expectedRevision = draft?.baseRevision ?? native.configRevision;
    if (draft && native.configRevision !== draft.baseRevision) {
      setManagedError("配置已被其他操作更新，请重新打开后再保存。");
      return false;
    }

    setSavingManaged(true);
    setManagedError(null);
    try {
      const managedService = providerSettingsService as ModelManagementService;
      await managedService.saveManagedProvider({
        providerId: native.id,
        patch: { ...patch, expectedRevision },
      });
      setDraft(null);
      await providerSettingsService.refresh("provider-endpoints");
      return true;
    } catch (reason) {
      setManagedError(
        isRevisionConflict(reason)
          ? "配置已被其他操作更新，请重新打开后再保存。"
          : reason instanceof Error
            ? reason.message
            : "保存配置失败，请重试。",
      );
      return false;
    } finally {
      setSavingManaged(false);
    }
  };

  const handleSaveEndpoints = async () => {
    if (!native || !draft) return;
    const nextCompat = mergeProviderCompat(native.compat, {
      ...(isChatNative ? { endpoints: draft.endpoints } : {}),
      mediaBaseUrl: draft.mediaBaseUrl,
      mediaProtocol: draft.mediaProtocol,
    });
    await commitManagedPatch({ compat: nextCompat ?? {} });
  };

  const handleApplyDetectionResults = async (
    results: ProviderApiDetectionResponse["results"],
    options: { perModel: boolean },
  ) => {
    if (!native) return;
    const applied = applyDetectionResultsToDraft({
      results,
      primaryBaseUrl: baseUrlDraft ?? native.baseUrl,
      currentEndpoints: endpoints,
      currentProtocol: native.protocol,
      currentChatApi: native.compat?.chatApi,
      models: native.models,
      perModel: options.perModel,
    });
    if (applied.appliedCount === 0) return;

    const nextCompat = mergeProviderCompat(native.compat, {
      chatApi: applied.chatApi,
      endpoints: applied.endpoints,
      ...(draft
        ? {
            mediaBaseUrl: draft.mediaBaseUrl,
            mediaProtocol: draft.mediaProtocol,
          }
        : {}),
    });
    const ok = await commitManagedPatch({
      protocol: applied.protocol,
      compat: nextCompat ?? {},
      ...(options.perModel ? { models: applied.models } : {}),
    });
    if (!ok) {
      throw new Error("应用检测结果失败，请检查配置修订后重试。");
    }
  };

  const handleHeadersUpdate = (next: string) => {
    setError(null);
    setHeadersText(next);
    onHeadersChange(next);
  };

  const close = async () => {
    if (busy.current) return;
    busy.current = true;
    setSaving(true);
    setError(null);
    try {
      if (draft && native) {
        const nextCompat = mergeProviderCompat(native.compat, {
          ...(isChatNative ? { endpoints: draft.endpoints } : {}),
          mediaBaseUrl: draft.mediaBaseUrl,
          mediaProtocol: draft.mediaProtocol,
        });
        const ok = await commitManagedPatch({ compat: nextCompat ?? {} });
        if (!ok) return;
      }
      await onCommit();
      setOpen(false);
    } catch (reason) {
      setError(
        reason instanceof Error ? reason.message : "连接保存失败，请重试。",
      );
    } finally {
      busy.current = false;
      setSaving(false);
    }
  };

  const renderSupplementalSections = () => (
    <>
      {parsedHeadersDraft.error && !error ? (
        <p role="alert" className="text-ui-caption text-destructive">
          {parsedHeadersDraft.error}
        </p>
      ) : null}
      {isChatNative && native ? (
        <ProviderApiDetectionControls
          key={`detect-${native.id}`}
          instanceId={native.id}
          protocol={effectiveDetectionProtocol}
          baseUrl={baseUrlDraft ?? native.baseUrl}
          savedBaseUrl={
            native.baseUrl || defaultBaseUrlForProtocol(native.protocol)
          }
          apiKey={apiKeyDraft}
          headers={parsedHeadersDraft.headers}
          disabled={Boolean(parsedHeadersDraft.error)}
          endpoints={endpoints}
          models={native.models}
          applying={savingManaged}
          onApplyResults={handleApplyDetectionResults}
        />
      ) : null}

      {isChatNative || mediaBaseUrl || mediaProtocol ? (
        <ProviderEndpoints
          primaryChatApi={primaryChatApi}
          endpoints={endpoints}
          mediaBaseUrl={mediaBaseUrl}
          mediaProtocol={mediaProtocol}
          showChatEndpoints={isChatNative}
          showMediaOptions={
            isChatNative || Boolean(mediaBaseUrl || mediaProtocol)
          }
          dirty={draft !== null}
          saving={savingManaged}
          saveError={managedError}
          onEndpointsChange={(next) =>
            updateDraft((prev) => ({ ...prev, endpoints: next }))
          }
          onMediaBaseUrlChange={(value) =>
            updateDraft((prev) => ({ ...prev, mediaBaseUrl: value }))
          }
          onMediaProtocolChange={(value) =>
            updateDraft((prev) => ({ ...prev, mediaProtocol: value }))
          }
          onSave={handleSaveEndpoints}
        />
      ) : null}

      <AdvancedConfigBlock
        provider={provider}
        headersId={headersId}
        headersText={headersText}
        onHeadersChange={handleHeadersUpdate}
      />
    </>
  );

  if (!collapsed) {
    return (
      <div className="space-y-3">
        {children}
        {renderSupplementalSections()}
      </div>
    );
  }

  return (
    <>
      <div className="flex min-w-0 flex-wrap items-center gap-3 rounded-lg border border-border bg-surface px-3 py-2 text-ui-caption text-foreground-subtle">
        <span>
          {resolveProviderConnectionApiFormatDisplayLabel(
            intl,
            provider.native?.protocol ??
              provider.config.api?.type ??
              "openai-chat-completions",
          )}
        </span>
        <span
          className="min-w-0 flex-1 truncate font-mono"
          title={provider.native?.baseUrl}
        >
          {provider.native?.baseUrl ||
            provider.config.api?.baseUrl ||
            "默认地址"}
        </span>
        <span className="inline-flex items-center gap-1">
          <KeyRound className="size-3" />
          {provider.credentialConfigured ? "Key 已设置" : "未设置 Key"}
        </span>
        <Button
          variant="ghost"
          size="sm"
          onClick={() => {
            setError(null);
            setManagedError(null);
            setOpen(true);
          }}
        >
          <SlidersHorizontal />
          连接设置
        </Button>
      </div>
      <Dialog
        open={open}
        onOpenChange={(next) => {
          if (next) setOpen(true);
          else void close();
        }}
      >
        <DialogContent className="max-h-[88vh] w-[min(92vw,780px)] sm:max-w-[780px] p-6 overflow-y-auto">
          <DialogHeader>
            <DialogTitle>连接设置</DialogTitle>
            <DialogDescription className="sr-only">
              {provider.providerName}
            </DialogDescription>
          </DialogHeader>
          <fieldset
            disabled={saving}
            className="space-y-4 border-0 p-0 [&>div]:grid [&>div]:grid-cols-[minmax(0,1fr)_minmax(0,16rem)] [&>div]:items-center [&>div]:gap-4 [&>div>label]:mb-0 [&>div>input]:min-w-0 [&>div>div]:min-w-0"
          >
            {children}
          </fieldset>
          <div className="space-y-3">{renderSupplementalSections()}</div>
          {error ? (
            <p role="alert" className="text-ui-caption text-destructive">
              {error}
            </p>
          ) : null}
          <div className="flex justify-end">
            <Button disabled={saving} onClick={() => void close()}>
              {saving ? "保存中" : "完成"}
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}
