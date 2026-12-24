import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { AgentIcon, GroupChatBadge } from "@/components/workbench/agent-icons";
import {
  filterMentionCandidates,
  inferAgentIconKind,
} from "@/lib/agent-directory";

describe("agent-icons & agent-directory", () => {
  it("为不同 Agent 渲染各自图标并在群聊徽标显示成员数", () => {
    render(
      <div>
        <AgentIcon iconKind={inferAgentIconKind("deepseek:default")} />
        <AgentIcon iconKind={inferAgentIconKind("opencode:default")} />
        <AgentIcon iconKind={inferAgentIconKind("command-code:default")} />
        <AgentIcon iconKind={inferAgentIconKind("antigravity:default")} />
        <GroupChatBadge adminIconKind="deepseek" memberCount={3} />
      </div>,
    );
    expect(
      document.querySelector('[data-agent-icon="deepseek"]'),
    ).not.toBeNull();
    expect(
      document.querySelector('[data-agent-icon="opencode"]'),
    ).not.toBeNull();
    expect(
      document.querySelector('[data-agent-icon="command-code"]'),
    ).not.toBeNull();
    expect(
      document.querySelector('[data-agent-icon="antigravity"]'),
    ).not.toBeNull();
    expect(screen.getByText("3")).toBeTruthy();
  });

  it("按名称或标识筛选群聊 @成员 候选", () => {
    const members = [
      {
        agentRef: "opencode:default",
        displayName: "OpenCode",
        iconKind: "opencode" as const,
        role: "member" as const,
      },
      {
        agentRef: "deepseek:default",
        displayName: "DeepSeek Harness",
        iconKind: "deepseek" as const,
        role: "admin" as const,
      },
    ];
    expect(filterMentionCandidates(members, "open")).toHaveLength(1);
    expect(filterMentionCandidates(members, "deep")[0]?.role).toBe("admin");
    expect(filterMentionCandidates(members, "")).toHaveLength(2);
  });

  it("ConversationComposer 已移除独立智能体选择框，并保持群聊 @ 回调声明顺序正确", () => {
    const source = readFileSync(
      resolve(
        process.cwd(),
        "src/components/workbench/zcode/v4/ConversationComposer.tsx",
      ),
      "utf8",
    );
    expect(source).not.toContain("ComposerAgentSelector");
    expect(source).toContain("selectedAgentRef={selectedAgentRef}");
    expect(source).toContain("onSelectAgentRef={handleSelectAgentRef}");
    const inputRefIndex = source.indexOf("const inputApiRef = useRef");
    const updateTextIndex = source.indexOf("const updateText = useCallback");
    const pickMentionIndex = source.indexOf(
      "const handlePickGroupMention = useCallback",
    );
    expect(inputRefIndex).toBeGreaterThan(0);
    expect(updateTextIndex).toBeGreaterThan(0);
    expect(pickMentionIndex).toBeGreaterThan(inputRefIndex);
    expect(pickMentionIndex).toBeGreaterThan(updateTextIndex);
  });
});
