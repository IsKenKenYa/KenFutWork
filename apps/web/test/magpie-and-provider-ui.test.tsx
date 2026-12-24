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
import {
  applyDetectionResultsToDraft,
  defaultBaseUrlForProtocol,
  extractChatModelIdsForDetection,
  mediaProtocolsForCapability,
  pruneStaleOriginEndpoints,
} from "../src/components/workbench/zcode/host/ProviderEndpoints";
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
    // 顶部采用「文本模型 / 媒体驱动」双页签分离；文本页只保留全部/启用/禁用，不再混入图片/视频能力筛选。
    expect(screen.getByRole("tab", { name: "文本模型" })).toBeTruthy();
    expect(screen.getByRole("tab", { name: "媒体驱动" })).toBeTruthy();
    const activeRow = await screen.findByTestId(`provider-row-${activeId}`);
    expect(screen.getByTestId(`provider-row-${disabledId}`)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "图片" })).toBeNull();
    expect(screen.queryByRole("button", { name: "视频" })).toBeNull();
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

    // 点击设置图标按钮弹出聚焦编辑弹窗，不再嵌套重复的「接口与模型 / 媒体驱动」选项卡。
    await userEvent.click(
      screen.getByRole("button", { name: "设置 主中转站" }),
    );
    const editor = await screen.findByTestId("provider-editor-dialog");
    const main = within(editor);
    expect(main.queryByRole("tab", { name: "接口与模型" })).toBeNull();
    expect(main.queryByRole("tab", { name: "媒体驱动" })).toBeNull();
    expect(main.getByText("deepseek-r1")).toBeTruthy();
    expect(main.getByRole("button", { name: "检测协议" })).toBeTruthy();
    // 模型列表行保持简洁，不再为每一行铺开协议下拉。
    expect(main.queryByRole("combobox", { name: /deepseek-r1/ })).toBeNull();
    // 「更多端点」隐藏当前主协议（OpenAI Chat），只显示其余对话协议，不再包含图片和视频配置。
    const addresses = main.getByTestId("provider-endpoints-details");
    await userEvent.click(within(addresses).getByText("更多端点"));
    expect(within(addresses).queryByLabelText("OpenAI Chat 地址")).toBeNull();
    expect(within(addresses).queryByLabelText("图片和视频地址")).toBeNull();
    expect(
      within(addresses).queryByRole("group", { name: "图片和视频格式" }),
    ).toBeNull();
    const responses = within(addresses).getByLabelText("OpenAI Responses 地址");
    fireEvent.change(responses, {
      target: { value: "https://responses.example.test" },
    });
    expect(responses).toHaveProperty("value", "https://responses.example.test");
    // 高级折叠区采用直白中文标题「高级」。
    expect(main.getByText("高级")).toBeTruthy();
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
            {
              id: "gpt-image-2",
              name: "GPT Image 2",
              capability: "image",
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

    // 自定义文本供应商仅提供对话协议，「更多端点」隐藏主协议且不含图片和视频字段。
    await userEvent.click(
      within(chooser).getByTestId("add-provider-choice-custom"),
    );
    expect(
      within(dialog).queryByPlaceholderText("输入模型 ID 回车添加"),
    ).toBeNull();
    const api = within(dialog).getByRole("combobox", { name: "接口类型" });
    expect(api.textContent).toContain("OpenAI Chat");
    await userEvent.click(api);
    expect(screen.queryByRole("option", { name: "APIMart" })).toBeNull();
    await userEvent.click(
      await screen.findByRole("option", { name: "Anthropic" }),
    );
    expect(api.textContent).toContain("Anthropic");
    await userEvent.click(api);
    await userEvent.click(
      await screen.findByRole("option", { name: "OpenAI Chat" }),
    );
    const addEndpoints = within(dialog).getByTestId(
      "provider-endpoints-details",
    );
    await userEvent.click(within(addEndpoints).getByText("更多端点"));
    expect(
      within(addEndpoints).queryByLabelText("OpenAI Chat 地址"),
    ).toBeNull();
    expect(within(addEndpoints).queryByLabelText("图片和视频地址")).toBeNull();
    expect(
      within(addEndpoints).getByLabelText("OpenAI Responses 地址"),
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
    fireEvent.change(within(dialog).getByLabelText("接口地址"), {
      target: { value: "https://relay.example.test/v1" },
    });
    fireEvent.change(within(dialog).getByLabelText("API Key"), {
      target: { value: "sk-draft-key" },
    });
    await userEvent.click(
      within(dialog).getByRole("button", { name: "获取模型" }),
    );
    await within(dialog).findByRole("button", { name: "gpt-4.1" });
    // 拉取结果自动排除图片和视频模型，避免混入文本供应商。
    expect(
      within(dialog).queryByRole("button", { name: "gpt-image-2" }),
    ).toBeNull();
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

    // 先经「读取配置」填入外部 Key，再切去「选择模板」，确认预设进入可编辑草稿、
    // 不立即创建空供应商、清除跨来源 Key，且模板模型可勾选切换。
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
      (within(addAgain).getByLabelText("接口地址") as HTMLInputElement).value,
    ).toBe("https://env.example.test/v1");
    expect(
      (within(addAgain).getByLabelText("API Key") as HTMLInputElement).value,
    ).toBe("sk-env-token-9999");

    await userEvent.click(
      within(addAgain).getByRole("button", { name: "返回选择方式" }),
    );
    await userEvent.click(
      within(addAgain).getByTestId("add-provider-choice-templates"),
    );
    const templatePanel = await within(addAgain).findByTestId(
      "provider-templates-panel",
    );
    await userEvent.click(
      within(templatePanel).getByRole("button", { name: "DeepSeek" }),
    );
    expect(createdPayloads).toHaveLength(1);
    expect(
      (within(addAgain).getByLabelText("名称") as HTMLInputElement).value,
    ).toBe("DeepSeek");
    expect(
      (within(addAgain).getByLabelText("接口地址") as HTMLInputElement).value,
    ).toBe("https://api.deepseek.com/v1");
    expect(
      (within(addAgain).getByLabelText("API Key") as HTMLInputElement).value,
    ).toBe("");
    // 模板填充模型默认已选且可点击芯片取消/重新勾选。
    const templateChip = within(addAgain).getByRole("button", {
      name: "deepseek-chat",
    });
    await userEvent.click(templateChip);
    expect(
      within(addAgain).queryByRole("button", { name: "移除 deepseek-chat" }),
    ).toBeNull();
    await userEvent.click(templateChip);
    expect(
      within(addAgain).getByRole("button", { name: "移除 deepseek-chat" }),
    ).toBeTruthy();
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

it("接口检测结果应用仅在逐个检测时锁定单协议模型并保留额外属性，普通检测不锁模型，媒体模型不参与对话探测", () => {
  const models = [
    {
      id: "claude-sonnet-4",
      name: "Claude Sonnet 4",
      capability: "chat" as const,
      contextWindow: 200000,
      maxOutputTokens: 16384,
      vision: true,
      reasoningEfforts: ["low", "high"],
    },
    {
      id: "gpt-4.1",
      name: "GPT 4.1",
      capability: "chat" as const,
      contextWindow: 1047576,
    },
    {
      id: "flux-pro",
      name: "Flux Pro",
      capability: "image" as const,
    },
  ];

  // 媒体模型不纳入对话探测列表。
  expect(extractChatModelIdsForDetection(models)).toEqual([
    "claude-sonnet-4",
    "gpt-4.1",
  ]);

  const detectionResults = [
    {
      api: "completions" as const,
      model: "claude-sonnet-4",
      baseUrl: "https://relay.example.test/v1",
      ok: false,
      elapsedMs: 110,
      error: "HTTP 404",
    },
    {
      api: "anthropic" as const,
      model: "claude-sonnet-4",
      baseUrl: "https://relay.example.test/anthropic",
      ok: true,
      elapsedMs: 65,
    },
    {
      api: "responses" as const,
      model: "gpt-4.1",
      baseUrl: "https://relay.example.test/v1",
      ok: true,
      elapsedMs: 72,
    },
    {
      api: "anthropic" as const,
      model: "gpt-4.1",
      baseUrl: "https://relay.example.test/anthropic",
      ok: true,
      elapsedMs: 80,
    },
  ];

  // 普通「检测接口」（perModel: false）即使不同协议用不同模型试探，绝不把模型锁定到单一协议。
  const protocolOnly = applyDetectionResultsToDraft({
    results: detectionResults,
    currentEndpoints: {
      gemini: "https://manual.example.test/v1beta",
    },
    currentProtocol: "openai-compatible",
    currentChatApi: "completions",
    models,
    perModel: false,
  });
  expect(protocolOnly.protocol).toBe("openai-compatible");
  expect(protocolOnly.chatApi).toBe("responses");
  expect(protocolOnly.endpoints).toEqual({
    gemini: "https://manual.example.test/v1beta",
    anthropic: "https://relay.example.test/anthropic",
    responses: "https://relay.example.test/v1",
  });
  expect(protocolOnly.models[0]?.chatApi).toBeUndefined();
  expect(protocolOnly.models[1]?.chatApi).toBeUndefined();
  const sharedUrl = applyDetectionResultsToDraft({
    results: detectionResults,
    primaryBaseUrl: "https://relay.example.test/v1",
    currentProtocol: "openai-compatible",
    models: protocolOnly.models,
    perModel: false,
  });
  expect(sharedUrl.endpoints).toEqual({});
  expect(
    pruneStaleOriginEndpoints(
      { responses: "https://api.openai.com/v1" },
      defaultBaseUrlForProtocol("openai-compatible"),
      "https://relay.example.test/v1",
    ),
  ).toEqual({});
  expect(
    pruneStaleOriginEndpoints(
      { responses: "https://old.example.test/v1" },
      "https://old.example.test",
      "",
    ),
  ).toEqual({});

  // 「逐个检测」（perModel: true）仅把只通过一种协议的对话模型设为 chatApi，完整保留其余属性。
  const perModelApplied = applyDetectionResultsToDraft({
    results: detectionResults,
    currentEndpoints: {
      gemini: "https://manual.example.test/v1beta",
    },
    currentProtocol: "openai-compatible",
    currentChatApi: "completions",
    models,
    perModel: true,
  });
  expect(perModelApplied.models[0]).toEqual({
    ...models[0],
    chatApi: "anthropic",
  });
  expect(perModelApplied.models[1]).toEqual(models[1]);
  expect(perModelApplied.models[2]).toEqual(models[2]);

  // 切换网关 host 时清除指向旧网关的端点，保留独立 host 的手动端点。
  expect(
    pruneStaleOriginEndpoints(
      {
        anthropic: "https://old.example.test/anthropic",
        gemini: "https://dedicated.example.test/v1beta",
      },
      "https://old.example.test/v1",
      "https://new.example.test/v1",
    ),
  ).toEqual({
    gemini: "https://dedicated.example.test/v1beta",
  });

  // 图片不支持 metaso，视频不支持 google-image，向量等能力不提供媒体协议选择。
  expect(
    mediaProtocolsForCapability("image").map((item) => item.value),
  ).not.toContain("metaso");
  expect(
    mediaProtocolsForCapability("video").map((item) => item.value),
  ).not.toContain("google-image");
  expect(mediaProtocolsForCapability("embedding")).toEqual([]);
});

it("文本供应商模型列表自动隐藏误标为对话的视频模型，并为新模型展示紧凑能力标签", async () => {
  const providerId = "33333333-3333-4333-8333-333333333333";
  const view = buildProviderView({
    providers: [
      {
        providerId,
        providerName: "woowu",
        enabled: true,
        executable: true,
        credentialConfigured: true,
        configRevision: 1,
        effectiveConfig: {
          group: "standard-personal",
          access: { type: "api-key" },
          api: {
            type: "openai-chat-completions",
            baseUrl: "https://ai-space.example.test",
          },
        },
        personalConfig: {
          group: "standard-personal",
          access: { type: "api-key" },
          api: {
            type: "openai-chat-completions",
            baseUrl: "https://ai-space.example.test",
          },
        },
        native: {
          id: providerId,
          scope: "local",
          name: "woowu",
          protocol: "openai-compatible",
          baseUrl: "https://ai-space.example.test",
          hasCredential: true,
          configRevision: 1,
          headerKeys: [],
          enabled: true,
          models: [
            { id: "gpt-6.1-sol", name: "gpt-6.1-sol", capability: "chat" },
            { id: "seed-2.0-lite", name: "seed-2.0-lite", capability: "chat" },
            {
              id: "seed-audio-1.5",
              name: "seed-audio-1.5",
              capability: "chat",
            },
            { id: "wan3.0-video", name: "wan3.0-video", capability: "chat" },
          ],
        },
        models: [
          {
            kind: "candidate",
            modelId: "gpt-6.1-sol",
            builtin: false,
            effectiveBuiltinConfig: {},
            personalExactConfig: {},
            effectiveConfig: {
              enabled: true,
              properties: {
                contextWindow: 1_050_000,
                supportsToolCall: true,
                inputFormat: { supportsImage: true, supportsPdf: true },
              },
              optionSpecs: {
                reasoningLevel: {
                  values: ["none", "low", "medium", "high", "xhigh", "max"],
                },
              },
            },
            enabled: true,
            executable: true,
            selectable: true,
            issues: [],
          },
          {
            kind: "candidate",
            modelId: "seed-2.0-lite",
            builtin: false,
            effectiveBuiltinConfig: {},
            personalExactConfig: {},
            effectiveConfig: {
              enabled: true,
              properties: {
                contextWindow: 256_000,
                supportsToolCall: true,
                inputFormat: { supportsImage: true, supportsPdf: true },
              },
              optionSpecs: {
                reasoningLevel: {
                  values: ["minimal", "low", "medium", "high"],
                },
              },
            },
            enabled: true,
            executable: true,
            selectable: true,
            issues: [],
          },
          {
            kind: "candidate",
            modelId: "seed-audio-1.5",
            builtin: false,
            effectiveBuiltinConfig: {},
            personalExactConfig: {},
            effectiveConfig: {
              enabled: true,
              properties: { contextWindow: 200_000, supportsToolCall: true },
            },
            enabled: true,
            executable: true,
            selectable: true,
            issues: [],
          },
          {
            kind: "candidate",
            modelId: "wan3.0-video",
            builtin: false,
            effectiveBuiltinConfig: {},
            personalExactConfig: {},
            effectiveConfig: {
              enabled: true,
              properties: { contextWindow: 200_000, supportsToolCall: true },
            },
            enabled: true,
            executable: true,
            selectable: true,
            issues: [],
          },
        ],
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
    await screen.findByTestId(`provider-row-${providerId}`);
    await userEvent.click(screen.getByRole("button", { name: "设置 woowu" }));
    const editor = await screen.findByTestId("provider-editor-dialog");
    const main = within(editor);

    // 误存为 chat 的 wan3.0-video 自动归入视频并在文本列表隐藏。
    expect(main.queryByText("wan3.0-video")).toBeNull();
    // seed-audio-1.5 自动归类为「音频」并显示「语音对话」。
    expect(main.getByText("seed-audio-1.5")).toBeTruthy();
    expect(main.getByText("音频")).toBeTruthy();
    expect(main.getByText("语音对话")).toBeTruthy();
    // gpt-6.1-sol 与 seed-2.0-lite 显示紧凑上下文与能力标签。
    expect(main.getByText("1.05M")).toBeTruthy();
    expect(main.getByText("256K")).toBeTruthy();
    expect(main.getAllByText("视觉").length).toBeGreaterThanOrEqual(2);
    expect(main.getAllByText("推理").length).toBeGreaterThanOrEqual(2);
  } finally {
    client.dispose();
  }
});
