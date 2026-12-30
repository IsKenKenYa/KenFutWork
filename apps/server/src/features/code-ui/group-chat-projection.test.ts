import { LOCAL_AGENTS_PLUGIN_BUNDLE_NAME } from "@kenfutwork/shared";
import Fastify from "fastify";
import { describe, expect, it } from "vitest";
import {
  AgentRunEventBus,
  CapabilityRegistryImpl,
  ToolRegistryImpl,
} from "../../kernel/context.js";
import { createLocalAgentsPlugin } from "../local-agents/plugin.js";
import {
  createCodeUiConversation,
  formatGroupConversationHistory,
} from "./conversation.js";

describe("群聊持久化投影与成员模型解析", () => {
  it("并行多成员轮次互不抢占终态，失败成员保留可读错误，共享历史包含发言者署名", () => {
    const host = createCodeUiConversation({
      sessionId: "group-1",
      workspacePath: "/tmp/repo",
      config: {
        provider: "zcode",
        model: "",
        thought: "",
        followupMode: "queue",
        mode: "build",
        planEnabled: false,
      },
      groupMembers: [
        {
          agentRef: "first-party",
          displayName: "内置",
          iconKind: "first-party",
          role: "admin",
        },
        {
          agentRef: "opencode:default",
          displayName: "OpenCode",
          iconKind: "opencode",
          role: "member",
        },
      ],
      clock: () => 1_700_000_000_000,
    });

    const senderA = {
      agentRef: "first-party",
      displayName: "内置",
      iconKind: "first-party" as const,
    };
    const senderB = {
      agentRef: "opencode:default",
      displayName: "OpenCode",
      iconKind: "opencode" as const,
    };

    host.recordGroupMessage({
      turnId: "turn-1",
      text: "@内置 @OpenCode 协同排查",
      runIds: ["run-a", "run-b"],
      runSenders: {
        "run-a": senderA,
        "run-b": senderB,
      },
      at: 1_700_000_000_000,
    });

    host.recordGroupEvent("turn-1", {
      type: "message.delta",
      runId: "run-a",
      messageId: "m-a",
      sender: senderA,
      delta: "内置成员已完成初步排查。",
      timestamp: new Date(1_700_000_001_000).toISOString(),
    });
    host.recordGroupEvent("turn-1", {
      type: "tool.started",
      runId: "run-b",
      toolCallId: "t-b",
      toolName: "db_query",
      sender: senderB,
      input: { sql: "SELECT 1" },
      timestamp: new Date(1_700_000_001_200).toISOString(),
    });
    host.recordGroupEvent("turn-1", {
      type: "run.completed",
      runId: "run-a",
      stopReason: "completed",
      timestamp: new Date(1_700_000_002_000).toISOString(),
    });

    // 成员 A 完成时，成员 B 仍在运行，整轮不得提前结束。
    const midSnap = host.getSnapshot();
    expect(midSnap.control.phase).toBe("running");
    expect(midSnap.control.activeWorks).toHaveLength(1);
    expect(midSnap.control.activeWorks[0]?.foregroundExecutionId).toBe("run-b");

    // 成员 B 失败：必须保留可读失败行且收敛整轮状态（A 成功、B 失败 => turnHeader completedSuccess，control completedSuccess）。
    host.recordGroupEvent("turn-1", {
      type: "run.failed",
      runId: "run-b",
      error: { code: "run_failed", message: "数据库连接超时" },
      timestamp: new Date(1_700_000_003_000).toISOString(),
    });

    const finalSnap = host.getSnapshot();
    expect(finalSnap.control.phase).toBe("completedSuccess");
    expect(finalSnap.control.activeWorks).toEqual([]);
    const userRow = finalSnap.rows.window.find((r) => r.kind === "userInput");
    expect(userRow?.kind === "userInput" ? userRow.text : "").toBe(
      "@内置 @OpenCode 协同排查",
    );
    const assistantRows = finalSnap.rows.window.filter(
      (r) => r.kind === "assistantText",
    );
    expect(assistantRows).toHaveLength(2);
    expect(assistantRows[0]).toMatchObject({
      state: "complete",
      sender: senderA,
      text: "内置成员已完成初步排查。",
    });
    expect(assistantRows[1]).toMatchObject({
      state: "failed",
      sender: senderB,
      text: "执行失败：数据库连接超时",
    });
    const toolRow = finalSnap.rows.window.find((r) => r.kind === "toolCall");
    expect(toolRow).toMatchObject({
      toolName: "db_query",
      sender: senderB,
      status: "error",
    });

    const history = formatGroupConversationHistory(host.exportState());
    expect(history).toContain("[用户]: @内置 @OpenCode 协同排查");
    expect(history).toContain("[内置]: 内置成员已完成初步排查。");
    expect(history).not.toContain("执行失败：数据库连接超时");
  });

  it("所有成员均失败时将整轮和会话控制面置为 failed / error", () => {
    const host = createCodeUiConversation({
      sessionId: "group-2",
      workspacePath: "/tmp/repo",
      config: {
        provider: "zcode",
        model: "",
        thought: "",
        followupMode: "queue",
        mode: "build",
        planEnabled: false,
      },
      clock: () => 1_700_000_000_000,
    });
    host.recordGroupMessage({
      turnId: "turn-fail",
      text: "测试全失败",
      runIds: ["run-x"],
    });
    host.recordGroupEvent("turn-fail", {
      type: "run.failed",
      runId: "run-x",
      error: { code: "run_failed", message: "未配置模型" },
      timestamp: new Date(1_700_000_001_000).toISOString(),
    });
    const snap = host.getSnapshot();
    expect(snap.control.phase).toBe("error");
    expect(snap.control.lastError?.message).toContain("未配置模型");
    const header = snap.rows.window.find((r) => r.kind === "turnHeader");
    expect(header?.kind === "turnHeader" ? header.state : "").toBe("failed");
  });

  it("成员运行被取消时收敛为 completedInterrupted 并恢复输入路由", () => {
    const host = createCodeUiConversation({
      sessionId: "group-3",
      workspacePath: "/tmp/repo",
      config: {
        provider: "zcode",
        model: "",
        thought: "",
        followupMode: "queue",
        mode: "build",
        planEnabled: false,
      },
      clock: () => 1_700_000_000_000,
    });
    host.recordGroupMessage({
      turnId: "turn-cancel",
      text: "测试停止",
      runIds: ["run-c"],
    });
    host.recordGroupEvent("turn-cancel", {
      type: "message.delta",
      runId: "run-c",
      messageId: "m-c",
      delta: "进行中",
      timestamp: new Date(1_700_000_000_500).toISOString(),
    });
    host.recordGroupEvent("turn-cancel", {
      type: "run.canceled",
      runId: "run-c",
      stopReason: "user_cancelled",
      timestamp: new Date(1_700_000_001_000).toISOString(),
    });
    const snap = host.getSnapshot();
    expect(snap.control.phase).toBe("completedInterrupted");
    expect(snap.control.canStop).toBe(false);
    expect(snap.control.activeWorks).toEqual([]);
    const header = snap.rows.window.find((r) => r.kind === "turnHeader");
    expect(header?.kind === "turnHeader" ? header.state : "").toBe(
      "completedInterrupted",
    );
    const assistant = snap.rows.window.find((r) => r.kind === "assistantText");
    expect(assistant?.kind === "assistantText" ? assistant.state : "").toBe(
      "interrupted",
    );
  });

  it("群聊 dispatchTargets 自动为 first-party 解析宿主模型、注入共享历史并将消息与回复投影到 codeUi", async () => {
    const app = Fastify();
    const capabilities = new CapabilityRegistryImpl();
    const tools = new ToolRegistryImpl(new AgentRunEventBus());
    const groupId = "11111111-1111-4111-8111-111111111111";
    const recordedMessages: Array<{
      turnId: string;
      content: string;
      runIds: readonly string[];
      runSenders?: Record<string, unknown>;
    }> = [];
    const recordedEvents: Array<{
      turnId: string;
      type: string;
      sender?: unknown;
      delta?: string;
    }> = [];
    const createdRuns: Array<{
      input: Record<string, unknown>;
      opts: Record<string, unknown>;
    }> = [];

    const services: Record<string, unknown> = {
      capabilities,
      tools,
      localAccess: {
        authenticate: async () => ({
          instanceId: "inst-1",
          accessClientId: "client-1",
        }),
      },
      localInstance: {
        getContext: async () => ({
          instanceId: "inst-1",
          accessClientId: null,
        }),
      },
      persistence: {
        forInstance: () => ({
          query: async () => [],
          queryOne: async (sql: string) => {
            if (sql.includes("from public.code_ui_sessions")) {
              return {
                id: groupId,
                project_id: "22222222-2222-4222-8222-222222222222",
                state: { title: "协作群" },
                conversation_kind: "group",
                agent_ref: "first-party",
                group_admin_agent_ref: "first-party",
                group_members: [
                  {
                    agentRef: "first-party",
                    displayName: "内置",
                    iconKind: "first-party",
                    role: "admin",
                  },
                  {
                    agentRef: "opencode:default",
                    displayName: "OpenCode",
                    iconKind: "opencode",
                    role: "member",
                  },
                ],
                updated_at: "2026-12-29T07:00:00.000Z",
              };
            }
            if (
              sql.includes("insert into public.group_chat_dispatch_receipts")
            ) {
              return {
                message_id: "msg-grp-1",
                send_id: "send-grp-1",
                fingerprint: "fp",
                targets: ["first-party"],
              };
            }
            return null;
          },
          execute: async () => {},
        }),
      },
      settings: {
        getInstanceSettings: async () => ({
          cliDriverPreferences: {},
          cliDriverProbeCacheTtlMs: 0,
          groupChatMaxActiveMembers: 3,
          agentStreamFlushIntervalMs: 0,
        }),
      },
      modelProviders: { resolveCredentials: async () => null },
      executionScopes: {
        openTask: async () => ({
          role: "main",
          agentId: "main",
          derive: (role: string, agentId?: string) => ({
            role,
            agentId: agentId ?? "worker",
            describe: () => ({
              instanceId: "inst-1",
              taskId: groupId,
              projectId: "22222222-2222-4222-8222-222222222222",
              rootDirectory: "/tmp/repo",
              additionalDirectories: [],
              sandboxMode: "workspace-write",
              generation: 1,
            }),
          }),
          describe: () => ({
            instanceId: "inst-1",
            taskId: groupId,
            projectId: "22222222-2222-4222-8222-222222222222",
            rootDirectory: "/tmp/repo",
            additionalDirectories: [],
            sandboxMode: "workspace-write",
            generation: 1,
          }),
        }),
      },
      codeUi: {
        readGroupChatHistory: async () => "[OpenCode]: 我已完成接口定义。",
        resolveGroupMemberModel: async () => ({
          model: "prov-1:gpt-5",
          modelInvocation: {
            providerId: "prov-1",
            modelId: "gpt-5",
            configRevision: 1,
          },
        }),
        recordGroupChatMessage: async (
          _actor: unknown,
          _sessionId: string,
          payload: {
            turnId: string;
            content: string;
            runIds: readonly string[];
            runSenders?: Record<string, unknown>;
          },
        ) => {
          recordedMessages.push(payload);
        },
        recordGroupChatRunEvent: async (
          _actor: unknown,
          _sessionId: string,
          turnId: string,
          event: { type: string; sender?: unknown; delta?: string },
        ) => {
          recordedEvents.push({
            turnId,
            type: event.type,
            ...(event.sender ? { sender: event.sender } : {}),
            ...(event.delta ? { delta: event.delta } : {}),
          });
        },
      },
      agentRuns: {
        createRun: (
          input: Record<string, unknown>,
          opts: Record<string, unknown>,
        ) => {
          createdRuns.push({ input, opts });
          return {
            runId: "run-fp-1",
            sessionId: groupId,
            conversationId: groupId,
            status: "accepted",
          };
        },
        async *streamRun(runId: string) {
          const opts = createdRuns[0]?.opts as {
            eventSink?: (event: unknown) => Promise<void>;
          };
          const ts = new Date().toISOString();
          const delta = {
            type: "message.delta",
            runId,
            messageId: "m-1",
            delta: "收到 OpenCode 的结果。",
            timestamp: ts,
          };
          await opts.eventSink?.(delta);
          yield delta;
          const done = {
            type: "run.completed",
            runId,
            stopReason: "completed",
            timestamp: ts,
          };
          await opts.eventSink?.(done);
          yield done;
        },
        cancelRun: () => {},
      },
      plugins: {
        readPackageInventory: async () => ({
          rootPath: "/tmp/plugins",
          bundled: [],
          installed: [
            {
              rootPath: "/tmp/plugins/local-agents",
              record: {
                id: "local__kenfutwork-local-agents",
                name: LOCAL_AGENTS_PLUGIN_BUNDLE_NAME,
                enabled: true,
              },
            },
          ],
        }),
      },
    };
    const ctx = {
      app,
      env: {},
      get: (key: string) => services[key],
      tryGet: (key: string) => services[key],
      effect: () => {},
    };
    const plugin = createLocalAgentsPlugin();
    plugin.apply(ctx as never);
    await new Promise((resolve) => setTimeout(resolve, 20));
    plugin.mounted?.(ctx as never);

    const res = await app.inject({
      method: "POST",
      url: `/api/group-chats/${groupId}/messages`,
      payload: { content: "请汇总进展" },
    });
    expect(res.statusCode).toBe(200);
    await new Promise((resolve) => setTimeout(resolve, 50));

    expect(createdRuns).toHaveLength(1);
    expect(createdRuns[0]?.input.model).toBe("prov-1:gpt-5");
    expect(createdRuns[0]?.opts.model).toBe("prov-1:gpt-5");
    expect(String(createdRuns[0]?.opts.roleInstructions)).toContain(
      "[OpenCode]: 我已完成接口定义。",
    );
    expect(recordedMessages).toEqual([
      {
        turnId: "msg-grp-1",
        content: "请汇总进展",
        runIds: ["run-fp-1"],
        runSenders: {
          "run-fp-1": {
            agentRef: "first-party",
            displayName: "内置",
            iconKind: "first-party",
          },
        },
      },
    ]);
    expect(recordedEvents).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          turnId: "msg-grp-1",
          type: "message.delta",
          delta: "收到 OpenCode 的结果。",
          sender: expect.objectContaining({
            agentRef: "first-party",
            displayName: "内置",
          }),
        }),
        expect.objectContaining({
          turnId: "msg-grp-1",
          type: "run.completed",
        }),
      ]),
    );
    await app.close();
  });
});
