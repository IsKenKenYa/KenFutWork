import type { StreamEvent } from "@kenfutwork/shared";
import { AGENT_GOVERNANCE_DEFAULTS } from "@kenfutwork/shared";

import type {
  AgentProviderInput,
  AgentProviderSession,
  AgentRuntimeProvider,
  HarnessCapabilities,
} from "../../agent/provider-contract.js";
import type { MausbotClient, MausbotMessage } from "./client.js";

export const MAUSBOT_HARNESS_ID = "mausbot";

export const MAUSBOT_HARNESS_CAPABILITIES: HarnessCapabilities = {
  // MausBot Bot 自己维护任务会话与历史，宿主只接收本轮正文流。
  context: "native",
  compaction: false,
  branch: false,
  subagents: false,
  nativeTools: false,
};

/** 本地轮询等待节拍：只影响外部 Bot 结果检查粒度，不是 Agent 治理项。 */
const POLL_INTERVAL_MS = 400;
const MESSAGE_PAGE_LIMIT = 200;

export function formatMausbotHarnessId(botId: string): string {
  return `${MAUSBOT_HARNESS_ID}:${botId}`;
}

export function parseMausbotBotId(
  harnessId: string | undefined,
): string | null {
  if (!harnessId) return null;
  const prefix = `${MAUSBOT_HARNESS_ID}:`;
  if (!harnessId.startsWith(prefix)) return null;
  const botId = harnessId.slice(prefix.length).trim();
  return botId === "" ? null : botId;
}

function contentText(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .map((block) => {
      if (typeof block !== "object" || block === null) return "";
      const record = block as Record<string, unknown>;
      return record.type === "text" && typeof record.text === "string"
        ? record.text
        : "";
    })
    .filter(Boolean)
    .join("\n");
}

function promptText(input: AgentProviderInput): string {
  return input.messages
    .map((message) => contentText(message.content))
    .join("\n");
}

function sendIdForRun(runId: string): string {
  const sanitized = runId.replace(/[^A-Za-z0-9_-]/gu, "_");
  const candidate = `kfw_${sanitized}`;
  if (candidate.length >= 16) return candidate.slice(0, 80);
  return `${candidate}${"_".repeat(16 - candidate.length)}`.slice(0, 80);
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(resolve, ms);
    if (!signal) return;
    const onAbort = () => {
      clearTimeout(timer);
      reject(new Error("MausBot 等待已取消。"));
    };
    if (signal.aborted) onAbort();
    else signal.addEventListener("abort", onAbort, { once: true });
  });
}

function cancellationStopReason(
  signal: AbortSignal | undefined,
): "user_cancelled" | "task_stopped" | "host_shutdown" {
  return signal?.reason === "task_stopped" || signal?.reason === "host_shutdown"
    ? signal.reason
    : "user_cancelled";
}

function terminalFailure(state: string | null, botName: string): string | null {
  if (!state) return null;
  if (state === "needs-input")
    return `MausBot Bot「${botName}」需要人工处理，请到 MausBot 侧完成后重试。`;
  if (state === "failed") return `MausBot Bot「${botName}」本轮执行失败。`;
  if (state === "stalled") return `MausBot Bot「${botName}」本轮已停滞。`;
  return null;
}

export function createMausbotHarnessProvider(options: {
  client: MausbotClient;
  pollIntervalMs?: number;
}): AgentRuntimeProvider {
  const pollIntervalMs = options.pollIntervalMs ?? POLL_INTERVAL_MS;
  return {
    id: MAUSBOT_HARNESS_ID,
    capabilities: MAUSBOT_HARNESS_CAPABILITIES,
    async open(context): Promise<AgentProviderSession> {
      const botId = parseMausbotBotId(context.harnessId);
      if (!botId)
        throw new Error("MausBot 智能体需要选择具体 Bot，请重新选择智能体。");
      const instanceId = context.instanceId;
      if (!instanceId) throw new Error("MausBot 智能体缺少本机实例上下文。");
      const timestamp = () => context.now?.() ?? new Date().toISOString();

      return {
        async *stream(input): AsyncIterable<StreamEvent> {
          const text = promptText(input).trim();
          if (!text) throw new Error("MausBot 消息不能为空。");
          yield {
            type: "run.started",
            runId: context.runId,
            sessionId: context.sessionId,
            conversationId: context.conversationId,
            timestamp: timestamp(),
          };
          const signal = context.signal;
          if (signal?.aborted) {
            yield {
              type: "run.canceled",
              runId: context.runId,
              stopReason: cancellationStopReason(signal),
              timestamp: timestamp(),
            };
            return;
          }
          const timeoutMs =
            context.limits?.executeTimeoutMs ??
            AGENT_GOVERNANCE_DEFAULTS.executeTimeoutMs;
          const deadline = Date.now() + timeoutMs;
          const session = await options.client.connect(instanceId, signal);
          const bots = await session.listBots(signal);
          const bot = bots.find((candidate) => candidate.id === botId);
          if (!bot)
            throw new Error(
              `MausBot 未找到 Bot：${botId}。请在侧边栏「MausBot 团队」面板刷新后重试。`,
            );
          const threadId = bot.threadId;
          if (!threadId)
            throw new Error(`MausBot Bot「${bot.name}」没有活动任务会话。`);
          const before = await session.getThreadMessages(
            threadId,
            MESSAGE_PAGE_LIMIT,
            signal,
          );
          const beforeKeys = new Set(before.map((message) => message.key));
          await session.sendBotMessage({
            botId,
            text,
            threadId,
            sendId: sendIdForRun(context.runId),
            ...(signal ? { signal } : {}),
          });

          let replyMessages: MausbotMessage[] = [];
          for (;;) {
            if (signal?.aborted) {
              await session.interruptBot({ botId, threadId }).catch(() => {});
              yield {
                type: "run.canceled",
                runId: context.runId,
                stopReason: cancellationStopReason(signal),
                timestamp: timestamp(),
              };
              return;
            }
            if (Date.now() >= deadline) {
              throw new Error(
                `等待 MausBot Bot「${bot.name}」回复超时（${Math.round(timeoutMs / 1000)} 秒）。`,
              );
            }
            const fleet = await session.listBots(signal);
            const current = fleet.find((candidate) => candidate.id === botId);
            const page = await session.getThreadMessages(
              threadId,
              MESSAGE_PAGE_LIMIT,
              signal,
            );
            const fresh = page.filter(
              (message) => !beforeKeys.has(message.key),
            );
            const hasNewUser = fresh.some((message) => message.role === "user");
            const botTexts = fresh.filter(
              (message) =>
                message.role === "bot" &&
                message.kind === "text" &&
                message.text.trim() !== "",
            );
            if (hasNewUser && current?.busy !== true) {
              if (botTexts.length > 0) {
                replyMessages = botTexts;
                break;
              }
              const jobState = await session.getThreadJobState(
                threadId,
                signal,
              );
              const failure = terminalFailure(jobState, bot.name);
              if (failure) throw new Error(failure);
            }
            try {
              await sleep(pollIntervalMs, signal);
            } catch (error) {
              if (signal?.aborted) continue;
              throw error;
            }
          }

          for (const [index, message] of replyMessages.entries()) {
            yield {
              type: "message.delta",
              runId: context.runId,
              messageId: message.id ?? `${context.runId}-mausbot-${index + 1}`,
              delta: message.text,
              timestamp: timestamp(),
            };
          }
          yield {
            type: "run.completed",
            runId: context.runId,
            stopReason: "completed",
            timestamp: timestamp(),
          };
        },
      };
    },
  };
}
