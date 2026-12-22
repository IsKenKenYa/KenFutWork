import { createHash } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Readable } from "node:stream";
import { ArchiveReadError, readArchive } from "../../utils/archive-reader.js";
import {
  classifyArchiveEntryPath,
  SkillImportSourceError,
  type SkillImportSourceLimits,
} from "./import-source-support.js";

const UNREADABLE_ARCHIVE_MESSAGE = "压缩包无法解压，请确认压缩包完整。";

function withCause(
  message: string,
  statusCode: number,
  cause: unknown,
): SkillImportSourceError {
  return new SkillImportSourceError(message, statusCode, { cause });
}

function isPayloadTooLarge(error: unknown): boolean {
  return (error as { statusCode?: unknown }).statusCode === 413;
}

/**
 * 把上传的压缩包流（ZIP、TAR、TAR.GZ、TAR.BR、TAR.ZST）解进 `destination`，
 * 边解边按预算计数。
 *
 * 每个条目都解压并计入字节预算：被跳过的条目同样消耗处理器时间，
 * 预算必须按真实解压量计算。来源标识取压缩包内容的 SHA-256，
 * 同一个包再次上传得到同一个标识，导入回执据此识别重复导入。
 */
export async function extractZipSource(input: {
  stream: Readable;
  fileName?: string;
  destination: string;
  limits: SkillImportSourceLimits;
  signal: AbortSignal;
}): Promise<{ sourceKey: string; fileCount: number; skippedEntries: number }> {
  const hash = createHash("sha256");
  let skippedEntries = 0;
  let fileCount = 0;
  try {
    await readArchive({
      stream: input.stream,
      ...(input.fileName ? { fileName: input.fileName } : {}),
      signal: input.signal,
      limits: {
        maxBytes: input.limits.maxBytes,
        maxEntries: input.limits.maxEntries,
      },
      onRawChunk: (chunk) => {
        hash.update(chunk);
      },
      onEntry: (entry) => {
        const rawName =
          entry.type === "directory" && !entry.path.endsWith("/")
            ? `${entry.path}/`
            : entry.path;
        const classified = classifyArchiveEntryPath(rawName, {
          backslashIsSeparator: true,
          destination: input.destination,
        });
        if (classified.kind === "skipped") {
          skippedEntries += 1;
          return;
        }
        if (entry.type === "other") {
          skippedEntries += 1;
          return;
        }
        if (classified.kind === "directory") {
          mkdirSync(join(input.destination, ...classified.path.split("/")), {
            recursive: true,
          });
          return;
        }
        const target = join(input.destination, ...classified.path.split("/"));
        const parts: Buffer[] = [];
        return {
          onData(chunk) {
            parts.push(chunk);
          },
          onEnd() {
            mkdirSync(dirname(target), { recursive: true });
            writeFileSync(target, Buffer.concat(parts));
            fileCount += 1;
          },
        };
      },
    });
  } catch (error) {
    if (input.signal.aborted) throw input.signal.reason;
    if (error instanceof SkillImportSourceError) throw error;
    if (error instanceof ArchiveReadError) {
      if (error.code === "too_large") {
        throw new SkillImportSourceError(
          `来源解压后超过 ${Math.round(input.limits.maxBytes / 1_048_576)} MB 上限。`,
          413,
          { cause: error },
        );
      }
      if (error.code === "entry_limit") {
        throw new SkillImportSourceError(
          `来源里的文件数超过 ${input.limits.maxEntries} 个上限。`,
          413,
          { cause: error },
        );
      }
      if (error.code === "unsupported") {
        throw new SkillImportSourceError(error.message, 400, { cause: error });
      }
      throw withCause(UNREADABLE_ARCHIVE_MESSAGE, 400, error);
    }
    if (isPayloadTooLarge(error)) {
      throw new SkillImportSourceError(
        `压缩包超过 ${Math.round(input.limits.maxBytes / 1_048_576)} MB 上限。`,
        413,
        { cause: error },
      );
    }
    throw withCause(UNREADABLE_ARCHIVE_MESSAGE, 400, error);
  }
  return {
    // 沿用历史前缀，让既有来源回执仍按同一摘要识别重复上传。
    sourceKey: `zip:sha256:${hash.digest("hex")}`,
    fileCount,
    skippedEntries,
  };
}
