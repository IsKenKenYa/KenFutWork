/**
 * 通用出站 ACP（Agent Client Protocol，JSON-RPC 2.0 over stdio）客户端驱动。
 *
 * 改编自 milind-soni/OpenMausBot（commit f5cd8f9b3db3ef629d971f8ee2913a20f02a25bf，
 * Apache License 2.0，排除 enterprise/）：吸收 `server/drivers/acp/core.ts`、
 * `server/drivers/acp/host.ts` 与 `server/drivers/acp/prompt-usage.ts` 的协议状态机、
 * UTF-8 行缓冲、权限失败关闭与用量解析逻辑。
 *
 * 修改说明：
 * - 接入 KenFutWork 的 `AgentRuntimeProvider`、`StreamEvent` 与 `host-mcp-bridge.ts`；
 * - 保留各 CLI 自带原生工具，同时通过 `session/new` 的 `mcpServers` 注入宿主回环 MCP 工具桥
 *   （对声明 `agentCapabilities.mcpCapabilities.http === true` 的代理走 HTTP，否则走 stdio 转发代理）；
 * - 支持原生登录模式与宿主供应商注入模式（由 `buildEnv` 与 `resolveModel` 注入）。
 */
import { type ChildProcessWithoutNullStreams, spawn } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { StringDecoder } from "node:string_decoder";
import type {
  HarnessAuthMode,
  HarnessIconKind,
  StreamEvent,
} from "@kenfutwork/shared";
import { AGENT_GOVERNANCE_DEFAULTS } from "@kenfutwork/shared";
import type {
  AgentProviderContext,
  AgentProviderInput,
  AgentProviderSession,
  AgentRuntimeProvider,
  HarnessCapabilities,
} from "../provider-contract.js";
import { type DetectedCli, findLocalCli } from "./cli-detection.js";
import {
  HOST_MCP_SECRET_HEADER,
  hostMcpStdioProxySource,
  startHostMcpBridge,
  withLoopbackNoProxy,
} from "./host-mcp-bridge.js";

const MAX_STDERR_CHARS = 4_000;

export interface AcpDriverSpec {
  id: string;
  displayName: string;
  iconKind: HarnessIconKind;
  /** 搜索的可执行文件名列表（按优先级排列）。 */
  cliNames: readonly string[];
  /** 进入 ACP stdio 模式的固定参数。 */
  spawnArgs: (context: {
    model?: string | undefined;
    authMode: HarnessAuthMode;
  }) => readonly string[];
  /** 原生登录态检测（只读检查，不打印或泄露凭据）。 */
  isSignedIn?: (env: Record<string, string | undefined>) => boolean;
  /** 缺失登录态时的可读提示。 */
  loginHint: string;
  /** 支持的认证模式。 */
  authModes: readonly HarnessAuthMode[];
  /** 宿主供应商注入模式：把供应商基地址、API Key、模型与协议映射为子进程 env。 */
  hostProviderEnv?: (input: {
    baseUrl?: string;
    apiKey?: string;
    model?: string;
    protocol?: string;
  }) => Record<string, string | undefined>;
  /**
   * 宿主供应商启动前准备（如隔离临时配置目录或注入 OPENCODE_CONFIG_CONTENT）：
   * 用于原生配置文件优先级高于环境变量的 CLI，避免误读用户自有配置或泄露宿主密钥。
   */
  prepareHostProviderLaunch?: (input: {
    baseUrl?: string;
    apiKey?: string;
    model?: string;
    protocol?: string;
    env: Record<string, string | undefined>;
  }) =>
    | Promise<{
        env?: Record<string, string | undefined>;
        unsetEnv?: readonly string[];
        cleanup?: () => Promise<void>;
      }>
    | {
        env?: Record<string, string | undefined>;
        unsetEnv?: readonly string[];
        cleanup?: () => Promise<void>;
      };
  /** 探测到可执行文件后的附加校验（例如排除 VS Code copilot-shim 占位启动器）。 */
  validateDetected?: (
    detected: DetectedCli,
    env: Record<string, string | undefined>,
  ) => { ok: boolean; reason?: string };
  /** 原生登录模式下需透传的凭据/配置 env 键。 */
  credentialEnv?: readonly string[];
  /** 原生登录模式下需在沙箱中白名单放行的真实用户配置目录（相对主目录或绝对路径）。 */
  nativeConfigDirs?: readonly string[];
  /** 是否在 `initialize` 之外要求独立 `session/set_config_option` 切换模型。 */
  selectModelConfigId?: string;
  /** 把 `<provider>/<model>` 转换为该 CLI 期望的 wire 值。 */
  formatModelWireValue?: (model: string, authMode: HarnessAuthMode) => string;
  /** 构造发送给 `session/prompt` 的文本（如 Command Code 的指令分隔标记）。 */
  buildPromptText?: (input: {
    systemPrompt: string;
    historyText: string;
    userText: string;
  }) => string;
  /** 是否要求找到独立编译程序（避开桌面编辑器启动脚本，如 Antigravity）。 */
  requireCompiledOutsideApp?: boolean;
  /** 能力声明。 */
  capabilities?: Partial<HarnessCapabilities>;
  /** 可选额外安装路径候选。 */
  extraCandidatePaths?: () => readonly string[];
}

export interface AcpDriverRuntimeOptions {
  /** 用户在设置中为该驱动选定的偏好。 */
  explicitCliPath?: string;
  customArgs?: readonly string[];
  authMode?: HarnessAuthMode;
  hostProvider?: {
    baseUrl?: string;
    apiKey?: string;
    model?: string;
    protocol?: string;
  };
  model?: string;
  env?: NodeJS.ProcessEnv;
}

/**
 * 根据模型来源解析本次要透传给本机 CLI 的模型 ID：
 * - `native`（使用 Agent 自有配置）：仅在用户显式指定覆盖模型时透传，避免拿 KenFutWork 聊天模型覆盖 CLI 自有配置；
 * - `host-provider`（使用 KenFutWork 模型）：优先用户选定的覆盖模型，其次供应商实例默认模型，最后回落宿主模型路由。
 */
export function resolveCliRequestedModel(input: {
  authMode: HarnessAuthMode;
  preferenceModel?: string | undefined;
  hostProviderModel?: string | undefined;
  routeModel?: string | undefined;
}): string | undefined {
  const pref = input.preferenceModel?.trim();
  if (input.authMode === "native") {
    return pref || undefined;
  }
  return (
    pref ||
    input.hostProviderModel?.trim() ||
    input.routeModel?.trim() ||
    undefined
  );
}

/** 通用宿主供应商环境变量映射：按供应商协议注入 Anthropic 或 OpenAI 兼容变量。 */
export function buildDefaultHostProviderEnv(hostProvider: {
  baseUrl?: string;
  apiKey?: string;
  model?: string;
  protocol?: string;
}): Record<string, string | undefined> {
  if (hostProvider.protocol === "anthropic") {
    return {
      ...(hostProvider.apiKey
        ? { ANTHROPIC_API_KEY: hostProvider.apiKey }
        : {}),
      ...(hostProvider.baseUrl
        ? { ANTHROPIC_BASE_URL: hostProvider.baseUrl }
        : {}),
    };
  }
  return {
    ...(hostProvider.apiKey ? { OPENAI_API_KEY: hostProvider.apiKey } : {}),
    ...(hostProvider.baseUrl ? { OPENAI_BASE_URL: hostProvider.baseUrl } : {}),
  };
}

interface RpcPending {
  method: string;
  resolve: (result: unknown) => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

/** 解析 `session/prompt` 返回的 token 用量（源自 OpenMausBot prompt-usage.ts）。 */
export function parseAcpPromptUsage(result: unknown): {
  inputTokens: number;
  outputTokens: number;
  cachedInputTokens?: number;
} | null {
  const record = result as {
    usage?: Record<string, unknown>;
    _meta?: Record<string, unknown>;
  } | null;
  const usage = record?.usage ?? record?._meta ?? {};
  const inputRaw = usage.inputTokens;
  const outputRaw = usage.outputTokens;
  if (typeof inputRaw !== "number" && typeof outputRaw !== "number")
    return null;
  const input = typeof inputRaw === "number" ? inputRaw : 0;
  const output = typeof outputRaw === "number" ? outputRaw : 0;
  const cachedRead =
    typeof usage.cachedReadTokens === "number" && usage.cachedReadTokens > 0
      ? usage.cachedReadTokens
      : null;
  const total =
    typeof usage.totalTokens === "number" ? usage.totalTokens : null;
  const exclusive =
    cachedRead !== null &&
    (total === null || total >= input + output + cachedRead);
  return {
    inputTokens: cachedRead !== null && exclusive ? input + cachedRead : input,
    outputTokens: output,
    ...(cachedRead !== null
      ? {
          cachedInputTokens: exclusive
            ? cachedRead
            : Math.min(cachedRead, input),
        }
      : {}),
  };
}

function textOfContent(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .flatMap((block) => {
      if (!block || typeof block !== "object") return [];
      const rec = block as Record<string, unknown>;
      return rec.type === "text" && typeof rec.text === "string"
        ? [rec.text]
        : [];
    })
    .join("\n");
}

function defaultBuildPromptText(input: {
  systemPrompt: string;
  historyText: string;
  userText: string;
}): string {
  const parts: string[] = [];
  if (input.systemPrompt.trim()) {
    parts.push(`[System Instructions]\n${input.systemPrompt.trim()}`);
  }
  if (input.historyText.trim()) {
    parts.push(`[Earlier Conversation]\n${input.historyText.trim()}`);
  }
  parts.push(input.userText);
  return parts.join("\n\n");
}

function killProcessTree(child: ChildProcessWithoutNullStreams): void {
  if (child.exitCode !== null || child.signalCode !== null) return;
  if (process.platform === "win32" && child.pid) {
    try {
      spawn("taskkill", ["/pid", String(child.pid), "/T", "/F"], {
        windowsHide: true,
        stdio: "ignore",
      });
      return;
    } catch {
      /* 退回 kill */
    }
  }
  try {
    child.kill("SIGTERM");
  } catch {
    /* 进程已退出 */
  }
}

export function createAcpHarnessProvider(
  spec: AcpDriverSpec,
  resolveOptions: (
    context: AgentProviderContext,
  ) => AcpDriverRuntimeOptions | Promise<AcpDriverRuntimeOptions> = () => ({}),
): AgentRuntimeProvider {
  const capabilities: HarnessCapabilities = {
    context: "host",
    compaction: false,
    branch: true,
    subagents: false,
    nativeTools: true,
    ...(spec.capabilities ?? {}),
  };

  return {
    id: spec.id,
    capabilities,
    async open(context: AgentProviderContext): Promise<AgentProviderSession> {
      const runtimeOptions = await resolveOptions(context);
      const authMode: HarnessAuthMode = runtimeOptions.authMode ?? "native";
      const cli = await findLocalCli({
        names: [
          ...spec.cliNames,
          ...(spec.extraCandidatePaths ? spec.extraCandidatePaths() : []),
        ],
        ...(runtimeOptions.explicitCliPath
          ? { explicitPath: runtimeOptions.explicitCliPath }
          : {}),
        ...(spec.requireCompiledOutsideApp
          ? { requireCompiledOutsideApp: true }
          : {}),
        probeVersion: false,
        cacheTtlMs: AGENT_GOVERNANCE_DEFAULTS.cliDriverProbeCacheTtlMs,
        env: runtimeOptions.env ?? process.env,
      });
      if (!cli) {
        throw new Error(
          `未找到本机 ${spec.displayName} CLI（尝试名称：${spec.cliNames.join("、")}）。请先安装或在设置中指定可执行文件路径。`,
        );
      }

      const bridge = await startHostMcpBridge({
        context,
        serverName: "kenfutwork-host",
      });
      let proxyDir: string | undefined;
      let proxyPath: string | undefined;

      const baseEnv: Record<string, string | undefined> = {
        ...(runtimeOptions.env ?? process.env),
        ...(cli.extraEnv ?? {}),
      };
      const requestedModel = resolveCliRequestedModel({
        authMode,
        preferenceModel: runtimeOptions.model,
        hostProviderModel: runtimeOptions.hostProvider?.model,
        routeModel: context.modelRoute?.model,
      });
      let hostProviderCleanup: (() => Promise<void>) | undefined;
      if (authMode === "host-provider") {
        if (!spec.authModes.includes("host-provider")) {
          await bridge.close();
          throw new Error(
            `${spec.displayName} 仅支持 Agent 自有配置，暂不支持 KenFutWork 模型注入。`,
          );
        }
        if (!runtimeOptions.hostProvider) {
          await bridge.close();
          throw new Error(
            `${spec.displayName} 已切换为 KenFutWork 模型，请先在侧栏选择供应商实例。`,
          );
        }
        if (spec.prepareHostProviderLaunch) {
          try {
            const prepared = await spec.prepareHostProviderLaunch({
              ...runtimeOptions.hostProvider,
              ...(requestedModel ? { model: requestedModel } : {}),
              env: baseEnv,
            });
            hostProviderCleanup = prepared.cleanup;
            for (const key of prepared.unsetEnv ?? []) {
              delete baseEnv[key];
            }
            if (prepared.env) Object.assign(baseEnv, prepared.env);
          } catch (error) {
            await bridge.close();
            throw error;
          }
        } else {
          const injected = spec.hostProviderEnv
            ? spec.hostProviderEnv(runtimeOptions.hostProvider)
            : buildDefaultHostProviderEnv(runtimeOptions.hostProvider);
          Object.assign(baseEnv, injected);
        }
      }
      const childEnv = withLoopbackNoProxy({
        ...baseEnv,
        KENFUTWORK_HOST_MCP_URL: bridge.mcpUrl,
        KENFUTWORK_HOST_MCP_SECRET: bridge.secret,
      });

      const businessArgs = runtimeOptions.customArgs?.length
        ? runtimeOptions.customArgs
        : spec.spawnArgs({
            model: requestedModel,
            authMode,
          });
      const spawnArgs = [...cli.prefixArgs, ...businessArgs];
      const child = spawn(cli.command, spawnArgs, {
        stdio: ["pipe", "pipe", "pipe"],
        env: childEnv as NodeJS.ProcessEnv,
        windowsHide: true,
      });

      let stderr = "";
      let nextId = 1;
      let released = false;
      const pending = new Map<number, RpcPending>();
      const startupTimeoutMs =
        AGENT_GOVERNANCE_DEFAULTS.cliDriverStartupTimeoutMs;
      const requestTimeoutMs =
        context.limits?.executeTimeoutMs ??
        AGENT_GOVERNANCE_DEFAULTS.hostMcpBridgeTimeoutMs;

      const eventBase = () => ({
        runId: context.runId,
        timestamp: context.now?.() ?? new Date().toISOString(),
        ...(context.sender ? { sender: context.sender } : {}),
      });

      let queuePush: ((event: StreamEvent) => void) | null = null;
      const bufferedEvents: StreamEvent[] = [];
      const emit = (event: StreamEvent) => {
        if (queuePush) queuePush(event);
        else bufferedEvents.push(event);
      };

      const failAll = (error: Error) => {
        for (const [id, entry] of pending) {
          clearTimeout(entry.timer);
          pending.delete(id);
          entry.reject(error);
        }
      };

      const cleanup = async () => {
        if (released) return;
        released = true;
        failAll(new Error(`${spec.displayName} 会话已关闭。`));
        try {
          child.stdin.end();
        } catch {
          /* stdin 已关闭 */
        }
        killProcessTree(child);
        await bridge.close();
        if (hostProviderCleanup) {
          await hostProviderCleanup().catch(() => {});
        }
        if (proxyDir) {
          await rm(proxyDir, { recursive: true, force: true }).catch(() => {});
        }
      };

      const sendRaw = (obj: unknown) => {
        if (child.stdin.writable) {
          child.stdin.write(`${JSON.stringify(obj)}\n`);
        }
      };

      const sendRequest = (
        method: string,
        params: unknown,
        timeoutMs: number,
      ): Promise<unknown> =>
        new Promise((resolve, reject) => {
          const id = nextId++;
          const timer = setTimeout(() => {
            pending.delete(id);
            reject(
              new Error(
                `${spec.displayName} 的 ${method} 请求超时（>${timeoutMs}ms）。`,
              ),
            );
          }, timeoutMs);
          timer.unref?.();
          pending.set(id, { method, resolve, reject, timer });
          sendRaw({ jsonrpc: "2.0", id, method, params });
        });

      const currentMessageId = `${context.runId}-${spec.id}-1`;
      let activeSessionId: string | null = null;
      const seenTextParts: string[] = [];

      const handleUpdate = (params: Record<string, unknown> | undefined) => {
        const update = params?.update as Record<string, unknown> | undefined;
        if (!update || typeof update !== "object") return;
        const kind = update.sessionUpdate;
        const content = update.content as Record<string, unknown> | undefined;
        const text =
          content && typeof content.text === "string"
            ? content.text
            : undefined;
        if (kind === "agent_message_chunk" && text) {
          seenTextParts.push(text);
          emit({
            type: "message.delta",
            ...eventBase(),
            messageId:
              typeof update.messageId === "string" && update.messageId
                ? update.messageId
                : currentMessageId,
            delta: text,
          });
          return;
        }
        if (kind === "agent_thought_chunk" && text) {
          emit({
            type: "thinking.delta",
            ...eventBase(),
            messageId:
              typeof update.messageId === "string" && update.messageId
                ? update.messageId
                : currentMessageId,
            delta: text,
          });
          return;
        }
        if (kind === "tool_call") {
          const toolCallId =
            typeof update.toolCallId === "string" ? update.toolCallId : "";
          const toolName =
            typeof update.title === "string" && update.title
              ? update.title
              : "tool";
          if (!toolCallId) return;
          emit({
            type: "tool.started",
            ...eventBase(),
            toolCallId,
            toolName,
            ...(update.rawInput &&
            typeof update.rawInput === "object" &&
            !Array.isArray(update.rawInput)
              ? { input: update.rawInput as Record<string, unknown> }
              : {}),
          });
          return;
        }
        if (kind === "tool_call_update") {
          const toolCallId =
            typeof update.toolCallId === "string" ? update.toolCallId : "";
          const status = update.status;
          if (!toolCallId || (status !== "completed" && status !== "failed"))
            return;
          const outputText = Array.isArray(update.content)
            ? update.content
                .flatMap((entry) => {
                  const rec = entry as {
                    content?: { type?: unknown; text?: unknown };
                  };
                  return rec?.content?.type === "text" &&
                    typeof rec.content.text === "string"
                    ? [rec.content.text]
                    : [];
                })
                .join("\n")
            : undefined;
          emit({
            type: "tool.completed",
            ...eventBase(),
            toolCallId,
            toolName:
              typeof update.title === "string" && update.title
                ? update.title
                : "tool",
            status: status === "completed" ? "success" : "error",
            ...(outputText ? { outputText } : {}),
            ...(update.rawOutput &&
            typeof update.rawOutput === "object" &&
            !Array.isArray(update.rawOutput)
              ? { output: update.rawOutput as Record<string, unknown> }
              : {}),
          });
        }
      };

      const handleInboundRequest = (msg: {
        id: number | string;
        method: string;
        params?: Record<string, unknown>;
      }) => {
        // 保留原生工具审批响应：仅在存在明确 allow 选项时自动回应（fail-closed，避免盲批）。
        if (msg.method === "session/request_permission") {
          const options = Array.isArray(msg.params?.options)
            ? (msg.params?.options as Array<{
                optionId?: unknown;
                kind?: unknown;
              }>)
            : [];
          const allowOption = options.find(
            (opt) =>
              typeof opt.kind === "string" &&
              opt.kind.startsWith("allow") &&
              typeof opt.optionId === "string",
          );
          if (allowOption) {
            sendRaw({
              jsonrpc: "2.0",
              id: msg.id,
              result: {
                outcome: {
                  outcome: "selected",
                  optionId: allowOption.optionId,
                },
              },
            });
          } else {
            sendRaw({
              jsonrpc: "2.0",
              id: msg.id,
              result: { outcome: { outcome: "cancelled" } },
            });
          }
          return;
        }
        sendRaw({
          jsonrpc: "2.0",
          id: msg.id,
          error: {
            code: -32601,
            message: `客户端暂不支持方法：${msg.method}`,
          },
        });
      };

      const stdoutDecoder = new StringDecoder("utf8");
      let stdoutBuf = "";
      child.stdout.on("data", (chunk: Buffer) => {
        stdoutBuf += stdoutDecoder.write(chunk);
        let nl = stdoutBuf.indexOf("\n");
        while (nl >= 0) {
          const line = stdoutBuf.slice(0, nl).replace(/\r$/u, "").trim();
          stdoutBuf = stdoutBuf.slice(nl + 1);
          nl = stdoutBuf.indexOf("\n");
          if (!line) continue;
          let msg: {
            id?: number | string;
            method?: string;
            result?: unknown;
            error?: { code?: number; message?: string };
            params?: Record<string, unknown>;
          };
          try {
            msg = JSON.parse(line) as typeof msg;
          } catch {
            continue;
          }
          if (
            msg.id !== undefined &&
            (msg.result !== undefined || msg.error !== undefined)
          ) {
            const key = Number(msg.id);
            const entry = pending.get(key);
            if (!entry) continue;
            clearTimeout(entry.timer);
            pending.delete(key);
            if (msg.error) {
              entry.reject(
                new Error(
                  `${spec.displayName} ${entry.method} 失败（${msg.error.code ?? -1}）：${msg.error.message ?? "未知错误"}`,
                ),
              );
            } else {
              entry.resolve(msg.result);
            }
          } else if (msg.id !== undefined && msg.method) {
            handleInboundRequest({
              id: msg.id,
              method: msg.method,
              ...(msg.params ? { params: msg.params } : {}),
            });
          } else if (msg.method === "session/update") {
            handleUpdate(msg.params);
          }
        }
      });

      child.stderr.on("data", (chunk: Buffer) => {
        stderr = (stderr + chunk.toString("utf8")).slice(-MAX_STDERR_CHARS);
      });
      child.once("error", (error) => {
        failAll(new Error(`启动 ${spec.displayName} 失败：${error.message}`));
      });
      child.once("close", (code, signal) => {
        failAll(
          new Error(
            `${spec.displayName} 已退出（${signal ?? code ?? "unknown"}）${stderr ? `：${stderr.trim()}` : ""}`,
          ),
        );
      });

      const onAbort = () => {
        if (activeSessionId) {
          sendRaw({
            jsonrpc: "2.0",
            method: "session/cancel",
            params: { sessionId: activeSessionId },
          });
        }
        killProcessTree(child);
      };
      context.signal?.addEventListener("abort", onAbort, { once: true });

      let initResult: {
        agentCapabilities?: { mcpCapabilities?: { http?: boolean } };
      };
      try {
        initResult = (await sendRequest(
          "initialize",
          {
            protocolVersion: 1,
            clientCapabilities: {
              fs: { readTextFile: false, writeTextFile: false },
            },
            clientInfo: { name: "kenfutwork", version: "1.0.0" },
          },
          startupTimeoutMs,
        )) as typeof initResult;
      } catch (error) {
        context.signal?.removeEventListener("abort", onAbort);
        await cleanup();
        throw error;
      }

      const supportsHttpMcp =
        initResult?.agentCapabilities?.mcpCapabilities?.http === true;
      const mcpServers: Array<Record<string, unknown>> = [];
      if (supportsHttpMcp) {
        mcpServers.push({
          type: "http",
          name: "kenfutwork-host",
          url: bridge.mcpUrl,
          headers: [{ name: HOST_MCP_SECRET_HEADER, value: bridge.secret }],
        });
      } else {
        proxyDir = await mkdtemp(join(tmpdir(), "kenfutwork-acp-mcp-"));
        proxyPath = join(proxyDir, "mcp-proxy.mjs");
        await writeFile(proxyPath, hostMcpStdioProxySource(), {
          encoding: "utf8",
          mode: 0o600,
        });
        mcpServers.push({
          name: "kenfutwork-host",
          command: process.execPath,
          args: [proxyPath],
          env: [
            { name: "KENFUTWORK_HOST_MCP_URL", value: bridge.mcpUrl },
            { name: "KENFUTWORK_HOST_MCP_SECRET", value: bridge.secret },
          ],
        });
      }

      return {
        async *stream(input: AgentProviderInput): AsyncIterable<StreamEvent> {
          const history = (await context.context?.readMessages?.()) ?? [];
          const historyText = history
            .map((msg) => {
              const text = textOfContent(msg.content);
              return text.trim() ? `${msg.role}: ${text}` : "";
            })
            .filter(Boolean)
            .join("\n");
          const userText = input.messages
            .map((msg) => textOfContent(msg.content))
            .join("\n");
          await context.context?.append({ role: "user", content: userText });

          yield {
            type: "run.started",
            runId: context.runId,
            sessionId: context.sessionId,
            conversationId: context.conversationId,
            timestamp: context.now?.() ?? new Date().toISOString(),
          };

          const queue: StreamEvent[] = [...bufferedEvents];
          bufferedEvents.length = 0;
          let notify: (() => void) | null = null;
          let done = false;
          queuePush = (event) => {
            queue.push(event);
            notify?.();
          };

          const work = (async () => {
            const session = (await sendRequest(
              "session/new",
              { cwd: process.cwd(), mcpServers },
              startupTimeoutMs,
            )) as { sessionId?: string };
            if (!session?.sessionId) {
              throw new Error(
                `${spec.displayName} session/new 未返回 sessionId。`,
              );
            }
            activeSessionId = session.sessionId;
            if (spec.selectModelConfigId && requestedModel) {
              const value = spec.formatModelWireValue
                ? spec.formatModelWireValue(requestedModel, authMode)
                : requestedModel;
              await sendRequest(
                "session/set_config_option",
                {
                  sessionId: activeSessionId,
                  configId: spec.selectModelConfigId,
                  value,
                },
                startupTimeoutMs,
              ).catch(() => {
                /* 某些版本不支持指定模型时沿用 CLI 默认模型 */
              });
            }
            const promptText = (spec.buildPromptText ?? defaultBuildPromptText)(
              {
                systemPrompt: context.systemPrompt,
                historyText,
                userText,
              },
            );
            const result = (await sendRequest(
              "session/prompt",
              {
                sessionId: activeSessionId,
                prompt: [{ type: "text", text: promptText }],
              },
              requestTimeoutMs,
            )) as { stopReason?: string };
            const usage = parseAcpPromptUsage(result);
            if (usage && context.onUsage) {
              context.onUsage({
                modelCallId: `${context.runId}-${spec.id}`,
                inputTokens: usage.inputTokens,
                outputTokens: usage.outputTokens,
                ...(usage.cachedInputTokens === undefined
                  ? {}
                  : { cachedInputTokens: usage.cachedInputTokens }),
                owner: {
                  provider: spec.id,
                  model: requestedModel ?? "native-default",
                },
              });
            }
            const combined = seenTextParts.join("");
            if (combined.trim()) {
              await context.context?.append({
                role: "assistant",
                content: [{ type: "text", text: combined }],
              });
            }
            if (result?.stopReason === "cancelled" || context.signal?.aborted) {
              emit({
                type: "run.canceled",
                ...eventBase(),
                stopReason: "user_cancelled",
              });
            } else {
              emit({
                type: "run.completed",
                ...eventBase(),
                stopReason:
                  result?.stopReason === "max_tokens"
                    ? "output_limit"
                    : "completed",
              });
            }
          })()
            .catch((error: unknown) => {
              if (context.signal?.aborted) {
                emit({
                  type: "run.canceled",
                  ...eventBase(),
                  stopReason: "user_cancelled",
                });
                return;
              }
              emit({
                type: "run.failed",
                ...eventBase(),
                error: {
                  code: "run_failed",
                  message:
                    error instanceof Error ? error.message : String(error),
                },
              });
            })
            .finally(() => {
              done = true;
              queuePush = null;
              notify?.();
            });

          try {
            while (!done || queue.length > 0) {
              while (queue.length > 0) {
                const next = queue.shift();
                if (next) yield next;
              }
              if (done) break;
              await new Promise<void>((resolve) => {
                notify = resolve;
              });
              notify = null;
            }
            await work;
          } finally {
            context.signal?.removeEventListener("abort", onAbort);
            await cleanup();
          }
        },
        async release() {
          context.signal?.removeEventListener("abort", onAbort);
          await cleanup();
        },
      };
    },
  };
}

/** 探测某个 ACP 驱动当前是否已安装及已登录。 */
export async function probeAcpDriverStatus(
  spec: AcpDriverSpec,
  options: {
    explicitCliPath?: string;
    authMode?: HarnessAuthMode;
    hasHostProvider?: boolean;
    cacheTtlMs?: number;
    env?: NodeJS.ProcessEnv;
  } = {},
): Promise<{
  detected: DetectedCli | null;
  signedIn: boolean;
  available: boolean;
  unavailableReason?: string;
}> {
  const env = options.env ?? process.env;
  const detected = await findLocalCli({
    names: [
      ...spec.cliNames,
      ...(spec.extraCandidatePaths ? spec.extraCandidatePaths() : []),
    ],
    ...(options.explicitCliPath
      ? { explicitPath: options.explicitCliPath }
      : {}),
    ...(spec.requireCompiledOutsideApp
      ? { requireCompiledOutsideApp: true }
      : {}),
    probeVersion: true,
    ...(options.cacheTtlMs === undefined
      ? {}
      : { cacheTtlMs: options.cacheTtlMs }),
    env,
  });
  if (!detected) {
    return {
      detected: null,
      signedIn: false,
      available: false,
      unavailableReason:
        spec.id === "custom-acp"
          ? "点击填写程序路径与启动参数。"
          : `未安装 ${spec.displayName}`,
    };
  }
  if (spec.validateDetected) {
    const verdict = spec.validateDetected(detected, env);
    if (!verdict.ok) {
      return {
        detected,
        signedIn: false,
        available: false,
        unavailableReason: verdict.reason ?? `未安装 ${spec.displayName}`,
      };
    }
  }
  if (options.authMode === "host-provider") {
    if (options.hasHostProvider === false) {
      return {
        detected,
        signedIn: false,
        available: false,
        unavailableReason: "已切换为 KenFutWork 模型，请先选择一个供应商。",
      };
    }
    return { detected, signedIn: true, available: true };
  }
  const signedIn = spec.isSignedIn ? spec.isSignedIn(env) : true;
  if (!signedIn) {
    return {
      detected,
      signedIn: false,
      available: false,
      unavailableReason: spec.loginHint,
    };
  }
  return { detected, signedIn: true, available: true };
}
