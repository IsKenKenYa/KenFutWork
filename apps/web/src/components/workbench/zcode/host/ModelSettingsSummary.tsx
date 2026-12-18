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

export function modelCapabilitySummary(
  model: ProviderSettingsFormModel,
): string {
  const native = model.native;
  const execTag = executionLabel(native?.execution);
  if (native?.capability === "video") {
    const caps = native.videoGeneration;
    return (
      [
        execTag,
        caps?.firstLastFrame === true ? "首尾帧" : undefined,
        caps?.referenceImages ? "参考图" : undefined,
        caps?.resolutions?.join(" / "),
        caps?.durations?.map((value) => `${value}s`).join(" / "),
        caps?.audio === true ? "生成音频" : undefined,
      ]
        .filter(Boolean)
        .join(" · ") || "能力待确认"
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
        execTag,
        caps?.modes?.map((mode) => modes[mode]).join(" / "),
        caps?.qualities?.join(" / "),
        caps?.maxOutputs ? `单次${caps.maxOutputs}张` : undefined,
      ]
        .filter(Boolean)
        .join(" · ") || "能力待确认"
    );
  }
  if (native?.capability === "tts") {
    return (
      [execTag, native.ttsVoice ? `音色 ${native.ttsVoice}` : "语音合成"]
        .filter(Boolean)
        .join(" · ") || "语音合成"
    );
  }
  if (native?.capability === "asr") {
    return [execTag, "语音转文字"].filter(Boolean).join(" · ");
  }
  if (native?.capability === "audio") return "音频";
  if (native?.capability === "embedding") {
    return native.embeddingDimensions
      ? `${native.embeddingDimensions} 维向量`
      : "文本向量";
  }
  if (native?.capability === "rerank") {
    return native.rerankTopN ? `Top ${native.rerankTopN}` : "语义重排";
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
