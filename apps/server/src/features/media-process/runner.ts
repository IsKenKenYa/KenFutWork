import { execFile as nodeExecFile } from "node:child_process";
import { lstat, realpath, stat } from "node:fs/promises";
import { basename, dirname, isAbsolute, resolve, sep } from "node:path";
import type { ExecutionScopeHandle } from "../execution/scope-service.js";
import { MEDIA_PROCESS_CONFIG, MediaProcessError } from "./config.js";

export type MediaPathMode = "read" | "write" | "dir" | "write_dir";

export type MediaPathAuthority =
  | { kind: "root"; rootDir: string }
  | { kind: "scope"; scopeHandle: ExecutionScopeHandle };

export interface MediaCommandRequest {
  binaryPath: string;
  args: readonly string[];
  cwd?: string | undefined;
  timeoutMs?: number | undefined;
  signal?: AbortSignal | undefined;
  env?: NodeJS.ProcessEnv | undefined;
}

export interface MediaCommandResult {
  stdout: string;
  stderr: string;
}

export type MediaCommandRunner = (
  request: MediaCommandRequest,
) => Promise<MediaCommandResult>;

function isErrnoCode(error: unknown, code: string): boolean {
  return Boolean(
    error &&
      typeof error === "object" &&
      "code" in error &&
      (error as { code?: unknown }).code === code,
  );
}

function isWithinCanonicalRoot(
  canonicalRoot: string,
  canonicalTarget: string,
  allowRootItself: boolean,
): boolean {
  if (allowRootItself && canonicalTarget === canonicalRoot) {
    return true;
  }
  const prefix = canonicalRoot.endsWith(sep)
    ? canonicalRoot
    : `${canonicalRoot}${sep}`;
  return canonicalTarget.startsWith(prefix);
}

function validateRawPathInput(rawPath: string): string {
  if (!rawPath?.trim()) {
    throw new MediaProcessError("invalid_path", "媒体文件路径不能为空。", 400);
  }
  if (rawPath.includes("\0")) {
    throw new MediaProcessError(
      "invalid_path",
      "媒体文件路径包含非法空字符。",
      400,
    );
  }
  return rawPath.trim();
}

async function canonicalizeRootDirectory(rootDir: string): Promise<string> {
  if (!rootDir?.trim() || !isAbsolute(rootDir)) {
    throw new MediaProcessError(
      "scope_unavailable",
      "媒体处理的授权工作目录必须是有效的绝对路径。",
      403,
    );
  }
  let canonicalRoot: string;
  try {
    canonicalRoot = await realpath(rootDir);
  } catch (error) {
    if (isErrnoCode(error, "ENOENT")) {
      throw new MediaProcessError(
        "scope_unavailable",
        `授权工作目录不存在：${rootDir}`,
        403,
      );
    }
    throw error;
  }
  const info = await stat(canonicalRoot);
  if (!info.isDirectory()) {
    throw new MediaProcessError(
      "scope_unavailable",
      `授权工作目录不是文件夹：${rootDir}`,
      403,
    );
  }
  return canonicalRoot;
}

/** 沿最近存在的父目录解析待写入路径，拒绝指向失效或越界符号链接。 */
async function canonicalizeWriteTarget(candidate: string): Promise<string> {
  let cursor = candidate;
  const suffix: string[] = [];
  while (true) {
    try {
      const resolvedAncestor = await realpath(cursor);
      return resolve(resolvedAncestor, ...suffix);
    } catch (error) {
      if (!isErrnoCode(error, "ENOENT")) {
        throw error;
      }
      const existing = await lstat(cursor).catch((statErr: unknown) => {
        if (isErrnoCode(statErr, "ENOENT")) return null;
        throw statErr;
      });
      if (existing) {
        throw new MediaProcessError(
          "invalid_path",
          "目标路径包含失效符号链接，拒绝写入。",
          400,
        );
      }
      const parent = dirname(cursor);
      if (parent === cursor) {
        throw error;
      }
      suffix.unshift(basename(cursor));
      cursor = parent;
    }
  }
}

/**
 * 基于 `realpath` 严格校验路径边界，防止 `../` 与符号链接逃逸到授权目录外。
 */
export async function resolveBoundedPath(
  rootDir: string,
  targetPath: string,
  mode: MediaPathMode,
): Promise<string> {
  const trimmed = validateRawPathInput(targetPath);
  const canonicalRoot = await canonicalizeRootDirectory(rootDir);
  const candidate = isAbsolute(trimmed)
    ? resolve(trimmed)
    : resolve(canonicalRoot, trimmed);

  if (mode === "read" || mode === "dir") {
    let canonicalTarget: string;
    try {
      canonicalTarget = await realpath(candidate);
    } catch (error) {
      if (isErrnoCode(error, "ENOENT")) {
        throw new MediaProcessError(
          "file_not_found",
          `找不到目标路径：${trimmed}`,
          404,
        );
      }
      throw error;
    }
    const allowRoot = mode === "dir";
    if (!isWithinCanonicalRoot(canonicalRoot, canonicalTarget, allowRoot)) {
      throw new MediaProcessError(
        "path_outside_root",
        `路径超出授权工作目录边界：${trimmed}`,
        403,
      );
    }
    const info = await stat(canonicalTarget);
    if (mode === "read" && !info.isFile()) {
      throw new MediaProcessError(
        "invalid_path",
        `输入路径不是常规文件：${trimmed}`,
        400,
      );
    }
    if (mode === "dir" && !info.isDirectory()) {
      throw new MediaProcessError(
        "invalid_path",
        `路径不是文件夹：${trimmed}`,
        400,
      );
    }
    return canonicalTarget;
  }

  const canonicalTarget = await canonicalizeWriteTarget(candidate);
  const allowRoot = mode === "write_dir";
  if (!isWithinCanonicalRoot(canonicalRoot, canonicalTarget, allowRoot)) {
    throw new MediaProcessError(
      "path_outside_root",
      `输出路径超出授权工作目录边界：${trimmed}`,
      403,
    );
  }
  return canonicalTarget;
}

/** 根据调用上下文（Task ExecutionScopeHandle 或项目根目录）解析并校验路径。 */
export async function resolveMediaPath(
  authority: MediaPathAuthority,
  targetPath: string,
  mode: MediaPathMode,
): Promise<string> {
  if (authority.kind === "root") {
    return resolveBoundedPath(authority.rootDir, targetPath, mode);
  }

  const trimmed = validateRawPathInput(targetPath);
  const operation = mode === "read" || mode === "dir" ? "read" : "write";
  let resolved: string;
  try {
    resolved = await authority.scopeHandle.resolvePath(trimmed, operation);
  } catch (error) {
    const statusCode =
      error &&
      typeof error === "object" &&
      "statusCode" in error &&
      typeof error.statusCode === "number"
        ? error.statusCode
        : 403;
    const message =
      error instanceof Error ? error.message : "路径超出当前 Task 授权范围。";
    throw new MediaProcessError(
      statusCode === 400 ? "invalid_path" : "path_outside_root",
      message,
      statusCode,
    );
  }

  if (mode === "read") {
    const info = await stat(resolved).catch((error: unknown) => {
      if (isErrnoCode(error, "ENOENT")) {
        throw new MediaProcessError(
          "file_not_found",
          `找不到输入文件：${trimmed}`,
          404,
        );
      }
      throw error;
    });
    if (!info.isFile()) {
      throw new MediaProcessError(
        "invalid_path",
        `输入路径不是常规文件：${trimmed}`,
        400,
      );
    }
  } else if (mode === "dir") {
    const info = await stat(resolved).catch((error: unknown) => {
      if (isErrnoCode(error, "ENOENT")) {
        throw new MediaProcessError(
          "file_not_found",
          `找不到目标目录：${trimmed}`,
          404,
        );
      }
      throw error;
    });
    if (!info.isDirectory()) {
      throw new MediaProcessError(
        "invalid_path",
        `目标路径不是文件夹：${trimmed}`,
        400,
      );
    }
  }
  return resolved;
}

function clampTimeoutMs(timeoutMs: number | undefined): number {
  if (
    timeoutMs === undefined ||
    !Number.isFinite(timeoutMs) ||
    timeoutMs <= 0
  ) {
    return MEDIA_PROCESS_CONFIG.defaultExecutionTimeoutMs;
  }
  return Math.min(
    MEDIA_PROCESS_CONFIG.maxExecutionTimeoutMs,
    Math.trunc(timeoutMs),
  );
}

function truncateTail(text: string, maxBytes: number): string {
  const buf = Buffer.from(text, "utf8");
  if (buf.byteLength <= maxBytes) return text;
  return buf.subarray(buf.byteLength - maxBytes).toString("utf8");
}

/**
 * 受控子进程执行器：强制 `shell: false`、有界 stdout/stderr、超时与 AbortSignal 取消。
 */
export function runMediaCommand(
  request: MediaCommandRequest,
): Promise<MediaCommandResult> {
  if (request.signal?.aborted) {
    return Promise.reject(
      new MediaProcessError("execution_aborted", "媒体处理任务已取消。", 499),
    );
  }

  const timeoutMs = clampTimeoutMs(request.timeoutMs);

  return new Promise((resolvePromise, rejectPromise) => {
    nodeExecFile(
      request.binaryPath,
      [...request.args],
      {
        shell: false,
        timeout: timeoutMs,
        maxBuffer: MEDIA_PROCESS_CONFIG.maxOutputBytes,
        windowsHide: true,
        ...(request.cwd ? { cwd: request.cwd } : {}),
        ...(request.signal ? { signal: request.signal } : {}),
        ...(request.env ? { env: request.env } : {}),
      },
      (error, stdout, stderr) => {
        const safeStdout = typeof stdout === "string" ? stdout : "";
        const safeStderr = truncateTail(
          typeof stderr === "string" ? stderr : "",
          MEDIA_PROCESS_CONFIG.maxStderrBytes,
        );

        if (!error) {
          resolvePromise({ stdout: safeStdout, stderr: safeStderr });
          return;
        }

        if (request.signal?.aborted || error.name === "AbortError") {
          rejectPromise(
            new MediaProcessError(
              "execution_aborted",
              "媒体处理任务已被取消。",
              499,
            ),
          );
          return;
        }

        if (isErrnoCode(error, "ENOENT")) {
          rejectPromise(
            new MediaProcessError(
              "ffmpeg_unavailable",
              `找不到可执行文件：${request.binaryPath}。${MEDIA_PROCESS_CONFIG.installHint}`,
              503,
            ),
          );
          return;
        }

        const execError = error as NodeJS.ErrnoException & {
          killed?: boolean;
          signal?: NodeJS.Signals | null;
        };
        if (execError.killed && execError.signal === "SIGTERM") {
          rejectPromise(
            new MediaProcessError(
              "execution_timeout",
              `媒体处理执行超时（超过 ${timeoutMs} ms）。`,
              504,
            ),
          );
          return;
        }

        const detail =
          safeStderr
            .split(/\r?\n/u)
            .map((line) => line.trim())
            .filter((line) => line.length > 0)
            .slice(-5)
            .join(" | ") || error.message;

        rejectPromise(
          new MediaProcessError(
            "execution_failed",
            `媒体处理命令执行失败：${detail}`,
            422,
          ),
        );
      },
    );
  });
}

/** 使用 ffprobe 解析视频总时长（秒）；无法读取时返回 null。 */
export async function probeVideoDurationSeconds(
  ffprobePath: string,
  inputPath: string,
  options: {
    runner?: MediaCommandRunner | undefined;
    timeoutMs?: number | undefined;
    signal?: AbortSignal | undefined;
  } = {},
): Promise<number | null> {
  const runner = options.runner ?? runMediaCommand;
  const { stdout } = await runner({
    binaryPath: ffprobePath,
    args: [
      "-v",
      "error",
      "-show_entries",
      "format=duration",
      "-of",
      "default=noprint_wrappers=1:nokey=1",
      inputPath,
    ],
    timeoutMs: options.timeoutMs ?? MEDIA_PROCESS_CONFIG.probeTimeoutMs,
    signal: options.signal,
  });
  const parsed = Number.parseFloat(stdout.trim());
  if (!Number.isFinite(parsed) || parsed < 0) {
    return null;
  }
  return parsed;
}

/** 使用 ffprobe 探测媒体文件是否包含音轨；探测失败时返回 null。 */
export async function probeHasAudioStream(
  ffprobePath: string,
  inputPath: string,
  options: {
    runner?: MediaCommandRunner | undefined;
    timeoutMs?: number | undefined;
    signal?: AbortSignal | undefined;
  } = {},
): Promise<boolean | null> {
  const runner = options.runner ?? runMediaCommand;
  try {
    const { stdout } = await runner({
      binaryPath: ffprobePath,
      args: [
        "-v",
        "error",
        "-select_streams",
        "a:0",
        "-show_entries",
        "stream=codec_type",
        "-of",
        "default=noprint_wrappers=1:nokey=1",
        inputPath,
      ],
      timeoutMs: options.timeoutMs ?? MEDIA_PROCESS_CONFIG.probeTimeoutMs,
      signal: options.signal,
    });
    return stdout.trim() === "audio";
  } catch {
    return null;
  }
}
