import {
  AGENT_GOVERNANCE_DEFAULTS,
  type PluginMarketSourceEntry,
  type PluginMarketSourceKind,
  type PluginMarketSourceSnapshot,
} from "@kenfutwork/shared";
import type { PluginMarketSourceConfig } from "../../config/env.js";

/**
 * 外部插件市场源（Claude Code / Pi / DSH）。
 *
 * 只做两件事：按配置拉取清单文件，并把三种上游格式归一化成可安装条目。
 * 默认没有配置的源（不发任何外连）；地址与生态由部署方显式声明，
 * 清单里的路径与仓库地址原样透出，安装仍走插件市场既有的来源校验。
 *
 * 安全边界：只读 http/https 公开文件，不携带凭据，不执行清单里的任何代码。
 */

/** 清单文件读取上限：与 MCP 市场同一套治理值，避免两个外连读取各写一份。 */
const DEFAULT_READ_TIMEOUT_MS =
  AGENT_GOVERNANCE_DEFAULTS.mcpMarketplaceFetchTimeoutMs;
const DEFAULT_READ_MAX_BYTES =
  AGENT_GOVERNANCE_DEFAULTS.mcpMarketplaceReadMaxBytes;

/**
 * 内存缓存有效期：市场页面会反复刷新，没必要每次点开都重新拉取；
 * 用户显式刷新（refresh=1）或超过该值后重读。窗口本身是展示体验参数，
 * 不进入治理表（它不改变安装判定，也不影响上游负载）。
 */
const DEFAULT_CACHE_TTL_MS = 5 * 60_000;

export class PluginMarketSourceError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PluginMarketSourceError";
  }
}

export interface PluginMarketSourceReadLimits {
  timeoutMs: number;
  maxBytes: number;
}

export interface PluginMarketSourceService {
  /** 当前快照；`refresh` 为真时跳过缓存重读。 */
  list(options?: { refresh?: boolean }): Promise<PluginMarketSourceSnapshot[]>;
}

interface SourceCacheEntry {
  snapshot: PluginMarketSourceSnapshot;
  readAt: number;
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function asString(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

/** GitHub 仓库引用 → 可安装地址（安装器只接受仓库链接）。 */
function repositoryUrlOf(value: unknown): string | null {
  if (typeof value === "string") {
    const text = value.trim();
    if (/^https?:\/\//u.test(text)) return text;
    if (/^(github:)?[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+$/u.test(text)) {
      const slug = text.replace(/^github:/u, "");
      return `https://github.com/${slug}`;
    }
    return null;
  }
  const record = asRecord(value);
  const url = asString(record?.url);
  if (/^https?:\/\//u.test(url)) return url;
  // Claude Code 市场把 GitHub 来源写成 `{ source: "github", repo: "owner/repo" }`。
  const repo = asString(record?.repo) || asString(record?.repository);
  if (/^[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+$/u.test(repo))
    return `https://github.com/${repo}`;
  return null;
}

interface RawEntry {
  name: string;
  description: string;
  version: string | null;
  repositoryUrl: string | null;
}

function readEntry(value: unknown): RawEntry | null {
  const record = asRecord(value);
  if (!record) return null;
  const nested = asRecord(record.plugin) ?? record;
  const name =
    asString(nested.name) || asString(nested.id) || asString(record.name);
  if (!name) return null;
  const version = asString(nested.version);
  return {
    name,
    description: asString(nested.description),
    version: version || null,
    repositoryUrl:
      repositoryUrlOf(nested.repository) ??
      repositoryUrlOf(nested.source) ??
      repositoryUrlOf(nested.homepage) ??
      repositoryUrlOf(nested.url),
  };
}

/** 清单 → 插件数组与显式生态提示。 */
function readManifest(text: string): {
  entries: RawEntry[];
  hints: { claude: boolean; pi: boolean };
} {
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    throw new PluginMarketSourceError("市场清单不是合法 JSON。");
  }
  const record = asRecord(json);
  const array = Array.isArray(json) ? json : null;
  const plugins =
    array ?? (Array.isArray(record?.plugins) ? record.plugins : null);
  if (!plugins)
    throw new PluginMarketSourceError(
      "市场清单没有 plugins 数组，无法识别条目。",
    );
  const entries = plugins
    .map((entry) => readEntry(entry))
    .filter((entry): entry is RawEntry => entry !== null);
  if (entries.length === 0)
    throw new PluginMarketSourceError("市场清单里没有可用插件条目。");
  return {
    entries,
    hints: {
      // Claude Code 市场：顶层 owner + 插件的 source 描述仓库来源。
      claude:
        asString(record?.owner).length > 0 ||
        plugins.some((entry) => {
          const source = asRecord(asRecord(entry)?.source);
          return (
            asString(source?.source) === "github" ||
            asString(source?.repo).length > 0
          );
        }),
      // Pi 包：清单直接声明 pi 扩展入口（或整体是一份 package.json）。
      pi:
        asRecord(record?.pi) !== undefined ||
        plugins.some((entry) => asRecord(asRecord(entry)?.pi) !== undefined),
    },
  };
}

function detectKind(input: {
  declared: PluginMarketSourceKind | undefined;
  hints: { claude: boolean; pi: boolean };
}): PluginMarketSourceKind {
  if (input.declared) return input.declared;
  if (input.hints.claude) return "claude";
  if (input.hints.pi) return "pi";
  return "dsh";
}

function normalizeEntries(
  entries: readonly RawEntry[],
): PluginMarketSourceEntry[] {
  return entries.map((entry) => ({
    name: entry.name,
    description: entry.description,
    version: entry.version,
    repositoryUrl: entry.repositoryUrl,
    installUrl: entry.repositoryUrl,
  }));
}

/** 默认读取实现：http(s) 公开文件，限时与限量，非 2xx 报可读原因。 */
async function fetchManifest(
  url: string,
  limits: PluginMarketSourceReadLimits,
): Promise<string> {
  const response = await fetch(url, {
    headers: {
      accept: "application/json",
      "user-agent": "KenFutWork-PluginMarketSource/1",
    },
    signal: AbortSignal.timeout(limits.timeoutMs),
  });
  if (!response.ok) {
    await response.body?.cancel().catch(() => {});
    throw new PluginMarketSourceError(`读取失败（HTTP ${response.status}）。`);
  }
  const declared = Number(response.headers.get("content-length") ?? "0");
  if (declared > limits.maxBytes) {
    await response.body?.cancel().catch(() => {});
    throw new PluginMarketSourceError("清单文件超过大小上限。");
  }
  const reader = response.body?.getReader();
  if (!reader)
    throw new PluginMarketSourceError("读取失败（响应没有可读内容）。");
  const chunks: Uint8Array[] = [];
  let total = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    // 无 `Content-Length` 的分块响应只能边读边计数：超限立即断流，
    // 不能先 `arrayBuffer()` 把整个大响应吃进内存。
    if (total > limits.maxBytes) {
      await reader.cancel().catch(() => {});
      throw new PluginMarketSourceError("清单文件超过大小上限。");
    }
    chunks.push(value);
  }
  return new TextDecoder().decode(Buffer.concat(chunks));
}

export interface PluginMarketSourceServiceOptions {
  sources: readonly PluginMarketSourceConfig[];
  /** 清单读取实现；测试注入本地 HTTP 服务或静态文本。 */
  fetchText?: (
    url: string,
    limits: PluginMarketSourceReadLimits,
  ) => Promise<string>;
  limits?: Partial<PluginMarketSourceReadLimits> | undefined;
  cacheTtlMs?: number | undefined;
  now?: () => number;
}

export function createPluginMarketSourceService(
  options: PluginMarketSourceServiceOptions,
): PluginMarketSourceService {
  const fetchText = options.fetchText ?? fetchManifest;
  const now = options.now ?? (() => Date.now());
  const limits: PluginMarketSourceReadLimits = {
    timeoutMs: options.limits?.timeoutMs ?? DEFAULT_READ_TIMEOUT_MS,
    maxBytes: options.limits?.maxBytes ?? DEFAULT_READ_MAX_BYTES,
  };
  const cacheTtlMs = options.cacheTtlMs ?? DEFAULT_CACHE_TTL_MS;
  const cache = new Map<string, SourceCacheEntry>();

  const readSource = async (
    source: PluginMarketSourceConfig,
  ): Promise<PluginMarketSourceSnapshot> => {
    const declared = source.kind;
    const enabled = source.enabled !== false;
    const base = {
      id: source.id,
      url: source.url,
      declaredKind: declared ?? null,
      enabled,
    };
    if (!enabled)
      return {
        ...base,
        kind: null,
        state: "disabled",
        entries: [],
        message: null,
        checkedAt: null,
      };
    try {
      const text = await fetchText(source.url, limits);
      const manifest = readManifest(text);
      const kind = detectKind({ declared, hints: manifest.hints });
      return {
        ...base,
        kind,
        state: "ready",
        entries: normalizeEntries(manifest.entries),
        message: null,
        checkedAt: now(),
      };
    } catch (error) {
      return {
        ...base,
        kind: null,
        state: "error",
        entries: [],
        message: error instanceof Error ? error.message : String(error),
        checkedAt: now(),
      };
    }
  };

  return {
    async list(listOptions = {}) {
      const results = await Promise.all(
        options.sources.map(async (source) => {
          if (source.enabled === false) return readSource(source);
          const cached = cache.get(source.id);
          if (
            !listOptions.refresh &&
            cached &&
            now() - cached.readAt < cacheTtlMs
          )
            return cached.snapshot;
          const snapshot = await readSource(source);
          if (snapshot.state === "ready")
            cache.set(source.id, { snapshot, readAt: now() });
          else cache.delete(source.id);
          return snapshot;
        }),
      );
      // 配置顺序即展示顺序：id 只用于缓存键，不参与排序。
      return results;
    },
  };
}
