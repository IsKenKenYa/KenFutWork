import { execFile as nodeExecFile } from "node:child_process";
import { constants as fsConstants } from "node:fs";
import { access, realpath, stat } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import { MEDIA_PROCESS_CONFIG, MediaProcessError } from "./config.js";

export interface MediaProcessCapabilities {
  available: boolean;
  ffmpegPath: string | null;
  ffprobePath: string | null;
  reason: string | null;
}

export type ProbeExecFileFn = (
  file: string,
  args: readonly string[],
  options: {
    timeoutMs: number;
    signal?: AbortSignal | undefined;
    env?: NodeJS.ProcessEnv | undefined;
  },
) => Promise<{ stdout: string; stderr: string }>;

export interface ProbeBinaryOptions {
  env?: NodeJS.ProcessEnv | undefined;
  platform?: NodeJS.Platform | undefined;
  execFileFn?: ProbeExecFileFn | undefined;
  signal?: AbortSignal | undefined;
}

type SingleProbeResult =
  | { ok: true; path: string }
  | { ok: false; reason: string };

function defaultProbeExecFile(
  file: string,
  args: readonly string[],
  options: {
    timeoutMs: number;
    signal?: AbortSignal | undefined;
    env?: NodeJS.ProcessEnv | undefined;
  },
): Promise<{ stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    nodeExecFile(
      file,
      [...args],
      {
        shell: false,
        timeout: options.timeoutMs,
        maxBuffer: MEDIA_PROCESS_CONFIG.maxStderrBytes,
        windowsHide: true,
        ...(options.signal ? { signal: options.signal } : {}),
        ...(options.env ? { env: options.env } : {}),
      },
      (error, stdout, stderr) => {
        if (error) {
          reject(error);
          return;
        }
        resolve({ stdout: stdout ?? "", stderr: stderr ?? "" });
      },
    );
  });
}

async function validateExecutableFile(
  candidatePath: string,
  platform: NodeJS.Platform,
): Promise<string | null> {
  if (!candidatePath.trim() || candidatePath.includes("\0")) return null;
  if (!isAbsolute(candidatePath)) return null;
  try {
    const canonical = await realpath(candidatePath);
    const info = await stat(canonical);
    if (!info.isFile()) return null;
    await access(
      canonical,
      platform === "win32" ? fsConstants.F_OK : fsConstants.X_OK,
    );
    return canonical;
  } catch {
    return null;
  }
}

async function probeViaWhich(
  binaryName: string,
  options: {
    platform: NodeJS.Platform;
    env: NodeJS.ProcessEnv;
    execFileFn: ProbeExecFileFn;
    signal?: AbortSignal | undefined;
  },
): Promise<string | null> {
  const whichCommand = options.platform === "win32" ? "where" : "which";
  try {
    const { stdout } = await options.execFileFn(whichCommand, [binaryName], {
      timeoutMs: MEDIA_PROCESS_CONFIG.probeTimeoutMs,
      signal: options.signal,
      env: options.env,
    });
    const lines = stdout
      .split(/\r?\n/u)
      .map((line) => line.trim())
      .filter((line) => line.length > 0);
    for (const line of lines) {
      const resolved = await validateExecutableFile(line, options.platform);
      if (resolved) return resolved;
    }
    return null;
  } catch (error) {
    if (options.signal?.aborted) throw error;
    return null;
  }
}

async function probeViaPathEnv(
  binaryName: string,
  platform: NodeJS.Platform,
  env: NodeJS.ProcessEnv,
): Promise<string | null> {
  const pathValue = env.PATH ?? "";
  const separator = platform === "win32" ? ";" : ":";
  const fileName =
    platform === "win32" && !binaryName.endsWith(".exe")
      ? `${binaryName}.exe`
      : binaryName;
  for (const dir of pathValue.split(separator)) {
    const trimmed = dir.trim();
    if (!trimmed || !isAbsolute(trimmed)) continue;
    const resolved = await validateExecutableFile(
      join(trimmed, fileName),
      platform,
    );
    if (resolved) return resolved;
  }
  return null;
}

async function probeBinary(
  binaryName: "ffmpeg" | "ffprobe",
  envKey: string,
  options: {
    platform: NodeJS.Platform;
    env: NodeJS.ProcessEnv;
    execFileFn: ProbeExecFileFn;
    signal?: AbortSignal | undefined;
  },
): Promise<SingleProbeResult> {
  const overrideRaw = options.env[envKey]?.trim();
  if (overrideRaw) {
    const resolvedOverride = await validateExecutableFile(
      overrideRaw,
      options.platform,
    );
    if (!resolvedOverride) {
      return {
        ok: false,
        reason: `环境变量 ${envKey} 指向的 ${binaryName} 路径不可用或不可执行：${overrideRaw}。请检查文件是否存在并具有可执行权限。`,
      };
    }
    return { ok: true, path: resolvedOverride };
  }

  const fromWhich = await probeViaWhich(binaryName, options);
  if (fromWhich) {
    return { ok: true, path: fromWhich };
  }

  const fromPath = await probeViaPathEnv(
    binaryName,
    options.platform,
    options.env,
  );
  if (fromPath) {
    return { ok: true, path: fromPath };
  }

  return {
    ok: false,
    reason: `未检测到系统 ${binaryName} 可执行文件（已检查 ${envKey} 与 PATH）。${MEDIA_PROCESS_CONFIG.installHint}`,
  };
}

/**
 * 动态探测系统 `ffmpeg` 与 `ffprobe` 可执行文件（不随包捆绑 GPL 二进制）。
 */
export async function getCapabilities(
  options: ProbeBinaryOptions = {},
): Promise<MediaProcessCapabilities> {
  const env = options.env ?? process.env;
  const platform = options.platform ?? process.platform;
  const execFileFn = options.execFileFn ?? defaultProbeExecFile;

  const [ffmpegResult, ffprobeResult] = await Promise.all([
    probeBinary("ffmpeg", MEDIA_PROCESS_CONFIG.envFfmpegPathKey, {
      platform,
      env,
      execFileFn,
      signal: options.signal,
    }),
    probeBinary("ffprobe", MEDIA_PROCESS_CONFIG.envFfprobePathKey, {
      platform,
      env,
      execFileFn,
      signal: options.signal,
    }),
  ]);

  const ffmpegPath = ffmpegResult.ok ? ffmpegResult.path : null;
  const ffprobePath = ffprobeResult.ok ? ffprobeResult.path : null;
  const available = ffmpegPath !== null && ffprobePath !== null;

  let reason: string | null = null;
  if (!ffmpegResult.ok && !ffprobeResult.ok) {
    reason = `未检测到系统 FFmpeg（ffmpeg 与 ffprobe 均不可用）。${MEDIA_PROCESS_CONFIG.installHint}`;
  } else if (!ffmpegResult.ok) {
    reason = ffmpegResult.reason;
  } else if (!ffprobeResult.ok) {
    reason = ffprobeResult.reason;
  }

  return {
    available,
    ffmpegPath,
    ffprobePath,
    reason,
  };
}

/** 确保系统 `ffmpeg` 可用，缺失时立即抛出中文错误（503）。 */
export async function requireFfmpeg(
  options: ProbeBinaryOptions = {},
): Promise<string> {
  const env = options.env ?? process.env;
  const platform = options.platform ?? process.platform;
  const execFileFn = options.execFileFn ?? defaultProbeExecFile;
  const result = await probeBinary(
    "ffmpeg",
    MEDIA_PROCESS_CONFIG.envFfmpegPathKey,
    {
      platform,
      env,
      execFileFn,
      signal: options.signal,
    },
  );
  if (!result.ok) {
    throw new MediaProcessError("ffmpeg_unavailable", result.reason, 503);
  }
  return result.path;
}

/** 确保系统 `ffprobe` 可用，缺失时立即抛出中文错误（503）。 */
export async function requireFfprobe(
  options: ProbeBinaryOptions = {},
): Promise<string> {
  const env = options.env ?? process.env;
  const platform = options.platform ?? process.platform;
  const execFileFn = options.execFileFn ?? defaultProbeExecFile;
  const result = await probeBinary(
    "ffprobe",
    MEDIA_PROCESS_CONFIG.envFfprobePathKey,
    {
      platform,
      env,
      execFileFn,
      signal: options.signal,
    },
  );
  if (!result.ok) {
    throw new MediaProcessError("ffprobe_unavailable", result.reason, 503);
  }
  return result.path;
}
