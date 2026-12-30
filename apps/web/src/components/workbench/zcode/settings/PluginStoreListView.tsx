import type {
  PluginStoreOrder,
  ZCodePluginMarketplaceSummary,
} from "@zcode/shared";
import { ZCODE_OFFICIAL_PLUGIN_MARKETPLACE_ID } from "@zcode/shared";
import { ControlHintTooltip } from "@zui/ControlHintTooltip.js";
import { cn } from "@zui/components/lib/utils.js";
import { Button } from "@zui/components/ui/button.js";
import { useIsOfficeMode } from "@zui/hooks/useInterfaceMode.js";
import { useZCodeIntl } from "@zui/i18n/IntlProvider.js";
import {
  MarketplaceSourceBar,
  type MarketplaceSourcePillItem,
} from "@zui/settings/marketplaceDialogParts.js";
import { PluginStoreAvatar } from "@zui/settings/PluginStoreAvatar.js";
import {
  type PluginStoreActions,
  PluginStoreCard,
} from "@zui/settings/PluginStoreCard.js";
import { resolveMarketplaceDisplayName } from "@zui/settings/pluginSourceLabel.js";
import {
  canUpdatePluginItem,
  FALLBACK_CATEGORY,
  groupItemsByCategory,
  isPublicStoreMarketplaceId,
  KNOWN_CATEGORY_LABEL_IDS,
  type PersonalMarketplaceGroup,
  resolveItemDisplayName,
  type StorePluginItem,
  selectFeaturedItems,
  sortInstalledStripItems,
  sortPersonalMarketplaceGroups,
  storeItemMatches,
} from "@zui/settings/pluginStoreListing.js";
import { SettingsSearchInput } from "@zui/settings/SettingsSearchInput.js";
import {
  ChevronLeft,
  ChevronRight,
  Download,
  Loader2,
  Settings2,
} from "lucide-react";
/* eslint-disable max-lines -- 商店列表页把标题/搜索/已安装条/公开-个人分段/Featured/分类折叠聚合成一个连贯浏览面，拆散反而难以维持 1:1 布局。 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

// 分类/市场分组手动收起后的展示数量；默认完整展示，避免较少的插件又被自动隐藏。
const CATEGORY_VISIBLE_LIMIT = 6;
const RETIRED_STORE_PLUGIN_ID = `restore-legacy-sessions@${ZCODE_OFFICIAL_PLUGIN_MARKETPLACE_ID}`;

export type PluginStoreSegment = "public" | "personal";

export function PluginStoreListView({
  items: allItems,
  order,
  marketplaces,
  actions,
  loading,
  query,
  onQueryChange,
  segment,
  onSegmentChange,
  activeSourceId = "all",
  onSourceChange,
  onManageSources,
  onOpenManage,
  hideSearch = false,
}: {
  items: StorePluginItem[];
  order?: PluginStoreOrder | null;
  marketplaces: ZCodePluginMarketplaceSummary[];
  actions: PluginStoreActions;
  loading: boolean;
  query: string;
  onQueryChange: (query: string) => void;
  segment: PluginStoreSegment;
  onSegmentChange: (segment: PluginStoreSegment) => void;
  activeSourceId?: string;
  onSourceChange?: (sourceId: string) => void;
  onManageSources?: () => void;
  onOpenManage: () => void;
  /** 由外层吸顶头部托管搜索框时隐藏列表内置搜索框，避免重复渲染。 */
  hideSearch?: boolean;
}) {
  const { intl, locale } = useZCodeIntl();
  const isOfficeMode = useIsOfficeMode();
  const modeOrder = isOfficeMode ? order?.work : order?.code;
  const keyword = query.trim().toLowerCase();
  const [expandedGroups, setExpandedGroups] = useState<Record<string, boolean>>(
    {},
  );
  // 旧版会话恢复入口退出市场；统一过滤所有浏览投影，旧缓存/精选也不能重新露出。
  // 完整 ID 只命中官方插件，插件管理页继续使用原始条目管理已有安装。
  const items = useMemo(
    () => allItems.filter((item) => item.id !== RETIRED_STORE_PLUGIN_ID),
    [allItems],
  );

  const installedItems = useMemo(
    () =>
      sortInstalledStripItems(
        items.filter((item) => item.installed),
        locale,
      ),
    [items, locale],
  );
  const publicItems = useMemo(
    () => items.filter((item) => isPublicStoreMarketplaceId(item.marketplace)),
    [items],
  );
  const personalItems = useMemo(
    () => items.filter((item) => !isPublicStoreMarketplaceId(item.marketplace)),
    [items],
  );

  const resolveCategoryLabel = useMemo(() => {
    return (category: string): string => {
      const labelId = KNOWN_CATEGORY_LABEL_IDS[category];
      return labelId ? intl.formatMessage({ id: labelId }) : category;
    };
  }, [intl]);

  const featuredItems = useMemo(
    () => selectFeaturedItems(publicItems, marketplaces),
    [marketplaces, publicItems],
  );
  const categoryGroups = useMemo(
    () => groupItemsByCategory(publicItems, locale, modeOrder),
    [locale, publicItems, modeOrder],
  );

  // 个人分段：按市场分组，最近刷新的市场排最前（见 sortPersonalMarketplaceGroups）。
  const personalGroups = useMemo(() => {
    const groups = new Map<string, StorePluginItem[]>();
    for (const item of personalItems) {
      const group = groups.get(item.marketplace) ?? [];
      group.push(item);
      groups.set(item.marketplace, group);
    }
    const titled: PersonalMarketplaceGroup[] = [...groups.entries()].map(
      ([marketplace, groupItems]) => ({
        marketplace,
        title: resolveMarketplaceDisplayName(marketplace, marketplaces),
        items: groupItems.toSorted((left, right) =>
          resolveItemDisplayName(left, locale).localeCompare(
            resolveItemDisplayName(right, locale),
            locale,
          ),
        ),
      }),
    );
    return sortPersonalMarketplaceGroups(titled, marketplaces, locale);
  }, [intl, locale, marketplaces, personalItems]);

  const effectiveSourceId = useMemo(() => {
    if (activeSourceId === "all") return "all";
    return marketplaces.some((marketplace) => marketplace.id === activeSourceId)
      ? activeSourceId
      : "all";
  }, [activeSourceId, marketplaces]);
  const selectedMarketplace = useMemo(
    () => marketplaces.find((item) => item.id === effectiveSourceId) ?? null,
    [effectiveSourceId, marketplaces],
  );
  const sourcePillItems: MarketplaceSourcePillItem[] = useMemo(
    () =>
      marketplaces.map((marketplace) => ({
        id: marketplace.id,
        name: resolveMarketplaceDisplayName(marketplace.id, marketplaces),
        count: marketplace.pluginCount,
        state: marketplace.refreshFailure ? "error" : "ready",
        message: marketplace.refreshFailure?.message ?? null,
      })),
    [marketplaces],
  );
  const selectedSourceItems = useMemo(() => {
    if (effectiveSourceId === "all") return items;
    return items.filter((item) => item.marketplace === effectiveSourceId);
  }, [effectiveSourceId, items]);

  const searchResults = useMemo(() => {
    if (!keyword) return [];
    return selectedSourceItems
      .filter((item) => storeItemMatches(item, keyword, locale))
      .toSorted((left, right) =>
        resolveItemDisplayName(left, locale).localeCompare(
          resolveItemDisplayName(right, locale),
          locale,
        ),
      );
  }, [selectedSourceItems, keyword, locale]);

  const toggleGroup = (key: string) => {
    setExpandedGroups((current) => ({
      ...current,
      [key]: !(current[key] ?? true),
    }));
  };

  return (
    <div className="space-y-8" data-testid="plugin-store-list">
      {/* 大标题由设置页头部渲染（settings.plugins.title），此处从搜索框开始，避免双标题。 */}
      {/* 搜索：横跨公开+个人；输入时下方分段布局让位于统一结果流。 */}
      {!hideSearch ? (
        <SettingsSearchInput
          data-testid="plugin-store-search"
          value={query}
          onChange={(event) => onQueryChange(event.target.value)}
          placeholder={intl.formatMessage({
            id: "settings.plugins.store.searchPlaceholder",
          })}
        />
      ) : null}

      {/* 已安装条：图标点击进详情，齿轮进「管理已安装」视图。 */}
      {installedItems.length > 0 ? (
        <section data-testid="plugin-store-installed-strip">
          <div className="flex items-center justify-between border-b border-border pb-2">
            <h2 className="text-ui-lg font-semibold text-foreground">
              {intl.formatMessage({
                id: "settings.plugins.store.installedStrip",
              })}
            </h2>
            <ControlHintTooltip
              title={intl.formatMessage({
                id: "settings.plugins.store.manageInstalled",
              })}
            >
              <Button
                type="button"
                data-testid="plugin-store-manage-open"
                variant="outline"
                size="icon-lg"
                aria-label={intl.formatMessage({
                  id: "settings.plugins.store.manageInstalled",
                })}
                onClick={onOpenManage}
              >
                <Settings2 className="size-4" aria-hidden="true" />
              </Button>
            </ControlHintTooltip>
          </div>
          <InstalledPluginsStrip
            items={installedItems}
            actions={actions}
            locale={locale}
          />
        </section>
      ) : null}

      {/* 市场源切换条：统一用「全部 / 官方插件 / 外部市场源」取代原「公开 / 本机」分段。 */}
      {onSourceChange ? (
        <MarketplaceSourceBar
          sources={sourcePillItems}
          activeSourceId={effectiveSourceId}
          allLabel={intl.formatMessage({
            id: "settings.mcp.marketplace.allSources",
          })}
          manageLabel={
            onManageSources
              ? intl.formatMessage({
                  id: "settings.plugins.store.sources.title",
                })
              : undefined
          }
          onSelect={onSourceChange}
          onManage={onManageSources}
          testIdPrefix="plugin-store"
        />
      ) : null}

      {keyword ? (
        <StoreSection
          key="search"
          title={intl.formatMessage(
            { id: "settings.plugins.store.searchResults" },
            { count: String(searchResults.length) },
          )}
        >
          {searchResults.length === 0 ? (
            <p className="rounded-xl border border-dashed border-border px-4 py-3 text-ui-base text-foreground-subtle">
              {intl.formatMessage({ id: "settings.plugins.store.searchEmpty" })}
            </p>
          ) : (
            <CardGrid items={searchResults} actions={actions} locale={locale} />
          )}
        </StoreSection>
      ) : effectiveSourceId === "all" ? (
        publicItems.length === 0 && personalGroups.length === 0 ? (
          <p className="rounded-xl border border-dashed border-border px-4 py-3 text-ui-base text-foreground-subtle">
            {loading
              ? intl.formatMessage({
                  id: "settings.plugins.marketplace.catalogLoading",
                })
              : intl.formatMessage({
                  id: "settings.plugins.marketplacePlugins.empty",
                })}
          </p>
        ) : (
          <div className="space-y-6">
            {publicItems.length > 0 ? (
              <PublicSegment
                actions={actions}
                categoryGroups={categoryGroups}
                expandedGroups={expandedGroups}
                featuredItems={featuredItems}
                loading={loading}
                locale={locale}
                resolveCategoryLabel={resolveCategoryLabel}
                onToggleGroup={toggleGroup}
              />
            ) : null}
            {personalGroups.length > 0 ? (
              <PersonalSegment
                actions={actions}
                expandedGroups={expandedGroups}
                groups={personalGroups}
                locale={locale}
                onToggleGroup={toggleGroup}
              />
            ) : null}
          </div>
        )
      ) : isPublicStoreMarketplaceId(effectiveSourceId) ? (
        <PublicSegment
          actions={actions}
          categoryGroups={categoryGroups}
          expandedGroups={expandedGroups}
          featuredItems={featuredItems}
          loading={loading}
          locale={locale}
          resolveCategoryLabel={resolveCategoryLabel}
          onToggleGroup={toggleGroup}
        />
      ) : (
        <StoreSection
          key={`source:${effectiveSourceId}`}
          title={resolveMarketplaceDisplayName(effectiveSourceId, marketplaces)}
        >
          {selectedMarketplace?.refreshFailure &&
          selectedSourceItems.length === 0 ? (
            <p className="rounded-xl border border-destructive/30 bg-destructive/10 px-4 py-3 text-ui-base text-destructive">
              {selectedMarketplace.refreshFailure.message}
            </p>
          ) : selectedSourceItems.length === 0 ? (
            <p className="rounded-xl border border-dashed border-border px-4 py-3 text-ui-base text-foreground-subtle">
              {intl.formatMessage({
                id: "settings.plugins.marketplacePlugins.empty",
              })}
            </p>
          ) : (
            <CardGrid
              items={selectedSourceItems}
              actions={actions}
              locale={locale}
            />
          )}
        </StoreSection>
      )}
    </div>
  );
}

function InstalledPluginsStrip({
  items,
  actions,
  locale,
}: {
  items: StorePluginItem[];
  actions: PluginStoreActions;
  locale: string;
}) {
  const { intl } = useZCodeIntl();
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const [canScrollLeft, setCanScrollLeft] = useState(false);
  const [canScrollRight, setCanScrollRight] = useState(false);

  const updateScrollState = useCallback(() => {
    const element = scrollRef.current;
    if (!element) {
      setCanScrollLeft(false);
      setCanScrollRight(false);
      return;
    }
    const maxScrollLeft = element.scrollWidth - element.clientWidth;
    setCanScrollLeft(element.scrollLeft > 1);
    setCanScrollRight(
      maxScrollLeft > 1 && element.scrollLeft < maxScrollLeft - 1,
    );
  }, []);

  useEffect(() => {
    updateScrollState();
    const element = scrollRef.current;
    if (!element) return;
    element.addEventListener("scroll", updateScrollState, { passive: true });
    const resizeObserver =
      typeof ResizeObserver === "function"
        ? new ResizeObserver(updateScrollState)
        : null;
    resizeObserver?.observe(element);
    window.addEventListener("resize", updateScrollState);
    return () => {
      element.removeEventListener("scroll", updateScrollState);
      resizeObserver?.disconnect();
      window.removeEventListener("resize", updateScrollState);
    };
  }, [items.length, updateScrollState]);

  const scrollByStep = (direction: -1 | 1) => {
    const element = scrollRef.current;
    if (!element) return;
    const step = Math.max(200, Math.round(element.clientWidth * 0.7));
    element.scrollBy({ left: direction * step, behavior: "smooth" });
  };

  return (
    <div className="mt-1 flex items-center gap-1.5">
      {canScrollLeft ? (
        <Button
          type="button"
          variant="outline"
          size="icon-sm"
          data-testid="plugin-store-installed-scroll-left"
          aria-label={intl.formatMessage({
            id: "settings.plugins.store.scrollLeft",
          })}
          onClick={() => scrollByStep(-1)}
          className="size-7 shrink-0 rounded-full border-border bg-background hover:bg-hover"
        >
          <ChevronLeft className="size-3.5" aria-hidden="true" />
        </Button>
      ) : null}
      {/* 横向滚动容器严格限定在左右箭头之间，不加负外边距，避免图标从箭头外侧露出。 */}
      <div
        ref={scrollRef}
        data-testid="plugin-store-installed-scroll"
        className="flex min-w-0 flex-1 items-center gap-3 overflow-x-auto px-1 pt-2 pb-1 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
      >
        {items.map((item) => {
          const displayName = resolveItemDisplayName(item, locale);
          const updating = actions.operationId === `plugin:update:${item.id}`;
          return (
            <ControlHintTooltip
              key={item.id}
              title={displayName}
              side="top"
              sideOffset={8}
            >
              <div className="relative shrink-0">
                <Button
                  bare
                  type="button"
                  data-testid="plugin-store-installed-item"
                  data-plugin-id={item.id}
                  aria-label={displayName}
                  className="shrink-0 rounded-xl transition-transform hover:scale-105 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-input-border-focused"
                  onClick={() => actions.onOpenDetail(item.id)}
                >
                  {/* Installed Strip 只表达已安装集合，启用态统一在管理视图展示，避免用透明度误伤品牌图标。 */}
                  <PluginStoreAvatar item={item} className="size-10" />
                </Button>
                {canUpdatePluginItem(item) ? (
                  <Button
                    bare
                    type="button"
                    data-testid="plugin-store-installed-item-update"
                    data-plugin-id={item.id}
                    aria-label={intl.formatMessage({
                      id: "settings.plugins.detail.update",
                    })}
                    className="absolute -top-1 -right-1 flex size-4 items-center justify-center rounded-full bg-success text-success-foreground shadow-sm transition-transform hover:scale-110 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-input-border-focused disabled:opacity-60"
                    disabled={actions.operationId !== null}
                    onClick={(event) => {
                      event.stopPropagation();
                      actions.onUpdate(item.id);
                    }}
                  >
                    {updating ? (
                      <Loader2
                        className="size-2.5 animate-spin"
                        aria-hidden="true"
                      />
                    ) : (
                      <Download className="size-2.5" aria-hidden="true" />
                    )}
                  </Button>
                ) : null}
              </div>
            </ControlHintTooltip>
          );
        })}
      </div>
      {canScrollRight ? (
        <Button
          type="button"
          variant="outline"
          size="icon-sm"
          data-testid="plugin-store-installed-scroll-right"
          aria-label={intl.formatMessage({
            id: "settings.plugins.store.scrollRight",
          })}
          onClick={() => scrollByStep(1)}
          className="size-7 shrink-0 rounded-full border-border bg-background hover:bg-hover"
        >
          <ChevronRight className="size-3.5" aria-hidden="true" />
        </Button>
      ) : null}
    </div>
  );
}

export function SegmentPill({
  active,
  label,
  onClick,
  testId,
}: {
  active: boolean;
  label: string;
  onClick: () => void;
  testId: string;
}) {
  return (
    <Button
      bare
      type="button"
      data-testid={testId}
      aria-pressed={active}
      className={cn(
        "rounded-full px-3 py-1 text-ui-base font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-input-border-focused",
        active
          ? "bg-selected text-foreground"
          : "text-foreground-subtle hover:bg-hover hover:text-foreground",
      )}
      onClick={onClick}
    >
      {label}
    </Button>
  );
}

function StoreSection({
  title,
  children,
  className,
}: {
  title: string;
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <section className={className}>
      <div className="pb-2">
        <h2 className="text-ui-lg font-semibold text-foreground">{title}</h2>
      </div>
      <div aria-hidden="true" className="h-px bg-surface" />
      <div className="mt-2">{children}</div>
    </section>
  );
}

function CardGrid({
  items,
  actions,
  locale,
}: {
  items: StorePluginItem[];
  actions: PluginStoreActions;
  locale: string;
}) {
  return (
    <div className="grid gap-x-6 gap-y-1 sm:grid-cols-2">
      {items.map((item) => (
        <PluginStoreCard
          key={item.id}
          item={item}
          actions={actions}
          locale={locale}
        />
      ))}
    </div>
  );
}

/** 分类/市场分组：默认全部展开，手动收起后展示前 6 个和展开入口。 */
function CollapsibleCardGroup({
  groupKey,
  items,
  expanded,
  onToggle,
  actions,
  locale,
}: {
  groupKey: string;
  items: StorePluginItem[];
  expanded: boolean;
  onToggle: (key: string) => void;
  actions: PluginStoreActions;
  locale: string;
}) {
  const { intl } = useZCodeIntl();
  const visible = expanded ? items : items.slice(0, CATEGORY_VISIBLE_LIMIT);
  const hidden = expanded ? [] : items.slice(CATEGORY_VISIBLE_LIMIT);
  const hiddenNames = hidden
    .slice(0, 2)
    .map((item) => resolveItemDisplayName(item, locale));
  return (
    <div>
      <CardGrid items={visible} actions={actions} locale={locale} />
      {hidden.length > 0 ? (
        <Button
          bare
          type="button"
          data-testid="plugin-store-group-toggle"
          data-group-key={groupKey}
          className="mt-2 flex w-full min-w-0 items-center gap-2 rounded-xl px-2 py-2 text-left text-ui-base text-foreground-subtle transition-colors hover:bg-hover hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-input-border-focused"
          onClick={() => onToggle(groupKey)}
        >
          <span
            className="flex shrink-0 items-center gap-1.5"
            aria-hidden="true"
          >
            {hidden.slice(0, 3).map((item) => (
              <PluginStoreAvatar
                key={item.id}
                item={item}
                className="size-5 rounded-md"
                iconClassName="size-2.5"
              />
            ))}
          </span>
          <span className="min-w-0 truncate">
            {hidden.length > hiddenNames.length
              ? intl.formatMessage(
                  { id: "settings.plugins.store.viewMore" },
                  {
                    names: hiddenNames.join(
                      intl.formatMessage({ id: "common.listSeparator" }),
                    ),
                    count: String(hidden.length - hiddenNames.length),
                  },
                )
              : intl.formatMessage(
                  { id: "settings.plugins.store.viewMoreFew" },
                  {
                    names: hiddenNames.join(
                      intl.formatMessage({ id: "common.listSeparator" }),
                    ),
                  },
                )}
          </span>
        </Button>
      ) : expanded && items.length > CATEGORY_VISIBLE_LIMIT ? (
        <Button
          bare
          type="button"
          data-testid="plugin-store-group-toggle"
          data-group-key={groupKey}
          className="mt-2 rounded-xl px-2 py-2 text-ui-base text-foreground-subtle transition-colors hover:bg-hover hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-input-border-focused"
          onClick={() => onToggle(groupKey)}
        >
          {intl.formatMessage({ id: "settings.plugins.store.showLess" })}
        </Button>
      ) : null}
    </div>
  );
}

function PublicSegment({
  actions,
  categoryGroups,
  expandedGroups,
  featuredItems,
  loading,
  locale,
  resolveCategoryLabel,
  onToggleGroup,
}: {
  actions: PluginStoreActions;
  categoryGroups: ReturnType<typeof groupItemsByCategory>;
  expandedGroups: Record<string, boolean>;
  featuredItems: StorePluginItem[];
  loading: boolean;
  locale: string;
  resolveCategoryLabel: (category: string) => string;
  onToggleGroup: (key: string) => void;
}) {
  const { intl } = useZCodeIntl();
  const isEmpty = featuredItems.length === 0 && categoryGroups.length === 0;
  if (isEmpty) {
    return (
      <p className="rounded-xl border border-dashed border-border px-4 py-3 text-ui-base text-foreground-subtle">
        {loading
          ? intl.formatMessage({
              id: "settings.plugins.marketplace.catalogLoading",
            })
          : intl.formatMessage({
              id: "settings.plugins.marketplacePlugins.empty",
            })}
      </p>
    );
  }
  return (
    <div>
      {featuredItems.length > 0 ? (
        <StoreSection
          title={intl.formatMessage({ id: "settings.plugins.store.featured" })}
          className="py-4 first:pt-0 last:pb-0"
        >
          <CardGrid items={featuredItems} actions={actions} locale={locale} />
        </StoreSection>
      ) : null}
      {categoryGroups.map((group) => (
        <StoreSection
          key={group.category}
          className="py-4 first:pt-0 last:pb-0"
          title={
            group.category === FALLBACK_CATEGORY
              ? intl.formatMessage({
                  id: "settings.plugins.store.category.other",
                })
              : resolveCategoryLabel(group.category)
          }
        >
          <CollapsibleCardGroup
            groupKey={`category:${group.category}`}
            items={group.items}
            expanded={expandedGroups[`category:${group.category}`] ?? true}
            onToggle={onToggleGroup}
            actions={actions}
            locale={locale}
          />
        </StoreSection>
      ))}
    </div>
  );
}

function PersonalSegment({
  actions,
  expandedGroups,
  groups,
  locale,
  onToggleGroup,
}: {
  actions: PluginStoreActions;
  expandedGroups: Record<string, boolean>;
  groups: PersonalMarketplaceGroup[];
  locale: string;
  onToggleGroup: (key: string) => void;
}) {
  const { intl } = useZCodeIntl();
  if (groups.length === 0) {
    return (
      <p className="rounded-xl border border-dashed border-border px-4 py-3 text-ui-base text-foreground-subtle">
        {intl.formatMessage({ id: "settings.plugins.store.personalEmpty" })}
      </p>
    );
  }
  return (
    <div>
      {groups.map((group) => (
        <StoreSection
          key={group.marketplace}
          title={group.title}
          className="py-4 first:pt-0 last:pb-0"
        >
          <CollapsibleCardGroup
            groupKey={`marketplace:${group.marketplace}`}
            items={group.items}
            expanded={
              expandedGroups[`marketplace:${group.marketplace}`] ?? false
            }
            onToggle={onToggleGroup}
            actions={actions}
            locale={locale}
          />
        </StoreSection>
      ))}
    </div>
  );
}
