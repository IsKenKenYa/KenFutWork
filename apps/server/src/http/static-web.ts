import { createReadStream, existsSync, statSync } from "node:fs";
import { readFile, stat } from "node:fs/promises";
import {
  basename,
  extname,
  isAbsolute,
  join,
  normalize,
  relative,
  sep,
} from "node:path";
import {
  brotliCompressSync,
  gzipSync,
  constants as zlibConstants,
} from "node:zlib";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";

/**
 * 静态 UI 托管（自托管/桌面包形态）：KENFUTWORK_WEB_DIST 指向 Next 静态导出目录时，
 * server 直接托管前端（单一入口，无需额外静态服务器）。
 * 解析顺序：精确文件 → `<path>.html`（Next 导出约定）→ 目录 index.html → 404.html。
 */

const MIME_TYPES: Record<string, string> = {
  ".css": "text/css; charset=utf-8",
  ".gif": "image/gif",
  ".htm": "text/html; charset=utf-8",
  ".html": "text/html; charset=utf-8",
  ".ico": "image/x-icon",
  ".jpeg": "image/jpeg",
  ".jpg": "image/jpeg",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".map": "application/json; charset=utf-8",
  ".mjs": "application/javascript; charset=utf-8",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".txt": "text/plain; charset=utf-8",
  ".webmanifest": "application/manifest+json",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
};

// 局部内存上限常量（非治理项）：静态导出单文件不超过 2 MiB 且总内存预算 32 MiB，
// 避免冷启动首屏数十个静态分片反复触发同步文件系统调用与磁盘读取。
const STATIC_CACHE_MAX_FILE_BYTES = 2 * 1024 * 1024;
const STATIC_CACHE_MAX_TOTAL_BYTES = 32 * 1024 * 1024;
const RESOLVED_PATH_CACHE_MAX_ENTRIES = 512;
const COMPRESS_MIN_BYTES = 1024;

type CachedStaticFile = {
  body: Buffer;
  br?: Buffer;
  gzip?: Buffer;
  contentType: string;
  etag: string;
  immutable: boolean;
  mtimeMs: number;
  size: number;
};

function isCompressibleContentType(contentType: string): boolean {
  return (
    contentType.startsWith("text/") ||
    contentType.startsWith("application/javascript") ||
    contentType.startsWith("application/json") ||
    contentType.startsWith("application/manifest+json") ||
    contentType.startsWith("image/svg+xml")
  );
}

function parseEncodingQuality(accept: string, target: "br" | "gzip"): number {
  let quality = -1;
  for (const part of accept.split(",")) {
    const segments = part.trim().split(";");
    const token = segments[0]?.trim().toLowerCase();
    if (token !== target) continue;
    let q = 1;
    for (const param of segments.slice(1)) {
      const [key, value] = param.split("=").map((item) => item.trim());
      if (key?.toLowerCase() === "q" && value !== undefined) {
        const parsed = Number.parseFloat(value);
        if (Number.isFinite(parsed)) q = parsed;
      }
    }
    quality = Math.max(quality, q);
  }
  return quality;
}

function negotiateEncoding(
  request: FastifyRequest,
  contentType: string,
  size: number,
): "br" | "gzip" | null {
  if (size < COMPRESS_MIN_BYTES || !isCompressibleContentType(contentType)) {
    return null;
  }
  const accept = request.headers["accept-encoding"];
  if (typeof accept !== "string" || !accept) return null;
  const brQ = parseEncodingQuality(accept, "br");
  const gzipQ = parseEncodingQuality(accept, "gzip");
  if (brQ <= 0 && gzipQ <= 0) return null;
  return brQ >= gzipQ ? "br" : "gzip";
}

function cachedEntryBytes(entry: CachedStaticFile): number {
  return (
    entry.body.byteLength +
    (entry.br?.byteLength ?? 0) +
    (entry.gzip?.byteLength ?? 0)
  );
}

function isPrefix(parent: string, child: string): boolean {
  const rel = normalize(child).slice(parent.length);
  return normalize(child).startsWith(parent) && rel.startsWith(sep);
}

function isImmutableNextAsset(distDir: string, file: string): boolean {
  const rel = relative(distDir, file).split(sep).join("/");
  return rel.startsWith("_next/static/");
}

function resolveCacheControl(
  distDir: string,
  file: string,
): {
  cacheControl: string;
  immutable: boolean;
} {
  const isHtml = extname(file) === ".html";
  // HTML 与品牌图必须 no-cache：WebView2 对 max-age 的图缓存一天且跨重装保留，
  // 换标后应用里一直渲染老图。两次真实事故：
  //   2026-09-20 favicon（exe 图标换了，任务栏还是老图）；
  //   2026-09-26 logo-mark（安装包与向导都已是新标，应用内侧栏/加载页还是旧裁边大图，
  //   用户看到「只有向导是对的」）。
  // 这些文件由 apps/desktop/scripts/icons.mjs 换标链统一重出：文件名稳定、内容会变，
  // 长缓存必然踩坑；no-cache 配合 ETag 协商返回 304，既保证换标立刻生效又省去正文传输。
  const base = basename(file).toLowerCase();
  const noCache =
    isHtml ||
    base.startsWith("favicon.") ||
    base.startsWith("logo-mark.") ||
    base.startsWith("logo.") ||
    base.startsWith("app-icon.") ||
    base.startsWith("apple-touch-icon.");
  if (noCache) {
    return { cacheControl: "no-cache", immutable: false };
  }
  if (isImmutableNextAsset(distDir, file)) {
    return {
      cacheControl: "public, max-age=31536000, immutable",
      immutable: true,
    };
  }
  return { cacheControl: "public, max-age=86400", immutable: false };
}

async function isRegularFile(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isFile();
  } catch {
    return false;
  }
}

export function registerStaticWebRoutes(
  app: FastifyInstance,
  options: { distDir: string },
) {
  const distDir = normalize(options.distDir);
  if (
    !isAbsolute(distDir) ||
    !existsSync(distDir) ||
    !statSync(distDir).isDirectory()
  ) {
    throw new Error(
      `KENFUTWORK_WEB_DIST 目录无效：${options.distDir}（启动期 fail loud）`,
    );
  }

  const indexFile = join(distDir, "index.html");
  const notFoundHtml = join(distDir, "404.html");
  // 启动期缓存 index.html 存在性，避免每次静态资源请求都重复 stat(index.html)。
  let indexFileVerified = existsSync(indexFile);
  const pathCache = new Map<string, string>();
  const fileCache = new Map<string, CachedStaticFile>();
  let fileCacheBytes = 0;

  const rememberPath = (urlPath: string, file: string) => {
    pathCache.delete(urlPath);
    pathCache.set(urlPath, file);
    while (pathCache.size > RESOLVED_PATH_CACHE_MAX_ENTRIES) {
      const oldest = pathCache.keys().next().value;
      if (oldest === undefined) break;
      pathCache.delete(oldest);
    }
  };

  const deleteCachedFile = (file: string) => {
    const existing = fileCache.get(file);
    if (!existing) return;
    fileCacheBytes -= cachedEntryBytes(existing);
    fileCache.delete(file);
  };

  const evictFileCacheToBudget = (keepKey?: string) => {
    while (
      fileCacheBytes > STATIC_CACHE_MAX_TOTAL_BYTES &&
      fileCache.size > 1
    ) {
      let oldestKey: string | undefined;
      for (const key of fileCache.keys()) {
        if (key !== keepKey) {
          oldestKey = key;
          break;
        }
      }
      if (oldestKey === undefined) break;
      deleteCachedFile(oldestKey);
    }
  };

  const rememberFile = (file: string, entry: CachedStaticFile) => {
    deleteCachedFile(file);
    fileCache.set(file, entry);
    fileCacheBytes += cachedEntryBytes(entry);
    evictFileCacheToBudget(file);
  };

  const compressedPayloadFor = (
    file: string,
    entry: CachedStaticFile,
    encoding: "br" | "gzip",
  ): Buffer => {
    const isCached = fileCache.get(file) === entry;
    if (encoding === "br") {
      if (!entry.br) {
        entry.br = brotliCompressSync(entry.body, {
          params: { [zlibConstants.BROTLI_PARAM_QUALITY]: 4 },
        });
        if (isCached) {
          fileCacheBytes += entry.br.byteLength;
          evictFileCacheToBudget(file);
        }
      }
      return entry.br;
    }
    if (!entry.gzip) {
      entry.gzip = gzipSync(entry.body, { level: 6 });
      if (isCached) {
        fileCacheBytes += entry.gzip.byteLength;
        evictFileCacheToBudget(file);
      }
    }
    return entry.gzip;
  };

  const resolveFile = async (urlPath: string): Promise<string | null> => {
    let decoded: string;
    try {
      decoded = decodeURIComponent(urlPath);
    } catch {
      return null;
    }
    const clean = normalize(decoded).replace(/^[/\\]+/, "");
    const abs = join(distDir, clean);
    if (!isPrefix(distDir, abs)) return null; // 路径穿越防护

    const cached = pathCache.get(urlPath);
    if (cached) {
      if (fileCache.get(cached)?.immutable || (await isRegularFile(cached))) {
        return cached;
      }
      pathCache.delete(urlPath);
    }

    if (await isRegularFile(abs)) {
      rememberPath(urlPath, abs);
      return abs;
    }
    const withHtml = `${abs}.html`;
    if (await isRegularFile(withHtml)) {
      rememberPath(urlPath, withHtml);
      return withHtml;
    }
    const nestedIndex = join(abs, "index.html");
    if (await isRegularFile(nestedIndex)) {
      rememberPath(urlPath, nestedIndex);
      return nestedIndex;
    }
    return null;
  };

  const sendCachedBody = (
    request: FastifyRequest,
    reply: FastifyReply,
    file: string,
    entry: CachedStaticFile,
    code: number,
    cacheControl: string,
  ) => {
    const encoding = negotiateEncoding(request, entry.contentType, entry.size);
    const etag = encoding
      ? entry.etag.replace(/"$/, `-${encoding}"`)
      : entry.etag;
    const ifNoneMatch = request.headers["if-none-match"];
    if (code === 200 && (ifNoneMatch === etag || ifNoneMatch === entry.etag)) {
      reply
        .code(304)
        .header("etag", etag)
        .header("cache-control", cacheControl);
      if (isCompressibleContentType(entry.contentType)) {
        reply.header("vary", "Accept-Encoding");
      }
      return reply.send();
    }
    reply
      .code(code)
      .header("content-type", entry.contentType)
      .header("etag", etag)
      .header("cache-control", cacheControl);
    if (isCompressibleContentType(entry.contentType)) {
      reply.header("vary", "Accept-Encoding");
    }
    if (encoding) {
      reply.header("content-encoding", encoding);
    }
    if (request.method === "HEAD") {
      return reply.send();
    }
    return reply.send(
      encoding ? compressedPayloadFor(file, entry, encoding) : entry.body,
    );
  };

  const sendFile = async (
    request: FastifyRequest,
    reply: FastifyReply,
    file: string,
    code = 200,
  ) => {
    const { cacheControl, immutable } = resolveCacheControl(distDir, file);
    const cached = fileCache.get(file);

    // 内容哈希静态资源命中内存缓存时直接零磁盘系统调用返回。
    if (cached && immutable) {
      // 刷新 LRU 顺序
      fileCache.delete(file);
      fileCache.set(file, cached);
      return sendCachedBody(request, reply, file, cached, code, cacheControl);
    }

    let info: Awaited<ReturnType<typeof stat>>;
    try {
      info = await stat(file);
      if (!info.isFile()) {
        return reply.code(404).send({
          error: { code: "not_found", message: "Route not found." },
        });
      }
    } catch {
      deleteCachedFile(file);
      return reply.code(404).send({
        error: { code: "not_found", message: "Route not found." },
      });
    }

    const etag = `W/"${info.size}-${Math.trunc(info.mtimeMs)}"`;
    const contentType =
      MIME_TYPES[extname(file).toLowerCase()] ?? "application/octet-stream";

    if (
      cached &&
      cached.size === info.size &&
      cached.mtimeMs === info.mtimeMs
    ) {
      fileCache.delete(file);
      fileCache.set(file, cached);
      return sendCachedBody(request, reply, file, cached, code, cacheControl);
    }

    if (info.size <= STATIC_CACHE_MAX_FILE_BYTES) {
      const body = await readFile(file);
      const entry: CachedStaticFile = {
        body,
        contentType,
        etag,
        immutable,
        mtimeMs: info.mtimeMs,
        size: info.size,
      };
      rememberFile(file, entry);
      return sendCachedBody(request, reply, file, entry, code, cacheControl);
    }

    const ifNoneMatch = request.headers["if-none-match"];
    if (code === 200 && ifNoneMatch === etag) {
      return reply
        .code(304)
        .header("etag", etag)
        .header("cache-control", cacheControl)
        .send();
    }

    reply
      .code(code)
      .header("content-type", contentType)
      .header("etag", etag)
      .header("cache-control", cacheControl);

    if (request.method === "HEAD") {
      return reply.send();
    }

    return reply.send(createReadStream(file));
  };

  app.setNotFoundHandler(async (request, reply) => {
    const url = request.raw.url ?? "/";
    const pathOnly = url.split("?")[0] ?? "/";
    const isApi = pathOnly === "/api" || pathOnly.startsWith("/api/");

    if (request.method !== "GET" && request.method !== "HEAD") {
      return reply.code(404).send({
        error: { code: "not_found", message: "Route not found." },
      });
    }
    if (isApi) {
      return reply.code(404).send({
        error: { code: "not_found", message: "Route not found." },
      });
    }
    if (!indexFileVerified) {
      if (!(await isRegularFile(indexFile))) {
        return reply.code(404).send({
          error: { code: "not_found", message: "Route not found." },
        });
      }
      indexFileVerified = true;
    }

    const resolved = pathOnly === "/" ? indexFile : await resolveFile(pathOnly);
    if (resolved) return sendFile(request, reply, resolved);

    if (await isRegularFile(notFoundHtml)) {
      return sendFile(request, reply, notFoundHtml, 404);
    }
    return reply.code(404).send({
      error: { code: "not_found", message: "Route not found." },
    });
  });
}
