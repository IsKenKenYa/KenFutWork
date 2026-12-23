import type {
  AppUsageModelSpeed,
  AppUsageProviderModelSpeed,
  AppUsageSnapshot,
} from "@zcode/shared";
import { useZCodeIntl } from "@zui/i18n/IntlProvider.js";
import { SettingsSubheading } from "@zui/settings/SettingsPageParts.js";
import { UsageEmptyState } from "@zui/settings/usage-stats/usageStatsUiParts.js";

function formatSpeed(value: number): string {
  return `${value.toFixed(1)} tok/s`;
}

export function AppUsageSpeedSection({
  snapshot,
}: {
  snapshot: AppUsageSnapshot;
}) {
  const { intl } = useZCodeIntl();
  const modelSpeeds = snapshot.modelSpeeds ?? [];
  const providerModelSpeeds = snapshot.providerModelSpeeds ?? [];
  const hasData = modelSpeeds.length > 0 || providerModelSpeeds.length > 0;

  return (
    <section className="space-y-3">
      <SettingsSubheading>
        {intl.formatMessage({ id: "settings.usage.speedTitle" })}
      </SettingsSubheading>
      {!hasData ? (
        <UsageEmptyState
          title={intl.formatMessage({ id: "settings.usage.speedEmptyTitle" })}
          description={intl.formatMessage({
            id: "settings.usage.speedEmptyDescription",
          })}
        />
      ) : (
        <div className="grid gap-4 lg:grid-cols-2">
          <ModelSpeedCard items={modelSpeeds} />
          <ProviderModelSpeedCard items={providerModelSpeeds} />
        </div>
      )}
    </section>
  );
}

function ModelSpeedCard({ items }: { items: AppUsageModelSpeed[] }) {
  const { intl } = useZCodeIntl();
  const maxSpeed = Math.max(1, ...items.map((item) => item.avgTokensPerSecond));

  return (
    <div className="rounded-xl border border-border bg-card p-4">
      <div className="mb-3 flex items-baseline justify-between gap-2">
        <h5 className="text-ui-base font-medium text-foreground">
          {intl.formatMessage({ id: "settings.usage.speedByModelTitle" })}
        </h5>
        <span className="text-ui-sm text-foreground-subtle">
          {intl.formatMessage({ id: "settings.usage.speedColumnAvg" })}
        </span>
      </div>
      <ul className="space-y-3">
        {items.map((item) => (
          <li key={item.modelId} className="space-y-1">
            <div className="flex items-baseline justify-between gap-3 text-ui-sm">
              <span className="min-w-0 truncate font-mono text-foreground">
                {item.modelId}
              </span>
              <span className="shrink-0 font-mono tabular-nums text-foreground">
                {formatSpeed(item.avgTokensPerSecond)}
              </span>
            </div>
            <div className="flex items-center gap-3">
              <div className="h-1.5 min-w-0 flex-1 overflow-hidden rounded-full bg-hover">
                <div
                  className="h-full rounded-full bg-sky-500/80"
                  style={{
                    width: `${Math.min(100, (item.avgTokensPerSecond / maxSpeed) * 100)}%`,
                  }}
                />
              </div>
              <span className="shrink-0 text-xs tabular-nums text-foreground-subtle">
                {intl.formatMessage(
                  { id: "settings.usage.speedSamples" },
                  { count: item.sampleCount },
                )}
              </span>
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
}

function ProviderModelSpeedCard({
  items,
}: {
  items: AppUsageProviderModelSpeed[];
}) {
  const { intl } = useZCodeIntl();
  const maxSpeed = Math.max(1, ...items.map((item) => item.avgTokensPerSecond));

  return (
    <div className="rounded-xl border border-border bg-card p-4">
      <div className="mb-3 flex items-baseline justify-between gap-2">
        <h5 className="text-ui-base font-medium text-foreground">
          {intl.formatMessage({
            id: "settings.usage.speedByProviderModelTitle",
          })}
        </h5>
        <span className="text-ui-sm text-foreground-subtle">
          {intl.formatMessage({ id: "settings.usage.speedColumnAvg" })}
        </span>
      </div>
      <ul className="space-y-3">
        {items.map((item) => (
          <li
            key={`${item.providerInstanceId ?? item.providerName}:${item.modelId}`}
            className="space-y-1"
          >
            <div className="flex items-baseline justify-between gap-3 text-ui-sm">
              <span className="flex min-w-0 items-center gap-1.5">
                <span className="shrink-0 rounded bg-hover px-1.5 py-0.5 text-xs text-foreground-subtle">
                  {item.providerName}
                </span>
                <span className="min-w-0 truncate font-mono text-foreground">
                  {item.modelId}
                </span>
              </span>
              <span className="shrink-0 font-mono tabular-nums text-foreground">
                {formatSpeed(item.avgTokensPerSecond)}
              </span>
            </div>
            <div className="flex items-center gap-3">
              <div className="h-1.5 min-w-0 flex-1 overflow-hidden rounded-full bg-hover">
                <div
                  className="h-full rounded-full bg-sky-500/80"
                  style={{
                    width: `${Math.min(100, (item.avgTokensPerSecond / maxSpeed) * 100)}%`,
                  }}
                />
              </div>
              <span className="shrink-0 text-xs tabular-nums text-foreground-subtle">
                {intl.formatMessage(
                  { id: "settings.usage.speedSamples" },
                  { count: item.sampleCount },
                )}
              </span>
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
}
