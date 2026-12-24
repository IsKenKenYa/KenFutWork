import type {
  HostMarketSourceValidateResult,
  ZCodePluginMarketplaceSummary,
} from "@zcode/shared";
import { Badge } from "@zui/components/ui/badge.js";
import { Button } from "@zui/components/ui/button.js";
import {
  Dialog,
  DialogContent,
  DialogTitle,
} from "@zui/components/ui/dialog.js";
import { useZCodeIntl } from "@zui/i18n/IntlProvider.js";
import { AddMarketSourceFormDialog } from "@zui/settings/MarketplaceSourceDialog.js";
import { resolveMarketplaceDisplayName } from "@zui/settings/pluginSourceLabel.js";
import {
  isPublicStoreMarketplaceId,
  sortMarketplaceSources,
} from "@zui/settings/pluginStoreListing.js";
import { AlertTriangle, Loader2, Plus, RefreshCw, Trash2 } from "lucide-react";
import { useState } from "react";

/** 官方市场、本机插件分组以及环境变量只读源不可移除。 */
function isRemovableMarketplace(
  marketplace: ZCodePluginMarketplaceSummary,
): boolean {
  if (isPublicStoreMarketplaceId(marketplace.id)) return false;
  const source = marketplace.source as Record<string, unknown>;
  if (
    source.type === "builtin" ||
    source.type === "local" ||
    source.builtin === true
  )
    return false;
  return source.removable !== false;
}

function sourceKindLabel(
  marketplace: ZCodePluginMarketplaceSummary,
): string | null {
  const source = marketplace.source as Record<string, unknown>;
  if (source.type === "builtin" || source.builtin === true) return "内置";
  if (source.type === "local") return "本机";
  if (source.kind === "claude") return "Claude";
  if (source.kind === "pi") return "Pi";
  if (source.kind === "dsh") return "DSH";
  return null;
}

function sourceUrlOf(
  marketplace: ZCodePluginMarketplaceSummary,
): string | null {
  const source = marketplace.source as Record<string, unknown>;
  return typeof source.url === "string" && source.url.trim()
    ? source.url.trim()
    : null;
}

function PluginStoreSourceRefreshFailure({
  failure,
}: {
  failure: NonNullable<ZCodePluginMarketplaceSummary["refreshFailure"]>;
}) {
  const { intl } = useZCodeIntl();
  return (
    <div
      className="mt-1 flex min-w-0 items-start gap-1 text-ui-sm text-destructive"
      data-testid="plugin-store-source-refresh-failure"
    >
      <AlertTriangle className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
      <span className="min-w-0 break-words">
        {intl.formatMessage(
          { id: "settings.plugins.store.sources.refreshFailed" },
          { time: formatSourceTime(failure.failedAt) },
        )}
        {`: ${failure.message}`}
      </span>
    </div>
  );
}

/** 统一插件「市场源」管理弹窗：左侧按钮打开添加子弹窗（名称/URL/校验/确定），下方展示来源列表。 */
export function PluginStoreSourcesDialog({
  open,
  onOpenChange,
  marketplaces,
  onAddMarketplace,
  onValidateSource,
  onUpdateMarketplace,
  onRemoveMarketplace,
  addError,
  operationId,
  unavailable = false,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  marketplaces: ZCodePluginMarketplaceSummary[];
  onAddMarketplace?: (source: string, name?: string) => Promise<boolean>;
  onValidateSource?: (input: {
    url: string;
  }) => Promise<HostMarketSourceValidateResult>;
  onUpdateMarketplace: (marketplace: string) => void;
  onRemoveMarketplace: (marketplace: string) => void;
  addError?: string | null;
  operationId: string | null;
  unavailable?: boolean;
}) {
  const { intl, locale } = useZCodeIntl();
  const [addDialogOpen, setAddDialogOpen] = useState(false);
  const sortedMarketplaces = sortMarketplaceSources(marketplaces, locale);
  const adding = operationId?.startsWith("marketplace:add:") ?? false;

  return (
    <>
      <Dialog
        open={open}
        onOpenChange={(nextOpen) => {
          if (!nextOpen) setAddDialogOpen(false);
          onOpenChange(nextOpen);
        }}
      >
        <DialogContent
          className="w-[min(720px,calc(100vw-2rem))] max-w-none"
          data-testid="plugin-store-sources-dialog"
        >
          <DialogTitle className="text-ui-lg font-medium text-foreground">
            {intl.formatMessage({ id: "settings.plugins.store.sources.title" })}
          </DialogTitle>
          {unavailable ? (
            <p role="status" className="text-ui-base text-foreground-subtle">
              外部市场源未接入
            </p>
          ) : onAddMarketplace ? (
            <div className="flex items-center justify-start">
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => setAddDialogOpen(true)}
                data-testid="plugin-store-sources-open-add"
              >
                <Plus data-icon="inline-start" aria-hidden="true" />
                {intl.formatMessage({
                  id: "settings.plugins.marketplaces.add",
                })}
              </Button>
            </div>
          ) : null}
          <div className="max-h-[min(560px,65vh)] space-y-1 overflow-y-auto">
            {sortedMarketplaces.length === 0 ? (
              <p className="px-2 py-2 text-ui-base text-foreground-subtle">
                {intl.formatMessage({
                  id: "settings.plugins.store.sources.empty",
                })}
              </p>
            ) : (
              sortedMarketplaces.map((marketplace) => {
                const updating =
                  operationId === `marketplace:update:${marketplace.id}`;
                const removing =
                  operationId === `marketplace:remove:${marketplace.id}`;
                const kindBadge = sourceKindLabel(marketplace);
                const url = sourceUrlOf(marketplace);
                return (
                  <div
                    key={marketplace.id}
                    data-testid="plugin-store-source-row"
                    data-marketplace-id={marketplace.id}
                    className="flex items-center gap-3 rounded-lg px-2 py-2 transition-colors hover:bg-hover"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex min-w-0 items-center gap-1.5">
                        <span className="truncate text-ui-base font-medium text-foreground">
                          {resolveMarketplaceDisplayName(marketplace.id, [
                            marketplace,
                          ])}
                        </span>
                        {kindBadge ? (
                          <Badge
                            variant="secondary"
                            className="h-5 px-1.5 text-ui-xs font-normal text-foreground-subtle"
                          >
                            {kindBadge}
                          </Badge>
                        ) : null}
                      </div>
                      {url ? (
                        <div className="mt-0.5 truncate text-ui-xs text-foreground-subtlest">
                          {url}
                        </div>
                      ) : null}
                      <div className="mt-0.5 truncate text-ui-sm text-foreground-subtle">
                        {intl.formatMessage(
                          { id: "settings.plugins.store.sources.pluginCount" },
                          { count: String(marketplace.pluginCount) },
                        )}
                        {marketplace.lastUpdated
                          ? ` · ${intl.formatMessage(
                              {
                                id: "settings.plugins.store.sources.lastUpdated",
                              },
                              {
                                time: formatSourceTime(marketplace.lastUpdated),
                              },
                            )}`
                          : ""}
                      </div>
                      {marketplace.refreshFailure ? (
                        <PluginStoreSourceRefreshFailure
                          failure={marketplace.refreshFailure}
                        />
                      ) : null}
                    </div>
                    <Button
                      type="button"
                      data-testid="plugin-store-source-update"
                      data-marketplace-id={marketplace.id}
                      variant="ghost"
                      size="icon-lg"
                      aria-label={intl.formatMessage({
                        id: "settings.plugins.store.sources.update",
                      })}
                      disabled={updating || unavailable}
                      onClick={() => onUpdateMarketplace(marketplace.id)}
                    >
                      <RefreshCw
                        className={
                          updating ? "size-3.5 animate-spin" : "size-3.5"
                        }
                        aria-hidden="true"
                      />
                    </Button>
                    {isRemovableMarketplace(marketplace) ? (
                      <Button
                        type="button"
                        data-testid="plugin-store-source-remove"
                        data-marketplace-id={marketplace.id}
                        variant="ghost"
                        size="icon-lg"
                        className="text-destructive hover:bg-destructive/10 hover:text-destructive"
                        aria-label={intl.formatMessage({
                          id: "settings.plugins.store.sources.remove",
                        })}
                        disabled={removing || unavailable}
                        onClick={() => onRemoveMarketplace(marketplace.id)}
                      >
                        {removing ? (
                          <Loader2
                            className="size-3.5 animate-spin"
                            aria-hidden="true"
                          />
                        ) : (
                          <Trash2 className="size-3.5" aria-hidden="true" />
                        )}
                      </Button>
                    ) : null}
                  </div>
                );
              })
            )}
          </div>
        </DialogContent>
      </Dialog>
      {onAddMarketplace ? (
        <AddMarketSourceFormDialog
          open={open && addDialogOpen}
          onOpenChange={setAddDialogOpen}
          title={intl.formatMessage({
            id: "settings.plugins.marketplaces.add",
          })}
          urlPlaceholder={intl.formatMessage({
            id: "settings.plugins.marketSource.placeholder",
          })}
          unitLabel={intl.formatMessage({
            id: "settings.marketplaceSource.unit.plugins",
          })}
          submitting={adding}
          externalError={addError ?? null}
          onValidate={
            onValidateSource
              ? (targetUrl) => onValidateSource({ url: targetUrl })
              : undefined
          }
          onSubmit={({ url, name }) => onAddMarketplace(url, name)}
        />
      ) : null}
    </>
  );
}

function formatSourceTime(value: string): string {
  const time = new Date(value);
  if (Number.isNaN(time.getTime())) return value;
  return time.toLocaleString();
}
