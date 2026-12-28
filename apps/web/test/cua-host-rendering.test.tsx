import { cleanup, render, screen } from "@testing-library/react";
import { ZCodeIntlProvider } from "@zui/i18n/IntlProvider.js";
import type { TaskChatToolCall } from "@zui/lib/taskChatMessageTypes.js";
import { CuaToolCallBlock } from "@zui/ToolCallBlocks/renderers/cua.js";
import type { ToolCallBlockRenderContext } from "@zui/ToolCallBlocks/shared.js";
import { afterEach, expect, it } from "vitest";

afterEach(cleanup);

function renderCall(
  action: string,
  failed = false,
  locale: "zh-CN" | "en-US" = "zh-CN",
) {
  const toolCall: TaskChatToolCall = {
    toolId: `${action}-${failed}`,
    toolName: `mcp__computer-use__${action}`,
    kind: "cua",
    status: failed ? "failed" : "success",
    input: {},
    raw: {
      display: {
        kind: "cua",
        schemaVersion: 1,
        toolName: `mcp__computer-use__${action}`,
        status: failed ? "failed" : "success",
        structuredContent: JSON.stringify({
          state_id: "s-1",
          image: { width: 420, height: 332 },
        }),
        media: [{ mimeType: "image/png", data: "cG5n" }],
      },
    },
  };
  const context: ToolCallBlockRenderContext = {
    toolCallNode: { toolCall, childToolCalls: [] },
    workspacePath: "/fixture",
    displayModel: {
      inlinePreview: { type: "none" },
      planResult: null,
      viewerSource: null,
      viewerLabelId: "codeViewer.viewCode",
      showSummaryFileLink: false,
      showInput: false,
      showOutput: false,
      showKind: true,
    },
    viewerSource: null,
    rawFileSummaries: [],
    isRunning: false,
    statusLabel: "",
    childToolList: null,
    forceOpen: true,
  };
  return render(
    <ZCodeIntlProvider initialLocale={locale}>
      <CuaToolCallBlock {...context} />
    </ZCodeIntlProvider>,
  );
}

it("原观察卡显示附带PNG及结构化尺寸，失败卡不显示截图", () => {
  const view = renderCall("get_app_state");
  expect(screen.getByRole("img").getAttribute("src")).toBe(
    "data:image/png;base64,cG5n",
  );
  expect(screen.getByText("420 × 332").textContent).toBe("420 × 332");
  view.unmount();
  renderCall("get_app_state", true);
  expect(screen.queryByRole("img")).toBeNull();
});

it.each([
  ["focus_window", "激活窗口"],
  ["list_displays", "查看显示器"],
  ["list_backends", "查看控制后端"],
  ["select_backend", "切换控制后端"],
])("原%s卡呈现明确操作摘要", (action, label) => {
  renderCall(action);
  expect(screen.getAllByText(label).length).toBeGreaterThan(0);
});

it("宿主扩展标签跟随原语言状态", async () => {
  renderCall("focus_window", false, "en-US");
  expect((await screen.findAllByText("Focus window")).length).toBeGreaterThan(
    0,
  );
});

it.each([
  ["set_value", "填写内容"],
  ["invoke_menu", "触发菜单"],
  ["verify_state", "校验状态"],
  ["run_steps", "批量执行动作"],
  ["run_script", "运行自动化脚本"],
  ["set_agent_cursor", "切换代理光标"],
])("支持渲染扩展动作 %s 的卡片标签", (action, label) => {
  renderCall(action);
  expect(screen.getAllByText(label).length).toBeGreaterThan(0);
});

it("渲染后台投递标记、效果判定、证据回读与界面差量", () => {
  const toolCall: TaskChatToolCall = {
    toolId: "driver-rich-1",
    toolName: "mcp__computer-use__run_steps",
    kind: "cua",
    status: "success",
    input: { delivery_mode: "background" },
    raw: {
      display: {
        kind: "cua",
        schemaVersion: 1,
        toolName: "mcp__computer-use__run_steps",
        status: "success",
        structuredContent: JSON.stringify({
          snapshot_id: "s00000012",
          effect: "confirmed",
          route: "accessibility",
          delivery: { mode: "background", delivered_count: 2 },
          evidence: [{ kind: "value_readback", detail: "42" }],
          tree_diff: '+ [7] statictext "42"',
          driver: {
            steps: [
              { tool: "click", ok: true, summary: "7" },
              { tool: "click", ok: true, summary: "equals" },
            ],
          },
        }),
        media: [],
      },
    },
  };
  const context: ToolCallBlockRenderContext = {
    toolCallNode: { toolCall, childToolCalls: [] },
    workspacePath: "/fixture",
    displayModel: {
      inlinePreview: { type: "none" },
      planResult: null,
      viewerSource: null,
      viewerLabelId: "codeViewer.viewCode",
      showSummaryFileLink: false,
      showInput: false,
      showOutput: false,
      showKind: true,
    },
    viewerSource: null,
    rawFileSummaries: [],
    isRunning: false,
    statusLabel: "",
    childToolList: null,
    forceOpen: true,
  };
  render(
    <ZCodeIntlProvider initialLocale="zh-CN">
      <CuaToolCallBlock {...context} />
    </ZCodeIntlProvider>,
  );
  expect(screen.getAllByText("后台静默").length).toBeGreaterThan(0);
  expect(screen.getAllByText("已确认").length).toBeGreaterThan(0);
  expect(screen.getByText("42")).toBeTruthy();
  expect(screen.getByText('+ [7] statictext "42"')).toBeTruthy();
  expect(screen.getByText("1. click — 7")).toBeTruthy();
});

it("invoke_menu、double_click 与 set_value 使用各自的动作摘要而非误归为按键或左键点击", () => {
  for (const [toolName, input, output, expectedLabel, expectedTag] of [
    [
      "mcp__computer-use__invoke_menu",
      { path: ["文件", "保存"] },
      "",
      "触发菜单",
      "文件 › 保存",
    ],
    [
      "mcp__computer-use__double_click",
      { target: { type: "element", index: 5 } },
      "[5] row 文档",
      "双击",
      "文档",
    ],
    [
      "mcp__computer-use__set_value",
      { target: { type: "element", index: 3 }, value: "hello" },
      "[3] textfield 用户名",
      "填写内容",
      "用户名",
    ],
  ] as const) {
    const toolCall: TaskChatToolCall = {
      toolId: `summary-${toolName}`,
      toolName,
      kind: "cua",
      status: "success",
      input: { ...input },
      output,
      raw: {},
    };
    render(
      <ZCodeIntlProvider initialLocale="zh-CN">
        <CuaToolCallBlock
          toolCallNode={{ toolCall, childToolCalls: [] }}
          workspacePath="/fixture"
          displayModel={{
            inlinePreview: { type: "none" },
            planResult: null,
            viewerSource: null,
            viewerLabelId: "codeViewer.viewCode",
            showSummaryFileLink: false,
            showInput: false,
            showOutput: false,
            showKind: true,
          }}
          viewerSource={null}
          rawFileSummaries={[]}
          isRunning={false}
          statusLabel=""
          childToolList={null}
          forceOpen={false}
        />
      </ZCodeIntlProvider>,
    );
    expect(screen.getByText(expectedLabel)).toBeTruthy();
    expect(screen.getByText(expectedTag)).toBeTruthy();
  }
});
