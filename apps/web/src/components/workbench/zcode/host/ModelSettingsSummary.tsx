import { inferModelCapability } from "@kenfutwork/shared";
import type { ProviderSettingsFormModel } from "@zui/lib/providerSettingsFormTypes.js";

export const MODEL_KIND_LABELS = {
  chat: "对话",
  image: "图片",
  video: "视频",
  asr: "语音识别",
  tts: "语音合成",
  audio: "音频",
  embedding: "向量",
  rerank: "重排",
} as const;
export type ModelKind = keyof typeof MODEL_KIND_LABELS;

export function modelKind(model: ProviderSettingsFormModel): ModelKind {
  const capability = model.native?.capability ?? "chat";
  if (capability === "image-edit") return "image";
  if (capability === "chat") {
    // 兼容早期规则未覆盖的媒体/音频模型 ID（如 wan3.0-video、seed-audio-1.5），无需重新拉取即可归类。
    const inferred = inferModelCapability(model.modelId);
    if (inferred !== "chat") {
      return inferred === "image-edit" ? "image" : inferred;
    }
  }
  return capability;
}

export const MODEL_GROUPS = {
  text: {
    label: "对话",
    kinds: ["chat"] as const satisfies readonly ModelKind[],
  },
  image: {
    label: "图片",
    kinds: ["image"] as const satisfies readonly ModelKind[],
  },
  video: {
    label: "视频",
    kinds: ["video"] as const satisfies readonly ModelKind[],
  },
  voice: {
    label: "语音",
    kinds: ["asr", "tts", "audio"] as const satisfies readonly ModelKind[],
  },
  retrieval: {
    label: "向量与重排",
    kinds: ["embedding", "rerank"] as const satisfies readonly ModelKind[],
  },
} as const;
export type ModelGroup = keyof typeof MODEL_GROUPS;

export function modelGroup(model: ProviderSettingsFormModel): ModelGroup {
  const kind = modelKind(model);
  if (kind === "chat") return "text";
  if (kind === "image") return "image";
  if (kind === "video") return "video";
  if (kind === "asr" || kind === "tts" || kind === "audio") return "voice";
  return "retrieval";
}

function executionLabel(execution: "auto" | "sync" | "async" | undefined) {
  if (execution === "async") return "异步任务";
  if (execution === "sync") return "同步直出";
  return undefined;
}

export function formatCompactContextWindow(tokens: number): string {
  if (!Number.isFinite(tokens) || tokens <= 0) return "";
  if (tokens >= 1_000_000) {
    if (tokens === 1_000_000 || tokens === 1_048_576) return "1M";
    if (tokens % 1_000_000 === 0) return `${tokens / 1_000_000}M`;
    return `${Number((tokens / 1_000_000).toFixed(2))}M`;
  }
  if (tokens >= 1_000) {
    if (tokens % 1024 === 0 && tokens % 1000 !== 0) {
      return `${tokens / 1024}K`;
    }
    return `${Math.round(tokens / 1000)}K`;
  }
  return String(Math.round(tokens));
}

function supportsReasoning(model: ProviderSettingsFormModel): boolean {
  const nativeEfforts = (model.native?.reasoningEfforts ?? []).filter(
    (value) => value !== "disabled" && value !== "none" && value !== "off",
  );
  if (nativeEfforts.length > 0) return true;
  const spec = model.config.optionSpecs?.reasoningLevel;
  const values = spec?.values ?? [];
  const activeValues = values.filter(
    (value) => value !== "disabled" && value !== "none" && value !== "off",
  );
  if (activeValues.length === 0) return false;
  // 通配兜底规则默认填入 ["disabled","enabled"] + map "{}"，不视作真实推理档位。
  const isWildcardPlaceholder =
    activeValues.length === 1 &&
    activeValues[0] === "enabled" &&
    (!spec?.map || spec.map.trim() === "{}");
  return !isWildcardPlaceholder;
}

interface ModelCapabilityTag {
  label: string;
  mono?: boolean;
}

function buildModelCapabilityTags(
  model: ProviderSettingsFormModel,
): ModelCapabilityTag[] {
  const kind = modelKind(model);
  const native = model.native;
  const execTag = executionLabel(native?.execution);
  if (kind === "video") {
    const caps = native?.videoGeneration;
    return [
      execTag,
      caps?.firstLastFrame === true ? "首尾帧" : undefined,
      caps?.referenceImages ? "参考图" : undefined,
      caps?.resolutions?.join(" / "),
      caps?.durations?.map((value) => `${value}s`).join(" / "),
      caps?.audio === true ? "生成音频" : undefined,
    ]
      .filter((item): item is string => Boolean(item))
      .map((label) => ({ label }));
  }
  if (kind === "image") {
    const caps = native?.imageGeneration;
    const modes = {
      generate: "文生图",
      edit: "图生图",
      upscale: "放大",
      remix: "重绘",
      merge: "合成",
    };
    return [
      execTag,
      caps?.modes?.map((mode) => modes[mode]).join(" / "),
      caps?.qualities?.join(" / "),
      caps?.maxOutputs ? `单次${caps.maxOutputs}张` : undefined,
    ]
      .filter((item): item is string => Boolean(item))
      .map((label) => ({ label }));
  }
  if (kind === "tts") {
    return [execTag, native?.ttsVoice ? `音色 ${native.ttsVoice}` : "语音合成"]
      .filter((item): item is string => Boolean(item))
      .map((label) => ({ label }));
  }
  if (kind === "asr") {
    return [execTag, "语音转文字"]
      .filter((item): item is string => Boolean(item))
      .map((label) => ({ label }));
  }
  if (kind === "audio") {
    return [{ label: "语音对话" }];
  }
  if (kind === "embedding") {
    return [
      {
        label: native?.embeddingDimensions
          ? `${native.embeddingDimensions} 维`
          : "文本向量",
        mono: Boolean(native?.embeddingDimensions),
      },
    ];
  }
  if (kind === "rerank") {
    return [
      {
        label: native?.rerankTopN ? `Top ${native.rerankTopN}` : "语义重排",
        mono: Boolean(native?.rerankTopN),
      },
    ];
  }

  const properties = model.config.properties;
  const tags: ModelCapabilityTag[] = [];
  const contextText = properties?.contextWindow
    ? formatCompactContextWindow(properties.contextWindow)
    : "";
  if (contextText) {
    tags.push({ label: contextText, mono: true });
  }
  if (properties?.inputFormat?.supportsImage) {
    tags.push({ label: "视觉" });
  }
  if (supportsReasoning(model)) {
    tags.push({ label: "推理" });
  }
  if (properties?.inputFormat?.supportsPdf) {
    tags.push({ label: "PDF", mono: true });
  }
  if (properties?.supportsToolCall) {
    tags.push({ label: "工具" });
  }
  return tags;
}

export function modelCapabilitySummary(
  model: ProviderSettingsFormModel,
): string {
  const tags = buildModelCapabilityTags(model);
  return tags.map((tag) => tag.label).join(" · ") || "能力待确认";
}

export function ModelSettingsSummary({
  model,
  inputTestId,
}: {
  model: ProviderSettingsFormModel;
  inputTestId?: string | undefined;
}) {
  const kind = modelKind(model);
  const tags = buildModelCapabilityTags(model);
  return (
    <>
      <div className="min-w-0 flex-1 py-1">
        {model.native?.name && model.native.name !== model.modelId ? (
          <div className="truncate text-ui-base text-foreground">
            {model.native.name}
          </div>
        ) : null}
        <div
          data-testid={inputTestId}
          title={model.modelId}
          className="truncate font-mono text-ui-sm text-foreground-subtle"
        >
          {model.modelId}
        </div>
      </div>
      <span className="hidden w-16 shrink-0 text-ui-xs text-foreground-subtle lg:block">
        {MODEL_KIND_LABELS[kind]}
      </span>
      <div className="hidden w-[34%] shrink-0 flex-wrap items-center gap-1 lg:flex">
        {tags.length > 0 ? (
          tags.map((tag) => (
            <span
              key={tag.label}
              className={`rounded-md border border-border/70 bg-surface px-1.5 py-0.5 text-ui-xs text-foreground-subtle ${tag.mono ? "font-mono" : ""}`}
            >
              {tag.label}
            </span>
          ))
        ) : (
          <span className="text-ui-xs text-foreground-subtle">能力待确认</span>
        )}
      </div>
    </>
  );
}

export function ProviderNavigationSummary({
  label,
  models,
}: {
  label: string;
  models?: readonly ProviderSettingsFormModel[] | undefined;
}) {
  const counts = Object.entries(MODEL_KIND_LABELS).flatMap(([key, name]) => {
    const count =
      models?.filter((model) => modelKind(model) === key).length ?? 0;
    return count ? [`${name} ${count}`] : [];
  });
  return (
    <span className="flex min-w-0 flex-1 flex-col gap-1 max-md:sr-only">
      <span className="truncate">{label}</span>
      {models ? (
        <span className="truncate text-ui-xs font-normal text-foreground-subtle">
          {counts.join(" · ") || "未添加模型"}
        </span>
      ) : null}
    </span>
  );
}
