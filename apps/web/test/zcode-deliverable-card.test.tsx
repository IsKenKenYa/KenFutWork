// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ZCodeIntlProvider } from "@zui/i18n/IntlProvider.js";
import type { TaskChatToolCallTreeNode } from "@zui/lib/toolCallTree.js";
import {
  formatDeliverableBytes,
  parseDeliverablePayload,
} from "@zui/ToolCallBlocks/DeliverableCardRenderer.js";
import { ToolCallBlock } from "@zui/ToolCallBlocks.js";
import { afterEach, describe, expect, it, vi } from "vitest";

afterEach(() => {
  cleanup();
});

function makeToolNode(
  overrides: Partial<TaskChatToolCallTreeNode["toolCall"]> = {},
): TaskChatToolCallTreeNode {
  return {
    toolCall: {
      toolId: "deliverable-1",
      toolName: "present_deliverable",
      kind: "present_deliverable",
      title: "present_deliverable",
      status: "completed",
      input: { file_path: "reports/summary.md" },
      output: JSON.stringify({
        kind: "deliverable",
        title: "季度性能分析报告",
        summary: "包含接口耗时分布与优化建议",
        fileName: "summary.md",
        path: "/workspace/reports/summary.md",
        mimeType: "text/markdown; charset=utf-8",
        sizeBytes: 2048,
        sha256Prefix: "a1b2c3d4e5f60708",
      }),
      ...overrides,
    },
    childToolCalls: [],
  };
}

describe("present_deliverable 交付物卡片", () => {
  it("formatDeliverableBytes 与 parseDeliverablePayload 正确解析与降级", () => {
    expect(formatDeliverableBytes(512)).toBe("512 B");
    expect(formatDeliverableBytes(2048)).toBe("2.0 KB");
    expect(formatDeliverableBytes(3 * 1024 * 1024)).toBe("3.0 MB");

    const parsed = parseDeliverablePayload(makeToolNode().toolCall);
    expect(parsed).toEqual({
      title: "季度性能分析报告",
      summary: "包含接口耗时分布与优化建议",
      fileName: "summary.md",
      path: "/workspace/reports/summary.md",
      mimeType: "text/markdown; charset=utf-8",
      sizeBytes: 2048,
      sha256Prefix: "a1b2c3d4e5f60708",
    });

    const malformed = parseDeliverablePayload(
      makeToolNode({
        input: {},
        output: "{not-valid-json",
      }).toolCall,
    );
    expect(malformed).toBeNull();
  });

  it("呈现完整交付物卡片并在点击打开文件时复用 onOpenFileLink", async () => {
    const onOpenFileLink = vi.fn();
    const user = userEvent.setup();

    render(
      <ZCodeIntlProvider initialLocale="zh-CN">
        <ToolCallBlock
          toolCallNode={makeToolNode()}
          workspacePath="/workspace"
          onOpenFileLink={onOpenFileLink}
        />
      </ZCodeIntlProvider>,
    );

    const card = await screen.findByTestId("deliverable-card");
    expect(card).toBeVisible();
    expect(card).toHaveTextContent("季度性能分析报告");
    expect(card).toHaveTextContent("summary.md");
    expect(card).toHaveTextContent("2.0 KB");
    expect(card).toHaveTextContent("text/markdown; charset=utf-8");
    expect(card).toHaveTextContent("#a1b2c3d4e5f60708");
    expect(card).toHaveTextContent("包含接口耗时分布与优化建议");

    await user.click(screen.getByRole("button", { name: "打开文件" }));
    expect(onOpenFileLink).toHaveBeenCalledWith({
      path: "/workspace/reports/summary.md",
      label: "summary.md",
      workspacePath: "/workspace",
    });
  });

  it("畸形输出时安全降级展示，不崩溃", () => {
    render(
      <ZCodeIntlProvider initialLocale="zh-CN">
        <ToolCallBlock
          toolCallNode={makeToolNode({
            input: {},
            output: "invalid-json-payload",
          })}
          workspacePath="/workspace"
        />
      </ZCodeIntlProvider>,
    );

    expect(screen.queryByTestId("deliverable-card")).toBeNull();
    expect(screen.getByText("交付物")).toBeVisible();
  });

  it("失败状态、未返回合法路径或含危险协议前缀时，不从入参回退生成打开文件按钮", () => {
    const onOpenFileLink = vi.fn();

    // 1. 失败状态即使带入参与输出，也不呈现交付物打开按钮
    const { rerender } = render(
      <ZCodeIntlProvider initialLocale="zh-CN">
        <ToolCallBlock
          toolCallNode={makeToolNode({
            status: "failed",
            input: { file_path: "/etc/passwd" },
          })}
          workspacePath="/workspace"
          onOpenFileLink={onOpenFileLink}
        />
      </ZCodeIntlProvider>,
    );
    expect(screen.queryByRole("button", { name: "打开文件" })).toBeNull();
    expect(screen.queryByTestId("deliverable-card")).toBeNull();

    // 2. 服务端输出缺 path 时，不从模型 input 回退
    rerender(
      <ZCodeIntlProvider initialLocale="zh-CN">
        <ToolCallBlock
          toolCallNode={makeToolNode({
            status: "completed",
            input: { file_path: "/workspace/secret.txt" },
            output: JSON.stringify({
              kind: "deliverable",
              title: "未通过校验",
              fileName: "secret.txt",
            }),
          })}
          workspacePath="/workspace"
          onOpenFileLink={onOpenFileLink}
        />
      </ZCodeIntlProvider>,
    );
    expect(screen.queryByRole("button", { name: "打开文件" })).toBeNull();

    // 3. 拦截 file: / javascript: / data: 协议前缀
    for (const badPath of [
      "file:///etc/passwd",
      "FILE:///etc/passwd",
      "javascript:alert(1)",
      "  data:text/html,<script>alert(1)</script>",
    ]) {
      expect(
        parseDeliverablePayload(
          makeToolNode({
            status: "completed",
            output: JSON.stringify({
              title: "协议拦截",
              fileName: "bad.html",
              path: badPath,
            }),
          }).toolCall,
        ),
      ).toBeNull();
    }
    expect(onOpenFileLink).not.toHaveBeenCalled();
  });
});
