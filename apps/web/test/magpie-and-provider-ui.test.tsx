import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { TooltipProvider } from "@zui/components/ui/tooltip";
import { PlatformProvider } from "@zui/hooks/usePlatform";
import { ServiceProvider } from "@zui/hooks/useServices";
import { ZCodeIntlProvider } from "@zui/i18n/IntlProvider";
import { CodingPlanUpgradeDialogProvider } from "@zui/settings/CodingPlanUpgradeDialogProvider";
import { ModelProviderSection } from "@zui/settings/ModelProviderSection";
import { StoreProvider } from "@zui/store/StoreProvider";
import { afterEach, expect, it, vi } from "vitest";
import { CodeHttpChannelClient } from "../src/components/workbench/zcode/host/httpChannelClient";
import { createCodePlatform } from "../src/components/workbench/zcode/host/platform";
import { setSurfaceApiBase } from "../src/components/workbench/zcode/host/surfaceApi";
import { codeHostNotificationResponse } from "./setup/code-host-http";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function buildProviderView(overrides?: {
  providers?: unknown[];
  providerTemplates?: unknown[];
}) {
  return {
    revision: 1,
    providerTemplates: overrides?.providerTemplates ?? [
      {
        templateId: "deepseek",
        templateNameMap: { "zh-CN": "DeepSeek", "en-US": "DeepSeek" },
        config: {
          group: "standard-personal",
          access: { type: "api-key" },
          api: {
            type: "openai-chat-completions",
            baseUrl: "https://api.deepseek.com/v1",
          },
          personalModelIds: ["deepseek-chat"],
        },
      },
    ],
    providerOrder: (overrides?.providers ?? []).map(
      (item) => (item as { providerId: string }).providerId,
    ),
    providers: overrides?.providers ?? [],
  };
}

function renderSection(client: CodeHttpChannelClient) {
  return render(
    <ServiceProvider services={client.services}>
      <PlatformProvider platform={createCodePlatform(client)}>
        <ZCodeIntlProvider initialLocale="zh-CN">
          <StoreProvider broadcastService={client.services.broadcastService}>
            <TooltipProvider>
              <CodingPlanUpgradeDialogProvider>
                <ModelProviderSection workspacePath="/fixture" />
              </CodingPlanUpgradeDialogProvider>
            </TooltipProvider>
          </StoreProvider>
        </ZCodeIntlProvider>
      </PlatformProvider>
    </ServiceProvider>,
  );
}

it("单列供应商列表支持状态切换、精简行操作（设置/开关/更多菜单）与聚焦编辑弹窗", async () => {
  const activeId = "11111111-1111-4111-8111-111111111111";
  const disabledId = "22222222-2222-4222-8222-222222222222";
  const testedCalls: unknown[] = [];
  const view = buildProviderView({
    providers: [
      {
        providerId: activeId,
        providerName: "主中转站",
        enabled: true,
        executable: true,
        credentialConfigured: true,
        configRevision: 1,
        effectiveConfig: {
          group: "standard-personal",
          access: { type: "api-key" },
          api: {
            type: "openai-chat-completions",
            baseUrl: "https://relay.example.test/v1",
          },
        },
        personalConfig: {
          group: "standard-personal",
          access: { type: "api-key" },
          api: {
            type: "openai-chat-completions",
            baseUrl: "https://relay.example.test/v1",
          },
        },
        native: {
          id: activeId,
          scope: "local",
          name: "主中转站",
          protocol: "openai-compatible",
          baseUrl: "https://relay.example.test/v1",
          hasCredential: true,
          configRevision: 1,
          headerKeys: [],
          enabled: true,
          models: [
            { id: "deepseek-r1", name: "DeepSeek R1", capability: "chat" },
          ],
        },
        models: [
          {
            kind: "candidate",
            modelId: "deepseek-r1",
            builtin: false,
            effectiveBuiltinConfig: {},
            personalExactConfig: {},
            effectiveConfig: { enabled: true },
            enabled: true,
            executable: true,
            selectable: true,
            issues: [],
          },
        ],
        issues: [],
      },
      {
        providerId: disabledId,
        providerName: "备用网关",
        enabled: false,
        executable: false,
        credentialConfigured: false,
        configRevision: 1,
        effectiveConfig: {
          group: "standard-personal",
          access: { type: "api-key" },
          api: {
            type: "anthropic-messages",
            baseUrl: "https://backup.example.test",
          },
        },
        personalConfig: {
          group: "standard-personal",
          access: { type: "api-key" },
          api: {
            type: "anthropic-messages",
            baseUrl: "https://backup.example.test",
          },
        },
        models: [],
        issues: [],
      },
    ],
  });

  setSurfaceApiBase("http://localhost:3001");
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input, options) => {
      if (String(input).endsWith("/events")) {
        return codeHostNotificationResponse(options?.signal);
      }
      const call = JSON.parse(String(options?.body ?? "{}"));
      if (call.service === "providerSettingsService") {
        if (call.method === "testModelConnectivity") {
          testedCalls.push(call.args[0]);
          return Response.json({ result: { success: true } });
        }
        return Response.json({ result: view });
      }
      return Response.json({ result: {} });
    }),
  );

  const client = new CodeHttpChannelClient({
    apiBase: "http://localhost:3001",
  });
  await client.connect();
  renderSection(client);

  try {
    // 默认「全部」状态同时显示启用与禁用项；能力筛选仅保留全部/对话/图片/视频。
    const activeRow = await screen.findByTestId(`provider-row-${activeId}`);
    expect(screen.getByTestId(`provider-row-${disabledId}`)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "语音" })).toBeNull();
    expect(screen.queryByRole("button", { name: "向量与重排" })).toBeNull();
    expect(within(activeRow).queryByText("已配 Key")).toBeNull();

    // 切换「启用」「禁用」状态选项卡可按启用状态过滤。
    await userEvent.click(screen.getByRole("tab", { name: "启用" }));
    expect(screen.getByTestId(`provider-row-${activeId}`)).toBeTruthy();
    expect(screen.queryByTestId(`provider-row-${disabledId}`)).toBeNull();
    await userEvent.click(screen.getByRole("tab", { name: "禁用" }));
    expect(screen.queryByTestId(`provider-row-${activeId}`)).toBeNull();
    expect(screen.getByTestId(`provider-row-${disabledId}`)).toBeTruthy();
    await userEvent.click(screen.getByRole("tab", { name: "全部" }));

    // 按模型 ID 搜索时展示「命中 deepseek-r1」标记，输入框占位符精简为「搜索供应商」。
    const searchInput = screen.getByRole("textbox", {
      name: "搜索供应商",
    });
    expect(searchInput.getAttribute("placeholder")).toBe("搜索供应商");
    await userEvent.type(searchInput, "deepseek-r1");
    expect(screen.getByText("命中 deepseek-r1")).toBeTruthy();
    expect(screen.queryByTestId(`provider-row-${disabledId}`)).toBeNull();

    // 行右侧提供设置齿轮、开关与更多（同步/复制/测试/删除）菜单。
    await userEvent.click(screen.getByTestId(`provider-more-${activeId}`));
    expect(await screen.findByRole("menuitem", { name: "同步" })).toBeTruthy();
    expect(screen.getByRole("menuitem", { name: "复制" })).toBeTruthy();
    expect(screen.getByRole("menuitem", { name: "删除" })).toBeTruthy();
    await userEvent.click(screen.getByRole("menuitem", { name: "测试" }));
    await waitFor(() =>
      expect(testedCalls).toEqual([
        expect.objectContaining({
          providerId: activeId,
          modelId: "deepseek-r1",
        }),
      ]),
    );

    // 点击设置图标按钮弹出聚焦编辑弹窗。
    await userEvent.click(
      screen.getByRole("button", { name: "设置 主中转站" }),
    );
    const editor = await screen.findByTestId("provider-editor-dialog");
    expect(within(editor).getByText("deepseek-r1")).toBeTruthy();
  } finally {
    client.dispose();
  }
});

it("添加供应商默认打开手动表单、支持草稿拉取模型，预设模板收纳在二级弹窗内", async () => {
  const createdPayloads: unknown[] = [];
  const discoverPayloads: unknown[] = [];
  const view = buildProviderView();

  setSurfaceApiBase("http://localhost:3001");
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input, options) => {
      const url = String(input);
      if (url.endsWith("/events")) {
        return codeHostNotificationResponse(options?.signal);
      }
      if (url.endsWith("/api/provider-instances/discover-models")) {
        discoverPayloads.push(JSON.parse(String(options?.body)));
        return Response.json({
          endpoint: "https://relay.example.test/v1/models",
          models: [
            {
              id: "gpt-4.1",
              name: "GPT-4.1",
              capability: "chat",
              contextWindow: 1047576,
            },
          ],
        });
      }
      if (
        url.endsWith("/api/provider-instances") &&
        options?.method === "POST"
      ) {
        const body = JSON.parse(String(options.body));
        createdPayloads.push(body);
        return Response.json(
          {
            id: "33333333-3333-4333-8333-333333333333",
            scope: "local",
            name: body.name,
            protocol: body.protocol,
            baseUrl: body.baseUrl,
            hasCredential: true,
            configRevision: 1,
            models: body.models,
            headerKeys: [],
            enabled: true,
          },
          { status: 201 },
        );
      }
      const call = JSON.parse(String(options?.body ?? "{}"));
      if (call.service === "providerSettingsService") {
        return Response.json({ result: view });
      }
      return Response.json({ result: {} });
    }),
  );

  const client = new CodeHttpChannelClient({
    apiBase: "http://localhost:3001",
  });
  await client.connect();
  renderSection(client);

  try {
    const emptyState = await screen.findByTestId("model-provider-empty-state");
    // 主界面没有铺满预设模板卡。
    expect(screen.queryByText("DeepSeek")).toBeNull();

    await userEvent.click(
      within(emptyState).getByRole("button", { name: "添加供应商" }),
    );
    const dialog = await screen.findByTestId("add-provider-dialog");
    // 先进入独立四项选择屏。
    const chooser = await within(dialog).findByTestId("add-provider-chooser");
    expect(within(chooser).getByText("选择模板")).toBeTruthy();
    expect(within(chooser).getByText("读取配置")).toBeTruthy();
    expect(within(chooser).getByText("从 Magpie 同步")).toBeTruthy();
    expect(within(chooser).getByText("自定义")).toBeTruthy();

    // 进入「自定义」：支持文本/创作协议按需切换，复用 ZCode 模型添加与画笔编辑。
    await userEvent.click(
      within(chooser).getByTestId("add-provider-choice-custom"),
    );
    expect(
      within(dialog).queryByPlaceholderText("输入模型 ID 回车添加"),
    ).toBeNull();
    expect(within(dialog).getByRole("tab", { name: "文本" })).toBeTruthy();
    expect(within(dialog).getByRole("tab", { name: "创作" })).toBeTruthy();
    await userEvent.click(within(dialog).getByRole("tab", { name: "创作" }));
    expect(
      within(dialog).queryByRole("button", { name: "OpenAI Chat" }),
    ).toBeNull();
    expect(
      within(dialog).getByRole("combobox", { name: "创作协议" }),
    ).toBeTruthy();
    await userEvent.click(within(dialog).getByRole("tab", { name: "文本" }));
    expect(
      within(dialog).getByRole("button", { name: "OpenAI Chat" }),
    ).toBeTruthy();

    // 复用 ZCode 添加模型弹窗新增模型，并通过画笔图标编辑。
    await userEvent.click(
      within(dialog).getByTestId("add-provider-add-model-button"),
    );
    const modelIdInput = await screen.findByPlaceholderText("模型 ID");
    fireEvent.change(modelIdInput, { target: { value: "custom-model-1" } });
    await userEvent.click(screen.getByRole("button", { name: "保存" }));
    await waitFor(() =>
      expect(within(dialog).getByText("custom-model-1")).toBeTruthy(),
    );
    await userEvent.click(
      within(dialog).getByRole("button", { name: "编辑 custom-model-1" }),
    );
    const editModelInput = await screen.findByPlaceholderText("模型 ID");
    fireEvent.change(editModelInput, { target: { value: "custom-model-2" } });
    await userEvent.click(screen.getByRole("button", { name: "保存" }));
    await waitFor(() =>
      expect(within(dialog).getByText("custom-model-2")).toBeTruthy(),
    );

    // 填写地址与 Key 后直接在未保存草稿上拉取模型。
    fireEvent.change(within(dialog).getByLabelText("网关地址"), {
      target: { value: "https://relay.example.test/v1" },
    });
    fireEvent.change(within(dialog).getByLabelText("API Key"), {
      target: { value: "sk-draft-key" },
    });
    await userEvent.click(
      within(dialog).getByRole("button", { name: "拉取模型" }),
    );
    await within(dialog).findByRole("button", { name: "gpt-4.1" });
    expect(discoverPayloads).toEqual([
      {
        protocol: "openai-compatible",
        baseUrl: "https://relay.example.test/v1",
        apiKey: "sk-draft-key",
      },
    ]);

    // 点选模型并保存。
    await userEvent.click(
      within(dialog).getByRole("button", { name: "gpt-4.1" }),
    );
    await userEvent.click(
      within(dialog).getByRole("button", { name: "保存供应商" }),
    );
    await waitFor(() => expect(createdPayloads).toHaveLength(1));
    expect(createdPayloads[0]).toMatchObject({
      protocol: "openai-compatible",
      baseUrl: "https://relay.example.test/v1",
      apiKey: "sk-draft-key",
      models: [
        expect.objectContaining({ id: "custom-model-2" }),
        expect.objectContaining({ id: "gpt-4.1", contextWindow: 1047576 }),
      ],
    });

    // 顶部栏不再重复出现独立的「接入 Magpie」按钮，统一收口在独立选择屏内。
    expect(
      screen.queryByTestId("model-provider-connect-magpie-button"),
    ).toBeNull();
    await userEvent.click(
      screen.getByTestId("model-provider-add-provider-button"),
    );
    const addAgain = await screen.findByTestId("add-provider-dialog");

    // 选择「选择模板」进入预设模板网格，点击返回可回到选择屏。
    await userEvent.click(
      within(addAgain).getByTestId("add-provider-choice-templates"),
    );
    const templatePanel = await within(addAgain).findByTestId(
      "provider-templates-panel",
    );
    expect(within(templatePanel).getByText("DeepSeek")).toBeTruthy();

    await userEvent.click(
      within(addAgain).getByRole("button", { name: "返回选择方式" }),
    );
    await userEvent.click(
      within(addAgain).getByTestId("add-provider-choice-import"),
    );
    const importPanel = await within(addAgain).findByTestId(
      "provider-import-panel",
    );
    fireEvent.change(within(importPanel).getByLabelText("配置内容"), {
      target: {
        value:
          "OPENAI_BASE_URL=https://env.example.test/v1\nOPENAI_API_KEY=sk-env-token-9999",
      },
    });
    expect(within(importPanel).getByText("已识别配置")).toBeTruthy();
    await userEvent.click(
      within(importPanel).getByRole("button", { name: "填入并继续" }),
    );
    expect(
      (within(addAgain).getByLabelText("网关地址") as HTMLInputElement).value,
    ).toBe("https://env.example.test/v1");
  } finally {
    client.dispose();
  }
});

it("在添加供应商内切换「从 Magpie 同步」自动探测 127.0.0.1:3425 并写入完整模型池与元数据", async () => {
  const createdPayloads: unknown[] = [];
  const view = buildProviderView();

  setSurfaceApiBase("http://localhost:3001");
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input, options) => {
      const url = String(input);
      if (url.endsWith("/events")) {
        return codeHostNotificationResponse(options?.signal);
      }
      if (url.endsWith("/api/provider-instances/discover-models")) {
        return Response.json({
          endpoint: "http://127.0.0.1:3425/v1/models",
          models: [
            {
              id: "group/daily-coding",
              name: "Daily Coding",
              capability: "chat",
              contextWindow: 200000,
              ownedBy: "group",
            },
            {
              id: "deepseek/deepseek-reasoner",
              name: "DeepSeek Reasoner",
              capability: "chat",
              contextWindow: 131072,
              maxOutputTokens: 16384,
              reasoning: true,
              reasoningEfforts: ["low", "medium", "high"],
              ownedBy: "deepseek",
            },
          ],
        });
      }
      if (
        url.endsWith("/api/provider-instances") &&
        options?.method === "POST"
      ) {
        const body = JSON.parse(String(options.body));
        createdPayloads.push(body);
        return Response.json(
          {
            id: "44444444-4444-4444-8444-444444444444",
            scope: "local",
            name: body.name,
            protocol: body.protocol,
            baseUrl: body.baseUrl,
            hasCredential: true,
            configRevision: 1,
            models: body.models,
            headerKeys: [],
            enabled: true,
          },
          { status: 201 },
        );
      }
      const call = JSON.parse(String(options?.body ?? "{}"));
      if (call.service === "providerSettingsService") {
        return Response.json({ result: view });
      }
      return Response.json({ result: {} });
    }),
  );

  const client = new CodeHttpChannelClient({
    apiBase: "http://localhost:3001",
  });
  await client.connect();
  renderSection(client);

  try {
    await screen.findByTestId("model-provider-empty-state");
    await userEvent.click(
      screen.getByTestId("model-provider-add-provider-button"),
    );
    const dialog = await screen.findByTestId("add-provider-dialog");
    await userEvent.click(
      within(dialog).getByTestId("add-provider-choice-magpie"),
    );
    const magpiePanel = await within(dialog).findByTestId(
      "magpie-connect-panel",
    );
    await within(magpiePanel).findByText("group/daily-coding");
    expect(
      within(magpiePanel).getByText("deepseek/deepseek-reasoner"),
    ).toBeTruthy();

    await userEvent.click(
      within(magpiePanel).getByRole("button", { name: "接入 Magpie" }),
    );
    await waitFor(() => expect(createdPayloads).toHaveLength(1));
    expect(createdPayloads[0]).toMatchObject({
      name: "Magpie",
      protocol: "openai-compatible",
      baseUrl: "http://127.0.0.1:3425/v1",
      apiKey: "magpie",
      models: [
        expect.objectContaining({
          id: "group/daily-coding",
          contextWindow: 200000,
        }),
        expect.objectContaining({
          id: "deepseek/deepseek-reasoner",
          contextWindow: 131072,
          maxOutputTokens: 16384,
          reasoningEfforts: ["low", "medium", "high"],
        }),
      ],
    });
  } finally {
    client.dispose();
  }
});
