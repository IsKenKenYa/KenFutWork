import { AGENT_GOVERNANCE_DEFAULTS } from "@kenfutwork/shared";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { SSEClientTransport } from "@modelcontextprotocol/sdk/client/sse.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";

import type { ServerEnv } from "../../config/env.js";
import type { ToolExecutionContext, ToolRegistry } from "../../kernel/types.js";
import type { ComputerUseMcpConnection } from "../computer-use/mcp-backend.js";
import { type McpAppPages, mcpAppClientCapabilities } from "./mcp-app-pages.js";
import {
  type McpResourceRequest,
  type McpResourceResult,
  registerMcpResourceTools,
  requestMcpResource,
} from "./mcp-resource-tools.js";
import {
  assertMcpContribution,
  assertModelVisibleMcpTool,
  callMcpTool,
  isModelVisibleMcpTool,
  type McpClientLike,
  type McpServerToolLike,
  type McpToolCallResult,
  mcpConfigurationVersion,
  registerMcpServerTools,
} from "./mcp-tools.js";
import type {
  McpServerCreateRaw,
  McpServerPatch,
  McpServerStore,
  PublicMcpServer,
  StoredMcpServer,
} from "./server-store.js";
import {
  mcpFailure,
  refreshMcpScope,
  taskMcpContext,
} from "./task-mcp-context.js";

/**
 * MCP server 运行态管理（连接生命周期 + 配置变更后的收敛）。
 *
 * 此前 MCP 配置只能来自 `KENFUTWORK_MCP_SERVERS` 环境变量，连接在启动时一次性完成，
 * 界面上既不能增删也不能重连。本服务把「连接」变成可增删改的运行态：
 *
 * - 来源两种：`env`（环境变量，只读，UI 标注来源）与 `managed`（库内配置，可增删改）；
 *   同名时库内配置优先（环境变量作为引导/遗留入口）。
 * - 配置变更后**收敛**：启用 → 连接（重连会先断开旧连接并注销其工具）；停用/删除 → 断开。
 * - 连接失败是**运行态**而非配置错误：记 `status=error` 与原因，工具不注册，不阻断进程。
 * - env 值只用于起进程，绝不经 HTTP 下发（只下发键名）。
 */

export type McpServerStatusState = "connected" | "error" | "disabled";

export interface McpServerStatus {
  id: string | null;
  name: string;
  source: "env" | "managed" | "plugin";
  enabled: boolean;
  status: McpServerStatusState;
  kind: "stdio" | "http";
  command: string;
  args: string[];
  /** http 类型的远程端点 URL（stdio 为 null）。 */
  url: string | null;
  envKeys: string[];
  /** http 类型的自定义请求头键名（值不外发）。 */
  headerKeys: string[];
  toolCount: number;
  /** 上次连接失败原因（status=error 时有值）。 */
  error: string | null;
}

export interface McpService {
  /** 仅供已授权本机设置编辑器；普通目录仍使用listStatuses。 */
  readSettingsConfigurations(): Promise<McpSettingsConfiguration[]>;
  computerUseConnections(): Promise<ComputerUseMcpConnection[]>;
  listStatuses(): Promise<McpServerStatus[]>;
  /** 启动期连接：环境变量 + 库内启用项。 */
  connectAll(): Promise<void>;
  create(input: McpServerCreateRaw): Promise<PublicMcpServer>;
  update(id: string, patch: McpServerPatch): Promise<PublicMcpServer | null>;
  setEnabled(id: string, enabled: boolean): Promise<PublicMcpServer | null>;
  remove(id: string): Promise<number>;
  /** 手动重连（配置未变但连接掉线时用）；`idOrName` 允许环境变量条目按名称传入。 */
  reconnect(idOrName: string): Promise<McpServerStatus | null>;
  /**
   * 插件安装、启用、停用、卸载或重装后，按当前插件贡献同步连接与工具：
   * 新增或变更的插件 server 重连，不再贡献或停用的断开；不触碰库内与环境变量条目。
   */
  syncPluginServers(): Promise<void>;
  shutdown(): Promise<void>;
}

export interface McpSettingsConfiguration {
  id: string | null;
  name: string;
  source: "env" | "managed" | "plugin";
  enabled: boolean;
  kind: "stdio" | "http";
  command: string;
  args: string[];
  url: string | null;
  env: Record<string, string>;
  headers: Record<string, string>;
}

interface Connection {
  client: Client;
  disposeTools: () => void;
  toolCount: number;
  source: "env" | "managed" | "plugin";
  call: McpClientLike["callTool"];
}

export type McpConnectionConfiguration = Pick<
  McpSettingsConfiguration,
  "name" | "kind" | "command" | "url" | "args" | "env" | "headers"
>;

/** 插件贡献的 MCP server（只读；启停随插件安装态，不进 mcp_servers 表）。 */
export interface McpPluginServerConfig {
  pluginId: string;
  name: string;
  kind: "stdio" | "http";
  command: string;
  args: string[];
  url: string | null;
  env: Record<string, string>;
  headers: Record<string, string>;
  enabled: boolean;
}

export function createMcpService(options: {
  env: ServerEnv;
  registry: ToolRegistry;
  store: McpServerStore;
  /** 已启用插件声明的 MCP server（文件贡献，只读）。 */
  pluginServers?: () => Promise<McpPluginServerConfig[]>;
  resolveTimeoutMs?: () => Promise<number>;
  pages?: McpAppPages;
  executeTool?: (
    source: McpConnectionConfiguration,
    tool: McpServerToolLike,
    args: Record<string, unknown>,
    context: ToolExecutionContext,
    remoteCall: () => Promise<CallToolResult>,
  ) => Promise<McpToolCallResult>;
  readConfiguredResource?: (
    source: McpConnectionConfiguration,
    request: McpResourceRequest,
    context: ToolExecutionContext,
  ) => Promise<McpResourceResult>;
  onDisconnect?: (name: string) => Promise<void>;
  /**
   * 网络访问裁决（设置 → 权限 → 网络安全）：HTTP 类 MCP 连接同样受域名规则管控。
   *
   * SDK 自己的 transport 不经 `fetchPageSnapshot`，所以必须在 `connect` 之前
   * 单独判一次；返回拒绝即抛错，连接根本不会发起。未装配 permissions 时不传。
   */
  checkUrlPolicy?: (
    url: string,
  ) =>
    | { decision: "allow" }
    | { decision: "deny"; reason?: string }
    | undefined;
  /**
   * OAuth 授权头（远程 MCP 的 OAuth 2.0 底座）：连接 http 类 MCP 时，
   * 若配置里没有显式 `Authorization` 头，就在这里取本地已授权的头。
   * 取不到或刷新失败返回 null → 连接照旧发起（上游 401 会如实上报）。
   */
  authorizationHeaderFor?: (url: string) => Promise<string | null>;
}): McpService {
  /** name → 已连接（含工具注销器）。 */
  const connections = new Map<string, Connection>();
  /** name → 上次失败原因（连接成功时清除）。 */
  const failures = new Map<string, string>();
  const pending = new Map<string, Promise<void>>();
  const initializing = new Set<Client>();
  /** 已经自动重启过一次的条目；再次掉线只报错，避免崩溃循环。 */
  const autoRestartBlocked = new Set<string>();
  /** 插件状态变化同步串行执行，避免连续安装/启停在途连接互相覆盖。 */
  let pluginSyncTail: Promise<void> = Promise.resolve();
  let closed = false;
  const ensureOpen = () => {
    if (closed) throw new Error("MCP服务已关闭，禁止迟到连接或配置变更。");
  };
  const requestOptions = async (signal?: AbortSignal) => {
    const timeout =
      (await options.resolveTimeoutMs?.()) ??
      AGENT_GOVERNANCE_DEFAULTS.executeTimeoutMs;
    return { timeout, maxTotalTimeout: timeout, ...(signal ? { signal } : {}) };
  };

  function envServers() {
    return options.env.mcpServers ?? [];
  }

  async function pluginServers() {
    return (await options.pluginServers?.()) ?? [];
  }

  async function connect(
    name: string,
    spec: {
      kind: "stdio" | "http";
      command: string;
      url: string | null;
      args: string[];
      env: Record<string, string>;
      headers: Record<string, string>;
      source: "env" | "managed" | "plugin";
    },
  ) {
    ensureOpen();
    await disconnect(name);
    const mcpClient = new Client(
      { name: "kenfutwork-server", version: options.env.version },
      options.pages ? { capabilities: mcpAppClientCapabilities } : undefined,
    );
    options.pages?.observeSource(mcpClient);
    const registrations: Array<() => void> = [];
    const disposeRegistrations = () => {
      for (const dispose of registrations.splice(0).reverse()) dispose();
    };
    let closedDuringConnect = false;
    mcpClient.onclose = () => {
      closedDuringConnect = true;
      options.pages?.closeSource(mcpClient);
      const connection = connections.get(name);
      if (connection?.client !== mcpClient) return;
      connections.delete(name);
      connection.disposeTools();
      void options.onDisconnect?.(name).catch((error: unknown) => {
        console.warn(`[mcp] ${name} Task连接停止失败：`, error);
      });
      if (closed) return;
      // 掉线自动重启一次；重启后仍掉线就停下，避免守护进程反复拉起。
      // 走 reconcile 而不是直接 connect：重启前重读配置，用户禁用或改配置以库内为准。
      if (autoRestartBlocked.has(name)) {
        failures.set(name, "MCP连接断开，自动重启未恢复，请在设置里重连。");
        return;
      }
      autoRestartBlocked.add(name);
      failures.delete(name);
      void reconcile({ name, ...spec, enabled: true }).catch(
        (error: unknown) => {
          const message =
            error instanceof Error ? error.message : String(error);
          failures.set(name, message);
          console.warn(`[mcp] ${name} 自动重连失败：`, message);
        },
      );
    };
    initializing.add(mcpClient);
    try {
      if (spec.kind === "http" && spec.url) {
        const url = new URL(spec.url);
        // 网络安全：HTTP 类 MCP 连接同样受域名规则管控。SDK transport 不经
        // fetchPageSnapshot，所以必须在 connect 之前单独判；命中拒绝即抛错，
        // 连接根本不发起（SSE 回退路径也不会走到）。
        const verdict = options.checkUrlPolicy?.(url.toString());
        if (verdict?.decision === "deny") {
          throw new Error(
            verdict.reason ??
              `${url.hostname} 被网络安全规则拒绝，请到「设置 → 权限 → 网络安全」调整。`,
          );
        }
        // 自定义请求头（如 HA 的 Authorization）在 Streamable HTTP 与 SSE 回退两条
        // 路径上都必须带——否则 401 会让整个 http 连接失败。
        // 配置里没有显式 Authorization 时，使用本地 OAuth 授权（不覆盖用户配置）。
        const hasAuthorization = Object.keys(spec.headers).some(
          (key) => key.toLowerCase() === "authorization",
        );
        const oauthHeader =
          !hasAuthorization && options.authorizationHeaderFor
            ? await options.authorizationHeaderFor(spec.url).catch(() => null)
            : null;
        const effectiveHeaders: Record<string, string> = oauthHeader
          ? { ...spec.headers, Authorization: oauthHeader }
          : spec.headers;
        const transportOptions =
          Object.keys(effectiveHeaders).length > 0
            ? { requestInit: { headers: effectiveHeaders } }
            : undefined;
        try {
          await mcpClient.connect(
            new StreamableHTTPClientTransport(
              url,
              transportOptions,
            ) as Parameters<Client["connect"]>[0],
            await requestOptions(),
          );
        } catch (streamableError) {
          ensureOpen();
          try {
            closedDuringConnect = false;
            await mcpClient.connect(
              new SSEClientTransport(url, transportOptions),
              await requestOptions(),
            );
          } catch {
            throw streamableError;
          }
        }
      } else {
        await mcpClient.connect(
          new StdioClientTransport({
            command: spec.command,
            args: spec.args,
            env: spec.env,
          }),
          await requestOptions(),
        );
      }
      const client: McpClientLike = {
        listTools: async () => {
          const result = await mcpClient.listTools(
            undefined,
            await requestOptions(),
          );
          return { tools: result.tools };
        },
        callTool: async (callArgs, signal) =>
          await callMcpTool(
            mcpClient,
            {
              name: callArgs.name,
              ...(callArgs.arguments ? { arguments: callArgs.arguments } : {}),
            },
            await requestOptions(signal),
          ),
      };
      const { tools } = mcpClient.getServerCapabilities()?.tools
        ? await client.listTools()
        : { tools: [] };
      const modelTools = tools.filter(isModelVisibleMcpTool);
      ensureOpen();
      if (closedDuringConnect) throw new Error("MCP握手期间连接已经关闭。");
      const source = structuredClone({ ...spec, name });
      const taskClient: McpClientLike = {
        listTools: client.listTools,
        callTool: async (args, signal, context) => {
          if (!context || !options.executeTool)
            throw new Error("MCP调用缺少Task执行接线，请重启应用。");
          await refreshMcpScope(taskMcpContext(context));
          const metadata = tools.find((tool) => tool.name === args.name);
          if (!metadata || connections.get(name)?.client !== mcpClient)
            throw new Error("MCP工具或连接已改变，请重新发起调用。");
          assertModelVisibleMcpTool(metadata);
          assertMcpContribution(
            options.registry,
            `mcp:instance:mcp__${name}__${metadata.name}`,
            context,
          );
          const result = await options.executeTool(
            source,
            metadata,
            args.arguments ?? {},
            context,
            () => client.callTool(args, signal),
          );
          if (source.kind !== "http" || !options.pages) return result;
          return options.pages.capture({
            source: {
              client: mcpClient,
              current: () => connections.get(name)?.client === mcpClient,
              options: requestOptions,
            },
            tool: metadata,
            serverName: name,
            context,
            args: args.arguments ?? {},
            result,
          });
        },
      };
      registrations.push(
        registerMcpServerTools(
          options.registry,
          name,
          modelTools,
          taskClient,
          mcpConfigurationVersion(source),
        ),
      );
      let resourceCount = 0;
      if (mcpClient.getServerCapabilities()?.resources) {
        const resources = registerMcpResourceTools({
          registry: options.registry,
          sourceId: `instance:${name}`,
          sourceName: name,
          configurationVersion: mcpConfigurationVersion(source),
          async call(request, context) {
            const owner = taskMcpContext(context);
            const current = () => {
              ensureOpen();
              if (connections.get(name)?.client !== mcpClient)
                throw new Error("MCP资源连接已改变，请重新发起读取。");
            };
            try {
              let result: McpResourceResult;
              if (source.kind === "stdio") {
                if (!options.readConfiguredResource)
                  throw new Error("MCP资源缺少Task执行接线，请重启应用。");
                current();
                result = await options.readConfiguredResource(
                  source,
                  request,
                  context,
                );
              } else {
                const requestConfig = await requestOptions(owner.signal);
                await refreshMcpScope(owner);
                current();
                result = await requestMcpResource(
                  mcpClient,
                  request,
                  requestConfig,
                );
              }
              await refreshMcpScope(owner);
              current();
              return result;
            } catch (error) {
              owner.signal?.throwIfAborted();
              throw mcpFailure(
                error,
                { ...source.env, ...source.headers },
                "mcp_resource_failed",
              );
            }
          },
        });
        registrations.push(resources.dispose);
        resourceCount = resources.names.length;
      }
      connections.set(name, {
        client: mcpClient,
        disposeTools: disposeRegistrations,
        toolCount: modelTools.length + resourceCount,
        source: spec.source,
        call: taskClient.callTool,
      });
      failures.delete(name);
      console.log(
        `[mcp] server ${name} connected, ${modelTools.length + resourceCount} tools registered.`,
      );
    } catch (error) {
      disposeRegistrations();
      await mcpClient.close().catch(() => {});
      const message = mcpFailure(error, spec.env, "mcp_connect_failed").message;
      failures.set(name, message);
      console.warn(`[mcp] server ${name} 连接失败，跳过其工具：${message}`);
    } finally {
      initializing.delete(mcpClient);
    }
  }

  async function disconnect(name: string) {
    const connection = connections.get(name);
    if (!connection) {
      await options.onDisconnect?.(name);
      return;
    }
    connections.delete(name);
    options.pages?.closeSource(connection.client);
    try {
      connection.disposeTools();
    } catch (error) {
      console.warn(`[mcp] ${name} 工具注销失败：`, error);
    }
    await Promise.all([
      options.onDisconnect?.(name),
      connection.client
        .close()
        .catch((error: unknown) =>
          console.warn(`[mcp] ${name} 连接关闭失败：`, error),
        ),
    ]);
  }

  async function reconcileByName(name: string) {
    ensureOpen();
    const prior = pending.get(name) ?? Promise.resolve();
    const next = prior
      .catch(() => {})
      .then(async () => {
        ensureOpen();
        const current = (await effectiveServers()).find(
          (candidate) => candidate.name === name,
        );
        if (!current?.enabled) {
          await disconnect(name);
          return;
        }
        await connect(current.name, current);
      });
    const tracked = next.finally(() => {
      if (pending.get(name) === tracked) pending.delete(name);
    });
    pending.set(name, tracked);
    await tracked;
  }

  async function reconcile(server: {
    name: string;
    kind: "stdio" | "http";
    command: string;
    url: string | null;
    args: string[];
    env: Record<string, string>;
    headers: Record<string, string>;
    enabled: boolean;
  }) {
    await reconcileByName(server.name);
  }

  /**
   * 插件安装态变化后的同步：当前插件贡献的 server 重连，之前由插件建立但已不再
   * 贡献的连接断开（工具随 `disconnect` 注销）。库内/环境变量条目的同名优先关系
   * 仍在 `effectiveServers()` 一处裁决。
   */
  async function syncPluginServers(): Promise<void> {
    const run = pluginSyncTail
      .catch(() => {})
      .then(async () => {
        ensureOpen();
        const servers = await effectiveServers();
        const current = new Set(
          servers
            .filter((server) => server.source === "plugin" && server.enabled)
            .map((server) => server.name),
        );
        const connected = new Set(
          [...connections]
            .filter(([, connection]) => connection.source === "plugin")
            .map(([name]) => name),
        );
        // 启动连接或手动重连可能在途：排队一次重评，避免插件停用发生在握手期间时
        // 连接完成后仍把工具留在注册表里。
        const inFlight = new Set(pending.keys());
        for (const name of new Set([...current, ...connected, ...inFlight])) {
          await reconcileByName(name);
        }
      });
    pluginSyncTail = run.then(
      () => undefined,
      () => undefined,
    );
    await run;
  }

  async function toStatus(server: {
    id: string | null;
    name: string;
    source: "env" | "managed" | "plugin";
    enabled: boolean;
    kind: "stdio" | "http";
    command: string;
    url: string | null;
    args: string[];
    envKeys: string[];
    headerKeys: string[];
  }): Promise<McpServerStatus> {
    const connection = connections.get(server.name);
    const failure = failures.get(server.name);
    const status: McpServerStatusState = !server.enabled
      ? "disabled"
      : connection
        ? "connected"
        : "error";
    return {
      ...server,
      status,
      toolCount: connection?.toolCount ?? 0,
      error: server.enabled && !connection ? (failure ?? null) : null,
    };
  }

  /** 合并来源：库内（managed）优先，环境变量次之，启用插件贡献的同名项最后。 */
  async function effectiveServers() {
    const managed = await options.store.list();
    const managedNames = new Set(managed.map((server) => server.name));
    const fromEnv = envServers()
      .filter((server) => !managedNames.has(server.name))
      .map((server) => ({
        id: null,
        name: server.name,
        kind: "stdio" as const,
        command: server.command,
        url: null,
        args: server.args ?? [],
        env: server.env ?? {},
        headers: {},
        enabled: true,
        source: "env" as const,
      }));
    const takenNames = new Set([
      ...managedNames,
      ...fromEnv.map((server) => server.name),
    ]);
    const fromPlugin = (await pluginServers())
      .filter((server) => !takenNames.has(server.name))
      .map((server) => ({
        id: null,
        name: server.name,
        kind: server.kind,
        command: server.command,
        url: server.url,
        args: server.args,
        env: server.env,
        headers: server.headers,
        enabled: server.enabled,
        source: "plugin" as const,
      }));
    return [
      ...managed.map((server) => ({ ...server, source: "managed" as const })),
      ...fromEnv,
      ...fromPlugin,
    ];
  }

  /** 公开形态投影：env 与 headers 的**值**绝不下发，只给键名。 */
  function publicServer(server: StoredMcpServer): PublicMcpServer {
    const { env: _env, headers: _headers, ...rest } = server;
    return {
      ...rest,
      envKeys: Object.keys(server.env),
      headerKeys: Object.keys(server.headers),
    };
  }

  return {
    async readSettingsConfigurations() {
      ensureOpen();
      return (await effectiveServers()).map((server) => ({
        id: server.id,
        name: server.name,
        source: server.source,
        enabled: server.enabled,
        kind: server.kind,
        command: server.command,
        args: [...server.args],
        url: server.url,
        env: { ...server.env },
        headers: { ...server.headers },
      }));
    },
    async computerUseConnections() {
      const statuses = await this.listStatuses();
      return [...connections].flatMap(([name, connection]) => {
        const capability = connection.client.getServerCapabilities()
          ?.experimental?.["kenfutwork.computer-use"] as
          | { version?: number }
          | undefined;
        if (capability?.version !== 1) return [];
        const status = statuses.find((row) => row.name === name);
        return [
          {
            id: status?.id ?? `env:${name}`,
            name,
            call: async (
              tool: string,
              args: Record<string, unknown>,
              context: ToolExecutionContext,
            ) => {
              ensureOpen();
              context.signal?.throwIfAborted();
              if (connections.get(name) !== connection)
                throw new Error("所选桌面MCP连接已断开或被替换，请重新选择");
              return connection.call(
                { name: tool, arguments: args },
                context.signal,
                context,
              );
            },
          },
        ];
      });
    },
    async listStatuses() {
      const servers = await effectiveServers();
      return Promise.all(
        servers.map((server) =>
          toStatus({
            id: server.id,
            name: server.name,
            source: server.source,
            enabled: server.enabled,
            kind: server.kind,
            command: server.command,
            url: server.url,
            args: server.args,
            envKeys: Object.keys(server.env),
            headerKeys: Object.keys(server.headers),
          }),
        ),
      );
    },

    async connectAll() {
      /**
       * 启动期连接**绝不允许**把进程带走：这里读库（表缺失/数据库不可用都会抛）
       * 与起子进程（命令不存在、握手失败）都可能失败，而调用方是 fire-and-forget
       * （`void service.connectAll()`）——未捕获的拒绝会变成 unhandled rejection
       * 直接终止进程（实测踩中：迁移尚未落地时服务反复崩溃、所有端点不可用）。
       */
      try {
        const servers = await effectiveServers();
        for (const server of servers) {
          try {
            autoRestartBlocked.delete(server.name);
            await reconcile(server);
          } catch (error) {
            const message =
              error instanceof Error ? error.message : String(error);
            failures.set(server.name, message);
            console.warn(
              `[mcp] server ${server.name} 启动连接失败（不影响进程）：${message}`,
            );
          }
        }
      } catch (error) {
        console.warn(
          "[mcp] 启动连接跳过（配置读取失败，可在界面重连）：",
          error instanceof Error ? error.message : String(error),
        );
      }
    },

    async create(rawInput) {
      ensureOpen();
      const kind = rawInput.kind ?? "stdio";
      const input = {
        ...rawInput,
        kind,
        command: kind === "http" ? "" : (rawInput.command ?? ""),
        url: kind === "http" ? (rawInput.url ?? null) : null,
        headers: kind === "http" ? (rawInput.headers ?? {}) : {},
      };
      const created = await options.store.create(input);
      autoRestartBlocked.delete(created.name);
      await reconcile(created);
      // 回读公开形态（env 与 headers 的值都不下发）
      return publicServer(created);
    },

    async update(id, patch) {
      ensureOpen();
      const updated = await options.store.update(id, patch);
      if (!updated) {
        return null;
      }
      autoRestartBlocked.delete(updated.name);
      await reconcile(updated);
      return publicServer(updated);
    },

    async setEnabled(id, enabled) {
      ensureOpen();
      const updated = await options.store.setEnabled(id, enabled);
      if (!updated) {
        return null;
      }
      autoRestartBlocked.delete(updated.name);
      await reconcile(updated);
      return publicServer(updated);
    },

    async remove(id) {
      ensureOpen();
      const stored = (await options.store.list()).find(
        (server) => server.id === id,
      );
      const removed = await options.store.remove(id);
      if (stored) {
        autoRestartBlocked.delete(stored.name);
        await reconcile({ ...stored, enabled: false });
      }
      return removed;
    },

    async reconnect(idOrName) {
      ensureOpen();
      // 库内条目按 id 定位；env / plugin 条目没有 id（只读），允许按名称重连
      const statuses = await this.listStatuses();
      const target =
        statuses.find((status) => status.id === idOrName) ??
        statuses.find(
          (status) =>
            (status.source === "env" || status.source === "plugin") &&
            status.name === idOrName,
        );
      if (!target) {
        return null;
      }
      const managed = (await options.store.list()).find(
        (server) => server.id === target.id,
      );
      const envFallback = envServers().find(
        (server) => server.name === target.name,
      );
      const pluginFallback = (await pluginServers()).find(
        (server) => server.name === target.name,
      );
      const config =
        managed ??
        (envFallback
          ? {
              name: envFallback.name,
              kind: "stdio" as const,
              command: envFallback.command,
              url: null,
              args: envFallback.args ?? [],
              env: envFallback.env ?? {},
              headers: {},
              enabled: true,
            }
          : null) ??
        (pluginFallback
          ? {
              name: pluginFallback.name,
              kind: pluginFallback.kind,
              command: pluginFallback.command,
              url: pluginFallback.url,
              args: pluginFallback.args,
              env: pluginFallback.env,
              headers: pluginFallback.headers,
              enabled: pluginFallback.enabled,
            }
          : null);
      if (!config) {
        return null;
      }
      autoRestartBlocked.delete(target.name);
      await reconcile(config);
      const refreshed = (await this.listStatuses()).find(
        (status) =>
          status.id === target.id &&
          (target.id !== null || status.name === target.name),
      );
      return refreshed ?? null;
    },

    async syncPluginServers() {
      await syncPluginServers();
    },

    async shutdown() {
      closed = true;
      await Promise.allSettled(
        [...initializing].map((client) => client.close()),
      );
      await Promise.allSettled([...pending.values()]);
      for (const name of [...connections.keys()]) {
        await disconnect(name);
      }
    },
  };
}
