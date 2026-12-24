import type {
  HostMcpMarketplaceServer,
  HostMcpMarketplaceSnapshot,
  HostMcpMarketplaceSource,
  HostMcpRegistryServer,
  IPlatformService,
} from "@zcode/shared";
import { cn } from "@zui/components/lib/utils.js";
import { Badge } from "@zui/components/ui/badge.js";
import { Button } from "@zui/components/ui/button.js";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@zui/components/ui/dialog.js";
import { Input } from "@zui/components/ui/input.js";
import { useZCodeIntl } from "@zui/i18n/IntlProvider.js";
import {
  MarketplaceLoadingSpinner,
  MarketplacePaginationBar,
  MarketplaceSourceBar,
  type MarketplaceSourcePillItem,
  readStoredPageSize,
  writeStoredPageSize,
} from "@zui/settings/marketplaceDialogParts.js";
import { SETTINGS_LARGE_DIALOG_CLASSNAME } from "@zui/settings/SettingsPageParts.js";
import { Loader2, RefreshCw, Search } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

type McpMarketplace = NonNullable<IPlatformService["mcpMarketplace"]>;

/** 输入停止后延迟这么久再筛选，避免每敲一个字符重排整表。 */
const FILTER_DEBOUNCE_MS = 200;
/** 首次尚未拿到任何条目时的高频轮询间隔，尽快展示第一批结果。 */
const PROGRESS_POLL_FAST_MS = 400;
/** 已有部分条目后的常规轮询间隔。 */
const PROGRESS_POLL_MS = 1_200;
/** MCP 市场每页条数偏好存储键。 */
const PAGE_SIZE_STORAGE_KEY = "kfw:mcp-marketplace-page-size";

/**
 * 按 marketplace 实例缓存最近一次成功读取的快照：
 * 关闭再打开弹窗时直接呈现缓存内容并后台同步，消除二次打开时的空屏闪动。
 */
const snapshotCache = new WeakMap<McpMarketplace, HostMcpMarketplaceSnapshot>();

/**
 * Claude Code 官方市场 + 用户自定义 MCP 市场清单。
 *
 * 服务随插件分发（`.mcp.json` / `plugin.json`），首次读取期间按进度轮询，
 * 列表只追加已按固定顺序确定的条目，加载完成不改变原有顺序。
 * 需要填写变量的服务在点击添加时再弹出配置弹窗，列表行不再内嵌输入框。
 */
export function McpMarketplaceDialog({
  open,
  onOpenChange,
  marketplace,
  installedNames,
  onAdded,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  marketplace: McpMarketplace;
  /** 已存在的 server 名（显示「已添加」）。 */
  installedNames: ReadonlySet<string>;
  /** 每添加成功一个服务调用一次，调用方据此刷新服务列表。 */
  onAdded: () => void;
}) {
  // 每次打开换一个 key，内部状态（筛选词、当前页、填写值、添加进度）回到初始态
  const [openCount, setOpenCount] = useState(0);
  useEffect(() => {
    if (open) setOpenCount((count) => count + 1);
  }, [open]);
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        className={`${SETTINGS_LARGE_DIALOG_CLASSNAME} overflow-hidden rounded-2xl p-0`}
      >
        {open ? (
          <MarketplaceBody
            key={openCount}
            marketplace={marketplace}
            installedNames={installedNames}
            onAdded={onAdded}
          />
        ) : null}
      </DialogContent>
    </Dialog>
  );
}

function resolveSourceId(server: HostMcpMarketplaceServer): string {
  if (server.sourceId) return server.sourceId;
  const customMatch = /^custom:(\d+):/u.exec(server.id);
  return customMatch ? `custom:${customMatch[1]}` : "official";
}

const REGISTRY_SOURCE_ID = "registry";

function mapRegistryServerToMarketplace(
  server: HostMcpRegistryServer,
  registryLabel: string,
): HostMcpMarketplaceServer & { registryServer?: HostMcpRegistryServer } {
  const summary =
    server.kind === "http"
      ? (server.suggestedUrl ?? "")
      : [server.suggestedCommand ?? "", ...server.suggestedArgs]
          .filter(Boolean)
          .join(" ");
  return {
    id: `${REGISTRY_SOURCE_ID}:${server.name}`,
    serverName: server.name,
    suggestedName: server.suggestedName,
    plugin: server.name,
    pluginTitle: server.version ? `v${server.version}` : registryLabel,
    description: server.description,
    author: null,
    category: null,
    homepage: server.repositoryUrl,
    kind: server.kind,
    sourceId: REGISTRY_SOURCE_ID,
    sourceName: registryLabel,
    summary,
    inputs: [],
    addable: server.installable,
    unsupportedReason: server.unsupportedReason,
    registryServer: server,
  };
}

function buildSourceList(
  snapshot: HostMcpMarketplaceSnapshot | null,
  officialLabel: string,
  registryLabel: string | null,
  registryCount: number,
  registryState: "loading" | "ready" | "failed",
  registryMessage: string | null,
): HostMcpMarketplaceSource[] {
  const base: HostMcpMarketplaceSource[] = [];
  if (snapshot) {
    if (snapshot.sources && snapshot.sources.length > 0) {
      base.push(
        ...snapshot.sources.map((source) =>
          source.kind === "official"
            ? { ...source, name: officialLabel }
            : source,
        ),
      );
    } else {
      const counts = new Map<string, number>();
      const names = new Map<string, string>();
      for (const server of snapshot.servers) {
        const id = resolveSourceId(server);
        counts.set(id, (counts.get(id) ?? 0) + 1);
        if (server.sourceName) names.set(id, server.sourceName);
      }
      base.push({
        id: "official",
        name: officialLabel,
        kind: "official",
        url: null,
        state: snapshot.state === "failed" ? "failed" : snapshot.state,
        count: counts.get("official") ?? 0,
        message: snapshot.state === "failed" ? snapshot.message : null,
      });
      for (const [id, count] of counts.entries()) {
        if (id === "official") continue;
        base.push({
          id,
          name: names.get(id) ?? id,
          kind: "custom",
          url: null,
          state: "ready",
          count,
          message: null,
        });
      }
    }
  }
  if (registryLabel) {
    base.push({
      id: REGISTRY_SOURCE_ID,
      name: registryLabel,
      kind: "builtin",
      url: "https://registry.modelcontextprotocol.io",
      state: registryState,
      count: registryCount,
      message: registryMessage,
    });
  }
  return base;
}

function MarketplaceBody({
  marketplace,
  installedNames,
  onAdded,
}: {
  marketplace: McpMarketplace;
  installedNames: ReadonlySet<string>;
  onAdded: () => void;
}) {
  const { intl } = useZCodeIntl();
  const market = useMarketplaceSnapshot(marketplace);
  const addState = useMarketplaceAdd(marketplace, onAdded);
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState("");
  const [activeSourceId, setActiveSourceId] = useState("all");
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(() =>
    readStoredPageSize(PAGE_SIZE_STORAGE_KEY),
  );
  const appliedFilterRef = useRef(filter);
  const listScrollRef = useRef<HTMLDivElement | null>(null);
  const [configuring, setConfiguring] =
    useState<HostMcpMarketplaceServer | null>(null);

  useEffect(() => {
    const timer = window.setTimeout(() => setFilter(query), FILTER_DEBOUNCE_MS);
    return () => window.clearTimeout(timer);
  }, [query]);

  useEffect(() => {
    if (appliedFilterRef.current === filter) return;
    appliedFilterRef.current = filter;
    setPage(1);
    listScrollRef.current?.scrollTo({ top: 0 });
  }, [filter]);

  const officialLabel = intl.formatMessage({
    id: "settings.mcp.marketplace.officialSource",
  });
  const registrySupported = Boolean(marketplace.searchRegistry);
  const registryLabel = intl.formatMessage({
    id: "settings.mcp.marketplace.registrySource",
  });
  const [registryServers, setRegistryServers] = useState<
    readonly HostMcpRegistryServer[]
  >([]);
  const [registryLoading, setRegistryLoading] = useState(false);
  const [registryError, setRegistryError] = useState<string | null>(null);
  const registryRequestRef = useRef(0);
  const loadRegistry = useCallback(
    async (searchQuery: string, forceRefresh = false) => {
      const searchFn = marketplace.searchRegistry;
      if (!searchFn) return;
      const reqId = ++registryRequestRef.current;
      setRegistryLoading(true);
      setRegistryError(null);
      try {
        const res = await searchFn({
          query: searchQuery,
          limit: 50,
          ...(forceRefresh ? { refresh: true } : {}),
        });
        if (reqId !== registryRequestRef.current) return;
        setRegistryServers(res.servers);
      } catch (cause) {
        if (reqId !== registryRequestRef.current) return;
        setRegistryError(
          cause instanceof Error ? cause.message : String(cause),
        );
      } finally {
        if (reqId === registryRequestRef.current) {
          setRegistryLoading(false);
        }
      }
    },
    [marketplace],
  );
  useEffect(() => {
    if (!registrySupported) return;
    if (activeSourceId !== REGISTRY_SOURCE_ID) return;
    void loadRegistry(filter, false);
  }, [activeSourceId, filter, loadRegistry, registrySupported]);
  const mappedRegistryServers = useMemo(
    () =>
      registryServers.map((server) =>
        mapRegistryServerToMarketplace(server, registryLabel),
      ),
    [registryLabel, registryServers],
  );
  const registryState: "loading" | "ready" | "failed" = registryLoading
    ? "loading"
    : registryError
      ? "failed"
      : "ready";
  const sources = useMemo(
    () =>
      buildSourceList(
        market.snapshot,
        officialLabel,
        registrySupported ? registryLabel : null,
        mappedRegistryServers.length,
        registryState,
        registryError,
      ),
    [
      mappedRegistryServers.length,
      market.snapshot,
      officialLabel,
      registryError,
      registryLabel,
      registryState,
      registrySupported,
    ],
  );
  const effectiveSourceId = useMemo(() => {
    if (activeSourceId === "all") return "all";
    return sources.some((source) => source.id === activeSourceId)
      ? activeSourceId
      : "all";
  }, [activeSourceId, sources]);
  const activeSource = useMemo(
    () => sources.find((source) => source.id === effectiveSourceId) ?? null,
    [effectiveSourceId, sources],
  );
  const sourcePillItems: MarketplaceSourcePillItem[] = useMemo(
    () =>
      sources.map((source) => ({
        id: source.id,
        name: source.name,
        count: source.count,
        state: source.state,
        message: source.message,
      })),
    [sources],
  );
  const showSourceBadge = effectiveSourceId === "all" && sources.length > 1;
  const isRegistryActive = effectiveSourceId === REGISTRY_SOURCE_ID;

  const scopedServers = useMemo(() => {
    if (isRegistryActive) return mappedRegistryServers;
    if (effectiveSourceId === "all") return market.servers;
    return market.servers.filter(
      (server) => resolveSourceId(server) === effectiveSourceId,
    );
  }, [
    effectiveSourceId,
    isRegistryActive,
    mappedRegistryServers,
    market.servers,
  ]);

  const visible = useMemo(
    () =>
      isRegistryActive ? scopedServers : filterServers(scopedServers, filter),
    [filter, isRegistryActive, scopedServers],
  );
  const totalPages = Math.max(1, Math.ceil(visible.length / pageSize));
  const currentPage = Math.min(page, totalPages);
  const startIndex = (currentPage - 1) * pageSize;
  const paged = useMemo(
    () => visible.slice(startIndex, startIndex + pageSize),
    [visible, startIndex, pageSize],
  );

  const goToPage = useCallback(
    (nextPage: number) => {
      const clamped = Math.max(1, Math.min(nextPage, totalPages));
      setPage(clamped);
      listScrollRef.current?.scrollTo({ top: 0 });
    },
    [totalPages],
  );

  const handleSelectSource = useCallback((sourceId: string) => {
    setActiveSourceId(sourceId);
    setPage(1);
    listScrollRef.current?.scrollTo({ top: 0 });
  }, []);

  const handlePageSizeChange = useCallback((nextSize: number) => {
    setPageSize(nextSize);
    writeStoredPageSize(PAGE_SIZE_STORAGE_KEY, nextSize);
    setPage(1);
    listScrollRef.current?.scrollTo({ top: 0 });
  }, []);

  const addServer = addState.add;
  const requestAdd = (
    server: HostMcpMarketplaceServer & {
      registryServer?: HostMcpRegistryServer;
    },
  ) => {
    const addRegistryServer = marketplace.addRegistryServer;
    if (server.registryServer && addRegistryServer) {
      const target = server.registryServer;
      void addState.addCustom(server.id, () =>
        addRegistryServer({
          name: target.suggestedName,
          kind: target.kind,
          ...(target.kind === "stdio"
            ? {
                command: target.suggestedCommand ?? undefined,
                args: target.suggestedArgs,
              }
            : { url: target.suggestedUrl ?? undefined }),
        }),
      );
      return;
    }
    if (server.inputs.length > 0) {
      setConfiguring(server);
      return;
    }
    void addServer({
      id: server.id,
      name: server.suggestedName,
      values: {},
    });
  };

  const isHeaderBusy = isRegistryActive
    ? registryLoading
    : market.loading || market.refreshing;
  const handleRefresh = () => {
    if (isRegistryActive) {
      void loadRegistry(filter, true);
    } else {
      market.refresh();
    }
  };
  const selectedSourceFailed =
    activeSource?.state === "failed" && scopedServers.length === 0;
  const showPagination = isRegistryActive
    ? !registryError && !registryLoading && visible.length > 0
    : market.snapshot !== null &&
      market.snapshot.state !== "failed" &&
      !selectedSourceFailed &&
      visible.length > 0;

  return (
    <div className="flex h-full min-h-0 min-w-0 flex-col">
      <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-3 overflow-hidden p-4 sm:p-5">
        <DialogHeader className="shrink-0 sm:-mt-1">
          <div className="flex items-center justify-between gap-2 pr-8">
            <DialogTitle className="flex min-w-0 items-center text-ui-lg">
              <span className="min-w-0 truncate">
                {intl.formatMessage({ id: "settings.mcp.marketplace.title" })}
              </span>
            </DialogTitle>
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              aria-label={intl.formatMessage({
                id: "settings.mcp.marketplace.refresh",
              })}
              aria-busy={isHeaderBusy}
              disabled={isHeaderBusy}
              onClick={handleRefresh}
            >
              <RefreshCw
                className={cn("size-3.5", isHeaderBusy && "animate-spin")}
                aria-hidden="true"
              />
            </Button>
          </div>
        </DialogHeader>

        <div className="relative shrink-0">
          <Search
            className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-foreground-subtlest"
            aria-hidden="true"
          />
          <Input
            type="search"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder={intl.formatMessage({
              id: "settings.mcp.marketplace.searchPlaceholder",
            })}
            aria-label={intl.formatMessage({
              id: "settings.mcp.marketplace.searchPlaceholder",
            })}
            className="pl-8"
          />
        </div>

        <MarketplaceSourceBar
          sources={sourcePillItems}
          activeSourceId={effectiveSourceId}
          allLabel={intl.formatMessage({
            id: "settings.mcp.marketplace.allSources",
          })}
          onSelect={handleSelectSource}
          testIdPrefix="mcp-marketplace"
        />

        <div className="min-h-0 flex-1 overflow-hidden rounded-xl border border-border bg-card">
          <div ref={listScrollRef} className="h-full overflow-auto p-2 sm:p-3">
            {selectedSourceFailed ? (
              <MarketplaceUnavailable
                message={
                  activeSource?.message ??
                  intl.formatMessage({
                    id: "settings.mcp.marketplace.sourceFailed",
                  })
                }
                onRetry={handleRefresh}
              />
            ) : isRegistryActive && registryLoading && visible.length === 0 ? (
              <MarketplaceLoadingSpinner
                label={intl.formatMessage({
                  id: "settings.mcp.marketplace.loading",
                })}
                fill
              />
            ) : isRegistryActive ? (
              <MarketplaceContent
                market={{
                  ...market,
                  snapshot: {
                    marketplace: null,
                    state: "ready",
                    refreshing: registryLoading,
                    checked: mappedRegistryServers.length,
                    total: mappedRegistryServers.length,
                    unreadable: 0,
                    completedAt: null,
                    servers: mappedRegistryServers,
                    message: registryError,
                  },
                  failed: Boolean(registryError),
                  loading: registryLoading,
                  refreshing: registryLoading,
                  refresh: handleRefresh,
                }}
                visible={paged}
                totalMatched={visible.length}
                isLastPage={currentPage >= totalPages}
                showSourceBadge={false}
                addState={addState}
                installedNames={installedNames}
                onRequestAdd={requestAdd}
              />
            ) : (
              <MarketplaceContent
                market={market}
                visible={paged}
                totalMatched={visible.length}
                isLastPage={currentPage >= totalPages}
                showSourceBadge={showSourceBadge}
                addState={addState}
                installedNames={installedNames}
                onRequestAdd={requestAdd}
              />
            )}
          </div>
        </div>

        {showPagination ? (
          <MarketplacePaginationBar
            currentPage={currentPage}
            totalPages={totalPages}
            pageSize={pageSize}
            loadingMore={
              market.snapshot?.state === "loading" || market.refreshing
            }
            paginationLabel={intl.formatMessage({
              id: "settings.mcp.marketplace.paginationLabel",
            })}
            rangeText={intl.formatMessage(
              { id: "settings.mcp.marketplace.pageRange" },
              {
                start: startIndex + 1,
                end: startIndex + paged.length,
                total: visible.length,
              },
            )}
            pageSizeLabel={intl.formatMessage({
              id: "settings.mcp.marketplace.pageSize",
            })}
            pageSizeOptionText={(size) =>
              intl.formatMessage(
                { id: "settings.mcp.marketplace.pageSizeOption" },
                { size },
              )
            }
            prevLabel={intl.formatMessage({
              id: "settings.mcp.marketplace.prevPage",
            })}
            nextLabel={intl.formatMessage({
              id: "settings.mcp.marketplace.nextPage",
            })}
            pageNumberLabel={(target) =>
              intl.formatMessage(
                { id: "settings.mcp.marketplace.pageNumber" },
                { page: target },
              )
            }
            onPageChange={goToPage}
            onPageSizeChange={handlePageSizeChange}
            testIdPrefix="mcp-marketplace"
          />
        ) : null}
      </div>
      {configuring ? (
        <McpMarketplaceConfigDialog
          key={configuring.id}
          server={configuring}
          addState={addState}
          onClose={() => setConfiguring(null)}
        />
      ) : null}
    </div>
  );
}

/** 比较两次快照的关键内容，未变化时保留旧引用避免列表无意义重渲染。 */
function isSameSnapshot(
  previous: HostMcpMarketplaceSnapshot | null,
  next: HostMcpMarketplaceSnapshot,
): boolean {
  if (!previous) return false;
  if (
    previous.state !== next.state ||
    previous.refreshing !== next.refreshing ||
    previous.checked !== next.checked ||
    previous.total !== next.total ||
    previous.unreadable !== next.unreadable ||
    previous.completedAt !== next.completedAt ||
    previous.message !== next.message ||
    previous.servers.length !== next.servers.length ||
    (previous.sources?.length ?? 0) !== (next.sources?.length ?? 0)
  ) {
    return false;
  }
  const prevSources = previous.sources ?? [];
  const nextSources = next.sources ?? [];
  for (let index = 0; index < nextSources.length; index += 1) {
    const a = prevSources[index];
    const b = nextSources[index];
    if (
      !a ||
      !b ||
      a.id !== b.id ||
      a.state !== b.state ||
      a.count !== b.count ||
      a.message !== b.message
    ) {
      return false;
    }
  }
  const len = next.servers.length;
  if (len === 0) return true;
  return (
    previous.servers[0]?.id === next.servers[0]?.id &&
    previous.servers[len - 1]?.id === next.servers[len - 1]?.id
  );
}

/**
 * 市场快照：
 * - 二次打开弹窗直接复用最近一次成功快照并在后台静默同步，零闪白；
 * - 首次读取或刷新期间使用串行定时轮询（前一次返回后再计下次间隔，避免慢网堆积）；
 * - 空列表阶段高频轮询尽快出首批结果，有条目后降频到常规间隔。
 */
function useMarketplaceSnapshot(marketplace: McpMarketplace) {
  const [snapshot, setSnapshot] = useState<HostMcpMarketplaceSnapshot | null>(
    () => snapshotCache.get(marketplace) ?? null,
  );
  const [failed, setFailed] = useState(false);
  const [manualRefreshing, setManualRefreshing] = useState(false);
  const requestIdRef = useRef(0);
  const timerRef = useRef<number | null>(null);
  const disposedRef = useRef(false);

  const clearPollTimer = useCallback(() => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  const load = useCallback(
    async (refresh: boolean) => {
      clearPollTimer();
      const requestId = ++requestIdRef.current;
      if (refresh) {
        setManualRefreshing(true);
        setFailed(false);
      }
      try {
        const next = await marketplace.read(refresh ? { refresh: true } : {});
        if (disposedRef.current || requestId !== requestIdRef.current) return;
        if (next.state !== "failed") {
          snapshotCache.set(marketplace, next);
        }
        setSnapshot((previous) =>
          isSameSnapshot(previous, next) ? previous : next,
        );
        setFailed(false);
        const shouldPoll = next.state === "loading" || next.refreshing === true;
        if (shouldPoll) {
          const delayMs =
            next.servers.length === 0
              ? PROGRESS_POLL_FAST_MS
              : PROGRESS_POLL_MS;
          timerRef.current = window.setTimeout(() => {
            if (!disposedRef.current && requestId === requestIdRef.current) {
              void load(false);
            }
          }, delayMs);
        }
      } catch {
        if (disposedRef.current || requestId !== requestIdRef.current) return;
        setFailed(true);
      } finally {
        if (!disposedRef.current && requestId === requestIdRef.current) {
          setManualRefreshing(false);
        }
      }
    },
    [clearPollTimer, marketplace],
  );

  useEffect(() => {
    disposedRef.current = false;
    void load(false);
    return () => {
      disposedRef.current = true;
      requestIdRef.current += 1;
      clearPollTimer();
    };
  }, [clearPollTimer, load]);

  const servers = snapshot?.servers ?? [];
  const reading = snapshot === null || snapshot.state === "loading";
  const refreshing = manualRefreshing || snapshot?.refreshing === true;
  return {
    servers,
    snapshot,
    failed,
    loading: reading && !failed,
    refreshing,
    refresh: (): void => {
      void load(true);
    },
  };
}

function filterServers(
  servers: readonly HostMcpMarketplaceServer[],
  query: string,
): readonly HostMcpMarketplaceServer[] {
  const terms = query
    .toLowerCase()
    .split(/\s+/u)
    .filter((term) => term.length > 0);
  if (terms.length === 0) return servers;
  return servers.filter((server) => {
    const haystack = [
      server.serverName,
      server.pluginTitle,
      server.plugin,
      server.description,
      server.category ?? "",
      server.author ?? "",
      server.sourceName ?? "",
    ]
      .join(" ")
      .toLowerCase();
    return terms.every((term) => haystack.includes(term));
  });
}

/** 添加一个服务：记录进行中、添加成功与添加失败的条目 id。 */
function useMarketplaceAdd(marketplace: McpMarketplace, onAdded: () => void) {
  const [busy, setBusy] = useState<ReadonlySet<string>>(() => new Set());
  const [addFailed, setAddFailed] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const [addedHere, setAddedHere] = useState<ReadonlySet<string>>(
    () => new Set(),
  );

  const add = useCallback(
    async (input: Parameters<McpMarketplace["add"]>[0]): Promise<boolean> => {
      const identity = input.id;
      setBusy((previous) => new Set(previous).add(identity));
      setAddFailed((previous) => {
        const next = new Set(previous);
        next.delete(identity);
        return next;
      });
      try {
        // 此前已添加过的也通知调用方刷新：服务列表与市场状态以此保持一致
        await marketplace.add(input);
        setAddedHere((previous) => new Set(previous).add(identity));
        onAdded();
        return true;
      } catch {
        setAddFailed((previous) => new Set(previous).add(identity));
        return false;
      } finally {
        setBusy((previous) => {
          const next = new Set(previous);
          next.delete(identity);
          return next;
        });
      }
    },
    [marketplace, onAdded],
  );

  const addCustom = useCallback(
    async (
      identity: string,
      action: () => Promise<{ status: "added" | "alreadyInstalled" }>,
    ): Promise<boolean> => {
      setBusy((previous) => new Set(previous).add(identity));
      setAddFailed((previous) => {
        const next = new Set(previous);
        next.delete(identity);
        return next;
      });
      try {
        await action();
        setAddedHere((previous) => new Set(previous).add(identity));
        onAdded();
        return true;
      } catch {
        setAddFailed((previous) => new Set(previous).add(identity));
        return false;
      } finally {
        setBusy((previous) => {
          const next = new Set(previous);
          next.delete(identity);
          return next;
        });
      }
    },
    [onAdded],
  );

  return { busy, addFailed, addedHere, add, addCustom };
}

function MarketplaceContent({
  market,
  visible,
  totalMatched,
  isLastPage,
  showSourceBadge,
  addState,
  installedNames,
  onRequestAdd,
}: {
  market: ReturnType<typeof useMarketplaceSnapshot>;
  visible: readonly HostMcpMarketplaceServer[];
  totalMatched: number;
  isLastPage: boolean;
  showSourceBadge: boolean;
  addState: ReturnType<typeof useMarketplaceAdd>;
  installedNames: ReadonlySet<string>;
  onRequestAdd: (server: HostMcpMarketplaceServer) => void;
}) {
  const { intl } = useZCodeIntl();
  const snapshot = market.snapshot;
  const loadingLabel = intl.formatMessage({
    id: "settings.mcp.marketplace.loading",
  });

  if (market.failed && !snapshot) {
    return (
      <MarketplaceUnavailable
        message={intl.formatMessage({
          id: "settings.mcp.marketplace.unavailable",
        })}
        onRetry={market.refresh}
      />
    );
  }
  if (snapshot === null) {
    return <MarketplaceLoadingSpinner label={loadingLabel} fill />;
  }
  if (snapshot.state === "failed") {
    if (market.refreshing) {
      return <MarketplaceLoadingSpinner label={loadingLabel} fill />;
    }
    return (
      <MarketplaceUnavailable
        message={
          snapshot.message ??
          intl.formatMessage({ id: "settings.mcp.marketplace.unavailable" })
        }
        onRetry={market.refresh}
      />
    );
  }

  const loadingMore = snapshot.state === "loading";
  const refreshing = market.refreshing;
  if ((loadingMore || refreshing) && totalMatched === 0) {
    return <MarketplaceLoadingSpinner label={loadingLabel} fill />;
  }
  if (totalMatched === 0) {
    return (
      <div className="flex h-full min-h-48 items-center justify-center px-4 py-10 text-center text-ui-base text-foreground-subtle">
        {intl.formatMessage({ id: "settings.mcp.marketplace.empty" })}
      </div>
    );
  }

  // 已有数据时不再在列表顶部插转圈，避免加载完成时整张列表向上跳动；
  // 首次增量加载中（且在最后一页或仅有一页时）在列表底部平滑承接转圈指示。
  const showFooterSpinner = loadingMore && isLastPage;

  return (
    <div className="flex min-w-0 flex-col">
      <ul className="flex flex-col">
        {visible.map((server) => (
          <MarketplaceItem
            key={server.id}
            server={server}
            showSourceBadge={showSourceBadge}
            addState={addState}
            installed={installedNames.has(server.suggestedName)}
            onRequestAdd={onRequestAdd}
          />
        ))}
      </ul>
      {showFooterSpinner ? (
        <MarketplaceLoadingSpinner label={loadingLabel} />
      ) : null}
    </div>
  );
}

function MarketplaceItem({
  server,
  showSourceBadge,
  addState,
  installed,
  onRequestAdd,
}: {
  server: HostMcpMarketplaceServer;
  showSourceBadge: boolean;
  addState: ReturnType<typeof useMarketplaceAdd>;
  installed: boolean;
  onRequestAdd: (server: HostMcpMarketplaceServer) => void;
}) {
  const { intl } = useZCodeIntl();
  const isBusy = addState.busy.has(server.id);
  const isAdded = installed || addState.addedHere.has(server.id);
  return (
    <li
      data-testid="mcp-marketplace-item"
      className="flex items-start gap-3 rounded-lg px-2 py-2.5 transition-colors hover:bg-hover"
    >
      <div className="min-w-0 flex-1">
        <div className="flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-1">
          <span className="min-w-0 truncate text-ui-base font-medium text-foreground">
            {server.serverName}
          </span>
          <KindBadge kind={server.kind} />
          {showSourceBadge && server.sourceName ? (
            <Badge
              variant="secondary"
              className="h-5 px-1.5 font-normal text-ui-xs text-foreground-subtle"
            >
              {server.sourceName}
            </Badge>
          ) : null}
          <span className="min-w-0 truncate text-ui-sm text-foreground-subtle">
            {server.pluginTitle}
          </span>
        </div>
        {server.description ? (
          <p className="mt-0.5 line-clamp-2 text-ui-sm text-foreground-subtle">
            {server.description}
          </p>
        ) : null}
        {!server.addable && server.unsupportedReason ? (
          <p className="mt-0.5 text-ui-sm text-foreground-subtle">
            {server.unsupportedReason}
          </p>
        ) : null}
      </div>
      {/* 固定右侧操作列宽度：保证可添加与暂不支持条目的描述右边缘整齐对齐。 */}
      <div className="flex w-24 shrink-0 flex-col items-end gap-1 pt-0.5">
        {isAdded ? (
          <span
            className="px-2 text-ui-sm text-foreground-subtle"
            data-testid="mcp-marketplace-installed"
          >
            {intl.formatMessage({ id: "settings.mcp.marketplace.installed" })}
          </span>
        ) : server.addable ? (
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={isBusy}
            onClick={() => onRequestAdd(server)}
          >
            {isBusy ? (
              <Loader2 className="size-3 animate-spin" aria-hidden="true" />
            ) : null}
            {intl.formatMessage({
              id: isBusy
                ? "settings.mcp.marketplace.adding"
                : "settings.mcp.marketplace.add",
            })}
          </Button>
        ) : (
          <span className="rounded-md bg-surface px-2 py-0.5 text-ui-xs text-foreground-subtlest">
            {intl.formatMessage({ id: "settings.mcp.marketplace.notAddable" })}
          </span>
        )}
        {addState.addFailed.has(server.id) ? (
          <span className="text-right text-ui-xs text-destructive">
            {intl.formatMessage({ id: "settings.mcp.marketplace.addFailed" })}
          </span>
        ) : null}
      </div>
    </li>
  );
}

function McpMarketplaceConfigDialog({
  server,
  addState,
  onClose,
}: {
  server: HostMcpMarketplaceServer;
  addState: ReturnType<typeof useMarketplaceAdd>;
  onClose: () => void;
}) {
  const { intl } = useZCodeIntl();
  const [values, setValues] = useState<Record<string, string>>(() =>
    Object.fromEntries(
      server.inputs.map((input) => [input.name, input.default ?? ""]),
    ),
  );
  const isBusy = addState.busy.has(server.id);
  const failed = addState.addFailed.has(server.id);
  const missingRequired = server.inputs.some(
    (input) => input.required && !(values[input.name] ?? "").trim(),
  );
  const submit = async () => {
    if (missingRequired || isBusy) return;
    const added = await addState.add({
      id: server.id,
      name: server.suggestedName,
      values,
    });
    if (added) onClose();
  };
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !isBusy) onClose();
      }}
    >
      <DialogContent className="w-[min(560px,calc(100vw-2rem))] max-w-none">
        <DialogHeader>
          <DialogTitle className="text-ui-lg font-medium text-foreground">
            {server.serverName}
          </DialogTitle>
        </DialogHeader>
        {server.description ? (
          <p className="text-ui-base text-foreground-subtle">
            {server.description}
          </p>
        ) : null}
        <div className="space-y-3">
          {server.inputs.map((input) => (
            <div key={input.name} className="block space-y-1">
              <span className="text-ui-base font-medium text-foreground-subtle">
                {input.label}
                {input.required ? (
                  <span className="text-destructive"> *</span>
                ) : null}
              </span>
              <Input
                type={input.secret ? "password" : "text"}
                autoComplete={input.secret ? "off" : "on"}
                value={values[input.name] ?? ""}
                onChange={(event) =>
                  setValues((previous) => ({
                    ...previous,
                    [input.name]: event.target.value,
                  }))
                }
                aria-label={input.label}
                placeholder={input.description ?? input.name}
                size="lg"
              />
            </div>
          ))}
        </div>
        {failed ? (
          <p role="alert" className="text-ui-base text-destructive">
            {intl.formatMessage({ id: "settings.mcp.marketplace.addFailed" })}
          </p>
        ) : null}
        <div className="flex justify-end gap-2">
          <Button
            type="button"
            variant="ghost"
            size="lg"
            disabled={isBusy}
            onClick={onClose}
          >
            {intl.formatMessage({ id: "common.cancel" })}
          </Button>
          <Button
            type="button"
            variant="default"
            size="lg"
            disabled={missingRequired || isBusy}
            onClick={() => void submit()}
          >
            {isBusy ? (
              <Loader2
                data-icon="inline-start"
                className="animate-spin"
                aria-hidden="true"
              />
            ) : null}
            {intl.formatMessage({
              id: isBusy
                ? "settings.mcp.marketplace.adding"
                : "settings.mcp.marketplace.add",
            })}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

function KindBadge({ kind }: { kind: "stdio" | "http" }) {
  const { intl } = useZCodeIntl();
  return (
    <Badge
      variant="outline"
      className="h-5 border-border bg-surface px-1.5 font-normal text-ui-xs text-foreground-subtle"
    >
      {intl.formatMessage({
        id:
          kind === "stdio"
            ? "settings.mcp.marketplace.kindLocal"
            : "settings.mcp.marketplace.kindRemote",
      })}
    </Badge>
  );
}

function MarketplaceUnavailable({
  message,
  onRetry,
}: {
  message: string;
  onRetry: () => void;
}) {
  const { intl } = useZCodeIntl();
  return (
    <div className="flex h-full min-h-48 flex-col items-center justify-center gap-3 px-4 py-10 text-center text-ui-base text-foreground-subtle">
      <span className="break-words">{message}</span>
      <Button type="button" variant="outline" size="sm" onClick={onRetry}>
        <RefreshCw className="size-3" aria-hidden="true" />
        {intl.formatMessage({ id: "settings.mcp.marketplace.retry" })}
      </Button>
    </div>
  );
}
