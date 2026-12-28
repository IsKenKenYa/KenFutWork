import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ModelSelectionView } from "@zcode/services";
import { useExecutionModeController } from "@zui/host/ExecutionModeChip.js";
import {
  type PermissionTier,
  PermissionTierSection,
  sessionPermissionTier,
  tierToCodeMode,
} from "@zui/host/PermissionTierControl.js";
import { createComposerSubmissionConfig } from "@zui/v4/composer/composerSubmissionConfig.js";
import { useDraftConfigControl } from "@zui/v4/composer/useDraftConfigControl.js";
import { useMemo } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

// jsdom 没有布局，Base UI 的 Select 滚动选中项时会调用 scrollIntoView。
if (!Element.prototype.scrollIntoView) {
  Object.defineProperty(Element.prototype, "scrollIntoView", {
    configurable: true,
    value() {},
  });
}

const surfaceJson = vi.fn();

vi.mock("@zui/host/surfaceApi.js", () => ({
  surfaceJson: (path: string, init?: RequestInit) => surfaceJson(path, init),
}));

vi.mock("@zui/hooks/useWorkspaceServices.js", () => ({
  useWorkspaceServicesResolution: () => ({
    services: { zcodeAgentService: {} },
    remoteSessionId: null,
  }),
}));

vi.mock("@zui/hooks/useSettingService.js", () => ({
  useSettings: () => ({ settings: null }),
}));

vi.mock("@zui/hooks/useModelSelectionView.js", () => ({
  useModelSelectionServiceView: (
    service: { read: () => ModelSelectionView } | null,
  ) => {
    const view = useMemo(() => service?.read() ?? null, [service]);
    return {
      state: view ? { status: "ready", view } : { status: "loading" },
      reload: () => {},
    };
  },
}));

const { ComposerModeMenu, readyComposerModeTrigger } = await import(
  "./setup/execution-mode-chip.js"
);

const MODES = {
  modes: [
    { id: "agent", label: "自主" },
    { id: "plan", label: "计划" },
    { id: "goal", label: "目标" },
    { id: "creative", label: "创造" },
  ],
};

function createTestModelSelectionView(): ModelSelectionView {
  const selection = {
    providerId: "p1",
    modelId: "m1",
    options: { reasoningLevel: "medium" },
  };
  return {
    revision: 1,
    providers: [
      {
        providerId: "p1",
        providerName: "Provider 1",
        config: { access: { mode: "api-key" } },
        models: [
          {
            modelId: "m1",
            name: "Model 1",
            config: {
              optionSpecs: {
                reasoningLevel: { values: ["low", "medium", "high"] },
              },
            },
          },
        ],
      },
    ],
    preferredSelection: selection,
    effectiveSelection: selection,
  } as unknown as ModelSelectionView;
}

function DraftModeSyncProbe({
  sessionId,
  sessionConfig,
  onSubmission,
}: {
  sessionId: string | null;
  sessionConfig?: {
    mode?: "build" | "edit" | "plan" | "yolo";
    planEnabled?: boolean;
  } | null;
  onSubmission: (
    submission: ReturnType<typeof createComposerSubmissionConfig>,
  ) => void;
}) {
  const modelView = useMemo(() => createTestModelSelectionView(), []);
  const modelService = useMemo(
    () => ({ read: () => modelView }) as never,
    [modelView],
  );
  const draftControl = useDraftConfigControl({
    workspacePath: "/ws/sync-test",
    sessionId,
    sessionConfig: sessionConfig ?? null,
    agentStartupAllowed: false,
    modelSelectionService: modelService,
  });
  const executionController = useExecutionModeController({
    sessionId,
    ...(draftControl.draftConfig.planEnabled !== undefined
      ? { planEnabled: draftControl.draftConfig.planEnabled }
      : {}),
    onSwitchMode: draftControl.handleDraftSwitchMode,
  });
  return (
    <div>
      <ComposerModeMenu
        controller={executionController}
        disabled={false}
        sessionId={sessionId}
        planEnabled={draftControl.draftConfig.planEnabled}
        permissionMode={draftControl.draftConfig.mode}
        draftModeSource={draftControl.composerDraft.modeSource}
        onSwitchMode={draftControl.handleDraftSwitchMode}
        onSyncDefaultMode={draftControl.handleDraftSyncDefaultMode}
      />
      <output data-testid="draft-mode">{draftControl.draftConfig.mode}</output>
      <output data-testid="draft-mode-source">
        {draftControl.composerDraft.modeSource ?? "default"}
      </output>
      <output data-testid="draft-plan">
        {String(Boolean(draftControl.draftConfig.planEnabled))}
      </output>
      <button
        type="button"
        onClick={() =>
          onSubmission(
            createComposerSubmissionConfig(
              {
                ...(draftControl.draftConfig.mode !== undefined
                  ? { mode: draftControl.draftConfig.mode }
                  : {}),
                ...(draftControl.draftConfig.planEnabled !== undefined
                  ? { planEnabled: draftControl.draftConfig.planEnabled }
                  : {}),
                ...(draftControl.draftConfig.modelSelection !== undefined
                  ? { modelSelection: draftControl.draftConfig.modelSelection }
                  : {}),
              },
              modelView,
            ),
          )
        }
      >
        冻结提交
      </button>
    </div>
  );
}

async function openMenu(user: ReturnType<typeof userEvent.setup>) {
  const trigger = await readyComposerModeTrigger();
  await user.click(trigger);
  await screen.findByRole("menu");
}

beforeEach(() => {
  localStorage.clear();
});

afterEach(() => {
  cleanup();
  surfaceJson.mockReset();
});

it("tierToCodeMode 准确映射五种权限档", () => {
  expect(tierToCodeMode("default")).toBe("build");
  expect(tierToCodeMode("auto-approve")).toBe("edit");
  expect(tierToCodeMode("full-access")).toBe("yolo");
  expect(tierToCodeMode("custom")).toBe("build");
  // 自动审查：写入与有副作用命令必须进入审批链，由模型先判，再弹人工请求。
  expect(tierToCodeMode("auto-review")).toBe("build");
});

it("会话按正在使用的权限显示并保留同档位的自定义策略", () => {
  expect(sessionPermissionTier("build", "full-access")).toBe("default");
  expect(sessionPermissionTier("yolo", "default")).toBe("full-access");
  expect(sessionPermissionTier("edit", "full-access")).toBe("auto-approve");
  expect(sessionPermissionTier("build", "auto-review")).toBe("auto-review");
  expect(sessionPermissionTier("build", "custom")).toBe("custom");
});

it("编排器快捷菜单隐藏自动审查档，全局为自动审查档时触发器仍正常展示并保持 build", async () => {
  const user = userEvent.setup();
  surfaceJson.mockImplementation(async (path: string) => {
    if (path === "/api/permissions/tier") {
      return { tier: "auto-review", automationTier: "default" };
    }
    if (path === "/api/execution-modes") return MODES;
    return { mode: "agent" };
  });
  render(<DraftModeSyncProbe sessionId={null} onSubmission={() => {}} />);
  await waitFor(() =>
    expect(screen.getByTestId("draft-mode").textContent).toBe("build"),
  );
  expect(screen.getByTestId("chat-mode-select-trigger").textContent).toContain(
    "自动审查",
  );

  await openMenu(user);
  expect(screen.queryByRole("menuitemradio", { name: /^自动审查/ })).toBeNull();
  expect(screen.getByRole("menuitemradio", { name: /^自动审批/ })).toBeTruthy();
});

it("权限页的自动审查模型可跟随当前模型，也可选独立 BYOK 快模型", async () => {
  const providerId = "c0a03eb2-d58c-4637-9fda-c796230a751a";
  const unconfiguredId = "722f052b-fd06-458b-a231-e43bce5b6613";
  const patches: Array<Record<string, unknown>> = [];
  let settingsReads = 0;
  surfaceJson.mockImplementation(async (path: string, init?: RequestInit) => {
    if (path === "/api/permissions/tier") {
      return {
        tier: "auto-review",
        automationTier: "default",
        rules: { allow: [], deny: [] },
        policy: {},
        approvedForever: [],
      };
    }
    if (path === "/api/instance/settings") {
      if (init?.method === "PATCH") {
        const body = JSON.parse(String(init.body)) as {
          modelDefaults: Record<string, unknown>;
        };
        patches.push(body.modelDefaults);
        return { settings: { modelDefaults: body.modelDefaults } };
      }
      settingsReads += 1;
      return {
        settings: {
          modelDefaults: {
            // 保存前重新读到的最新值：其他页面已把聊天默认模型改成了 chat-new。
            chat: {
              providerId,
              modelId: settingsReads > 1 ? "chat-new" : "chat",
            },
            approval: null,
            image: { mode: "auto" },
            video: { mode: "auto" },
          },
        },
      };
    }
    if (path === "/api/provider-instances") {
      return {
        instances: [
          {
            id: providerId,
            name: "网关",
            protocol: "openai-compatible",
            enabled: true,
            hasCredential: true,
            models: [{ id: "fast", name: "快模型", capability: "chat" }],
          },
          {
            id: unconfiguredId,
            name: "未配凭据",
            protocol: "openai-compatible",
            enabled: true,
            hasCredential: false,
            models: [{ id: "ghost", name: "无凭据模型", capability: "chat" }],
          },
        ],
      };
    }
    return {};
  });
  render(<PermissionTierSection />);

  const select = await screen.findByRole("combobox", {
    name: "自动审查模型",
  });
  await waitFor(() => expect(select).toHaveProperty("disabled", false));
  expect(select.textContent).toContain("跟随当前模型");

  act(() => select.focus());
  await userEvent.keyboard("[Space]");
  await screen.findByRole("option", { name: "网关 / 快模型" });
  // 没有凭据的供应商下的对话模型不能当审查模型。
  expect(
    screen.queryByRole("option", { name: "未配凭据 / 无凭据模型" }),
  ).toBeNull();
  await userEvent.keyboard("[End][Enter]");
  await waitFor(() => expect(patches).toHaveLength(1));
  // 只改 approval；保存前重新读到的聊天默认模型不能被旧快照覆盖。
  expect(patches[0]).toMatchObject({
    approval: { providerId, modelId: "fast" },
    chat: { providerId, modelId: "chat-new" },
    image: { mode: "auto" },
    video: { mode: "auto" },
  });
});

it("已保存的审查模型不在可选列表时保留只读失效回显", async () => {
  const unconfiguredId = "722f052b-fd06-458b-a231-e43bce5b6613";
  const saved = { providerId: unconfiguredId, modelId: "ghost" };
  surfaceJson.mockImplementation(async (path: string) => {
    if (path === "/api/permissions/tier") {
      return {
        tier: "auto-review",
        automationTier: "default",
        rules: { allow: [], deny: [] },
        policy: {},
        approvedForever: [],
      };
    }
    if (path === "/api/instance/settings") {
      return {
        settings: {
          modelDefaults: {
            chat: null,
            approval: saved,
            image: { mode: "auto" },
            video: { mode: "auto" },
          },
        },
      };
    }
    if (path === "/api/provider-instances") {
      return {
        instances: [
          {
            id: unconfiguredId,
            name: "未配凭据",
            protocol: "openai-compatible",
            enabled: true,
            hasCredential: false,
            models: [{ id: "ghost", name: "无凭据模型", capability: "chat" }],
          },
        ],
      };
    }
    return {};
  });
  render(<PermissionTierSection />);

  const select = await screen.findByRole("combobox", {
    name: "自动审查模型",
  });
  await waitFor(() => expect(select).toHaveProperty("disabled", false));
  act(() => select.focus());
  await userEvent.keyboard("[Space]");
  expect(
    await screen.findByRole("option", { name: "模型不可用" }),
  ).toBeTruthy();
  expect(
    screen.queryByRole("option", { name: "未配凭据 / 无凭据模型" }),
  ).toBeNull();
});

it("新建草稿首次读到 full-access 时立即同步 submission.mode 为 yolo", async () => {
  surfaceJson.mockImplementation(async (path: string) => {
    if (path === "/api/permissions/tier") {
      return { tier: "full-access", automationTier: "default" };
    }
    if (path === "/api/execution-modes") return MODES;
    return { mode: "agent" };
  });
  const submissions: Array<ReturnType<typeof createComposerSubmissionConfig>> =
    [];
  render(
    <DraftModeSyncProbe
      sessionId={null}
      onSubmission={(sub) => submissions.push(sub)}
    />,
  );
  await waitFor(() =>
    expect(screen.getByTestId("draft-mode").textContent).toBe("yolo"),
  );
  await userEvent.click(screen.getByRole("button", { name: "冻结提交" }));
  expect(submissions[0]).toMatchObject({ mode: "yolo", planEnabled: false });
});

it("草稿在计划中收紧权限立即影响首发，退出计划后保留选择，保存失败不改变权限", async () => {
  const user = userEvent.setup();
  let currentTier: PermissionTier = "default";
  let failPut = false;
  surfaceJson.mockImplementation(async (path: string, init?: RequestInit) => {
    if (path === "/api/permissions/tier") {
      if (init?.method === "PUT") {
        if (failPut) throw new Error("写入失败");
        currentTier = JSON.parse(String(init.body)).tier as PermissionTier;
        return { tier: currentTier };
      }
      return { tier: currentTier, automationTier: "default" };
    }
    if (path === "/api/execution-modes") return MODES;
    return { mode: "agent" };
  });
  const submissions: Array<ReturnType<typeof createComposerSubmissionConfig>> =
    [];
  render(
    <DraftModeSyncProbe
      sessionId={null}
      onSubmission={(sub) => submissions.push(sub)}
    />,
  );
  await waitFor(() =>
    expect(screen.getByTestId("draft-mode").textContent).toBe("build"),
  );

  await openMenu(user);
  await user.click(screen.getByRole("menuitemradio", { name: /^完全访问/ }));
  await waitFor(() =>
    expect(screen.getByTestId("draft-mode").textContent).toBe("yolo"),
  );

  await openMenu(user);
  await user.click(screen.getByRole("menuitemradio", { name: "计划" }));
  await openMenu(user);
  await user.click(screen.getByRole("menuitemradio", { name: /^变更前确认/ }));
  await waitFor(() =>
    expect(screen.getByTestId("draft-mode").textContent).toBe("build"),
  );
  await user.click(screen.getByRole("button", { name: "冻结提交" }));
  expect(submissions[0]).toMatchObject({ mode: "build", planEnabled: true });
  await openMenu(user);
  await user.click(screen.getByRole("menuitemradio", { name: "自主" }));
  await user.click(screen.getByRole("button", { name: "冻结提交" }));
  expect(submissions[1]).toMatchObject({ mode: "build", planEnabled: false });

  await openMenu(user);
  await user.click(screen.getByRole("menuitemradio", { name: /^自动审批/ }));
  await waitFor(() =>
    expect(screen.getByTestId("draft-mode").textContent).toBe("edit"),
  );

  failPut = true;
  await openMenu(user);
  await user.click(screen.getByRole("menuitemradio", { name: /^变更前确认/ }));
  await waitFor(() =>
    expect(screen.getByTestId("draft-mode").textContent).toBe("edit"),
  );

  await user.click(screen.getByRole("button", { name: "冻结提交" }));
  expect(submissions[2]).toMatchObject({ mode: "edit", planEnabled: false });
});

it("计划不继承全局完全访问，明确选择基础权限后仍需批准计划", async () => {
  const user = userEvent.setup();
  let execMode = "plan";
  surfaceJson.mockImplementation(async (path: string, init?: RequestInit) => {
    if (path === "/api/permissions/tier") {
      if (init?.method === "PUT") {
        return { tier: JSON.parse(String(init.body)).tier };
      }
      return { tier: "full-access", automationTier: "default" };
    }
    if (path === "/api/execution-modes") return MODES;
    if (init?.method === "PUT") {
      execMode = JSON.parse(String(init.body)).mode;
      return { mode: execMode };
    }
    return { mode: execMode };
  });
  const submissions: Array<ReturnType<typeof createComposerSubmissionConfig>> =
    [];
  render(
    <DraftModeSyncProbe
      sessionId="s-plan"
      sessionConfig={{ mode: "plan", planEnabled: true }}
      onSubmission={(sub) => submissions.push(sub)}
    />,
  );
  await readyComposerModeTrigger();
  // plan 模式下不得因为全局是 full-access 而把 mode 升为 yolo
  expect(screen.getByTestId("draft-mode").textContent).toBe("build");
  expect(screen.getByTestId("draft-plan").textContent).toBe("true");

  await openMenu(user);
  await user.click(screen.getByRole("menuitemradio", { name: /^完全访问/ }));
  expect(screen.getByTestId("draft-mode").textContent).toBe("yolo");
  expect(screen.getByTestId("draft-plan").textContent).toBe("true");

  // 切回自主后恢复为当前权限档对应的 yolo（而非固定回退 build）
  await openMenu(user);
  await user.click(screen.getByRole("menuitemradio", { name: "自主" }));
  await waitFor(() => {
    expect(screen.getByTestId("draft-plan").textContent).toBe("false");
    expect(screen.getByTestId("draft-mode").textContent).toBe("yolo");
  });
  await user.click(screen.getByRole("button", { name: "冻结提交" }));
  expect(submissions[0]).toMatchObject({ mode: "yolo", planEnabled: false });
});

it("计划期间权限保存失败，切回自主后仍保留原权限", async () => {
  const user = userEvent.setup();
  let execMode = "plan";
  surfaceJson.mockImplementation(async (path: string, init?: RequestInit) => {
    if (path === "/api/permissions/tier") {
      if (init?.method === "PUT") throw new Error("写入失败");
      return { tier: "default", automationTier: "default" };
    }
    if (path === "/api/execution-modes") return MODES;
    if (path.startsWith("/api/execution-modes/")) {
      if (init?.method === "PUT") {
        execMode = JSON.parse(String(init.body)).mode;
      }
      return { mode: execMode };
    }
    return { mode: "agent" };
  });
  render(
    <DraftModeSyncProbe
      sessionId="s-plan-save-fail"
      sessionConfig={{ mode: "plan", planEnabled: true }}
      onSubmission={() => {}}
    />,
  );
  await readyComposerModeTrigger();
  expect(screen.getByTestId("draft-mode").textContent).toBe("build");

  await openMenu(user);
  await user.click(screen.getByRole("menuitemradio", { name: /^完全访问/ }));
  await waitFor(() =>
    expect(screen.getByTestId("draft-mode-source").textContent).toBe("default"),
  );

  // 退出规划时只做默认同步（source 仍为 default），不把失败档位写成显式模式
  await openMenu(user);
  await user.click(screen.getByRole("menuitemradio", { name: "自主" }));
  await waitFor(() =>
    expect(screen.getByTestId("draft-plan").textContent).toBe("false"),
  );
  expect(screen.getByTestId("draft-mode").textContent).toBe("build");
  expect(screen.getByTestId("draft-mode-source").textContent).toBe("default");
});

it("权限档保存进行中忽略重复的模式快捷键切换", async () => {
  const putBodies: PermissionTier[] = [];
  let releasePut: ((value: unknown) => void) | undefined;
  surfaceJson.mockImplementation(async (path: string, init?: RequestInit) => {
    if (path === "/api/permissions/tier") {
      if (init?.method === "PUT") {
        putBodies.push(JSON.parse(String(init.body)).tier as PermissionTier);
        return await new Promise((resolve) => {
          releasePut = resolve;
        });
      }
      return { tier: "default", automationTier: "default" };
    }
    if (path === "/api/execution-modes") return MODES;
    return { mode: "agent" };
  });
  render(<DraftModeSyncProbe sessionId={null} onSubmission={() => {}} />);
  await waitFor(() =>
    expect(screen.getByTestId("draft-mode").textContent).toBe("build"),
  );

  const trigger = await readyComposerModeTrigger();
  fireEvent.keyDown(window, {
    key: "m",
    code: "KeyM",
    ctrlKey: true,
    shiftKey: true,
  });
  await waitFor(() =>
    expect((trigger as HTMLButtonElement).disabled).toBe(true),
  );
  // 保存未完成时的第二次快捷键必须被丢弃，不能再发一次写入
  fireEvent.keyDown(window, {
    key: "m",
    code: "KeyM",
    ctrlKey: true,
    shiftKey: true,
  });
  expect(putBodies).toEqual(["auto-approve"]);

  releasePut?.({ tier: "auto-approve" });
  await waitFor(() =>
    expect(screen.getByTestId("draft-mode").textContent).toBe("edit"),
  );
  await waitFor(() =>
    expect((trigger as HTMLButtonElement).disabled).toBe(false),
  );
});

it("已有会话显式为 yolo 且全局为 default 时，切进再切出 plan 仍保留原 yolo", async () => {
  const user = userEvent.setup();
  let execMode = "agent";
  surfaceJson.mockImplementation(async (path: string, init?: RequestInit) => {
    if (path === "/api/permissions/tier") {
      return { tier: "default", automationTier: "default" };
    }
    if (path === "/api/execution-modes") return MODES;
    if (init?.method === "PUT") {
      execMode = JSON.parse(String(init.body)).mode;
      return { mode: execMode };
    }
    return { mode: execMode };
  });
  const submissions: Array<ReturnType<typeof createComposerSubmissionConfig>> =
    [];
  render(
    <DraftModeSyncProbe
      sessionId="s-explicit-yolo"
      sessionConfig={{ mode: "yolo", planEnabled: false }}
      onSubmission={(sub) => submissions.push(sub)}
    />,
  );
  await readyComposerModeTrigger();
  expect(screen.getByTestId("draft-mode").textContent).toBe("yolo");

  await openMenu(user);
  await user.click(screen.getByRole("menuitemradio", { name: "计划" }));
  await waitFor(() =>
    expect(screen.getByTestId("draft-plan").textContent).toBe("true"),
  );

  await openMenu(user);
  await user.click(screen.getByRole("menuitemradio", { name: "自主" }));
  await waitFor(() =>
    expect(screen.getByTestId("draft-plan").textContent).toBe("false"),
  );
  expect(screen.getByTestId("draft-mode").textContent).toBe("yolo");

  await user.click(screen.getByRole("button", { name: "冻结提交" }));
  expect(submissions[0]).toMatchObject({ mode: "yolo", planEnabled: false });
});
