import {
  modelCapabilitySchema,
  type ProviderInstanceModel,
  providerInstanceModelSchema,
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
import { Fragment, useId, useState } from "react";

const IMAGE_ASPECT_PRESETS = [
  "1:1",
  "16:9",
  "9:16",
  "4:3",
  "3:4",
  "3:2",
  "2:3",
];
const IMAGE_SIZE_PRESETS = ["1024x1024", "1536x1024", "1024x1536", "2048x2048"];
const IMAGE_QUALITY_PRESETS = ["low", "medium", "high", "hd"];
const IMAGE_FORMAT_PRESETS = ["png", "jpg", "webp"] as const;
const IMAGE_MODE_OPTIONS = [
  { value: "generate", label: "文生图" },
  { value: "edit", label: "图生图" },
  { value: "upscale", label: "放大" },
  { value: "remix", label: "重绘" },
  { value: "merge", label: "合成" },
] as const;

const VIDEO_DURATION_PRESETS = [5, 8, 10, 15];
const VIDEO_ASPECT_PRESETS = ["16:9", "9:16", "1:1"];
const VIDEO_RESOLUTION_PRESETS = ["720p", "1080p", "4K"];
const EMBEDDING_DIM_PRESETS = [768, 1024, 1536, 3072];
const RERANK_TOPN_PRESETS = [5, 10, 20];

/** 共享定义负责校验，原 Dialog 只展示可读字段错误。 */
export function parseGenerationModelDraft(
  model: ProviderInstanceModel,
): ProviderInstanceModel {
  const result = providerInstanceModelSchema.safeParse(model);
  if (result.success) return result.data;
  const messages: Record<string, string> = {
    id: "请填写模型 ID。",
    name: "请填写模型名称。",
    durations: "时长需填写正数。",
    modes: "请填写有效的图像模式。",
    maxInputImages: "参考图上限需填写非负整数。",
    referenceImages: "参考图上限需填写非负整数。",
    aspectRatios: "请填写有效的画幅。",
    resolutions: "请填写有效的分辨率。",
    sizes: "尺寸需使用宽x高，如 1024x1024。",
    qualities: "请填写有效的质量值。",
    outputFormats: "输出格式仅支持 png、jpg 或 webp。",
    maxOutputs: "单次多图上限需填写正整数。",
    embeddingDimensions: "向量维度需填写正整数。",
    rerankTopN: "返回条数需填写正整数。",
  };
  const field = result.error.issues[0]?.path.find(
    (part) => typeof part === "string" && part in messages,
  );
  throw new Error(
    typeof field === "string" ? messages[field] : "模型配置无效，请检查输入。",
  );
}

function TextField({
  label,
  value,
  placeholder,
  onChange,
}: {
  label: string;
  value: string;
  placeholder?: string;
  onChange(value: string): void;
}) {
  const id = useId();
  const [text, setText] = useState(value);
  return (
    <div className="flex items-center justify-between gap-4">
      <label htmlFor={id} className="text-ui-base text-foreground-subtle">
        {label}
      </label>
      <Input
        id={id}
        value={text}
        placeholder={placeholder}
        onChange={(event) => setText(event.target.value)}
        onBlur={() => onChange(text)}
        className="w-56"
      />
    </div>
  );
}

function ChipInputField({
  label,
  presets,
  value,
  placeholder,
  formatLabel,
  onChange,
}: {
  label: string;
  presets: readonly string[];
  value: string;
  placeholder?: string;
  formatLabel?: (item: string) => string;
  onChange(raw: string): void;
}) {
  const id = useId();
  // 保留用户输入原文，失焦校验失败时不把非法输入替换成规范化值。
  const [text, setText] = useState(value);
  const tokens = text
    .split(",")
    .map((entry) => entry.trim())
    .filter(Boolean);
  const togglePreset = (preset: string) => {
    const exists = tokens.includes(preset);
    const nextTokens = exists
      ? tokens.filter((item) => item !== preset)
      : [...tokens, preset];
    const nextText = nextTokens.join(",");
    setText(nextText);
    onChange(nextText);
  };
  return (
    <div className="flex items-start justify-between gap-4">
      <label
        htmlFor={id}
        className="pt-1.5 text-ui-base text-foreground-subtle"
      >
        {label}
      </label>
      <div className="w-56 space-y-1.5">
        <Input
          id={id}
          value={text}
          placeholder={placeholder}
          onChange={(event) => setText(event.target.value)}
          onBlur={() => onChange(text)}
          className="w-full"
        />
        <div className="flex flex-wrap gap-1">
          {presets.map((preset) => {
            const active = tokens.includes(preset);
            return (
              <Button
                key={preset}
                type="button"
                size="sm"
                variant={active ? "secondary" : "outline"}
                className={`h-6 px-2 text-ui-xs ${active ? "border border-border-hover" : ""}`}
                onClick={() => togglePreset(preset)}
              >
                {formatLabel ? formatLabel(preset) : preset}
              </Button>
            );
          })}
        </div>
      </div>
    </div>
  );
}

function BooleanField({
  label,
  value,
  onChange,
  trueLabel = "支持",
  falseLabel = "不支持",
}: {
  label: string;
  value: boolean | undefined;
  onChange(value: boolean | undefined): void;
  trueLabel?: string;
  falseLabel?: string;
}) {
  const id = useId();
  return (
    <div className="flex items-center justify-between gap-4">
      <label htmlFor={id} className="text-ui-base text-foreground-subtle">
        {label}
      </label>
      <Select
        value={value === undefined ? "default" : value ? "yes" : "no"}
        onValueChange={(next) =>
          onChange(next === "default" ? undefined : next === "yes")
        }
      >
        <SelectTrigger id={id} className="w-56">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value="default">未知</SelectItem>
          <SelectItem value="yes">{trueLabel}</SelectItem>
          <SelectItem value="no">{falseLabel}</SelectItem>
        </SelectContent>
      </Select>
    </div>
  );
}

/** 按模型能力自适应呈现专属参数表单；空字段清除声明，不物化虚构能力。 */
export function GenerationModelFields({
  model,
  onChange,
  hideCapability = false,
}: {
  model: ProviderInstanceModel;
  hideCapability?: boolean;
  onChange(model: ProviderInstanceModel): void;
}) {
  const capabilityId = useId();
  const executionId = useId();

  const changeVideo = (patch: Record<string, unknown>) => {
    const next = { ...model.videoGeneration, ...patch };
    for (const key of Object.keys(next))
      if (next[key as keyof typeof next] === undefined)
        delete next[key as keyof typeof next];
    onChange({
      ...model,
      videoGeneration: Object.keys(next).length > 0 ? next : undefined,
    });
  };
  const changeImage = (patch: Record<string, unknown>) => {
    const next = { ...model.imageGeneration, ...patch };
    for (const key of Object.keys(next))
      if (next[key as keyof typeof next] === undefined)
        delete next[key as keyof typeof next];
    onChange({
      ...model,
      imageGeneration: Object.keys(next).length > 0 ? next : undefined,
    });
  };

  const list = (value: string) =>
    value.trim()
      ? value
          .split(",")
          .map((entry) => entry.trim())
          .filter(Boolean)
      : undefined;

  return (
    <div className="space-y-4">
      {hideCapability ? null : (
        <div className="flex items-center justify-between gap-4">
          <label
            htmlFor={capabilityId}
            className="text-ui-base text-foreground-subtle"
          >
            用途
          </label>
          <Select
            value={model.capability}
            onValueChange={(value) =>
              onChange({
                ...model,
                capability: modelCapabilitySchema.parse(value),
              })
            }
          >
            <SelectTrigger id={capabilityId} className="w-56">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="image">图像</SelectItem>
              <SelectItem value="image-edit">图像编辑</SelectItem>
              <SelectItem value="video">视频</SelectItem>
              <SelectItem value="asr">语音识别</SelectItem>
              <SelectItem value="tts">语音合成</SelectItem>
              <SelectItem value="embedding">向量</SelectItem>
              <SelectItem value="rerank">重排</SelectItem>
              <SelectItem value="audio">音频</SelectItem>
            </SelectContent>
          </Select>
        </div>
      )}
      <TextField
        label="模型 ID"
        value={model.id}
        placeholder="gpt-image-1"
        onChange={(id) => onChange({ ...model, id })}
      />
      <TextField
        label="名称"
        value={model.name}
        placeholder="显示名称"
        onChange={(name) => onChange({ ...model, name })}
      />

      {model.capability === "video" ? (
        <Fragment key="video">
          <div className="flex items-center justify-between gap-4">
            <label
              htmlFor={executionId}
              className="text-ui-base text-foreground-subtle"
            >
              调用模式
            </label>
            <Select
              value={model.execution ?? "default"}
              onValueChange={(value) =>
                onChange({
                  ...model,
                  execution:
                    value === "sync" || value === "async" ? value : undefined,
                })
              }
            >
              <SelectTrigger id={executionId} className="w-56">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="default">按协议默认</SelectItem>
                <SelectItem value="async">异步轮询</SelectItem>
                <SelectItem value="sync">同步直返</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <ChipInputField
            label="时长"
            presets={VIDEO_DURATION_PRESETS.map(String)}
            value={model.videoGeneration?.durations?.join(",") ?? ""}
            placeholder="5,10"
            formatLabel={(sec) => `${sec}s`}
            onChange={(value) =>
              changeVideo({ durations: list(value)?.map(Number) })
            }
          />
          <ChipInputField
            label="画幅"
            presets={VIDEO_ASPECT_PRESETS}
            value={model.videoGeneration?.aspectRatios?.join(",") ?? ""}
            placeholder="16:9,9:16"
            onChange={(value) => changeVideo({ aspectRatios: list(value) })}
          />
          <ChipInputField
            label="分辨率"
            presets={VIDEO_RESOLUTION_PRESETS}
            value={model.videoGeneration?.resolutions?.join(",") ?? ""}
            placeholder="720p,1080p"
            onChange={(value) => changeVideo({ resolutions: list(value) })}
          />
          <TextField
            label="参考图上限"
            value={model.videoGeneration?.referenceImages?.toString() ?? ""}
            placeholder="非负整数"
            onChange={(value) =>
              changeVideo({
                referenceImages: value.trim() ? Number(value) : undefined,
              })
            }
          />
          <BooleanField
            label="首尾帧"
            value={model.videoGeneration?.firstLastFrame}
            onChange={(firstLastFrame) => changeVideo({ firstLastFrame })}
          />
          <BooleanField
            label="负向提示"
            value={model.videoGeneration?.negativePrompt}
            onChange={(negativePrompt) => changeVideo({ negativePrompt })}
          />
          <BooleanField
            label="音频"
            value={model.videoGeneration?.audio}
            onChange={(audio) => changeVideo({ audio })}
          />
        </Fragment>
      ) : model.capability === "image" || model.capability === "image-edit" ? (
        <Fragment key="image">
          <div className="flex items-center justify-between gap-4">
            <label
              htmlFor={executionId}
              className="text-ui-base text-foreground-subtle"
            >
              调用模式
            </label>
            <Select
              value={model.execution ?? "default"}
              onValueChange={(value) =>
                onChange({
                  ...model,
                  execution:
                    value === "sync" || value === "async" ? value : undefined,
                })
              }
            >
              <SelectTrigger id={executionId} className="w-56">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="default">按协议默认</SelectItem>
                <SelectItem value="sync">同步直返</SelectItem>
                <SelectItem value="async">异步轮询</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <ChipInputField
            label="模式"
            presets={IMAGE_MODE_OPTIONS.map((item) => item.value)}
            value={model.imageGeneration?.modes?.join(",") ?? ""}
            placeholder="generate,edit"
            formatLabel={(mode) =>
              IMAGE_MODE_OPTIONS.find((item) => item.value === mode)?.label ??
              mode
            }
            onChange={(value) => changeImage({ modes: list(value) })}
          />
          <ChipInputField
            label="画幅"
            presets={IMAGE_ASPECT_PRESETS}
            value={model.imageGeneration?.aspectRatios?.join(",") ?? ""}
            placeholder="1:1,16:9"
            onChange={(value) => changeImage({ aspectRatios: list(value) })}
          />
          <ChipInputField
            label="尺寸"
            presets={IMAGE_SIZE_PRESETS}
            value={model.imageGeneration?.sizes?.join(",") ?? ""}
            placeholder="1024x1024"
            onChange={(value) => changeImage({ sizes: list(value) })}
          />
          <ChipInputField
            label="质量"
            presets={IMAGE_QUALITY_PRESETS}
            value={model.imageGeneration?.qualities?.join(",") ?? ""}
            placeholder="high,hd"
            onChange={(value) => changeImage({ qualities: list(value) })}
          />
          <ChipInputField
            label="输出格式"
            presets={IMAGE_FORMAT_PRESETS}
            value={model.imageGeneration?.outputFormats?.join(",") ?? ""}
            placeholder="png,webp"
            onChange={(value) => changeImage({ outputFormats: list(value) })}
          />
          <TextField
            label="单次多图上限"
            value={model.imageGeneration?.maxOutputs?.toString() ?? ""}
            placeholder="正整数"
            onChange={(value) =>
              changeImage({
                maxOutputs: value.trim() ? Number(value) : undefined,
              })
            }
          />
          <TextField
            label="参考图上限"
            value={model.imageGeneration?.maxInputImages?.toString() ?? ""}
            placeholder="非负整数"
            onChange={(value) =>
              changeImage({
                maxInputImages: value.trim() ? Number(value) : undefined,
              })
            }
          />
          <BooleanField
            label="提示词"
            trueLabel="必填"
            falseLabel="可空"
            value={model.imageGeneration?.requirePrompt}
            onChange={(requirePrompt) => changeImage({ requirePrompt })}
          />
        </Fragment>
      ) : model.capability === "tts" ? (
        <Fragment key="tts">
          <TextField
            label="默认音色"
            value={model.ttsVoice ?? ""}
            placeholder="alloy / nova"
            onChange={(value) =>
              onChange({ ...model, ttsVoice: value.trim() || undefined })
            }
          />
        </Fragment>
      ) : model.capability === "embedding" ? (
        <Fragment key="embedding">
          <div className="flex items-center justify-between gap-4">
            <span className="text-ui-base text-foreground-subtle">
              向量维度
            </span>
            <div className="flex w-56 flex-wrap gap-1.5">
              {EMBEDDING_DIM_PRESETS.map((dim) => (
                <Button
                  key={dim}
                  type="button"
                  size="sm"
                  variant={
                    model.embeddingDimensions === dim ? "secondary" : "outline"
                  }
                  onClick={() =>
                    onChange({
                      ...model,
                      embeddingDimensions:
                        model.embeddingDimensions === dim ? undefined : dim,
                    })
                  }
                >
                  {dim}
                </Button>
              ))}
            </div>
          </div>
          <TextField
            label="自定义维度"
            value={model.embeddingDimensions?.toString() ?? ""}
            placeholder="3072"
            onChange={(value) =>
              onChange({
                ...model,
                embeddingDimensions: value.trim() ? Number(value) : undefined,
              })
            }
          />
        </Fragment>
      ) : model.capability === "rerank" ? (
        <Fragment key="rerank">
          <div className="flex items-center justify-between gap-4">
            <span className="text-ui-base text-foreground-subtle">
              默认 TopN
            </span>
            <div className="flex w-56 flex-wrap gap-1.5">
              {RERANK_TOPN_PRESETS.map((topN) => (
                <Button
                  key={topN}
                  type="button"
                  size="sm"
                  variant={model.rerankTopN === topN ? "secondary" : "outline"}
                  onClick={() =>
                    onChange({
                      ...model,
                      rerankTopN: model.rerankTopN === topN ? undefined : topN,
                    })
                  }
                >
                  {topN}
                </Button>
              ))}
            </div>
          </div>
        </Fragment>
      ) : null}
    </div>
  );
}
