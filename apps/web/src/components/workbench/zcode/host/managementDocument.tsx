import type { ExecutionMode, ManagementTarget } from "@kenfutwork/shared";
import { managementNavigationSchema } from "@kenfutwork/shared";
import type { UserInfo } from "@zcode/shared";
import { TooltipProvider } from "@zui/components/ui/tooltip.js";
import { ScopedErrorBoundary } from "@zui/ErrorBoundary.js";
import { PlatformProvider } from "@zui/hooks/usePlatform.js";
import { ServiceProvider } from "@zui/hooks/useServices.js";
import { ZCodeIntlProvider } from "@zui/i18n/IntlProvider.js";
import { setPendingPluginStoreOpenTarget } from "@zui/lib/pluginStoreNavigation.js";
import { setPendingSettingsSectionIntent } from "@zui/lib/settingsNavigation.js";
import { RootShell } from "@zui/root/RootShell.js";
import { SettingsPage } from "@zui/SettingsPage.js";
import { AutomationsMainBreadcrumbFrame } from "@zui/settings/AutomationsMainBreadcrumbFrame.js";
import { CodingPlanUpgradeDialogProvider } from "@zui/settings/CodingPlanUpgradeDialogProvider.js";
import { PluginStorePage } from "@zui/settings/PluginStorePage.js";
import { setMcpStorePlatform } from "@zui/store/mcpStore.js";
import { StoreProvider } from "@zui/store/StoreProvider.js";
import { TabStoreProvider } from "@zui/store/TabStoreProvider.js";
import { LucideProvider } from "lucide-react";
import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import type { Root } from "react-dom/client";
import { createMacDesktopChrome } from "./desktopChrome";
import type { CodeHttpChannelClient } from "./httpChannelClient";
import { createCodePlatform } from "./platform";

function prepareTarget(target: ManagementTarget) {
  if (target.page === "settings" && target.section)
    setPendingSettingsSectionIntent(target.section, {
      ...(target.pluginTab ? { pluginTab: target.pluginTab } : {}),
      ...(target.pluginOrigin ? { pluginOrigin: target.pluginOrigin } : {}),
      ...(target.pluginScopeKey
        ? { pluginScopeKey: target.pluginScopeKey }
        : {}),
      ...(target.modelProviderId
        ? { modelProviderId: target.modelProviderId }
        : {}),
      ...(target.usageTab ? { usageTab: target.usageTab } : {}),
    });
  if (target.page === "plugins")
    setPendingPluginStoreOpenTarget({
      ...(target.pluginId ? { pluginId: target.pluginId } : {}),
      ...(target.intent ? { intent: target.intent } : {}),
      ...(target.returnScopeKey
        ? { returnScopeKey: target.returnScopeKey }
        : {}),
    });
}

export function ManagementDocument({
  client,
  initialTarget,
  user,
  onClose,
  onCreateTask,
  visible = true,
}: {
  client: CodeHttpChannelClient;
  initialTarget: ManagementTarget;
  user: UserInfo | null;
  onClose: () => void;
  onCreateTask?: (prompt: string, executionMode: ExecutionMode) => void;
  visible?: boolean;
}) {
  const services = useSyncExternalStore(
    client.subscribeServices,
    () => client.services,
  );
  const platform = useMemo(
    () => ({
      ...createCodePlatform(client),
      supportsInterfaceModeSettings: false,
    }),
    [client],
  );
  const desktop = Boolean(createMacDesktopChrome());
  const [target, setTarget] = useState(() => {
    // 首次可见直挂时先同步写入 pending target，确保子页（如 PluginStorePage）首帧就能消费深链意图。
    if (visible) prepareTarget(initialTarget);
    return initialTarget;
  });
  const preparedInitialRef = useRef<{
    target: ManagementTarget;
    visible: boolean;
  } | null>(visible ? { target: initialTarget, visible: true } : null);
  useLayoutEffect(() => {
    if (!visible) return;
    setMcpStorePlatform(platform);
    return () => setMcpStorePlatform(null);
  }, [platform, visible]);
  useEffect(() => {
    if (!visible) {
      preparedInitialRef.current = null;
      return;
    }
    if (
      preparedInitialRef.current?.visible &&
      preparedInitialRef.current.target === initialTarget
    ) {
      return;
    }
    preparedInitialRef.current = { target: initialTarget, visible: true };
    prepareTarget(initialTarget);
    setTarget(initialTarget);
  }, [initialTarget, visible]);
  // 兼容独立文档形态：打开期间若仍收到父窗 management-target，同样切页。
  useEffect(() => {
    if (typeof window === "undefined" || window.parent === window) return;
    const receive = (event: MessageEvent) => {
      if (
        event.source !== window.parent ||
        event.origin !== window.location.origin
      )
        return;
      const parsed = managementNavigationSchema.safeParse(event.data);
      if (!parsed.success) return;
      prepareTarget(parsed.data.target);
      setTarget(parsed.data.target);
    };
    window.addEventListener("message", receive);
    return () => window.removeEventListener("message", receive);
  }, []);
  const manageInstalled = () => {
    const next: ManagementTarget = {
      page: "settings",
      section: "plugin",
      pluginTab: "plugins",
      pluginOrigin: "plugin-store",
      pluginScopeKey: "user",
    };
    prepareTarget(next);
    setTarget(next);
  };
  return (
    <LucideProvider strokeWidth={1.5}>
      <TooltipProvider>
        <ServiceProvider services={services}>
          <PlatformProvider platform={platform}>
            <StoreProvider
              broadcastService={services.broadcastService}
              onInterfaceModeChange={() => {}}
            >
              <TabStoreProvider>
                <CodingPlanUpgradeDialogProvider>
                  <ZCodeIntlProvider
                    initialLocale="zh-CN"
                    settingService={services.settingService}
                    broadcastService={services.broadcastService}
                  >
                    <ScopedErrorBoundary scope="management-document">
                      <RootShell>
                        {target.page === "settings" ? (
                          <SettingsPage
                            isMacDesktop={desktop}
                            onBack={onClose}
                            onOpenPluginStore={(next) => {
                              const destination: ManagementTarget = {
                                page: "plugins",
                                ...next,
                                returnScopeKey: "user",
                              };
                              prepareTarget(destination);
                              setTarget(destination);
                            }}
                            allowOpenWorkspace={false}
                            user={user}
                            voiceClient={client}
                            onCreateTask={(request) => {
                              if (typeof request === "string" || !request)
                                return;
                              const prompt = request.initialPrompt?.trim();
                              if (!prompt) return;
                              const mode = request.executionMode ?? "agent";
                              if (onCreateTask) {
                                onCreateTask(prompt, mode);
                                return;
                              }
                              window.parent.postMessage(
                                {
                                  type: "kenfutwork:management-new-task",
                                  prompt,
                                  executionMode: mode,
                                },
                                window.location.origin,
                              );
                            }}
                          />
                        ) : (
                          <main className="flex h-full min-h-0 flex-1 flex-col bg-background">
                            <AutomationsMainBreadcrumbFrame
                              isDesktop={desktop}
                              sectionLabel="插件市场"
                              ariaLabel="导航"
                            >
                              <div className="min-h-0 flex-1 overflow-y-auto [scrollbar-gutter:stable]">
                                <div className="mx-auto flex w-full max-w-4xl flex-col px-4 py-4 md:px-6 md:py-6">
                                  <PluginStorePage
                                    onManageInstalled={manageInstalled}
                                    onBack={onClose}
                                  />
                                </div>
                              </div>
                            </AutomationsMainBreadcrumbFrame>
                          </main>
                        )}
                      </RootShell>
                    </ScopedErrorBoundary>
                  </ZCodeIntlProvider>
                </CodingPlanUpgradeDialogProvider>
              </TabStoreProvider>
            </StoreProvider>
          </PlatformProvider>
        </ServiceProvider>
      </TooltipProvider>
    </LucideProvider>
  );
}

/** 原页面的独立入口：复用providers、store、页面和market内容容器，不启动Root工作区。 */
export function renderManagementDocument(
  root: Root,
  client: CodeHttpChannelClient,
  target: ManagementTarget,
  onClose: () => void,
  user: UserInfo | null = null,
) {
  prepareTarget(target);
  root.render(
    <ManagementDocument
      client={client}
      initialTarget={target}
      user={user}
      onClose={onClose}
    />,
  );
}
