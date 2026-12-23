import { ZCODE_AGENT_PROVIDER } from "@zcode/shared";
import type { CreateTaskRequest } from "@zui/app-shell/types.js";
import { Badge } from "@zui/components/ui/badge.js";
import { Button } from "@zui/components/ui/button.js";
import { toast } from "@zui/components/ui/toast.js";
import { useWorkspaceServicesResolution } from "@zui/hooks/useWorkspaceServices.js";
import { useZCodeIntl } from "@zui/i18n/IntlProvider.js";
import {
  PluginInstallEmptyState,
  PluginLoadingState,
  PluginSearchEmptyState,
} from "@zui/settings/PluginInstallEmptyState.js";
import { PluginStoreAvatar } from "@zui/settings/PluginStoreAvatar.js";
import {
  resolvePluginDisplayName,
  resolveUniquePluginListingByName,
  type StorePluginItem,
} from "@zui/settings/pluginStoreListing.js";
import {
  SettingsResourceGroupHeader,
  SettingsResourceList,
} from "@zui/settings/SettingsResourceGroup.js";
import { usePluginManagementStore } from "@zui/store/pluginManagementStore.js";
import { useTabStore, useTabStoreApi } from "@zui/store/TabStoreProvider.js";
import { isWorkspaceReadOnly } from "@zui/store/tabStore.js";
import { usePaneLayoutStore } from "@zui/v4/paneLayoutStore.js";
import { useWorkbenchGroupStore } from "@zui/v4/workbenchGroupStore.js";
import { resolveWorkbenchNewTaskTarget } from "@zui/v4/workbenchNewTaskTarget.js";
import { Anchor, Info, RefreshCw, WandSparkles } from "lucide-react";
import { useCallback, useEffect, useMemo } from "react";

interface PluginHookGroup {
  pluginId: string;
  pluginName: string;
  pluginEnabled: boolean;
  pluginIconItem: Pick<StorePluginItem, "name" | "listing">;
  hooks: Array<{
    event: string;
    matcher?: string;
    command: string;
    args?: string[];
    sourcePath: string;
    timeoutMs?: number;
  }>;
}

/**
 * 插件·MCP·技能 → 「钩子」标签页：
 * 展示已安装插件真实携带的钩子（来源 `plugin.hookDetails`），并提供「从 Agent 创建」入口。
 * 独立用户级钩子尚未接入宿主持久化，不渲染假开关或死连接态。
 */
export function PluginHooksSection({
  workspacePath,
  workspaceIdentity,
  searchQuery,
  onCreateTask,
  onVisibleCountChange,
}: {
  workspacePath?: string | null;
  workspaceIdentity?: string;
  searchQuery: string;
  onCreateTask?: (request?: CreateTaskRequest) => void;
  onVisibleCountChange?: (count: number) => void;
}) {
  const { intl, locale } = useZCodeIntl();
  const tabStore = useTabStoreApi();
  const activeWorkspacePath = useTabStore((state) => state.activeWorkspacePath);
  const activeWorkspaceIdentity = useTabStore(
    (state) => state.activeWorkspaceIdentity,
  );
  const paneLayout = usePaneLayoutStore((state) => state);
  const group = useWorkbenchGroupStore((state) =>
    state.activeGroupId ? (state.groups[state.activeGroupId] ?? null) : null,
  );
  const plugins = usePluginManagementStore((state) => state.plugins);
  const availablePlugins = usePluginManagementStore(
    (state) => state.availablePlugins,
  );
  const loading = usePluginManagementStore((state) => state.loading);
  const error = usePluginManagementStore((state) => state.error);
  const initializePlugins = usePluginManagementStore(
    (state) => state.initialize,
  );
  const targetServiceResolution = useWorkspaceServicesResolution(
    workspacePath ?? null,
    undefined,
    workspaceIdentity,
    undefined,
  );
  const { pluginManagementService } = targetServiceResolution.services;

  useEffect(() => {
    if (!targetServiceResolution.rpcReady) return;
    void initializePlugins({
      workspacePath: workspacePath ?? "",
      workspaceIdentity,
      configScope: "user",
      pluginService: pluginManagementService,
    });
  }, [
    initializePlugins,
    pluginManagementService,
    targetServiceResolution.rpcReady,
    workspaceIdentity,
    workspacePath,
  ]);

  const handleRefresh = useCallback(() => {
    if (!targetServiceResolution.rpcReady) return;
    void initializePlugins({
      workspacePath: workspacePath ?? "",
      workspaceIdentity,
      configScope: "user",
      pluginService: pluginManagementService,
      forceReload: true,
    });
  }, [
    initializePlugins,
    pluginManagementService,
    targetServiceResolution.rpcReady,
    workspaceIdentity,
    workspacePath,
  ]);

  const createTarget = useMemo(
    () =>
      resolveWorkbenchNewTaskTarget({
        activeWorkspacePath,
        activeWorkspaceIdentity,
        activeGroup: group,
        paneLayout,
      }) ??
      (workspacePath
        ? {
            workspacePath,
            ...(workspaceIdentity?.trim() ? { workspaceIdentity } : {}),
          }
        : null),
    [
      activeWorkspaceIdentity,
      activeWorkspacePath,
      group,
      paneLayout,
      workspaceIdentity,
      workspacePath,
    ],
  );
  const handleCreateFromAgent = useCallback(() => {
    if (!onCreateTask) return;
    if (
      createTarget &&
      isWorkspaceReadOnly(
        tabStore.getState(),
        createTarget.workspacePath,
        createTarget.workspaceIdentity,
      )
    ) {
      toast(intl.formatMessage({ id: "pluginCreator.unavailable" }), {
        variant: "warning",
      });
      return;
    }
    const targetKey =
      createTarget?.workspaceIdentity?.trim() ||
      createTarget?.workspacePath ||
      "";
    onCreateTask({
      provider: ZCODE_AGENT_PROVIDER,
      initialPrompt: intl.formatMessage({
        id: "settings.plugin.hooks.createPrompt",
      }),
      executionMode: "creative",
      ...(targetKey ? { expectedWorkspaceKey: targetKey } : {}),
    });
  }, [createTarget, intl, onCreateTask, tabStore]);

  const pluginListingById = useMemo(
    () =>
      new Map(availablePlugins.map((plugin) => [plugin.id, plugin.listing])),
    [availablePlugins],
  );
  const normalizedQuery = searchQuery.trim().toLowerCase();

  const groups = useMemo<PluginHookGroup[]>(() => {
    const out: PluginHookGroup[] = [];
    for (const plugin of plugins) {
      const details = plugin.hookDetails ?? [];
      if (details.length === 0) continue;
      const listing =
        pluginListingById.get(plugin.id) ??
        resolveUniquePluginListingByName(availablePlugins, plugin.name);
      const displayName = resolvePluginDisplayName(
        { name: plugin.name, listing },
        locale,
      );
      const filtered = normalizedQuery
        ? details.filter((detail) =>
            [
              plugin.name,
              displayName,
              detail.event,
              detail.matcher,
              detail.command,
              ...(detail.args ?? []),
              detail.sourcePath,
            ].some((value) => value?.toLowerCase().includes(normalizedQuery)),
          )
        : details;
      if (filtered.length === 0) continue;
      out.push({
        pluginId: plugin.id,
        pluginName: displayName,
        pluginEnabled: plugin.enabled,
        pluginIconItem: { name: plugin.name, listing },
        hooks: filtered,
      });
    }
    return out.toSorted((left, right) =>
      left.pluginName.localeCompare(right.pluginName, locale),
    );
  }, [availablePlugins, locale, normalizedQuery, pluginListingById, plugins]);

  const totalCount = useMemo(
    () =>
      plugins.reduce(
        (sum, plugin) => sum + (plugin.hookDetails?.length ?? 0),
        0,
      ),
    [plugins],
  );
  const visibleCount = useMemo(
    () => groups.reduce((sum, item) => sum + item.hooks.length, 0),
    [groups],
  );

  useEffect(() => {
    onVisibleCountChange?.(visibleCount);
  }, [onVisibleCountChange, visibleCount]);

  return (
    <div className="space-y-6" data-testid="plugin-hooks-settings-section">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h3 className="flex h-7 items-center gap-1.5 text-ui-base font-medium text-foreground">
          {intl.formatMessage({ id: "settings.plugin.hooks.pluginSection" })}
          <span className="text-ui-sm font-normal text-foreground-subtle">
            {visibleCount}
          </span>
        </h3>
        <div className="flex items-center gap-2">
          <Button
            type="button"
            variant="outline"
            size="icon-lg"
            aria-label={intl.formatMessage({ id: "common.refresh" })}
            disabled={loading}
            onClick={handleRefresh}
            data-testid="plugin-hooks-refresh"
          >
            <RefreshCw
              className={loading ? "size-4 animate-spin" : "size-4"}
              aria-hidden="true"
            />
          </Button>
          {onCreateTask ? (
            <Button
              type="button"
              variant="default"
              onClick={handleCreateFromAgent}
              data-testid="plugin-hooks-create-from-agent"
            >
              <WandSparkles className="size-4" aria-hidden="true" />
              {intl.formatMessage({ id: "settings.plugin.hooks.addFromAgent" })}
            </Button>
          ) : null}
        </div>
      </div>

      <div className="flex items-start gap-2 rounded-xl border border-border bg-surface/60 px-3.5 py-2.5 text-ui-sm text-foreground-subtle">
        <Info className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
        <span>
          {intl.formatMessage({ id: "settings.plugin.hooks.userNotice" })}
        </span>
      </div>

      {error ? (
        <div className="rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-ui-base text-destructive">
          {error}
        </div>
      ) : null}

      {loading && totalCount === 0 ? (
        <PluginLoadingState
          label={intl.formatMessage({ id: "common.loading" })}
        />
      ) : normalizedQuery && visibleCount === 0 ? (
        <PluginSearchEmptyState
          label={intl.formatMessage({
            id: "settings.plugin.hooks.searchEmpty",
          })}
        />
      ) : groups.length === 0 ? (
        <PluginInstallEmptyState
          title={intl.formatMessage({
            id: "settings.plugin.hooks.emptyInstalledTitle",
          })}
          description={intl.formatMessage({
            id: "settings.plugin.hooks.emptyInstalledDescription",
          })}
          actions={
            onCreateTask ? (
              <Button
                type="button"
                variant="default"
                size="lg"
                onClick={handleCreateFromAgent}
              >
                <WandSparkles className="size-4" aria-hidden="true" />
                {intl.formatMessage({
                  id: "settings.plugin.hooks.addFromAgent",
                })}
              </Button>
            ) : undefined
          }
        />
      ) : (
        <div className="space-y-6">
          {groups.map((item) => (
            <section key={item.pluginId} className="space-y-3">
              <SettingsResourceGroupHeader
                title={item.pluginName}
                count={item.hooks.length}
              />
              <SettingsResourceList
                items={item.hooks}
                getKey={(hook) =>
                  `${item.pluginId}:${hook.event}:${hook.matcher ?? ""}:${hook.command}:${(hook.args ?? []).join(" ")}`
                }
                renderItem={(hook) => (
                  <div
                    data-testid="plugin-hook-row"
                    className="flex items-center gap-3 px-4 py-3"
                  >
                    <PluginStoreAvatar
                      item={item.pluginIconItem}
                      className="size-9 bg-background"
                      iconClassName="size-4"
                      fallbackIcon={<Anchor className="size-4" />}
                    />
                    <div className="min-w-0 flex-1">
                      <div className="flex min-w-0 flex-wrap items-center gap-2">
                        <span className="truncate text-ui-base font-medium text-foreground">
                          {hook.event}
                        </span>
                        {hook.matcher ? (
                          <Badge
                            variant="secondary"
                            className="h-5 px-1.5 font-mono text-ui-xs font-normal text-foreground-subtle"
                          >
                            {hook.matcher}
                          </Badge>
                        ) : null}
                        {!item.pluginEnabled ? (
                          <Badge
                            variant="secondary"
                            className="h-5 px-1.5 text-ui-xs font-normal text-foreground-subtlest"
                          >
                            {intl.formatMessage({
                              id: "settings.plugins.detail.disabled",
                            })}
                          </Badge>
                        ) : null}
                      </div>
                      <p className="mt-1 truncate font-mono text-ui-sm text-foreground-subtle">
                        {[hook.command, ...(hook.args ?? [])].join(" ")}
                      </p>
                    </div>
                  </div>
                )}
              />
            </section>
          ))}
        </div>
      )}
    </div>
  );
}
