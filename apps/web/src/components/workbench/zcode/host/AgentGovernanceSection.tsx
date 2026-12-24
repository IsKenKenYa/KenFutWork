import {
  AGENT_GOVERNANCE_FIELDS,
  AGENT_GOVERNANCE_LIMITS,
  type AgentGovernanceInputs,
  type AgentGovernanceNumericKey,
  governanceInputValues,
  harnessProviderListResponseSchema,
  harnessStorageMetricsResponseSchema,
  type InstanceSettings,
  instanceSettingsSchema,
  parseAgentGovernanceInputs,
  type RegisteredHarnessProviderSummary,
  selectAgentGovernanceSettings,
  validateAgentGovernanceInputs,
} from "@kenfutwork/shared";
import { Button } from "@zui/components/ui/button.js";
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
  SettingsGroupCard,
  SettingsSubheading,
} from "@zui/settings/SettingsPageParts.js";
import { useCallback, useEffect, useMemo, useState } from "react";
import { surfaceFetch } from "./surfaceApi";

type StorageMetrics = ReturnType<
  typeof harnessStorageMetricsResponseSchema.parse
>;

const BUILT_IN_HARNESS: RegisteredHarnessProviderSummary = {
  id: "first-party",
  displayName: "内置",
  capabilities: {
    context: "host",
    compaction: true,
    branch: true,
    subagents: true,
    nativeTools: false,
  },
};

const FIELD_BY_KEY = new Map<
  AgentGovernanceNumericKey,
  (typeof AGENT_GOVERNANCE_FIELDS)[number]
>(AGENT_GOVERNANCE_FIELDS.map((field) => [field.key, field]));

/** 运行参数分组：按「执行与重试」「上下文与清理」收成两张设置卡片，保持全量字段完整可见。 */
const EXECUTION_FIELD_KEYS: readonly AgentGovernanceNumericKey[] = [
  "subagentMaxDepth",
  "subagentMaxConcurrency",
  "subagentMaxContinuations",
  "agentMaxTurns",
  "executeTimeoutMs",
  "agentStreamIdleTimeoutMs",
  "llmRequestMaxRetries",
  "oscillationWarnThreshold",
  "oscillationStopThreshold",
];

const STORAGE_AND_COMPACTION_FIELD_KEYS: readonly AgentGovernanceNumericKey[] =
  [
    "compactKeepMessages",
    "compactFallbackKeepMessages",
    "canvasExportMaxBytes",
    "harnessContentOffloadBytes",
    "harnessSessionWarnBytes",
    "harnessOrphanGraceMs",
    "harnessGcBatchSize",
    "harnessGcIntervalMs",
    "taskAutoArchiveScanIntervalMs",
  ];

const GROUPED_KEY_SET = new Set<AgentGovernanceNumericKey>([
  ...EXECUTION_FIELD_KEYS,
  ...STORAGE_AND_COMPACTION_FIELD_KEYS,
]);

/** 若未来 shared 新增数值字段，自动归入末尾卡片，避免漏渲染。 */
const EXTRA_FIELD_KEYS: readonly AgentGovernanceNumericKey[] =
  AGENT_GOVERNANCE_FIELDS.map((field) => field.key).filter(
    (key) => !GROUPED_KEY_SET.has(key),
  );

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024)
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

/**
 * 线上设置页「运行参数」宿主分区：
 * 统一采用 SettingsSubheading + SettingsGroupCard + Radix Select/Input/Switch 卡片风格，
 * 直接对接 `GET/PATCH /api/instance/settings`、`GET /api/instance/harness-providers`
 * 与 `GET /api/instance/harness-storage-metrics`。
 */
export function HostAgentGovernanceSection() {
  const [settings, setSettings] = useState<InstanceSettings | null>(null);
  const [inputs, setInputs] = useState<AgentGovernanceInputs>(
    () =>
      Object.fromEntries(
        AGENT_GOVERNANCE_FIELDS.map(({ key }) => [key, ""]),
      ) as AgentGovernanceInputs,
  );
  const [infiniteRetry, setInfiniteRetry] = useState(false);
  const [captureFullState, setCaptureFullState] = useState(false);
  const [harnessId, setHarnessId] = useState("first-party");
  const [driverPreferences, setDriverPreferences] = useState<
    InstanceSettings["cliDriverPreferences"]
  >({});
  const [harnessProviders, setHarnessProviders] = useState<
    RegisteredHarnessProviderSummary[]
  >([BUILT_IN_HARNESS]);
  const [metrics, setMetrics] = useState<StorageMetrics | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);

  const loadAll = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [settingsRes, metricsRes, providersRes] = await Promise.all([
        surfaceFetch("/api/instance/settings"),
        surfaceFetch("/api/instance/harness-storage-metrics").catch(() => null),
        surfaceFetch("/api/instance/harness-providers").catch(() => null),
      ]);
      if (!settingsRes.ok) {
        setError("加载运行参数失败");
        return;
      }
      const body = (await settingsRes.json()) as { settings?: unknown };
      const parsed = instanceSettingsSchema.safeParse(body.settings);
      if (!parsed.success) {
        setError("运行参数格式异常");
        return;
      }
      const selected = selectAgentGovernanceSettings(parsed.data);
      setSettings(parsed.data);
      setInputs(governanceInputValues(selected));
      setInfiniteRetry(selected.llmInfiniteRetry);
      setCaptureFullState(selected.harnessCaptureFullState);
      setHarnessId(parsed.data.defaultHarnessId);
      setDriverPreferences(parsed.data.cliDriverPreferences ?? {});
      if (providersRes?.ok) {
        const parsedProviders = harnessProviderListResponseSchema.safeParse(
          await providersRes.json(),
        );
        if (parsedProviders.success && parsedProviders.data.providers.length)
          setHarnessProviders(parsedProviders.data.providers);
      }
      if (metricsRes?.ok) {
        const parsedMetrics = harnessStorageMetricsResponseSchema.safeParse(
          await metricsRes.json(),
        );
        if (parsedMetrics.success) setMetrics(parsedMetrics.data);
      }
    } catch {
      setError("加载运行参数失败");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const validationError = useMemo(
    () => (settings ? validateAgentGovernanceInputs(inputs) : null),
    [inputs, settings],
  );

  const pgBytes = useMemo(
    () =>
      metrics?.pgRelations.reduce((sum, item) => sum + item.physicalBytes, 0) ??
      0,
    [metrics],
  );

  const handleSave = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!settings || validationError || saving) return;
    const patch = parseAgentGovernanceInputs(
      inputs,
      infiniteRetry,
      captureFullState,
    );
    if (!patch) return;
    setSaving(true);
    setFeedback(null);
    setError(null);
    try {
      const response = await surfaceFetch("/api/instance/settings", {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          ...patch,
          defaultHarnessId: harnessId,
          cliDriverPreferences: driverPreferences,
        }),
      });
      if (!response.ok) {
        setError("保存失败");
        return;
      }
      const body = (await response.json()) as { settings?: unknown };
      const parsed = instanceSettingsSchema.safeParse(body.settings);
      if (parsed.success) {
        setSettings(parsed.data);
        setHarnessId(parsed.data.defaultHarnessId);
        setDriverPreferences(parsed.data.cliDriverPreferences ?? {});
      }
      setFeedback("已保存");
    } catch {
      setError("保存失败");
    } finally {
      setSaving(false);
    }
  };

  if (loading) {
    return (
      <div className="space-y-2 py-4 text-ui-base text-foreground-subtle">
        读取中…
      </div>
    );
  }

  if (error && !settings) {
    return (
      <div className="space-y-3 py-4">
        <div className="text-ui-base text-destructive">{error}</div>
        <Button type="button" variant="outline" onClick={() => void loadAll()}>
          重新加载
        </Button>
      </div>
    );
  }

  const renderNumericRow = (key: AgentGovernanceNumericKey) => {
    const field = FIELD_BY_KEY.get(key);
    if (!field) return null;
    const { min, max } = AGENT_GOVERNANCE_LIMITS[field.key];
    return (
      <div
        key={field.key}
        className="flex items-center justify-between gap-4 border-t border-border px-4 py-3 first:border-t-0"
      >
        <label
          htmlFor={`zcode-gov-${field.key}`}
          className="min-w-0 text-ui-base font-medium text-foreground"
        >
          {field.label}
        </label>
        <Input
          id={`zcode-gov-${field.key}`}
          type="number"
          min={min}
          max={max}
          value={inputs[field.key]}
          disabled={saving}
          onChange={(e) =>
            setInputs((prev) => ({
              ...prev,
              [field.key]: e.target.value,
            }))
          }
          className="h-8 w-44 shrink-0 bg-input text-right tabular-nums"
        />
      </div>
    );
  };

  const hasRegisteredHarness = harnessProviders.some(
    (provider) => provider.id === harnessId,
  );

  return (
    <form className="space-y-5" onSubmit={(e) => void handleSave(e)}>
      <section className="space-y-3">
        <SettingsSubheading>存储与引擎</SettingsSubheading>
        <SettingsGroupCard>
          {metrics ? (
            <div className="flex items-center justify-between gap-4 border-t border-border px-4 py-3 first:border-t-0">
              <span className="min-w-0 text-ui-base font-medium text-foreground">
                会话存储容量
              </span>
              <div className="flex shrink-0 flex-nowrap items-center justify-end gap-3">
                <span className="truncate text-ui-base text-foreground-subtle tabular-nums">
                  {`${formatBytes(metrics.instance.objectBytes + pgBytes)} · ${metrics.instance.objectCount} 个文件`}
                </span>
                <Button
                  type="button"
                  variant="outline"
                  size="lg"
                  onClick={() => void loadAll()}
                  className="shrink-0 bg-input"
                >
                  刷新
                </Button>
              </div>
            </div>
          ) : null}
          <div className="flex items-center justify-between gap-4 border-t border-border px-4 py-3 first:border-t-0">
            <span className="min-w-0 text-ui-base font-medium text-foreground">
              执行引擎
            </span>
            <Select
              value={harnessId}
              disabled={saving}
              onValueChange={(next) => {
                if (next) setHarnessId(next);
              }}
            >
              <SelectTrigger
                size="lg"
                aria-label="执行引擎"
                className="w-44 shrink-0 justify-between"
              >
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {harnessProviders.map((provider) => (
                  <SelectItem key={provider.id} value={provider.id}>
                    {provider.displayName}
                  </SelectItem>
                ))}
                {!hasRegisteredHarness ? (
                  <SelectItem value={harnessId} disabled>
                    {`${harnessId}（未注册）`}
                  </SelectItem>
                ) : null}
              </SelectContent>
            </Select>
          </div>
        </SettingsGroupCard>
      </section>

      {harnessProviders.some((p) => p.authModes && p.authModes.length > 1) ? (
        <section className="space-y-3">
          <SettingsSubheading>智能体团队认证</SettingsSubheading>
          <SettingsGroupCard>
            {harnessProviders
              .filter((p) => p.authModes && p.authModes.length > 1)
              .map((provider) => {
                const key = provider.providerId ?? provider.id;
                const current = driverPreferences[key]?.authMode ?? "native";
                return (
                  <div
                    key={provider.id}
                    className="flex items-center justify-between gap-4 border-t border-border px-4 py-3 first:border-t-0"
                  >
                    <span className="min-w-0 truncate text-ui-base font-medium text-foreground">
                      {provider.displayName}
                    </span>
                    <Select
                      value={current}
                      disabled={saving}
                      onValueChange={(next) => {
                        if (next !== "native" && next !== "host-provider")
                          return;
                        setDriverPreferences((prev) => ({
                          ...prev,
                          [key]: { ...prev[key], authMode: next },
                        }));
                      }}
                    >
                      <SelectTrigger
                        size="lg"
                        aria-label={`${provider.displayName} 认证模式`}
                        className="w-44 shrink-0 justify-between"
                      >
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="native">自带配置</SelectItem>
                        <SelectItem value="host-provider">
                          KenFutWork 模型
                        </SelectItem>
                      </SelectContent>
                    </Select>
                  </div>
                );
              })}
          </SettingsGroupCard>
        </section>
      ) : null}

      <section className="space-y-3">
        <SettingsSubheading>执行与重试</SettingsSubheading>
        <SettingsGroupCard>
          {EXECUTION_FIELD_KEYS.map(renderNumericRow)}
          <div className="flex items-center justify-between gap-4 border-t border-border px-4 py-3 first:border-t-0">
            <span className="min-w-0 text-ui-base font-medium text-foreground">
              模型请求无限重试
            </span>
            <Switch
              aria-label="模型请求无限重试"
              checked={infiniteRetry}
              disabled={saving}
              onCheckedChange={setInfiniteRetry}
            />
          </div>
          <div className="flex items-center justify-between gap-4 border-t border-border px-4 py-3 first:border-t-0">
            <span className="min-w-0 text-ui-base font-medium text-foreground">
              保存完整调试轨迹
            </span>
            <Switch
              aria-label="保存完整调试轨迹"
              checked={captureFullState}
              disabled={saving}
              onCheckedChange={setCaptureFullState}
            />
          </div>
        </SettingsGroupCard>
      </section>

      <section className="space-y-3">
        <SettingsSubheading>上下文与清理</SettingsSubheading>
        <SettingsGroupCard>
          {[...STORAGE_AND_COMPACTION_FIELD_KEYS, ...EXTRA_FIELD_KEYS].map(
            renderNumericRow,
          )}
        </SettingsGroupCard>
      </section>

      <div className="flex items-center justify-between gap-4 pt-1">
        <div className="min-w-0 flex-1 text-ui-sm">
          {validationError ? (
            <span role="alert" className="text-destructive">
              {validationError}
            </span>
          ) : error ? (
            <span role="alert" className="text-destructive">
              {error}
            </span>
          ) : feedback ? (
            <span role="status" className="text-emerald-600">
              {feedback}
            </span>
          ) : null}
        </div>
        <Button
          type="submit"
          size="lg"
          disabled={saving || Boolean(validationError)}
          className="w-24 shrink-0"
        >
          {saving ? "保存中…" : "保存"}
        </Button>
      </div>
    </form>
  );
}
