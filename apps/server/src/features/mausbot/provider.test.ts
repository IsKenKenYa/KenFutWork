import { describe, expect, it } from "vitest";

import type { AgentProviderContext } from "../../agent/provider-contract.js";
import type {
  MausbotBot,
  MausbotClient,
  MausbotMessage,
  MausbotSession,
} from "./client.js";
import {
  createMausbotHarnessProvider,
  formatMausbotHarnessId,
  parseMausbotBotId,
} from "./provider.js";

function baseContext(
  overrides: Partial<AgentProviderContext> = {},
): AgentProviderContext {
  return {
    systemPrompt: "",
    instanceId: "instance-1",
    harnessId: formatMausbotHarnessId("bot-1"),
    runId: "run-1234567890123456",
    sessionId: "session-1",
    conversationId: "conversation-1",
    tools: { catalog: [], execute: async () => ({}) },
    ...overrides,
  };
}

function message(
  id: string,
  role: "user" | "bot",
  text: string,
  extra: Partial<MausbotMessage> = {},
): MausbotMessage {
  return {
    key: id,
    id,
    role,
    kind: "text",
    text,
    at: "2026-12-21T00:00:00.000Z",
    ...extra,
  };
}

function fakeSession(options: {
  bot: MausbotBot;
  initialMessages?: MausbotMessage[];
  onSend?: (state: FakeState) => void;
  jobState?: string | null;
}): {
  client: MausbotClient;
  state: FakeState;
} {
  const state: FakeState = {
    bot: { ...options.bot },
    messages: [...(options.initialMessages ?? [])],
    sent: [],
    interrupted: [],
    pollsAfterSend: 0,
    jobState: options.jobState ?? null,
    onSend: options.onSend,
  };
  const session: MausbotSession = {
    async listBots() {
      if (state.sent.length > 0) {
        state.pollsAfterSend += 1;
        state.onSend?.(state);
      }
      return [{ ...state.bot }];
    },
    async getThreadMessages() {
      return state.messages.map((item) => ({ ...item }));
    },
    async getThreadJobState() {
      return state.jobState;
    },
    async sendBotMessage(input) {
      state.sent.push(input);
      state.messages.push(
        message(`user-${state.sent.length}`, "user", input.text),
      );
    },
    async interruptBot(input) {
      state.interrupted.push(input);
    },
  };
  const client: MausbotClient = {
    listAgents: async () => [{ ...state.bot }],
    connect: async () => session,
  };
  return { client, state };
}

interface FakeState {
  bot: MausbotBot;
  messages: MausbotMessage[];
  sent: Array<{
    botId: string;
    text: string;
    threadId: string;
    sendId: string;
  }>;
  interrupted: Array<{ botId: string; threadId: string }>;
  pollsAfterSend: number;
  jobState: string | null;
  onSend?: ((state: FakeState) => void) | undefined;
}

const BOT: MausbotBot = {
  id: "bot-1",
  name: "Lead",
  title: "负责人",
  description: "",
  threadId: "task-1",
  busy: true,
  activity: "working",
};

async function collect(
  stream: AsyncIterable<{ type: string }>,
): Promise<Array<Record<string, unknown>>> {
  const events: Array<Record<string, unknown>> = [];
  for await (const event of stream)
    events.push(event as Record<string, unknown>);
  return events;
}

describe("MausBot 智能体驱动", () => {
  it("harnessId 解析驱动前缀后的 Bot id", () => {
    expect(parseMausbotBotId("mausbot:bot-1")).toBe("bot-1");
    expect(parseMausbotBotId("mausbot:")).toBeNull();
    expect(parseMausbotBotId("first-party")).toBeNull();
  });

  it("发送消息并等待整轮完成，只回写本轮新增的 Bot 正文", async () => {
    const { client, state } = fakeSession({
      bot: BOT,
      initialMessages: [
        message("old-user", "user", "历史"),
        message("old-bot", "bot", "旧回复"),
      ],
      onSend(current) {
        if (current.pollsAfterSend >= 2) {
          current.bot = { ...current.bot, busy: false, activity: "idle" };
          current.messages = [
            ...current.messages,
            message("new-bot", "bot", "交付完成"),
          ];
        }
      },
    });
    const provider = createMausbotHarnessProvider({
      client,
      pollIntervalMs: 1,
    });
    const context = baseContext();
    const session = await provider.open(context);
    const events = await collect(
      session.stream({ messages: [{ content: "请整理交付物" }] }),
    );

    expect(events.map((event) => event.type)).toEqual([
      "run.started",
      "message.delta",
      "run.completed",
    ]);
    expect(events[1]).toMatchObject({
      type: "message.delta",
      messageId: "new-bot",
      delta: "交付完成",
    });
    expect(events[2]).toMatchObject({
      type: "run.completed",
      stopReason: "completed",
    });
    expect(state.sent).toEqual([
      {
        botId: "bot-1",
        text: "请整理交付物",
        threadId: "task-1",
        sendId: "kfw_run-1234567890123456",
      },
    ]);
    expect(JSON.stringify(events)).not.toContain("旧回复");
  });

  it("缺少具体 Bot 或找不到 Bot 时给出可读失败", async () => {
    const { client } = fakeSession({ bot: BOT });
    const provider = createMausbotHarnessProvider({ client });
    await expect(
      provider.open(baseContext({ harnessId: "mausbot" })),
    ).rejects.toThrow(/选择具体 Bot/);

    const missingClient: MausbotClient = {
      listAgents: async () => [],
      connect: async () => ({
        listBots: async () => [],
        getThreadMessages: async () => [],
        getThreadJobState: async () => null,
        sendBotMessage: async () => {},
        interruptBot: async () => {},
      }),
    };
    const missing = await createMausbotHarnessProvider({
      client: missingClient,
    }).open(baseContext({ harnessId: "mausbot:missing" }));
    await expect(
      collect(missing.stream({ messages: [{ content: "喂" }] })),
    ).rejects.toThrow(/未找到 Bot：missing/);
  });

  it("Bot 需要人工处理时抛出明确原因而不是空回复", async () => {
    const { client } = fakeSession({
      bot: BOT,
      onSend(current) {
        current.bot = { ...current.bot, busy: false };
      },
      jobState: "needs-input",
    });
    const provider = createMausbotHarnessProvider({
      client,
      pollIntervalMs: 1,
    });
    const session = await provider.open(baseContext());
    await expect(
      collect(session.stream({ messages: [{ content: "需要人点一下" }] })),
    ).rejects.toThrow(/需要人工处理/);
  });

  it("取消时通知 MausBot 中断并产生 run.canceled", async () => {
    const controller = new AbortController();
    const { client, state } = fakeSession({ bot: BOT });
    const provider = createMausbotHarnessProvider({
      client,
      pollIntervalMs: 1,
    });
    const session = await provider.open(
      baseContext({ signal: controller.signal }),
    );
    controller.abort("user_cancelled");
    const events = await collect(
      session.stream({ messages: [{ content: "取消我" }] }),
    );
    expect(events.at(-1)).toMatchObject({
      type: "run.canceled",
      stopReason: "user_cancelled",
    });
    expect(state.sent).toEqual([]);
  });
});
