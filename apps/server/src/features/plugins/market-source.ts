import { createHash } from "node:crypto";
import {
  AGENT_GOVERNANCE_DEFAULTS,
  type PluginMarketSourceEntry,
  type PluginMarketSourceKind,
  type PluginMarketSourceSnapshot,
} from "@kenfutwork/shared";
import type { ZCodePluginMarketplaceSummary } from "@zcode/shared";
import type { PluginMarketSourceConfig } from "../../config/env.js";

/**
 * 外部插件市场源（Claude Code / Pi / DSH）。
 *
 * 合并两类来源：部署环境变量 `KENFUTWORK_PLUGIN_MARKET_SOURCES`（只读不可删）与
 * 用户在界面添加的 `instance_settings.pluginMarketSources`（可增删刷新）。
 * 清单里的路径与仓库地址归一化后透出，安装仍走插件注册表既有兼容性门禁。
 *
 * 安全边界：只读 http/https 公开文件，不携带凭据，不执行清单里的任何代码。
 */

/** 插件市场源控制器能力键（避免为市场源单独增加新的 ctx key）。 */
export const PLUGIN_MARKET_SOURCES_CAPABILITY = "plugin-market-sources";

/** 清单文件读取上限：与 MCP 市场同一套治理值，避免两个外连读取各写一份。 */
const DEFAULT_READ_TIMEOUT_MS =
  AGENT_GOVERNANCE_DEFAULTS.mcpMarketplaceFetchTimeoutMs;
const DEFAULT_READ_MAX_BYTES =
  AGENT_GOVERNANCE_DEFAULTS.mcpMarketplaceReadMaxBytes;

/**
 * 内存缓存有效期：市场页面会反复切换，没必要每次点开都重新拉取；
 * 用户显式刷新（refresh=1）或超过该值后重读。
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

export interface RuntimePluginMarketSourceConfig
  extends PluginMarketSourceConfig {
  /** 用户在界面指定的显示名称（优先于清单 name 与 hostname）。 */
  name?: string;
  /** 随宿主预置的只读外部市场源（界面展示「内置」徽标且不可移除）。 */
  builtin?: boolean;
  /** 用户通过界面添加的来源可移除；环境变量与内置预置源只读。 */
  removable?: boolean;
}

/** 随宿主预置且已实测可访问的公开外部插件市场（Claude Code `marketplace.json`）。 */
export const BUILTIN_PLUGIN_MARKET_SOURCES: readonly RuntimePluginMarketSourceConfig[] =
  [
    {
      id: "builtin:claude-plugins-official",
      name: "Claude 官方插件",
      url: "https://raw.githubusercontent.com/anthropics/claude-plugins-official/main/.claude-plugin/marketplace.json",
      kind: "claude",
      enabled: true,
      builtin: true,
      removable: false,
    },
    {
      id: "builtin:anthropic-knowledge-work",
      name: "Claude 知识工作插件",
      url: "https://raw.githubusercontent.com/anthropics/knowledge-work-plugins/main/.claude-plugin/marketplace.json",
      kind: "claude",
      enabled: true,
      builtin: true,
      removable: false,
    },
    {
      id: "builtin:awesome-claude-code-plugins",
      name: "Claude 社区精选",
      url: "https://raw.githubusercontent.com/ccplugins/awesome-claude-code-plugins/main/.claude-plugin/marketplace.json",
      kind: "claude",
      enabled: true,
      builtin: true,
      removable: false,
    },
  ];

export interface PluginMarketSourceService {
  /** 当前快照；`refresh` 为真时跳过缓存重读，传 `sourceId` 只刷新单个来源。 */
  list(options?: {
    refresh?: boolean;
    sourceId?: string;
  }): Promise<PluginMarketSourceSnapshot[]>;
  /** 探针校验单个候选地址，成功返回解析快照，失败抛出可读原因（不写入缓存）。 */
  probe(url: string): Promise<PluginMarketSourceSnapshot>;
  /** 清空内存缓存（来源清单变更后调用）。 */
  invalidate(): void;
}

/** 供 Code UI 插件市场与 HTTP/RPC 消费的统一市场源控制器接口。 */
export interface PluginMarketSourceController {
  list(options?: {
    refresh?: boolean;
    sourceId?: string;
  }): Promise<PluginMarketSourceSnapshot[]>;
  add(
    url: string,
    name?: string,
  ): Promise<{
    added: PluginMarketSourceSnapshot;
    sources: PluginMarketSourceSnapshot[];
  }>;
  remove(marketplaceIdOrUrl: string): Promise<{
    sources: PluginMarketSourceSnapshot[];
  }>;
  update(marketplaceId?: string): Promise<{
    sources: PluginMarketSourceSnapshot[];
  }>;
}

/** 为用户添加的外部市场源生成稳定、不受数组顺序影响的 id。 */
export function createUserPluginMarketSourceId(url: string): string {
  const hash = createHash("sha256")
    .update(url.trim())
    .digest("hex")
    .slice(0, 8);
  let host = "custom";
  try {
    host =
      new URL(url).hostname
        .toLowerCase()
        .replace(/[^a-z0-9-]+/gu, "-")
        .replace(/^-+|-+$/gu, "")
        .slice(0, 24) || "custom";
  } catch {
    host = "custom";
  }
  return `ext:${host}-${hash}`;
}

/** 把外部市场源快照转成 ZCode 插件商店市场摘要（供 overview 与 mutation 共用）。 */
export function toZCodeMarketplaceSummary(
  snapshot: PluginMarketSourceSnapshot,
): ZCodePluginMarketplaceSummary {
  const timestamp = new Date(snapshot.checkedAt ?? Date.now()).toISOString();
  const isBuiltin = snapshot.id.startsWith("builtin:");
  return {
    id: snapshot.id,
    name: snapshot.name ?? fallbackSourceName(snapshot.url, snapshot.id),
    source: {
      type: "url",
      url: snapshot.url,
      ...(snapshot.kind ? { kind: snapshot.kind } : {}),
      ...(isBuiltin ? { builtin: true } : {}),
      removable: !isBuiltin && snapshot.removable !== false,
    },
    ...(snapshot.description ? { description: snapshot.description } : {}),
    ...(snapshot.checkedAt ? { lastUpdated: timestamp } : {}),
    pluginCount: snapshot.entries.length,
    ...(snapshot.state === "error" && snapshot.message
      ? {
          refreshFailure: {
            code: "fetch_failed",
            failedAt: timestamp,
            message: snapshot.message,
          },
        }
      : {}),
  };
}

function fallbackSourceName(url: string, id: string): string {
  try {
    return new URL(url).hostname || id;
  } catch {
    return id;
  }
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

function sanitizeSubdir(raw: string): string {
  const segments = raw
    .replace(/\\/gu, "/")
    .split("/")
    .filter((segment) => segment.length > 0 && segment !== ".");
  if (segments.some((segment) => segment === "..")) return "";
  return segments.join("/");
}

/** GitHub 仓库引用 → 可安装地址（支持 repo 根、github 简写与 Claude git-subdir）。 */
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
  if (!record) return null;
  const sourceKind = asString(record.source);
  const url = asString(record.url);
  const repo = asString(record.repo) || asString(record.repository);
  const ref = asString(record.sha) || asString(record.ref);
  const subdir = sanitizeSubdir(asString(record.path));

  const baseRepoUrl = (() => {
    if (/^https?:\/\//u.test(url)) return url.replace(/\.git\/?$/iu, "");
    if (/^[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+$/u.test(repo))
      return `https://github.com/${repo}`;
    return null;
  })();

  if (
    baseRepoUrl &&
    /^https:\/\/github\.com\//iu.test(baseRepoUrl) &&
    (sourceKind === "git-subdir" || subdir.length > 0 || ref.length > 0)
  ) {
    const targetRef = ref || "main";
    const suffix = subdir ? `/${subdir}` : "";
    return `${baseRepoUrl.replace(/\/+$/u, "")}/tree/${encodeURIComponent(targetRef)}${suffix}`;
  }
  return baseRepoUrl;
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

/** 清单 → 插件数组、展示元信息与显式生态提示。 */
function readManifest(text: string): {
  name: string | null;
  description: string | null;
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
  const rawOwner = record?.owner;
  const ownerName = asString(rawOwner) || asString(asRecord(rawOwner)?.name);
  return {
    name: asString(record?.name) || null,
    description: asString(record?.description) || null,
    entries,
    hints: {
      // Claude Code 市场：顶层 owner + 插件的 source 描述仓库来源。
      claude:
        ownerName.length > 0 ||
        plugins.some((entry) => {
          const source = asRecord(asRecord(entry)?.source);
          return (
            asString(source?.source) === "github" ||
            asString(source?.source) === "git-subdir" ||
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

function normalizeManifestUrl(raw: string): string {
  const trimmed = raw.trim();
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new PluginMarketSourceError("请输入有效的 http(s) 市场清单地址。");
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new PluginMarketSourceError("市场清单地址只支持 http 或 https。");
  }
  return parsed.toString();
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
  sources?: readonly RuntimePluginMarketSourceConfig[];
  /** 动态读取全部来源（环境变量 + 实例设置）。 */
  readSources?: () => Promise<readonly RuntimePluginMarketSourceConfig[]>;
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

  const resolveSources = async (): Promise<
    readonly RuntimePluginMarketSourceConfig[]
  > => {
    if (options.readSources) return options.readSources();
    return options.sources ?? [];
  };

  const readSource = async (
    source: RuntimePluginMarketSourceConfig,
  ): Promise<PluginMarketSourceSnapshot> => {
    const declared = source.kind;
    const enabled = source.enabled !== false;
    const base = {
      id: source.id,
      name: source.name?.trim() || fallbackSourceName(source.url, source.id),
      description: null as string | null,
      url: source.url,
      declaredKind: declared ?? null,
      enabled,
      removable: source.removable === true,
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
        name: source.name?.trim() || manifest.name || base.name,
        description: manifest.description,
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
      const sources = await resolveSources();
      const activeIds = new Set(sources.map((source) => source.id));
      for (const cachedId of [...cache.keys()]) {
        if (!activeIds.has(cachedId)) cache.delete(cachedId);
      }
      const results = await Promise.all(
        sources.map(async (source) => {
          if (source.enabled === false) return readSource(source);
          const shouldForce =
            listOptions.refresh === true &&
            (!listOptions.sourceId || listOptions.sourceId === source.id);
          const cached = cache.get(source.id);
          if (!shouldForce && cached && now() - cached.readAt < cacheTtlMs)
            return cached.snapshot;
          const snapshot = await readSource(source);
          if (snapshot.state === "ready")
            cache.set(source.id, { snapshot, readAt: now() });
          else cache.delete(source.id);
          return snapshot;
        }),
      );
      return results;
    },
    async probe(rawUrl: string) {
      const normalized = normalizeManifestUrl(rawUrl);
      const id = createUserPluginMarketSourceId(normalized);
      const text = await fetchText(normalized, limits);
      const manifest = readManifest(text);
      const kind = detectKind({ declared: undefined, hints: manifest.hints });
      return {
        id,
        name: manifest.name ?? fallbackSourceName(normalized, id),
        description: manifest.description,
        url: normalized,
        declaredKind: null,
        kind,
        enabled: true,
        removable: true,
        state: "ready",
        entries: normalizeEntries(manifest.entries),
        message: null,
        checkedAt: now(),
      };
    },
    invalidate() {
      cache.clear();
    },
  };
}
