import {
  type ClaudeMcpMarketplaceSnapshot,
  type ClaudeMcpMarketplaceSource,
  claudeMcpMarketplaceServerSchema,
  claudeMcpMarketplaceSourceSchema,
} from "@kenfutwork/shared";
import { z } from "zod";
import {
  CLAUDE_OFFICIAL_MARKETPLACE,
  ClaudeMarketplaceError,
  type CompiledMarketplaceServer,
  compileMarketplaceServer,
  type MarketplaceFile,
  type MarketplacePlugin,
  parseMarketplaceFile,
  pluginFileUrl,
  readPluginDefinitions,
  resolvePluginLocation,
  type ServerTemplate,
} from "./claude-marketplace.js";

/**
 * Claude Code 官方市场的 MCP 服务读取。
 *
 * 官方市场的 MCP 服务随插件分发：读完市场清单后，逐个插件读 `.mcp.json` 与
 * `plugin.json`（实测 317 个插件、约 500~650 次请求、十几秒），所以放后台读：
 * 请求立即返回当前快照，界面按进度轮询。读完的结果整体替换并缓存；缓存过期后
 * 先给旧结果、同时后台重读，不让列表闪空。
 *
 * 文件经 raw.githubusercontent.com 按插件固定提交号取，只读公开文件。
 */

const RAW_BASE = "https://raw.githubusercontent.com";
const MARKETPLACE_URL = pluginFileUrl(
  RAW_BASE,
  { ...CLAUDE_OFFICIAL_MARKETPLACE.repository, subdir: "" },
  ".claude-plugin/marketplace.json",
);

/** 读取失败后再次自动重试的最短间隔：避免界面轮询把上游打崩。 */
const FAILED_RETRY_INTERVAL_MS = 30_000;

export interface ClaudeMarketplaceReadLimits {
  timeoutMs: number;
  maxBytes: number;
  concurrency: number;
}

export interface ClaudeMarketplaceSnapshot
  extends ClaudeMcpMarketplaceSnapshot {
  /** 读取失败的插件（最多留前 20 条），供日志与诊断。 */
  unreadablePlugins: Array<{ plugin: string; reason: string }>;
}

export interface ClaudeMarketplaceService {
  /** 当前快照；首次调用或缓存过期时在后台开始读。 */
  read(): ClaudeMarketplaceSnapshot;
  /** 等启动时的持久缓存读取完成；没有持久缓存时立即完成。 */
  ready(): Promise<void>;
  /** 按 id 取回一条定义（含模板）；不在当前结果里时抛可读原因。 */
  find(id: string): CompiledMarketplaceServer;
  /** 强制重读（市场页的刷新按钮）；旧结果保留到新结果读完。 */
  refresh(): ClaudeMarketplaceSnapshot;
  /** 探针校验单个自定义 MCP 市场 JSON 清单地址（不写入缓存）。 */
  probe(url: string): Promise<{
    url: string;
    name: string | null;
    description: string | null;
    count: number;
    kind: "mcp";
  }>;
  shutdown(): void;
}

export interface ClaudeMarketplaceOptions {
  /** 每次现读治理值：改设置后下一次读取立刻生效。 */
  readLimits: () => Promise<ClaudeMarketplaceReadLimits>;
  /** 读取结果视为新鲜的时长（毫秒）。 */
  readCacheTtlMs: () => Promise<number>;
  /** 用户在页面添加的自定义 MCP 市场清单地址（JSON，`mcpServers` 键）。 */
  readSources?: () => Promise<readonly string[]>;
  /** 用户为自定义市场源指定的显示名称（URL → 名称）。 */
  readSourceNames?: () => Promise<Record<string, string>>;
  /** 跨进程读取最近一次完整结果；返回 JSON 文本，文件不存在返回 null。 */
  loadPersistedCache?: () => Promise<string | null>;
  /** 完整结果读完后的持久化写入（JSON 文本）。 */
  savePersistedCache?: (raw: string) => Promise<void>;
  /** 文件来源（生产是 raw.githubusercontent.com；测试注入本地夹具）。 */
  fetchFile?: (
    url: string,
    limits: { timeoutMs: number; maxBytes: number },
  ) => Promise<string | null>;
  /** 启动后在持久缓存缺失或过期时后台自动预热，打开市场时尽量秒开。 */
  prewarm?: boolean;
  now?: () => number;
  logger?: {
    info(message: string, ...rest: unknown[]): void;
    warn(message: string, ...rest: unknown[]): void;
  };
}

/** 自定义 MCP 市场清单：复用 `.mcp.json` 的 `mcpServers` 形状，可附带名称与说明。 */
const customMcpMarketSourceSchema = z.object({
  name: z.string().trim().min(1).max(120).optional(),
  description: z.string().max(2_000).optional(),
  mcpServers: z.record(z.string().min(1), z.unknown()),
});

const persistedTemplateSchema = z.object({
  kind: z.enum(["stdio", "http"]),
  command: z.string().nullable(),
  args: z.array(z.string()),
  env: z.record(z.string(), z.string()),
  url: z.string().nullable(),
  headers: z.record(z.string(), z.string()),
  variables: z.array(
    z.object({
      name: z.string().min(1),
      label: z.string(),
      description: z.string().nullable(),
      required: z.boolean(),
      secret: z.boolean(),
      defaultValue: z.string().nullable(),
    }),
  ),
});
type PersistedTemplate = z.infer<typeof persistedTemplateSchema>;

const persistedCompiledEntrySchema = z.object({
  view: claudeMcpMarketplaceServerSchema,
  template: persistedTemplateSchema.nullable(),
});
type PersistedCompiledEntry = z.infer<typeof persistedCompiledEntrySchema>;

const persistedCacheSchema = z.object({
  version: z.literal(1),
  completedAt: z.number(),
  marketplace: z
    .object({ name: z.string().min(1), owner: z.string().min(1) })
    .nullable(),
  checked: z.number().int().min(0),
  total: z.number().int().min(0),
  unreadable: z.number().int().min(0),
  unreadablePlugins: z.array(
    z.object({ plugin: z.string(), reason: z.string() }),
  ),
  sources: z.array(z.string()),
  sourceSummaries: z.array(claudeMcpMarketplaceSourceSchema).optional(),
  servers: z.array(persistedCompiledEntrySchema),
});

function normalizeSourceUrls(urls: readonly string[] | undefined): string[] {
  return [...new Set((urls ?? []).map((url) => url.trim()).filter(Boolean))];
}

function sameTextList(
  left: readonly string[],
  right: readonly string[],
): boolean {
  return (
    left.length === right.length &&
    left.every((value, index) => value === right[index])
  );
}

function serializeTemplate(template: ServerTemplate): PersistedTemplate {
  return {
    kind: template.kind,
    command: template.command,
    args: template.args,
    env: template.env,
    url: template.url,
    headers: template.headers,
    variables: [...template.variables.values()].map((variable) => ({
      ...variable,
    })),
  };
}

function deserializeTemplate(template: PersistedTemplate): ServerTemplate {
  const { variables, ...rest } = template;
  return {
    ...rest,
    variables: new Map(
      variables.map((variable) => [variable.name, variable] as const),
    ),
  };
}

function serializeCompiledEntry(
  entry: CompiledMarketplaceServer,
): PersistedCompiledEntry {
  return {
    view: entry.view,
    template: entry.template ? serializeTemplate(entry.template) : null,
  };
}

function deserializeCompiledEntry(
  entry: PersistedCompiledEntry,
): CompiledMarketplaceServer {
  return {
    view: entry.view,
    template: entry.template ? deserializeTemplate(entry.template) : null,
  };
}

function synthesizeSourceSummaries(input: {
  marketplace: ClaudeMcpMarketplaceSnapshot["marketplace"];
  sourceUrls: readonly string[];
  servers: readonly CompiledMarketplaceServer[];
}): ClaudeMcpMarketplaceSource[] {
  const counts = new Map<string, number>();
  const names = new Map<string, string>();
  for (const entry of input.servers) {
    const id = entry.view.sourceId ?? "official";
    counts.set(id, (counts.get(id) ?? 0) + 1);
    if (entry.view.sourceName) names.set(id, entry.view.sourceName);
  }
  const officialName = input.marketplace?.name ?? "claude-plugins-official";
  const summaries: ClaudeMcpMarketplaceSource[] = [
    {
      id: "official",
      name: officialName,
      kind: "official",
      url: null,
      state: "ready",
      count: counts.get("official") ?? 0,
      message: null,
    },
  ];
  for (const [index, url] of input.sourceUrls.entries()) {
    const id = `custom:${index}`;
    const host = (() => {
      try {
        return new URL(url).hostname;
      } catch {
        return "自定义市场";
      }
    })();
    summaries.push({
      id,
      name: names.get(id) ?? host,
      kind: "custom",
      url,
      state: "ready",
      count: counts.get(id) ?? 0,
      message: null,
    });
  }
  return summaries;
}

function parsePersistedCache(raw: string): ReadResult | null {
  try {
    const parsed = persistedCacheSchema.parse(JSON.parse(raw));
    const officialName = parsed.marketplace?.name ?? "claude-plugins-official";
    const orderedServers = parsed.servers.map((entry) => {
      const restored = deserializeCompiledEntry(entry);
      if (restored.view.sourceId) return restored;
      const customMatch = /^custom:(\d+):/u.exec(restored.view.id);
      const sourceId = customMatch ? `custom:${customMatch[1]}` : "official";
      const sourceName = customMatch ? restored.view.pluginTitle : officialName;
      return {
        ...restored,
        view: {
          ...restored.view,
          sourceId,
          sourceName,
        },
      };
    });
    const compiled = new Map<string, CompiledMarketplaceServer>();
    for (const entry of orderedServers) {
      compiled.set(entry.view.id, entry);
    }
    return {
      marketplace: parsed.marketplace,
      compiled,
      orderedServers,
      checked: parsed.checked,
      total: parsed.total,
      unreadable: parsed.unreadable,
      unreadablePlugins: parsed.unreadablePlugins,
      sources: parsed.sources,
      sourceSummaries:
        parsed.sourceSummaries ??
        synthesizeSourceSummaries({
          marketplace: parsed.marketplace,
          sourceUrls: parsed.sources,
          servers: orderedServers,
        }),
      completedAt: parsed.completedAt,
    };
  } catch {
    return null;
  }
}

/** `null` = 文件不存在（404）；其它失败抛错，由调用方记为插件不可读。 */
async function fetchRawFile(
  url: string,
  limits: { timeoutMs: number; maxBytes: number },
): Promise<string | null> {
  const response = await fetch(url, {
    signal: AbortSignal.timeout(limits.timeoutMs),
    headers: {
      accept: "text/plain",
      "user-agent": "KenFutWork-McpMarketplace/1",
    },
  });
  if (response.status === 404) {
    await response.body?.cancel();
    return null;
  }
  if (!response.ok) {
    throw new ClaudeMarketplaceError(`读取失败（HTTP ${response.status}）`);
  }
  const declared = Number(response.headers.get("content-length") ?? "0");
  if (declared > limits.maxBytes) {
    await response.body?.cancel();
    throw new ClaudeMarketplaceError("文件超过大小上限");
  }
  const buffer = await response.arrayBuffer();
  if (buffer.byteLength > limits.maxBytes) {
    throw new ClaudeMarketplaceError("文件超过大小上限");
  }
  return new TextDecoder().decode(buffer);
}

/** 一次读取的可见进度（首次读取时界面看它增长）。 */
interface ReadProgress {
  marketplace: ClaudeMcpMarketplaceSnapshot["marketplace"];
  compiled: Map<string, CompiledMarketplaceServer>;
  /** 已按最终顺序追加的展示条目；读取中只追加，不重排。 */
  orderedServers: CompiledMarketplaceServer[];
  checked: number;
  total: number;
  unreadable: number;
  unreadablePlugins: Array<{ plugin: string; reason: string }>;
  /** 本次读取使用的自定义市场来源（与持久缓存核对）。 */
  sources: string[];
  /** 各市场源（官方 + 自定义）状态与条目数。 */
  sourceSummaries: ClaudeMcpMarketplaceSource[];
}

/** 上一次读完的结果（缓存；刷新期间继续展示它）。 */
interface ReadResult extends ReadProgress {
  completedAt: number;
}

export function createClaudeMarketplaceService(
  options: ClaudeMarketplaceOptions,
): ClaudeMarketplaceService {
  const fetchFile = options.fetchFile ?? fetchRawFile;
  const now = options.now ?? (() => Date.now());

  let result: ReadResult | null = null;
  let progress: ReadProgress | null = null;
  /** 进行中的读取；null = 空闲。 */
  let running: Promise<void> | null = null;
  /** 读取中收到强制刷新时，等当前读完再接着读一次，避免新加的来源等到缓存过期。 */
  let refreshQueued = false;
  /** 最近一次读取的失败原因（有旧结果时只作为提示）。 */
  let failure: string | null = null;
  let lastAttemptAt: number | null = null;
  let cacheTtlMs = 0;
  let cacheHydrated = !options.loadPersistedCache;
  let hydratePromise: Promise<void> | null = null;
  let pendingRead = false;
  let pendingRefresh = false;
  let disposed = false;

  const snapshot = (): ClaudeMarketplaceSnapshot => {
    const picked = result ?? progress;
    // 首次读取没读完：state=loading 并带上已读到的部分；读完是 ready；一直没结果才是 failed
    const state: ClaudeMcpMarketplaceSnapshot["state"] =
      result !== null
        ? "ready"
        : progress !== null
          ? "loading"
          : failure !== null
            ? "failed"
            : "loading";
    return {
      marketplace: picked?.marketplace ?? null,
      state,
      refreshing: running !== null && result !== null,
      checked: progress?.checked ?? result?.checked ?? 0,
      total: progress?.total ?? result?.total ?? 0,
      unreadable: progress?.unreadable ?? result?.unreadable ?? 0,
      completedAt: result?.completedAt ?? null,
      servers: picked?.orderedServers.map((entry) => entry.view) ?? [],
      sources: picked?.sourceSummaries.map((source) => ({ ...source })) ?? [],
      // 有旧结果时把失败原因当提示透出；没有结果时它就是失败原因
      message: failure,
      unreadablePlugins: (progress ?? result)?.unreadablePlugins ?? [],
    };
  };

  const readPlugin = async (
    plugin: MarketplacePlugin,
    limits: ClaudeMarketplaceReadLimits,
  ): Promise<CompiledMarketplaceServer[]> => {
    const resolved = resolvePluginLocation(plugin);
    if (resolved.kind === "noFiles") return [];
    if (resolved.kind === "failed") {
      throw new ClaudeMarketplaceError(resolved.reason);
    }
    const definitions = await readPluginDefinitions({
      readFile: (relativePath) =>
        fetchFile(
          pluginFileUrl(RAW_BASE, resolved.location, relativePath),
          limits,
        ),
    });
    const compiled: CompiledMarketplaceServer[] = [];
    for (const definition of definitions.servers) {
      const entry = compileMarketplaceServer({
        definition,
        plugin,
        userConfig: definitions.userConfig,
      });
      if (entry) {
        compiled.push({
          ...entry,
          view: {
            ...entry.view,
            sourceId: "official",
            sourceName: CLAUDE_OFFICIAL_MARKETPLACE.name,
          },
        });
      }
    }
    return compiled;
  };

  const readCustomSources = async (
    urls: readonly string[],
    sourceNames: Record<string, string>,
    limits: ClaudeMarketplaceReadLimits,
    live: ReadProgress,
    customEntries: CompiledMarketplaceServer[],
  ): Promise<void> => {
    const unique = normalizeSourceUrls(urls);
    if (unique.length === 0) return;
    // 多自定义来源并发读取，完成后按原始顺序写入 customEntries，保证顺序固定。
    const entriesByIndex: CompiledMarketplaceServer[][] = Array.from(
      { length: unique.length },
      () => [],
    );
    let cursor = 0;
    const workerCount = Math.max(
      1,
      Math.min(limits.concurrency, unique.length, 32),
    );
    const worker = async () => {
      while (cursor < unique.length && !disposed) {
        const index = cursor;
        const url = unique[index];
        cursor += 1;
        if (!url) continue;
        const customName = sourceNames[url]?.trim();
        let label = customName || url;
        try {
          const text = await fetchFile(url, limits);
          if (disposed) return;
          if (text === null) {
            throw new ClaudeMarketplaceError("读不到市场清单。");
          }
          let json: unknown;
          try {
            json = JSON.parse(text);
          } catch {
            throw new ClaudeMarketplaceError("清单不是合法 JSON。");
          }
          const parsed = customMcpMarketSourceSchema.safeParse(json);
          if (!parsed.success) {
            throw new ClaudeMarketplaceError("清单需要包含 mcpServers 对象。");
          }
          const hostname = (() => {
            try {
              return new URL(url).hostname;
            } catch {
              return "自定义市场";
            }
          })();
          label = customName || parsed.data.name || hostname || "自定义市场";
          const plugin: MarketplacePlugin = {
            name: label,
            source: url,
            title: label,
            description: parsed.data.description ?? "",
            category: null,
            homepage: null,
            author: null,
          };
          const definitions = Object.entries(parsed.data.mcpServers);
          live.total += definitions.length;
          const sourceEntries: CompiledMarketplaceServer[] = [];
          for (const [serverName, spec] of definitions) {
            const entry = compileMarketplaceServer({
              definition: { name: serverName, spec },
              plugin,
              userConfig: {},
            });
            if (entry) {
              const id = `custom:${index}:${entry.view.id}`;
              const compiledEntry: CompiledMarketplaceServer = {
                ...entry,
                view: {
                  ...entry.view,
                  id,
                  plugin: label,
                  pluginTitle: label,
                  sourceId: `custom:${index}`,
                  sourceName: label,
                },
              };
              live.compiled.set(id, compiledEntry);
              sourceEntries.push(compiledEntry);
            }
            live.checked += 1;
          }
          sourceEntries.sort((left, right) =>
            left.view.serverName.localeCompare(right.view.serverName),
          );
          entriesByIndex[index] = sourceEntries;
          live.sourceSummaries[index + 1] = {
            id: `custom:${index}`,
            name: label,
            kind: "custom",
            url,
            state: "ready",
            count: sourceEntries.length,
            message: null,
          };
        } catch (error) {
          if (disposed) return;
          const reason = error instanceof Error ? error.message : String(error);
          live.total += 1;
          live.checked += 1;
          live.unreadable += 1;
          live.sourceSummaries[index + 1] = {
            id: `custom:${index}`,
            name: label,
            kind: "custom",
            url,
            state: "failed",
            count: 0,
            message: reason,
          };
          if (live.unreadablePlugins.length < 20) {
            live.unreadablePlugins.push({
              plugin: label,
              reason,
            });
          }
          options.logger?.warn(`[mcp] 读取自定义市场 ${url} 失败：`, reason);
        }
      }
    };
    await Promise.all(Array.from({ length: workerCount }, worker));
    if (disposed) return;
    for (const list of entriesByIndex) {
      customEntries.push(...list);
    }
  };

  const run = async (): Promise<void> => {
    failure = null;
    lastAttemptAt = now();
    try {
      const limits = await options.readLimits();
      cacheTtlMs = await options.readCacheTtlMs();
      const text = await fetchFile(MARKETPLACE_URL, limits);
      if (text === null) {
        throw new ClaudeMarketplaceError("读不到 Claude 官方市场清单。");
      }
      const marketplace: MarketplaceFile = parseMarketplaceFile(text);
      if (disposed) return;
      let customSourceUrls: string[] = [];
      let customSourceNames: Record<string, string> = {};
      if (options.readSources) {
        try {
          customSourceUrls = normalizeSourceUrls(await options.readSources());
        } catch (error) {
          options.logger?.warn(
            "[mcp] 读取自定义 MCP 市场来源失败：",
            error instanceof Error ? error.message : String(error),
          );
        }
      }
      if (options.readSourceNames) {
        try {
          customSourceNames = await options.readSourceNames();
        } catch (error) {
          options.logger?.warn(
            "[mcp] 读取自定义 MCP 市场名称失败：",
            error instanceof Error ? error.message : String(error),
          );
        }
      }
      if (disposed) return;
      const live: ReadProgress = {
        marketplace: { name: marketplace.name, owner: marketplace.owner },
        compiled: new Map(),
        orderedServers: [],
        checked: 0,
        total: marketplace.plugins.length,
        unreadable: 0,
        unreadablePlugins: [],
        sources: customSourceUrls,
        sourceSummaries: [
          {
            id: "official",
            name: marketplace.name,
            kind: "official",
            url: null,
            state: "loading",
            count: 0,
            message: null,
          },
          ...customSourceUrls.map((url, index) => {
            const customName = customSourceNames[url]?.trim();
            const host = (() => {
              try {
                return new URL(url).hostname;
              } catch {
                return "自定义市场";
              }
            })();
            return {
              id: `custom:${index}`,
              name: customName || host,
              kind: "custom" as const,
              url,
              state: "loading" as const,
              count: 0,
              message: null,
            };
          }),
        ],
      };
      progress = live;
      const customEntries: CompiledMarketplaceServer[] = [];
      const customRead = customSourceUrls.length
        ? readCustomSources(
            customSourceUrls,
            customSourceNames,
            limits,
            live,
            customEntries,
          ).catch((error) => {
            options.logger?.warn(
              "[mcp] 读取自定义 MCP 市场来源失败：",
              error instanceof Error ? error.message : String(error),
            );
          })
        : Promise.resolve();
      const orderedPlugins = [...marketplace.plugins].sort((left, right) =>
        left.name.localeCompare(right.name),
      );
      const settled = new Map<number, CompiledMarketplaceServer[]>();
      let flushIndex = 0;
      const flushSettled = () => {
        while (settled.has(flushIndex)) {
          const entries = settled.get(flushIndex) ?? [];
          settled.delete(flushIndex);
          live.orderedServers.push(...entries);
          if (live.sourceSummaries[0]) {
            live.sourceSummaries[0] = {
              ...live.sourceSummaries[0],
              count: live.orderedServers.length,
            };
          }
          flushIndex += 1;
        }
      };
      let cursor = 0;
      const worker = async () => {
        while (cursor < orderedPlugins.length && !disposed) {
          const index = cursor;
          const plugin = orderedPlugins[index];
          cursor += 1;
          if (!plugin) continue;
          let entries: CompiledMarketplaceServer[] = [];
          try {
            const loaded = await readPlugin(plugin, limits);
            if (disposed) return;
            entries = [...loaded].sort((left, right) =>
              left.view.serverName.localeCompare(right.view.serverName),
            );
            for (const entry of entries) {
              live.compiled.set(entry.view.id, entry);
            }
          } catch (error) {
            if (disposed) return;
            live.unreadable += 1;
            if (live.unreadablePlugins.length < 20) {
              live.unreadablePlugins.push({
                plugin: plugin.name,
                reason: error instanceof Error ? error.message : String(error),
              });
            }
            options.logger?.warn(
              `[mcp] 读取市场插件 ${plugin.name} 失败：`,
              error instanceof Error ? error.message : String(error),
            );
          }
          live.checked += 1;
          settled.set(index, entries);
          flushSettled();
        }
      };
      await Promise.all([
        ...Array.from(
          { length: Math.max(1, Math.min(limits.concurrency, 32)) },
          worker,
        ),
        customRead,
      ]);
      if (disposed) return;
      if (live.sourceSummaries[0]) {
        live.sourceSummaries[0] = {
          ...live.sourceSummaries[0],
          state: "ready",
          count: live.orderedServers.length,
        };
      }
      // 自定义来源排在官方插件之后，等两边都读完再整体追加，读取过程只追加不重排。
      live.orderedServers.push(...customEntries);
      const finished: ReadResult = { ...live, completedAt: now() };
      // 读完才整体替换：刷新期间界面继续看旧结果
      result = finished;
      options.logger?.info(
        `[mcp] Claude 市场读取完成：${live.total} 个插件、${live.compiled.size} 个 MCP 服务、${live.unreadable} 个插件读取失败`,
      );
      if (options.savePersistedCache && !disposed) {
        try {
          await options.savePersistedCache(
            JSON.stringify({
              version: 1,
              completedAt: finished.completedAt,
              marketplace: finished.marketplace,
              checked: finished.checked,
              total: finished.total,
              unreadable: finished.unreadable,
              unreadablePlugins: finished.unreadablePlugins,
              sources: finished.sources,
              sourceSummaries: finished.sourceSummaries,
              servers: finished.orderedServers.map(serializeCompiledEntry),
            }),
          );
        } catch (error) {
          options.logger?.warn(
            "[mcp] 保存 Claude 市场持久缓存失败：",
            error instanceof Error ? error.message : String(error),
          );
        }
      }
    } catch (error) {
      if (disposed) return;
      failure = error instanceof Error ? error.message : String(error);
      options.logger?.warn("[mcp] Claude 市场读取失败：", failure);
    } finally {
      if (!disposed) progress = null;
    }
  };

  async function hydrate(): Promise<void> {
    try {
      try {
        cacheTtlMs = await options.readCacheTtlMs();
      } catch (error) {
        options.logger?.warn(
          "[mcp] 读取 Claude 市场缓存有效时长失败：",
          error instanceof Error ? error.message : String(error),
        );
      }
      const raw = await options.loadPersistedCache?.();
      if (!raw || disposed) return;
      const restored = parsePersistedCache(raw);
      if (!restored) {
        options.logger?.warn("[mcp] Claude 市场持久缓存格式无效，已忽略");
        return;
      }
      if (options.readSources) {
        try {
          const currentSources = normalizeSourceUrls(
            await options.readSources(),
          );
          if (!sameTextList(currentSources, restored.sources)) return;
        } catch (error) {
          options.logger?.warn(
            "[mcp] 核对自定义 MCP 市场来源失败：",
            error instanceof Error ? error.message : String(error),
          );
          return;
        }
      } else if (restored.sources.length > 0) {
        return;
      }
      if (result === null && !disposed) result = restored;
    } catch (error) {
      options.logger?.warn(
        "[mcp] 读取 Claude 市场持久缓存失败：",
        error instanceof Error ? error.message : String(error),
      );
    } finally {
      cacheHydrated = true;
      hydratePromise = null;
      const force = pendingRefresh;
      const wantRead = pendingRead || force || options.prewarm === true;
      pendingRead = false;
      pendingRefresh = false;
      if (wantRead && !disposed) startRead(force);
    }
  }

  function startRead(force: boolean): void {
    if (disposed) return;
    if (!cacheHydrated) {
      pendingRead = true;
      if (force) pendingRefresh = true;
      return;
    }
    if (running) {
      if (force) refreshQueued = true;
      return;
    }
    if (!force) {
      if (result !== null && now() - result.completedAt <= cacheTtlMs) return;
      if (
        result === null &&
        failure !== null &&
        lastAttemptAt !== null &&
        now() - lastAttemptAt < FAILED_RETRY_INTERVAL_MS
      ) {
        return;
      }
    }
    const task = run().finally(() => {
      if (running === task) running = null;
      if (refreshQueued && !disposed) {
        refreshQueued = false;
        startRead(true);
      }
    });
    running = task;
  }

  if (options.loadPersistedCache) {
    hydratePromise = hydrate();
  } else if (options.prewarm) {
    startRead(false);
  }

  return {
    read() {
      startRead(false);
      return snapshot();
    },
    ready() {
      return hydratePromise ?? Promise.resolve();
    },
    find(id) {
      const found = result?.compiled.get(id) ?? progress?.compiled.get(id);
      if (!found) {
        throw new ClaudeMarketplaceError(
          "这个服务不在当前市场结果里，请刷新市场后再试。",
        );
      }
      return found;
    },
    refresh() {
      startRead(true);
      return snapshot();
    },
    async probe(rawUrl) {
      const normalized = rawUrl.trim();
      let parsedUrl: URL;
      try {
        parsedUrl = new URL(normalized);
      } catch {
        throw new ClaudeMarketplaceError("请输入有效的 http(s) 市场清单地址。");
      }
      if (parsedUrl.protocol !== "http:" && parsedUrl.protocol !== "https:") {
        throw new ClaudeMarketplaceError("市场清单地址只支持 http 或 https。");
      }
      const limits = await options.readLimits();
      const text = await fetchFile(parsedUrl.toString(), limits);
      if (text === null) {
        throw new ClaudeMarketplaceError(
          "读不到市场清单，请确认地址可公开访问。",
        );
      }
      let json: unknown;
      try {
        json = JSON.parse(text);
      } catch {
        throw new ClaudeMarketplaceError("清单不是合法 JSON。");
      }
      const parsed = customMcpMarketSourceSchema.safeParse(json);
      if (!parsed.success) {
        throw new ClaudeMarketplaceError("清单需要包含 mcpServers 对象。");
      }
      const hostname = parsedUrl.hostname || "自定义市场";
      const label = parsed.data.name ?? hostname;
      const plugin: MarketplacePlugin = {
        name: label,
        source: parsedUrl.toString(),
        title: label,
        description: parsed.data.description ?? "",
        category: null,
        homepage: null,
        author: null,
      };
      const count = Object.entries(parsed.data.mcpServers).filter(
        ([serverName, spec]) =>
          compileMarketplaceServer({
            definition: { name: serverName, spec },
            plugin,
            userConfig: {},
          }) !== null,
      ).length;
      if (count === 0) {
        throw new ClaudeMarketplaceError("清单里没有可用 MCP 服务条目。");
      }
      return {
        url: parsedUrl.toString(),
        name: label,
        description: parsed.data.description ?? null,
        count,
        kind: "mcp",
      };
    },
    shutdown() {
      disposed = true;
    },
  };
}
