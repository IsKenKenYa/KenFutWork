import type { ProviderProbeResult } from "@kenfutwork/shared";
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
import {
  Activity,
  KeyRound,
  Loader2,
  Plus,
  SlidersHorizontal,
  X,
} from "lucide-react";
import type { ReactNode } from "react";
import { useId, useRef, useState } from "react";
import { COMMON_HEADER_PRESETS } from "./providerPasteParser";
import { surfaceJson } from "./surfaceApi";

interface HeaderPair {
  id: string;
  key: string;
  value: string;
}

let nextHeaderPairId = 1;
function createHeaderPair(key = "", value = ""): HeaderPair {
  return { id: `hdr-${nextHeaderPairId++}`, key, value };
}

function pairsToJson(pairs: readonly HeaderPair[]): string {
  const entries = pairs
    .map((item) => [item.key.trim(), item.value] as const)
    .filter(([key]) => key.length > 0);
  if (entries.length === 0) return "";
  return JSON.stringify(Object.fromEntries(entries), null, 2);
}

function parseJsonToPairs(raw: string): HeaderPair[] | null {
  const trimmed = raw.trim();
  if (!trimmed) return [];
  try {
    const parsed = JSON.parse(trimmed) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return null;
    }
    return Object.entries(parsed as Record<string, unknown>).map(
      ([key, value]) =>
        createHeaderPair(
          key,
          typeof value === "string" ? value : String(value ?? ""),
        ),
    );
  } catch {
    return null;
  }
}

function ProbeBadge({
  label,
  value,
}: {
  label: string;
  value: boolean | undefined;
}) {
  if (value === undefined) return null;
  return (
    <span
      className={`inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-ui-xs ${
        value
          ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-600 dark:text-emerald-400"
          : "border-destructive/30 bg-destructive/10 text-destructive"
      }`}
    >
      <span>{label}</span>
      <span>{value ? "支持" : "不支持"}</span>
    </span>
  );
}

/** 折叠仅改变原连接表单的承载位置；保存、凭据与修订仍归原卡片。 */
export function ProviderConnectionPanel({
  provider,
  collapsed,
  onCommit,
  onHeadersChange,
  children,
}: {
  provider: ProviderSettingsFormProvider;
  collapsed: boolean;
  onCommit(): Promise<void>;
  onHeadersChange(value: string): void;
  children: ReactNode;
}) {
  const { intl } = useZCodeIntl();
  const { providerSettingsService } = useServices();
  const [open, setOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [probing, setProbing] = useState(false);
  const [probeError, setProbeError] = useState<string | null>(null);
  const [latestProbe, setLatestProbe] = useState<ProviderProbeResult | null>(
    null,
  );
  const busy = useRef(false);
  const headersId = useId();
  const [headerMode, setHeaderMode] = useState<"rows" | "json">("json");
  const [headerPairs, setHeaderPairs] = useState<HeaderPair[]>([]);
  const [headersText, setHeadersText] = useState("");

  const probe = latestProbe ?? provider.native?.probe;
  const supportsProbe =
    provider.native?.protocol === "openai-compatible" ||
    provider.native?.protocol === "anthropic";

  const syncPairs = (nextPairs: HeaderPair[]) => {
    setHeaderPairs(nextPairs);
    const serialized = pairsToJson(nextPairs);
    setHeadersText(serialized);
    onHeadersChange(serialized);
  };

  const applyPreset = (presetHeaders: Record<string, string>) => {
    const basePairs =
      headerMode === "json"
        ? (parseJsonToPairs(headersText) ?? [])
        : headerPairs;
    const existing = new Map(
      basePairs
        .filter((pair) => pair.key.trim().length > 0)
        .map((pair) => [pair.key.trim().toLowerCase(), pair]),
    );
    const next = [...basePairs.filter((pair) => pair.key.trim().length > 0)];
    for (const [key, value] of Object.entries(presetHeaders)) {
      if (!existing.has(key.toLowerCase())) {
        next.push(createHeaderPair(key, value));
      }
    }
    syncPairs(next);
  };

  const runProbe = async () => {
    if (probing || !supportsProbe) return;
    setProbing(true);
    setProbeError(null);
    try {
      const result = await surfaceJson<ProviderProbeResult>(
        `/api/provider-instances/${encodeURIComponent(provider.providerId)}/probe`,
        { method: "POST" },
      );
      setLatestProbe(result);
      await providerSettingsService.refresh("probe").catch(() => undefined);
    } catch (reason) {
      setProbeError(
        reason instanceof Error ? reason.message : "能力探测失败，请检查连接。",
      );
    } finally {
      setProbing(false);
    }
  };

  const close = async () => {
    if (busy.current) return;
    busy.current = true;
    setSaving(true);
    setError(null);
    try {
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

  const probeBadges = probe ? (
    <div className="flex flex-wrap items-center gap-1.5">
      <ProbeBadge label="流式 Usage" value={probe.streamUsage} />
      <ProbeBadge label="Strict Tools" value={probe.strictToolSchema} />
      <ProbeBadge label="Responses API" value={probe.responsesApi} />
      <ProbeBadge label="Cache Control" value={probe.cacheControl} />
    </div>
  ) : null;

  if (!collapsed) return <>{children}</>;
  return (
    <>
      <div className="space-y-2 rounded-lg border border-border bg-surface px-3 py-2 text-ui-sm text-foreground-subtle">
        <div className="flex min-w-0 flex-wrap items-center gap-3">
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
          {supportsProbe ? (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={probing || !provider.credentialConfigured}
              onClick={() => void runProbe()}
            >
              {probing ? (
                <Loader2 className="size-3.5 animate-spin" />
              ) : (
                <Activity className="size-3.5" />
              )}
              {probing ? "探测中" : "能力探测"}
            </Button>
          ) : null}
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => {
              setError(null);
              setOpen(true);
            }}
          >
            <SlidersHorizontal />
            连接设置
          </Button>
        </div>
        {probeBadges}
        {probeError ? (
          <div role="alert" className="text-ui-xs text-destructive">
            {probeError}
          </div>
        ) : null}
      </div>
      <Dialog
        open={open}
        onOpenChange={(next) => {
          if (next) setOpen(true);
          else void close();
        }}
      >
        <DialogContent className="max-h-[calc(100vh-2rem)] overflow-y-auto sm:max-w-2xl">
          <DialogHeader>
            <DialogTitle>连接设置</DialogTitle>
            <DialogDescription className="sr-only">
              {provider.providerName}
            </DialogDescription>
          </DialogHeader>
          <fieldset
            disabled={saving}
            className="space-y-4 border-0 p-0 [&>div]:grid [&>div]:grid-cols-[minmax(0,1fr)_minmax(0,18rem)] [&>div]:items-start [&>div]:gap-4 [&>div>label]:mb-0 [&>div>label]:pt-2 [&>div>input]:min-w-0 [&>div>div]:min-w-0"
          >
            {children}
            <details className="space-y-3 text-ui-base">
              <summary className="cursor-pointer text-foreground-subtle">
                高级配置
              </summary>
              <div className="flex flex-wrap items-center justify-between gap-2 pt-2">
                <div className="flex flex-wrap items-center gap-1.5">
                  {COMMON_HEADER_PRESETS.map((preset) => (
                    <Button
                      key={preset.id}
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() => applyPreset(preset.headers)}
                    >
                      {preset.label}
                    </Button>
                  ))}
                </div>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={() => {
                    if (headerMode === "rows") {
                      setHeaderMode("json");
                    } else {
                      const parsed = parseJsonToPairs(headersText);
                      if (parsed) {
                        setHeaderPairs(parsed);
                        setHeaderMode("rows");
                      } else {
                        setError("请求头 JSON 格式无效，请检查后切换。");
                      }
                    }
                  }}
                >
                  {headerMode === "rows" ? "切换 JSON" : "切换表单"}
                </Button>
              </div>
              {headerMode === "rows" ? (
                <div className="space-y-2">
                  {headerPairs.map((pair, index) => (
                    <div
                      key={pair.id}
                      className="grid grid-cols-[minmax(0,1fr)_minmax(0,1.2fr)_auto] items-center gap-2"
                    >
                      <Input
                        value={pair.key}
                        placeholder="Header 名称"
                        className="font-mono text-ui-sm"
                        onChange={(event) => {
                          const next = headerPairs.map((item, idx) =>
                            idx === index
                              ? { ...item, key: event.target.value }
                              : item,
                          );
                          syncPairs(next);
                        }}
                      />
                      <Input
                        value={pair.value}
                        placeholder="支持 {{sessionId}}"
                        className="font-mono text-ui-sm"
                        onChange={(event) => {
                          const next = headerPairs.map((item, idx) =>
                            idx === index
                              ? { ...item, value: event.target.value }
                              : item,
                          );
                          syncPairs(next);
                        }}
                      />
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon-sm"
                        aria-label="删除请求头"
                        onClick={() =>
                          syncPairs(
                            headerPairs.filter((_, idx) => idx !== index),
                          )
                        }
                      >
                        <X className="size-3.5" />
                      </Button>
                    </div>
                  ))}
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() =>
                      syncPairs([...headerPairs, createHeaderPair()])
                    }
                  >
                    <Plus className="size-3.5" />
                    添加请求头
                  </Button>
                </div>
              ) : (
                <>
                  <label
                    htmlFor={headersId}
                    className="block text-ui-base text-foreground-subtle"
                  >
                    自定义请求头
                  </label>
                  <textarea
                    id={headersId}
                    value={headersText}
                    placeholder="留空则不改"
                    spellCheck={false}
                    className="min-h-24 w-full rounded-lg border border-input-border bg-input px-3 py-2 font-mono text-ui-base outline-none focus:border-input-border-focused"
                    onChange={(event) => {
                      setHeadersText(event.target.value);
                      onHeadersChange(event.target.value);
                    }}
                  />
                </>
              )}
              {provider.native?.headerKeys.length ? (
                <p className="text-ui-sm text-foreground-subtle">
                  已存：{provider.native.headerKeys.join(" · ")}
                </p>
              ) : null}
            </details>
          </fieldset>
          {error ? (
            <p role="alert" className="text-ui-sm text-destructive">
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
