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

const IMAGE_ASPECT_CHIPS = ["1:1", "16:9", "9:16", "4:3", "3:4"] as const;
const IMAGE_SIZE_CHIPS = [
  "1024x1024",
  "1536x1024",
  "1024x1536",
  "1792x1024",
] as const;
const IMAGE_QUALITY_CHIPS = ["low", "medium", "high", "hd", "auto"] as const;
const IMAGE_FORMAT_CHIPS = ["png", "jpg", "webp"] as const;
const IMAGE_MODE_CHIPS = [
  "generate",
  "edit",
  "upscale",
  "remix",
  "merge",
] as const;
const VIDEO_DURATION_CHIPS = ["4", "5", "8", "10", "12"] as const;
const VIDEO_ASPECT_CHIPS = ["16:9", "9:16", "1:1"] as const;
const VIDEO_RESOLUTION_CHIPS = ["480p", "720p", "1080p", "4k"] as const;

/** 共享契约负责校验，原Dialog只展示可读字段错误。 */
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
    rerankTopN: "默认 Top N 需填写正整数。",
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
  onChange,
  presets,
}: {
  label: string;
  value: string;
  onChange(value: string): void;
  presets?: readonly string[];
}) {
  const id = useId();
  // 原文属于本次弹窗草稿，失焦解析及校验失败不能将用户输入替换成规范化值。
  const [text, setText] = useState(value);

  const currentTokens = text
    .replace(/，/g, ",")
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);

  const togglePreset = (chip: string) => {
    const exists = currentTokens.includes(chip);
    const nextTokens = exists
      ? currentTokens.filter((item) => item !== chip)
      : [...currentTokens, chip];
    const nextText = nextTokens.join(",");
    setText(nextText);
    onChange(nextText);
  };

  return (
    <div className="space-y-1.5">
      <div className="flex items-center justify-between gap-4">
        <label htmlFor={id} className="text-ui-base text-foreground-subtle">
          {label}
        </label>
        <Input
          id={id}
          value={text}
          onChange={(event) => setText(event.target.value)}
          onBlur={() => onChange(text)}
          className="w-56"
        />
      </div>
      {presets?.length ? (
        <div className="flex flex-wrap justify-end gap-1">
          {presets.map((chip) => {
            const active = currentTokens.includes(chip);
            return (
              <Button
                bare
                key={chip}
                type="button"
                onClick={() => togglePreset(chip)}
                className={`rounded border px-1.5 py-0.5 font-mono text-ui-xs transition-colors ${
                  active
                    ? "border-primary bg-primary/10 text-primary"
                    : "border-border bg-surface text-foreground-subtle hover:text-foreground"
                }`}
              >
                {chip}
              </Button>
            );
          })}
        </div>
      ) : null}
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

function ExecutionField({
  value,
  onChange,
}: {
  value: "sync" | "async" | undefined;
  onChange(value: "sync" | "async" | undefined): void;
}) {
  const id = useId();
  return (
    <div className="flex items-center justify-between gap-4">
      <label htmlFor={id} className="text-ui-base text-foreground-subtle">
        执行方式
      </label>
      <Select
        value={value ?? "auto"}
        onValueChange={(next) =>
          onChange(next === "auto" ? undefined : (next as "sync" | "async"))
        }
      >
        <SelectTrigger id={id} className="w-56">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value="auto">自动</SelectItem>
          <SelectItem value="sync">同步直出</SelectItem>
          <SelectItem value="async">异步轮询</SelectItem>
        </SelectContent>
      </Select>
    </div>
  );
}

function ExtraBodyField({
  capability,
  value,
  onChange,
}: {
  capability: ProviderInstanceModel["capability"];
  value: Record<string, unknown> | undefined;
  onChange(value: Record<string, unknown> | undefined): void;
}) {
  const id = useId();
  const [raw, setRaw] = useState(() =>
    value && Object.keys(value).length > 0
      ? JSON.stringify(value, null, 2)
      : "",
  );
  const [parseError, setParseError] = useState<string | null>(null);

  const presets: Array<{ label: string; patch: Record<string, unknown> }> =
    capability === "video"
      ? [
          { label: "无水印", patch: { watermark: false } },
          { label: "含音频", patch: { generate_audio: true } },
        ]
      : capability === "image" || capability === "image-edit"
        ? [
            { label: "透明背景", patch: { background: "transparent" } },
            { label: "压缩 85", patch: { output_compression: 85 } },
            { label: "生动风格", patch: { style: "vivid" } },
          ]
        : [];

  const applyRaw = (nextText: string) => {
    setRaw(nextText);
    const trimmed = nextText.trim();
    if (!trimmed) {
      setParseError(null);
      onChange(undefined);
      return;
    }
    try {
      const parsed = JSON.parse(trimmed) as unknown;
      if (
        typeof parsed !== "object" ||
        parsed === null ||
        Array.isArray(parsed)
      ) {
        setParseError("需填写 JSON 对象");
        return;
      }
      setParseError(null);
      onChange(parsed as Record<string, unknown>);
    } catch {
      setParseError("JSON 格式无效");
    }
  };

  const mergePreset = (patch: Record<string, unknown>) => {
    let base: Record<string, unknown> = {};
    if (raw.trim()) {
      try {
        const parsed = JSON.parse(raw) as unknown;
        if (
          typeof parsed === "object" &&
          parsed !== null &&
          !Array.isArray(parsed)
        ) {
          base = parsed as Record<string, unknown>;
        }
      } catch {
        base = {};
      }
    }
    const merged = { ...base, ...patch };
    applyRaw(JSON.stringify(merged, null, 2));
  };

  return (
    <details className="space-y-2 border-t border-border pt-3 text-ui-base">
      <summary className="w-fit cursor-pointer text-foreground-subtle hover:text-foreground">
        自定义请求参数
      </summary>
      <div className="space-y-2 pt-1">
        {presets.length > 0 ? (
          <div className="flex flex-wrap gap-1.5">
            {presets.map((preset) => (
              <Button
                bare
                key={preset.label}
                type="button"
                onClick={() => mergePreset(preset.patch)}
                className="rounded border border-border bg-surface px-2 py-0.5 text-ui-xs text-foreground-subtle hover:text-foreground"
              >
                + {preset.label}
              </Button>
            ))}
          </div>
        ) : null}
        <textarea
          id={id}
          rows={3}
          aria-label="自定义请求参数 JSON"
          value={raw}
          onChange={(event) => applyRaw(event.target.value)}
          placeholder='{"watermark": false}'
          className="w-full rounded-lg border border-input-border bg-input px-3 py-2 font-mono text-ui-xs text-foreground outline-none focus:border-ring"
        />
        {parseError ? (
          <div role="alert" className="text-ui-xs text-destructive">
            {parseError}
          </div>
        ) : null}
      </div>
    </details>
  );
}

/** 只编辑真实生成声明；空字段清除声明，不物化虚构能力。 */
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
  const changeVideo = (patch: Record<string, unknown>) => {
    const next = { ...model.videoGeneration, ...patch };
    for (const key of Object.keys(next))
      if (next[key as keyof typeof next] === undefined)
        delete next[key as keyof typeof next];
    onChange({ ...model, videoGeneration: next });
  };
  const changeImage = (patch: Record<string, unknown>) => {
    const next = { ...model.imageGeneration, ...patch };
    for (const key of Object.keys(next))
      if (next[key as keyof typeof next] === undefined)
        delete next[key as keyof typeof next];
    onChange({ ...model, imageGeneration: next });
  };
  const list = (value: string) =>
    value.trim()
      ? value
          .replace(/，/g, ",")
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
              <SelectItem value="audio">音频</SelectItem>
              <SelectItem value="embedding">向量</SelectItem>
              <SelectItem value="rerank">重排</SelectItem>
            </SelectContent>
          </Select>
        </div>
      )}
      <TextField
        label="模型 ID"
        value={model.id}
        onChange={(id) => onChange({ ...model, id })}
      />
      <TextField
        label="名称"
        value={model.name}
        onChange={(name) => onChange({ ...model, name })}
      />
      {model.capability === "video" ? (
        <Fragment key="video">
          <ExecutionField
            value={model.execution}
            onChange={(execution) => {
              const next = { ...model };
              if (execution === undefined) delete next.execution;
              else next.execution = execution;
              onChange(next);
            }}
          />
          <TextField
            label="时长"
            value={model.videoGeneration?.durations?.join(",") ?? ""}
            presets={VIDEO_DURATION_CHIPS}
            onChange={(value) =>
              changeVideo({ durations: list(value)?.map(Number) })
            }
          />
          <TextField
            label="画幅"
            value={model.videoGeneration?.aspectRatios?.join(",") ?? ""}
            presets={VIDEO_ASPECT_CHIPS}
            onChange={(value) => changeVideo({ aspectRatios: list(value) })}
          />
          <TextField
            label="分辨率"
            value={model.videoGeneration?.resolutions?.join(",") ?? ""}
            presets={VIDEO_RESOLUTION_CHIPS}
            onChange={(value) => changeVideo({ resolutions: list(value) })}
          />
          <TextField
            label="参考图上限"
            value={model.videoGeneration?.referenceImages?.toString() ?? ""}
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
          <ExecutionField
            value={model.execution}
            onChange={(execution) => {
              const next = { ...model };
              if (execution === undefined) delete next.execution;
              else next.execution = execution;
              onChange(next);
            }}
          />
          <TextField
            label="画幅"
            value={model.imageGeneration?.aspectRatios?.join(",") ?? ""}
            presets={IMAGE_ASPECT_CHIPS}
            onChange={(value) => changeImage({ aspectRatios: list(value) })}
          />
          <TextField
            label="尺寸"
            value={model.imageGeneration?.sizes?.join(",") ?? ""}
            presets={IMAGE_SIZE_CHIPS}
            onChange={(value) => changeImage({ sizes: list(value) })}
          />
          <TextField
            label="质量"
            value={model.imageGeneration?.qualities?.join(",") ?? ""}
            presets={IMAGE_QUALITY_CHIPS}
            onChange={(value) => changeImage({ qualities: list(value) })}
          />
          <TextField
            label="输出格式"
            value={model.imageGeneration?.outputFormats?.join(",") ?? ""}
            presets={IMAGE_FORMAT_CHIPS}
            onChange={(value) => changeImage({ outputFormats: list(value) })}
          />
          <TextField
            label="单次多图上限"
            value={model.imageGeneration?.maxOutputs?.toString() ?? ""}
            onChange={(value) =>
              changeImage({
                maxOutputs: value.trim() ? Number(value) : undefined,
              })
            }
          />
          <TextField
            label="模式"
            value={model.imageGeneration?.modes?.join(",") ?? ""}
            presets={IMAGE_MODE_CHIPS}
            onChange={(value) => changeImage({ modes: list(value) })}
          />
          <TextField
            label="参考图上限"
            value={model.imageGeneration?.maxInputImages?.toString() ?? ""}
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
          <ExecutionField
            value={model.execution}
            onChange={(execution) => {
              const next = { ...model };
              if (execution === undefined) delete next.execution;
              else next.execution = execution;
              onChange(next);
            }}
          />
          <TextField
            label="默认音色"
            value={model.ttsVoice ?? ""}
            onChange={(value) => {
              const next = { ...model };
              if (value.trim()) next.ttsVoice = value.trim();
              else delete next.ttsVoice;
              onChange(next);
            }}
          />
        </Fragment>
      ) : model.capability === "embedding" ? (
        <Fragment key="embedding">
          <TextField
            label="向量维度"
            value={model.embeddingDimensions?.toString() ?? ""}
            onChange={(value) => {
              const next = { ...model };
              if (value.trim()) next.embeddingDimensions = Number(value);
              else delete next.embeddingDimensions;
              onChange(next);
            }}
          />
        </Fragment>
      ) : model.capability === "rerank" ? (
        <Fragment key="rerank">
          <TextField
            label="默认 Top N"
            value={model.rerankTopN?.toString() ?? ""}
            onChange={(value) => {
              const next = { ...model };
              if (value.trim()) next.rerankTopN = Number(value);
              else delete next.rerankTopN;
              onChange(next);
            }}
          />
        </Fragment>
      ) : null}
      <ExtraBodyField
        capability={model.capability}
        value={model.extraBody}
        onChange={(extraBody) => {
          const next = { ...model };
          if (extraBody && Object.keys(extraBody).length > 0) {
            next.extraBody = extraBody;
          } else {
            delete next.extraBody;
          }
          onChange(next);
        }}
      />
    </div>
  );
}
