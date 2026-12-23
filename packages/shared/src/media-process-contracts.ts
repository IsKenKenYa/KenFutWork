import { z } from "zod";
import {
  AGENT_GOVERNANCE_DEFAULTS,
  AGENT_GOVERNANCE_LIMITS,
} from "./governance.js";

export const MEDIA_PROCESS_FRAME_MODES = [
  "first",
  "last",
  "timestamp",
] as const;
export const MEDIA_PROCESS_AUDIO_FORMATS = [
  "mp3",
  "wav",
  "aac",
  "m4a",
  "flac",
  "ogg",
] as const;
export const MEDIA_PROCESS_CLIP_KINDS = ["video", "image"] as const;
export const MEDIA_PROCESS_ASPECT_RATIOS = ["16:9", "9:16", "1:1"] as const;

export const MEDIA_PROCESS_MIN_SCENE_THRESHOLD = 0.01;
export const MEDIA_PROCESS_MAX_SCENE_THRESHOLD = 0.99;
export const MEDIA_PROCESS_MAX_SCENE_FRAMES =
  AGENT_GOVERNANCE_DEFAULTS.mediaProcessMaxFrames;
export const MEDIA_PROCESS_MIN_CLIP_DURATION_SECONDS = 0.01;
export const MEDIA_PROCESS_MAX_IMAGE_CLIP_DURATION_SECONDS = 60;
export const MEDIA_PROCESS_MAX_AUDIO_SEGMENTS = 16;
export const MEDIA_PROCESS_MAX_CLIPS_PER_CONCAT =
  AGENT_GOVERNANCE_DEFAULTS.mediaProcessMaxClips;

const workspaceScopeFields = {
  taskId: z
    .string()
    .trim()
    .min(1, "taskId 不能为空")
    .optional()
    .describe("当前 Task ID（优先用于打开 Task 授权工作目录）"),
  projectId: z
    .string()
    .trim()
    .min(1, "projectId 不能为空")
    .optional()
    .describe("项目 ID（未提供 taskId 时用于解析项目授权根目录）"),
};

function validateWorkspaceScope(
  value: { taskId?: string | undefined; projectId?: string | undefined },
  ctx: z.RefinementCtx,
): void {
  if (!value.taskId && !value.projectId) {
    ctx.addIssue({
      code: "custom",
      path: ["projectId"],
      message: "必须提供 taskId 或 projectId 以确定授权工作目录。",
    });
  }
}

export const mediaProcessCapabilitiesResponseSchema = z.object({
  available: z.boolean(),
  ffmpegPath: z.string().nullable(),
  ffprobePath: z.string().nullable(),
  reason: z.string().nullable(),
});

export const mediaProcessExtractFrameRequestSchema = z
  .object({
    ...workspaceScopeFields,
    inputPath: z.string().trim().min(1, "inputPath 不能为空"),
    outputPath: z.string().trim().min(1, "outputPath 不能为空"),
    mode: z.enum(MEDIA_PROCESS_FRAME_MODES),
    timestampSeconds: z.number().finite().min(0).optional(),
    overwrite: z.boolean().optional(),
  })
  .superRefine(validateWorkspaceScope);

export const mediaProcessExtractFrameResponseSchema = z.object({
  outputPath: z.string(),
  mode: z.enum(MEDIA_PROCESS_FRAME_MODES),
  timestampSeconds: z.number().nullable(),
  sizeBytes: z.number().int().nonnegative(),
});

export const mediaProcessDetectScenesRequestSchema = z
  .object({
    ...workspaceScopeFields,
    inputPath: z.string().trim().min(1, "inputPath 不能为空"),
    outputDir: z.string().trim().min(1, "outputDir 不能为空"),
    threshold: z
      .number()
      .finite()
      .min(MEDIA_PROCESS_MIN_SCENE_THRESHOLD)
      .max(MEDIA_PROCESS_MAX_SCENE_THRESHOLD)
      .optional(),
    maxScenes: z
      .number()
      .int()
      .min(1)
      .max(AGENT_GOVERNANCE_LIMITS.mediaProcessMaxFrames.max)
      .optional(),
    overwrite: z.boolean().optional(),
  })
  .superRefine(validateWorkspaceScope);

export const mediaProcessDetectScenesResponseSchema = z.object({
  outputDir: z.string(),
  threshold: z.number(),
  totalDurationSeconds: z.number().nullable(),
  shots: z.array(
    z.object({
      index: z.number().int().positive(),
      frameNumber: z.number().int().nonnegative(),
      timestampSeconds: z.number().nonnegative(),
      startSeconds: z.number().nonnegative(),
      endSeconds: z.number().nonnegative().nullable(),
      imagePath: z.string(),
    }),
  ),
});

export const mediaProcessClipSegmentSchema = z.object({
  inputPath: z.string().trim().min(1, "clip.inputPath 不能为空"),
  kind: z
    .enum(MEDIA_PROCESS_CLIP_KINDS)
    .optional()
    .describe("片段类型，默认 video；设为 image 时按静态图片定时转视频段"),
  startSeconds: z.number().finite().min(0).optional(),
  endSeconds: z.number().finite().positive().optional(),
  durationSeconds: z
    .number()
    .finite()
    .min(MEDIA_PROCESS_MIN_CLIP_DURATION_SECONDS)
    .optional(),
  durationSec: z
    .number()
    .finite()
    .positive()
    .max(MEDIA_PROCESS_MAX_IMAGE_CLIP_DURATION_SECONDS)
    .optional()
    .describe("静态图片片段时长（秒，最大 60）"),
});

export const mediaProcessAudioSegmentSchema = z.object({
  inputPath: z.string().trim().min(1, "audio.inputPath 不能为空"),
  startSeconds: z.number().finite().min(0).optional(),
  endSeconds: z.number().finite().positive().optional(),
  durationSeconds: z
    .number()
    .finite()
    .min(MEDIA_PROCESS_MIN_CLIP_DURATION_SECONDS)
    .optional(),
});

export const mediaProcessClipRequestSchema = z
  .object({
    ...workspaceScopeFields,
    clips: z
      .array(mediaProcessClipSegmentSchema)
      .min(1, "至少需要 1 个视频片段")
      .max(AGENT_GOVERNANCE_LIMITS.mediaProcessMaxClips.max),
    audioSegments: z
      .array(mediaProcessAudioSegmentSchema)
      .max(MEDIA_PROCESS_MAX_AUDIO_SEGMENTS)
      .optional()
      .describe("可选 A1 音轨片段清单（最多 16 段），拼接后与视频轨混音"),
    aspectRatio: z
      .enum(MEDIA_PROCESS_ASPECT_RATIOS)
      .optional()
      .describe("包含静态图片段时的输出画面比例，默认 16:9"),
    outputPath: z.string().trim().min(1, "outputPath 不能为空"),
    reencode: z.boolean().optional(),
    overwrite: z.boolean().optional(),
  })
  .superRefine(validateWorkspaceScope);

export const mediaProcessClipResponseSchema = z.object({
  outputPath: z.string(),
  clipCount: z.number().int().positive(),
  reencoded: z.boolean(),
  sizeBytes: z.number().int().nonnegative(),
});

export const mediaProcessExtractAudioRequestSchema = z
  .object({
    ...workspaceScopeFields,
    inputPath: z.string().trim().min(1, "inputPath 不能为空"),
    outputPath: z.string().trim().min(1, "outputPath 不能为空"),
    format: z.enum(MEDIA_PROCESS_AUDIO_FORMATS).optional(),
    overwrite: z.boolean().optional(),
  })
  .superRefine(validateWorkspaceScope);

export const mediaProcessExtractAudioResponseSchema = z.object({
  outputPath: z.string(),
  format: z.enum(MEDIA_PROCESS_AUDIO_FORMATS),
  sizeBytes: z.number().int().nonnegative(),
});

export type MediaProcessCapabilitiesResponse = z.infer<
  typeof mediaProcessCapabilitiesResponseSchema
>;
export type MediaProcessExtractFrameRequest = z.infer<
  typeof mediaProcessExtractFrameRequestSchema
>;
export type MediaProcessExtractFrameResponse = z.infer<
  typeof mediaProcessExtractFrameResponseSchema
>;
export type MediaProcessDetectScenesRequest = z.infer<
  typeof mediaProcessDetectScenesRequestSchema
>;
export type MediaProcessDetectScenesResponse = z.infer<
  typeof mediaProcessDetectScenesResponseSchema
>;
export type MediaProcessClipSegment = z.infer<
  typeof mediaProcessClipSegmentSchema
>;
export type MediaProcessAudioSegment = z.infer<
  typeof mediaProcessAudioSegmentSchema
>;
export type MediaProcessClipKind = (typeof MEDIA_PROCESS_CLIP_KINDS)[number];
export type MediaProcessAspectRatio =
  (typeof MEDIA_PROCESS_ASPECT_RATIOS)[number];
export type MediaProcessClipRequest = z.infer<
  typeof mediaProcessClipRequestSchema
>;
export type MediaProcessClipResponse = z.infer<
  typeof mediaProcessClipResponseSchema
>;
export type MediaProcessExtractAudioRequest = z.infer<
  typeof mediaProcessExtractAudioRequestSchema
>;
export type MediaProcessExtractAudioResponse = z.infer<
  typeof mediaProcessExtractAudioResponseSchema
>;
