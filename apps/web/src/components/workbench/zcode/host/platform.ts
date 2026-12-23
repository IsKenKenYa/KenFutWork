import {
  instanceSettingsSchema,
  type ManagementTarget,
  type MarketplaceSearchResponse,
  marketSourceValidateResponseSchema,
  type PluginMarketEntry,
  projectPluginPanels,
} from "@kenfutwork/shared";
import {
  type ApplicationIconInfo,
  type HostMarketSourceValidateResult,
  type HostMcpMarketplaceSnapshot,
  type HostMcpRegistryServer,
  type HostSkillImportSource,
  type HostSkillMarketplaceSearchResult,
  type HostWorkbenchNavigation,
  type IPlatformService,
  ServiceChannels,
} from "@zcode/shared";
import {
  type CuaDriverPermissionRequestResult,
  createCuaPermissionOnboarding,
  localCuaDesktopInvoke,
} from "./cuaPermissionPlatform";
import { createMacDesktopChrome } from "./desktopChrome";
import {
  CodeHostHttpError,
  type CodeHttpChannelClient,
} from "./httpChannelClient";
import { readManagementSettingsTarget } from "./managementNavigation";
import { openPluginPanel } from "./parentBridge";
import { createWebPlatform } from "./upstream/browserPlatform";

/** 宿主管理入口带显式目标；`IPlatformService` 的声明保持无参兼容。 */
export type CodePlatform = IPlatformService & {
  openSettingsDocument?: (target?: ManagementTarget) => void;
};

interface HostSkillImportSourceResponse {
  source: HostSkillImportSource;
}

/** e58fe8ce宿主能力缝；目录仍经真实Project UUID解析，不建立Canvas或隐式Task。 */
export function createCodePlatform(
  client: CodeHttpChannelClient,
  options: {
    onOpenManagement?: (target: ManagementTarget) => void;
    onOpenPluginPanel?: (pluginId: string, entryId: string) => void;
    workbenchNavigation?: HostWorkbenchNavigation;
    selectDirectory?: IPlatformService["selectDirectory"];
    /**
     * 壳内当前主区模式（Design/Flow 是 Code 壳内的视图）：插件侧栏按真实
     * surface 过滤，而不是把 mode 硬编码成 "code"（scope=shared 本就不受过滤）。
     */
    surfaceMode?: () => "code" | "design" | "flow";
  } = {},
): CodePlatform {
  const desktop = localCuaDesktopInvoke();
  const macDesktop =
    desktop &&
    /Macintosh|Mac OS X/u.test(navigator.userAgent) &&
    !/iPhone|iPad/u.test(navigator.userAgent);
  const windowsDesktop = desktop && /Windows/u.test(navigator.userAgent);
  type MarketSourcesField = "mcpMarketSources" | "skillMarketSources";
  const readInstanceSettings = async () => {
    const response = await client.request<{ settings?: unknown }>(
      "/api/instance/settings",
    );
    const parsed = instanceSettingsSchema.safeParse(response.settings);
    if (!parsed.success) throw new Error("实例设置响应无效。");
    return parsed.data;
  };
  const updateMarketSources = async (
    field: MarketSourcesField,
    update: (
      sources: string[],
      names: Record<string, string>,
    ) => { sources: string[]; names?: Record<string, string> },
  ): Promise<string[]> => {
    const settings = await readInstanceSettings();
    const currentNames = settings.marketSourceNames ?? {};
    const next = update(settings[field], currentNames);
    const patch: Record<string, unknown> = { [field]: next.sources };
    if (next.names !== undefined) patch.marketSourceNames = next.names;
    const response = await client.patchRequest<{ settings?: unknown }>(
      "/api/instance/settings",
      patch,
    );
    const parsed = instanceSettingsSchema.safeParse(response.settings);
    if (!parsed.success) throw new Error("实例设置响应无效。");
    return parsed.data[field];
  };
  const validateMarketSource = async (
    path: string,
    url: string,
  ): Promise<HostMarketSourceValidateResult> => {
    const response = await client.request<unknown>(path, { url });
    return marketSourceValidateResponseSchema.parse(response);
  };
  const marketplaceSourceActions = (
    field: MarketSourcesField,
    validatePath: string,
  ) => ({
    list: async () => (await readInstanceSettings())[field],
    listNames: async () =>
      (await readInstanceSettings()).marketSourceNames ?? {},
    validate: async ({ url }: { url: string }) =>
      validateMarketSource(validatePath, url),
    add: async ({ url, name }: { url: string; name?: string }) =>
      updateMarketSources(field, (sources, currentNames) => {
        const trimmedName = name?.trim();
        const nextSources = sources.includes(url)
          ? sources
          : [...sources, url].slice(-20);
        if (!trimmedName) return { sources: nextSources };
        return {
          sources: nextSources,
          names: { ...currentNames, [url]: trimmedName.slice(0, 120) },
        };
      }),
    remove: async ({ url }: { url: string }) =>
      updateMarketSources(field, (sources, currentNames) => {
        const nextSources = sources.filter((item) => item !== url);
        if (!(url in currentNames)) return { sources: nextSources };
        const nextNames = { ...currentNames };
        delete nextNames[url];
        return { sources: nextSources, names: nextNames };
      }),
  });
  const mcpSourceActions = marketplaceSourceActions(
    "mcpMarketSources",
    "/api/mcp/claude-marketplace/sources/validate",
  );
  return {
    ...createWebPlatform(),
    ...createMacDesktopChrome(),
    ...(options.selectDirectory
      ? { selectDirectory: options.selectDirectory }
      : {}),
    ...(options.workbenchNavigation
      ? {
          workbenchNavigation: options.workbenchNavigation,
          supportsInterfaceModeSettings: false,
        }
      : {}),
    ...(options.onOpenManagement
      ? {
          // 入口带目标时直接转发；只有无目标的老调用才回读共享 sessionStorage 意图。
          openSettingsDocument: (target?: ManagementTarget) =>
            options.onOpenManagement?.(
              target ?? readManagementSettingsTarget(),
            ),
          openPluginStoreDocument: (target: {
            pluginId?: string;
            intent?: "add-marketplace";
            returnScopeKey?: string;
          }) =>
            options.onOpenManagement?.({
              ...target,
              page: "plugins",
              returnScopeKey: "user",
            }),
        }
      : {}),
    supportsCloudAccounts: false,
    supportsAutomations: false,
    // T6：宿主有自己的浏览器能力（服务端 browser 工具 + CDP），设置页浏览器分区
    // 直接展示这些配置项；工作台侧栏的内置浏览器面板仍由 Root 的显式
    // supportsEmbeddedBrowser={false} 单独关闭（App/Root 只消费自己的 prop）。
    supportsEmbeddedBrowser: true,
    supportsComputerUse: Boolean(macDesktop || windowsDesktop),
    ...(macDesktop
      ? createCuaPermissionOnboarding(desktop, {
          requestDriverPermission: (kind) =>
            client
              .getChannel(ServiceChannels.CuaPermission)
              .call<CuaDriverPermissionRequestResult>("requestPermission", [
                { kind },
              ]),
        })
      : {}),
    ...(macDesktop || windowsDesktop
      ? {
          executeDesktopCommand: async (command: string) => {
            if (command === "getCuaOsSupport") return { kind: "supported" };
            throw new Error("当前桌面宿主未提供该操作。");
          },
        }
      : {}),
    supportsRemoteWorkspaces: false,
    supportsUserOnboarding: false,
    supportsSettingsImport: false,
    // 技能导入已接通：外部 Agent 目录扫描 + 暂存来源（git 仓库 / zip 包）走服务端宿主 RPC。
    supportsExternalAgentSettingsSync: true,
    supportsAppRuntimePreferences: false,
    sessionMetadataSource: "task-index",
    getApplicationIcon: (request) =>
      client
        .getChannel("platform")
        .call<ApplicationIconInfo | null>("getApplicationIcon", [request]),
    resolvePluginIcon: (resource) => client.resolvePluginIcon(resource),
    pluginManagementCapabilities: {
      sourceInstall: true,
      marketplaceSources: true,
      instanceScope: true,
    },
    pluginMarketSourceValidate: ({ url }) =>
      validateMarketSource("/api/plugins/market-sources/validate", url),
    // 插件 ZIP 安装：上传到本机服务端解压，与链接来源共用兼容性门禁。
    pluginSourceZip: {
      inspect: async ({ file }) => {
        const form = new FormData();
        form.append("file", file, file.name);
        return client.postMultipart<unknown>("/api/plugins/inspect-zip", form);
      },
      install: async ({ file }) => {
        const form = new FormData();
        form.append("file", file, file.name);
        return client.postMultipart<unknown>("/api/plugins/install-zip", form);
      },
    },
    skillsSettingsCapabilities: { databaseRecords: true },
    // 技能市场：接本机服务的搜索与安装接口。只把界面用得到的字段交给上层，
    // 接口里的 downloads 是用 npm 热度分数折算出来的，不是真实下载量，不外传。
    skillMarketplace: {
      search: async ({ query, page, limit, source, refresh }) => {
        const params = new URLSearchParams({
          q: query,
          page: String(page),
          limit: String(limit),
          ...(source ? { source } : {}),
          ...(refresh ? { refresh: "1" } : {}),
        });
        const result = await client.request<
          Omit<MarketplaceSearchResponse, "skills"> & {
            sources?: HostSkillMarketplaceSearchResult["sources"];
            skills: Array<
              MarketplaceSearchResponse["skills"][number] & {
                sourceId?: string;
                sourceName?: string;
              }
            >;
          }
        >(`/api/skills/marketplace/search?${params}`);
        return {
          total: result.total,
          ...(result.sources ? { sources: result.sources } : {}),
          skills: result.skills.map(
            ({
              packageName,
              name,
              description,
              author,
              version,
              keywords,
              homepage,
              repository,
              license,
              installUrl,
              sourceId,
              sourceName,
            }) => ({
              packageName,
              name,
              description,
              author,
              version,
              keywords,
              ...(homepage ? { homepage } : {}),
              ...(repository ? { repository } : {}),
              ...(license ? { license } : {}),
              ...(installUrl ? { installUrl } : {}),
              ...(sourceId ? { sourceId } : {}),
              ...(sourceName ? { sourceName } : {}),
            }),
          ),
        } satisfies HostSkillMarketplaceSearchResult;
      },
      install: async ({ packageName, installUrl }) => {
        try {
          await client.request("/api/skills/marketplace/install", {
            packageName,
            ...(installUrl ? { installUrl } : {}),
          });
        } catch (error) {
          // 服务端对重复安装回 409：这是「此前已添加过」，界面据此标成已添加
          if (error instanceof CodeHostHttpError && error.status === 409) {
            return { status: "alreadyInstalled" as const };
          }
          throw error;
        }
        return { status: "added" as const };
      },
      marketSources: marketplaceSourceActions(
        "skillMarketSources",
        "/api/skills/marketplace/sources/validate",
      ),
    },
    // 技能导入来源：git 仓库与 zip 包先暂存到服务端本机目录，导入对话框再从中挑选。
    // 暂存的保留时长与数量上限由实例设置约束，对话框关闭时界面会主动释放。
    skillImportSources: {
      stageGit: async ({ url }) => {
        const result = await client.request<HostSkillImportSourceResponse>(
          "/api/skills/import-sources/git",
          { url },
        );
        return result.source;
      },
      stageZip: async ({ file }) => {
        const form = new FormData();
        form.append("file", file, file.name);
        const result =
          await client.postMultipart<HostSkillImportSourceResponse>(
            "/api/skills/import-sources/zip",
            form,
          );
        return result.source;
      },
      release: async ({ id }) => {
        try {
          await client.deleteRequest(`/api/skills/import-sources/${id}`);
          return true;
        } catch (error) {
          // 404 = 来源已释放或已过期，对界面来说就是「没有这个来源」
          if (error instanceof CodeHostHttpError && error.status === 404) {
            return false;
          }
          throw error;
        }
      },
    },
    // MCP 市场：Claude Code 官方市场的 MCP 服务（随插件分发），一键添加走 MCP server 管理接口。
    mcpMarketplace: {
      read: async (input) => {
        const result = await client.request<HostMcpMarketplaceSnapshot>(
          `/api/mcp/claude-marketplace${input?.refresh ? "?refresh=1" : ""}`,
        );
        return result;
      },
      add: async ({ id, name, values }) => {
        try {
          await client.request("/api/mcp/claude-marketplace/servers", {
            id,
            name,
            values,
          });
        } catch (error) {
          // 服务端对同名 server 回 409：这是「此前已添加过」
          if (error instanceof CodeHostHttpError && error.status === 409) {
            return { status: "alreadyInstalled" as const };
          }
          throw error;
        }
        return { status: "added" as const };
      },
      marketSources: mcpSourceActions,
      searchRegistry: async ({ query, limit, refresh }) => {
        const params = new URLSearchParams({
          ...(query.trim() ? { q: query.trim() } : {}),
          limit: String(limit ?? 50),
          ...(refresh ? { refresh: "1" } : {}),
        });
        return client.request<{
          servers: readonly HostMcpRegistryServer[];
          count: number;
        }>(`/api/mcp/registry?${params}`);
      },
      addRegistryServer: async ({ name, kind, command, args, url }) => {
        try {
          await client.request("/api/mcp/servers", {
            name,
            kind,
            ...(kind === "stdio"
              ? { command, args: args ? [...args] : [] }
              : { url }),
          });
        } catch (error) {
          if (error instanceof CodeHostHttpError && error.status === 409) {
            return { status: "alreadyInstalled" as const };
          }
          throw error;
        }
        return { status: "added" as const };
      },
    },
    mcpSettingsCapabilities: {
      databaseRecords: true,
      projectScope: false,
      oauth: false,
      httpHeaders: false,
      serverParameters: false,
      sse: false,
    },
    loadMcpFromUserDirectory: (input) =>
      client.services.mcpSyncService.loadMcpFromUserDirectory(input),
    saveMcpToUserDirectory: async (input) => {
      await client.services.mcpSyncService.saveMcpToUserDirectory(input);
      return { success: true };
    },
    migrateLegacyCommonMcp: () => Promise.reject(new Error("旧MCP数据不迁移")),
    pluginSidebar: {
      read: async () =>
        projectPluginPanels(
          (
            await client.request<{ plugins: PluginMarketEntry[] }>(
              "/api/plugins",
            )
          ).plugins,
          "sidebar",
          options.surfaceMode?.() ?? "code",
        ),
      subscribe: (handler) => {
        const subscription = client.onPluginInventoryChanged(handler);
        return () => subscription.dispose();
      },
      open: (entry) => {
        if (options.onOpenPluginPanel) {
          options.onOpenPluginPanel(entry.pluginId, entry.entryId);
          return;
        }
        openPluginPanel(entry.pluginId, entry.entryId);
      },
    },
    async activateOrSetWorkspace(path) {
      const workspace = await client.openWorkspace(path);
      const workspaceIdentity = client.workspaces.identityFor(
        workspace.projectId,
        workspace.path,
      );
      return {
        activated: false,
        workspacePath: workspace.path,
        ...(workspaceIdentity ? { workspaceIdentity } : {}),
      };
    },
    async resolveNewTaskWorkspace(target) {
      await client.refreshWorkspaces();
      const project = client.workspaces.defaultFor(
        target.workspacePath,
        target.taskId,
        target.workspaceIdentity,
      );
      if (!project)
        throw new Error("项目已经不可用，请重新选择 Code 工作目录。");
      const workspaceIdentity = client.workspaces.identityFor(
        project.projectId,
        project.path,
      );
      if (!workspaceIdentity)
        throw new Error("项目目录身份尚未就绪，请重新选择项目。");
      client.workspaces.selectProject(project.projectId);
      return { workspacePath: project.path, workspaceIdentity };
    },
  };
}
