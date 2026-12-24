import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { RegisteredHarnessProviderSummary } from "@kenfutwork/shared";
import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { GroupChatCreateDialog } from "@/components/workbench/zcode/host/GroupChatCreateDialog";

describe("智能体团队与卸载后保留历史 UI 校验", () => {
  it("新建群聊弹窗自动隐藏不可用的 Pi 与 Copilot shim", () => {
    const agents: RegisteredHarnessProviderSummary[] = [
      {
        id: "first-party",
        agentRef: "first-party",
        providerId: "first-party",
        displayName: "内置",
        iconKind: "first-party",
        available: true,
        capabilities: {
          context: "host",
          compaction: true,
          branch: true,
          subagents: true,
          nativeTools: false,
        },
      },
      {
        id: "pi-rpc",
        agentRef: "pi-rpc",
        providerId: "pi-rpc",
        displayName: "Pi",
        iconKind: "pi",
        available: false,
        unavailableReason: "未安装 Pi CLI",
        capabilities: {
          context: "host",
          compaction: false,
          branch: true,
          subagents: false,
          nativeTools: false,
        },
      },
      {
        id: "deepseek:default",
        agentRef: "deepseek:default",
        providerId: "deepseek",
        displayName: "DeepSeek Harness",
        iconKind: "deepseek",
        available: true,
        capabilities: {
          context: "host",
          compaction: false,
          branch: true,
          subagents: false,
          nativeTools: true,
        },
      },
      {
        id: "copilot:default",
        agentRef: "copilot:default",
        providerId: "copilot",
        displayName: "GitHub Copilot",
        iconKind: "copilot",
        available: false,
        unavailableReason:
          "未安装 GitHub Copilot CLI（检测到 VS Code 占位启动器）",
        capabilities: {
          context: "host",
          compaction: false,
          branch: true,
          subagents: false,
          nativeTools: true,
        },
      },
    ];
    render(
      <GroupChatCreateDialog
        open
        agents={agents}
        onClose={() => {}}
        onCreated={() => {}}
      />,
    );
    expect(screen.getByText("内置")).toBeTruthy();
    expect(screen.getByText("DeepSeek Harness")).toBeTruthy();
    expect(screen.queryByText("Pi")).toBeNull();
    expect(screen.queryByText("GitHub Copilot")).toBeNull();
  });

  it("ConversationComposer 在插件卸载/停用时仍读取会话归属真相并禁止续聊", () => {
    const source = readFileSync(
      resolve(
        process.cwd(),
        "src/components/workbench/zcode/v4/ConversationComposer.tsx",
      ),
      "utf8",
    );
    expect(source).toContain("useLocalAgentsPluginStatus");
    expect(source).toContain("localAgentsDisabledForConversation");
    expect(source).toContain('data-testid="local-agents-disabled-notice"');
    expect(source).toContain(
      "智能体团队插件未安装或已停用，仅保留历史记录，无法继续对话。",
    );
    expect(source).not.toContain(
      "if (!sessionId || !localAgentsPluginEnabled)",
    );
  });

  it("GroupChatListSection 在插件卸载/停用后仅保留既有历史群聊并隐藏新建按钮", () => {
    const source = readFileSync(
      resolve(
        process.cwd(),
        "src/components/workbench/zcode/host/GroupChatListSection.tsx",
      ),
      "utf8",
    );
    expect(source).toContain(
      "if (!pluginEnabled && groups.length === 0) return null;",
    );
    expect(source).toContain("{pluginEnabled ? (");
  });
});
