import { randomUUID } from "node:crypto";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Fastify from "fastify";
import { describe, expect, it, vi } from "vitest";
import { z } from "zod";

import type { ServerEnv } from "../../config/env.js";
import { composePlugins } from "../../kernel/compose.js";
import { ToolDeniedError } from "../../kernel/context.js";
import type { ToolExecutionContext, ToolRegistry } from "../../kernel/types.js";
import { createExecutionScopes } from "../execution/scope-service.js";
import { createConsumerLocalAccessService } from "../local-access/test-consumer-service.js";
import { createLocalInstanceService } from "../local-instance/service.js";
import type { LocalActor } from "../local-instance/types.js";
import { loadCompatPlugin } from "../plugins/compat-context.js";
import { createCodeUiScheduleRunner } from "../schedules/runner.js";
import type { PermissionInvocation } from "./approval-types.js";
import {
  approvalReviewEnabled,
  createPermissionsPlugin,
  shouldReviewInvocation,
} from "./plugin.js";
import { DEFAULT_PERMISSION_SETTINGS } from "./tier-store.js";

/**
 * 权限闸门的**整链**回归：compat bundle 声明 `access` → 内核 `tool-pre-execute` 事件带
 * `access` → permissions 插件据此判危险（危险名表不认识插件工具名）。
 *
 * 缺口背景（《HA 插件规划》§3.3）：插件工具名（`mihome_control`/`ha_control`…）不进
 * `DANGEROUS_TOOL_PATTERNS`，只按名字判会**静默放行设备写入**。判据补上「属主声明的非只读
 * 效果」后这条链必须整条锁死——单元测试分别覆盖了 compat 映射、事件透传与判据本身，
 * 但没有任何一处验证过它们串起来真的拦住写工具。
 */

const testEnv: ServerEnv = {
  agentBackendMode: "state",
  agentModel: "test-model",
  port: 0,
  version: "test",
  webOrigin: "http://localhost:3000",
};

const fakeUser: LocalActor = {
  instanceId: "instance-1",
  accessClientId: "client-1",
};

/** 真实内核与权限策略；外部边界不启用模型审查。 */
function assembly(
  options: { onReview?: (input: PermissionInvocation) => void } = {},
) {
  const app = Fastify({ logger: false });
  const kernel = composePlugins(testEnv, [createPermissionsPlugin({})], {
    app,
    overrides: {
      approvalReview: {
        review: async (input) => {
          options.onReview?.(input);
          return "manual";
        },
        invalidate() {},
        close() {},
      },
      localAccess: createConsumerLocalAccessService(async () => fakeUser),
      localInstance: createLocalInstanceService({
        repository: { ensure: async () => fakeUser.instanceId },
        dataDir: "/tmp/permissions-gate-test",
      }),
      // 档位读回失败只记日志并回落 default（宁严勿松），用例正要在 default 档下断言。
      persistence: {} as never,
    },
  });
  return { app, kernel, tools: kernel.get("tools") as ToolRegistry };
}

/** 经 compat 层（第三方 bundle 的唯一入口）注册三类工具：读 / 写 / 未声明。 */
async function registerBundleTools(tools: ToolRegistry) {
  return loadCompatPlugin(
    {
      name: "kenfutwork-test-devices",
      inject: ["tools"],
      apply(ctx: { tools: { register: (definition: unknown) => unknown } }) {
        ctx.tools.register({
          name: "device_read",
          access: "read",
          execute: async () => "listed",
        });
        ctx.tools.register({
          name: "device_write",
          access: "write",
          execute: async () => "written",
        });
        ctx.tools.register({
          name: "device_undeclared",
          execute: async () => "did-something",
        });
      },
    } as never,
    {
      tools,
      label: "test-bundle",
      subscribe: () => () => {},
      promptFragments: () => () => {},
      routes: () => () => {},
      ui: () => () => {},
      storage: {
        get: async () => null,
        set: async () => {},
        remove: async () => true,
        keys: async () => [],
      },
    },
  );
}

describe("permissions 插件：插件工具 access 判据的整链", () => {
  it("非Task调用按可信Goal身份选择自动化权限并在切换后重新检查", async () => {
    const { app, kernel, tools } = assembly();
    const loaded = await registerBundleTools(tools);
    const permissions = kernel.get("permissions");
    const ordinary = { threadId: "ordinary-goal-scenario" };
    const goal = { ...ordinary, goalId: "trusted-goal" };
    try {
      permissions.applySettings({
        ...permissions.getSettings(),
        tier: "full-access",
        automationTier: "default",
      });
      await expect(tools.execute("device_write", {}, ordinary)).resolves.toBe(
        "written",
      );
      await expect(tools.execute("device_write", {}, goal)).rejects.toThrow(
        ToolDeniedError,
      );
      permissions.applySettings({
        ...permissions.getSettings(),
        tier: "default",
        automationTier: "full-access",
      });
      await expect(tools.execute("device_write", {}, ordinary)).rejects.toThrow(
        ToolDeniedError,
      );
      await expect(tools.execute("device_write", {}, goal)).resolves.toBe(
        "written",
      );
    } finally {
      loaded.dispose();
      await kernel.dispose();
      await app.close();
    }
  });

  it("默认档：声明 write 与未声明的插件工具都被拦（原因可读），声明 read 放行", async () => {
    const { app, kernel, tools } = assembly();
    const loaded = await registerBundleTools(tools);

    // 声明写、以及未声明（未知效果按执行策略人审）：默认档下不静默放行
    for (const name of ["device_write", "device_undeclared"]) {
      await expect(tools.execute(name, {})).rejects.toBeInstanceOf(
        ToolDeniedError,
      );
      await expect(tools.execute(name, {})).rejects.toThrow(/危险操作/);
    }

    // 只读声明放行，且真的执行到插件代码
    await expect(tools.execute("device_read", {})).resolves.toBe("listed");

    loaded.dispose();
    await app.close();
    await kernel.dispose();
  });

  it("永久批准后同一工具放行（审批记忆按工具名），其它工具不受影响", async () => {
    const { app, kernel, tools } = assembly();
    const loaded = await registerBundleTools(tools);

    kernel.get("permissions").approve("device_write", { scope: "forever" });

    await expect(tools.execute("device_write", {})).resolves.toBe("written");
    await expect(tools.execute("device_undeclared", {})).rejects.toThrow(
      /危险操作/,
    );

    loaded.dispose();
    await app.close();
    await kernel.dispose();
  });

  it("未声明 access 的内建注册工具维持按名字判（无回归）", async () => {
    const { app, kernel, tools } = assembly();

    tools.register({
      name: "inspect_something",
      description: "只读检查（未声明 access 的旧工具形状）",
      scope: "shared",
      parameters: { type: "object", properties: {} },
      execute: async () => "ok",
    });

    await expect(tools.execute("inspect_something", {})).resolves.toBe("ok");

    await app.close();
    await kernel.dispose();
  });

  it("策略「拦截」硬拦、「每次询问」交给人审、「放行」越过档位", async () => {
    const { app, kernel, tools } = assembly();
    const loaded = await registerBundleTools(tools);
    const permissions = kernel.get("permissions");
    tools.register({
      name: "strategy_allowed",
      description: "策略显式放行的工具",
      scope: "shared",
      parameters: { type: "object", properties: {} },
      execute: async () => "allowed",
    });
    permissions.applySettings({
      ...permissions.getSettings(),
      tier: "default",
      policy: {
        ...permissions.getSettings().policy,
        rules: [
          { pattern: "device_read", action: "deny" },
          { pattern: "device_write", action: "ask" },
          { pattern: "strategy_allowed", action: "allow" },
        ],
      },
    });

    try {
      // 「拦截」= 硬拦：理由是策略命中，不是「危险操作需审批」。
      await expect(tools.execute("device_read", {})).rejects.toThrow(/拦截/);
      // 「每次询问」不能被当成硬拦：理由要让人去确认，而不是说工具已被禁用。
      await expect(tools.execute("device_write", {})).rejects.toThrow(
        /每次询问/,
      );
      // 「允许」在默认档下也放行（策略先于档位）。
      await expect(tools.execute("strategy_allowed", {})).resolves.toBe(
        "allowed",
      );
      // 未命中策略的工具照旧按档位判。
      await expect(tools.execute("device_undeclared", {})).rejects.toThrow(
        /危险操作/,
      );
    } finally {
      loaded.dispose();
      await app.close();
      await kernel.dispose();
    }
  });

  it("策略路径规则按这次调用的实参判定（前缀命中即拦）", async () => {
    const { app, kernel, tools } = assembly();
    const permissions = kernel.get("permissions");
    tools.register({
      name: "file_writer",
      description: "写文件",
      scope: "shared",
      parameters: { type: "object", properties: {} },
      execute: async (args: Record<string, unknown>) =>
        `wrote ${args.file_path}`,
    });
    permissions.applySettings({
      ...permissions.getSettings(),
      tier: "full-access",
      policy: {
        ...permissions.getSettings().policy,
        pathRules: [{ path: "/protected", operation: "write", action: "deny" }],
      },
    });

    try {
      await expect(
        tools.execute("file_writer", { file_path: "/protected/secret.txt" }),
      ).rejects.toThrow(/拦截/);
      await expect(
        tools.execute("file_writer", { file_path: "/open/readme.txt" }),
      ).resolves.toBe("wrote /open/readme.txt");
    } finally {
      await app.close();
      await kernel.dispose();
    }
  });

  it("AI 安全防护：审批模型审查默认关闭，显式打开才生效", () => {
    // 与 WorkBuddy 同口径：整组默认关闭
    expect(approvalReviewEnabled(DEFAULT_PERMISSION_SETTINGS, "default")).toBe(
      false,
    );
    expect(
      approvalReviewEnabled(
        {
          ...DEFAULT_PERMISSION_SETTINGS,
          policy: {
            ...DEFAULT_PERMISSION_SETTINGS.policy,
            aiSafety: { injectionGuard: false, approvalReview: true },
          },
        },
        "default",
      ),
    ).toBe(true);
    expect(
      approvalReviewEnabled(
        {
          ...DEFAULT_PERMISSION_SETTINGS,
          policy: {
            ...DEFAULT_PERMISSION_SETTINGS.policy,
            aiSafety: { injectionGuard: false, approvalReview: false },
          },
        },
        "default",
      ),
    ).toBe(false);
  });

  it("自动审查档：不靠安全防护开关也激活模型审查，并跳过命令审查字典", () => {
    const autoReview = {
      ...DEFAULT_PERMISSION_SETTINGS,
      tier: "auto-review" as const,
    };
    expect(approvalReviewEnabled(autoReview, "auto-review")).toBe(true);
    // 安全防护开关仍为 false：新档位自身就是启用条件。
    expect(
      approvalReviewEnabled(
        {
          ...autoReview,
          policy: {
            ...autoReview.policy,
            aiSafety: { injectionGuard: false, approvalReview: false },
          },
        },
        "auto-review",
      ),
    ).toBe(true);

    // 不命中旧高危字典或字典为空也审（所有进入人审的调用都先过模型）。
    for (const command of ["ls -la", "git status", null]) {
      expect(shouldReviewInvocation(autoReview, "auto-review", command)).toBe(
        true,
      );
    }
    expect(
      shouldReviewInvocation(
        {
          ...autoReview,
          policy: {
            ...autoReview.policy,
            commandReview: "off",
            commandReviewPatterns: [],
          },
        },
        "auto-review",
        "git status",
      ),
    ).toBe(true);
  });

  it("自动审查档把档位事实传给审查服务，普通档不因旧字典外的命令多审", async () => {
    const captured: PermissionInvocation[] = [];
    const { app, kernel } = assembly({
      onReview: (input) => {
        captured.push(input);
      },
    });
    const permissions = kernel.get("permissions");
    const instanceId = randomUUID();
    const invocation: PermissionInvocation = {
      instanceId,
      taskId: randomUUID(),
      runId: "run-auto-review",
      toolCallId: "call-auto-review",
      agentId: "main",
      role: "main",
      preset: "code",
      scopeGeneration: 1,
      branchGeneration: 1,
      mode: "build",
      approvalCeiling: "build",
      access: "execute",
      toolName: "Bash",
      reviewKind: "command",
      args: { command: "touch generated.txt" },
    };
    try {
      permissions.applySettings({
        ...DEFAULT_PERMISSION_SETTINGS,
        tier: "auto-review",
        policy: {
          ...DEFAULT_PERMISSION_SETTINGS.policy,
          aiSafety: { injectionGuard: false, approvalReview: false },
        },
      });
      const pending = permissions.admit(invocation);
      await vi.waitFor(() => expect(captured).toHaveLength(1));
      // 审查服务靠这个可信策略事实决定是否回退当前会话模型。
      expect(captured[0]?.autoReviewTier).toBe(true);
      await permissions.cancel(
        { instanceId, taskId: invocation.taskId },
        "测试结束",
      );
      await expect(pending).resolves.toMatchObject({ decision: "deny" });

      // 普通档：不命中旧字典的命令不额外请求模型，照旧等人工。
      captured.length = 0;
      permissions.applySettings({ ...DEFAULT_PERMISSION_SETTINGS });
      const secondTask = randomUUID();
      const second = permissions.admit({
        ...invocation,
        taskId: secondTask,
        runId: "run-default",
        toolCallId: "call-default",
        args: { command: "git status" },
      });
      await vi.waitFor(() =>
        expect(permissions.listPending(instanceId, secondTask)).toHaveLength(1),
      );
      expect(captured).toHaveLength(0);
      await permissions.cancel({ instanceId, taskId: secondTask }, "测试结束");
      await expect(second).resolves.toMatchObject({ decision: "deny" });
    } finally {
      await app.close();
      await kernel.dispose();
    }
  });

  it("自动化任务按 automationTier 判档：常规档不是自动审查也照样审", async () => {
    const captured: PermissionInvocation[] = [];
    const { app, kernel } = assembly({
      onReview: (input) => {
        captured.push(input);
      },
    });
    const permissions = kernel.get("permissions");
    const instanceId = randomUUID();
    const base: PermissionInvocation = {
      instanceId,
      taskId: randomUUID(),
      runId: "run-automation-tier",
      toolCallId: "call-automation-tier",
      agentId: "main",
      role: "main",
      preset: "code",
      scopeGeneration: 1,
      branchGeneration: 1,
      mode: "build",
      approvalCeiling: "build",
      access: "execute",
      toolName: "Bash",
      reviewKind: "command",
      args: { command: "git status" },
    };
    try {
      permissions.applySettings({
        ...DEFAULT_PERMISSION_SETTINGS,
        tier: "default",
        automationTier: "auto-review",
        policy: {
          ...DEFAULT_PERMISSION_SETTINGS.policy,
          aiSafety: { injectionGuard: false, approvalReview: false },
        },
      });
      // 自动化任务（带 goalId）用 automationTier：不命中旧高危字典也要先过模型。
      const automation = permissions.admit({ ...base, goalId: "goal-1" });
      await vi.waitFor(() => expect(captured).toHaveLength(1));
      expect(captured[0]?.autoReviewTier).toBe(true);
      await permissions.cancel({ instanceId, taskId: base.taskId }, "测试结束");
      await expect(automation).resolves.toMatchObject({ decision: "deny" });

      // 同一实例的交互式任务看 tier（default）：旧字典外的命令不请求模型。
      captured.length = 0;
      const taskId = randomUUID();
      const interactive = permissions.admit({
        ...base,
        taskId,
        runId: "run-interactive-tier",
        toolCallId: "call-interactive-tier",
      });
      await vi.waitFor(() =>
        expect(permissions.listPending(instanceId, taskId)).toHaveLength(1),
      );
      expect(captured).toHaveLength(0);
      await permissions.cancel({ instanceId, taskId }, "测试结束");
      await expect(interactive).resolves.toMatchObject({ decision: "deny" });
    } finally {
      await app.close();
      await kernel.dispose();
    }
  });
  it("kernel Bash 调用在 build 模式放行严格只读命令，自定义拒绝/敏感保护优先拦截，非只读进入人审", async () => {
    const instanceId = randomUUID();
    const projectId = randomUUID();
    const taskId = randomUUID();
    const actor: LocalActor = { instanceId, accessClientId: "client-1" };
    const workRoot = await realpath(
      await mkdtemp(join(tmpdir(), "perm-kernel-bash-")),
    );
    const app = Fastify({ logger: false });
    const kernel = composePlugins(testEnv, [createPermissionsPlugin({})], {
      app,
      overrides: {
        approvalReview: {
          review: async () => "manual",
          invalidate() {},
          close() {},
        },
        localAccess: createConsumerLocalAccessService(async () => actor),
        localInstance: createLocalInstanceService({
          repository: { ensure: async () => instanceId },
          dataDir: workRoot,
        }),
        persistence: {} as never,
      },
    });
    const tools = kernel.get("tools") as ToolRegistry;
    const permissions = kernel.get("permissions");
    const scopes = createExecutionScopes({
      repository: {
        load: async () => ({
          preset: "code",
          scope: {
            instanceId,
            projectId,
            taskId,
            generation: 1,
            rootDirectory: workRoot,
            additionalDirectories: [],
            sandboxMode: "workspace-write",
          },
          state: "ready",
          branchGeneration: 1,
        }),
      },
      localInstance: {
        resolve: async () => ({
          instanceId,
          dataDir: workRoot,
        }),
      },
    });
    const handle = await scopes.openTask(actor, taskId);
    tools.register({
      name: "Bash",
      scope: "code",
      access: "execute",
      description: "test bash",
      parameters: {
        type: "object",
        properties: {
          command: { type: "string" },
          env: { type: "object" },
        },
        required: ["command"],
      },
      zodSchema: z.object({
        command: z.string(),
        env: z.record(z.string(), z.string()).optional(),
      }),
      execute: async (args) => `executed:${String(args.command)}`,
    });

    const makeExecCtx = (
      toolCallId: string,
      mode: "build" | "edit" | "plan" | "yolo" = "build",
    ): ToolExecutionContext => ({
      actor,
      runId: "run-1",
      toolCallId,
      scopeHandle: handle,
      codeApproval: {
        ceiling: mode,
        resolve: async () => ({
          mode,
          scopeGeneration: 1,
          branchGeneration: 1,
        }),
      },
    });

    try {
      // 1. build 模式下严格只读命令直接放行，不触发人审
      await expect(
        tools.execute(
          "Bash",
          {
            command:
              "ls apps/server/src/agent apps/server/src/agent/engine apps/server/src/features 2>/dev/null",
          },
          makeExecCtx("call-readonly-ls", "build"),
        ),
      ).resolves.toBe(
        "executed:ls apps/server/src/agent apps/server/src/agent/engine apps/server/src/features 2>/dev/null",
      );
      expect(permissions.listPending(instanceId, taskId)).toHaveLength(0);

      // 2. 带 env 注入的只读命令不得自动放行，必须进入人审
      const envCall = tools.execute(
        "Bash",
        { command: "git status", env: { GIT_DIR: "/tmp/evil" } },
        makeExecCtx("call-env-blocked", "build"),
      );
      await expect
        .poll(() => permissions.listPending(instanceId, taskId).length)
        .toBe(1);
      await permissions.cancel({ instanceId, taskId }, "测试结束");
      await expect(envCall).rejects.toThrow(ToolDeniedError);

      // 3. 命中命令拦截规则 / 敏感保护时硬拒绝，即使命令本身只读也不放行
      permissions.applySettings({
        ...permissions.getSettings(),
        policy: {
          ...permissions.getSettings().policy,
          commandRules: [{ prefix: "ls", action: "deny" }],
        },
      });
      await expect(
        tools.execute(
          "Bash",
          { command: "ls -la" },
          makeExecCtx("call-rule-deny", "build"),
        ),
      ).rejects.toThrow(/拦截/);

      permissions.applySettings({
        ...permissions.getSettings(),
        policy: {
          ...permissions.getSettings().policy,
          commandRules: [],
        },
      });
      await expect(
        tools.execute(
          "Bash",
          { command: "echo sk-abcdefghijklmnopqrstuvwx" },
          makeExecCtx("call-sensitive-deny", "build"),
        ),
      ).rejects.toThrow(/敏感保护/);
    } finally {
      await app.close();
      await kernel.dispose();
      await rm(workRoot, { recursive: true, force: true });
    }
  });

  it("定时任务经 runner 透传 automationId 后映射为 goalId 并受 automationTier 约束", async () => {
    let capturedAutomationId: string | undefined;
    const runner = createCodeUiScheduleRunner({
      localInstance: {
        serviceActor: async () => fakeUser,
      },
      executionScopes: {
        openTask: async () =>
          ({
            describe: () => ({
              instanceId: fakeUser.instanceId,
              taskId: "task-sched-1",
            }),
          }) as never,
      },
      codeUi: {
        createSession: async () => ({
          commandId: "cmd-1",
          status: "accepted",
          revisionAtDecision: 1,
          result: { type: "createSession", sessionId: "task-sched-1" },
        }),
        admitExternalRun: async (
          _actor,
          _handle,
          _commandId,
          _prompt,
          _input,
          options,
        ) => {
          capturedAutomationId = options?.automationId;
          return {
            runId: "run-sched-1",
            commandId: "cmd-2",
            status: "accepted",
            publish: async () => {},
          } as never;
        },
      },
    });

    await runner.run({
      schedule: {
        id: "sched-42",
        projectId: "proj-1",
        prompt: "检查仓库状态",
      } as never,
      triggerKey: "sched-42:2026-12-07T00:00:00Z",
      scheduledFor: "2026-12-07T00:00:00.000Z",
    });

    expect(capturedAutomationId).toBe("schedule:sched-42");

    // 常规档位为 full-access，自动化档位为 default：携带 schedule:<id> 映射的 goalId 时必须走 automationTier（default 拦截写工具）
    const { app, kernel, tools } = assembly();
    try {
      await registerBundleTools(tools);
      const permissions = kernel.get("permissions");
      permissions.applySettings({
        ...DEFAULT_PERMISSION_SETTINGS,
        tier: "full-access",
        automationTier: "default",
      });

      await expect(
        tools.execute(
          "device_write",
          { target: "lamp" },
          {
            actor: fakeUser,
            goalId: capturedAutomationId,
            toolCallId: "call-sched-write",
          },
        ),
      ).rejects.toThrow(ToolDeniedError);

      // 对照：不带 goalId 的常规调用按 tier=full-access 直接放行
      await expect(
        tools.execute(
          "device_write",
          { target: "lamp" },
          {
            actor: fakeUser,
            toolCallId: "call-regular-write",
          },
        ),
      ).resolves.toBe("written");
    } finally {
      await app.close();
      await kernel.dispose();
    }
  });
});
