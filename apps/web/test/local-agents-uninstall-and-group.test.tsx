import "@testing-library/jest-dom/vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type {
  GroupMember,
  RegisteredHarnessProviderSummary,
} from "@kenfutwork/shared";
import { COMPONENT_THEMES, ThemeComponentsContext } from "@kenfutwork/ui";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type {
  AssistantTextRow,
  ReasoningRow,
  UserInputRow,
} from "@zcode/shared/zcode-protocol-v4";
import { parseMentionMarkdown } from "@zui/mentions/mentionMarkdown";
import { ConversationUserInputContent } from "@zui/v4/ConversationUserInputContent";
import { buildConversationTurnWorkSegments } from "@zui/v4/conversationTurnWorkSegments";
import { afterEach, describe, expect, it, vi } from "vitest";
import { GroupChatCreateDialog } from "@/components/workbench/zcode/host/GroupChatCreateDialog";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("智能体团队与卸载后保留历史 UI 校验", () => {
  it("新建群聊只显示可选成员，切换控件后保留名称与所选成员", async () => {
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
    const dialog = (
      <GroupChatCreateDialog
        open
        agents={agents}
        onClose={() => {}}
        onCreated={() => {}}
      />
    );
    const view = render(
      <ThemeComponentsContext value={{}}>{dialog}</ThemeComponentsContext>,
    );
    // 弹窗在侧栏滚动区域外显示，否则中心位置的控件会被判定为不可见。
    expect(view.container).not.toContainElement(
      screen.getByRole("dialog", { name: "新建群聊" }),
    );
    expect(screen.getByText("内置")).toBeTruthy();
    expect(screen.getByText("DeepSeek Harness")).toBeTruthy();
    expect(screen.queryByText("Pi")).toBeNull();
    expect(screen.queryByText("GitHub Copilot")).toBeNull();
    const user = userEvent.setup();
    const title = () => screen.getByRole("textbox", { name: "群聊名称" });
    const member = () => screen.getByRole("checkbox", { name: /内置/ });
    expect(member()).toBeInstanceOf(HTMLInputElement);
    await user.type(title(), "方案讨论");
    await user.click(screen.getByText("内置"));
    expect(member()).toBeChecked();
    const glass = COMPONENT_THEMES.find((item) => item.id === "liquid-glass");
    if (!glass) throw new Error("未登记液态玻璃");
    view.rerender(
      <ThemeComponentsContext value={await glass.load()}>
        {dialog}
      </ThemeComponentsContext>,
    );
    expect(title()).toHaveValue("方案讨论");
    expect(title().parentElement).toHaveAttribute("data-glass-host");
    expect(member().querySelector("canvas[data-glass-control]")).not.toBeNull();
    expect(member()).toBeChecked();
    view.rerender(
      <ThemeComponentsContext value={{}}>{dialog}</ThemeComponentsContext>,
    );
    expect(member()).toBeInstanceOf(HTMLInputElement);
    expect(member()).toBeChecked();
    expect(title()).toHaveValue("方案讨论");
    member().focus();
    await user.keyboard(" ");
    expect(member()).not.toBeChecked();
  });

  it("新建群聊弹窗允许选择可切换 KenFutWork 模型的待登录智能体并在创建前自动切为内置模型", async () => {
    const user = userEvent.setup();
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
        binaryPath: "C:\\Tools\\pi.cmd",
        authMode: "native",
        authModes: ["native", "host-provider"],
        capabilities: {
          context: "host",
          compaction: false,
          branch: true,
          subagents: false,
          nativeTools: false,
        },
      },
      {
        id: "command-code:default",
        agentRef: "command-code:default",
        providerId: "command-code",
        displayName: "Command Code",
        iconKind: "command-code",
        available: false,
        binaryPath: "D:\\nvm\\v22.20.0\\command-code.cmd",
        authMode: "native",
        authModes: ["native"],
        capabilities: {
          context: "host",
          compaction: false,
          branch: true,
          subagents: false,
          nativeTools: true,
        },
      },
    ];

    const calls: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        calls.push(`${init?.method ?? "GET"} ${url}`);
        if (
          url.includes("/api/instance/settings") &&
          init?.method === "PATCH"
        ) {
          return new Response(JSON.stringify({ settings: {} }), {
            status: 200,
            headers: { "content-type": "application/json" },
          });
        }
        if (url.includes("/api/instance/settings")) {
          return new Response(
            JSON.stringify({
              settings: {
                defaultModel: "aiping:GLM-5.3-Flash",
                cliDriverPreferences: {},
              },
            }),
            { status: 200, headers: { "content-type": "application/json" } },
          );
        }
        if (url.includes("/api/provider-instances")) {
          return new Response(
            JSON.stringify({
              instances: [
                {
                  id: "aiping",
                  scope: "local",
                  name: "AiPing",
                  protocol: "openai-compatible",
                  baseUrl: "https://www.aiping.cn/api/v1",
                  configRevision: 1,
                  headerKeys: [],
                  enabled: true,
                  hasCredential: true,
                  models: [
                    {
                      id: "GLM-5.3-Flash",
                      name: "GLM-5.3-Flash",
                      capability: "chat",
                      enabled: true,
                    },
                  ],
                },
              ],
            }),
            { status: 200, headers: { "content-type": "application/json" } },
          );
        }
        if (url.includes("/api/instance/harness-providers")) {
          return new Response(JSON.stringify({ providers: agents }), {
            status: 200,
            headers: { "content-type": "application/json" },
          });
        }
        if (url.includes("/api/group-chats") && init?.method === "POST") {
          return new Response(
            JSON.stringify({
              id: "00000000-0000-4000-8000-000000000099",
              projectId: "00000000-0000-4000-8000-000000000098",
              title: "Pi 联调群",
              conversationKind: "group",
              agentRef: null,
              groupAdminAgentRef: "first-party",
              groupMembers: [
                {
                  agentRef: "first-party",
                  displayName: "内置",
                  iconKind: "first-party",
                  role: "admin",
                },
                {
                  agentRef: "pi-rpc",
                  displayName: "Pi",
                  iconKind: "pi",
                  role: "member",
                },
              ],
              updatedAt: "2026-12-30T00:00:00.000Z",
            }),
            { status: 200, headers: { "content-type": "application/json" } },
          );
        }
        return new Response(JSON.stringify({}), { status: 200 });
      }),
    );

    const onCreated = vi.fn();
    render(
      <GroupChatCreateDialog
        open
        agents={agents}
        onClose={() => {}}
        onCreated={onCreated}
      />,
    );
    expect(screen.getByText("内置")).toBeTruthy();
    expect(screen.getByText("Pi")).toBeTruthy();
    expect(screen.getByText("待登录 · 可切内置模型")).toBeTruthy();
    expect(screen.queryByText("Command Code")).toBeNull();

    await user.type(screen.getByPlaceholderText("群聊名称"), "Pi 联调群");
    const checkboxes = screen.getAllByRole("checkbox");
    const firstBox = checkboxes[0];
    const secondBox = checkboxes[1];
    if (!firstBox || !secondBox) throw new Error("缺少成员复选框");
    await user.click(firstBox);
    await user.click(secondBox);
    expect(screen.getByText("创建时切为内置模型")).toBeTruthy();

    await user.click(screen.getByRole("button", { name: "创建群聊" }));
    await waitFor(() => expect(onCreated).toHaveBeenCalledTimes(1));
    const patchIdx = calls.findIndex(
      (c) => c.startsWith("PATCH ") && c.includes("/api/instance/settings"),
    );
    const postIdx = calls.findIndex(
      (c) => c.startsWith("POST ") && c.includes("/api/group-chats"),
    );
    expect(patchIdx).toBeGreaterThan(-1);
    expect(postIdx).toBeGreaterThan(patchIdx);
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

  it("群聊同一轮次内多位成员的最终正文均保持外置可见，仅思考与工具行进入折叠历史", () => {
    const userRow: UserInputRow = {
      kind: "userInput",
      rowId: 1,
      turnId: "turn-group-1",
      createdAt: 1000,
      createdAtSeq: 1,
      origin: "realUser",
      text: "@内置 @DeepSeek Harness 打个招呼",
    };
    const builtinReply: AssistantTextRow = {
      kind: "assistantText",
      rowId: 2,
      turnId: "turn-group-1",
      createdAt: 1100,
      createdAtSeq: 2,
      state: "complete",
      text: "内置：你好！我在。",
      sender: {
        agentRef: "first-party",
        displayName: "内置",
        iconKind: "first-party",
      },
    };
    const deepseekThinking: ReasoningRow = {
      kind: "reasoning",
      rowId: 3,
      turnId: "turn-group-1",
      createdAt: 1200,
      createdAtSeq: 3,
      state: "complete",
      text: "准备简短问候",
      sender: {
        agentRef: "deepseek:default",
        displayName: "DeepSeek Harness",
        iconKind: "deepseek",
      },
    };
    const deepseekReply: AssistantTextRow = {
      kind: "assistantText",
      rowId: 4,
      turnId: "turn-group-1",
      createdAt: 1300,
      createdAtSeq: 4,
      state: "complete",
      text: "你好，我是 DeepSeek Harness！",
      sender: {
        agentRef: "deepseek:default",
        displayName: "DeepSeek Harness",
        iconKind: "deepseek",
      },
    };

    const [segment] = buildConversationTurnWorkSegments({
      key: "turn-group-1",
      orderedRows: [userRow, builtinReply, deepseekThinking, deepseekReply],
      assistantTailRows: [],
      latestAssistantTextRow: deepseekReply,
      isRunning: false,
      isLastTurn: true,
      isInterrupted: false,
      forceOpenHistory: false,
      timelineOnly: false,
    });

    expect(segment).toBeDefined();
    // 只有思考行进入折叠历史，内置的正式回复不能被埋进「已工作」折叠区
    expect(segment?.assistantHistoryRows.map((row) => row.rowId)).toEqual([3]);
    const visibleTextIds = (segment?.flowItems ?? [])
      .filter((item) => item.kind === "assistantText")
      .map((item) => item.row.rowId);
    expect(visibleTextIds).toEqual([2, 4]);
  });

  it("群聊成员若在工具调用前有中间正文，只保留该成员的最终正文外置；单聊仍按单锚点折叠中间正文", () => {
    const memberIntermediate: AssistantTextRow = {
      kind: "assistantText",
      rowId: 10,
      turnId: "turn-group-2",
      createdAt: 2000,
      createdAtSeq: 10,
      state: "complete",
      text: "先查一下目录",
      sender: {
        agentRef: "opencode:default",
        displayName: "OpenCode",
        iconKind: "opencode",
      },
    };
    const memberFinal: AssistantTextRow = {
      kind: "assistantText",
      rowId: 11,
      turnId: "turn-group-2",
      createdAt: 2100,
      createdAtSeq: 11,
      state: "complete",
      text: "OpenCode 最终结论",
      sender: {
        agentRef: "opencode:default",
        displayName: "OpenCode",
        iconKind: "opencode",
      },
    };
    const peerFinal: AssistantTextRow = {
      kind: "assistantText",
      rowId: 12,
      turnId: "turn-group-2",
      createdAt: 2200,
      createdAtSeq: 12,
      state: "complete",
      text: "内置最终结论",
      sender: {
        agentRef: "first-party",
        displayName: "内置",
        iconKind: "first-party",
      },
    };

    const [groupSegment] = buildConversationTurnWorkSegments({
      key: "turn-group-2",
      orderedRows: [memberIntermediate, memberFinal, peerFinal],
      assistantTailRows: [],
      latestAssistantTextRow: peerFinal,
      isRunning: false,
      isLastTurn: true,
      isInterrupted: false,
      forceOpenHistory: false,
      timelineOnly: false,
    });
    expect(groupSegment?.assistantHistoryRows.map((row) => row.rowId)).toEqual([
      10,
    ]);
    expect(
      (groupSegment?.flowItems ?? [])
        .filter((item) => item.kind === "assistantText")
        .map((item) => item.row.rowId),
    ).toEqual([11, 12]);

    // 单聊（无 sender）保持原有行为：中间正文收进折叠历史，只外置最终一条
    const singleIntermediate: AssistantTextRow = {
      kind: "assistantText",
      rowId: 20,
      turnId: "turn-single-1",
      createdAt: 3000,
      createdAtSeq: 20,
      state: "complete",
      text: "正在处理中...",
    };
    const singleFinal: AssistantTextRow = {
      kind: "assistantText",
      rowId: 21,
      turnId: "turn-single-1",
      createdAt: 3100,
      createdAtSeq: 21,
      state: "complete",
      text: "处理完成。",
    };
    const [singleSegment] = buildConversationTurnWorkSegments({
      key: "turn-single-1",
      orderedRows: [singleIntermediate, singleFinal],
      assistantTailRows: [],
      latestAssistantTextRow: singleFinal,
      isRunning: false,
      isLastTurn: true,
      isInterrupted: false,
      forceOpenHistory: false,
      timelineOnly: false,
    });
    expect(singleSegment?.assistantHistoryRows.map((row) => row.rowId)).toEqual(
      [20],
    );
    expect(
      (singleSegment?.flowItems ?? [])
        .filter((item) => item.kind === "assistantText")
        .map((item) => item.row.rowId),
    ).toEqual([21]);
  });

  it("群聊输入框关闭通用 @ 文件提及面板，避免与群聊成员候选弹层重叠", () => {
    const source = readFileSync(
      resolve(
        process.cwd(),
        "src/components/workbench/zcode/v4/ConversationComposer.tsx",
      ),
      "utf8",
    );
    expect(source).toContain("enableMentionPanel={!activeGroupChat}");
    expect(source).toContain("showMentionButton={!activeGroupChat}");
  });

  it("智能体团队配置弹窗对不支持模型接管的驱动展示明确原因说明", () => {
    const panelJs = readFileSync(
      resolve(process.cwd(), "../../plugins/local-agents/assets/panel.js"),
      "utf8",
    );
    expect(panelJs).toContain(
      "该智能体上游协议暂不支持跳过登录由 KenFutWork 接管模型",
    );
  });

  it("群聊消息气泡完整解析中文与多词 @成员名，不再截断 @DeepSeek Harness 或漏掉 @内置", () => {
    const members: GroupMember[] = [
      {
        agentRef: "first-party",
        displayName: "内置",
        iconKind: "first-party",
        role: "admin",
      },
      {
        agentRef: "deepseek:default",
        displayName: "DeepSeek Harness",
        iconKind: "deepseek",
        role: "member",
      },
      {
        agentRef: "opencode:default",
        displayName: "OpenCode",
        iconKind: "opencode",
        role: "member",
      },
    ];

    // 正常路径：中文 + 多词英文名
    const parsed = parseMentionMarkdown(
      "@内置 @DeepSeek Harness 请各自只回复一句确认",
      { groupMembers: members },
    );
    expect(parsed).toEqual([
      {
        type: "groupMember",
        label: "内置",
        agentRef: "first-party",
        iconKind: "first-party",
      },
      { type: "text", text: " " },
      {
        type: "groupMember",
        label: "DeepSeek Harness",
        agentRef: "deepseek:default",
        iconKind: "deepseek",
      },
      { type: "text", text: " 请各自只回复一句确认" },
    ]);

    // 边界：大小写不敏感、紧跟中文标点/中文正文、不误伤邮箱与更长 ASCII 词
    const boundary = parseMentionMarkdown(
      "mail@deepseek harness 跳过；@deepseek harness，请看 @DeepSeekFoo 和 @OpenCode请回答",
      { groupMembers: members },
    );
    expect(boundary.filter((part) => part.type === "groupMember")).toEqual([
      {
        type: "groupMember",
        label: "DeepSeek Harness",
        agentRef: "deepseek:default",
        iconKind: "deepseek",
      },
      {
        type: "groupMember",
        label: "OpenCode",
        agentRef: "opencode:default",
        iconKind: "opencode",
      },
    ]);

    // 真实气泡渲染：两个成员都带品牌图标与完整名称，不再出现孤立的 Harness
    const { container } = render(
      <ConversationUserInputContent
        text="@内置 @DeepSeek Harness 请各自只回复一句确认"
        groupMembers={members}
      />,
    );
    const builtinBadge = container.querySelector(
      '[data-group-member-mention="first-party"]',
    );
    const deepseekBadge = container.querySelector(
      '[data-group-member-mention="deepseek:default"]',
    );
    expect(builtinBadge?.textContent).toBe("@内置");
    expect(deepseekBadge?.textContent).toBe("@DeepSeek Harness");
    expect(
      builtinBadge?.querySelector('[data-agent-icon="first-party"]'),
    ).not.toBeNull();
    expect(
      deepseekBadge?.querySelector('[data-agent-icon="deepseek"]'),
    ).not.toBeNull();
    expect(container.textContent).toBe(
      "@内置 @DeepSeek Harness 请各自只回复一句确认",
    );
  });
});
