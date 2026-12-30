import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { TaskWorkspaceRegistry } from "../src/components/workbench/zcode/host/taskWorkspaceRegistry";
import { ZCodeIntlProvider } from "../src/components/workbench/zcode/i18n/IntlProvider";
import { TaskActionMenuContent } from "../src/components/workbench/zcode/TaskActionMenuContent";
import { ConversationHeader } from "../src/components/workbench/zcode/v4/ConversationHeader";

afterEach(() => cleanup());

describe("工作台顶栏、置顶/分屏/群聊补全与上下文轨迹弹窗回归", () => {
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

  it("TaskActionMenuContent 每项均带图标，且不再渲染查看调用轨迹与反馈问题", () => {
    const { container } = render(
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
          onOpenInSplitPane={() => {}}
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
    const buttons = container.querySelectorAll("button");
    expect(buttons.length).toBeGreaterThanOrEqual(10);
    for (const button of buttons) {
      expect(button.querySelector("svg")).not.toBeNull();
    }
  });

  it("TaskWorkspaceRegistry 持久化并滚动更新 taskControl、pinRevision 与 lastUnreadAt 观察值", () => {
    const registry = new TaskWorkspaceRegistry();
    const projectId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
    const taskId = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
    const identity = JSON.stringify([projectId, "D:/Desktop/test"]);

    registry.registerTask({
      taskId,
      projectId,
      workspacePath: "D:/Desktop/test",
      workspaceIdentity: identity,
      taskControl: { projectId, branchGeneration: 1 },
      pinRevision: 0,
      lastUnreadAt: 100,
    });
    expect(registry.taskObservation(taskId)).toEqual({
      taskId,
      projectId,
      rootDirectory: "D:/Desktop/test",
      workspaceIdentity: identity,
      branchGeneration: 1,
      pinRevision: 0,
      lastUnreadAt: 100,
    });

    // 置顶成功后应更新 pinRevision 供下一次取消置顶使用
    registry.registerTask({
      taskId,
      projectId,
      workspacePath: "D:/Desktop/test",
      workspaceIdentity: identity,
      taskControl: { projectId, branchGeneration: 1 },
      pinRevision: 1,
      lastUnreadAt: 100,
    });
    expect(registry.taskObservation(taskId)?.pinRevision).toBe(1);
  });

  it("ConversationHeader 使用非遮挡独立工具条，不再绝对悬浮覆盖消息与代码块", () => {
    const { container } = render(
      <ZCodeIntlProvider initialLocale="zh-CN">
        <ConversationHeader
          title="测试对话"
          branchControl={<button type="button">main</button>}
        />
      </ZCodeIntlProvider>,
    );
    const toolbar = container.querySelector('[data-v4-pane-actions="toolbar"]');
    expect(toolbar).not.toBeNull();
    expect(toolbar?.className).not.toContain("absolute");
    expect(screen.getByRole("button", { name: "main" })).toBeTruthy();
  });

  it("WorkspaceHeaderSections 展示智能体/管理员、移除锁头目录标签，且在分屏打开对接右侧辅助对话", () => {
    const headerSource = readFileSync(
      resolve(
        process.cwd(),
        "src/components/workbench/zcode/WorkspaceHeaderSections.tsx",
      ),
      "utf8",
    );
    expect(headerSource).toContain("useConversationAgentInfo");
    expect(headerSource).toContain("管理员 ·");
    expect(headerSource).toContain("<AgentIcon iconKind={headerAgentIconKind}");
    expect(headerSource).not.toContain(
      "data-testid={TID_WORKSPACE_LOCKED_DIRECTORY}",
    );

    const shellSource = readFileSync(
      resolve(
        process.cwd(),
        "src/components/workbench/zcode/app-shell/WorkspaceShellLayout.tsx",
      ),
      "utf8",
    );
    expect(shellSource).toContain("handleOpenSelectionSideChat({");

    const groupSource = readFileSync(
      resolve(
        process.cwd(),
        "src/components/workbench/zcode/host/GroupChatListSection.tsx",
      ),
      "utf8",
    );
    expect(groupSource).toContain("置顶群聊");
    expect(groupSource).toContain("归档群聊");
    expect(groupSource).toContain("重命名群聊");
    expect(groupSource).toContain("在分屏打开");
    expect(groupSource).toContain("<Users");
    expect(groupSource).toContain("group-hover/task-item:opacity-0");
    expect(groupSource).toContain("group-hover/task-item:opacity-100");

    const timelineSource = readFileSync(
      resolve(
        process.cwd(),
        "src/components/workbench/zcode/WorkspaceTimelineTasksSection.tsx",
      ),
      "utf8",
    );
    expect(timelineSource).toContain("!localWorkspaceKeys.has(");
    expect(timelineSource).toContain("const deduped = new Map");

    const pinnedSource = readFileSync(
      resolve(
        process.cwd(),
        "src/components/workbench/zcode/WorkspacePinnedTasksSection.tsx",
      ),
      "utf8",
    );
    expect(pinnedSource).toContain("!localWorkspaceKeys.has(");
    expect(pinnedSource).toContain("const deduped = new Map");
  });

  it("ContextInspectionDialog 纯图标关闭/刷新、无读取历史按钮、显示真实用户输入，且调用轨迹支持按请求与合并全部切换", async () => {
    const { default: ContextInspectionDialog } = await import(
      "../src/components/workbench/zcode/host/ContextInspectionDialog"
    );
    const req1Id = "11111111-1111-4111-8111-111111111111";
    const req2Id = "11111111-1111-4111-8111-111111111112";
    const input1 = JSON.stringify({
      tools: [],
      model: "GLM-5.3-Flash",
      messages: [
        [
          { type: "system", data: { content: "sys prompt" } },
          { type: "human", data: { content: "请查一下数据库" } },
        ],
      ],
    });
    const output1 = JSON.stringify([
      {
        type: "ai",
        data: {
          content: "正在查询",
          tool_calls: [
            { id: "tc-1", name: "db_query", args: { sql: "SELECT 1" } },
          ],
        },
      },
    ]);
    const input2 = JSON.stringify({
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
          { type: "human", data: { content: "总结一下结果" } },
        ],
      ],
    });
    const output2 = JSON.stringify([
      {
        type: "ai",
        data: {
          content: "已完成查询并总结",
          tool_calls: [],
        },
      },
    ]);
    const summary1 = {
      id: req1Id,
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
      messageCount: 2,
      toolCount: 2,
      inputCharacters: input1.length,
      outputCharacters: output1.length,
      usage: { inputTokens: 1000, outputTokens: 120, cachedInputTokens: 200 },
    };
    const summary2 = {
      ...summary1,
      id: req2Id,
      sequence: 20,
      startedAt: "2026-12-24T08:28:50.000Z",
      endedAt: "2026-12-24T08:28:51.000Z",
      messageCount: 5,
      inputCharacters: input2.length,
      outputCharacters: output2.length,
      usage: { inputTokens: 1500, outputTokens: 80, cachedInputTokens: 900 },
    };
    const call = async (method: string, args?: unknown[]) => {
      if (method === "list")
        return { requests: [summary2, summary1], nextBefore: null };
      if (method === "read") {
        const req = (args?.[0] ?? {}) as { requestId?: string; part?: string };
        const isFirst = req.requestId === req1Id;
        const text =
          req.part === "output"
            ? isFirst
              ? output1
              : output2
            : isFirst
              ? input1
              : input2;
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

    // 刷新与关闭为纯图标按钮，不再显示文字；移除「读取历史上下文」按钮
    const refreshBtn = await screen.findByRole("button", { name: "刷新" });
    const closeBtn = screen.getByRole("button", { name: "关闭" });
    expect(refreshBtn.textContent?.trim()).toBe("");
    expect(closeBtn.textContent?.trim()).toBe("");
    expect(screen.queryByText("读取历史上下文")).toBeNull();

    // 左侧请求列表与标题展示真实用户输入而非纯 #20 / #19
    expect((await screen.findAllByText("总结一下结果")).length).toBeGreaterThan(
      0,
    );
    expect(
      (await screen.findAllByText("请查一下数据库")).length,
    ).toBeGreaterThan(0);

    // 切换到「调用轨迹」并测试「按请求」与「合并全部」
    fireEvent.click(screen.getByRole("tab", { name: "调用轨迹" }));
    expect(await screen.findByText("消息与工具调用轨迹")).toBeTruthy();
    expect(screen.getByText("已完成查询并总结")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "合并全部" }));
    expect(await screen.findByText(/已合并 2 次请求/)).toBeTruthy();
    expect(screen.getByText("#19 模型输出")).toBeTruthy();
    expect(screen.getByText("#20 模型输出")).toBeTruthy();
    expect(screen.getAllByText("db_query").length).toBeGreaterThan(0);
  });
});
