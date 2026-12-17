import { randomUUID } from "node:crypto";
import {
  link,
  mkdir,
  mkdtemp,
  readdir,
  rename,
  rm,
  stat,
  unlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, extname, join } from "node:path";
import { resolveGovernanceEnvOverrides } from "@kenfutwork/shared";
import {
  MEDIA_PROCESS_CONFIG,
  type MediaAudioFormat,
  type MediaFrameMode,
  MediaProcessError,
} from "./config.js";
import {
  getCapabilities,
  type MediaProcessCapabilities,
  type ProbeBinaryOptions,
  requireFfmpeg,
} from "./probe.js";
import {
  type MediaCommandRunner,
  type MediaPathAuthority,
  probeVideoDurationSeconds,
  resolveMediaPath,
  runMediaCommand,
} from "./runner.js";

export interface MediaProcessGovernanceLimits {
  timeoutMs?: number | undefined;
  maxFrames?: number | undefined;
  maxClips?: number | undefined;
}

export interface ExtractFrameInput {
  inputPath: string;
  outputPath: string;
  mode: MediaFrameMode;
  timestampSeconds?: number | undefined;
  overwrite?: boolean | undefined;
  limits?: MediaProcessGovernanceLimits | undefined;
}

export interface ExtractFrameResult {
  outputPath: string;
  mode: MediaFrameMode;
  timestampSeconds: number | null;
  sizeBytes: number;
}

export interface DetectScenesInput {
  inputPath: string;
  outputDir: string;
  threshold?: number | undefined;
  maxScenes?: number | undefined;
  overwrite?: boolean | undefined;
  limits?: MediaProcessGovernanceLimits | undefined;
}

export interface MediaSceneShot {
  index: number;
  frameNumber: number;
  timestampSeconds: number;
  startSeconds: number;
  endSeconds: number | null;
  imagePath: string;
}

export interface DetectScenesResult {
  outputDir: string;
  threshold: number;
  totalDurationSeconds: number | null;
  shots: MediaSceneShot[];
}

export interface ClipSegmentInput {
  inputPath: string;
  startSeconds?: number | undefined;
  endSeconds?: number | undefined;
  durationSeconds?: number | undefined;
}

export interface TrimAndConcatClipsInput {
  clips: readonly ClipSegmentInput[];
  outputPath: string;
  reencode?: boolean | undefined;
  overwrite?: boolean | undefined;
  limits?: MediaProcessGovernanceLimits | undefined;
}

export interface TrimAndConcatClipsResult {
  outputPath: string;
  clipCount: number;
  reencoded: boolean;
  sizeBytes: number;
}

export interface ExtractAudioTrackInput {
  inputPath: string;
  outputPath: string;
  format?: MediaAudioFormat | undefined;
  overwrite?: boolean | undefined;
  limits?: MediaProcessGovernanceLimits | undefined;
}

export interface ExtractAudioTrackResult {
  outputPath: string;
  format: MediaAudioFormat;
  sizeBytes: number;
}

export interface MediaProcessService {
  getCapabilities(signal?: AbortSignal): Promise<MediaProcessCapabilities>;
  extractFrame(
    authority: MediaPathAuthority,
    input: ExtractFrameInput,
    signal?: AbortSignal,
  ): Promise<ExtractFrameResult>;
  detectScenes(
    authority: MediaPathAuthority,
    input: DetectScenesInput,
    signal?: AbortSignal,
  ): Promise<DetectScenesResult>;
  trimAndConcatClips(
    authority: MediaPathAuthority,
    input: TrimAndConcatClipsInput,
    signal?: AbortSignal,
  ): Promise<TrimAndConcatClipsResult>;
  extractAudioTrack(
    authority: MediaPathAuthority,
    input: ExtractAudioTrackInput,
    signal?: AbortSignal,
  ): Promise<ExtractAudioTrackResult>;
}

export interface MediaProcessServiceOptions {
  probeOptions?: ProbeBinaryOptions | undefined;
  runner?: MediaCommandRunner | undefined;
  timeoutMs?: number | undefined;
  maxFrames?: number | undefined;
  maxClips?: number | undefined;
}

function isEexistError(error: unknown): boolean {
  return Boolean(
    error &&
      typeof error === "object" &&
      "code" in error &&
      (error as { code?: unknown }).code === "EEXIST",
  );
}

async function assertTargetCanWrite(
  resolvedOutput: string,
  overwrite: boolean,
): Promise<void> {
  if (overwrite) return;
  const existing = await stat(resolvedOutput).catch(() => null);
  if (existing) {
    throw new MediaProcessError(
      "file_conflict",
      `目标文件已存在：${resolvedOutput}。如需覆盖请设置 overwrite=true。`,
      409,
    );
  }
}

async function prepareMediaOutputPath(
  authority: MediaPathAuthority,
  outputPath: string,
  overwrite: boolean,
): Promise<{ resolvedOutput: string; outputDir: string }> {
  const resolvedOutput = await resolveMediaPath(authority, outputPath, "write");
  await assertTargetCanWrite(resolvedOutput, overwrite);
  const outputDir = dirname(resolvedOutput);
  await mkdir(outputDir, { recursive: true });
  if (
    (await resolveMediaPath(authority, outputPath, "write")) !== resolvedOutput
  ) {
    throw new MediaProcessError(
      "path_outside_root",
      `输出路径复验失败：${outputPath}`,
      403,
    );
  }
  return { resolvedOutput, outputDir };
}

async function prepareMediaOutputDir(
  authority: MediaPathAuthority,
  outputDir: string,
): Promise<string> {
  const resolvedOutputDir = await resolveMediaPath(
    authority,
    outputDir,
    "write_dir",
  );
  await mkdir(resolvedOutputDir, { recursive: true });
  if (
    (await resolveMediaPath(authority, outputDir, "dir")) !== resolvedOutputDir
  ) {
    throw new MediaProcessError(
      "path_outside_root",
      `输出目录复验失败：${outputDir}`,
      403,
    );
  }
  return resolvedOutputDir;
}

function assertNotAborted(signal?: AbortSignal): void {
  if (signal?.aborted) {
    throw new MediaProcessError(
      "execution_aborted",
      "媒体处理任务已中止，拒绝写出目标文件。",
      499,
    );
  }
}

async function commitStagedFile(
  tempPath: string,
  targetPath: string,
  overwrite: boolean,
  signal?: AbortSignal,
): Promise<number> {
  assertNotAborted(signal);
  if (overwrite) {
    await rename(tempPath, targetPath);
  } else {
    try {
      await link(tempPath, targetPath);
    } catch (error) {
      if (isEexistError(error)) {
        throw new MediaProcessError(
          "file_conflict",
          `目标文件已存在：${targetPath}。如需覆盖请设置 overwrite=true。`,
          409,
        );
      }
      throw error;
    }
  }
  const outputStat = await stat(targetPath);
  return outputStat.size;
}

/** 构建单帧提取（首帧 / 尾帧 / 指定时间戳）的 FFmpeg 参数列表。 */
export function buildExtractFrameArgs(input: {
  inputPath: string;
  outputPath: string;
  mode: MediaFrameMode;
  timestampSeconds?: number | undefined;
  durationSeconds?: number | null | undefined;
}): string[] {
  if (input.mode === "first") {
    return [
      "-y",
      "-i",
      input.inputPath,
      "-frames:v",
      "1",
      "-f",
      "image2",
      input.outputPath,
    ];
  }

  if (input.mode === "timestamp") {
    const ts = input.timestampSeconds;
    if (ts === undefined || !Number.isFinite(ts) || ts < 0) {
      throw new MediaProcessError(
        "invalid_input",
        "timestamp 模式必须提供大于等于 0 的 timestampSeconds。",
        400,
      );
    }
    return [
      "-y",
      "-ss",
      String(ts),
      "-i",
      input.inputPath,
      "-frames:v",
      "1",
      "-f",
      "image2",
      input.outputPath,
    ];
  }

  if (
    input.durationSeconds !== undefined &&
    input.durationSeconds !== null &&
    Number.isFinite(input.durationSeconds) &&
    input.durationSeconds >= 0
  ) {
    const seekSeconds = Math.max(
      0,
      Number(
        (
          input.durationSeconds -
          MEDIA_PROCESS_CONFIG.lastFrameSeekOffsetSeconds
        ).toFixed(3),
      ),
    );
    return [
      "-y",
      "-ss",
      String(seekSeconds),
      "-i",
      input.inputPath,
      "-frames:v",
      "1",
      "-f",
      "image2",
      input.outputPath,
    ];
  }

  return [
    "-y",
    "-sseof",
    `-${MEDIA_PROCESS_CONFIG.lastFrameSeekOffsetSeconds}`,
    "-i",
    input.inputPath,
    "-frames:v",
    "1",
    "-f",
    "image2",
    input.outputPath,
  ];
}

/** 构建镜头转场检测与关键帧抽图的 FFmpeg 参数列表。 */
export function buildDetectScenesArgs(input: {
  inputPath: string;
  outputPattern: string;
  threshold: number;
  maxScenes: number;
}): string[] {
  const filterExpr = `select='eq(n,0)+gt(scene,${input.threshold})',showinfo`;
  return [
    "-y",
    "-i",
    input.inputPath,
    "-vf",
    filterExpr,
    "-fps_mode",
    "vfr",
    "-frames:v",
    String(input.maxScenes),
    input.outputPattern,
  ];
}

/** 解析 FFmpeg `showinfo` stderr 输出，并与生成的截图路径配对生成结构化镜头表。 */
export function parseSceneShowinfoOutput(
  stderr: string,
  imagePaths: readonly string[],
  totalDurationSeconds?: number | null,
): MediaSceneShot[] {
  const entries: Array<{ frameNumber: number; timestampSeconds: number }> = [];
  const pattern =
    /\[Parsed_showinfo[^\]]*\]\s+.*?\bn:\s*(\d+)\s+pts:\s*-?\d+\s+pts_time:\s*([0-9]+(?:\.[0-9]+)?)/gu;

  for (const match of stderr.matchAll(pattern)) {
    const frameRaw = match[1];
    const timeRaw = match[2];
    if (!frameRaw || !timeRaw) continue;
    const frameNumber = Number.parseInt(frameRaw, 10);
    const timestampSeconds = Number.parseFloat(timeRaw);
    if (!Number.isFinite(frameNumber) || !Number.isFinite(timestampSeconds)) {
      continue;
    }
    entries.push({ frameNumber, timestampSeconds });
  }

  const shotCount = imagePaths.length;
  const shots: MediaSceneShot[] = [];
  for (let i = 0; i < shotCount; i += 1) {
    const imagePath = imagePaths[i];
    if (!imagePath) continue;
    const info = entries[i];
    const prevShot = shots[i - 1];
    const timestampSeconds = info
      ? info.timestampSeconds
      : (prevShot?.timestampSeconds ?? 0);
    const frameNumber = info ? info.frameNumber : i;
    shots.push({
      index: i + 1,
      frameNumber,
      timestampSeconds,
      startSeconds: timestampSeconds,
      endSeconds: null,
      imagePath,
    });
  }

  for (let i = 0; i < shots.length; i += 1) {
    const current = shots[i];
    if (!current) continue;
    const next = shots[i + 1];
    if (next) {
      current.endSeconds = next.startSeconds;
    } else if (
      totalDurationSeconds !== undefined &&
      totalDurationSeconds !== null &&
      Number.isFinite(totalDurationSeconds) &&
      totalDurationSeconds >= current.startSeconds
    ) {
      current.endSeconds = totalDurationSeconds;
    }
  }

  return shots;
}

/** 构建单段视频裁剪参数。 */
export function buildTrimClipArgs(input: {
  inputPath: string;
  outputPath: string;
  startSeconds?: number | undefined;
  endSeconds?: number | undefined;
  durationSeconds?: number | undefined;
  reencode: boolean;
}): string[] {
  const args: string[] = ["-y"];
  if (input.startSeconds !== undefined) {
    args.push("-ss", String(input.startSeconds));
  }
  args.push("-i", input.inputPath);
  if (input.endSeconds !== undefined) {
    const relativeEnd =
      input.startSeconds !== undefined
        ? Number((input.endSeconds - input.startSeconds).toFixed(3))
        : input.endSeconds;
    args.push("-t", String(relativeEnd));
  } else if (input.durationSeconds !== undefined) {
    args.push("-t", String(input.durationSeconds));
  }

  if (input.reencode) {
    args.push(
      "-c:v",
      MEDIA_PROCESS_CONFIG.defaultClipVideoCodec,
      "-pix_fmt",
      MEDIA_PROCESS_CONFIG.defaultClipPixelFormat,
      "-c:a",
      MEDIA_PROCESS_CONFIG.defaultClipAudioCodec,
    );
  } else {
    args.push("-c", "copy");
  }
  args.push(input.outputPath);
  return args;
}

/** 构建 FFmpeg concat demuxer 拼接参数。 */
export function buildConcatDemuxerArgs(input: {
  listFilePath: string;
  outputPath: string;
  reencode: boolean;
}): string[] {
  const args = ["-y", "-f", "concat", "-safe", "0", "-i", input.listFilePath];
  if (input.reencode) {
    args.push(
      "-c:v",
      MEDIA_PROCESS_CONFIG.defaultClipVideoCodec,
      "-pix_fmt",
      MEDIA_PROCESS_CONFIG.defaultClipPixelFormat,
      "-c:a",
      MEDIA_PROCESS_CONFIG.defaultClipAudioCodec,
    );
  } else {
    args.push("-c", "copy");
  }
  args.push(input.outputPath);
  return args;
}

/** 构建音轨分离导出参数。 */
export function buildExtractAudioArgs(input: {
  inputPath: string;
  outputPath: string;
  format: MediaAudioFormat;
}): string[] {
  const codec = MEDIA_PROCESS_CONFIG.audioCodecByFormat[input.format];
  return ["-y", "-i", input.inputPath, "-vn", "-c:a", codec, input.outputPath];
}

function resolveAudioFormat(
  outputPath: string,
  explicitFormat?: MediaAudioFormat,
): MediaAudioFormat {
  const candidate =
    explicitFormat ?? extname(outputPath).toLowerCase().replace(/^\./u, "");
  if (
    !(MEDIA_PROCESS_CONFIG.supportedAudioFormats as readonly string[]).includes(
      candidate,
    )
  ) {
    throw new MediaProcessError(
      "invalid_input",
      `不支持的音频输出格式：${candidate || "未知"}。支持格式：${MEDIA_PROCESS_CONFIG.supportedAudioFormats.join(", ")}。`,
      400,
    );
  }
  return candidate as MediaAudioFormat;
}

function validateClipSegments(
  clips: readonly ClipSegmentInput[],
  maxClipsPerConcat: number,
): void {
  if (clips.length === 0) {
    throw new MediaProcessError(
      "invalid_input",
      "clips 不能为空，至少需要 1 个视频片段。",
      400,
    );
  }
  if (clips.length > maxClipsPerConcat) {
    throw new MediaProcessError(
      "invalid_input",
      `单次最多拼接 ${maxClipsPerConcat} 个视频片段。`,
      400,
    );
  }
  for (let i = 0; i < clips.length; i += 1) {
    const clip = clips[i];
    if (!clip) continue;
    if (clip.endSeconds !== undefined && clip.durationSeconds !== undefined) {
      throw new MediaProcessError(
        "invalid_input",
        `第 ${i + 1} 个片段不能同时指定 endSeconds 与 durationSeconds。`,
        400,
      );
    }
    if (
      clip.startSeconds !== undefined &&
      (!Number.isFinite(clip.startSeconds) || clip.startSeconds < 0)
    ) {
      throw new MediaProcessError(
        "invalid_input",
        `第 ${i + 1} 个片段的 startSeconds 必须大于等于 0。`,
        400,
      );
    }
    if (clip.endSeconds !== undefined) {
      const start = clip.startSeconds ?? 0;
      if (
        !Number.isFinite(clip.endSeconds) ||
        clip.endSeconds - start < MEDIA_PROCESS_CONFIG.minClipDurationSeconds
      ) {
        throw new MediaProcessError(
          "invalid_input",
          `第 ${i + 1} 个片段的 endSeconds 必须大于起始时间。`,
          400,
        );
      }
    }
    if (
      clip.durationSeconds !== undefined &&
      (!Number.isFinite(clip.durationSeconds) ||
        clip.durationSeconds < MEDIA_PROCESS_CONFIG.minClipDurationSeconds)
    ) {
      throw new MediaProcessError(
        "invalid_input",
        `第 ${i + 1} 个片段的 durationSeconds 必须大于等于 ${MEDIA_PROCESS_CONFIG.minClipDurationSeconds} 秒。`,
        400,
      );
    }
  }
}

/** 创建基于系统 FFmpeg 的视频/音频处理服务。 */
export function createMediaProcessService(
  options: MediaProcessServiceOptions = {},
): MediaProcessService {
  const runner = options.runner ?? runMediaCommand;
  const probeOptions = options.probeOptions ?? {};
  const resolveLimits = (callLimits?: MediaProcessGovernanceLimits) => {
    const envOverrides = resolveGovernanceEnvOverrides(process.env);
    return {
      timeoutMs:
        callLimits?.timeoutMs ??
        options.timeoutMs ??
        envOverrides.mediaProcessTimeoutMs ??
        MEDIA_PROCESS_CONFIG.defaultExecutionTimeoutMs,
      maxFrames:
        callLimits?.maxFrames ??
        options.maxFrames ??
        envOverrides.mediaProcessMaxFrames ??
        MEDIA_PROCESS_CONFIG.maxSceneFramesLimit,
      maxClips:
        callLimits?.maxClips ??
        options.maxClips ??
        envOverrides.mediaProcessMaxClips ??
        MEDIA_PROCESS_CONFIG.maxClipsPerConcat,
    };
  };

  return {
    getCapabilities(signal) {
      return getCapabilities({ ...probeOptions, signal });
    },

    async extractFrame(authority, input, signal) {
      if (
        !(
          MEDIA_PROCESS_CONFIG.supportedFrameModes as readonly string[]
        ).includes(input.mode)
      ) {
        throw new MediaProcessError(
          "invalid_input",
          `不支持的抽帧模式：${input.mode}。`,
          400,
        );
      }
      if (
        input.mode === "timestamp" &&
        (input.timestampSeconds === undefined ||
          !Number.isFinite(input.timestampSeconds) ||
          input.timestampSeconds < 0)
      ) {
        throw new MediaProcessError(
          "invalid_input",
          "timestamp 模式必须提供大于等于 0 的 timestampSeconds。",
          400,
        );
      }

      const ffmpegPath = await requireFfmpeg({ ...probeOptions, signal });
      const resolvedInput = await resolveMediaPath(
        authority,
        input.inputPath,
        "read",
      );
      const overwrite = input.overwrite === true;
      const { resolvedOutput, outputDir } = await prepareMediaOutputPath(
        authority,
        input.outputPath,
        overwrite,
      );

      let durationSeconds: number | null = null;
      if (input.mode === "last") {
        const caps = await getCapabilities({ ...probeOptions, signal });
        if (caps.ffprobePath) {
          durationSeconds = await probeVideoDurationSeconds(
            caps.ffprobePath,
            resolvedInput,
            { runner, signal },
          ).catch(() => null);
        }
      }

      const tempOutput = join(
        outputDir,
        `.kfw-frame-${randomUUID()}${extname(resolvedOutput) || ".png"}`,
      );
      try {
        const args = buildExtractFrameArgs({
          inputPath: resolvedInput,
          outputPath: tempOutput,
          mode: input.mode,
          timestampSeconds: input.timestampSeconds,
          durationSeconds,
        });
        const limits = resolveLimits(input.limits);
        await runner({
          binaryPath: ffmpegPath,
          args,
          timeoutMs: limits.timeoutMs,
          signal,
        });
        const sizeBytes = await commitStagedFile(
          tempOutput,
          resolvedOutput,
          overwrite,
          signal,
        );
        const resolvedTimestamp =
          input.mode === "first"
            ? 0
            : input.mode === "timestamp"
              ? (input.timestampSeconds ?? 0)
              : durationSeconds !== null
                ? Math.max(
                    0,
                    Number(
                      (
                        durationSeconds -
                        MEDIA_PROCESS_CONFIG.lastFrameSeekOffsetSeconds
                      ).toFixed(3),
                    ),
                  )
                : null;
        return {
          outputPath: resolvedOutput,
          mode: input.mode,
          timestampSeconds: resolvedTimestamp,
          sizeBytes,
        };
      } finally {
        await unlink(tempOutput).catch(() => undefined);
      }
    },

    async detectScenes(authority, input, signal) {
      const threshold =
        input.threshold ?? MEDIA_PROCESS_CONFIG.defaultSceneThreshold;
      if (
        !Number.isFinite(threshold) ||
        threshold < MEDIA_PROCESS_CONFIG.minSceneThreshold ||
        threshold > MEDIA_PROCESS_CONFIG.maxSceneThreshold
      ) {
        throw new MediaProcessError(
          "invalid_input",
          `threshold 必须在 ${MEDIA_PROCESS_CONFIG.minSceneThreshold} 到 ${MEDIA_PROCESS_CONFIG.maxSceneThreshold} 之间。`,
          400,
        );
      }
      const limits = resolveLimits(input.limits);
      const maxScenes =
        input.maxScenes ??
        Math.min(MEDIA_PROCESS_CONFIG.defaultMaxSceneFrames, limits.maxFrames);
      if (
        !Number.isInteger(maxScenes) ||
        maxScenes < 1 ||
        maxScenes > limits.maxFrames
      ) {
        throw new MediaProcessError(
          "invalid_input",
          `maxScenes 必须是 1 到 ${limits.maxFrames} 之间的整数。`,
          400,
        );
      }

      const ffmpegPath = await requireFfmpeg({ ...probeOptions, signal });
      const resolvedInput = await resolveMediaPath(
        authority,
        input.inputPath,
        "read",
      );
      const resolvedOutputDir = await prepareMediaOutputDir(
        authority,
        input.outputDir,
      );

      const existingEntries = await readdir(resolvedOutputDir);
      const existingScenes = existingEntries.filter((name) =>
        /^scene_\d+\.png$/u.test(name),
      );
      if (existingScenes.length > 0 && input.overwrite !== true) {
        throw new MediaProcessError(
          "file_conflict",
          `输出目录中已存在 ${existingScenes.length} 个镜头截图（scene_*.png）。如需覆盖请设置 overwrite=true。`,
          409,
        );
      }
      if (input.overwrite === true) {
        await Promise.all(
          existingScenes.map((name) =>
            unlink(join(resolvedOutputDir, name)).catch(() => undefined),
          ),
        );
      }

      const caps = await getCapabilities({ ...probeOptions, signal });
      const totalDurationSeconds = caps.ffprobePath
        ? await probeVideoDurationSeconds(caps.ffprobePath, resolvedInput, {
            runner,
            signal,
          }).catch(() => null)
        : null;

      const outputPattern = join(
        resolvedOutputDir,
        MEDIA_PROCESS_CONFIG.sceneFilenamePattern,
      );
      const args = buildDetectScenesArgs({
        inputPath: resolvedInput,
        outputPattern,
        threshold,
        maxScenes,
      });
      const { stderr } = await runner({
        binaryPath: ffmpegPath,
        args,
        timeoutMs: limits.timeoutMs,
        signal,
      });
      if (signal?.aborted) {
        const currentFiles = (await readdir(resolvedOutputDir)).filter((name) =>
          /^scene_\d+\.png$/u.test(name),
        );
        await Promise.all(
          currentFiles.map((name) =>
            unlink(join(resolvedOutputDir, name)).catch(() => undefined),
          ),
        );
        assertNotAborted(signal);
      }

      const generatedFiles = (await readdir(resolvedOutputDir))
        .filter((name) => /^scene_\d+\.png$/u.test(name))
        .sort((a, b) => a.localeCompare(b))
        .map((name) => join(resolvedOutputDir, name));

      const shots = parseSceneShowinfoOutput(
        stderr,
        generatedFiles,
        totalDurationSeconds,
      );

      return {
        outputDir: resolvedOutputDir,
        threshold,
        totalDurationSeconds,
        shots,
      };
    },

    async trimAndConcatClips(authority, input, signal) {
      const limits = resolveLimits(input.limits);
      validateClipSegments(input.clips, limits.maxClips);
      const ffmpegPath = await requireFfmpeg({ ...probeOptions, signal });

      const resolvedClips: Array<{
        inputPath: string;
        startSeconds?: number | undefined;
        endSeconds?: number | undefined;
        durationSeconds?: number | undefined;
      }> = [];
      for (const clip of input.clips) {
        const resolvedClipPath = await resolveMediaPath(
          authority,
          clip.inputPath,
          "read",
        );
        resolvedClips.push({
          inputPath: resolvedClipPath,
          startSeconds: clip.startSeconds,
          endSeconds: clip.endSeconds,
          durationSeconds: clip.durationSeconds,
        });
      }

      const overwrite = input.overwrite === true;
      const { resolvedOutput, outputDir } = await prepareMediaOutputPath(
        authority,
        input.outputPath,
        overwrite,
      );

      const reencode = input.reencode === true;
      const outExt = extname(resolvedOutput) || ".mp4";
      const tempOutput = join(outputDir, `.kfw-clip-${randomUUID()}${outExt}`);
      const stagingDir =
        resolvedClips.length > 1
          ? await mkdtemp(join(tmpdir(), "kfw-media-concat-"))
          : null;

      try {
        if (resolvedClips.length === 1) {
          const single = resolvedClips[0];
          if (!single) {
            throw new MediaProcessError(
              "invalid_input",
              "缺少待裁剪的视频片段。",
              400,
            );
          }
          const args = buildTrimClipArgs({
            inputPath: single.inputPath,
            outputPath: tempOutput,
            startSeconds: single.startSeconds,
            endSeconds: single.endSeconds,
            durationSeconds: single.durationSeconds,
            reencode,
          });
          await runner({
            binaryPath: ffmpegPath,
            args,
            timeoutMs: limits.timeoutMs,
            signal,
          });
        } else if (stagingDir) {
          const listEntries: string[] = [];
          for (let i = 0; i < resolvedClips.length; i += 1) {
            const clip = resolvedClips[i];
            if (!clip) continue;
            // reencode=true 时固定使用 libx264+aac，若输入为 .webm 等不兼容容器必须使用兼容临时封装
            const segExt = reencode
              ? ".mp4"
              : extname(clip.inputPath) || outExt;
            const segName = `seg_${String(i).padStart(4, "0")}${segExt}`;
            const segPath = join(stagingDir, segName);
            const trimArgs = buildTrimClipArgs({
              inputPath: clip.inputPath,
              outputPath: segPath,
              startSeconds: clip.startSeconds,
              endSeconds: clip.endSeconds,
              durationSeconds: clip.durationSeconds,
              reencode,
            });
            await runner({
              binaryPath: ffmpegPath,
              args: trimArgs,
              timeoutMs: limits.timeoutMs,
              signal,
            });
            listEntries.push(`file '${segName}'`);
          }
          const listFilePath = join(stagingDir, "concat.txt");
          await writeFile(listFilePath, `${listEntries.join("\n")}\n`, "utf8");
          const concatArgs = buildConcatDemuxerArgs({
            listFilePath,
            outputPath: tempOutput,
            reencode: false,
          });
          await runner({
            binaryPath: ffmpegPath,
            args: concatArgs,
            timeoutMs: limits.timeoutMs,
            signal,
          });
        }

        const sizeBytes = await commitStagedFile(
          tempOutput,
          resolvedOutput,
          overwrite,
          signal,
        );
        return {
          outputPath: resolvedOutput,
          clipCount: resolvedClips.length,
          reencoded: reencode,
          sizeBytes,
        };
      } finally {
        await unlink(tempOutput).catch(() => undefined);
        if (stagingDir) {
          await rm(stagingDir, { recursive: true, force: true }).catch(
            () => undefined,
          );
        }
      }
    },

    async extractAudioTrack(authority, input, signal) {
      const ffmpegPath = await requireFfmpeg({ ...probeOptions, signal });
      const resolvedInput = await resolveMediaPath(
        authority,
        input.inputPath,
        "read",
      );
      const overwrite = input.overwrite === true;
      const format = resolveAudioFormat(
        await resolveMediaPath(authority, input.outputPath, "write"),
        input.format,
      );
      const { resolvedOutput, outputDir } = await prepareMediaOutputPath(
        authority,
        input.outputPath,
        overwrite,
      );

      const tempOutput = join(
        outputDir,
        `.kfw-audio-${randomUUID()}.${format}`,
      );
      try {
        const args = buildExtractAudioArgs({
          inputPath: resolvedInput,
          outputPath: tempOutput,
          format,
        });
        const limits = resolveLimits(input.limits);
        await runner({
          binaryPath: ffmpegPath,
          args,
          timeoutMs: limits.timeoutMs,
          signal,
        });
        const sizeBytes = await commitStagedFile(
          tempOutput,
          resolvedOutput,
          overwrite,
          signal,
        );
        return {
          outputPath: resolvedOutput,
          format,
          sizeBytes,
        };
      } finally {
        await unlink(tempOutput).catch(() => undefined);
      }
    },
  };
}
