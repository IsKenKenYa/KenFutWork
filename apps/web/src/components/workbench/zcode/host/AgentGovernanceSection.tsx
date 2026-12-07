import {
  AGENT_GOVERNANCE_FIELDS,
  AGENT_GOVERNANCE_LIMITS,
  type AgentGovernanceInputs,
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
import { useCallback, useEffect, useMemo, useState } from "react";
import { surfaceFetch } from "./surfaceApi.js";

type StorageMetrics = ReturnType<
  typeof harnessStorageMetricsResponseSchema.parse
>;

const BUILT_IN_HARNESS: RegisteredHarnessProviderSummary = {
  id: "first-party",
  displayName: "内置引擎",
  capabilities: {
    context: "host",
    compaction: true,
    branch: true,
    subagents: true,
    nativeTools: false,
  },
};

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024)
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

/**
 * 线上设置页「运行治理」宿主分区：
 * 直接对接 `GET/PATCH /api/instance/settings` 与 `GET /api/instance/harness-storage-metrics`。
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
        setError("加载治理设置失败");
        return;
      }
      const body = (await settingsRes.json()) as { settings?: unknown };
      const parsed = instanceSettingsSchema.safeParse(body.settings);
      if (!parsed.success) {
        setError("治理设置格式异常");
        return;
      }
      const selected = selectAgentGovernanceSettings(parsed.data);
      setSettings(parsed.data);
      setInputs(governanceInputValues(selected));
      setInfiniteRetry(selected.llmInfiniteRetry);
      setCaptureFullState(selected.harnessCaptureFullState);
      setHarnessId(parsed.data.defaultHarnessId);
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
      setError("加载治理设置失败");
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
        body: JSON.stringify({ ...patch, defaultHarnessId: harnessId }),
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
      }
      setFeedback("已保存");
    } catch {
      setError("保存失败");
    } finally {
      setSaving(false);
    }
  };

  if (loading) {
    return <div className="py-6 text-sm text-muted-foreground">正在加载…</div>;
  }

  if (error && !settings) {
    return (
      <div className="space-y-3 py-4">
        <div className="text-sm text-destructive">{error}</div>
        <Button type="button" variant="outline" onClick={() => void loadAll()}>
          重新加载
        </Button>
      </div>
    );
  }

  return (
    <form className="space-y-4" onSubmit={(e) => void handleSave(e)}>
      {metrics ? (
        <div className="flex items-center justify-between rounded-lg border border-border/60 px-3 py-2.5">
          <span className="text-sm font-medium text-foreground">
            会话存储容量
          </span>
          <div className="flex items-center gap-3 text-xs text-muted-foreground">
            <span>
              {`${formatBytes(metrics.instance.objectBytes + pgBytes)} · ${metrics.instance.objectCount} 对象`}
            </span>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => void loadAll()}
            >
              刷新
            </Button>
          </div>
        </div>
      ) : null}

      <div className="space-y-2.5">
        <div className="flex items-center justify-between gap-4">
          <label
            htmlFor="zcode-gov-default-harness"
            className="text-sm text-foreground"
          >
            Harness 驱动
          </label>
          <select
            id="zcode-gov-default-harness"
            value={harnessId}
            disabled={saving}
            onChange={(e) => setHarnessId(e.target.value)}
            className="h-8 w-44 rounded-md border border-border bg-background px-2.5 text-sm text-foreground"
          >
            {harnessProviders.map((provider) => (
              <option key={provider.id} value={provider.id}>
                {provider.displayName}
              </option>
            ))}
            {!harnessProviders.some((provider) => provider.id === harnessId) ? (
              <option value={harnessId} disabled>
                {`${harnessId}（未注册）`}
              </option>
            ) : null}
          </select>
        </div>

        {AGENT_GOVERNANCE_FIELDS.map((field) => {
          const { min, max } = AGENT_GOVERNANCE_LIMITS[field.key];
          return (
            <div
              key={field.key}
              className="flex items-center justify-between gap-4"
            >
              <label
                htmlFor={`zcode-gov-${field.key}`}
                className="text-sm text-foreground"
              >
                {field.label}
              </label>
              <input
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
                className="h-8 w-44 rounded-md border border-border bg-background px-2.5 text-sm text-foreground"
              />
            </div>
          );
        })}

        <div className="flex items-center justify-between gap-4 pt-1">
          <label
            htmlFor="zcode-gov-infinite-retry"
            className="text-sm text-foreground"
          >
            模型请求无限重试
          </label>
          <input
            id="zcode-gov-infinite-retry"
            type="checkbox"
            role="switch"
            aria-checked={infiniteRetry}
            checked={infiniteRetry}
            disabled={saving}
            onChange={(e) => setInfiniteRetry(e.target.checked)}
          />
        </div>

        <div className="flex items-center justify-between gap-4">
          <label
            htmlFor="zcode-gov-capture-full-state"
            className="text-sm text-foreground"
          >
            保存完整调用状态
          </label>
          <input
            id="zcode-gov-capture-full-state"
            type="checkbox"
            role="switch"
            aria-checked={captureFullState}
            checked={captureFullState}
            disabled={saving}
            onChange={(e) => setCaptureFullState(e.target.checked)}
          />
        </div>
      </div>

      {validationError ? (
        <div className="text-xs text-destructive">{validationError}</div>
      ) : null}
      {error ? <div className="text-xs text-destructive">{error}</div> : null}
      {feedback ? (
        <div className="text-xs text-emerald-600">{feedback}</div>
      ) : null}

      <div className="flex justify-end pt-2">
        <Button type="submit" disabled={saving || Boolean(validationError)}>
          保存
        </Button>
      </div>
    </form>
  );
}
