import { MediaDriversPanel } from "@zui/host/MediaDriversPanel.js";
import { ModelDefaultsSection } from "@zui/host/ModelDefaultsSection.js";
import { useState, type ReactNode } from "react";
import { TID_MODEL_PROVIDER_ADD_PROVIDER_BUTTON } from "@zcode/shared";
import type { ModelProviderNavGroup } from "@zui/settings/model-provider-section/constants.js";
import { ModelProviderSectionNavigation } from "@zui/settings/model-provider-section/Navigation.js";
import { ProviderDetailFeedbackBoundary } from "@zui/settings/model-provider-section/ProviderDetailFeedback.js";
import { SegmentPill } from "@zui/settings/PluginStoreListView.js";
import { SettingsResourceHeaderActions } from "@zui/settings/SettingsResourceHeaderActions.js";

interface ModelProviderSectionLayoutProps {
  refreshLabel: string;
  loadingLabel: string;
  presetLoading: boolean;
  customLoading: boolean;
  onRefresh: () => void;
  addProviderLabel: string;
  onAddProvider: () => void;
  navigationGroups: ModelProviderNavGroup[];
  selectedNodeKey: string | null;
  onSelectNavItem: (item: ModelProviderNavGroup["items"][number]) => void;
  onReorderProviderIds?: (providerIds: string[]) => Promise<void>;
  reorderableProviderIds?: ReadonlySet<string>;
  children: ReactNode;
}

function shouldShowModelProviderRefreshLoading(params: {
  presetLoading: boolean;
  customLoading: boolean;
}): boolean {
  return params.presetLoading || params.customLoading;
}

export function ModelProviderSectionLayout({
  refreshLabel,
  loadingLabel,
  presetLoading,
  customLoading,
  onRefresh,
  addProviderLabel,
  onAddProvider,
  navigationGroups,
  selectedNodeKey,
  onSelectNavItem,
  onReorderProviderIds,
  reorderableProviderIds,
  children,
}: ModelProviderSectionLayoutProps) {
  const [activeView, setActiveView] = useState<"providers" | "drivers">("providers");
  const refreshButtonLoading = shouldShowModelProviderRefreshLoading({
    presetLoading,
    customLoading,
  });

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-1.5">
          <SegmentPill
            active={activeView === "providers"}
            label="供应商与模型"
            testId="model-provider-tab-providers"
            onClick={() => setActiveView("providers")}
          />
          <SegmentPill
            active={activeView === "drivers"}
            label="媒体驱动"
            testId="model-provider-tab-drivers"
            onClick={() => setActiveView("drivers")}
          />
        </div>
        {activeView === "providers" ? (
          <SettingsResourceHeaderActions
            onRefresh={onRefresh}
            onNew={onAddProvider}
            refreshing={refreshButtonLoading}
            refreshLabel={refreshButtonLoading ? loadingLabel : refreshLabel}
            newLabel={addProviderLabel}
            newTestId={TID_MODEL_PROVIDER_ADD_PROVIDER_BUTTON}
          />
        ) : null}
      </div>

      {activeView === "drivers" ? (
        <MediaDriversPanel />
      ) : (
        <>
          <div className="overflow-clip rounded-xl border border-border bg-card">
            <div
              className="grid min-h-[26rem] grid-cols-[56px_minmax(0,1fr)] gap-0 md:grid-cols-[224px_minmax(0,1fr)]"
              data-model-provider-split-panel="true"
            >
              <div
                className="min-w-0 border-r border-border"
                data-model-provider-navigation-scroll="true"
              >
                <ModelProviderSectionNavigation
                  navigationGroups={navigationGroups}
                  selectedNodeKey={selectedNodeKey}
                  presetLoading={presetLoading}
                  customLoading={customLoading}
                  onSelectNavItem={onSelectNavItem}
                  onReorderProviderIds={onReorderProviderIds}
                  reorderableProviderIds={reorderableProviderIds}
                />
              </div>
              <div
                className="relative min-w-0 p-4 pb-20 sm:p-6 sm:pb-24"
                data-model-provider-detail-scroll="true"
              >
                <ProviderDetailFeedbackBoundary key={selectedNodeKey ?? "unselected-provider"}>
                  {children}
                </ProviderDetailFeedbackBoundary>
              </div>
            </div>
          </div>
          <ModelDefaultsSection />
        </>
      )}
    </div>
  );
}
