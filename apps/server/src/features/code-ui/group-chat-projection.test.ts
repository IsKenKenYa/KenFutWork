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
import { createCodeUiHostRpcDispatcher } from "./host-rpc-dispatcher.js";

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

  it("attachGroupRun 将管理员派发的成员 Run 挂到当前活跃轮次，并保留重叠轮次全部 activeWorks", () => {
    const host = createCodeUiConversation({
      sessionId: "group-attach",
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
    const adminSender = {
      agentRef: "deepseek:default",
      displayName: "DeepSeek",
      iconKind: "deepseek" as const,
    };
    const workerSender = {
      agentRef: "opencode:default",
      displayName: "OpenCode",
      iconKind: "opencode" as const,
    };
    host.recordGroupMessage({
      turnId: "turn-1",
      text: "请协同排查",
      runIds: ["run-admin"],
      runSenders: { "run-admin": adminSender },
    });
    const attachedTurnId = host.attachGroupRun({
      runId: "run-worker",
      sender: workerSender,
    });
    expect(attachedTurnId).toBe("turn-1");

    // 连续追加第 2 轮时不得覆盖第 1 轮仍在跑的 activeWorks
    host.recordGroupMessage({
      turnId: "turn-2",
      text: "顺便看看日志",
      runIds: ["run-2"],
      runSenders: { "run-2": adminSender },
    });
    expect(
      host
        .getSnapshot()
        .control.activeWorks.map((item) => item.foregroundExecutionId),
    ).toEqual(["run-admin", "run-worker", "run-2"]);

    // 管理员先完成，被派发的后台成员继续产出思考与文本并带署名，直到全部完成才结算
    host.recordGroupEvent("turn-1", {
      type: "run.completed",
      runId: "run-admin",
      stopReason: "completed",
      timestamp: new Date(1_700_000_001_000).toISOString(),
    });
    expect(host.getSnapshot().control.phase).toBe("running");

    host.recordGroupEvent("turn-1", {
      type: "thinking.delta",
      runId: "run-worker",
      messageId: "m-w",
      delta: "检查配置中",
      timestamp: new Date(1_700_000_001_500).toISOString(),
    });
    host.recordGroupEvent("turn-1", {
      type: "message.delta",
      runId: "run-worker",
      messageId: "m-w",
      delta: "OpenCode 已完成子任务。",
      timestamp: new Date(1_700_000_002_000).toISOString(),
    });
    host.recordGroupEvent("turn-1", {
      type: "run.completed",
      runId: "run-worker",
      stopReason: "completed",
      timestamp: new Date(1_700_000_002_500).toISOString(),
    });
    host.recordGroupEvent("turn-2", {
      type: "run.canceled",
      runId: "run-2",
      stopReason: "user_cancelled",
      timestamp: new Date(1_700_000_003_000).toISOString(),
    });

    const snap = host.getSnapshot();
    expect(snap.control.phase).toBe("completedInterrupted");
    expect(snap.control.activeWorks).toEqual([]);
    const reasoningRow = snap.rows.window.find((r) => r.kind === "reasoning");
    expect(reasoningRow).toMatchObject({
      sender: workerSender,
      state: "complete",
    });
    const workerReply = snap.rows.window.find(
      (r) => r.kind === "assistantText" && r.text.includes("已完成子任务"),
    );
    expect(workerReply).toMatchObject({
      sender: workerSender,
      state: "complete",
    });
  });

  it("dispatch_group_member 派发成员与 DELETE 删除群聊分别正确投影与停止运行", async () => {
    const app = Fastify();
    const capabilities = new CapabilityRegistryImpl();
    const tools = new ToolRegistryImpl(new AgentRunEventBus());
    const groupId = "33333333-3333-4333-8333-333333333333";
    const attachedCalls: Array<{ runId: string; sender?: unknown }> = [];
    const projectedEvents: Array<{
      turnId: string;
      type: string;
      sender?: unknown;
    }> = [];
    const stoppedConversations: string[] = [];
    let latestEventSink: ((event: unknown) => Promise<void>) | undefined;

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
                project_id: "44444444-4444-4444-8444-444444444444",
                state: { title: "协作群" },
                conversation_kind: "group",
                agent_ref: "deepseek:default",
                group_admin_agent_ref: "deepseek:default",
                group_members: [
                  {
                    agentRef: "deepseek:default",
                    displayName: "DeepSeek",
                    iconKind: "deepseek",
                    role: "admin",
                  },
                  {
                    agentRef: "first-party",
                    displayName: "内置",
                    iconKind: "first-party",
                    role: "member",
                  },
                ],
                updated_at: "2026-12-30T07:00:00.000Z",
              };
            }
            if (
              sql.includes("insert into public.group_chat_dispatch_receipts")
            ) {
              return {
                message_id: "msg-del-1",
                send_id: "send-del-1",
                fingerprint: "fp",
                targets: ["first-party"],
              };
            }
            if (sql.includes("update public.code_ui_sessions")) {
              return { id: groupId };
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
              projectId: "44444444-4444-4444-8444-444444444444",
              rootDirectory: "/tmp/repo",
              additionalDirectories: [],
              sandboxMode: "workspace-write",
              generation: 1,
            }),
          }),
          describe: () => ({
            instanceId: "inst-1",
            taskId: groupId,
            projectId: "44444444-4444-4444-8444-444444444444",
            rootDirectory: "/tmp/repo",
            additionalDirectories: [],
            sandboxMode: "workspace-write",
            generation: 1,
          }),
        }),
      },
      codeUi: {
        readGroupChatHistory: async () => "",
        resolveGroupMemberModel: async () => ({
          model: "prov-1:gpt-5",
          modelInvocation: {
            providerId: "prov-1",
            modelId: "gpt-5",
            configRevision: 1,
          },
        }),
        attachGroupChatRun: async (
          _actor: unknown,
          _sessionId: string,
          payload: { runId: string; sender?: unknown },
        ) => {
          attachedCalls.push(payload);
          return "turn-active-1";
        },
        recordGroupChatRunEvent: async (
          _actor: unknown,
          _sessionId: string,
          turnId: string,
          event: { type: string; sender?: unknown },
        ) => {
          projectedEvents.push({
            turnId,
            type: event.type,
            ...(event.sender ? { sender: event.sender } : {}),
          });
        },
      },
      agentRuns: {
        createRun: (
          _input: Record<string, unknown>,
          opts: { eventSink?: (event: unknown) => Promise<void> },
        ) => {
          latestEventSink = opts.eventSink;
          return {
            runId: "run-delegated-1",
            sessionId: groupId,
            conversationId: groupId,
            status: "accepted",
          };
        },
        async *streamRun(runId: string) {
          const ts = new Date().toISOString();
          const delta = {
            type: "message.delta",
            runId,
            messageId: "m-d1",
            delta: "子成员已回复",
            timestamp: ts,
          };
          await latestEventSink?.(delta);
          yield delta;
          const done = {
            type: "run.completed",
            runId,
            stopReason: "completed",
            timestamp: ts,
          };
          await latestEventSink?.(done);
          yield done;
        },
        cancelRun: () => {},
        cancelRunsForConversation: async (convId: string) => {
          stoppedConversations.push(convId);
        },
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

    const scopeHandle = await (
      services.executionScopes as { openTask: () => Promise<unknown> }
    ).openTask();
    const resolvedTools = tools.resolveRunTools({
      preset: "code",
      backendFactory: (() => ({})) as never,
      scopeHandle: scopeHandle as never,
      delegationDepth: 0,
    });
    const dispatchTool = resolvedTools.find(
      (item) => item.name === "dispatch_group_member",
    );
    expect(dispatchTool).toBeDefined();
    if (!dispatchTool) throw new Error("missing dispatch_group_member");
    const result = (await dispatchTool.execute(
      { agentRef: "first-party", prompt: "请检查状态" },
      {
        actor: { instanceId: "inst-1", accessClientId: "client-1" },
        scopeHandle: scopeHandle as never,
        delegationDepth: 0,
      } as never,
    )) as { dispatched: boolean; reply?: string };
    expect(result.dispatched).toBe(true);
    expect(result.reply).toBe("子成员已回复");
    expect(attachedCalls).toEqual([
      {
        runId: "run-delegated-1",
        sender: {
          agentRef: "first-party",
          displayName: "内置",
          iconKind: "first-party",
        },
      },
    ]);
    expect(projectedEvents).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          turnId: "turn-active-1",
          type: "message.delta",
          sender: expect.objectContaining({ agentRef: "first-party" }),
        }),
        expect.objectContaining({
          turnId: "turn-active-1",
          type: "run.completed",
        }),
      ]),
    );

    const delRes = await app.inject({
      method: "DELETE",
      url: `/api/group-chats/${groupId}`,
    });
    expect(delRes.statusCode).toBe(200);
    expect(stoppedConversations).toEqual([groupId]);
    await app.close();
  });

  it("Code UI stop 命令在群聊中取消全部并发成员 Run 并结算所有 groupTurns", async () => {
    const groupId = "55555555-5555-4555-8555-555555555555";
    const projectId = "66666666-6666-4666-8666-666666666666";
    const initialHost = createCodeUiConversation({
      sessionId: groupId,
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
    initialHost.recordGroupMessage({
      turnId: "turn-stop-1",
      text: "并行干活",
      runIds: ["run-m1", "run-m2"],
    });
    let currentState = initialHost.exportState();
    let currentActiveRunId: string | null = "run-m1";
    const rootRecord = () => ({
      id: groupId,
      instance_id: "inst-1",
      project_id: projectId,
      root_directory: "/tmp/repo",
      additional_directories: [],
      sandbox_mode: "workspace-write" as const,
      scope_generation: 1,
      branch_generation: 1,
      execution_state: "ready" as const,
      chat_session_id: groupId,
      root_session_id: groupId,
      parent_session_id: null,
      parent_tool_call_id: null,
      conversation_kind: "group" as const,
      state: currentState,
      revision: 3,
      active_run_id: currentActiveRunId,
      archived: false,
      pinned: false,
      pin_revision: 0,
      unread_at: null,
      last_unread_at: 0,
      created_at: "2026-12-30T00:00:00.000Z",
      updated_at: "2026-12-30T00:00:00.000Z",
      deleted_at: null,
    });
    const canceledRunIds: string[] = [];
    const refreshed: Array<{ path: string; projectId: string }> = [];
    const dispatcher = createCodeUiHostRpcDispatcher({
      goals: undefined,
      stoppingCommands: new Map(),
      deps: {
        agentRuns: {
          cancelRunAndWait: async (runId: string) => {
            canceledRunIds.push(runId);
          },
        },
        repository: {
          applyScopeCommand: async (
            _inst: string,
            _env: unknown,
            _fp: string,
            change: (root: unknown) => Promise<void>,
            decide: (root: unknown) => { ack: unknown },
          ) => {
            const root = rootRecord();
            await change(root);
            return decide(rootRecord()).ack;
          },
          appendEvent: async (
            _inst: string,
            _id: string,
            _ev: unknown,
            mutate: (current: unknown) => {
              state: typeof currentState;
              activeRunId: string | null;
            },
          ) => {
            const next = mutate(rootRecord());
            currentState = next.state;
            currentActiveRunId = next.activeRunId;
            return true;
          },
        },
      },
      loadConversation: async () => ({
        instanceId: "inst-1",
        entry: rootRecord(),
        root: rootRecord(),
        project: { projectId, path: "/tmp/repo" },
      }),
      refreshTaskProjection: async (
        _inst: string,
        path: string,
        projId: string,
      ) => {
        refreshed.push({ path, projectId: projId });
      },
    } as never);

    const stopResult = await dispatcher.stopExecution(
      { instanceId: "inst-1", accessClientId: "client-1" },
      {
        clientId: "client-1",
        commandId: "cmd-stop-1",
        sessionId: groupId,
        type: "stop",
        payload: { expectedForegroundExecutionId: "run-m2" },
        issuedAt: Date.now(),
        taskControl: { projectId, branchGeneration: 1 },
      },
    );
    expect(stopResult.result.status).toBe("accepted");
    expect(canceledRunIds.sort()).toEqual(["run-m1", "run-m2"]);
    expect(currentActiveRunId).toBeNull();
    const finalSnap = currentState.snapshots[0];
    expect(finalSnap?.control.phase).toBe("completedInterrupted");
    expect(finalSnap?.control.canStop).toBe(false);
    expect(finalSnap?.control.activeWorks).toEqual([]);
    expect(currentState.groupTurns?.[0]?.activeRunIds).toEqual([]);
    expect(refreshed).toEqual([{ path: "/tmp/repo", projectId }]);
  });
});
