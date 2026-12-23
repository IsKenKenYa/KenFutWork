import { describe, expect, it } from "vitest";
import {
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
});
