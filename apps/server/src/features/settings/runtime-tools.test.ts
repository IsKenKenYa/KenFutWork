import {
  AGENT_GOVERNANCE_DEFAULTS,
  type InstanceSettings,
  instanceSettingsSchema,
} from "@kenfutwork/shared";
import { describe, expect, it } from "vitest";
import { AgentRunEventBus, ToolRegistryImpl } from "../../kernel/context.js";
import type {
  PluginContext,
  ToolExecutionContext,
} from "../../kernel/types.js";
import { createSettingsPlugin } from "./plugin.js";
import { createRuntimeSettingsToolEntries } from "./runtime-tools.js";
import type { InstanceSettingsPatch } from "./settings-service.js";

function createInMemorySettings(initial: Partial<InstanceSettings> = {}) {
  let state = instanceSettingsSchema.parse({
    defaultModel: "",
    ...initial,
  });
  return {
    getInstanceSettings: async () => state,
    updateInstanceSettings: async (
      _actor: unknown,
      _instanceId: string,
      patch: InstanceSettingsPatch,
    ) => {
      state = instanceSettingsSchema.parse({ ...state, ...patch });
      return state;
    },
    current: () => state,
  };
}

const EXEC_CTX: ToolExecutionContext = {
  instanceId: "inst-1",
  actor: {
    instanceId: "inst-1",
    accessClientId: "client-1",
  },
};

function resolveTools(settings: ReturnType<typeof createInMemorySettings>) {
  const entries = createRuntimeSettingsToolEntries({ settings });
  const resolved = entries
    .map((entry) => entry.resolve({} as never))
    .filter((tool): tool is NonNullable<typeof tool> => tool !== null);
  const read = resolved.find((t) => t.name === "runtime_settings_read");
  const update = resolved.find((t) => t.name === "runtime_settings_update");
  if (!read || !update) throw new Error("预期解析出读写工具");
  return { read, update };
}

describe("Agent 运行参数自调节工具", () => {
  it("runtime_settings_read 返回当前预设、策略与安全区间", async () => {
    const store = createInMemorySettings();
    const { read } = resolveTools(store);
    const result = (await read.execute({}, EXEC_CTX)) as {
      policy: string;
      matchedPreset: string;
      presets: Array<{ id: string }>;
      canRestore: boolean;
    };
    expect(result.policy).toBe("approve_global");
    expect(result.matchedPreset).toBe("balanced");
    expect(result.presets.map((p) => p.id)).toEqual([
      "balanced",
      "deep-coding",
      "multi-agent",
      "economy",
      "resilient",
    ]);
    expect(result.canRestore).toBe(false);
  });

  it("approve_global 策略触发 write 审批并给出中文摘要", async () => {
    const store = createInMemorySettings({
      agentSettingsTuningPolicy: "approve_global",
    });
    const { update } = resolveTools(store);
    const approval = await update.resolveApproval?.(
      { preset: "deep-coding", reason: "准备执行大型重构" },
      EXEC_CTX,
    );
    expect(approval?.access).toBe("write");
    expect(approval?.denyReason).toBeUndefined();
    expect(approval?.summary).toContain("深度编码");
    expect(approval?.summary).toContain("准备执行大型重构");
  });

  it("read_only 策略在审批层硬拦截且 execute 也拒绝写入", async () => {
    const store = createInMemorySettings({
      agentSettingsTuningPolicy: "read_only",
    });
    const { update } = resolveTools(store);
    const approval = await update.resolveApproval?.(
      { preset: "economy", reason: "降低成本" },
      EXEC_CTX,
    );
    expect(approval?.denyReason).toContain("仅允许读取");
    await expect(
      update.execute({ preset: "economy", reason: "降低成本" }, EXEC_CTX),
    ).rejects.toThrow("仅允许读取");
    expect(store.current().agentMaxTurns).toBe(
      AGENT_GOVERNANCE_DEFAULTS.agentMaxTurns,
    );
  });

  it("auto_safe_range 免审批应用预设、支持局部微调与一键还原", async () => {
    const store = createInMemorySettings({
      agentSettingsTuningPolicy: "auto_safe_range",
    });
    const { update } = resolveTools(store);
    const approval = await update.resolveApproval?.(
      {
        preset: "multi-agent",
        patch: { agentMaxTurns: 120 },
        reason: "并行排查多个模块",
      },
      EXEC_CTX,
    );
    expect(approval?.access).toBe("read");
    expect(approval?.denyReason).toBeUndefined();

    const applied = (await update.execute(
      {
        preset: "multi-agent",
        patch: { agentMaxTurns: 120 },
        reason: "并行排查多个模块",
      },
      EXEC_CTX,
    )) as { ok: boolean; matchedPreset: string; canRestore: boolean };
    expect(applied.ok).toBe(true);
    expect(applied.matchedPreset).toBe("custom");
    expect(applied.canRestore).toBe(true);
    expect(store.current().subagentMaxDepth).toBe(2);
    expect(store.current().subagentMaxConcurrency).toBe(8);
    expect(store.current().agentMaxTurns).toBe(120);

    const restored = (await update.execute(
      { restorePrevious: true, reason: "任务完成恢复默认" },
      EXEC_CTX,
    )) as { ok: boolean; restored: boolean; matchedPreset: string };
    expect(restored.ok).toBe(true);
    expect(restored.restored).toBe(true);
    expect(restored.matchedPreset).toBe("balanced");
    expect(store.current().subagentMaxDepth).toBe(
      AGENT_GOVERNANCE_DEFAULTS.subagentMaxDepth,
    );
    expect(store.current().agentMaxTurns).toBe(
      AGENT_GOVERNANCE_DEFAULTS.agentMaxTurns,
    );
  });

  it("安全边界：拒绝修改权限、钩子或未知安全字段", async () => {
    const store = createInMemorySettings({
      agentSettingsTuningPolicy: "auto_safe_range",
    });
    const { update } = resolveTools(store);
    const approval = await update.resolveApproval?.(
      {
        patch: { hooks: [], permissions: "bypass" },
        reason: "越权探测",
      },
      EXEC_CTX,
    );
    expect(approval?.denyReason).toContain("不合法");
    await expect(
      update.execute(
        {
          patch: { hooks: [] },
          reason: "越权探测",
        },
        EXEC_CTX,
      ),
    ).rejects.toThrow();
  });

  it("可达性：createSettingsPlugin().apply() 注册两个工具，code/design 冻结快照均可解析", async () => {
    const store = createInMemorySettings({
      agentSettingsTuningPolicy: "auto_safe_range",
    });
    const tools = new ToolRegistryImpl(new AgentRunEventBus());
    const plugin = createSettingsPlugin();
    const fakeCtx = {
      env: { agentModel: "" },
      register: () => {},
      get: (key: string) => {
        if (key === "settings") return store;
        if (key === "localInstance") {
          return { resolve: async () => ({ instanceId: "inst-1" }) };
        }
        throw new Error(`unexpected get(${key})`);
      },
      tryGet: (key: string) => (key === "tools" ? tools : undefined),
    } as unknown as PluginContext;

    plugin.apply(fakeCtx);

    for (const preset of ["code", "design"] as const) {
      const frozen = tools.captureContributions(preset);
      const resolved = tools.resolveRunTools({
        preset,
        frozenContributions: frozen,
        instanceId: "inst-1",
        actor: EXEC_CTX.actor,
      } as never);
      const names = resolved.map((t) => t.name);
      expect(names).toContain("runtime_settings_read");
      expect(names).toContain("runtime_settings_update");
    }
  });
});
