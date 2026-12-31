import { LOCAL_AGENTS_PLUGIN_BUNDLE_NAME } from "@kenfutwork/shared";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { TooltipProvider } from "@zui/components/ui/tooltip.js";
import { useExecutionModeController } from "@zui/host/ExecutionModeChip.js";
import { ZCodeIntlProvider } from "@zui/i18n/IntlProvider.js";
import { V4ComposerModeSwitch } from "@zui/v4/composer/V4ComposerModeControls.js";
import { useState } from "react";
import { afterEach, expect, test, vi } from "vitest";

const surfaceJson = vi.fn();

vi.mock("@zui/host/surfaceApi.js", () => ({
  getSurfaceApiBase: () => "",
  surfaceJson: (path: string, init?: RequestInit) => surfaceJson(path, init),
}));

vi.mock("@zui/hooks/useSettingService.js", () => ({
  useSettings: () => ({ settings: null }),
}));

const MODES = {
  modes: [
    { id: "agent", label: "自主" },
    { id: "plan", label: "计划" },
    { id: "solo", label: "对话" },
  ],
};

const PROVIDERS_RESPONSE = {
  providers: [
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
        nativeTools: true,
      },
    },
    {
      id: "opencode:default",
      agentRef: "opencode:default",
      providerId: "opencode",
      displayName: "OpenCode",
      iconKind: "opencode",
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
  ],
};

function ModeSwitchHarness(props: {
  sessionId?: string | null;
  hasMessages?: boolean;
  isGroupChat?: boolean;
  selectedAgentRef?: string;
  onSelectAgentRef?: (agentRef: string) => void;
  onRequestNewChatWithAgent?: (agentRef: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const controller = useExecutionModeController({
    sessionId: props.sessionId ?? null,
  });
  return (
    <ZCodeIntlProvider initialLocale="zh-CN">
      <TooltipProvider>
        <V4ComposerModeSwitch
          disabled={false}
          activeConfigPicker={open ? "mode" : null}
          onConfigPickerOpenChange={(_picker, next) => setOpen(next)}
          executionModeController={controller}
          sessionId={props.sessionId ?? null}
          hasMessages={props.hasMessages ?? false}
          isGroupChat={props.isGroupChat ?? false}
          selectedAgentRef={props.selectedAgentRef ?? "first-party"}
          {...(props.onSelectAgentRef
            ? { onSelectAgentRef: props.onSelectAgentRef }
            : {})}
          {...(props.onRequestNewChatWithAgent
            ? { onRequestNewChatWithAgent: props.onRequestNewChatWithAgent }
            : {})}
        />
      </TooltipProvider>
    </ZCodeIntlProvider>
  );
}

async function openMenu(user: ReturnType<typeof userEvent.setup>) {
  const trigger = await screen.findByTestId("chat-mode-select-trigger");
  await waitFor(() =>
    expect(trigger.getAttribute("aria-expanded")).toBe("false"),
  );
  act(() => trigger.focus());
  await user.keyboard("[Space]");
  await screen.findByRole("menu");
}

afterEach(async () => {
  await act(async () => {
    cleanup();
  });
  vi.unstubAllGlobals();
  surfaceJson.mockReset();
});

test("本机智能体插件启用时弹出三列面板并支持空白会话切换智能体", async () => {
  const user = userEvent.setup();
  surfaceJson.mockImplementation(async (path: string) => {
    if (path === "/api/permissions/tier") {
      return { tier: "default", automationTier: "default" };
    }
    if (path === "/api/execution-modes") return MODES;
    if (path.startsWith("/api/execution-modes/")) return { mode: "agent" };
    if (path === "/api/plugins") {
      return {
        plugins: [
          {
            name: LOCAL_AGENTS_PLUGIN_BUNDLE_NAME,
            installed: true,
            enabled: true,
          },
        ],
      };
    }
    return {};
  });
  const fetchMock = vi.fn(
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes("/api/instance/harness-providers")) {
        return new Response(JSON.stringify(PROVIDERS_RESPONSE), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      if (
        url.includes("/api/conversations/sess-empty/agent") &&
        init?.method === "PATCH"
      ) {
        return new Response(
          JSON.stringify({
            id: "00000000-0000-4000-8000-000000000001",
            projectId: "00000000-0000-4000-8000-000000000002",
            title: "新对话",
            conversationKind: "single",
            agentRef: "opencode:default",
            groupAdminAgentRef: null,
            groupMembers: [],
            updatedAt: "2026-12-24T00:00:00.000Z",
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      return new Response(JSON.stringify({}), { status: 200 });
    },
  );
  vi.stubGlobal("fetch", fetchMock);

  const onSelectAgentRef = vi.fn();
  render(
    <ModeSwitchHarness
      sessionId="sess-empty"
      hasMessages={false}
      selectedAgentRef="first-party"
      onSelectAgentRef={onSelectAgentRef}
    />,
  );

  const trigger = await screen.findByTestId("chat-mode-select-trigger");
  // 对话框工具条不额外展示独立智能体下拉框，保持原有简洁触发器。
  expect(trigger.textContent).toContain("变更前确认");
  expect(trigger.textContent).not.toContain("内置");

  await openMenu(user);
  const agentGroup = await waitFor(() =>
    screen.getByRole("group", { name: "智能体" }),
  );
  expect(agentGroup.parentElement?.className).toContain("overflow-y-auto");
  expect(screen.getByRole("group", { name: "执行方式" })).toBeTruthy();
  const permissionGroup = screen.getByRole("group", { name: "权限" });
  expect(permissionGroup).toBeTruthy();
  expect(screen.getByRole("menuitemradio", { name: /^自动审批/ })).toBeTruthy();
  expect(screen.queryByRole("menuitemradio", { name: /^自动编辑/ })).toBeNull();

  await user.click(screen.getByRole("menuitemradio", { name: "OpenCode" }));
  await waitFor(() =>
    expect(onSelectAgentRef).toHaveBeenCalledWith("opencode:default"),
  );
  expect(
    fetchMock.mock.calls.some(
      ([url, init]) =>
        String(url).includes("/api/conversations/sess-empty/agent") &&
        init?.method === "PATCH",
    ),
  ).toBe(true);
});

test("已有消息的会话点击其他智能体时不静默覆盖，提示新建对话", async () => {
  const user = userEvent.setup();
  surfaceJson.mockImplementation(async (path: string) => {
    if (path === "/api/permissions/tier") {
      return { tier: "default", automationTier: "default" };
    }
    if (path === "/api/execution-modes") return MODES;
    if (path.startsWith("/api/execution-modes/")) return { mode: "agent" };
    if (path === "/api/plugins") {
      return {
        plugins: [
          {
            name: LOCAL_AGENTS_PLUGIN_BUNDLE_NAME,
            installed: true,
            enabled: true,
          },
        ],
      };
    }
    return {};
  });
  const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.includes("/api/instance/harness-providers")) {
      return new Response(JSON.stringify(PROVIDERS_RESPONSE), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    return new Response(JSON.stringify({}), { status: 200 });
  });
  vi.stubGlobal("fetch", fetchMock);

  const onSelectAgentRef = vi.fn();
  const onRequestNewChatWithAgent = vi.fn();
  render(
    <ModeSwitchHarness
      sessionId="sess-busy"
      hasMessages={true}
      selectedAgentRef="first-party"
      onSelectAgentRef={onSelectAgentRef}
      onRequestNewChatWithAgent={onRequestNewChatWithAgent}
    />,
  );

  await openMenu(user);
  await waitFor(() =>
    expect(screen.getByRole("group", { name: "智能体" })).toBeTruthy(),
  );

  await user.click(screen.getByRole("menuitemradio", { name: "OpenCode" }));
  expect(onSelectAgentRef).not.toHaveBeenCalled();
  expect(screen.getByText("已有消息")).toBeTruthy();

  await user.click(screen.getByRole("button", { name: "新建对话" }));
  expect(onRequestNewChatWithAgent).toHaveBeenCalledWith("opencode:default");
});

test("单聊智能体列展示支持切换 KenFutWork 模型的待登录智能体，隐藏不可切换的待登录智能体，选中时自动写入 host-provider", async () => {
  const user = userEvent.setup();
  surfaceJson.mockImplementation(async (path: string) => {
    if (path === "/api/permissions/tier") {
      return { tier: "default", automationTier: "default" };
    }
    if (path === "/api/execution-modes") return MODES;
    if (path.startsWith("/api/execution-modes/")) return { mode: "agent" };
    if (path === "/api/plugins") {
      return {
        plugins: [
          {
            name: LOCAL_AGENTS_PLUGIN_BUNDLE_NAME,
            installed: true,
            enabled: true,
          },
        ],
      };
    }
    return {};
  });

  const providersWithNeedsLogin = {
    providers: [
      PROVIDERS_RESPONSE.providers[0],
      {
        id: "kimi:default",
        agentRef: "kimi:default",
        providerId: "kimi",
        displayName: "Kimi Code",
        iconKind: "kimi",
        available: false,
        binaryPath: "C:\\Tools\\kimi.exe",
        authMode: "native",
        authModes: ["native", "host-provider"],
        capabilities: {
          context: "host",
          compaction: false,
          branch: true,
          subagents: false,
          nativeTools: true,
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
    ],
  };

  let patchedSettingsBody: Record<string, unknown> | null = null;
  const fetchMock = vi.fn(
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes("/api/instance/harness-providers")) {
        return new Response(JSON.stringify(providersWithNeedsLogin), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      if (url.includes("/api/instance/settings") && init?.method === "PATCH") {
        patchedSettingsBody = JSON.parse(String(init.body ?? "{}")) as Record<
          string,
          unknown
        >;
        return new Response(JSON.stringify({ settings: patchedSettingsBody }), {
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
      if (
        url.includes("/api/conversations/sess-needs-login/agent") &&
        init?.method === "PATCH"
      ) {
        return new Response(
          JSON.stringify({
            id: "00000000-0000-4000-8000-000000000011",
            projectId: "00000000-0000-4000-8000-000000000012",
            title: "新对话",
            conversationKind: "single",
            agentRef: "kimi:default",
            groupAdminAgentRef: null,
            groupMembers: [],
            updatedAt: "2026-12-30T00:00:00.000Z",
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      return new Response(JSON.stringify({}), { status: 200 });
    },
  );
  vi.stubGlobal("fetch", fetchMock);

  const onSelectAgentRef = vi.fn();
  render(
    <ModeSwitchHarness
      sessionId="sess-needs-login"
      hasMessages={false}
      selectedAgentRef="first-party"
      onSelectAgentRef={onSelectAgentRef}
    />,
  );

  await openMenu(user);
  await waitFor(() =>
    expect(screen.getByRole("group", { name: "智能体" })).toBeTruthy(),
  );
  expect(screen.getByText("Kimi Code")).toBeTruthy();
  expect(screen.getByText("切内置模型")).toBeTruthy();
  expect(screen.queryByText("Command Code")).toBeNull();

  await user.click(screen.getByRole("menuitemradio", { name: /Kimi Code/ }));
  await waitFor(() =>
    expect(onSelectAgentRef).toHaveBeenCalledWith("kimi:default"),
  );
  expect(patchedSettingsBody).toEqual({
    cliDriverPreferences: {
      kimi: {
        authMode: "host-provider",
        providerInstanceId: "aiping",
        model: "GLM-5.3-Flash",
      },
    },
  });
});
