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
  return capability === "image-edit" ? "image" : capability;
}

/** 按能力分组的动态页签：仅在当前供应商拥有该类模型时显示，避免空页签干扰。 */
export const MODEL_GROUPS = {
  text: {
    label: "对话",
    kinds: ["chat"] as const satisfies readonly ModelKind[],
    hint: "对话与推理",
  },
  image: {
    label: "图片",
    kinds: ["image"] as const satisfies readonly ModelKind[],
    hint: "生图与编辑",
  },
  video: {
    label: "视频",
    kinds: ["video"] as const satisfies readonly ModelKind[],
    hint: "视频生成",
  },
  voice: {
    label: "语音",
    kinds: ["asr", "tts", "audio"] as const satisfies readonly ModelKind[],
    hint: "识别与合成",
  },
  retrieval: {
    label: "向量与重排",
    kinds: ["embedding", "rerank"] as const satisfies readonly ModelKind[],
    hint: "检索引擎",
  },
} as const;
export type ModelGroup = keyof typeof MODEL_GROUPS;

export function modelGroup(model: ProviderSettingsFormModel): ModelGroup {
  const kind = modelKind(model);
  if (kind === "chat") return "text";
  if (kind === "image") return "image";
  if (kind === "video") return "video";
  if (kind === "embedding" || kind === "rerank") return "retrieval";
  return "voice";
}

export function modelCapabilitySummary(
  model: ProviderSettingsFormModel,
): string {
  const native = model.native;
  if (native?.capability === "video") {
    const caps = native.videoGeneration;
    return (
      [
        native.execution === "sync"
          ? "同步直返"
          : native.execution === "async"
            ? "异步轮询"
            : undefined,
        caps?.firstLastFrame === true ? "首尾帧" : undefined,
        caps?.referenceImages ? "参考图" : undefined,
        caps?.resolutions?.join(" / "),
        caps?.durations?.map((value) => `${value}s`).join(" / "),
        caps?.audio === true ? "生成音频" : undefined,
      ]
        .filter(Boolean)
        .join(" · ") || "视频生成"
    );
  }
  if (native?.capability === "image" || native?.capability === "image-edit") {
    const caps = native.imageGeneration;
    const modes = {
      generate: "文生图",
      edit: "图生图",
      upscale: "放大",
      remix: "重绘",
      merge: "合成",
    };
    return (
      [
        native.execution === "async"
          ? "异步任务"
          : native.execution === "sync"
            ? "同步直返"
            : undefined,
        caps?.modes?.map((mode) => modes[mode]).join(" / "),
        caps?.qualities?.join(" / "),
        caps?.maxOutputs ? `单次${caps.maxOutputs}张` : undefined,
      ]
        .filter(Boolean)
        .join(" · ") || "图像生成"
    );
  }
  if (native?.capability === "asr") return "语音转文本";
  if (native?.capability === "tts") {
    return native.ttsVoice ? `音色 ${native.ttsVoice}` : "文本转语音";
  }
  if (native?.capability === "audio") return "音频";
  if (native?.capability === "embedding") {
    return native.embeddingDimensions
      ? `${native.embeddingDimensions} 维`
      : "文本向量";
  }
  if (native?.capability === "rerank") {
    return native.rerankTopN ? `Top ${native.rerankTopN}` : "结果重排";
  }
  const properties = model.config.properties;
  return (
    [
      properties?.inputFormat?.supportsImage ? "视觉输入" : undefined,
      properties?.supportsToolCall ? "工具调用" : undefined,
      properties?.contextWindow
        ? `${properties.contextWindow.toLocaleString()} Token`
        : undefined,
    ]
      .filter(Boolean)
      .join(" · ") || "能力待确认"
  );
}

export function ModelSettingsSummary({
  model,
  inputTestId,
}: {
  model: ProviderSettingsFormModel;
  inputTestId?: string | undefined;
}) {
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
      <span className="hidden w-20 shrink-0 text-ui-xs text-foreground-subtle lg:block">
        {MODEL_KIND_LABELS[modelKind(model)]}
      </span>
      <span className="hidden w-[30%] text-ui-sm text-foreground-subtle lg:block">
        {modelCapabilitySummary(model)}
      </span>
    </>
  );
}

export function ProviderNavigationSummary({
  label,
  models,
  matchedModelId,
}: {
  label: string;
  models?: readonly ProviderSettingsFormModel[] | undefined;
  matchedModelId?: string | undefined;
}) {
  const counts = Object.entries(MODEL_KIND_LABELS).flatMap(([key, name]) => {
    const count =
      models?.filter((model) => modelKind(model) === key).length ?? 0;
    return count ? [`${name} ${count}`] : [];
  });
  return (
    <span className="flex min-w-0 flex-1 flex-col gap-0.5 max-md:sr-only">
      <span className="truncate">{label}</span>
      {matchedModelId ? (
        <span className="truncate font-mono text-ui-xs font-normal text-brand">
          命中 {matchedModelId}
        </span>
      ) : models ? (
        <span className="truncate text-ui-xs font-normal text-foreground-subtle">
          {counts.join(" · ") || "未添加模型"}
        </span>
      ) : null}
    </span>
  );
}
