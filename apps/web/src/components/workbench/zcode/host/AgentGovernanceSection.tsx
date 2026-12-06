import {
  AGENT_GOVERNANCE_LIMITS,
  harnessStorageMetricsResponseSchema,
  type InstanceSettings,
  instanceSettingsSchema,
  isValidOscillationThresholds,
} from "@kenfutwork/shared";
import { Button } from "@zui/components/ui/button.js";
import { useCallback, useEffect, useMemo, useState } from "react";
import { surfaceFetch } from "./surfaceApi.js";

type GovernanceNumericKey =
  | "subagentMaxDepth"
  | "subagentMaxConcurrency"
  | "llmRequestMaxRetries"
  | "executeTimeoutMs"
  | "agentStreamIdleTimeoutMs"
  | "subagentMaxContinuations"
  | "compactKeepMessages"
  | "compactFallbackKeepMessages"
  | "canvasExportMaxBytes"
  | "harnessContentOffloadBytes"
  | "harnessSessionWarnBytes"
  | "harnessOrphanGraceMs"
  | "harnessGcBatchSize"
  | "harnessGcIntervalMs"
  | "oscillationWarnThreshold"
  | "oscillationStopThreshold"
  | "agentMaxTurns"
  | "taskAutoArchiveScanIntervalMs";

const GOVERNANCE_FIELDS: readonly {
  key: GovernanceNumericKey;
  label: string;
}[] = [
  { key: "subagentMaxDepth", label: "子代理派生深度" },
  { key: "subagentMaxConcurrency", label: "后台任务并发上限" },
  { key: "llmRequestMaxRetries", label: "模型请求重试次数" },
  { key: "executeTimeoutMs", label: "命令超时（毫秒）" },
  { key: "agentStreamIdleTimeoutMs", label: "模型流无输出超时（毫秒）" },
  { key: "subagentMaxContinuations", label: "后台任务等待轮数上限" },
  { key: "compactKeepMessages", label: "压缩保留目标（窗口已知）" },
  { key: "compactFallbackKeepMessages", label: "压缩保留目标（窗口未知）" },
  { key: "canvasExportMaxBytes", label: "画布导出上限（字节）" },
  { key: "harnessContentOffloadBytes", label: "大内容外置阈值（字节）" },
  { key: "harnessSessionWarnBytes", label: "会话容量告警（字节）" },
  { key: "harnessOrphanGraceMs", label: "孤儿保留时间（毫秒）" },
  { key: "harnessGcBatchSize", label: "单批回收上限" },
  { key: "harnessGcIntervalMs", label: "回收扫描间隔（毫秒）" },
  { key: "oscillationWarnThreshold", label: "重复震荡提示次数" },
  { key: "oscillationStopThreshold", label: "重复震荡停止次数" },
  { key: "agentMaxTurns", label: "单次运行轮次上限" },
  { key: "taskAutoArchiveScanIntervalMs", label: "自动归档扫描间隔（毫秒）" },
];

type StorageMetrics = ReturnType<
  typeof harnessStorageMetricsResponseSchema.parse
>;

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024)
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

function validNumber(key: GovernanceNumericKey, value: number): boolean {
  const { min, max } = AGENT_GOVERNANCE_LIMITS[key];
  return Number.isInteger(value) && value >= min && value <= max;
}

/**
 * 线上设置页「运行治理」宿主分区：
 * 直接对接 `GET/PATCH /api/instance/settings` 与 `GET /api/instance/harness-storage-metrics`。
 */
export function HostAgentGovernanceSection() {
  const [settings, setSettings] = useState<InstanceSettings | null>(null);
  const [inputs, setInputs] = useState<Record<GovernanceNumericKey, string>>(
    () =>
      Object.fromEntries(
        GOVERNANCE_FIELDS.map(({ key }) => [key, ""]),
      ) as Record<GovernanceNumericKey, string>,
  );
  const [infiniteRetry, setInfiniteRetry] = useState(false);
  const [captureFullState, setCaptureFullState] = useState(false);
  const [metrics, setMetrics] = useState<StorageMetrics | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);

  const loadAll = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [settingsRes, metricsRes] = await Promise.all([
        surfaceFetch("/api/instance/settings"),
        surfaceFetch("/api/instance/harness-storage-metrics").catch(() => null),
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
      setSettings(parsed.data);
      setInputs(
        Object.fromEntries(
          GOVERNANCE_FIELDS.map(({ key }) => [key, String(parsed.data[key])]),
        ) as Record<GovernanceNumericKey, string>,
      );
      setInfiniteRetry(parsed.data.llmInfiniteRetry);
      setCaptureFullState(parsed.data.harnessCaptureFullState);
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

  const validationError = useMemo(() => {
    if (!settings) return null;
    for (const field of GOVERNANCE_FIELDS) {
      const num = inputs[field.key].trim()
        ? Number(inputs[field.key])
        : Number.NaN;
      if (!validNumber(field.key, num)) {
        const { min, max } = AGENT_GOVERNANCE_LIMITS[field.key];
        return `${field.label}需为 ${min}–${max} 整数`;
      }
    }
    if (
      !isValidOscillationThresholds(
        Number(inputs.oscillationWarnThreshold),
        Number(inputs.oscillationStopThreshold),
      )
    ) {
      return "重复震荡提示次数须小于停止次数";
    }
    return null;
  }, [inputs, settings]);

  const pgBytes = useMemo(
    () =>
      metrics?.pgRelations.reduce((sum, item) => sum + item.physicalBytes, 0) ??
      0,
    [metrics],
  );

  const handleSave = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!settings || validationError || saving) return;
    setSaving(true);
    setFeedback(null);
    setError(null);
    try {
      const patch = {
        ...Object.fromEntries(
          GOVERNANCE_FIELDS.map(({ key }) => [key, Number(inputs[key])]),
        ),
        llmInfiniteRetry: infiniteRetry,
        harnessCaptureFullState: captureFullState,
      };
      const response = await surfaceFetch("/api/instance/settings", {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(patch),
      });
      if (!response.ok) {
        setError("保存失败");
        return;
      }
      const body = (await response.json()) as { settings?: unknown };
      const parsed = instanceSettingsSchema.safeParse(body.settings);
      if (parsed.success) {
        setSettings(parsed.data);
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
        {GOVERNANCE_FIELDS.map((field) => {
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
            记录完整调用状态
          </label>
          <input
            id="zcode-gov-capture-full-state"
            type="checkbox"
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
          保存设置
        </Button>
      </div>
    </form>
  );
}
