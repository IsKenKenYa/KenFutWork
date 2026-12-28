import {
  AGENT_GOVERNANCE_DEFAULTS,
  AGENT_GOVERNANCE_FIELDS,
  AGENT_GOVERNANCE_LIMITS,
  AGENT_GOVERNANCE_PRESETS,
  AGENT_SETTINGS_TUNING_POLICIES,
  AGENT_SETTINGS_TUNING_POLICY_DEFAULT,
  type AgentGovernanceInputs,
  type AgentGovernanceNumericKey,
  type AgentGovernancePresetId,
  type AgentSettingsTuningPolicy,
  buildPresetGovernanceSettings,
  governanceInputValues,
  harnessProviderListResponseSchema,
  harnessStorageMetricsResponseSchema,
  type InstanceSettings,
  instanceSettingsSchema,
  localAgentChatApis,
  matchAgentGovernancePreset,
  type ProviderInstanceListResponse,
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
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@zui/components/ui/tooltip.js";
import { useOptionalServices } from "@zui/hooks/useServices.js";
import { publishDefaultHarnessId } from "@zui/hooks/useSettingService.js";
import {
  SettingsGroupCard,
  SettingsRow,
  SettingsSubheading,
} from "@zui/settings/SettingsPageParts.js";
import { Info } from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { protocolToChatApi } from "./ProviderEndpoints";
import { surfaceFetch, surfaceJson } from "./surfaceApi";

type StorageMetrics = ReturnType<
  typeof harnessStorageMetricsResponseSchema.parse
>;

async function readDriverModels() {
  const { instances } = await surfaceJson<ProviderInstanceListResponse>(
    "/api/provider-instances",
  );
  return instances
    .filter((instance) => instance.enabled && instance.hasCredential)
    .flatMap((instance) =>
      instance.models
        .filter(
          (model) => model.capability === "chat" && model.enabled !== false,
        )
        .map((model) => ({
          value: JSON.stringify([instance.id, model.id]),
          label: `${instance.name} / ${model.name}`,
          providerInstanceId: instance.id,
          model: model.id,
          api:
            model.chatApi ??
            protocolToChatApi(instance.protocol, instance.compat?.chatApi),
          hasCustomHeaders: instance.headerKeys.length > 0,
        })),
    );
}

type DriverModels = Awaited<ReturnType<typeof readDriverModels>>;
type DriverPreference = InstanceSettings["cliDriverPreferences"][string];

function DriverSettings({
  driverId,
  name,
  preference,
  models: catalog,
  modelError,
  saving,
  onChange,
}: {
  driverId: string;
  name: string;
  preference: DriverPreference | undefined;
  models: DriverModels | null;
  modelError: boolean;
  saving: boolean;
  onChange: (preference: DriverPreference) => void;
}) {
  const current = preference?.authMode ?? "native";
  const supportsHost = localAgentChatApis(driverId).length > 0;
  const models = catalog?.filter(
    ({ api, hasCustomHeaders }) =>
      api && localAgentChatApis(driverId, hasCustomHeaders).includes(api),
  );
  const selected = models?.find(
    (choice) =>
      choice.providerInstanceId === preference?.providerInstanceId &&
      choice.model === preference?.model,
  );
  const select = (
    authMode: DriverPreference["authMode"],
    choice?: DriverModels[number],
  ) =>
    onChange({
      ...preference,
      authMode,
      providerInstanceId: choice?.providerInstanceId,
      model: choice?.model,
    });
  let placeholder = preference?.model
    ? "模型不可用 请重新选择"
    : "选择对话模型";
  if (modelError) placeholder = "模型读取失败 请重新打开设置";
  else if (!models) placeholder = "读取中";
  else if (!models.length) placeholder = "请启用兼容的对话模型";
  return (
    <>
      <SettingsRow
        label={name}
        control={
          <Select
            value={current}
            disabled={saving}
            onValueChange={(next) => {
              if (next === "native" || next === "host-provider") select(next);
            }}
          >
            <SelectTrigger
              size="lg"
              aria-label={`${name} 认证模式`}
              className="w-44"
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="native">自带配置</SelectItem>
              <SelectItem value="host-provider" disabled={!supportsHost}>
                KenFutWork 模型
              </SelectItem>
            </SelectContent>
          </Select>
        }
      />
      {current === "host-provider" && supportsHost ? (
        <SettingsRow
          label="对话模型"
          control={
            <Select
              value={selected?.value ?? ""}
              disabled={saving || !models?.length}
              onValueChange={(value) => {
                const choice = models?.find((item) => item.value === value);
                if (choice) select("host-provider", choice);
              }}
            >
              <SelectTrigger
                size="lg"
                aria-label={`${name} 对话模型`}
                className="w-44"
              >
                <SelectValue placeholder={placeholder} />
              </SelectTrigger>
              <SelectContent>
                {models?.map((choice) => (
                  <SelectItem key={choice.value} value={choice.value}>
                    {choice.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          }
        />
      ) : null}
    </>
  );
}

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

const FIELD_TOOLTIPS: Record<AgentGovernanceNumericKey, string> = {
  subagentMaxDepth: "子任务可递归派生的最大层数",
  subagentMaxConcurrency: "同时运行的后台子任务数量上限",
  subagentMaxContinuations: "主任务等待后台结果的最大轮数",
  agentMaxTurns: "单次对话轮询模型的最大步数",
  executeTimeoutMs: "单条终端命令允许运行的最长时间",
  agentStreamIdleTimeoutMs: "模型流式输出中断判定的静默时长",
  llmRequestMaxRetries: "模型接口临时报错后的自动重试次数",
  oscillationWarnThreshold: "相同操作连续失败几次后提醒",
  oscillationStopThreshold: "相同操作连续失败几次后停止",
  compactKeepMessages: "已知上下文窗口压缩后保留的消息数",
  compactFallbackKeepMessages: "未知上下文窗口压缩后保留的消息数",
  canvasExportMaxBytes: "单次画布导出允许的最大文件体积",
  harnessContentOffloadBytes: "超出该体积的工具输出自动存盘保存",
  harnessSessionWarnBytes: "单个会话体积超过该值时触发告警",
  harnessOrphanGraceMs: "无引用缓存文件清理前的保留时长",
  harnessGcBatchSize: "每次后台垃圾回收最多清理的文件数",
  harnessGcIntervalMs: "后台定时扫描并清理废弃缓存的间隔",
  taskAutoArchiveScanIntervalMs: "定时扫描旧任务执行自动归档的间隔",
};

function ParamLabelWithTooltip({
  label,
  tip,
  rangeText,
  htmlFor,
}: {
  label: string;
  tip: string;
  rangeText?: string;
  htmlFor?: string;
}) {
  return (
    <div className="flex min-w-0 items-center gap-1.5">
      {htmlFor ? (
        <label
          htmlFor={htmlFor}
          className="min-w-0 text-ui-base font-medium text-foreground"
        >
          {label}
        </label>
      ) : (
        <span className="min-w-0 text-ui-base font-medium text-foreground">
          {label}
        </span>
      )}
      <Tooltip>
        <TooltipTrigger asChild>
          <button
            type="button"
            aria-label={`${label}说明`}
            className="inline-flex size-4 shrink-0 items-center justify-center rounded-full text-foreground-subtle transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-input-border-focused"
          >
            <Info className="size-3.5" aria-hidden="true" />
          </button>
        </TooltipTrigger>
        <TooltipContent side="top" align="start" sideOffset={6}>
          <div className="space-y-0.5">
            <div>{tip}</div>
            {rangeText ? (
              <div className="font-mono text-ui-xs opacity-75">{rangeText}</div>
            ) : null}
          </div>
        </TooltipContent>
      </Tooltip>
    </div>
  );
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024)
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

function formatDurationMs(ms: number): string {
  if (ms === 0) return "0（关闭）";
  if (ms < 1000) return `${ms} 毫秒`;
  const seconds = ms / 1000;
  if (seconds < 60)
    return `${Number.isInteger(seconds) ? seconds : seconds.toFixed(1)} 秒`;
  const minutes = seconds / 60;
  if (minutes < 60)
    return `${Number.isInteger(minutes) ? minutes : minutes.toFixed(1)} 分钟`;
  const hours = minutes / 60;
  return `${Number.isInteger(hours) ? hours : hours.toFixed(1)} 小时`;
}

const BYTE_FIELD_KEYS = new Set<AgentGovernanceNumericKey>([
  "canvasExportMaxBytes",
  "harnessContentOffloadBytes",
  "harnessSessionWarnBytes",
]);

const DURATION_MS_FIELD_KEYS = new Set<AgentGovernanceNumericKey>([
  "executeTimeoutMs",
  "agentStreamIdleTimeoutMs",
  "harnessOrphanGraceMs",
  "harnessGcIntervalMs",
  "taskAutoArchiveScanIntervalMs",
]);

function formatNumericSummary(
  key: AgentGovernanceNumericKey,
  rawValue: string,
): string {
  const defaultVal = AGENT_GOVERNANCE_DEFAULTS[key];
  const parsed = Number(rawValue);
  const validNum =
    rawValue.trim() !== "" && Number.isFinite(parsed) && parsed >= 0;
  if (BYTE_FIELD_KEYS.has(key)) {
    const defText = `默认 ${formatBytes(defaultVal)}`;
    return validNum ? `当前约 ${formatBytes(parsed)} · ${defText}` : defText;
  }
  if (DURATION_MS_FIELD_KEYS.has(key)) {
    const defText = `默认 ${formatDurationMs(defaultVal)}`;
    return validNum
      ? `当前约 ${formatDurationMs(parsed)} · ${defText}`
      : defText;
  }
  return `默认 ${defaultVal.toLocaleString()}`;
}

/**
 * 线上设置页「运行参数」宿主分区：
 * 统一采用 SettingsSubheading + SettingsGroupCard + Radix Select/Input/Switch 卡片风格，
 * 直接对接 `GET/PATCH /api/instance/settings`、`GET /api/instance/harness-providers`
 * 与 `GET /api/instance/harness-storage-metrics`。
 */
export function HostAgentGovernanceSection() {
  const services = useOptionalServices();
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
  const [tuningPolicy, setTuningPolicy] = useState<AgentSettingsTuningPolicy>(
    AGENT_SETTINGS_TUNING_POLICY_DEFAULT,
  );
  const [driverPreferences, setDriverPreferences] = useState<
    InstanceSettings["cliDriverPreferences"]
  >({});
  const [models, setModels] = useState<DriverModels | null>(null);
  const [modelError, setModelError] = useState(false);
  const needsModels = Object.entries(driverPreferences).some(
    ([id, entry]) =>
      entry.authMode === "host-provider" && localAgentChatApis(id).length > 0,
  );
  useEffect(() => {
    if (!needsModels) return;
    let cancelled = false;
    setModelError(false);
    setModels(null);
    readDriverModels().then(
      (choices) => {
        if (!cancelled) setModels(choices);
      },
      () => {
        if (!cancelled) setModelError(true);
      },
    );
    return () => {
      cancelled = true;
    };
  }, [needsModels]);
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
      setTuningPolicy(parsed.data.agentSettingsTuningPolicy);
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

  const validationError = useMemo(() => {
    if (!settings) return null;
    for (const provider of harnessProviders) {
      const key = provider.providerId ?? provider.id;
      const preference = driverPreferences[key];
      if (
        preference?.authMode === "host-provider" &&
        preference !== settings.cliDriverPreferences[key] &&
        (!preference.providerInstanceId || !preference.model)
      ) {
        return `请为 ${provider.displayName} 选择对话模型`;
      }
    }
    return validateAgentGovernanceInputs(inputs);
  }, [driverPreferences, harnessProviders, inputs, settings]);

  const activePreset = useMemo<AgentGovernancePresetId | "custom">(() => {
    const parsed = parseAgentGovernanceInputs(
      inputs,
      infiniteRetry,
      captureFullState,
    );
    return parsed ? matchAgentGovernancePreset(parsed) : "custom";
  }, [captureFullState, infiniteRetry, inputs]);

  const isDirty = useMemo(() => {
    if (!settings) return false;
    const saved = selectAgentGovernanceSettings(settings);
    const savedInputs = governanceInputValues(saved);
    return (
      infiniteRetry !== saved.llmInfiniteRetry ||
      captureFullState !== saved.harnessCaptureFullState ||
      harnessId !== settings.defaultHarnessId ||
      Object.entries(driverPreferences).some(([key, entry]) => {
        const saved = settings.cliDriverPreferences[key];
        return (
          entry.authMode !== (saved?.authMode ?? "native") ||
          entry.providerInstanceId !== saved?.providerInstanceId ||
          entry.model !== saved?.model
        );
      }) ||
      tuningPolicy !== settings.agentSettingsTuningPolicy ||
      AGENT_GOVERNANCE_FIELDS.some(
        ({ key }) => inputs[key] !== savedInputs[key],
      )
    );
  }, [
    captureFullState,
    driverPreferences,
    harnessId,
    infiniteRetry,
    inputs,
    settings,
    tuningPolicy,
  ]);

  const isAtDefaults = useMemo(
    () =>
      infiniteRetry === AGENT_GOVERNANCE_DEFAULTS.llmInfiniteRetry &&
      captureFullState === AGENT_GOVERNANCE_DEFAULTS.harnessCaptureFullState &&
      harnessId === "first-party" &&
      tuningPolicy === AGENT_SETTINGS_TUNING_POLICY_DEFAULT &&
      AGENT_GOVERNANCE_FIELDS.every(
        ({ key }) => inputs[key] === String(AGENT_GOVERNANCE_DEFAULTS[key]),
      ),
    [captureFullState, harnessId, infiniteRetry, inputs, tuningPolicy],
  );

  const handleApplyPreset = (presetId: AgentGovernancePresetId) => {
    const next = buildPresetGovernanceSettings(presetId);
    setInputs(governanceInputValues(next));
    setInfiniteRetry(next.llmInfiniteRetry);
    setCaptureFullState(next.harnessCaptureFullState);
    setError(null);
    const label =
      AGENT_GOVERNANCE_PRESETS.find((item) => item.id === presetId)?.label ??
      presetId;
    setFeedback(`已填入「${label}」预设 点击保存生效`);
  };

  const handleResetDefaults = () => {
    setInputs(
      Object.fromEntries(
        AGENT_GOVERNANCE_FIELDS.map(({ key }) => [
          key,
          String(AGENT_GOVERNANCE_DEFAULTS[key]),
        ]),
      ) as AgentGovernanceInputs,
    );
    setInfiniteRetry(AGENT_GOVERNANCE_DEFAULTS.llmInfiniteRetry);
    setCaptureFullState(AGENT_GOVERNANCE_DEFAULTS.harnessCaptureFullState);
    setHarnessId("first-party");
    setTuningPolicy(AGENT_SETTINGS_TUNING_POLICY_DEFAULT);
    setError(null);
    setFeedback("已填入默认值 点击保存生效");
  };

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
          agentSettingsTuningPolicy: tuningPolicy,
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
        publishDefaultHarnessId(
          services?.settingService,
          parsed.data.defaultHarnessId,
        );
        setSettings(parsed.data);
        setHarnessId(parsed.data.defaultHarnessId);
        setTuningPolicy(parsed.data.agentSettingsTuningPolicy);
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
    const tip = FIELD_TOOLTIPS[field.key];
    const summary = formatNumericSummary(field.key, inputs[field.key]);
    return (
      <div
        key={field.key}
        className="flex items-center justify-between gap-4 border-t border-border px-4 py-3 first:border-t-0"
      >
        <ParamLabelWithTooltip
          label={field.label}
          tip={tip}
          rangeText={`${summary} · 范围 ${min.toLocaleString()}–${max.toLocaleString()}`}
          htmlFor={`zcode-gov-${field.key}`}
        />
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
  const configurableDrivers = harnessProviders.filter((provider) => {
    const id = provider.providerId ?? provider.id;
    return (
      localAgentChatApis(id).length > 0 ||
      settings?.cliDriverPreferences[id]?.authMode === "host-provider"
    );
  });

  return (
    <TooltipProvider delayDuration={200}>
      <form className="space-y-5" onSubmit={(e) => void handleSave(e)}>
        <section className="space-y-3">
          <SettingsSubheading>存储与引擎</SettingsSubheading>
          <SettingsGroupCard>
            {metrics ? (
              <div className="flex items-center justify-between gap-4 border-t border-border px-4 py-3 first:border-t-0">
                <ParamLabelWithTooltip
                  label="会话存储容量"
                  tip="历史会话与对象缓存占用总量"
                />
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
              <ParamLabelWithTooltip
                label="推荐配置"
                tip="按任务能力方向一键填入推荐参数"
              />
              <Select
                value={activePreset}
                disabled={saving}
                onValueChange={(next) => {
                  if (next && next !== "custom") {
                    handleApplyPreset(next as AgentGovernancePresetId);
                  }
                }}
              >
                <SelectTrigger
                  size="lg"
                  aria-label="推荐配置"
                  className="w-44 shrink-0 justify-between"
                >
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {AGENT_GOVERNANCE_PRESETS.map((preset) => (
                    <SelectItem key={preset.id} value={preset.id}>
                      {preset.label}
                    </SelectItem>
                  ))}
                  {activePreset === "custom" ? (
                    <SelectItem value="custom" disabled>
                      自定义
                    </SelectItem>
                  ) : null}
                </SelectContent>
              </Select>
            </div>
            <div className="flex items-center justify-between gap-4 border-t border-border px-4 py-3 first:border-t-0">
              <ParamLabelWithTooltip
                label="Agent 自调策略"
                tip="控制 Agent 调整运行参数的审批方式"
              />
              <Select
                value={tuningPolicy}
                disabled={saving}
                onValueChange={(next) => {
                  if (
                    next === "approve_global" ||
                    next === "auto_safe_range" ||
                    next === "read_only"
                  ) {
                    setTuningPolicy(next);
                  }
                }}
              >
                <SelectTrigger
                  size="lg"
                  aria-label="Agent 自调策略"
                  className="w-44 shrink-0 justify-between"
                >
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {AGENT_SETTINGS_TUNING_POLICIES.map((item) => (
                    <SelectItem key={item.id} value={item.id}>
                      {item.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="flex items-center justify-between gap-4 border-t border-border px-4 py-3 first:border-t-0">
              <ParamLabelWithTooltip
                label="执行引擎"
                tip="处理对话与工具调用的默认引擎"
              />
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

        {configurableDrivers.length > 0 ? (
          <section className="space-y-3">
            <SettingsSubheading>智能体团队认证</SettingsSubheading>
            <SettingsGroupCard>
              {configurableDrivers.map((provider) => {
                const key = provider.providerId ?? provider.id;
                return (
                  <DriverSettings
                    key={provider.id}
                    driverId={key}
                    name={provider.displayName}
                    preference={driverPreferences[key]}
                    models={models}
                    modelError={modelError}
                    saving={saving}
                    onChange={(preference) => {
                      const saved = settings?.cliDriverPreferences[key];
                      setFeedback(null);
                      setDriverPreferences((prev) => ({
                        ...prev,
                        [key]:
                          !preference.model &&
                          saved?.authMode === preference.authMode
                            ? saved
                            : preference,
                      }));
                    }}
                  />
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
              <ParamLabelWithTooltip
                label="模型请求无限重试"
                tip="开启后模型接口报错将持续重试"
              />
              <Switch
                aria-label="模型请求无限重试"
                checked={infiniteRetry}
                disabled={saving}
                onCheckedChange={setInfiniteRetry}
              />
            </div>
            <div className="flex items-center justify-between gap-4 border-t border-border px-4 py-3 first:border-t-0">
              <ParamLabelWithTooltip
                label="保存完整调试轨迹"
                tip="记录完整运行状态供排查问题"
              />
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

        <div className="sticky bottom-0 z-10 -mx-1 flex items-center justify-between gap-4 border-t border-border bg-background/95 px-1 py-3 backdrop-blur-sm">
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
            ) : isDirty ? (
              <span
                role="status"
                className="text-amber-600 dark:text-amber-400"
              >
                有未保存修改
              </span>
            ) : null}
          </div>
          <div className="flex shrink-0 items-center gap-2">
            <Button
              type="button"
              variant="outline"
              size="lg"
              disabled={saving || isAtDefaults}
              onClick={handleResetDefaults}
              className="shrink-0 bg-input"
            >
              恢复默认
            </Button>
            <Button
              type="submit"
              size="lg"
              disabled={saving || Boolean(validationError)}
              className="w-24 shrink-0"
            >
              {saving ? "保存中…" : "保存"}
            </Button>
          </div>
        </div>
      </form>
    </TooltipProvider>
  );
}
