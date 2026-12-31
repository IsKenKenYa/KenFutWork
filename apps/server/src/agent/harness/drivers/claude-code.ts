/**
 * Claude Code 本机 CLI 驱动（`stream-json` stdio + `--mcp-config` 宿主回环 MCP 工具桥）。
 *
 * 改编自 milind-soni/OpenMausBot（commit f5cd8f9b3db3ef629d971f8ee2913a20f02a25bf，
 * Apache License 2.0，排除 enterprise/）：吸收 `server/drivers/claude.ts` 与
 * `server/drivers/own-mcp-http.ts` 的环境变量整理、`--mcp-config` HTTP 挂载与流事件解析。
 *
 * 修改说明：接入 KenFutWork `AgentRuntimeProvider` 与 `host-mcp-bridge.ts`，
 * 保留 Claude Code 自带原生工具，同时支持原生登录与宿主供应商注入双模式。
 */
import { type ChildProcessWithoutNullStreams, spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { StringDecoder } from "node:string_decoder";
import type { HarnessAuthMode, StreamEvent } from "@kenfutwork/shared";
import { AGENT_GOVERNANCE_DEFAULTS } from "@kenfutwork/shared";
import {
  type AgentProviderContext,
  type AgentProviderInput,
  type AgentProviderSession,
  type AgentRuntimeProvider,
  isHostBridgeToolName,
} from "../../provider-contract.js";
import { resolveCliRequestedModel } from "../acp-client.js";
import { findLocalCli } from "../cli-detection.js";
import {
  buildExternalSessionFingerprint,
  clearExternalSessionBinding,
  HOST_MCP_SECRET_HEADER,
  readExternalSessionBinding,
  saveExternalSessionBinding,
  startHostMcpBridge,
  withLoopbackNoProxy,
} from "../host-mcp-bridge.js";

const MAX_STDERR_CHARS = 4_000;

export interface ClaudeCodeDriverOptions {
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

export function isClaudeCodeSignedIn(
  env: Record<string, string | undefined> = process.env,
): boolean {
  if (
    env.ANTHROPIC_API_KEY?.trim() ||
    env.ANTHROPIC_AUTH_TOKEN?.trim() ||
    env.CLAUDE_CODE_OAUTH_TOKEN?.trim()
  ) {
    return true;
  }
  const home = env.USERPROFILE || env.HOME || homedir();
  const configDir = env.CLAUDE_CONFIG_DIR?.trim() || join(home, ".claude");
  return (
    existsSync(join(configDir, ".credentials.json")) ||
    existsSync(join(configDir, "settings.json")) ||
    existsSync(join(home, ".claude.json"))
  );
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

export function createClaudeCodeHarnessProvider(
  resolveOptions: (
    context: AgentProviderContext,
  ) => ClaudeCodeDriverOptions | Promise<ClaudeCodeDriverOptions> = () => ({}),
): AgentRuntimeProvider {
  return {
    id: "claude-code",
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
        names: ["claude"],
        ...(options.explicitCliPath
          ? { explicitPath: options.explicitCliPath }
          : {}),
        cacheTtlMs: AGENT_GOVERNANCE_DEFAULTS.cliDriverProbeCacheTtlMs,
        env: options.env ?? process.env,
      });
      if (!cli) {
        throw new Error(
          "未找到本机 Claude Code CLI（claude）。请先安装或在设置中指定路径。",
        );
      }

      const cwd = context.workingDirectory || process.cwd();
      const bridge = await startHostMcpBridge({
        context,
        serverName: "kenfutwork-host",
      });
      const bridgeToolNames = new Set(bridge.tools.map((tool) => tool.name));
      let mcpDir: string | undefined;
      let mcpConfigPath: string | undefined;
      if (bridge.tools.length > 0) {
        try {
          mcpDir = await mkdtemp(join(tmpdir(), "kenfutwork-claude-"));
          mcpConfigPath = join(mcpDir, "mcp.json");
          await writeFile(
            mcpConfigPath,
            JSON.stringify({
              mcpServers: {
                "kenfutwork-host": {
                  type: "http",
                  url: bridge.mcpUrl,
                  headers: {
                    [HOST_MCP_SECRET_HEADER]: bridge.secret,
                  },
                },
              },
            }),
            { encoding: "utf8", mode: 0o600 },
          );
        } catch (error) {
          await bridge.close();
          if (mcpDir) {
            await rm(mcpDir, { recursive: true, force: true }).catch(() => {});
          }
          throw error;
        }
      }

      const env: Record<string, string | undefined> = {
        ...(options.env ?? process.env),
        ...(cli.extraEnv ?? {}),
      };
      if (authMode === "host-provider" && options.hostProvider) {
        delete env.ANTHROPIC_AUTH_TOKEN;
        delete env.CLAUDE_CODE_OAUTH_TOKEN;
        if (options.hostProvider.apiKey) {
          env.ANTHROPIC_API_KEY = options.hostProvider.apiKey;
        }
        if (options.hostProvider.baseUrl) {
          env.ANTHROPIC_BASE_URL = options.hostProvider.baseUrl;
        }
      }
      const childEnv = withLoopbackNoProxy(env);

      const model = resolveCliRequestedModel({
        authMode,
        preferenceModel: options.model,
        hostProviderModel: options.hostProvider?.model,
        routeModel: context.modelRoute?.model,
      });
      // 非交互 --print 模式下同步只读/计划与完全放行档位；workspace-write 工作区协作默认使用 acceptEdits 以允许工作区内编辑。
      const permissionMode =
        context.planEnabled ||
        context.sandboxMode === "read-only" ||
        context.approvalMode === "plan"
          ? "plan"
          : context.sandboxMode === "danger-full-access" ||
              context.approvalMode === "yolo"
            ? "bypassPermissions"
            : "acceptEdits";
      // 非只读模式下仅将可写附加目录传给 --add-dir，避免将只读附加目录提权为可编辑。
      const additionalDirArgs = (context.additionalDirectories ?? []).flatMap(
        (entry) => {
          const dir = entry.path.trim();
          if (!dir) return [];
          if (permissionMode !== "plan" && entry.access !== "read-write") {
            return [];
          }
          return ["--add-dir", dir];
        },
      );
      const contextFingerprint = buildExternalSessionFingerprint({
        systemPrompt: context.systemPrompt,
        model,
        sandboxMode: context.sandboxMode,
        planEnabled: context.planEnabled,
      });
      const baseArgs = [
        ...cli.prefixArgs,
        "--print",
        "--output-format",
        "stream-json",
        "--input-format",
        "stream-json",
        "--verbose",
        "--permission-mode",
        permissionMode,
        ...additionalDirArgs,
        ...(mcpConfigPath
          ? [
              "--mcp-config",
              mcpConfigPath,
              "--allowedTools",
              "mcp__kenfutwork-host__*",
            ]
          : []),
        ...(model ? ["--model", model] : []),
        ...(context.systemPrompt.trim()
          ? ["--append-system-prompt", context.systemPrompt.trim()]
          : []),
      ];

      let activeChild: ChildProcessWithoutNullStreams | null = null;
      let released = false;

      const cleanup = async () => {
        if (released) return;
        released = true;
        if (activeChild) {
          try {
            activeChild.stdin.end();
          } catch {
            /* 已关闭 */
          }
          killTree(activeChild);
        }
        await bridge.close();
        if (mcpDir) {
          await rm(mcpDir, { recursive: true, force: true }).catch(() => {});
        }
      };

      const onAbort = () => {
        if (activeChild) killTree(activeChild);
      };
      context.signal?.addEventListener("abort", onAbort, { once: true });

      const base = () => ({
        runId: context.runId,
        timestamp: context.now?.() ?? new Date().toISOString(),
        ...(context.sender ? { sender: context.sender } : {}),
      });

      const formatHistoryText = (
        messages: ReadonlyArray<{ role: string; content: unknown }>,
      ) =>
        messages
          .map((msg) => {
            const t = textOfContent(msg.content);
            return t.trim() ? `${msg.role}: ${t}` : "";
          })
          .filter(Boolean)
          .join("\n");

      return {
        async *stream(input: AgentProviderInput): AsyncIterable<StreamEvent> {
          const history = (await context.context?.readMessages?.()) ?? [];
          const current = input.messages
            .map((msg) => textOfContent(msg.content))
            .join("\n");
          await context.context?.append({ role: "user", content: current });

          yield {
            type: "run.started",
            runId: context.runId,
            sessionId: context.sessionId,
            conversationId: context.conversationId,
            timestamp: context.now?.() ?? new Date().toISOString(),
          };

          if (released || context.signal?.aborted) {
            clearExternalSessionBinding(context, "claude-code");
            yield {
              type: "run.canceled",
              ...base(),
              stopReason: "user_cancelled",
            };
            await cleanup();
            return;
          }

          const initialResume = readExternalSessionBinding(
            context,
            "claude-code",
            {
              cwd,
              authMode,
              contextFingerprint,
              currentHostMessages: history.length,
            },
          );
          const attempts: Array<{
            resumeSessionId?: string;
            syncedHostMessages: number;
          }> = initialResume
            ? [
                {
                  resumeSessionId: initialResume.externalSessionId,
                  syncedHostMessages: initialResume.syncedHostMessages,
                },
                { syncedHostMessages: 0 },
              ]
            : [{ syncedHostMessages: 0 }];

          try {
            for (
              let attemptIndex = 0;
              attemptIndex < attempts.length;
              attemptIndex += 1
            ) {
              const attempt = attempts[attemptIndex];
              if (!attempt) break;
              if (released || context.signal?.aborted) {
                clearExternalSessionBinding(context, "claude-code");
                yield {
                  type: "run.canceled",
                  ...base(),
                  stopReason: "user_cancelled",
                };
                return;
              }
              const isResume = Boolean(attempt.resumeSessionId);
              const relevantHistory = isResume
                ? history.slice(attempt.syncedHostMessages)
                : history;
              const historyText = formatHistoryText(relevantHistory);
              const prompt = historyText
                ? isResume
                  ? `[Recent Conversation Updates]\n${historyText}\n\n${current}`
                  : `[Earlier Conversation]\n${historyText}\n\n${current}`
                : current;
              const spawnArgs = attempt.resumeSessionId
                ? [...baseArgs, "--resume", attempt.resumeSessionId]
                : baseArgs;

              const child = spawn(cli.command, spawnArgs, {
                cwd,
                stdio: ["pipe", "pipe", "pipe"],
                env: childEnv as NodeJS.ProcessEnv,
                windowsHide: true,
              });
              activeChild = child;

              let stderr = "";
              let spawnError: Error | null = null;
              child.once("error", (err) => {
                spawnError = err;
              });
              child.stdin.on("error", () => {
                /* 子进程提前退出时的 EPIPE 由 stdout 结束与退出码统一收敛 */
              });
              child.stderr.on("data", (chunk: Buffer) => {
                stderr = (stderr + chunk.toString("utf8")).slice(
                  -MAX_STDERR_CHARS,
                );
              });

              try {
                if (child.stdin.writable) {
                  child.stdin.write(
                    `${JSON.stringify({
                      type: "user",
                      message: { role: "user", content: prompt },
                    })}\n`,
                  );
                  child.stdin.end();
                }
              } catch {
                /* 已在 stdin error 中处理 */
              }

              const decoder = new StringDecoder("utf8");
              let buffer = "";
              let messageId = `${context.runId}-claude-1`;
              const collected: string[] = [];
              const nativeToolNames = new Map<string, string>();
              let observedExternalSessionId: string | undefined =
                attempt.resumeSessionId;
              const startHostInvocations = bridge.getInvocationCount();
              let settled = false;
              let emittedAnyOutput = false;
              let shouldFallbackAfterResume = false;

              const parseLines = async function* (
                linesToProcess: readonly string[],
              ): AsyncGenerator<StreamEvent> {
                for (const line of linesToProcess) {
                  if (!line) continue;
                  let frame: Record<string, unknown>;
                  try {
                    frame = JSON.parse(line) as Record<string, unknown>;
                  } catch {
                    continue;
                  }
                  if (
                    typeof frame.session_id === "string" &&
                    frame.session_id.trim()
                  ) {
                    observedExternalSessionId = frame.session_id.trim();
                  }
                  if (frame.type === "assistant") {
                    const message = frame.message as {
                      id?: unknown;
                      content?: unknown;
                    };
                    if (typeof message?.id === "string" && message.id) {
                      messageId = message.id;
                    }
                    if (Array.isArray(message?.content)) {
                      for (const block of message.content) {
                        const rec = block as Record<string, unknown>;
                        if (
                          rec.type === "text" &&
                          typeof rec.text === "string"
                        ) {
                          collected.push(rec.text);
                          emittedAnyOutput = true;
                          yield {
                            type: "message.delta",
                            ...base(),
                            messageId,
                            delta: rec.text,
                          };
                        } else if (
                          rec.type === "thinking" &&
                          typeof rec.thinking === "string"
                        ) {
                          emittedAnyOutput = true;
                          yield {
                            type: "thinking.delta",
                            ...base(),
                            messageId,
                            delta: rec.thinking,
                          };
                        } else if (
                          rec.type === "tool_use" &&
                          typeof rec.id === "string" &&
                          typeof rec.name === "string"
                        ) {
                          if (isHostBridgeToolName(rec.name, bridgeToolNames)) {
                            continue;
                          }
                          emittedAnyOutput = true;
                          nativeToolNames.set(rec.id, rec.name);
                          yield {
                            type: "tool.started",
                            ...base(),
                            source: "external-native",
                            toolCallId: rec.id,
                            toolName: rec.name,
                            ...(rec.input &&
                            typeof rec.input === "object" &&
                            !Array.isArray(rec.input)
                              ? { input: rec.input as Record<string, unknown> }
                              : {}),
                          };
                        }
                      }
                    }
                  } else if (frame.type === "user") {
                    const message = frame.message as { content?: unknown };
                    if (Array.isArray(message?.content)) {
                      for (const block of message.content) {
                        const rec = block as Record<string, unknown>;
                        if (
                          rec.type === "tool_result" &&
                          typeof rec.tool_use_id === "string"
                        ) {
                          const toolName = nativeToolNames.get(rec.tool_use_id);
                          if (!toolName) continue;
                          nativeToolNames.delete(rec.tool_use_id);
                          const outputText = textOfContent(rec.content);
                          yield {
                            type: "tool.completed",
                            ...base(),
                            source: "external-native",
                            toolCallId: rec.tool_use_id,
                            toolName,
                            status: rec.is_error === true ? "error" : "success",
                            ...(outputText ? { outputText } : {}),
                          };
                        }
                      }
                    }
                  } else if (frame.type === "result") {
                    settled = true;
                    const usage = frame.usage as
                      | {
                          input_tokens?: number;
                          output_tokens?: number;
                          cache_read_input_tokens?: number;
                        }
                      | undefined;
                    if (
                      usage &&
                      (typeof usage.input_tokens === "number" ||
                        typeof usage.output_tokens === "number") &&
                      context.onUsage
                    ) {
                      context.onUsage({
                        modelCallId: `${context.runId}-claude`,
                        inputTokens: usage.input_tokens ?? 0,
                        outputTokens: usage.output_tokens ?? 0,
                        ...(typeof usage.cache_read_input_tokens === "number"
                          ? { cachedInputTokens: usage.cache_read_input_tokens }
                          : {}),
                        owner: {
                          provider: "claude-code",
                          model: model ?? "native-default",
                        },
                      });
                    }
                    const combined = collected.join("");
                    if (frame.is_error === true) {
                      clearExternalSessionBinding(context, "claude-code");
                      // 仅确认续聊尚未产出输出且未触发任何宿主 MCP 工具调用（无副作用）时，当轮改用新会话重跑一次。
                      if (
                        isResume &&
                        !emittedAnyOutput &&
                        bridge.getInvocationCount() === startHostInvocations &&
                        attemptIndex + 1 < attempts.length
                      ) {
                        shouldFallbackAfterResume = true;
                        return;
                      }
                      if (combined.trim()) {
                        await context.context?.append({
                          role: "assistant",
                          content: [{ type: "text", text: combined }],
                        });
                      }
                      const errors = Array.isArray(frame.errors)
                        ? frame.errors.filter(
                            (item): item is string => typeof item === "string",
                          )
                        : [];
                      yield {
                        type: "run.failed",
                        ...base(),
                        error: {
                          code: "run_failed",
                          message:
                            errors.join("; ") ||
                            (typeof frame.result === "string" &&
                              frame.result) ||
                            `Claude Code 执行失败（${String(frame.subtype ?? "unknown")}）。`,
                        },
                      };
                      return;
                    }
                    if (combined.trim()) {
                      await context.context?.append({
                        role: "assistant",
                        content: [{ type: "text", text: combined }],
                      });
                    }
                    if (observedExternalSessionId) {
                      saveExternalSessionBinding(context, "claude-code", {
                        externalSessionId: observedExternalSessionId,
                        cwd,
                        authMode,
                        contextFingerprint,
                        syncedHostMessages:
                          history.length + (combined.trim() ? 2 : 1),
                      });
                    }
                    yield {
                      type: "run.completed",
                      ...base(),
                      stopReason: "completed",
                    };
                    return;
                  }
                }
              };

              try {
                for await (const chunk of child.stdout) {
                  if (context.signal?.aborted) break;
                  buffer += decoder.write(
                    Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)),
                  );
                  const readyLines: string[] = [];
                  let nl = buffer.indexOf("\n");
                  while (nl >= 0) {
                    readyLines.push(
                      buffer.slice(0, nl).replace(/\r$/u, "").trim(),
                    );
                    buffer = buffer.slice(nl + 1);
                    nl = buffer.indexOf("\n");
                  }
                  if (readyLines.length > 0) {
                    yield* parseLines(readyLines);
                    if (settled) break;
                  }
                }
                if (!settled && !context.signal?.aborted) {
                  const tail = (buffer + decoder.end())
                    .replace(/\r$/u, "")
                    .trim();
                  if (tail) {
                    yield* parseLines([tail]);
                  }
                }
              } finally {
                killTree(child);
                if (activeChild === child) activeChild = null;
              }

              if (shouldFallbackAfterResume) {
                continue;
              }
              if (settled) {
                return;
              }
              if (
                isResume &&
                !emittedAnyOutput &&
                bridge.getInvocationCount() === startHostInvocations &&
                !context.signal?.aborted &&
                !spawnError &&
                attemptIndex + 1 < attempts.length
              ) {
                clearExternalSessionBinding(context, "claude-code");
                continue;
              }
              clearExternalSessionBinding(context, "claude-code");
              if (context.signal?.aborted) {
                yield {
                  type: "run.canceled",
                  ...base(),
                  stopReason: "user_cancelled",
                };
              } else {
                const detail = spawnError
                  ? (spawnError as Error).message
                  : stderr.trim();
                yield {
                  type: "run.failed",
                  ...base(),
                  error: {
                    code: "run_failed",
                    message: `Claude Code 未返回终态。${detail}`,
                  },
                };
              }
              return;
            }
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
