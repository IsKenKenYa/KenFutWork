import { describe, expect, it } from "vitest";
import type { ToolDefinition } from "../../kernel/types.js";
import type { PermissionInvocation } from "../permissions/approval-types.js";
import { createCodeApprovalService } from "../permissions/code-approval.js";
import { createUnavailableExecutor } from "./executor.js";
import { createComputerUseService } from "./service.js";
import { CU_TOOL_PREFIX, createComputerUseTools } from "./tools.js";

const governance = () => ({
  actionTimeoutMs: 10_000,
  observeMaxBytes: 32_768,
  screenshotMaxBytes: 262_144,
  maxActionsPerRun: 200,
  sessionMaxMs: 1_800_000,
});

function buildTools(gate: { ok: boolean; message?: string }) {
  const service = createComputerUseService({
    executor: createUnavailableExecutor("平台不支持"),
    governance,
  });
  return createComputerUseTools({ service, gate: async () => gate });
}

describe("createComputerUseTools（工具面装配）", () => {
  it("变更前确认允许只读发现与确定性验证，实际输入仍逐调用审批", async () => {
    const tools = buildTools({ ok: true });
    const approvals = createCodeApprovalService();
    const requested: string[] = [];
    approvals.onEvent(async (event) => {
      if (
        event.type !== "requested" ||
        event.interaction.payload.kind !== "permission"
      )
        return;
      requested.push(event.interaction.payload.toolName);
      await approvals.resolve({
        interactionId: event.interaction.interactionId,
        binding: event.identity,
        answer: { optionId: "deny" },
      });
    });
    for (const action of [
      "request_access",
      "list_apps",
      "list_windows",
      "list_displays",
      "zoom",
      "verify_state",
      "clipboard_read",
      "type",
      "key",
      "focus_window",
      "get_app_state",
      "set_value",
      "invoke_menu",
      "run_steps",
      "run_script",
      "clipboard_write",
    ]) {
      const tool = tools.find(
        (entry) => entry.name === `${CU_TOOL_PREFIX}${action}`,
      );
      if (!tool) throw new Error(`缺少实际桌面工具：${action}`);
      const input: PermissionInvocation = {
        preset: "code",
        instanceId: "instance",
        taskId: "task",
        runId: "run",
        toolCallId: action,
        agentId: "main",
        role: "main",
        scopeGeneration: 1,
        branchGeneration: 1,
        mode: "build",
        approvalCeiling: "build",
        toolName: tool.name,
        args: {},
        access: tool.access,
      };
      const read = [
        "request_access",
        "list_apps",
        "list_windows",
        "list_displays",
        "zoom",
        "verify_state",
        "clipboard_read",
      ].includes(action);
      expect(await approvals.admit(input), action).toMatchObject({
        decision: read ? "allow" : "deny",
      });
      expect(approvals.claim(input), action).toMatchObject({
        decision: read ? "allow" : "deny",
      });
    }
    expect(requested).toEqual(
      [
        "type",
        "key",
        "focus_window",
        "get_app_state",
        "set_value",
        "invoke_menu",
        "run_steps",
        "run_script",
        "clipboard_write",
      ].map((action) => `${CU_TOOL_PREFIX}${action}`),
    );
  });

  it("23 个工具全部 mcp__computer-use__ 前缀 + scope:shared", () => {
    const tools = buildTools({ ok: true });
    expect(tools).toHaveLength(23);
    for (const tool of tools) {
      expect(tool.name.startsWith(CU_TOOL_PREFIX)).toBe(true);
      expect(tool.scope).toBe("shared");
      expect(tool.description.length).toBeGreaterThan(10);
    }
    expect(tools.map((t) => t.name)).toEqual([
      "mcp__computer-use__request_access",
      "mcp__computer-use__list_apps",
      "mcp__computer-use__list_windows",
      "mcp__computer-use__get_app_state",
      "mcp__computer-use__screenshot",
      "mcp__computer-use__click",
      "mcp__computer-use__type",
      "mcp__computer-use__clipboard_read",
      "mcp__computer-use__clipboard_write",
      "mcp__computer-use__stop_computer_control",
      "mcp__computer-use__list_displays",
      "mcp__computer-use__mouse_move",
      "mcp__computer-use__drag",
      "mcp__computer-use__scroll",
      "mcp__computer-use__key",
      "mcp__computer-use__focus_window",
      "mcp__computer-use__set_value",
      "mcp__computer-use__invoke_menu",
      "mcp__computer-use__zoom",
      "mcp__computer-use__verify_state",
      "mcp__computer-use__run_steps",
      "mcp__computer-use__run_script",
      "mcp__computer-use__set_agent_cursor",
    ]);
  });

  it("门控关闭（未安装/停用）→ 拒绝并指路（plugin_disabled）", async () => {
    const tools = buildTools({
      ok: false,
      message: "Computer Use 插件未安装：请在工作台「插件市场」安装后重试。",
    });
    const listApps = tools.find((t) => t.name.endsWith("list_apps"))!;
    const result = (await listApps.execute({}, { runId: "r1" })) as {
      isError?: boolean;
      structuredContent?: { error?: { code?: string } };
    };
    expect(result.isError).toBe(true);
    expect(result.structuredContent?.error?.code).toBe("plugin_disabled");
  });

  it("门控通过但执行器不可用 → 显式 unavailable（fail loud，不冒充成功）", async () => {
    const tools = buildTools({ ok: true });
    const state = tools.find((t) => t.name.endsWith("get_app_state"))!;
    const result = (await state.execute(
      { app: "com.apple.calculator" },
      { runId: "r1" },
    )) as {
      isError?: boolean;
      structuredContent?: { error?: { code?: string } };
    };
    expect(result.isError).toBe(true);
    expect(result.structuredContent?.error?.code).toBe("unavailable");
  });

  it("工具面是纯装配：ToolDefinition 形状可被 kernel 桥接消费", () => {
    const tools: ToolDefinition[] = buildTools({ ok: true });
    for (const tool of tools) {
      expect(tool.parameters).toMatchObject({ type: "object" });
      expect(typeof tool.execute).toBe("function");
    }
  });

  it("未传 delivery_mode 时采用配置的默认投递方式，显式传参优先", async () => {
    const receivedModes: Array<string | undefined> = [];
    const baseService = createComputerUseService({
      executor: createUnavailableExecutor("未使用"),
      governance,
    });
    const tools = createComputerUseTools({
      gate: async () => ({ ok: true }),
      defaultDeliveryMode: () => "foreground",
      service: {
        ...baseService,
        click: async (_app, _target, _runId, ctx) => {
          receivedModes.push(ctx?.deliveryMode);
          return { content: [{ type: "text", text: "ok" }] };
        },
        runSteps: async (_app, params) => {
          receivedModes.push(params.deliveryMode);
          return { content: [{ type: "text", text: "ok" }] };
        },
      },
    });
    const clickTool = tools.find((t) => t.name === `${CU_TOOL_PREFIX}click`);
    const runStepsTool = tools.find(
      (t) => t.name === `${CU_TOOL_PREFIX}run_steps`,
    );
    if (!clickTool || !runStepsTool) {
      throw new Error("缺少 click 或 run_steps 工具");
    }
    await clickTool.execute(
      { app: "com.example.App", target: { type: "point", x: 1, y: 2 } },
      { runId: "r1" },
    );
    await clickTool.execute(
      {
        app: "com.example.App",
        target: { type: "point", x: 1, y: 2 },
        delivery_mode: "background",
      },
      { runId: "r1" },
    );
    await runStepsTool.execute(
      { steps: [{ tool: "click", args: {} }] },
      { runId: "r1" },
    );
    expect(receivedModes).toEqual(["foreground", "background", "foreground"]);
  });
});
