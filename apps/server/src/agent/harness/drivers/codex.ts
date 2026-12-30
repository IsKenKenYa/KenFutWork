/**
 * OpenAI Codex CLI 驱动（`codex app-server` NDJSON JSON-RPC over stdio）。
 *
 * 改编自 milind-soni/OpenMausBot（commit f5cd8f9b3db3ef629d971f8ee2913a20f02a25bf，
 * Apache License 2.0，排除 enterprise/）：吸收 `server/drivers/codex.ts` 的
 * `app-server` 握手、`thread/start`、`turn/start`、`item/agentMessage/delta` 与 `turn/completed` 协议逻辑。
 *
 * 修改说明：接入 KenFutWork `AgentRuntimeProvider` 与 `host-mcp-bridge.ts`，
 * 保留 Codex 自带原生工具，同时支持原生登录与宿主供应商注入双模式。
 */
import { type ChildProcessWithoutNullStreams, spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { StringDecoder } from "node:string_decoder";
import type { HarnessAuthMode, StreamEvent } from "@kenfutwork/shared";
import { AGENT_GOVERNANCE_DEFAULTS } from "@kenfutwork/shared";
import {
  type AgentProviderContext,
  type AgentProviderInput,
  type AgentProviderMessage,
  type AgentProviderSession,
  type AgentRuntimeProvider,
  type HarnessContextMessage,
  isHostBridgeToolName,
} from "../../provider-contract.js";
import { resolveCliRequestedModel } from "../acp-client.js";
import { findLocalCli } from "../cli-detection.js";
import {
  buildExternalSessionFingerprint,
  clearExternalSessionBinding,
  extractBlocksFromArray,
  HOST_MCP_SECRET_HEADER,
  type McpContentBlock,
  readExternalSessionBinding,
  saveExternalSessionBinding,
  startHostMcpBridge,
  withLoopbackNoProxy,
} from "../host-mcp-bridge.js";

const MAX_STDERR_CHARS = 4_000;

export interface CodexDriverOptions {
  explicitCliPath?: string;
  authMode?: HarnessAuthMode;
  hostProvider?: {
    baseUrl?: string;
    apiKey?: string;
    model?: string;
  };
  model?: string;
  env?: NodeJS.ProcessEnv;
}

export function isCodexSignedIn(
  env: Record<string, string | undefined> = process.env,
): boolean {
  if (env.OPENAI_API_KEY?.trim()) return true;
  const home =
    env.CODEX_HOME?.trim() ||
    join(env.USERPROFILE || env.HOME || homedir(), ".codex");
  return existsSync(join(home, "auth.json"));
}

function contentBlocks(message: AgentProviderMessage): McpContentBlock[] {
  return typeof message.content === "string"
    ? [{ type: "text", text: message.content }]
    : extractBlocksFromArray(message.content);
}

function codexTurnInput(
  history: HarnessContextMessage[],
  resumed: boolean,
  current: McpContentBlock[],
) {
  const blocks: McpContentBlock[] = [];
  if (history.length) {
    blocks.push({
      type: "text",
      text: resumed
        ? "[Recent Conversation Updates]\n"
        : "[Earlier Conversation]\n",
    });
    for (const message of history) {
      blocks.push(
        { type: "text", text: `${message.role}: ` },
        ...contentBlocks(message),
        { type: "text", text: "\n" },
      );
    }
    blocks.push({ type: "text", text: "\n" });
  }
  blocks.push(...current);
  return blocks.map((block) =>
    block.type === "image"
      ? { type: "image", url: `data:${block.mimeType};base64,${block.data}` }
      : block,
  );
}

function killTree(child: ChildProcessWithoutNullStreams): void {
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

export function createCodexHarnessProvider(
  resolveOptions: (
    context: AgentProviderContext,
  ) => CodexDriverOptions | Promise<CodexDriverOptions> = () => ({}),
): AgentRuntimeProvider {
  return {
    id: "codex",
    capabilities: {
      context: "host",
      compaction: false,
      branch: true,
      subagents: false,
      nativeTools: true,
    },
    async open(context: AgentProviderContext): Promise<AgentProviderSession> {
      const options = await resolveOptions(context);
      const authMode = options.authMode ?? "native";
      const cli = await findLocalCli({
        names: ["codex"],
        ...(options.explicitCliPath
          ? { explicitPath: options.explicitCliPath }
          : {}),
        cacheTtlMs: AGENT_GOVERNANCE_DEFAULTS.cliDriverProbeCacheTtlMs,
        env: options.env ?? process.env,
      });
      if (!cli) {
        throw new Error(
          "未找到本机 Codex CLI（codex）。请先安装或在设置中指定路径。",
        );
      }

      const cwd = context.workingDirectory || process.cwd();
      const readOnly =
        context.planEnabled === true || context.sandboxMode === "read-only";
      const allowElevatedApproval =
        !readOnly && context.sandboxMode === "danger-full-access";
      const codexSandbox = readOnly
        ? "read-only"
        : context.sandboxMode === "danger-full-access"
          ? "danger-full-access"
          : "workspace-write";
      const codexApprovalPolicy = readOnly
        ? "untrusted"
        : context.sandboxMode === "danger-full-access"
          ? "never"
          : "on-request";
      const bridge = await startHostMcpBridge({
        context,
        serverName: "kenfutwork-host",
      });
      const bridgeToolNames = new Set(bridge.tools.map((tool) => tool.name));
      const childEnv = withLoopbackNoProxy({
        ...(options.env ?? process.env),
        ...(cli.extraEnv ?? {}),
        KENFUTWORK_HOST_MCP_SECRET: bridge.secret,
      });

      const hostProvider =
        authMode === "host-provider" ? options.hostProvider : undefined;
      const model = resolveCliRequestedModel({
        authMode,
        preferenceModel: options.model,
        hostProviderModel: hostProvider?.model,
        routeModel: context.modelRoute?.model,
      });
      const contextFingerprint = buildExternalSessionFingerprint({
        systemPrompt: context.systemPrompt,
        model,
        sandboxMode: context.sandboxMode,
        planEnabled: context.planEnabled,
      });
      // Codex 会合并同名配置。进程和会话共用独立的供应商名称，密钥只通过 stdio 传递。
      const providerId = `kenfutwork-${contextFingerprint}`;
      const threadOptions = {
        cwd,
        sandbox: codexSandbox,
        approvalPolicy: codexApprovalPolicy,
        ...(hostProvider
          ? {
              model,
              modelProvider: providerId,
              config: {
                [`model_providers.${providerId}.experimental_bearer_token`]:
                  hostProvider.apiKey,
              },
            }
          : {}),
      };
      const writableAdditionalDirs = (context.additionalDirectories ?? [])
        .filter((entry) => entry.access === "read-write" && entry.path.trim())
        .map((entry) => entry.path.trim());
      const args = [
        ...cli.prefixArgs,
        "app-server",
        ...(hostProvider
          ? [
              "-c",
              `model_provider=${JSON.stringify(providerId)}`,
              "-c",
              `model_providers.${providerId}.name="KenFutWork"`,
              "-c",
              `model_providers.${providerId}.base_url=${JSON.stringify(hostProvider.baseUrl)}`,
              "-c",
              `model_providers.${providerId}.wire_api="responses"`,
            ]
          : []),
        ...(writableAdditionalDirs.length > 0 &&
        codexSandbox === "workspace-write"
          ? [
              "-c",
              `sandbox_workspace_write.writable_roots=${JSON.stringify(writableAdditionalDirs)}`,
            ]
          : []),
        ...(bridge.tools.length > 0
          ? [
              "-c",
              `mcp_servers.kenfutwork_host.url=${JSON.stringify(bridge.mcpUrl)}`,
              "-c",
              `mcp_servers.kenfutwork_host.http_headers.${HOST_MCP_SECRET_HEADER}=${JSON.stringify(bridge.secret)}`,
            ]
          : []),
        ...(model && !hostProvider
          ? ["-c", `model=${JSON.stringify(model)}`]
          : []),
      ];

      const child = spawn(cli.command, args, {
        cwd,
        stdio: ["pipe", "pipe", "pipe"],
        env: childEnv as NodeJS.ProcessEnv,
        windowsHide: true,
      });
      child.stdin.on("error", () => {
        /* 避免子进程瞬间退出导致的未捕获 EPIPE */
      });

      let stderr = "";
      let released = false;
      let nextId = 1;
      const pending = new Map<
        number,
        {
          resolve: (value: unknown) => void;
          reject: (error: Error) => void;
          timer: ReturnType<typeof setTimeout>;
        }
      >();
      const startupTimeoutMs =
        AGENT_GOVERNANCE_DEFAULTS.cliDriverStartupTimeoutMs;
      const requestTimeoutMs = Math.max(
        context.limits?.executeTimeoutMs ??
          AGENT_GOVERNANCE_DEFAULTS.hostMcpBridgeTimeoutMs,
        context.limits?.streamIdleTimeoutMs ?? 0,
      );

      let pushEvent: ((event: StreamEvent) => void) | null = null;
      const collected: string[] = [];
      const base = () => ({
        runId: context.runId,
        timestamp: context.now?.() ?? new Date().toISOString(),
        ...(context.sender ? { sender: context.sender } : {}),
      });

      const sendRaw = (obj: unknown) => {
        if (child.stdin.writable) {
          child.stdin.write(`${JSON.stringify(obj)}\n`);
        }
      };

      const request = (
        method: string,
        params: unknown,
        timeoutMs: number,
      ): Promise<unknown> =>
        new Promise((resolve, reject) => {
          const id = nextId++;
          const timer = setTimeout(() => {
            pending.delete(id);
            reject(new Error(`Codex ${method} 请求超时（>${timeoutMs}ms）。`));
          }, timeoutMs);
          timer.unref?.();
          pending.set(id, { resolve, reject, timer });
          sendRaw({ jsonrpc: "2.0", id, method, params });
        });

      let turnResolve:
        | ((result: { status: string; message?: string }) => void)
        | null = null;
      let turnReject: ((error: Error) => void) | null = null;
      let touchTurnActivity: (() => void) | null = null;
      let usageStep = 0;

      const failAll = (error: Error) => {
        for (const [id, entry] of pending) {
          clearTimeout(entry.timer);
          pending.delete(id);
          entry.reject(error);
        }
        if (turnReject) {
          const reject = turnReject;
          turnReject = null;
          turnResolve = null;
          reject(error);
        }
      };

      const cleanup = async () => {
        if (released) return;
        released = true;
        failAll(new Error("Codex 会话已关闭。"));
        try {
          child.stdin.end();
        } catch {
          /* 已关闭 */
        }
        killTree(child);
        await bridge.close();
      };

      const decoder = new StringDecoder("utf8");
      let buffer = "";
      child.stdout.on("data", (chunk: Buffer) => {
        buffer += decoder.write(chunk);
        let nl = buffer.indexOf("\n");
        while (nl >= 0) {
          const line = buffer.slice(0, nl).replace(/\r$/u, "").trim();
          buffer = buffer.slice(nl + 1);
          nl = buffer.indexOf("\n");
          if (!line) continue;
          let msg: Record<string, unknown>;
          try {
            msg = JSON.parse(line) as Record<string, unknown>;
          } catch {
            continue;
          }
          if (
            msg.id !== undefined &&
            (msg.result !== undefined || msg.error !== undefined)
          ) {
            const entry = pending.get(Number(msg.id));
            if (!entry) continue;
            clearTimeout(entry.timer);
            pending.delete(Number(msg.id));
            if (msg.error) {
              const err = msg.error as { message?: string };
              entry.reject(new Error(err.message ?? "Codex 请求失败。"));
            } else {
              entry.resolve(msg.result);
            }
          } else if (msg.method === "item/agentMessage/delta") {
            touchTurnActivity?.();
            const params = msg.params as { delta?: unknown; itemId?: unknown };
            if (typeof params?.delta === "string" && params.delta) {
              collected.push(params.delta);
              pushEvent?.({
                type: "message.delta",
                ...base(),
                messageId:
                  typeof params.itemId === "string" && params.itemId
                    ? params.itemId
                    : `${context.runId}-codex-1`,
                delta: params.delta,
              });
            }
          } else if (msg.method === "item/started") {
            touchTurnActivity?.();
            const params = msg.params as { item?: Record<string, unknown> };
            const item = params?.item;
            if (item && typeof item === "object") {
              const itemId = typeof item.id === "string" ? item.id : "";
              const itemType = typeof item.type === "string" ? item.type : "";
              const isHostMcp =
                itemType === "mcpToolCall" &&
                (item.server === "kenfutwork_host" ||
                  item.server === "kenfutwork-host" ||
                  isHostBridgeToolName(
                    String(item.tool ?? ""),
                    bridgeToolNames,
                  ));
              if (
                itemId &&
                !isHostMcp &&
                (itemType === "commandExecution" ||
                  itemType === "fileChange" ||
                  itemType === "webSearch" ||
                  itemType === "mcpToolCall")
              ) {
                const toolName =
                  itemType === "mcpToolCall" && typeof item.tool === "string"
                    ? item.tool
                    : itemType;
                pushEvent?.({
                  type: "tool.started",
                  ...base(),
                  source: "external-native",
                  toolCallId: itemId,
                  toolName,
                  ...(typeof item.command === "string"
                    ? { input: { command: item.command } }
                    : item.arguments &&
                        typeof item.arguments === "object" &&
                        !Array.isArray(item.arguments)
                      ? { input: item.arguments as Record<string, unknown> }
                      : {}),
                });
              }
            }
          } else if (msg.method === "item/completed") {
            touchTurnActivity?.();
            const params = msg.params as { item?: Record<string, unknown> };
            const item = params?.item;
            if (item && typeof item === "object") {
              const itemId = typeof item.id === "string" ? item.id : "";
              const itemType = typeof item.type === "string" ? item.type : "";
              const isHostMcp =
                itemType === "mcpToolCall" &&
                (item.server === "kenfutwork_host" ||
                  item.server === "kenfutwork-host" ||
                  isHostBridgeToolName(
                    String(item.tool ?? ""),
                    bridgeToolNames,
                  ));
              if (
                itemId &&
                !isHostMcp &&
                (itemType === "commandExecution" ||
                  itemType === "fileChange" ||
                  itemType === "webSearch" ||
                  itemType === "mcpToolCall")
              ) {
                const toolName =
                  itemType === "mcpToolCall" && typeof item.tool === "string"
                    ? item.tool
                    : itemType;
                const failed =
                  item.status === "failed" ||
                  item.status === "declined" ||
                  (typeof item.exitCode === "number" && item.exitCode !== 0);
                const outputText =
                  typeof item.aggregatedOutput === "string"
                    ? item.aggregatedOutput
                    : typeof item.error === "string"
                      ? item.error
                      : undefined;
                pushEvent?.({
                  type: "tool.completed",
                  ...base(),
                  source: "external-native",
                  toolCallId: itemId,
                  toolName,
                  status: failed ? "error" : "success",
                  ...(outputText ? { outputText } : {}),
                });
              }
            }
          } else if (msg.method === "thread/tokenUsage/updated") {
            touchTurnActivity?.();
            const params = msg.params as {
              tokenUsage?: {
                last?: {
                  inputTokens?: number;
                  outputTokens?: number;
                  cachedInputTokens?: number;
                };
              };
            };
            const last = params?.tokenUsage?.last;
            const validNonNegInt = (value: unknown): value is number =>
              typeof value === "number" &&
              Number.isSafeInteger(value) &&
              value >= 0;
            if (
              last &&
              (validNonNegInt(last.inputTokens) ||
                validNonNegInt(last.outputTokens)) &&
              context.onUsage
            ) {
              try {
                context.onUsage({
                  modelCallId: `${context.runId}-codex-${++usageStep}`,
                  inputTokens: validNonNegInt(last.inputTokens)
                    ? last.inputTokens
                    : 0,
                  outputTokens: validNonNegInt(last.outputTokens)
                    ? last.outputTokens
                    : 0,
                  ...(validNonNegInt(last.cachedInputTokens)
                    ? { cachedInputTokens: last.cachedInputTokens }
                    : {}),
                  owner: {
                    provider: "codex",
                    model: model ?? "native-default",
                  },
                });
              } catch {
                /* 隔离上游非标准用量值，避免中断流 */
              }
            }
          } else if (msg.method === "turn/completed") {
            const params = msg.params as {
              turn?: { status?: string; error?: { message?: string } };
            };
            turnResolve?.({
              status: params?.turn?.status ?? "completed",
              ...(params?.turn?.error?.message
                ? { message: params.turn.error.message }
                : {}),
            });
          } else if (msg.id !== undefined && typeof msg.method === "string") {
            // Codex 在 workspace-write 沙箱内仅在尝试越权时发起审批请求：
            // 仅 danger-full-access 自动放行，workspace-write 与只读模式按 fail-closed 拒绝越权操作。
            if (/(?:approval|permission)/iu.test(msg.method)) {
              sendRaw({
                jsonrpc: "2.0",
                id: msg.id,
                result: {
                  decision: allowElevatedApproval ? "accept" : "decline",
                },
              });
            } else {
              sendRaw({
                jsonrpc: "2.0",
                id: msg.id,
                error: {
                  code: -32601,
                  message: `暂不支持 Codex 反向请求：${msg.method}`,
                },
              });
            }
          }
        }
      });

      child.stderr.on("data", (chunk: Buffer) => {
        stderr = (stderr + chunk.toString("utf8")).slice(-MAX_STDERR_CHARS);
      });
      child.once("error", (error) =>
        failAll(new Error(`无法启动 Codex：${error.message}`)),
      );
      child.once("close", (code, signal) =>
        failAll(
          new Error(
            `Codex 已退出（${signal ?? code ?? "unknown"}）${stderr ? `：${stderr.trim()}` : ""}`,
          ),
        ),
      );

      const onAbort = () => killTree(child);
      context.signal?.addEventListener("abort", onAbort, { once: true });

      try {
        await request(
          "initialize",
          {
            clientInfo: {
              name: "kenfutwork",
              title: "KenFutWork",
              version: "1.0.0",
            },
          },
          startupTimeoutMs,
        );
        sendRaw({ jsonrpc: "2.0", method: "initialized" });
      } catch (error) {
        context.signal?.removeEventListener("abort", onAbort);
        await cleanup();
        throw error;
      }

      return {
        attachmentCapabilities: { image: true, pdf: false },
        async *stream(input: AgentProviderInput): AsyncIterable<StreamEvent> {
          const history = (await context.context?.readMessages?.()) ?? [];
          const current = input.messages.flatMap(contentBlocks);
          await context.context?.append({
            role: "user",
            content:
              current.length === 1 && current[0]?.type === "text"
                ? current[0].text
                : current,
          });

          yield {
            type: "run.started",
            runId: context.runId,
            sessionId: context.sessionId,
            conversationId: context.conversationId,
            timestamp: context.now?.() ?? new Date().toISOString(),
          };

          const queue: StreamEvent[] = [];
          let notify: (() => void) | null = null;
          let done = false;
          pushEvent = (event) => {
            queue.push(event);
            notify?.();
          };

          const work = (async () => {
            const resumeBinding = readExternalSessionBinding(context, "codex", {
              cwd,
              authMode,
              contextFingerprint,
              currentHostMessages: history.length,
            });
            let threadId: string | undefined;
            let resumed = false;
            if (resumeBinding) {
              try {
                const resumedThread = (await request(
                  "thread/resume",
                  {
                    threadId: resumeBinding.externalSessionId,
                    ...threadOptions,
                  },
                  startupTimeoutMs,
                )) as { thread?: { id?: string } };
                if (resumedThread?.thread?.id) {
                  threadId = resumedThread.thread.id;
                  resumed = true;
                }
              } catch {
                clearExternalSessionBinding(context, "codex");
              }
            }
            if (!threadId) {
              const thread = (await request(
                "thread/start",
                {
                  ...threadOptions,
                  ...(context.systemPrompt.trim()
                    ? { developerInstructions: context.systemPrompt.trim() }
                    : {}),
                },
                startupTimeoutMs,
              )) as { thread?: { id?: string } };
              threadId = thread?.thread?.id;
            }
            if (!threadId)
              throw new Error("Codex thread/start 未返回线程 ID。");

            const pendingHistory =
              resumed && resumeBinding
                ? history.slice(resumeBinding.syncedHostMessages)
                : history;
            let lastObservedBridgeInvocations = bridge.getInvocationCount();
            const settledPromise = new Promise<{
              status: string;
              message?: string;
            }>((resolve, reject) => {
              let timer: ReturnType<typeof setTimeout> | undefined;
              const arm = () => {
                if (timer) clearTimeout(timer);
                timer = setTimeout(() => {
                  clearInterval(poll);
                  touchTurnActivity = null;
                  reject(
                    new Error(`Codex turn 超时（>${requestTimeoutMs}ms）。`),
                  );
                }, requestTimeoutMs);
                timer.unref?.();
              };
              const poll = setInterval(() => {
                const currentCount = bridge.getInvocationCount();
                if (
                  bridge.getInFlightCount() > 0 ||
                  currentCount !== lastObservedBridgeInvocations
                ) {
                  lastObservedBridgeInvocations = currentCount;
                  arm();
                }
              }, 1_000);
              poll.unref?.();
              touchTurnActivity = arm;
              arm();
              turnResolve = (result) => {
                if (timer) clearTimeout(timer);
                clearInterval(poll);
                touchTurnActivity = null;
                turnReject = null;
                resolve(result);
              };
              turnReject = (err) => {
                if (timer) clearTimeout(timer);
                clearInterval(poll);
                touchTurnActivity = null;
                reject(err);
              };
            });

            await request(
              "turn/start",
              {
                threadId,
                input: codexTurnInput(pendingHistory, resumed, current),
              },
              startupTimeoutMs,
            );
            const result = await settledPromise;
            const combined = collected.join("");
            if (combined.trim()) {
              await context.context?.append({
                role: "assistant",
                content: [{ type: "text", text: combined }],
              });
            }
            if (context.signal?.aborted || result.status === "interrupted") {
              clearExternalSessionBinding(context, "codex");
              pushEvent?.({
                type: "run.canceled",
                ...base(),
                stopReason: "user_cancelled",
              });
            } else if (result.status === "failed") {
              clearExternalSessionBinding(context, "codex");
              pushEvent?.({
                type: "run.failed",
                ...base(),
                error: {
                  code: "run_failed",
                  message: result.message ?? "Codex 运行失败。",
                },
              });
            } else {
              saveExternalSessionBinding(context, "codex", {
                externalSessionId: threadId,
                cwd,
                authMode,
                contextFingerprint,
                syncedHostMessages: history.length + (combined.trim() ? 2 : 1),
              });
              pushEvent?.({
                type: "run.completed",
                ...base(),
                stopReason: "completed",
              });
            }
          })()
            .catch((error: unknown) => {
              clearExternalSessionBinding(context, "codex");
              if (context.signal?.aborted) {
                pushEvent?.({
                  type: "run.canceled",
                  ...base(),
                  stopReason: "user_cancelled",
                });
                return;
              }
              pushEvent?.({
                type: "run.failed",
                ...base(),
                error: {
                  code: "run_failed",
                  message:
                    error instanceof Error ? error.message : String(error),
                },
              });
            })
            .finally(() => {
              done = true;
              pushEvent = null;
              turnResolve = null;
              turnReject = null;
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
