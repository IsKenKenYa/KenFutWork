import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import { extname } from "node:path";

import type { FastifyInstance } from "fastify";

import {
  resolveBlobPath,
  verifyBlobUrlSignature,
} from "../features/blob/providers/local-fs.js";
import {
  type BlobStore,
  HARNESS_CONTENT_BUCKET,
  LOCAL_PUBLIC_BUCKETS,
} from "../features/blob/types.js";

/**
 * 本地 blob 读取路由（仅 `KENFUTWORK_BLOB_DRIVER=local` 时挂载）。
 *
 * 桌面单用户形态下，`getPublicUrl` 指向这里；namespace策略优先于默认桶公开性。
 * 非公开对象要求有效签名
 * （`?exp=<秒>&sig=<hmac>`）——签名由 `local-fs` Provider 生成，密钥是
 * 数据目录内的独立 `blob-signing-key`，与上传侧同源。
 *
 * 路径经 `resolveBlobPath` 规范化并做前缀校验：拒绝 `..` 逃逸出对象根目录
 * （`bucket`/`path` 都来自 URL，属外部输入）。
 */
const CONTENT_TYPES: Record<string, string> = {
  ".avif": "image/avif",
  ".gif": "image/gif",
  ".jpeg": "image/jpeg",
  ".jpg": "image/jpeg",
  ".json": "application/json",
  ".md": "text/markdown",
  ".mp4": "video/mp4",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".txt": "text/plain",
  ".webm": "video/webm",
  ".webp": "image/webp",
};

export async function registerBlobRoutes(
  app: FastifyInstance,
  options: {
    rootDir: string;
    signingSecret: string;
    blob: BlobStore;
  },
): Promise<void> {
  app.get("/api/blobs/:bucket/*", async (request, reply) => {
    const { bucket } = request.params as { bucket: string };
    const objectPath = (request.params as Record<string, string>)["*"] ?? "";

    let namespace: ReturnType<BlobStore["resolveNamespace"]>;
    try {
      namespace = options.blob.resolveNamespace(bucket, objectPath);
    } catch {
      return reply.code(404).send({ error: "Object not found." });
    }
    if (bucket === HARNESS_CONTENT_BUCKET || namespace?.internalOnly) {
      return reply.code(404).send({ error: "Object not found." });
    }
    const isPublic = namespace
      ? namespace.publicRead
      : LOCAL_PUBLIC_BUCKETS.has(bucket);
    if (!isPublic) {
      const query = request.query as Record<string, string>;
      const authorized = verifyBlobUrlSignature({
        bucket,
        expiresAt: Number(query.exp),
        path: objectPath,
        signature: query.sig ?? "",
        signingSecret: options.signingSecret,
      });
      if (!authorized) {
        return reply.code(403).send({ error: "Invalid or expired signature." });
      }
    }

    // 局部缓存时长常量（非治理项）：项目素材与签名链接在同一时间桶内稳定，允许浏览器复用缓存并支持 ETag 协商。
    const cacheControl = isPublic
      ? "public, max-age=3600"
      : "private, max-age=3600";
    const ifNoneMatch = request.headers["if-none-match"];

    if (namespace) {
      try {
        const body = Buffer.from(await namespace.provider.download(objectPath));
        const etag = `W/"${body.byteLength}-${createHash("sha256").update(body).digest("hex").slice(0, 16)}"`;
        if (ifNoneMatch === etag) {
          return reply
            .code(304)
            .header("etag", etag)
            .header("cache-control", cacheControl)
            .send();
        }
        const contentType = await namespace.provider.contentType?.(objectPath);
        return reply
          .header("content-type", contentType ?? "application/octet-stream")
          .header("etag", etag)
          .header("cache-control", cacheControl)
          .send(body);
      } catch {
        return reply.code(404).send({ error: "Object not found." });
      }
    }

    let absolute: string;
    try {
      absolute = resolveBlobPath(options.rootDir, bucket, objectPath);
    } catch {
      // 越界路径按「不存在」处理：不回显内部路径信息
      return reply.code(404).send({ error: "Object not found." });
    }

    try {
      const info = await stat(absolute);
      if (!info.isFile()) {
        return reply.code(404).send({ error: "Object not found." });
      }
      const etag = `W/"${info.size}-${Math.trunc(info.mtimeMs)}"`;
      const contentType =
        CONTENT_TYPES[extname(absolute).toLowerCase()] ??
        "application/octet-stream";
      if (ifNoneMatch === etag) {
        return reply
          .code(304)
          .header("etag", etag)
          .header("cache-control", cacheControl)
          .send();
      }
      const rangeHeader = request.headers.range;
      // 弱 ETag 不满足 RFC 9110 §13.1.5 的 If-Range 强验证条件；带 If-Range 时回落完整 200。
      if (
        !request.headers["if-range"] &&
        typeof rangeHeader === "string" &&
        rangeHeader.startsWith("bytes=")
      ) {
        const match = /^bytes=(\d*)-(\d*)$/u.exec(rangeHeader.trim());
        // 多段区间（逗号分隔）或不支持的语法按 RFC 9110 §14.1.2 忽略 Range 回落完整 200。
        if (match) {
          const rawStart = match[1] ?? "";
          const rawEnd = match[2] ?? "";
          if (rawStart !== "" || rawEnd !== "") {
            let start: number;
            let end: number;
            if (rawStart === "") {
              const suffixLength = Number.parseInt(rawEnd, 10);
              if (
                !Number.isFinite(suffixLength) ||
                suffixLength <= 0 ||
                info.size === 0
              ) {
                return reply
                  .code(416)
                  .header("content-range", `bytes */${info.size}`)
                  .send();
              }
              start = Math.max(0, info.size - suffixLength);
              end = info.size - 1;
            } else {
              start = Number.parseInt(rawStart, 10);
              end =
                rawEnd === ""
                  ? info.size - 1
                  : Math.min(Number.parseInt(rawEnd, 10), info.size - 1);
            }
            if (
              !Number.isFinite(start) ||
              !Number.isFinite(end) ||
              start < 0 ||
              start >= info.size ||
              end < start
            ) {
              return reply
                .code(416)
                .header("content-range", `bytes */${info.size}`)
                .send();
            }
            const chunkLength = end - start + 1;
            return reply
              .code(206)
              .header("content-type", contentType)
              .header("accept-ranges", "bytes")
              .header("content-range", `bytes ${start}-${end}/${info.size}`)
              .header("content-length", String(chunkLength))
              .header("etag", etag)
              .header("cache-control", cacheControl)
              .send(createReadStream(absolute, { start, end }));
          }
        }
      }

      return reply
        .header("content-type", contentType)
        .header("accept-ranges", "bytes")
        .header("content-length", String(info.size))
        .header("etag", etag)
        .header("cache-control", cacheControl)
        .send(createReadStream(absolute));
    } catch {
      return reply.code(404).send({ error: "Object not found." });
    }
  });
}
