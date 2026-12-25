import { createHash } from "node:crypto";
import type { FastifyInstance } from "fastify";
import { ProxyAgent, fetch as undiciFetch } from "undici";
import type { ServerEnv } from "../config/env.js";

type GoogleFontItem = {
  family: string;
  category: string;
  variants: string[];
};

type FontsCache = {
  fonts: GoogleFontItem[];
  fetchedAt: number;
};

const CACHE_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours
const UPSTREAM_TIMEOUT_MS = 10_000;

let fontsCache: FontsCache | null = null;
let cachedProxy: { url: string; agent: ProxyAgent } | null = null;

function getProxyDispatcher(): ProxyAgent | undefined {
  const proxyUrl =
    process.env.HTTPS_PROXY ||
    process.env.https_proxy ||
    process.env.HTTP_PROXY ||
    process.env.http_proxy ||
    process.env.GLOBAL_AGENT_HTTP_PROXY;
  if (!proxyUrl) {
    if (cachedProxy) {
      void cachedProxy.agent.close().catch(() => {});
      cachedProxy = null;
    }
    return undefined;
  }
  if (cachedProxy?.url === proxyUrl) {
    return cachedProxy.agent;
  }
  if (cachedProxy) {
    void cachedProxy.agent.close().catch(() => {});
  }
  const agent = new ProxyAgent(proxyUrl);
  cachedProxy = { url: proxyUrl, agent };
  return agent;
}

async function loadGoogleFonts(
  apiKey: string,
): Promise<{ fonts: GoogleFontItem[]; degraded: boolean }> {
  if (!apiKey) return { fonts: [], degraded: false };

  const url = `https://www.googleapis.com/webfonts/v1/webfonts?key=${apiKey}&sort=popularity`;
  const dispatcher = getProxyDispatcher();
  try {
    const res = await undiciFetch(url, {
      ...(dispatcher ? { dispatcher } : {}),
      signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
    });
    if (!res.ok) {
      console.error(`Google Fonts API error: ${res.status}`);
      return {
        fonts: fontsCache?.fonts ?? [],
        degraded: fontsCache === null,
      };
    }

    const data = (await res.json()) as {
      items: Array<{ family: string; category: string; variants: string[] }>;
    };
    return {
      fonts: (data.items ?? []).map((item) => ({
        family: item.family,
        category: item.category,
        variants: item.variants,
      })),
      degraded: false,
    };
  } catch (error) {
    console.warn(
      `Google Fonts API request failed: ${error instanceof Error ? error.message : String(error)}`,
    );
    return {
      fonts: fontsCache?.fonts ?? [],
      degraded: fontsCache === null,
    };
  }
}

async function getCachedFonts(
  apiKey: string,
): Promise<{ fonts: GoogleFontItem[]; degraded: boolean }> {
  if (fontsCache && Date.now() - fontsCache.fetchedAt < CACHE_TTL_MS) {
    return { fonts: fontsCache.fonts, degraded: false };
  }
  const result = await loadGoogleFonts(apiKey);
  if (result.fonts.length > 0 && !result.degraded) {
    fontsCache = { fonts: result.fonts, fetchedAt: Date.now() };
  }
  return result;
}

export function registerFontsRoutes(
  app: FastifyInstance,
  options: { env: ServerEnv },
) {
  app.get("/api/fonts", async (request, reply) => {
    const { search, category } = request.query as {
      search?: string;
      category?: string;
    };

    const result = await getCachedFonts(options.env.googleFontsApiKey ?? "");
    let fonts = result.fonts;

    if (search) {
      const q = search.toLowerCase();
      fonts = fonts.filter((f) => f.family.toLowerCase().includes(q));
    }
    if (category) {
      fonts = fonts.filter((f) => f.category === category);
    }

    const payload = JSON.stringify({ fonts });
    if (result.degraded) {
      // 上游临时失败的空回退不可被客户端长缓存，否则恢复后 1 小时内仍拿到空列表。
      reply.header("cache-control", "no-store");
      return reply.type("application/json; charset=utf-8").send(payload);
    }

    const etag = `W/"${createHash("sha1").update(payload).digest("hex").slice(0, 16)}"`;
    reply.header("cache-control", "public, max-age=3600");
    reply.header("etag", etag);
    if (request.headers["if-none-match"] === etag) {
      return reply.code(304).send();
    }

    return reply.type("application/json; charset=utf-8").send(payload);
  });
}
