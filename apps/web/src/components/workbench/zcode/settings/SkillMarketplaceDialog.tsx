import type {
  HostSkillMarketplaceItem,
  HostSkillMarketplaceSearchResult,
  HostSkillMarketplaceSource,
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

type SkillMarketplace = NonNullable<IPlatformService["skillMarketplace"]>;

/** 输入停止后延迟这么久再搜索，避免每敲一个字符发一次请求。 */
const SEARCH_DEBOUNCE_MS = 250;
/** 技能市场每页条数偏好存储键。 */
const PAGE_SIZE_STORAGE_KEY = "kfw:skill-marketplace-page-size";

/**
 * 按 marketplace 实例 + 查询键缓存最近成功响应：
 * 关闭再打开对话框、或切回已浏览过的源/页时即时渲染，不再空屏转圈。
 */
const resultCache = new WeakMap<
  SkillMarketplace,
  Map<string, HostSkillMarketplaceSearchResult>
>();

function cacheKeyOf(input: {
  source: string;
  query: string;
  page: number;
  limit: number;
}): string {
  return `${input.source}\u0000${input.query}\u0000${input.page}\u0000${input.limit}`;
}

function readCachedResult(
  marketplace: SkillMarketplace,
  key: string,
): HostSkillMarketplaceSearchResult | null {
  return resultCache.get(marketplace)?.get(key) ?? null;
}

function writeCachedResult(
  marketplace: SkillMarketplace,
  key: string,
  result: HostSkillMarketplaceSearchResult,
): void {
  let bucket = resultCache.get(marketplace);
  if (!bucket) {
    bucket = new Map();
    resultCache.set(marketplace, bucket);
  }
  if (bucket.size >= 40) {
    const oldest = bucket.keys().next().value;
    if (oldest !== undefined) bucket.delete(oldest);
  }
  bucket.set(key, result);
}

/**
 * 从技能市场添加技能（对齐 MCP 市场交互）：
 * - 多市场源切换（全部 / skills.sh 官方 / 用户自定义 JSON 清单）与就近管理入口；
 * - 固定底部分页栏（范围总数、每页条数 10/20/50/100、上下页与折叠页码）；
 * - 平滑双环转圈、右上角刷新按钮、跨打开快照缓存。
 */
export function SkillMarketplaceDialog({
  open,
  onOpenChange,
  marketplace,
  installedPackageNames,
  onInstalled,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  marketplace: SkillMarketplace;
  /** 技能列表里已经装上的市场包。 */
  installedPackageNames: ReadonlySet<string>;
  /** 每添加成功一个技能调用一次，调用方据此刷新技能列表。 */
  onInstalled: () => void;
}) {
  // 每次打开换一个 key，内部状态（搜索词、当前页、添加进度）回到初始态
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
            installedPackageNames={installedPackageNames}
            onInstalled={onInstalled}
          />
        ) : null}
      </DialogContent>
    </Dialog>
  );
}

function buildSourceList(
  sources: readonly HostSkillMarketplaceSource[] | undefined,
  total: number,
  officialLabel: string,
): HostSkillMarketplaceSource[] {
  if (!sources || sources.length === 0) {
    return [
      {
        id: "official",
        name: officialLabel,
        kind: "official",
        url: null,
        state: "ready",
        count: total,
        message: null,
      },
    ];
  }
  return sources.map((source) =>
    source.kind === "official" ? { ...source, name: officialLabel } : source,
  );
}

function MarketplaceBody({
  marketplace,
  installedPackageNames,
  onInstalled,
}: {
  marketplace: SkillMarketplace;
  installedPackageNames: ReadonlySet<string>;
  onInstalled: () => void;
}) {
  const { intl } = useZCodeIntl();
  const listScrollRef = useRef<HTMLDivElement | null>(null);
  const search = useMarketplaceSearch(marketplace, listScrollRef);
  const installState = useMarketplaceInstall(marketplace, onInstalled);

  const officialLabel = intl.formatMessage({
    id: "settings.skills.marketplace.officialSource",
  });
  const sources = useMemo(
    () => buildSourceList(search.sources, search.allCount, officialLabel),
    [officialLabel, search.allCount, search.sources],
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
  const showSourceBadge = search.source === "all" && sources.length > 1;
  const activeSource = useMemo(
    () => sources.find((source) => source.id === search.source) ?? null,
    [search.source, sources],
  );

  const totalPages = Math.max(1, Math.ceil(search.total / search.pageSize));
  const startIndex = (search.page - 1) * search.pageSize;
  const isBusy = search.loading || search.refreshing;
  const selectedSourceFailed =
    activeSource?.state === "failed" && search.items.length === 0;
  const showPagination =
    !search.failed &&
    !selectedSourceFailed &&
    (search.items.length > 0 || search.total > 0);

  return (
    <div className="flex h-full min-h-0 min-w-0 flex-col">
      <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-3 overflow-hidden p-4 sm:p-5">
        <DialogHeader className="shrink-0 sm:-mt-1">
          <div className="flex items-center justify-between gap-2 pr-8">
            <DialogTitle className="flex min-w-0 items-center text-ui-lg">
              <span className="min-w-0 truncate">
                {intl.formatMessage({
                  id: "settings.skills.marketplace.title",
                })}
              </span>
            </DialogTitle>
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              aria-label={intl.formatMessage({
                id: "settings.skills.marketplace.refresh",
              })}
              aria-busy={isBusy}
              disabled={isBusy}
              onClick={search.refresh}
            >
              <RefreshCw
                className={cn("size-3.5", isBusy && "animate-spin")}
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
            value={search.query}
            onChange={(event) => search.setQuery(event.target.value)}
            placeholder={intl.formatMessage({
              id: "settings.skills.marketplace.searchPlaceholder",
            })}
            aria-label={intl.formatMessage({
              id: "settings.skills.marketplace.searchPlaceholder",
            })}
            className="pl-8"
          />
        </div>

        <MarketplaceSourceBar
          sources={sourcePillItems}
          activeSourceId={search.source}
          allLabel={intl.formatMessage({
            id: "settings.skills.marketplace.allSources",
          })}
          onSelect={search.selectSource}
          testIdPrefix="skill-marketplace"
        />

        <div className="min-h-0 flex-1 overflow-hidden rounded-xl border border-border bg-card">
          <div ref={listScrollRef} className="h-full overflow-auto p-2 sm:p-3">
            {selectedSourceFailed ? (
              <MarketplaceUnavailable
                message={
                  activeSource?.message ??
                  intl.formatMessage({
                    id: "settings.skills.marketplace.sourceFailed",
                  })
                }
                onRetry={search.refresh}
              />
            ) : (
              <MarketplaceList
                search={search}
                showSourceBadge={showSourceBadge}
                installState={installState}
                installedPackageNames={installedPackageNames}
              />
            )}
          </div>
        </div>

        {showPagination ? (
          <MarketplacePaginationBar
            currentPage={search.page}
            totalPages={totalPages}
            pageSize={search.pageSize}
            loadingMore={isBusy && search.items.length > 0}
            paginationLabel={intl.formatMessage({
              id: "settings.skills.marketplace.paginationLabel",
            })}
            rangeText={intl.formatMessage(
              { id: "settings.skills.marketplace.pageRange" },
              {
                start: search.items.length > 0 ? startIndex + 1 : 0,
                end: startIndex + search.items.length,
                total: search.total,
              },
            )}
            pageSizeLabel={intl.formatMessage({
              id: "settings.skills.marketplace.pageSize",
            })}
            pageSizeOptionText={(size) =>
              intl.formatMessage(
                { id: "settings.skills.marketplace.pageSizeOption" },
                { size },
              )
            }
            prevLabel={intl.formatMessage({
              id: "settings.skills.marketplace.prevPage",
            })}
            nextLabel={intl.formatMessage({
              id: "settings.skills.marketplace.nextPage",
            })}
            pageNumberLabel={(target) =>
              intl.formatMessage(
                { id: "settings.skills.marketplace.pageNumber" },
                { page: target },
              )
            }
            onPageChange={search.goToPage}
            onPageSizeChange={search.changePageSize}
            testIdPrefix="skill-marketplace"
          />
        ) : null}
      </div>
    </div>
  );
}

/** 技能市场的搜索、多市场源切换与标准分页状态。 */
function useMarketplaceSearch(
  marketplace: SkillMarketplace,
  listScrollRef: React.RefObject<HTMLDivElement | null>,
) {
  const [query, setQuery] = useState("");
  const [debouncedQuery, setDebouncedQuery] = useState("");
  const [source, setSource] = useState("all");
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(() =>
    readStoredPageSize(PAGE_SIZE_STORAGE_KEY),
  );
  const initialCache = readCachedResult(
    marketplace,
    cacheKeyOf({ source: "all", query: "", page: 1, limit: pageSize }),
  );
  const [items, setItems] = useState<readonly HostSkillMarketplaceItem[]>(
    () => initialCache?.skills ?? [],
  );
  const [total, setTotal] = useState(() => initialCache?.total ?? 0);
  const [allCount, setAllCount] = useState(() => initialCache?.total ?? 0);
  const [sources, setSources] = useState<
    readonly HostSkillMarketplaceSource[] | undefined
  >(() => initialCache?.sources);
  const [loading, setLoading] = useState(() => initialCache === null);
  const [refreshing, setRefreshing] = useState(false);
  const [failed, setFailed] = useState(false);
  const requestIdRef = useRef(0);
  const firstDebounceRef = useRef(true);
  const pendingForceRefreshRef = useRef(false);
  const lastFetchedSourcesRef = useRef<
    readonly HostSkillMarketplaceSource[] | undefined
  >(initialCache?.sources);

  useEffect(() => {
    const trimmed = query.trim();
    if (firstDebounceRef.current) {
      firstDebounceRef.current = false;
      setDebouncedQuery(trimmed);
      return;
    }
    const timer = window.setTimeout(() => {
      setDebouncedQuery(trimmed);
      setPage(1);
      listScrollRef.current?.scrollTo({ top: 0 });
    }, SEARCH_DEBOUNCE_MS);
    return () => window.clearTimeout(timer);
  }, [listScrollRef, query]);

  const load = useCallback(
    async (params: {
      source: string;
      query: string;
      page: number;
      limit: number;
      forceRefresh?: boolean;
    }) => {
      const key = cacheKeyOf(params);
      const cached = params.forceRefresh
        ? null
        : readCachedResult(marketplace, key);
      if (cached) {
        setItems(cached.skills);
        setTotal(cached.total);
        if (params.source === "all") setAllCount(cached.total);
        if (cached.sources) {
          setSources(cached.sources);
          lastFetchedSourcesRef.current = cached.sources;
        }
        setFailed(false);
        setLoading(false);
      }
      const requestId = ++requestIdRef.current;
      if (params.forceRefresh) {
        setRefreshing(true);
        setFailed(false);
      } else if (!cached) {
        setLoading(true);
        setFailed(false);
      }
      try {
        const result = await marketplace.search({
          query: params.query,
          page: params.page,
          limit: params.limit,
          ...(params.source !== "all" ? { source: params.source } : {}),
          ...(params.forceRefresh ? { refresh: true } : {}),
        });
        if (requestId !== requestIdRef.current) return;
        writeCachedResult(marketplace, key, result);
        setItems(result.skills);
        setTotal(result.total);
        if (params.source === "all") {
          setAllCount(result.total);
        }
        if (result.sources) {
          // 切到单个自定义源时，保留此前已知的官方计数，避免顶部 pill 数字跳成 0。
          const mergedSources = result.sources.map((entry) => {
            if (entry.id !== "official" || params.source === "all") {
              return entry;
            }
            const previousOfficial = lastFetchedSourcesRef.current?.find(
              (item) => item.id === "official",
            );
            return previousOfficial && entry.count === 0
              ? { ...entry, count: previousOfficial.count }
              : entry;
          });
          setSources(mergedSources);
          lastFetchedSourcesRef.current = mergedSources;
        }
        setFailed(false);
      } catch {
        if (requestId !== requestIdRef.current) return;
        setFailed(true);
      } finally {
        if (requestId === requestIdRef.current) {
          setLoading(false);
          setRefreshing(false);
        }
      }
    },
    [marketplace],
  );

  useEffect(() => {
    const forceRefresh = pendingForceRefreshRef.current;
    pendingForceRefreshRef.current = false;
    void load({
      source,
      query: debouncedQuery,
      page,
      limit: pageSize,
      ...(forceRefresh ? { forceRefresh: true } : {}),
    });
  }, [debouncedQuery, load, page, pageSize, source]);

  useEffect(
    () => () => {
      requestIdRef.current += 1;
    },
    [],
  );

  const selectSource = useCallback(
    (nextSource: string) => {
      setSource(nextSource);
      setPage(1);
      listScrollRef.current?.scrollTo({ top: 0 });
    },
    [listScrollRef],
  );

  const goToPage = useCallback(
    (nextPage: number) => {
      setPage(Math.max(1, nextPage));
      listScrollRef.current?.scrollTo({ top: 0 });
    },
    [listScrollRef],
  );

  const changePageSize = useCallback(
    (nextSize: number) => {
      setPageSize(nextSize);
      writeStoredPageSize(PAGE_SIZE_STORAGE_KEY, nextSize);
      setPage(1);
      listScrollRef.current?.scrollTo({ top: 0 });
    },
    [listScrollRef],
  );

  const refresh = useCallback(() => {
    void load({
      source,
      query: debouncedQuery,
      page,
      limit: pageSize,
      forceRefresh: true,
    });
  }, [debouncedQuery, load, page, pageSize, source]);

  const invalidateAndRefresh = useCallback(() => {
    resultCache.delete(marketplace);
    if (source !== "all" || page !== 1) {
      pendingForceRefreshRef.current = true;
      setSource("all");
      setPage(1);
      return;
    }
    void load({
      source: "all",
      query: debouncedQuery,
      page: 1,
      limit: pageSize,
      forceRefresh: true,
    });
  }, [debouncedQuery, load, marketplace, page, pageSize, source]);

  return {
    query,
    setQuery,
    source,
    selectSource,
    page,
    goToPage,
    pageSize,
    changePageSize,
    items,
    total,
    allCount,
    sources,
    loading,
    refreshing,
    failed,
    refresh,
    invalidateAndRefresh,
  };
}

/** 添加一个市场技能：记录进行中、添加成功与添加失败的包。 */
function useMarketplaceInstall(
  marketplace: SkillMarketplace,
  onInstalled: () => void,
) {
  const [busy, setBusy] = useState<ReadonlySet<string>>(() => new Set());
  const [installFailed, setInstallFailed] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const [addedHere, setAddedHere] = useState<ReadonlySet<string>>(
    () => new Set(),
  );

  const install = async (item: HostSkillMarketplaceItem) => {
    const packageName = item.packageName;
    setBusy((previous) => new Set(previous).add(packageName));
    setInstallFailed(togglePackage(packageName, false));
    try {
      // 此前已添加过的也通知调用方刷新：技能列表与市场状态以此保持一致
      await marketplace.install({
        packageName,
        ...(item.installUrl ? { installUrl: item.installUrl } : {}),
      });
      setAddedHere((previous) => new Set(previous).add(packageName));
      onInstalled();
    } catch {
      setInstallFailed(togglePackage(packageName, true));
    } finally {
      setBusy(togglePackage(packageName, false));
    }
  };

  return { busy, installFailed, addedHere, install };
}

function togglePackage(packageName: string, present: boolean) {
  return (previous: ReadonlySet<string>) => {
    const next = new Set(previous);
    if (present) next.add(packageName);
    else next.delete(packageName);
    return next;
  };
}

function MarketplaceList({
  search,
  showSourceBadge,
  installState,
  installedPackageNames,
}: {
  search: ReturnType<typeof useMarketplaceSearch>;
  showSourceBadge: boolean;
  installState: ReturnType<typeof useMarketplaceInstall>;
  installedPackageNames: ReadonlySet<string>;
}) {
  const { intl } = useZCodeIntl();
  const loadingLabel = intl.formatMessage({
    id: "settings.skills.marketplace.loading",
  });
  if (search.loading && search.items.length === 0) {
    return <MarketplaceLoadingSpinner label={loadingLabel} fill />;
  }
  if (search.failed && search.items.length === 0) {
    return (
      <MarketplaceUnavailable
        message={intl.formatMessage({
          id: "settings.skills.marketplace.unavailable",
        })}
        onRetry={search.refresh}
      />
    );
  }
  if (search.items.length === 0) {
    return (
      <div className="flex h-full min-h-48 items-center justify-center px-4 py-10 text-center text-ui-base text-foreground-subtle">
        {intl.formatMessage({ id: "settings.skills.marketplace.empty" })}
      </div>
    );
  }
  return (
    <div className="flex min-w-0 flex-col">
      {search.failed ? (
        <div className="mb-2 flex items-center justify-between gap-2 rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-ui-sm text-destructive">
          <span>
            {intl.formatMessage({
              id: "settings.skills.marketplace.unavailable",
            })}
          </span>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={search.refresh}
          >
            <RefreshCw className="size-3" aria-hidden="true" />
            {intl.formatMessage({ id: "settings.skills.marketplace.retry" })}
          </Button>
        </div>
      ) : null}
      <ul className="flex flex-col">
        {search.items.map((item) => (
          <MarketplaceItemRow
            key={item.packageName}
            item={item}
            showSourceBadge={showSourceBadge}
            installState={installState}
            installed={installedPackageNames.has(item.packageName)}
          />
        ))}
      </ul>
    </div>
  );
}

function MarketplaceItemRow({
  item,
  showSourceBadge,
  installState,
  installed,
}: {
  item: HostSkillMarketplaceItem;
  showSourceBadge: boolean;
  installState: ReturnType<typeof useMarketplaceInstall>;
  installed: boolean;
}) {
  const { intl } = useZCodeIntl();
  const { busy, installFailed, addedHere, install } = installState;
  const isBusy = busy.has(item.packageName);
  const isInstalled = installed || addedHere.has(item.packageName);
  return (
    <li
      data-testid="skill-marketplace-item"
      className="flex items-start gap-3 rounded-lg px-2 py-2.5 transition-colors hover:bg-hover"
    >
      <div className="min-w-0 flex-1">
        <div className="flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-1">
          <span className="min-w-0 truncate text-ui-base font-medium text-foreground">
            {item.name}
          </span>
          {showSourceBadge && item.sourceName ? (
            <Badge
              variant="secondary"
              className="h-5 px-1.5 font-normal text-ui-xs text-foreground-subtle"
            >
              {item.sourceName}
            </Badge>
          ) : null}
          {item.author && item.author !== "unknown" ? (
            <span className="min-w-0 truncate text-ui-sm text-foreground-subtle">
              {item.author}
            </span>
          ) : null}
        </div>
        {item.description ? (
          <p className="mt-0.5 line-clamp-2 text-ui-sm text-foreground-subtle">
            {item.description}
          </p>
        ) : null}
      </div>
      <div className="flex w-24 shrink-0 flex-col items-end gap-1 pt-0.5">
        {isInstalled ? (
          <span
            className="px-2 text-ui-sm text-foreground-subtle"
            data-testid="skill-marketplace-installed"
          >
            {intl.formatMessage({
              id: "settings.skills.marketplace.installed",
            })}
          </span>
        ) : (
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={isBusy}
            onClick={() => void install(item)}
          >
            {isBusy ? (
              <Loader2 className="size-3 animate-spin" aria-hidden="true" />
            ) : null}
            {intl.formatMessage({
              id: isBusy
                ? "settings.skills.marketplace.installing"
                : "settings.skills.marketplace.install",
            })}
          </Button>
        )}
        {installFailed.has(item.packageName) ? (
          <span className="text-right text-ui-xs text-destructive">
            {intl.formatMessage({
              id: "settings.skills.marketplace.installFailed",
            })}
          </span>
        ) : null}
      </div>
    </li>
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
        {intl.formatMessage({ id: "settings.skills.marketplace.retry" })}
      </Button>
    </div>
  );
}
