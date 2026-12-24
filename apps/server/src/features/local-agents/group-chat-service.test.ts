import { describe, expect, it } from "vitest";
import { createCodeUiConversation } from "../code-ui/conversation.js";
import type { CodeUiSessionRecord } from "../code-ui/repository.js";
import { codeUiTaskMeta } from "../code-ui/task-index.js";
import {
  buildInitialGroupChatState,
  extractMemberMentionsFromText,
  GroupChatError,
  resolveMentionedTargets,
} from "./group-chat-service.js";

const MEMBERS = [
  {
    agentRef: "deepseek:default",
    displayName: "DeepSeek Harness",
    iconKind: "deepseek" as const,
    role: "admin" as const,
  },
  {
    agentRef: "opencode:default",
    displayName: "OpenCode",
    iconKind: "opencode" as const,
    role: "member" as const,
  },
  {
    agentRef: "command-code:default",
    displayName: "Command Code",
    iconKind: "command-code" as const,
    role: "member" as const,
  },
];

describe("group-chat-service mention resolution", () => {
  it("未指定 @成员 时默认路由给管理员", () => {
    expect(
      resolveMentionedTargets({
        members: MEMBERS,
        adminAgentRef: "deepseek:default",
      }),
    ).toEqual(["deepseek:default"]);
  });

  it("显式 @成员 去重并校验归属当前群聊", () => {
    expect(
      resolveMentionedTargets({
        members: MEMBERS,
        adminAgentRef: "deepseek:default",
        mentions: [
          "opencode:default",
          "opencode:default",
          "command-code:default",
        ],
      }),
    ).toEqual(["opencode:default", "command-code:default"]);

    expect(() =>
      resolveMentionedTargets({
        members: MEMBERS,
        adminAgentRef: "deepseek:default",
        mentions: ["codex:default"],
      }),
    ).toThrow(GroupChatError);
  });

  it("从正文中按展示名或 agentRef 提取 @成员", () => {
    expect(
      extractMemberMentionsFromText(
        "请 @OpenCode 写代码，让 @command-code:default 做检查",
        MEMBERS,
      ),
    ).toEqual(["opencode:default", "command-code:default"]);
  });

  it("buildInitialGroupChatState 生成可被 Code UI 恢复的合法根快照", () => {
    const sessionId = "11111111-1111-4111-8111-111111111111";
    const projectId = "22222222-2222-4222-8222-222222222222";
    const state = buildInitialGroupChatState({
      sessionId,
      workspacePath: "D:\\workspace\\test",
      projectId,
      title: "开发",
    });
    expect(state.version).toBe(1);
    const rootSnapshot = state.snapshots.find(
      (item) => item.sessionId === sessionId,
    );
    expect(rootSnapshot).toBeTruthy();
    expect(rootSnapshot?.meta.title).toBe("开发");
    expect(rootSnapshot?.meta.titleSource).toBe("custom");
    const restored = createCodeUiConversation({
      sessionId,
      workspacePath: "D:\\workspace\\test",
      config: rootSnapshot!.config,
      state,
      taskControl: { projectId, branchGeneration: 1 },
    });
    expect(restored.getSnapshot().meta.title).toBe("开发");
  });

  it("codeUiTaskMeta 排除 group 群聊会话避免重复进入普通项目任务列表", () => {
    const sessionId = "11111111-1111-4111-8111-111111111111";
    const projectId = "22222222-2222-4222-8222-222222222222";
    const state = buildInitialGroupChatState({
      sessionId,
      workspacePath: "D:\\workspace\\test",
      projectId,
      title: "开发",
    });
    const record = {
      id: sessionId,
      instance_id: "inst-1",
      project_id: projectId,
      root_directory: "D:\\workspace\\test",
      additional_directories: [],
      sandbox_mode: "workspace-write",
      scope_generation: 1,
      branch_generation: 1,
      execution_state: "ready",
      chat_session_id: sessionId,
      root_session_id: sessionId,
      parent_session_id: null,
      parent_tool_call_id: null,
      conversation_kind: "group",
      state,
      revision: 0,
      active_run_id: null,
      archived: false,
      pinned: false,
      pin_revision: 0,
      unread_at: null,
      last_unread_at: 0,
      created_at: "2026-12-24T08:00:00.000Z",
      updated_at: "2026-12-24T08:00:00.000Z",
      deleted_at: null,
    } satisfies CodeUiSessionRecord;
    expect(codeUiTaskMeta(record, "D:\\workspace\\test")).toBeNull();
  });
});
