import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { ZCodeIntlProvider } from "../src/components/workbench/zcode/i18n/IntlProvider";
import { TaskActionMenuContent } from "../src/components/workbench/zcode/TaskActionMenuContent";
import { ConversationHeader } from "../src/components/workbench/zcode/v4/ConversationHeader";

afterEach(() => cleanup());

describe("工作台顶栏、群聊样式、非遮挡分支条与轨迹合并回归", () => {
  it("WorkspaceHeaderActionSection 移除分享与帮助按钮，并在右侧接入分支切换与导出", () => {
    const source = readFileSync(
      resolve(
        process.cwd(),
        "src/components/workbench/zcode/WorkspaceHeaderSections/WorkspaceHeaderActionSection.tsx",
      ),
      "utf8",
    );
    expect(source).not.toContain("ConversationShareMenu");
    expect(source).not.toContain("WorkspaceHelpMenuButton");
    expect(source).toContain("SessionBranchTreePopover");
    expect(source).toContain("SessionQueryControls");
    expect(source).toContain("gitBranchName={activeGitBranchName}");

    const paneSource = readFileSync(
      resolve(
        process.cwd(),
        "src/components/workbench/zcode/v4/SessionPane.tsx",
      ),
      "utf8",
    );
    expect(paneSource).not.toContain("<SessionBranchTreePopover");
    expect(paneSource).not.toContain("<SessionQueryControls");
    expect(paneSource).toContain("subscribeSessionBranchSwitched");
  });

  it("TaskActionMenuContent 不再渲染查看调用轨迹与反馈问题", () => {
    render(
      <div>
        <TaskActionMenuContent
          intl={{ formatMessage: ({ id }) => id }}
          isPinned={false}
          fileManagerLabel="在资源管理器中打开"
          taskSessionFile={{ loading: false, path: "/tmp/s", exists: true }}
          activeSessionId="sess-1"
          taskNativeSessionLogFile={{
            loading: false,
            path: "/tmp/l",
            exists: true,
          }}
          Item={({ children, onSelect }) => (
            <button type="button" onClick={onSelect}>
              {children}
            </button>
          )}
          Separator={() => <hr />}
          onTogglePinTask={() => {}}
          onStartRenameTask={() => {}}
          onArchiveTask={() => {}}
          onMarkTaskAsUnread={() => {}}
          onOpenTaskFeedback={() => {}}
          onOpenTaskPathInFileManager={() => {}}
          onCopyWorkspacePath={() => {}}
          onCopyTaskPath={() => {}}
          onCopyTaskLogPath={() => {}}
          onCopySessionId={() => {}}
          onViewModelTrajectory={() => {}}
        />
      </div>,
    );
    expect(screen.queryByText("taskList.viewModelTrajectory")).toBeNull();
    expect(screen.queryByText("taskList.feedback")).toBeNull();
    expect(screen.getByText("appHeader.copySessionId")).toBeTruthy();
  });

  it("ConversationHeader 使用非遮挡独立工具条，不再绝对悬浮覆盖消息与代码块", () => {
    const { container } = render(
      <ZCodeIntlProvider initialLocale="zh-CN">
        <ConversationHeader
          title="测试对话"
          branchControl={<button type="button">主分支</button>}
        />
      </ZCodeIntlProvider>,
    );
    const toolbar = container.querySelector('[data-v4-pane-actions="toolbar"]');
    expect(toolbar).not.toBeNull();
    expect(toolbar?.className).not.toContain("absolute");
    expect(screen.getByRole("button", { name: "主分支" })).toBeTruthy();
  });

  it("WorkspaceHeaderSections 在标题前展示当前智能体或群聊管理员", () => {
    const source = readFileSync(
      resolve(
        process.cwd(),
        "src/components/workbench/zcode/WorkspaceHeaderSections.tsx",
      ),
      "utf8",
    );
    expect(source).toContain("useConversationAgentInfo");
    expect(source).toContain("管理员 ·");
    expect(source).toContain("<AgentIcon iconKind={headerAgentIconKind}");
  });

  it("ContextInspectionDialog 合并调用轨迹视图页签并可在上下文分布间切换", async () => {
    const { default: ContextInspectionDialog } = await import(
      "../src/components/workbench/zcode/host/ContextInspectionDialog"
    );
    const inputPayload = JSON.stringify({
      tools: [],
      model: "GLM-5.3-Flash",
      messages: [
        [
          { type: "system", data: { content: "sys prompt" } },
          { type: "human", data: { content: "请查一下数据库" } },
          {
            type: "ai",
            data: {
              content: "正在查询",
              tool_calls: [
                { id: "tc-1", name: "db_query", args: { sql: "SELECT 1" } },
              ],
            },
          },
          {
            type: "tool",
            data: {
              tool_call_id: "tc-1",
              name: "db_query",
              content: "1 row",
              status: "success",
            },
          },
        ],
      ],
    });
    const outputPayload = JSON.stringify([
      {
        type: "ai",
        data: {
          content: "已完成查询",
          tool_calls: [],
        },
      },
    ]);
    const summary = {
      id: "11111111-1111-4111-8111-111111111111",
      sequence: 19,
      runId: "22222222-2222-4222-8222-222222222222",
      agentCallId: null,
      agentName: null,
      purpose: "agent" as const,
      model: "GLM-5.3-Flash",
      status: "completed" as const,
      startedAt: "2026-12-24T08:28:48.000Z",
      endedAt: "2026-12-24T08:28:49.000Z",
      httpStatus: null,
      messageCount: 4,
      toolCount: 2,
      inputCharacters: inputPayload.length,
      outputCharacters: outputPayload.length,
      usage: { inputTokens: 1000, outputTokens: 120, cachedInputTokens: 200 },
    };
    const call = async (method: string, args?: unknown[]) => {
      if (method === "list") return { requests: [summary], nextBefore: null };
      if (method === "read") {
        const req = (args?.[0] ?? {}) as { part?: string };
        const text = req.part === "output" ? outputPayload : inputPayload;
        return {
          text,
          totalCharacters: text.length,
          nextOffset: null,
        };
      }
      return null;
    };
    render(
      <ContextInspectionDialog
        taskId="33333333-3333-4333-8333-333333333333"
        call={call}
        onClose={() => {}}
        background={{ current: null }}
      />,
    );
    const trajectoryTab = await screen.findByRole("tab", { name: "调用轨迹" });
    fireEvent.click(trajectoryTab);
    expect(await screen.findByText("消息与工具调用轨迹")).toBeTruthy();
    expect(screen.getByText("请查一下数据库")).toBeTruthy();
    expect(screen.getAllByText("db_query").length).toBeGreaterThan(0);
    expect(screen.getByText("已完成查询")).toBeTruthy();
  });
});
