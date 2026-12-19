import {
  type ModelDefaults,
  type ModelManagementService,
  type ModelReference,
  modelDefaultsSchema,
} from "@kenfutwork/shared";
import { Button } from "@zui/components/ui/button.js";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@zui/components/ui/select.js";
import { useProviderSettingsServiceView } from "@zui/hooks/useProviderSettingsView.js";
import { useServices } from "@zui/hooks/useServices.js";
import { projectProviderSettingsViewToFormProviders } from "@zui/lib/providerSettingsFormProjection.js";
import {
  SettingsGroupCard,
  SettingsRow,
  SettingsSubheading,
} from "@zui/settings/SettingsPageParts.js";
import { useEffect, useRef, useState } from "react";
import { modelKind } from "./ModelSettingsSummary";

const MODEL_DEFAULT_LABELS = {
  chat: "对话",
  approval: "帮我批准",
  image: "图片",
  video: "视频",
  asr: "语音识别",
  tts: "语音合成",
  embedding: "向量",
  rerank: "重排",
} as const;
type ModelDefaultKind = keyof typeof MODEL_DEFAULT_LABELS;

const CORE_KINDS: readonly ModelDefaultKind[] = [
  "chat",
  "approval",
  "image",
  "video",
];
const EXTENDED_KINDS: readonly ModelDefaultKind[] = [
  "asr",
  "tts",
  "embedding",
  "rerank",
];

const referenceValue = (reference: ModelReference) =>
  JSON.stringify([reference.providerId, reference.modelId]);

function isPolicyKind(kind: ModelDefaultKind): kind is "image" | "video" {
  return kind === "image" || kind === "video";
}

/** 与运行时消费的实例 modelDefaults 共用原ProviderSettings通道。 */
function useModelDefaults() {
  const { providerSettingsService } = useServices();
  const service = providerSettingsService as ModelManagementService;
  const read = useProviderSettingsServiceView(providerSettingsService);
  const view = read.state.status === "ready" ? read.state.view : null;
  const [defaults, setDefaults] = useState<ModelDefaults | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [retry, setRetry] = useState(0);
  const epoch = useRef(0);
  const busy = useRef(false);
  const revision = view?.revision;
  // biome-ignore lint/correctness/useExhaustiveDependencies: 权威修订和显式重试均需重新加载实例默认策略。
  useEffect(() => {
    const current = ++epoch.current;
    setLoading(true);
    void service
      .getModelDefaults()
      .then((value) => {
        if (epoch.current !== current) return;
        setDefaults(modelDefaultsSchema.parse(value));
        setError(null);
      })
      .catch((reason) => {
        if (epoch.current === current)
          setError(
            reason instanceof Error
              ? reason.message
              : "默认模型加载失败，请重试。",
          );
      })
      .finally(() => {
        if (epoch.current === current) setLoading(false);
      });
    return () => {
      epoch.current++;
    };
  }, [service, revision, retry]);
  const save = async (
    kind: ModelDefaultKind,
    reference: ModelReference | null,
  ) => {
    if (!defaults || busy.current) return;
    busy.current = true;
    epoch.current++;
    setSaving(true);
    setLoading(false);
    setError(null);
    const next = {
      ...defaults,
      [kind]: isPolicyKind(kind)
        ? reference
          ? { mode: "manual", models: [reference] }
          : { mode: "auto" }
        : reference,
    };
    try {
      const saved = await service.saveModelDefaults(
        modelDefaultsSchema.parse(next),
      );
      epoch.current++;
      setDefaults(modelDefaultsSchema.parse(saved));
    } catch (reason) {
      setError(
        reason instanceof Error ? reason.message : "默认模型保存失败，请重试。",
      );
    } finally {
      busy.current = false;
      setSaving(false);
      setLoading(false);
    }
  };
  return {
    view,
    defaults,
    error,
    loading,
    saving,
    save,
    retry: () => setRetry((value) => value + 1),
  };
}

export function ModelDefaultsSection({
  approvalOnly = false,
  showHeading = true,
  onOpenProviders,
  onOpenDrivers,
}: {
  approvalOnly?: boolean;
  /** 调用方已有同名分组标题时传 false，避免重复标题。 */
  showHeading?: boolean;
  onOpenProviders?: () => void;
  onOpenDrivers?: () => void;
} = {}) {
  const { view, defaults, error, loading, saving, save, retry } =
    useModelDefaults();
  const providers = view
    ? projectProviderSettingsViewToFormProviders(view)
    : [];

  /** 某一类可选的模型（启用供应商 + 该用途已启用的模型）。 */
  const choicesFor = (kind: ModelDefaultKind) =>
    providers
      .filter(
        (provider) =>
          provider.enabled &&
          (kind !== "approval" || provider.native?.protocol !== "dify-engine"),
      )
      .flatMap((provider) =>
        provider.models
          .filter((model) => {
            if (model.config.enabled === false) return false;
            const k = modelKind(model);
            if (kind === "approval") return k === "chat";
            if (kind === "asr" || kind === "tts") {
              return k === kind || k === "audio";
            }
            return k === kind;
          })
          .map((model) => ({
            reference: {
              providerId: provider.providerId,
              modelId: model.modelId,
            },
            label: `${provider.providerName || provider.providerId} / ${model.native?.name || model.modelId}`,
          })),
      );

  const hasExtendedConfigured = EXTENDED_KINDS.some(
    (kind) => choicesFor(kind).length > 0 || Boolean(defaults?.[kind]),
  );
  const coreList: readonly ModelDefaultKind[] = approvalOnly
    ? ["approval"]
    : CORE_KINDS;

  const currentValue = (kind: ModelDefaultKind) => {
    const policy = defaults?.[kind];
    const references = isPolicyKind(kind)
      ? policy && "mode" in policy && policy.mode === "manual"
        ? policy.models
        : []
      : policy && "providerId" in policy
        ? [policy]
        : [];
    return {
      references,
      selected:
        references.length > 1
          ? "multiple"
          : references[0]
            ? referenceValue(references[0])
            : "auto",
    };
  };

  const renderKindRow = (kind: ModelDefaultKind) => {
    const { selected, references } = currentValue(kind);
    const choices = choicesFor(kind);
    return (
      <SettingsRow
        key={kind}
        label={MODEL_DEFAULT_LABELS[kind]}
        control={
          <div className="flex items-center gap-2">
            {choices.length === 0 && !approvalOnly ? (
              kind === "image" || kind === "video" ? (
                onOpenDrivers ? (
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    onClick={onOpenDrivers}
                  >
                    媒体驱动
                  </Button>
                ) : null
              ) : onOpenProviders ? (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={onOpenProviders}
                >
                  添加供应商
                </Button>
              ) : null
            ) : null}
            <Select
              value={selected}
              disabled={loading || saving || !defaults}
              onValueChange={(value) => {
                const reference =
                  choices.find(
                    (choice) => referenceValue(choice.reference) === value,
                  )?.reference ?? null;
                void save(kind, reference);
              }}
            >
              <SelectTrigger
                size="lg"
                aria-label={
                  kind === "approval"
                    ? "帮我批准模型"
                    : `默认${MODEL_DEFAULT_LABELS[kind]}模型`
                }
                className="w-56 min-w-0"
              >
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="auto">
                  {kind === "approval" ? "人工审批" : "自动"}
                </SelectItem>
                {selected === "multiple" ? (
                  <SelectItem value="multiple" disabled>
                    多模型（{references.length}）
                  </SelectItem>
                ) : null}
                {references.length === 1 &&
                !choices.some(
                  (choice) => referenceValue(choice.reference) === selected,
                ) ? (
                  <SelectItem value={selected} disabled>
                    模型不可用
                  </SelectItem>
                ) : null}
                {choices.map((choice) => (
                  <SelectItem
                    key={referenceValue(choice.reference)}
                    value={referenceValue(choice.reference)}
                  >
                    {choice.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        }
      />
    );
  };

  return (
    <section
      aria-label={approvalOnly ? "审批" : "默认模型"}
      className="min-w-0 space-y-3"
    >
      {showHeading ? (
        <SettingsSubheading>
          {approvalOnly ? "审批" : "默认模型"}
        </SettingsSubheading>
      ) : null}
      <SettingsGroupCard>
        {coreList.map(renderKindRow)}
        {error ? (
          <div role="alert" className="px-4 py-3">
            <div className="flex items-center justify-between gap-3 text-ui-sm text-destructive">
              <span>{error}</span>
              <Button size="sm" variant="ghost" onClick={retry}>
                重试
              </Button>
            </div>
          </div>
        ) : null}
      </SettingsGroupCard>
      {!approvalOnly ? (
        <details open={hasExtendedConfigured} className="space-y-2">
          <summary className="w-fit cursor-pointer text-ui-sm text-foreground-subtle hover:text-foreground">
            语音与检索模型
          </summary>
          <SettingsGroupCard>
            {EXTENDED_KINDS.map(renderKindRow)}
          </SettingsGroupCard>
        </details>
      ) : null}
    </section>
  );
}
