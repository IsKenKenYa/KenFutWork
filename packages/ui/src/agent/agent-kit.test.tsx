// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  ApprovalCard,
  ArtifactFrame,
  CodeSurface,
  ConversationItem,
  ConversationList,
  DiffSurface,
  MessageItem,
  PromptSender,
  ThoughtChain,
  WelcomePrompts,
} from "./agent-kit.js";

afterEach(cleanup);

describe("Layer 3 Agent 专属原语", () => {
  it("PromptSender 支持 Enter 发送、拦截空白与 Shift+Enter，流式态切换停止按钮", () => {
    const onSubmit = vi.fn();
    const onStop = vi.fn();
    const onValueChange = vi.fn();

    const { rerender } = render(
      <PromptSender
        value="   "
        onValueChange={onValueChange}
        onSubmit={onSubmit}
        onStop={onStop}
      />,
    );

    const input = screen.getByRole("textbox", { name: "输入消息" });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(onSubmit).not.toHaveBeenCalled();

    rerender(
      <PromptSender
        value="生成架构评审清单"
        onValueChange={onValueChange}
        onSubmit={onSubmit}
        onStop={onStop}
      />,
    );

    fireEvent.keyDown(input, { key: "Enter", shiftKey: true });
    expect(onSubmit).not.toHaveBeenCalled();

    fireEvent.keyDown(input, { key: "Enter" });
    expect(onSubmit).toHaveBeenCalledTimes(1);

    rerender(
      <PromptSender
        value="生成架构评审清单"
        streaming
        onValueChange={onValueChange}
        onSubmit={onSubmit}
        onStop={onStop}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "停止生成" }));
    expect(onStop).toHaveBeenCalledTimes(1);
  });

  it("ConversationList 空态兜底且条目支持选中与多角色消息呈现", () => {
    const onSelect = vi.fn();
    const { rerender } = render(<ConversationList empty={<p>暂无会话</p>} />);
    expect(screen.getByText("暂无会话")).toBeTruthy();

    rerender(
      <ConversationList>
        <ConversationItem
          title="设计系统评审"
          subtitle="刚刚"
          active
          unread
          onSelect={onSelect}
        />
      </ConversationList>,
    );

    const btn = screen.getByRole("button", { name: /设计系统评审/ });
    expect(btn.getAttribute("aria-current")).toBe("true");
    expect(
      btn.querySelector("[data-slot='conversation-item-fallback-icon']")
        ?.textContent,
    ).toBe("设");
    fireEvent.click(btn);
    expect(onSelect).toHaveBeenCalledTimes(1);

    render(
      <MessageItem authorRole="assistant" authorName="Codex" streaming>
        已完成对比度检查
      </MessageItem>,
    );
    const article = screen.getByText("已完成对比度检查").closest("article");
    expect(article?.getAttribute("data-role")).toBe("assistant");
    expect(article?.getAttribute("data-streaming")).toBe("true");
    expect(screen.getByText("Codex")).toBeTruthy();
  });

  it("ThoughtChain 可展开/折叠步骤详情并格式化耗时", () => {
    render(
      <ThoughtChain
        items={[
          {
            id: "step-1",
            title: "读取工作区配置",
            status: "success",
            durationMs: 320,
            detail: <div>已读取 package.json</div>,
          },
          {
            id: "step-2",
            title: "运行类型检查",
            status: "running",
            durationMs: 2400,
          },
        ]}
      />,
    );

    expect(screen.getByText("320ms")).toBeTruthy();
    expect(screen.getByText("2.4s")).toBeTruthy();
    expect(screen.queryByText("已读取 package.json")).toBeNull();

    const trigger = screen.getByRole("button", { name: /读取工作区配置/ });
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(trigger);
    expect(trigger.getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByText("已读取 package.json")).toBeTruthy();
  });

  it("ApprovalCard 触发审批回调并在已决状态隐藏操作按钮", () => {
    const onApprove = vi.fn();
    const onReject = vi.fn();
    const { rerender } = render(
      <ApprovalCard
        title="执行数据库迁移"
        riskLevel="high"
        commandPreview="psql -f migration.sql"
        onApprove={onApprove}
        onReject={onReject}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "拒绝" }));
    fireEvent.click(screen.getByRole("button", { name: "允许执行" }));
    expect(onReject).toHaveBeenCalledTimes(1);
    expect(onApprove).toHaveBeenCalledTimes(1);

    rerender(
      <ApprovalCard
        title="执行数据库迁移"
        riskLevel="high"
        resolvedState="approved"
        onApprove={onApprove}
        onReject={onReject}
      />,
    );
    expect(screen.queryByRole("button", { name: "允许执行" })).toBeNull();
    expect(screen.getByText("已允许")).toBeTruthy();
  });

  it("ArtifactFrame、CodeSurface、DiffSurface 与 WelcomePrompts 正确响应交互", async () => {
    const onCopy = vi.fn();
    const onPickPrompt = vi.fn();
    render(
      <ArtifactFrame title="tokens.css" kind="CSS" status="success">
        <CodeSurface
          filename="tokens.css"
          language="css"
          code={":root {\n  --kf-primary: #2e63fa;\n}"}
          showLineNumbers
          onCopy={onCopy}
        />
        <DiffSurface
          filename="themes.css"
          lines={[
            {
              id: "1",
              kind: "context",
              oldLine: 1,
              newLine: 1,
              content: ":root {",
            },
            { id: "2", kind: "removed", oldLine: 2, content: "--kf-bg: #fff;" },
            {
              id: "3",
              kind: "added",
              newLine: 2,
              content: "--kf-bg: #f7f8fa;",
            },
          ]}
        />
        <WelcomePrompts
          title="开始新任务"
          prompts={[
            {
              id: "p1",
              title: "检查无障碍对比度",
              prompt: "检查全部内置主题的 WCAG 对比度",
            },
          ]}
          onSelect={onPickPrompt}
        />
      </ArtifactFrame>,
    );

    fireEvent.click(screen.getByRole("button", { name: "复制代码" }));
    expect(onCopy).toHaveBeenCalledWith(":root {\n  --kf-primary: #2e63fa;\n}");
    expect(screen.getByText("+1")).toBeTruthy();
    expect(screen.getByText("-1")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: /检查无障碍对比度/ }));
    expect(onPickPrompt).toHaveBeenCalledWith(
      "检查全部内置主题的 WCAG 对比度",
      expect.objectContaining({ id: "p1" }),
    );
  });
});
