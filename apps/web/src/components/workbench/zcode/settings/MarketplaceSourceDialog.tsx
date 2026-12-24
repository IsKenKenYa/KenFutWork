import type {
  HostMarketSourceValidateResult,
  IPlatformService,
} from "@zcode/shared";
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
import { CheckCircle2, Loader2, Plus, RefreshCw, Trash2 } from "lucide-react";
import { useEffect, useId, useState } from "react";

export type MarketplaceSourceActions = NonNullable<
  NonNullable<IPlatformService["mcpMarketplace"]>["marketSources"]
>;

function fallbackSourceName(url: string): string {
  try {
    return new URL(url).hostname || url;
  } catch {
    return url;
  }
}

function formatValidationKind(kind: string | null): string | null {
  if (kind === "claude") return "Claude";
  if (kind === "pi") return "Pi";
  if (kind === "dsh") return "DSH";
  if (kind === "mcp") return "MCP";
  if (kind === "skill") return "Skill";
  return null;
}

/**
 * 添加市场源子弹窗（插件 / MCP / 技能三处共用）：
 * - 名称（可选）与 URL（格式提示直接放入输入框 placeholder）
 * - 底部「校验」与「确定」按钮；修改 URL 自动清除旧校验结果
 */
export function AddMarketSourceFormDialog({
  open,
  onOpenChange,
  title,
  urlPlaceholder,
  namePlaceholder,
  unitLabel,
  submitting = false,
  externalError = null,
  onValidate,
  onSubmit,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  urlPlaceholder: string;
  namePlaceholder?: string;
  unitLabel: string;
  submitting?: boolean;
  externalError?: string | null;
  onValidate?: (url: string) => Promise<HostMarketSourceValidateResult>;
  onSubmit: (input: { name?: string; url: string }) => Promise<boolean>;
}) {
  const { intl } = useZCodeIntl();
  const nameInputId = useId();
  const urlInputId = useId();
  const [name, setName] = useState("");
  const [url, setUrl] = useState("");
  const [validating, setValidating] = useState(false);
  const [saving, setSaving] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);
  const [validation, setValidation] =
    useState<HostMarketSourceValidateResult | null>(null);

  useEffect(() => {
    if (!open) return;
    setName("");
    setUrl("");
    setLocalError(null);
    setValidation(null);
    setValidating(false);
    setSaving(false);
  }, [open]);

  const trimmedUrl = url.trim();
  const trimmedName = name.trim();
  const busy = validating || saving || submitting;
  const errorMessage = localError ?? externalError ?? null;

  const parseHttpUrl = (): string | null => {
    let parsed: URL;
    try {
      parsed = new URL(trimmedUrl);
    } catch {
      setLocalError(
        intl.formatMessage({ id: "settings.marketplaceSource.invalidUrl" }),
      );
      return null;
    }
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      setLocalError(
        intl.formatMessage({ id: "settings.marketplaceSource.invalidUrl" }),
      );
      return null;
    }
    return trimmedUrl;
  };

  const handleValidate = async () => {
    if (!onValidate || !trimmedUrl || busy) return;
    const checkedUrl = parseHttpUrl();
    if (!checkedUrl) return;
    setValidating(true);
    setLocalError(null);
    setValidation(null);
    try {
      const result = await onValidate(checkedUrl);
      setValidation(result);
    } catch (cause) {
      setLocalError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setValidating(false);
    }
  };

  const handleSubmit = async () => {
    if (!trimmedUrl || busy) return;
    const checkedUrl = parseHttpUrl();
    if (!checkedUrl) return;
    setSaving(true);
    setLocalError(null);
    try {
      const ok = await onSubmit({
        url: checkedUrl,
        ...(trimmedName ? { name: trimmedName } : {}),
      });
      if (ok) onOpenChange(false);
    } catch (cause) {
      setLocalError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setSaving(false);
    }
  };

  const kindText = validation ? formatValidationKind(validation.kind) : null;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        className="w-[min(540px,calc(100vw-2rem))] max-w-none"
        data-testid="market-source-add-dialog"
      >
        <DialogHeader>
          <DialogTitle className="text-ui-lg font-medium text-foreground">
            {title}
          </DialogTitle>
        </DialogHeader>
        <div className="space-y-3">
          <div className="space-y-1.5">
            <label
              htmlFor={nameInputId}
              className="block text-ui-sm font-medium text-foreground"
            >
              {intl.formatMessage({
                id: "settings.marketplaceSource.nameLabel",
              })}
            </label>
            <Input
              id={nameInputId}
              type="text"
              size="lg"
              value={name}
              disabled={busy}
              onChange={(event) => setName(event.target.value)}
              placeholder={
                namePlaceholder ??
                intl.formatMessage({
                  id: "settings.marketplaceSource.namePlaceholder",
                })
              }
              data-testid="marketplace-source-name-input"
            />
          </div>
          <div className="space-y-1.5">
            <label
              htmlFor={urlInputId}
              className="block text-ui-sm font-medium text-foreground"
            >
              {intl.formatMessage({
                id: "settings.marketplaceSource.urlLabel",
              })}
            </label>
            <Input
              id={urlInputId}
              type="url"
              size="lg"
              autoFocus
              value={url}
              disabled={busy}
              onChange={(event) => {
                setUrl(event.target.value);
                if (localError) setLocalError(null);
                if (validation) setValidation(null);
              }}
              onKeyDown={(event) => {
                if (event.key === "Enter") {
                  event.preventDefault();
                  void handleSubmit();
                }
              }}
              placeholder={urlPlaceholder}
              aria-label={intl.formatMessage({
                id: "settings.marketplaceSource.label",
              })}
              data-testid="marketplace-source-input"
            />
          </div>
          {validation ? (
            <div
              role="status"
              data-testid="marketplace-source-validate-result"
              className="flex min-w-0 items-start gap-2 rounded-lg border border-success/30 bg-success/10 px-3 py-2 text-ui-sm text-foreground"
            >
              <CheckCircle2
                className="mt-0.5 size-4 shrink-0 text-success"
                aria-hidden="true"
              />
              <span className="min-w-0 break-words">
                {intl.formatMessage(
                  { id: "settings.marketplaceSource.validatePassed" },
                  {
                    summary: [
                      kindText,
                      validation.name,
                      `${validation.count} ${unitLabel}`,
                    ]
                      .filter(Boolean)
                      .join(" · "),
                  },
                )}
              </span>
            </div>
          ) : null}
          {errorMessage ? (
            <p
              role="alert"
              data-testid="marketplace-source-error"
              className="rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-ui-sm break-words text-destructive"
            >
              {errorMessage}
            </p>
          ) : null}
        </div>
        <div className="flex justify-end gap-2 pt-1">
          {onValidate ? (
            <Button
              type="button"
              variant="outline"
              size="lg"
              disabled={!trimmedUrl || busy}
              onClick={() => void handleValidate()}
              data-testid="marketplace-source-validate"
            >
              {validating ? (
                <Loader2
                  data-icon="inline-start"
                  className="animate-spin"
                  aria-hidden="true"
                />
              ) : null}
              {intl.formatMessage({
                id: validating
                  ? "settings.marketplaceSource.validating"
                  : "settings.marketplaceSource.validate",
              })}
            </Button>
          ) : null}
          <Button
            type="button"
            variant="default"
            size="lg"
            disabled={!trimmedUrl || busy}
            onClick={() => void handleSubmit()}
            data-testid="marketplace-source-add"
          >
            {saving || submitting ? (
              <Loader2
                data-icon="inline-start"
                className="animate-spin"
                aria-hidden="true"
              />
            ) : null}
            {intl.formatMessage({ id: "settings.marketplaceSource.confirm" })}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

export interface BuiltinMarketSourceItem {
  id: string;
  name: string;
  badge?: string;
  subtitle?: string;
  meta?: string;
}

/** 统一「市场源」管理弹窗（MCP / 技能）：左侧白色按钮打开添加子弹窗，下方列出内置与已保存来源及刷新入口。 */
export function MarketplaceSourceDialog({
  open,
  onOpenChange,
  title,
  addLabel,
  placeholder,
  unitLabel,
  builtinSources = [],
  actions,
  onChanged,
  onRefresh,
  refreshingSourceId = null,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title?: string;
  addLabel: string;
  placeholder: string;
  unitLabel: string;
  builtinSources?: readonly BuiltinMarketSourceItem[];
  actions?: MarketplaceSourceActions;
  onChanged?: () => void;
  onRefresh?: (sourceId?: string) => void | Promise<void>;
  refreshingSourceId?: string | null;
}) {
  const { intl } = useZCodeIntl();
  const [sources, setSources] = useState<string[]>([]);
  const [sourceNames, setSourceNames] = useState<Record<string, string>>({});
  const [addDialogOpen, setAddDialogOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [removing, setRemoving] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) {
      setAddDialogOpen(false);
      return;
    }
    setError(null);
    if (!actions) {
      setSources([]);
      setSourceNames({});
      return;
    }
    let cancelled = false;
    setLoading(true);
    void Promise.all([
      actions.list(),
      actions.listNames ? actions.listNames() : Promise.resolve({}),
    ])
      .then(([nextSources, nextNames]) => {
        if (!cancelled) {
          setSources(nextSources);
          setSourceNames(nextNames);
        }
      })
      .catch((cause: unknown) => {
        if (!cancelled) {
          setError(cause instanceof Error ? cause.message : String(cause));
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [open, actions]);

  const handleAdd = async (input: { name?: string; url: string }) => {
    if (!actions) return false;
    const nextSources = await actions.add(input);
    setSources(nextSources);
    const trimmedName = input.name?.trim();
    if (trimmedName) {
      setSourceNames((current) => ({
        ...current,
        [input.url]: trimmedName,
      }));
    }
    onChanged?.();
    return true;
  };

  const handleRemove = async (source: string) => {
    if (!actions || removing) return;
    setRemoving(source);
    setError(null);
    try {
      const next = await actions.remove({ url: source });
      setSources(next);
      setSourceNames((current) => {
        if (!(source in current)) return current;
        const copy = { ...current };
        delete copy[source];
        return copy;
      });
      onChanged?.();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setRemoving(null);
    }
  };

  const dialogTitle =
    title ?? intl.formatMessage({ id: "settings.plugins.store.sources.title" });

  return (
    <>
      <Dialog open={open} onOpenChange={onOpenChange}>
        <DialogContent
          className="w-[min(720px,calc(100vw-2rem))] max-w-none"
          data-testid="marketplace-sources-dialog"
        >
          <DialogHeader>
            <DialogTitle className="text-ui-lg font-medium text-foreground">
              {dialogTitle}
            </DialogTitle>
          </DialogHeader>
          <div className="flex items-center justify-start">
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={!actions}
              onClick={() => setAddDialogOpen(true)}
              data-testid="marketplace-source-open-add"
            >
              <Plus data-icon="inline-start" aria-hidden="true" />
              {addLabel}
            </Button>
          </div>
          {!actions ? (
            <p role="status" className="text-ui-base text-foreground-subtle">
              {intl.formatMessage({
                id: "settings.marketplaceSource.unavailable",
              })}
            </p>
          ) : null}
          {error ? (
            <p role="alert" className="text-ui-sm text-destructive">
              {error}
            </p>
          ) : null}
          <div className="max-h-[min(560px,65vh)] space-y-1 overflow-y-auto">
            {builtinSources.map((item) => (
              <div
                key={`builtin:${item.id}`}
                data-testid="marketplace-source-builtin-row"
                className="flex items-center gap-3 rounded-lg px-2 py-2 transition-colors hover:bg-hover"
              >
                <div className="min-w-0 flex-1">
                  <div className="flex min-w-0 items-center gap-1.5">
                    <span className="truncate text-ui-base font-medium text-foreground">
                      {item.name}
                    </span>
                    {item.badge ? (
                      <Badge
                        variant="secondary"
                        className="h-5 px-1.5 text-ui-xs font-normal text-foreground-subtle"
                      >
                        {item.badge}
                      </Badge>
                    ) : null}
                  </div>
                  {item.subtitle ? (
                    <div className="mt-0.5 truncate text-ui-xs text-foreground-subtlest">
                      {item.subtitle}
                    </div>
                  ) : null}
                  {item.meta ? (
                    <div className="mt-0.5 truncate text-ui-sm text-foreground-subtle">
                      {item.meta}
                    </div>
                  ) : null}
                </div>
                {onRefresh ? (
                  <Button
                    type="button"
                    data-testid="marketplace-source-refresh"
                    data-source-id={item.id}
                    variant="ghost"
                    size="icon-lg"
                    aria-label={intl.formatMessage({
                      id: "settings.plugins.store.sources.update",
                    })}
                    disabled={refreshingSourceId !== null}
                    onClick={() => void onRefresh(item.id)}
                  >
                    <RefreshCw
                      className={
                        refreshingSourceId === item.id ||
                        refreshingSourceId === "*"
                          ? "size-3.5 animate-spin"
                          : "size-3.5"
                      }
                      aria-hidden="true"
                    />
                  </Button>
                ) : null}
              </div>
            ))}
            {loading ? (
              <p className="px-2 py-2 text-ui-base text-foreground-subtle">
                {intl.formatMessage({
                  id: "settings.marketplaceSource.loading",
                })}
              </p>
            ) : sources.length === 0 && builtinSources.length === 0 ? (
              <p className="px-2 py-2 text-ui-base text-foreground-subtle">
                {intl.formatMessage({
                  id: "settings.plugins.store.sources.empty",
                })}
              </p>
            ) : (
              sources.map((source) => {
                const displayName =
                  sourceNames[source]?.trim() || fallbackSourceName(source);
                return (
                  <div
                    key={source}
                    data-testid="marketplace-source-row"
                    className="flex items-center gap-3 rounded-lg px-2 py-2 transition-colors hover:bg-hover"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="truncate text-ui-base font-medium text-foreground">
                        {displayName}
                      </div>
                      <div className="mt-0.5 truncate text-ui-xs text-foreground-subtlest">
                        {source}
                      </div>
                    </div>
                    {onRefresh ? (
                      <Button
                        type="button"
                        data-testid="marketplace-source-refresh"
                        data-source-id={source}
                        variant="ghost"
                        size="icon-lg"
                        aria-label={intl.formatMessage({
                          id: "settings.plugins.store.sources.update",
                        })}
                        disabled={refreshingSourceId !== null}
                        onClick={() => void onRefresh(source)}
                      >
                        <RefreshCw
                          className={
                            refreshingSourceId === source ||
                            refreshingSourceId === "*"
                              ? "size-3.5 animate-spin"
                              : "size-3.5"
                          }
                          aria-hidden="true"
                        />
                      </Button>
                    ) : null}
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-lg"
                      className="text-destructive hover:bg-destructive/10 hover:text-destructive"
                      aria-label={intl.formatMessage({
                        id: "settings.marketplaceSource.remove",
                      })}
                      disabled={removing !== null}
                      onClick={() => void handleRemove(source)}
                    >
                      {removing === source ? (
                        <Loader2
                          className="size-3.5 animate-spin"
                          aria-hidden="true"
                        />
                      ) : (
                        <Trash2 className="size-3.5" aria-hidden="true" />
                      )}
                    </Button>
                  </div>
                );
              })
            )}
          </div>
        </DialogContent>
      </Dialog>
      <AddMarketSourceFormDialog
        open={open && addDialogOpen}
        onOpenChange={setAddDialogOpen}
        title={addLabel}
        urlPlaceholder={placeholder}
        unitLabel={unitLabel}
        onValidate={
          actions?.validate
            ? (targetUrl) => {
                const validate = actions.validate;
                if (!validate) {
                  return Promise.reject(
                    new Error("当前宿主未接入市场源校验。"),
                  );
                }
                return validate({ url: targetUrl });
              }
            : undefined
        }
        onSubmit={handleAdd}
      />
    </>
  );
}
