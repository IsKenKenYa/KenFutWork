import type { Readable } from "node:stream";
import { Unzip, UnzipInflate, UnzipPassThrough } from "fflate";
import {
  createExtractorFromData,
  type FileHeader,
  UnrarError,
} from "node-unrar-js";
import { Parser as TarParser } from "tar";

export type ArchiveEntryType = "file" | "directory" | "other";

export type ArchiveReadErrorCode =
  | "invalid"
  | "too_large"
  | "entry_limit"
  | "empty"
  | "unsupported";

export class ArchiveReadError extends Error {
  readonly code: ArchiveReadErrorCode;

  constructor(
    code: ArchiveReadErrorCode,
    message: string,
    options?: ErrorOptions,
  ) {
    super(message, options);
    this.name = "ArchiveReadError";
    this.code = code;
  }
}

export interface ArchiveEntrySink {
  onData?(chunk: Buffer): void;
  onEnd?(): void;
}

export interface ReadArchiveInput {
  stream: Readable;
  signal?: AbortSignal;
  limits: {
    /** 解压后的总字节上限（按所有条目累计，包含被跳过的条目）。 */
    maxBytes: number;
    maxEntries: number;
  };
  /** 每条记录调用一次；返回消费对象即可接收文件内容，不返回则跳过内容。 */
  onEntry(entry: {
    path: string;
    type: ArchiveEntryType;
  }): ArchiveEntrySink | undefined;
  /** 读取到的原始上传字节（用于计算来源摘要）。 */
  onRawChunk?(chunk: Buffer): void;
}

export interface ReadArchiveResult {
  entryCount: number;
}

const ZIP_TAIL_BYTES = 65_558;
const UNREADABLE_ARCHIVE_MESSAGE = "压缩包无法解压，请确认压缩包完整。";
const UNSUPPORTED_ARCHIVE_MESSAGE =
  "不支持的压缩包格式，请使用 ZIP、RAR、TAR 或 TAR.GZ。";
const ENCRYPTED_ARCHIVE_MESSAGE = "不支持加密的压缩包。";
const EMPTY_ARCHIVE_MESSAGE = "压缩包为空。";

function zipSignatureOf(prefix: Buffer): boolean {
  if (prefix.length < 4) return false;
  return (
    prefix[0] === 0x50 &&
    prefix[1] === 0x4b &&
    ((prefix[2] === 0x03 && prefix[3] === 0x04) ||
      (prefix[2] === 0x05 && prefix[3] === 0x06))
  );
}

function rarSignatureOf(prefix: Buffer): boolean {
  if (prefix.length < 7) return false;
  return (
    prefix[0] === 0x52 &&
    prefix[1] === 0x61 &&
    prefix[2] === 0x72 &&
    prefix[3] === 0x21 &&
    prefix[4] === 0x1a &&
    prefix[5] === 0x07 &&
    (prefix[6] === 0x00 || prefix[6] === 0x01)
  );
}

function looksLikeUnsupportedArchive(prefix: Buffer): boolean {
  if (
    prefix.length >= 3 &&
    prefix[0] === 0x42 &&
    prefix[1] === 0x5a &&
    prefix[2] === 0x68
  )
    return true; // bzip2 (BZh)
  if (
    prefix.length >= 4 &&
    prefix[0] === 0x37 &&
    prefix[1] === 0x7a &&
    prefix[2] === 0xbc &&
    prefix[3] === 0xaf
  )
    return true; // 7z
  if (
    prefix.length >= 4 &&
    prefix[0] === 0x28 &&
    prefix[1] === 0xb5 &&
    prefix[2] === 0x2f &&
    prefix[3] === 0xfd
  )
    return true; // zstd
  if (
    prefix.length >= 4 &&
    prefix[0] === 0xfd &&
    prefix[1] === 0x37 &&
    prefix[2] === 0x7a &&
    prefix[3] === 0x58
  )
    return true; // xz
  return false;
}

function hasCompleteZipCentralDirectory(tail: Buffer): boolean {
  if (tail.length < 22) return false;
  for (let index = tail.length - 22; index >= 0; index -= 1) {
    if (tail.readUInt32LE(index) !== 0x06054b50) continue;
    const commentLength = tail.readUInt16LE(index + 20);
    if (index + 22 + commentLength === tail.length) return true;
  }
  return false;
}

function tooLargeError(limits: ReadArchiveInput["limits"]): ArchiveReadError {
  return new ArchiveReadError(
    "too_large",
    `压缩包解压后超过 ${Math.round(limits.maxBytes / 1_048_576)} MB 上限。`,
  );
}

function entryLimitError(limits: ReadArchiveInput["limits"]): ArchiveReadError {
  return new ArchiveReadError(
    "entry_limit",
    `压缩包条目数量超过 ${limits.maxEntries} 个上限。`,
  );
}

function invalidArchiveError(cause?: unknown): ArchiveReadError {
  return new ArchiveReadError("invalid", UNREADABLE_ARCHIVE_MESSAGE, {
    ...(cause !== undefined ? { cause } : {}),
  });
}

function toBuffer(chunk: unknown): Buffer {
  if (Buffer.isBuffer(chunk)) return chunk;
  if (chunk instanceof Uint8Array) return Buffer.from(chunk);
  throw new TypeError("压缩包上传流返回了非字节数据。");
}

async function* replayChunks(
  prefix: Buffer,
  iterator: AsyncIterator<unknown>,
  input: ReadArchiveInput,
): AsyncGenerator<Buffer> {
  yield prefix;
  while (true) {
    const next = await iterator.next();
    if (next.done) return;
    const chunk = toBuffer(next.value);
    if (chunk.length === 0) continue;
    input.onRawChunk?.(chunk);
    yield chunk;
  }
}

async function readZipArchive(
  input: ReadArchiveInput,
  chunks: AsyncGenerator<Buffer>,
): Promise<ReadArchiveResult> {
  let failure: Error | undefined;
  let entryCount = 0;
  let totalBytes = 0;
  let openEntries = 0;
  let tail: Buffer = Buffer.alloc(0);
  const appendTail = (bytes: Buffer) => {
    const combined = tail.length > 0 ? Buffer.concat([tail, bytes]) : bytes;
    tail =
      combined.length > ZIP_TAIL_BYTES
        ? Buffer.from(combined.subarray(combined.length - ZIP_TAIL_BYTES))
        : combined;
  };
  const fail = (error: unknown) => {
    if (!failure)
      failure = error instanceof Error ? error : new Error(String(error));
  };

  const unzip = new Unzip((file) => {
    if (failure) return;
    try {
      entryCount += 1;
      if (entryCount > input.limits.maxEntries) {
        throw entryLimitError(input.limits);
      }
      const rawName = file.name.replaceAll("\\", "/");
      const type: ArchiveEntryType = rawName.endsWith("/")
        ? "directory"
        : "file";
      const sink = input.onEntry({ path: rawName, type });
      openEntries += 1;
      file.ondata = (error, data, final) => {
        if (failure) return;
        if (error) {
          fail(invalidArchiveError(error));
          try {
            file.terminate();
          } catch {
            // 解码器已退出时终止无需处理。
          }
          return;
        }
        try {
          if (data.byteLength > 0) {
            totalBytes += data.byteLength;
            if (totalBytes > input.limits.maxBytes)
              throw tooLargeError(input.limits);
            sink?.onData?.(Buffer.from(data));
          }
          if (final) {
            openEntries -= 1;
            sink?.onEnd?.();
          }
        } catch (caught) {
          fail(caught);
          try {
            file.terminate();
          } catch {
            // 解码器已退出时终止无需处理。
          }
        }
      };
      file.start();
    } catch (caught) {
      fail(caught);
      try {
        file.terminate();
      } catch {
        // 解码器已退出时终止无需处理。
      }
    }
  });
  unzip.register(UnzipInflate);
  unzip.register(UnzipPassThrough);

  try {
    for await (const chunk of chunks) {
      if (failure) break;
      appendTail(chunk);
      unzip.push(
        new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.byteLength),
        false,
      );
    }
    if (failure) throw failure;
    if (!hasCompleteZipCentralDirectory(tail)) {
      throw invalidArchiveError();
    }
    unzip.push(new Uint8Array(0), true);
    if (failure) throw failure;
    if (openEntries > 0) throw invalidArchiveError();
    return { entryCount };
  } catch (error) {
    if (failure) throw failure;
    if (error instanceof ArchiveReadError) throw error;
    throw invalidArchiveError(error);
  }
}

async function readTarArchive(
  input: ReadArchiveInput,
  chunks: AsyncGenerator<Buffer>,
): Promise<ReadArchiveResult> {
  let failure: Error | undefined;
  let parserError: unknown;
  let parserEnded = false;
  let entryCount = 0;
  let totalBytes = 0;
  let resolveParser!: () => void;
  const parserDone = new Promise<void>((resolve) => {
    resolveParser = resolve;
  });

  let parser: TarParser;
  const fail = (error: unknown) => {
    if (failure) return;
    failure = error instanceof Error ? error : new Error(String(error));
    try {
      parser.abort(failure);
    } catch {
      // 解压器已退出时的中止失败无需处理，失败原因仍在主循环里抛出。
    }
  };

  parser = new TarParser({
    strict: true,
    brotli: false,
    zstd: false,
    maxDecompressionRatio: Number.POSITIVE_INFINITY,
    onReadEntry(entry) {
      if (failure) {
        entry.resume();
        return;
      }
      try {
        entryCount += 1;
        if (entryCount > input.limits.maxEntries) {
          throw entryLimitError(input.limits);
        }
        const type: ArchiveEntryType =
          entry.type === "Directory"
            ? "directory"
            : entry.type === "File"
              ? "file"
              : "other";
        const sink = input.onEntry({ path: entry.path, type });
        entry.on("data", (chunk: Buffer) => {
          if (failure) return;
          try {
            totalBytes += chunk.byteLength;
            if (totalBytes > input.limits.maxBytes)
              throw tooLargeError(input.limits);
            sink?.onData?.(Buffer.from(chunk));
          } catch (caught) {
            fail(caught);
          }
        });
        entry.on("end", () => {
          if (failure) return;
          try {
            sink?.onEnd?.();
          } catch (caught) {
            fail(caught);
          }
        });
        entry.on("error", (error: unknown) => fail(error));
      } catch (caught) {
        fail(caught);
        try {
          entry.resume();
        } catch {
          // 解析器已中止时无需再恢复条目流。
        }
      }
    },
  });
  parser.on("error", (error: unknown) => {
    parserError ??= error;
    resolveParser();
  });
  parser.on("warn", (code: string, message: string | Error) => {
    if (code === "TAR_ABORT") return;
    parserError ??= invalidArchiveError(message);
    resolveParser();
  });
  parser.on("end", () => {
    parserEnded = true;
    resolveParser();
  });

  const waitDrain = async () => {
    if (failure || parserError || parserEnded) return;
    await new Promise<void>((resolve) => {
      const done = () => {
        parser.off("drain", done);
        parser.off("error", done);
        parser.off("end", done);
        resolve();
      };
      parser.once("drain", done);
      parser.once("error", done);
      parser.once("end", done);
    });
  };

  try {
    for await (const chunk of chunks) {
      if (failure || parserError) break;
      const written = parser.write(chunk);
      if (!written) await waitDrain();
    }
    if (failure) throw failure;
    if (parserError === undefined) {
      parser.end();
      await parserDone;
    }
    if (failure) throw failure;
    if (parserError !== undefined) throw parserError;
    return { entryCount };
  } catch (error) {
    if (failure) throw failure;
    if (error instanceof ArchiveReadError) throw error;
    throw invalidArchiveError(error);
  }
}

function mapRarReadError(error: unknown, input: ReadArchiveInput): Error {
  if (error instanceof ArchiveReadError) return error;
  if (
    error instanceof UnrarError &&
    (error.reason === "ERAR_MISSING_PASSWORD" ||
      error.reason === "ERAR_BAD_PASSWORD")
  ) {
    return new ArchiveReadError("unsupported", ENCRYPTED_ARCHIVE_MESSAGE, {
      cause: error,
    });
  }
  if (error instanceof UnrarError && error.reason === "ERAR_NO_MEMORY") {
    return tooLargeError(input.limits);
  }
  return invalidArchiveError(error);
}

async function readRarArchive(
  input: ReadArchiveInput,
  chunks: AsyncGenerator<Buffer>,
): Promise<ReadArchiveResult> {
  const parts: Buffer[] = [];
  for await (const chunk of chunks) {
    if (input.signal?.aborted) {
      throw input.signal.reason ?? new Error("压缩包读取已中止。");
    }
    parts.push(chunk);
  }
  if (input.signal?.aborted) {
    throw input.signal.reason ?? new Error("压缩包读取已中止。");
  }
  const archive = Buffer.concat(parts);
  const data = archive.buffer.slice(
    archive.byteOffset,
    archive.byteOffset + archive.byteLength,
  );
  let extractor: Awaited<ReturnType<typeof createExtractorFromData>>;
  const headers: FileHeader[] = [];
  let entryCount = 0;
  let declaredBytes = 0;
  let tooManyEntries = false;
  let tooLarge = false;
  let encrypted = false;
  try {
    extractor = await createExtractorFromData({ data });
    const list = extractor.getFileList();
    for (const header of list.fileHeaders) {
      entryCount += 1;
      if (entryCount > input.limits.maxEntries) {
        tooManyEntries = true;
        continue;
      }
      headers.push(header);
      declaredBytes += header.unpSize;
      if (declaredBytes > input.limits.maxBytes) tooLarge = true;
      if (header.flags.encrypted) encrypted = true;
    }
  } catch (error) {
    throw mapRarReadError(error, input);
  }
  if (tooManyEntries) throw entryLimitError(input.limits);
  if (tooLarge) throw tooLargeError(input.limits);
  if (encrypted) {
    throw new ArchiveReadError("unsupported", ENCRYPTED_ARCHIVE_MESSAGE);
  }
  if (input.signal?.aborted) {
    throw input.signal.reason ?? new Error("压缩包读取已中止。");
  }
  const sinksByIndex: Array<ArchiveEntrySink | undefined> = [];
  for (const header of headers) {
    const type: ArchiveEntryType = header.flags.directory
      ? "directory"
      : "file";
    const sink = input.onEntry({
      path: header.name.replaceAll("\\", "/"),
      type,
    });
    sinksByIndex.push(type === "file" ? sink : undefined);
  }
  if (!sinksByIndex.some((sink) => sink !== undefined)) {
    return { entryCount };
  }

  const pendingSinks: ArchiveEntrySink[] = [];
  let predicateIndex = 0;
  let skipRemaining = false;
  let failure: Error | undefined;
  let totalBytes = 0;
  let extracted: ReturnType<typeof extractor.extract>;
  try {
    extracted = extractor.extract({
      files: () => {
        const index = predicateIndex;
        predicateIndex += 1;
        if (skipRemaining) return false;
        const sink = sinksByIndex[index];
        if (!sink) return false;
        pendingSinks.push(sink);
        return true;
      },
    });
  } catch (error) {
    throw mapRarReadError(error, input);
  }
  try {
    for (const file of extracted.files) {
      if (failure) continue;
      if (input.signal?.aborted) {
        failure =
          input.signal.reason instanceof Error
            ? input.signal.reason
            : new Error("压缩包读取已中止。");
        skipRemaining = true;
        continue;
      }
      const sink = pendingSinks.shift();
      const content = file.extraction;
      if (!sink || !content) {
        failure = invalidArchiveError();
        skipRemaining = true;
        continue;
      }
      totalBytes += content.byteLength;
      if (totalBytes > input.limits.maxBytes) {
        failure = tooLargeError(input.limits);
        skipRemaining = true;
        continue;
      }
      try {
        if (content.byteLength > 0) sink.onData?.(Buffer.from(content));
        sink.onEnd?.();
      } catch (error) {
        failure = error instanceof Error ? error : new Error(String(error));
        skipRemaining = true;
      }
    }
  } catch (error) {
    if (failure) throw failure;
    throw mapRarReadError(error, input);
  }
  if (failure) throw failure;
  return { entryCount };
}

/**
 * 读取上传的压缩包（ZIP / RAR / TAR / TAR.GZ）。
 *
 * 只做格式识别、解压与总量/条目预算；路径语义、文件过滤与落盘由调用方处理。
 */
export async function readArchive(
  input: ReadArchiveInput,
): Promise<ReadArchiveResult> {
  if (input.signal?.aborted) {
    throw input.signal.reason ?? new Error("压缩包读取已中止。");
  }
  const iterator = input.stream[Symbol.asyncIterator]();
  const onAbort = () => {
    try {
      input.stream.destroy(
        input.signal?.reason ?? new Error("压缩包读取已中止。"),
      );
    } catch {
      // 流已关闭时无需重复销毁。
    }
  };
  input.signal?.addEventListener("abort", onAbort, { once: true });
  let prefix = Buffer.alloc(0);
  try {
    while (prefix.length < 7) {
      const next = await iterator.next();
      if (next.done) break;
      const chunk = toBuffer(next.value);
      if (chunk.length === 0) continue;
      input.onRawChunk?.(chunk);
      prefix = Buffer.concat([prefix, chunk]);
    }
    if (input.signal?.aborted) {
      throw input.signal.reason ?? new Error("压缩包读取已中止。");
    }
    if (prefix.length === 0) {
      throw new ArchiveReadError("empty", EMPTY_ARCHIVE_MESSAGE);
    }
    if (zipSignatureOf(prefix)) {
      return await readZipArchive(input, replayChunks(prefix, iterator, input));
    }
    if (rarSignatureOf(prefix)) {
      return await readRarArchive(input, replayChunks(prefix, iterator, input));
    }
    if (prefix.length < 7) {
      throw invalidArchiveError();
    }
    if (looksLikeUnsupportedArchive(prefix)) {
      throw new ArchiveReadError("unsupported", UNSUPPORTED_ARCHIVE_MESSAGE);
    }
    return await readTarArchive(input, replayChunks(prefix, iterator, input));
  } catch (error) {
    if (!input.stream.destroyed) input.stream.destroy();
    if (input.signal?.aborted) {
      throw input.signal.reason ?? error;
    }
    throw error;
  } finally {
    input.signal?.removeEventListener("abort", onAbort);
  }
}
