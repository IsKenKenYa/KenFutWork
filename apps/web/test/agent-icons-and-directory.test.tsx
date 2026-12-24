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
  it("为不同 Agent 渲染各自官方图标（内置使用 KenFutWork 品牌标）并在群聊徽标显示成员数", () => {
    render(
      <div>
        <AgentIcon iconKind={inferAgentIconKind("first-party")} />
        <AgentIcon iconKind={inferAgentIconKind("deepseek:default")} />
        <AgentIcon iconKind={inferAgentIconKind("opencode:default")} />
        <AgentIcon iconKind={inferAgentIconKind("command-code:default")} />
        <AgentIcon iconKind={inferAgentIconKind("antigravity:default")} />
        <AgentIcon iconKind={inferAgentIconKind("gemini:default")} />
        <AgentIcon iconKind={inferAgentIconKind("qoder:default")} />
        <AgentIcon iconKind={inferAgentIconKind("cline:default")} />
        <GroupChatBadge adminIconKind="deepseek" memberCount={3} />
      </div>,
    );
    const firstParty = document.querySelector(
      '[data-agent-icon="first-party"]',
    );
    expect(firstParty).not.toBeNull();
    expect(firstParty?.getAttribute("title")).toBe("内置");
    expect(firstParty?.querySelector("img")).not.toBeNull();

    for (const kind of [
      "deepseek",
      "opencode",
      "command-code",
      "antigravity",
      "gemini",
      "qoder",
      "cline",
    ]) {
      const node = document.querySelector(`[data-agent-icon="${kind}"]`);
      expect(node, kind).not.toBeNull();
      expect(node?.querySelector("svg"), kind).not.toBeNull();
    }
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
