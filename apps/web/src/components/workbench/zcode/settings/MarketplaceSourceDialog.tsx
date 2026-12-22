import type { IPlatformService } from "@zcode/shared";
import { Button } from "@zui/components/ui/button.js";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@zui/components/ui/dialog.js";
import { Input } from "@zui/components/ui/input.js";
import { useZCodeIntl } from "@zui/i18n/IntlProvider.js";
import { Loader2, Trash2 } from "lucide-react";
import { useEffect, useState } from "react";

export type MarketplaceSourceActions = NonNullable<
  NonNullable<IPlatformService["mcpMarketplace"]>["marketSources"]
>;

/** 添加/管理自定义市场清单地址（实例设置持久化）。 */
export function MarketplaceSourceDialog({
  open,
  onOpenChange,
  title,
  hint,
  placeholder,
  actions,
  onChanged,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  hint: string;
  placeholder: string;
  actions?: MarketplaceSourceActions;
  onChanged?: () => void;
}) {
  const { intl } = useZCodeIntl();
  const [sources, setSources] = useState<string[]>([]);
  const [url, setUrl] = useState("");
  const [loading, setLoading] = useState(false);
  const [adding, setAdding] = useState(false);
  const [removing, setRemoving] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setUrl("");
    setError(null);
    if (!actions) {
      setSources([]);
      return;
    }
    let cancelled = false;
    setLoading(true);
    void actions
      .list()
      .then((next) => {
        if (!cancelled) setSources(next);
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

  const trimmedUrl = url.trim();
  const handleAdd = async () => {
    if (!actions || !trimmedUrl || adding) return;
    let parsed: URL;
    try {
      parsed = new URL(trimmedUrl);
    } catch {
      setError(
        intl.formatMessage({ id: "settings.marketplaceSource.invalidUrl" }),
      );
      return;
    }
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      setError(
        intl.formatMessage({ id: "settings.marketplaceSource.invalidUrl" }),
      );
      return;
    }
    setAdding(true);
    setError(null);
    try {
      const next = await actions.add({ url: trimmedUrl });
      setSources(next);
      setUrl("");
      onChanged?.();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setAdding(false);
    }
  };
  const handleRemove = async (source: string) => {
    if (!actions || removing) return;
    setRemoving(source);
    setError(null);
    try {
      const next = await actions.remove({ url: source });
      setSources(next);
      onChanged?.();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setRemoving(null);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="w-[min(600px,calc(100vw-2rem))] max-w-none">
        <DialogHeader>
          <DialogTitle className="text-ui-lg font-medium text-foreground">
            {title}
          </DialogTitle>
        </DialogHeader>
        <p className="text-ui-base text-foreground-subtle">{hint}</p>
        {!actions ? (
          <p role="status" className="text-ui-base text-foreground-subtle">
            {intl.formatMessage({
              id: "settings.marketplaceSource.unavailable",
            })}
          </p>
        ) : null}
        <div className="flex min-w-0 items-center gap-2">
          <Input
            type="url"
            size="lg"
            value={url}
            disabled={!actions || adding}
            onChange={(event) => setUrl(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter") void handleAdd();
            }}
            placeholder={placeholder}
            aria-label={intl.formatMessage({
              id: "settings.marketplaceSource.label",
            })}
            data-testid="marketplace-source-input"
          />
          <Button
            type="button"
            variant="default"
            size="lg"
            disabled={!actions || !trimmedUrl || adding}
            onClick={() => void handleAdd()}
            data-testid="marketplace-source-add"
          >
            {adding ? (
              <Loader2
                data-icon="inline-start"
                className="animate-spin"
                aria-hidden="true"
              />
            ) : null}
            {intl.formatMessage({ id: "settings.marketplaceSource.add" })}
          </Button>
        </div>
        {error ? (
          <p role="alert" className="text-ui-base text-destructive">
            {error}
          </p>
        ) : null}
        {loading ? (
          <p className="text-ui-base text-foreground-subtle">
            {intl.formatMessage({
              id: "settings.marketplaceSource.loading",
            })}
          </p>
        ) : sources.length > 0 ? (
          <ul className="max-h-56 space-y-1 overflow-y-auto">
            {sources.map((source) => (
              <li
                key={source}
                data-testid="marketplace-source-row"
                className="flex min-w-0 items-center gap-2 rounded-lg px-2 py-1.5 hover:bg-hover"
              >
                <span className="min-w-0 flex-1 break-all text-ui-sm text-foreground-subtle">
                  {source}
                </span>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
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
              </li>
            ))}
          </ul>
        ) : null}
      </DialogContent>
    </Dialog>
  );
}
