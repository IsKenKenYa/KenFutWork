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
import type {
  AgentProviderContext,
  AgentProviderInput,
  AgentProviderSession,
  AgentRuntimeProvider,
} from "../../provider-contract.js";
import { resolveCliRequestedModel } from "../acp-client.js";
import { findLocalCli } from "../cli-detection.js";
import {
  HOST_MCP_SECRET_HEADER,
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

      const bridge = await startHostMcpBridge({
        context,
        serverName: "kenfutwork-host",
      });
      const mcpDir = await mkdtemp(join(tmpdir(), "kenfutwork-claude-"));
      const mcpConfigPath = join(mcpDir, "mcp.json");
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

      const env: Record<string, string | undefined> = {
        ...(options.env ?? process.env),
        ...(cli.extraEnv ?? {}),
      };
      if (authMode === "host-provider" && options.hostProvider) {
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
      const args = [
        ...cli.prefixArgs,
        "--print",
        "--output-format",
        "stream-json",
        "--input-format",
        "stream-json",
        "--verbose",
        "--mcp-config",
        mcpConfigPath,
        ...(model ? ["--model", model] : []),
        ...(context.systemPrompt.trim()
          ? ["--append-system-prompt", context.systemPrompt.trim()]
          : []),
      ];

      const child = spawn(cli.command, args, {
        stdio: ["pipe", "pipe", "pipe"],
        env: childEnv as NodeJS.ProcessEnv,
        windowsHide: true,
      });

      let stderr = "";
      let released = false;
      child.stderr.on("data", (chunk: Buffer) => {
        stderr = (stderr + chunk.toString("utf8")).slice(-MAX_STDERR_CHARS);
      });

      const cleanup = async () => {
        if (released) return;
        released = true;
        try {
          child.stdin.end();
        } catch {
          /* 已关闭 */
        }
        killTree(child);
        await bridge.close();
        await rm(mcpDir, { recursive: true, force: true }).catch(() => {});
      };

      const onAbort = () => killTree(child);
      context.signal?.addEventListener("abort", onAbort, { once: true });

      const base = () => ({
        runId: context.runId,
        timestamp: context.now?.() ?? new Date().toISOString(),
        ...(context.sender ? { sender: context.sender } : {}),
      });

      return {
        async *stream(input: AgentProviderInput): AsyncIterable<StreamEvent> {
          const history = (await context.context?.readMessages?.()) ?? [];
          const historyText = history
            .map((msg) => {
              const t = textOfContent(msg.content);
              return t.trim() ? `${msg.role}: ${t}` : "";
            })
            .filter(Boolean)
            .join("\n");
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

          const prompt = historyText
            ? `[Earlier Conversation]\n${historyText}\n\n${current}`
            : current;
          child.stdin.write(
            `${JSON.stringify({
              type: "user",
              message: { role: "user", content: prompt },
            })}\n`,
          );
          child.stdin.end();

          const decoder = new StringDecoder("utf8");
          let buffer = "";
          let messageId = `${context.runId}-claude-1`;
          const collected: string[] = [];
          let settled = false;

          try {
            for await (const chunk of child.stdout) {
              if (context.signal?.aborted) break;
              buffer += decoder.write(
                Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)),
              );
              let nl = buffer.indexOf("\n");
              while (nl >= 0) {
                const line = buffer.slice(0, nl).replace(/\r$/u, "").trim();
                buffer = buffer.slice(nl + 1);
                nl = buffer.indexOf("\n");
                if (!line) continue;
                let frame: Record<string, unknown>;
                try {
                  frame = JSON.parse(line) as Record<string, unknown>;
                } catch {
                  continue;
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
                      if (rec.type === "text" && typeof rec.text === "string") {
                        collected.push(rec.text);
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
                        yield {
                          type: "tool.started",
                          ...base(),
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
                  if (combined.trim()) {
                    await context.context?.append({
                      role: "assistant",
                      content: [{ type: "text", text: combined }],
                    });
                  }
                  if (frame.is_error === true) {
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
                          (typeof frame.result === "string" && frame.result) ||
                          `Claude Code 执行失败（${String(frame.subtype ?? "unknown")}）。`,
                      },
                    };
                  } else {
                    yield {
                      type: "run.completed",
                      ...base(),
                      stopReason: "completed",
                    };
                  }
                  break;
                }
              }
            }
          } finally {
            context.signal?.removeEventListener("abort", onAbort);
            await cleanup();
          }

          if (!settled) {
            if (context.signal?.aborted) {
              yield {
                type: "run.canceled",
                ...base(),
                stopReason: "user_cancelled",
              };
            } else {
              yield {
                type: "run.failed",
                ...base(),
                error: {
                  code: "run_failed",
                  message: `Claude Code 未返回终态。${stderr ? stderr.trim() : ""}`,
                },
              };
            }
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
