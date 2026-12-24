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

      const bridge = await startHostMcpBridge({
        context,
        serverName: "kenfutwork-host",
      });
      const env: Record<string, string | undefined> = {
        ...(options.env ?? process.env),
        ...(cli.extraEnv ?? {}),
      };
      if (authMode === "host-provider" && options.hostProvider) {
        if (options.hostProvider.apiKey) {
          env.OPENAI_API_KEY = options.hostProvider.apiKey;
        }
        if (options.hostProvider.baseUrl) {
          env.OPENAI_BASE_URL = options.hostProvider.baseUrl;
        }
      }
      const childEnv = withLoopbackNoProxy({
        ...env,
        KENFUTWORK_HOST_MCP_SECRET: bridge.secret,
      });

      const model = resolveCliRequestedModel({
        authMode,
        preferenceModel: options.model,
        hostProviderModel: options.hostProvider?.model,
        routeModel: context.modelRoute?.model,
      });
      const args = [
        ...cli.prefixArgs,
        "app-server",
        "-c",
        `mcp_servers.kenfutwork_host.url=${JSON.stringify(bridge.mcpUrl)}`,
        "-c",
        `mcp_servers.kenfutwork_host.http_headers.${HOST_MCP_SECRET_HEADER}=${JSON.stringify(bridge.secret)}`,
        ...(model ? ["-c", `model=${JSON.stringify(model)}`] : []),
      ];

      const child = spawn(cli.command, args, {
        stdio: ["pipe", "pipe", "pipe"],
        env: childEnv as NodeJS.ProcessEnv,
        windowsHide: true,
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
      const requestTimeoutMs =
        context.limits?.executeTimeoutMs ??
        AGENT_GOVERNANCE_DEFAULTS.hostMcpBridgeTimeoutMs;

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
        failAll(new Error("Codex 会话已关闭。"));
        try {
          child.stdin.end();
        } catch {
          /* 已关闭 */
        }
        killTree(child);
        await bridge.close();
      };

      let turnResolve:
        | ((result: { status: string; message?: string }) => void)
        | null = null;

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
            // 权限询问按 fail-closed 回应拒绝，避免静默批准未确认动作。
            sendRaw({
              jsonrpc: "2.0",
              id: msg.id,
              result: { decision: "decline" },
            });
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

          const queue: StreamEvent[] = [];
          let notify: (() => void) | null = null;
          let done = false;
          pushEvent = (event) => {
            queue.push(event);
            notify?.();
          };

          const work = (async () => {
            const thread = (await request(
              "thread/start",
              {
                cwd: process.cwd(),
                ...(context.systemPrompt.trim()
                  ? { developerInstructions: context.systemPrompt.trim() }
                  : {}),
              },
              startupTimeoutMs,
            )) as { thread?: { id?: string } };
            const threadId = thread?.thread?.id;
            if (!threadId)
              throw new Error("Codex thread/start 未返回线程 ID。");

            const promptText = historyText
              ? `[Earlier Conversation]\n${historyText}\n\n${current}`
              : current;
            const settledPromise = new Promise<{
              status: string;
              message?: string;
            }>((resolve, reject) => {
              const timer = setTimeout(
                () =>
                  reject(
                    new Error(`Codex turn 超时（>${requestTimeoutMs}ms）。`),
                  ),
                requestTimeoutMs,
              );
              timer.unref?.();
              turnResolve = (result) => {
                clearTimeout(timer);
                resolve(result);
              };
            });

            await request(
              "turn/start",
              {
                threadId,
                input: [{ type: "text", text: promptText }],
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
              pushEvent?.({
                type: "run.canceled",
                ...base(),
                stopReason: "user_cancelled",
              });
            } else if (result.status === "failed") {
              pushEvent?.({
                type: "run.failed",
                ...base(),
                error: {
                  code: "run_failed",
                  message: result.message ?? "Codex 运行失败。",
                },
              });
            } else {
              pushEvent?.({
                type: "run.completed",
                ...base(),
                stopReason: "completed",
              });
            }
          })()
            .catch((error: unknown) => {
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
