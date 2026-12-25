import type { FastifyInstance } from "fastify";

/**
 * Proxy endpoint for fetching external images server-side, bypassing browser CORS restrictions.
 * Used by the frontend to load generated images into Excalidraw canvas.
 */

// 重定向上限与单图体积/超时护栏，防止外部大响应或慢连接耗尽服务端内存。
const MAX_REDIRECT_HOPS = 3;
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);
const DEFAULT_MAX_IMAGE_BYTES = 20 * 1024 * 1024;
const DEFAULT_UPSTREAM_TIMEOUT_MS = 15_000;

export interface ImageProxyOptions {
  maxBytes?: number;
  timeoutMs?: number;
}

function isTimeoutError(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  return error.name === "TimeoutError" || error.name === "AbortError";
}

async function readBoundedBody(
  response: Response,
  maxBytes: number,
): Promise<Buffer | null> {
  const declaredLength = Number(response.headers.get("content-length"));
  if (Number.isFinite(declaredLength) && declaredLength > maxBytes) {
    await response.body?.cancel().catch(() => {});
    return null;
  }

  if (!response.body) {
    const arrayBuffer = await response.arrayBuffer();
    if (arrayBuffer.byteLength > maxBytes) return null;
    return Buffer.from(arrayBuffer);
  }

  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      totalBytes += value.byteLength;
      if (totalBytes > maxBytes) {
        await reader.cancel().catch(() => {});
        return null;
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(chunks, totalBytes);
}

export function registerImageProxyRoute(
  app: FastifyInstance,
  options: ImageProxyOptions = {},
) {
  const maxBytes = options.maxBytes ?? DEFAULT_MAX_IMAGE_BYTES;
  const timeoutMs = options.timeoutMs ?? DEFAULT_UPSTREAM_TIMEOUT_MS;
  // Build allowed domains list: static CDNs + dynamic Supabase host
  const staticAllowed = [
    "replicate.delivery",
    "replicate.com",
    "pbxt.replicate.delivery",
  ];

  /**
   * 额外允许的主机由 env 给出（`KENFUTWORK_IMAGE_PROXY_ALLOWED_HOSTS`，逗号分隔）。
   * 原实现从 `SUPABASE_URL` 推出允许主机——云托管已移除（M1.5），故改为显式配置：
   * 自托管可把自有对象存储/CDN 主机写进来，不必再依赖某个供应商的变量名。
   */
  const dynamicAllowed = (
    process.env.KENFUTWORK_IMAGE_PROXY_ALLOWED_HOSTS ?? ""
  )
    .split(",")
    .map((host) => host.trim())
    .filter((host) => host.length > 0);

  const allowed = [...staticAllowed, ...dynamicAllowed];

  // 主机白名单必须带点边界：裸 `endsWith(domain)` 会放过 evil-replicate.delivery
  // 这类后缀巧合域，等于把白名单扩成「任何人注册个像样的域名就能用这个代理」。
  const isAllowedHost = (hostname: string) =>
    allowed.some(
      (domain) => hostname === domain || hostname.endsWith(`.${domain}`),
    );

  const isHttpUrl = (parsed: URL) =>
    parsed.protocol === "https:" || parsed.protocol === "http:";

  app.get<{
    Querystring: { url: string };
  }>("/api/proxy-image", async (request, reply) => {
    const { url } = request.query;

    if (!url || typeof url !== "string") {
      return reply.status(400).send({ error: "Missing url parameter" });
    }

    let parsedUrl: URL;
    try {
      parsedUrl = new URL(url);
    } catch {
      return reply.status(400).send({ error: "Invalid URL" });
    }

    if (!isHttpUrl(parsedUrl) || !isAllowedHost(parsedUrl.hostname)) {
      return reply.status(403).send({ error: "Domain not allowed" });
    }

    // fetch 默认自动跟随重定向且不复查落点——白名单域 302 到内网/云元数据地址
    // 就是现成的 SSRF。改手动跟跳：每一跳都重新过协议与主机白名单。
    let current = parsedUrl;
    for (let hop = 0; hop <= MAX_REDIRECT_HOPS; hop++) {
      let response: Response;
      try {
        response = await fetch(current, {
          redirect: "manual",
          signal: AbortSignal.timeout(timeoutMs),
        });
      } catch (error) {
        if (isTimeoutError(error)) {
          return reply
            .status(504)
            .send({ error: "Upstream request timed out" });
        }
        return reply.status(502).send({ error: "Failed to fetch image" });
      }
      const location = response.headers.get("location");

      if (REDIRECT_STATUSES.has(response.status) && location !== null) {
        await response.body?.cancel().catch(() => {});
        let next: URL;
        try {
          next = new URL(location, current);
        } catch {
          return reply.status(502).send({ error: "Failed to fetch image" });
        }
        if (!isHttpUrl(next) || !isAllowedHost(next.hostname)) {
          return reply.status(403).send({ error: "Domain not allowed" });
        }
        current = next;
        continue;
      }

      if (REDIRECT_STATUSES.has(response.status)) {
        await response.body?.cancel().catch(() => {});
        return reply.status(502).send({ error: "Failed to fetch image" });
      }

      if (!response.ok) {
        await response.body?.cancel().catch(() => {});
        return reply
          .status(response.status)
          .send({ error: "Upstream fetch failed" });
      }

      const contentType =
        response.headers.get("content-type") ?? "application/octet-stream";
      let buffer: Buffer | null;
      try {
        buffer = await readBoundedBody(response, maxBytes);
      } catch (error) {
        if (isTimeoutError(error)) {
          return reply
            .status(504)
            .send({ error: "Upstream request timed out" });
        }
        return reply.status(502).send({ error: "Failed to fetch image" });
      }
      if (!buffer) {
        return reply
          .status(413)
          .send({ error: "Image exceeds maximum allowed size" });
      }

      return reply
        .header("content-type", contentType)
        .header("cache-control", "public, max-age=86400")
        .send(buffer);
    }

    return reply.status(502).send({ error: "Too many redirects" });
  });
}
