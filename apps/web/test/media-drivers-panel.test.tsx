import type {
  InstalledMediaDriver,
  ProviderInstanceResponse,
} from "@kenfutwork/shared";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";
import {
  MediaDriversPanel,
  useMediaDrivers,
} from "../src/components/workbench/zcode/host/MediaDriversPanel";
import { MediaDriverTestDialog } from "../src/components/workbench/zcode/host/MediaDriverTestDialog";
import { setSurfaceApiBase } from "../src/components/workbench/zcode/host/surfaceApi";
import { ZCodeIntlProvider } from "../src/components/workbench/zcode/i18n/IntlProvider";

function renderPanel(providers: readonly ProviderInstanceResponse[]) {
  function DriverSettings({
    items,
  }: {
    items: readonly ProviderInstanceResponse[];
  }) {
    return (
      <ZCodeIntlProvider initialLocale="zh-CN">
        <MediaDriversPanel providers={items} driverList={useMediaDrivers()} />
      </ZCodeIntlProvider>
    );
  }
  const { rerender } = render(<DriverSettings items={providers} />);
  return (items: readonly ProviderInstanceResponse[]) =>
    rerender(<DriverSettings items={items} />);
}

afterEach(() => {
  cleanup();
  window.sessionStorage.clear();
  window.localStorage.clear();
  vi.unstubAllGlobals();
});

const SAMPLE_CHAT_PROVIDER: ProviderInstanceResponse = {
  id: "33333333-3333-4333-8333-333333333333",
  scope: "local",
  name: "主对话网关",
  protocol: "openai-compatible",
  baseUrl: "https://llm.example.test/v1",
  hasCredential: true,
  configRevision: 1,
  headerKeys: [],
  enabled: true,
  models: [{ id: "gpt-4.1", name: "GPT-4.1", capability: "chat" }],
};

it("列出已安装与已停用驱动，支持粘贴代码预览、直链获取与查看完整提示词", async () => {
  const installedCalls: unknown[] = [];
  const drivers = [
    {
      id: "custom-gpt-image",
      installationId: "11111111-1111-4111-8111-111111111111",
      generation: 1,
      revision: 1,
      enabled: false,
      currentVersion: {
        id: "22222222-2222-4222-8222-222222222222",
        installationId: "11111111-1111-4111-8111-111111111111",
        generation: 1,
        revision: 1,
        sourceDigest: "a".repeat(64),
        compiledDigest: "b".repeat(64),
        sourceBytes: 120,
        manifest: {
          apiVersion: 1,
          id: "custom-gpt-image",
          version: "1.0.0",
          name: "中转 GPT Image",
          origins: ["https://relay.example.test"],
          connectionFields: [],
          models: [
            { id: "gpt-image-1", name: "GPT Image 1", capability: "image" },
          ],
        },
        methods: ["submit"],
        approvedOrigins: ["https://relay.example.test"],
        createdAt: "2026-12-18T00:00:00.000Z",
      },
    },
  ];

  setSurfaceApiBase("http://localhost:3001");
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input, options) => {
      const url = String(input);
      if (
        url.endsWith("/api/media-drivers") &&
        (!options?.method || options.method === "GET")
      ) {
        return Response.json({ drivers });
      }
      if (url.endsWith("/api/media-drivers/preview")) {
        return Response.json({
          manifest: {
            apiVersion: 1,
            id: "relay-kling",
            version: "1.0.0",
            name: "中转 Kling",
            origins: ["https://video.example.test"],
            connectionFields: [],
            models: [{ id: "kling-v2", name: "Kling V2", capability: "video" }],
          },
          methods: ["submit", "query"],
          sourceDigest: "c".repeat(64),
          compiledDigest: "d".repeat(64),
          sourceBytes: 90,
          maxBytes: 65536,
          validation: "format_only",
        });
      }
      if (url.endsWith("/api/media-drivers") && options?.method === "POST") {
        const body = JSON.parse(String(options.body));
        installedCalls.push(body);
        return Response.json(
          { driver: drivers[0], replayed: false },
          { status: 201 },
        );
      }
      return Response.json({}, { status: 404 });
    }),
  );

  renderPanel([SAMPLE_CHAT_PROVIDER]);

  expect(await screen.findByText("中转 GPT Image")).toBeTruthy();
  expect(screen.getByText("已停用")).toBeTruthy();
  expect(
    screen.getByText("1 个模型 · 开箱即用 · https://relay.example.test"),
  ).toBeTruthy();
  await userEvent.click(screen.getByRole("button", { name: /更多操作/ }));
  expect(
    await screen.findByRole("menuitem", { name: "编辑代码" }),
  ).toBeTruthy();
  await userEvent.keyboard("{Escape}");

  await userEvent.click(screen.getByRole("button", { name: "安装驱动" }));
  const dialog = await screen.findByTestId("media-driver-install-dialog");

  // 展开查看完整提示词，包含 KenFutWork 沙箱 host.request 规范。
  await userEvent.click(within(dialog).getByText("查看完整提示词"));
  const promptBox = within(dialog).getByLabelText("媒体驱动开发提示词");
  expect((promptBox as HTMLTextAreaElement).value).toContain("host.request");

  // 切换到「粘贴代码」模式 → 预览 → 授权域名 → 确认安装。
  await userEvent.click(
    within(dialog).getByRole("button", { name: "粘贴代码" }),
  );
  fireEvent.change(within(dialog).getByLabelText("驱动源码"), {
    target: { value: "export const manifest = {};" },
  });
  await userEvent.click(
    within(dialog).getByRole("button", { name: "校验并预览" }),
  );
  await within(dialog).findByText("中转 Kling");

  const confirmBtn = within(dialog).getByRole("button", { name: "确认安装" });
  expect(confirmBtn).toHaveProperty("disabled", true);
  await userEvent.click(within(dialog).getByRole("checkbox"));
  expect(confirmBtn).toHaveProperty("disabled", false);
  await userEvent.click(confirmBtn);

  await waitFor(() => expect(installedCalls).toHaveLength(1));
  expect(installedCalls[0]).toMatchObject({
    approvedOrigins: ["https://video.example.test"],
    sourceDigest: "c".repeat(64),
  });
});

it("独立 AI 助手对话分析接口文档、右侧实时预览并一键回填到安装弹窗", async () => {
  const agentCalls: unknown[] = [];
  const generatedSource =
    'export const manifest = { apiVersion: 1, id: "relay-gpt-image" };';

  setSurfaceApiBase("http://localhost:3001");
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input, options) => {
      const url = String(input);
      if (url.endsWith("/api/media-drivers") && !options?.method) {
        return Response.json({ drivers: [] });
      }
      if (url.endsWith("/api/media-drivers/agent/chat")) {
        agentCalls.push(JSON.parse(String(options?.body)));
        return Response.json({
          reply: "驱动文件已通过静态检查，请点击使用此代码。",
          toolEvents: [
            {
              name: "fetchDocUrl",
              status: "success",
              summary: "已读取文档：https://docs.example.test/gpt-image",
            },
            {
              name: "submitDriver",
              status: "success",
              summary: "校验通过：中转 GPT Image（1 个模型）",
            },
          ],
          generatedSource,
          preview: {
            manifest: {
              apiVersion: 1,
              id: "relay-gpt-image",
              version: "1.0.0",
              name: "中转 GPT Image",
              origins: ["https://relay.example.test"],
              connectionFields: [
                {
                  key: "apiKey",
                  label: "API Key",
                  secret: true,
                  required: true,
                },
              ],
              models: [
                {
                  id: "gpt-image-1",
                  name: "GPT Image 1",
                  capability: "image",
                  execution: "async",
                  parameters: [],
                },
              ],
            },
            methods: ["submit", "query"],
            sourceDigest: "e".repeat(64),
            compiledDigest: "f".repeat(64),
            sourceBytes: generatedSource.length,
            maxBytes: 1048576,
            validation: "format_only",
          },
        });
      }
      return Response.json({}, { status: 404 });
    }),
  );

  renderPanel([SAMPLE_CHAT_PROVIDER]);

  // 空态即提供 AI 生成驱动入口。
  await screen.findByText("还没有安装媒体驱动");
  await userEvent.click(screen.getByTestId("media-drivers-open-agent-button"));

  const agentDialog = await screen.findByTestId("media-driver-agent-dialog");
  fireEvent.change(within(agentDialog).getByLabelText("发送接口资料或需求"), {
    target: { value: "帮我接入 https://docs.example.test/gpt-image" },
  });
  await userEvent.click(
    within(agentDialog).getByRole("button", { name: "发送" }),
  );

  await within(agentDialog).findByText("中转 GPT Image");
  expect(within(agentDialog).getByText("静态校验通过")).toBeTruthy();
  expect(within(agentDialog).getByText("gpt-image-1")).toBeTruthy();
  expect(agentCalls).toEqual([
    expect.objectContaining({
      providerId: SAMPLE_CHAT_PROVIDER.id,
      modelId: "gpt-4.1",
      messages: [
        {
          role: "user",
          content: "帮我接入 https://docs.example.test/gpt-image",
        },
      ],
    }),
  ]);

  // 点击「使用此代码」自动回到安装弹窗并带出已校验预览。
  await userEvent.click(
    within(agentDialog).getByRole("button", { name: "使用此代码" }),
  );
  const installDialog = await screen.findByTestId(
    "media-driver-install-dialog",
  );
  expect(within(installDialog).getByText("中转 GPT Image")).toBeTruthy();
  expect(
    within(installDialog).getByText("https://relay.example.test"),
  ).toBeTruthy();
});

it("独立编辑媒体供应商配置保留已有凭据授权范围，不依赖文本供应商", async () => {
  const savedPayloads: unknown[] = [];
  const driverWithTwoOrigins: InstalledMediaDriver = {
    id: "acme-image",
    installationId: "11111111-1111-4111-8111-111111111111",
    generation: 1,
    revision: 1,
    enabled: true,
    configured: true,
    currentVersion: {
      id: "22222222-2222-4222-8222-222222222222",
      installationId: "11111111-1111-4111-8111-111111111111",
      generation: 1,
      revision: 1,
      sourceDigest: "a".repeat(64),
      compiledDigest: "b".repeat(64),
      sourceBytes: 120,
      manifest: {
        apiVersion: 1,
        id: "acme-image",
        version: "1.0.0",
        name: "Acme 图像驱动",
        readme:
          "填写 Acme API Key 即可使用。\n文档：https://api.acme.example.test/docs",
        origins: [
          "https://api.acme.example.test",
          "https://cdn.acme.example.test",
        ],
        connectionFields: [
          { key: "apiKey", label: "API Key", secret: true, required: true },
        ],
        models: [
          {
            id: "acme-v1",
            name: "Acme V1",
            capability: "image",
            execution: "sync",
            parameters: [],
          },
        ],
      },
      methods: ["submit"],
      approvedOrigins: [
        "https://api.acme.example.test",
        "https://cdn.acme.example.test",
      ],
      createdAt: "2026-12-19T00:00:00.000Z",
    },
  };

  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input.toString();
      const method = (init?.method ?? "GET").toUpperCase();
      if (url.endsWith("/api/media-drivers") && method === "GET") {
        return Response.json({ drivers: [driverWithTwoOrigins] });
      }
      if (
        url.endsWith("/api/media-drivers/acme-image/config") &&
        method === "GET"
      ) {
        return Response.json({
          connection: {
            id: "44444444-4444-4444-8444-444444444444",
            installationId: driverWithTwoOrigins.installationId,
            driverVersionId: driverWithTwoOrigins.currentVersion.id,
            revision: 2,
            credentialOrigins: ["https://api.acme.example.test"],
            values: {},
            secretKeys: ["apiKey"],
            createdAt: "2026-12-19T00:00:00.000Z",
          },
        });
      }
      if (
        url.endsWith("/api/media-drivers/acme-image/config") &&
        method === "PUT"
      ) {
        savedPayloads.push(JSON.parse(String(init?.body ?? "{}")));
        return Response.json({
          connection: {
            id: "44444444-4444-4444-8444-444444444444",
            installationId: driverWithTwoOrigins.installationId,
            driverVersionId: driverWithTwoOrigins.currentVersion.id,
            revision: 3,
            credentialOrigins: ["https://api.acme.example.test"],
            values: {},
            secretKeys: ["apiKey"],
            createdAt: "2026-12-19T00:00:01.000Z",
          },
          replayed: false,
        });
      }
      return Response.json({}, { status: 404 });
    }),
  );

  // 即使没有任何文本供应商，也能直接独立编辑和保存媒体驱动配置。
  renderPanel([]);
  await screen.findByText("Acme 图像驱动");
  await userEvent.click(screen.getByRole("button", { name: "编辑" }));
  const configDialog = await screen.findByTestId("media-driver-config-dialog");
  expect(
    within(configDialog).getByText(/填写 Acme API Key 即可使用/),
  ).toBeTruthy();
  expect(within(configDialog).getByText("Acme V1")).toBeTruthy();
  expect(
    within(configDialog).queryByRole("combobox", { name: "供应商" }),
  ).toBeNull();

  await userEvent.click(await within(configDialog).findByText(/凭据授权地址/));
  const dialog = within(configDialog);
  const apiCheckbox = dialog.getByRole("checkbox", {
    name: "https://api.acme.example.test",
    checked: true,
  });
  dialog.getByRole("checkbox", {
    name: "https://cdn.acme.example.test",
    checked: false,
  });
  const save = dialog.getByRole("button", { name: "保存" });
  await userEvent.click(apiCheckbox);
  await userEvent.click(save);
  expect(savedPayloads).toEqual([]);
  expect(dialog.getByRole("alert").textContent).toBe(
    "请至少勾选一个允许使用密钥的地址",
  );

  await userEvent.click(apiCheckbox);
  expect(dialog.queryByRole("alert")).toBeNull();
  await userEvent.click(save);
  expect(savedPayloads).toEqual([
    expect.objectContaining({
      expectedRevision: 1,
      expectedConnectionRevision: 2,
      credentialOrigins: ["https://api.acme.example.test"],
    }),
  ]);
});

it("在编辑媒体供应商弹窗内点击模型行的测试按钮立即打开测试弹窗并定位到对应模型", async () => {
  const driverWithTwoModels: InstalledMediaDriver = {
    ...SAMPLE_ENABLED_DRIVER,
    configured: true,
    currentVersion: {
      ...SAMPLE_ENABLED_DRIVER.currentVersion,
      manifest: {
        ...SAMPLE_ENABLED_DRIVER.currentVersion.manifest,
        connectionFields: [
          { key: "apiKey", label: "API Key", secret: true, required: true },
        ],
        models: [
          {
            id: "acme-v1",
            name: "Acme V1",
            capability: "image",
            execution: "sync",
            parameters: [],
          },
          {
            id: "acme-v2",
            name: "Acme V2",
            capability: "video",
            execution: "async",
            parameters: [],
          },
        ],
      },
    },
  };

  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input.toString();
      const method = (init?.method ?? "GET").toUpperCase();
      if (url.endsWith("/api/media-drivers") && method === "GET") {
        return Response.json({ drivers: [driverWithTwoModels] });
      }
      if (
        url.endsWith("/api/media-drivers/acme-image/config") &&
        method === "GET"
      ) {
        return Response.json({
          connection: {
            id: "44444444-4444-4444-8444-444444444444",
            installationId: driverWithTwoModels.installationId,
            driverVersionId: driverWithTwoModels.currentVersion.id,
            revision: 1,
            credentialOrigins: ["https://api.acme.example.test"],
            values: {},
            secretKeys: ["apiKey"],
            createdAt: "2026-12-24T00:00:00.000Z",
          },
        });
      }
      return Response.json({}, { status: 404 });
    }),
  );

  renderPanel([]);
  await screen.findByText("Acme 图像驱动");
  await userEvent.click(screen.getByRole("button", { name: "编辑" }));
  const configDialog = await screen.findByTestId("media-driver-config-dialog");
  const testButtons = within(configDialog).getAllByRole("button", {
    name: "测试",
  });
  expect(testButtons).toHaveLength(2);
  const secondButton = testButtons[1];
  expect(secondButton).toBeTruthy();
  await userEvent.click(secondButton as HTMLElement);

  const testDialog = await screen.findByTestId("media-driver-test-dialog");
  expect(screen.queryByTestId("media-driver-config-dialog")).toBeNull();
  expect(
    within(testDialog).getByRole("combobox", { name: "测试模型" }).textContent,
  ).toContain("Acme V2");
  expect(within(testDialog).getByText("已配置")).toBeTruthy();

  // 关闭测试弹窗后自动返回刚才的「编辑媒体供应商」弹窗。
  await userEvent.click(
    within(testDialog).getByRole("button", { name: "关闭" }),
  );
  expect(screen.queryByTestId("media-driver-test-dialog")).toBeNull();
  expect(await screen.findByTestId("media-driver-config-dialog")).toBeTruthy();
});

const SAMPLE_ENABLED_DRIVER: InstalledMediaDriver = {
  id: "acme-image",
  installationId: "11111111-1111-4111-8111-111111111111",
  generation: 1,
  revision: 1,
  enabled: true,
  currentVersion: {
    id: "22222222-2222-4222-8222-222222222222",
    installationId: "11111111-1111-4111-8111-111111111111",
    generation: 1,
    revision: 1,
    sourceDigest: "a".repeat(64),
    compiledDigest: "b".repeat(64),
    sourceBytes: 120,
    manifest: {
      apiVersion: 1,
      id: "acme-image",
      version: "1.0.0",
      name: "Acme 图像驱动",
      origins: ["https://api.acme.example.test"],
      connectionFields: [],
      models: [
        {
          id: "acme-v1",
          name: "Acme V1",
          capability: "image",
          execution: "sync",
          parameters: [],
        },
      ],
    },
    methods: ["submit"],
    approvedOrigins: ["https://api.acme.example.test"],
    createdAt: "2026-12-19T00:00:00.000Z",
  },
};

it("支持在媒体驱动列表直接打开试跑弹窗执行真实沙箱测试并展示生成结果", async () => {
  const testCalls: unknown[] = [];

  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input.toString();
      const method = (init?.method ?? "GET").toUpperCase();
      if (url.endsWith("/api/media-drivers") && method === "GET") {
        return Response.json({ drivers: [SAMPLE_ENABLED_DRIVER] });
      }
      if (
        url.endsWith("/api/media-drivers/acme-image/test") &&
        method === "POST"
      ) {
        testCalls.push(JSON.parse(String(init?.body ?? "{}")));
        return Response.json({
          state: "succeeded",
          outputs: [
            {
              kind: "image",
              url: "https://cdn.acme.example.test/sample.png",
              mimeType: "image/png",
            },
          ],
          elapsedMs: 128,
        });
      }
      return Response.json({}, { status: 404 });
    }),
  );

  renderPanel([SAMPLE_CHAT_PROVIDER]);
  await screen.findByText("Acme 图像驱动");
  await userEvent.click(screen.getByRole("button", { name: "测试" }));

  const testDialog = await screen.findByTestId("media-driver-test-dialog");
  await userEvent.click(
    within(testDialog).getByRole("button", { name: "开始测试" }),
  );

  await within(testDialog).findByText("测试成功");
  expect(within(testDialog).getByText("128ms")).toBeTruthy();
  expect(testCalls).toEqual([
    expect.objectContaining({
      modelId: "acme-v1",
    }),
  ]);
  expect(testCalls[0]).not.toHaveProperty("providerId");
});

it("试跑弹窗在缺少必填驱动配置时阻断试跑，配好后直接放行且不再选择文本供应商", () => {
  const driverWithRequiredConfig: InstalledMediaDriver = {
    ...SAMPLE_ENABLED_DRIVER,
    currentVersion: {
      ...SAMPLE_ENABLED_DRIVER.currentVersion,
      manifest: {
        ...SAMPLE_ENABLED_DRIVER.currentVersion.manifest,
        connectionFields: [
          { key: "apiKey", label: "API Key", secret: true, required: true },
        ],
      },
    },
  };

  const { rerender } = render(
    <ZCodeIntlProvider initialLocale="zh-CN">
      <MediaDriverTestDialog
        open
        driver={driverWithRequiredConfig}
        connection={null}
        onConfigureConnection={() => {}}
        onClose={() => {}}
      />
    </ZCodeIntlProvider>,
  );

  const dialog = screen.getByTestId("media-driver-test-dialog");
  expect(within(dialog).queryByRole("combobox", { name: "供应商" })).toBeNull();
  expect(within(dialog).getByText("未配置")).toBeTruthy();
  expect(within(dialog).getByRole("button", { name: "编辑配置" })).toBeTruthy();
  expect(
    within(dialog).getByRole("button", { name: "开始测试" }),
  ).toHaveProperty("disabled", true);

  rerender(
    <ZCodeIntlProvider initialLocale="zh-CN">
      <MediaDriverTestDialog
        open
        driver={driverWithRequiredConfig}
        connection={{
          id: "77777777-7777-4777-8777-777777777777",
          installationId: driverWithRequiredConfig.installationId,
          driverVersionId: driverWithRequiredConfig.currentVersion.id,
          revision: 1,
          values: {},
          secretKeys: ["apiKey"],
          credentialOrigins: ["https://api.acme.example.test"],
          createdAt: "2026-12-23T00:00:00.000Z",
        }}
        onConfigureConnection={() => {}}
        onClose={() => {}}
      />
    </ZCodeIntlProvider>,
  );

  expect(within(dialog).getByText("已配置")).toBeTruthy();
  expect(
    within(dialog).getByRole("button", { name: "开始测试" }),
  ).toHaveProperty("disabled", false);
});

it("AI 助手支持 SSE 实时流式推送浏览器工具事件，并在关闭重开后保留对话与 docContext", async () => {
  const agentBodies: Array<Record<string, unknown>> = [];
  const generatedSource =
    'export const manifest = { apiVersion: 1, id: "sse-video" };';
  const ssePreview = {
    manifest: {
      apiVersion: 1,
      id: "sse-video",
      version: "1.0.0",
      name: "SSE 视频驱动",
      origins: ["https://video.example.test"],
      connectionFields: [],
      models: [
        {
          id: "video-pro",
          name: "Video Pro",
          capability: "video",
          execution: "async",
          parameters: [],
        },
      ],
    },
    methods: ["submit", "query"],
    sourceDigest: "a".repeat(64),
    compiledDigest: "b".repeat(64),
    sourceBytes: generatedSource.length,
    maxBytes: 1048576,
    validation: "format_only",
  };

  setSurfaceApiBase("http://localhost:3001");
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.endsWith("/api/media-drivers") && !init?.method) {
        return Response.json({ drivers: [] });
      }
      if (url.endsWith("/api/media-drivers/agent/chat")) {
        const parsed = JSON.parse(String(init?.body ?? "{}")) as Record<
          string,
          unknown
        >;
        agentBodies.push(parsed);
        const encoder = new TextEncoder();
        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            const push = (event: string, data: unknown) => {
              controller.enqueue(
                encoder.encode(
                  `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`,
                ),
              );
            };
            push("tool", {
              event: {
                name: "browser_navigate",
                status: "running",
                summary: "正在用内置浏览器打开：https://apifox.example.test",
              },
            });
            push("tool", {
              event: {
                name: "browser_navigate",
                status: "success",
                summary: "浏览器已渲染：https://apifox.example.test",
              },
            });
            push("delta", { text: "已通过内置浏览器读取接口并生成驱动。" });
            push("preview", {
              generatedSource,
              preview: ssePreview,
            });
            push("done", {
              reply: "已通过内置浏览器读取接口并生成驱动。",
              toolEvents: [
                {
                  name: "browser_navigate",
                  status: "success",
                  summary: "浏览器已渲染：https://apifox.example.test",
                },
              ],
              generatedSource,
              preview: ssePreview,
              docContext:
                "[已读取资料: https://apifox.example.test]\nPOST /v1/video/generations",
            });
            controller.close();
          },
        });
        return new Response(stream, {
          status: 200,
          headers: { "content-type": "text/event-stream; charset=utf-8" },
        });
      }
      return Response.json({}, { status: 404 });
    }),
  );

  renderPanel([SAMPLE_CHAT_PROVIDER]);
  await screen.findByText("还没有安装媒体驱动");
  await userEvent.click(screen.getByTestId("media-drivers-open-agent-button"));

  const dialog1 = await screen.findByTestId("media-driver-agent-dialog");
  fireEvent.change(within(dialog1).getByLabelText("发送接口资料或需求"), {
    target: { value: "帮我读取 https://apifox.example.test" },
  });
  await userEvent.click(within(dialog1).getByRole("button", { name: "发送" }));

  await within(dialog1).findByText("SSE 视频驱动");
  expect(within(dialog1).getByText("浏览器打开")).toBeTruthy();

  // 关闭弹窗再重新打开，历史对话、预览源码与 docContext 应完整恢复。
  await userEvent.keyboard("{Escape}");
  await waitFor(() =>
    expect(screen.queryByTestId("media-driver-agent-dialog")).toBeNull(),
  );

  await userEvent.click(screen.getByTestId("media-drivers-open-agent-button"));
  const dialog2 = await screen.findByTestId("media-driver-agent-dialog");
  expect(within(dialog2).getByText("SSE 视频驱动")).toBeTruthy();
  expect(
    within(dialog2).getByText("已通过内置浏览器读取接口并生成驱动。"),
  ).toBeTruthy();

  // 恢复历史会话后切到浏览器页签应保持空态，不从历史擅自接入。
  await userEvent.click(
    within(dialog2).getByTestId("media-driver-agent-tab-browser"),
  );
  expect(await within(dialog2).findByText("还没有打开页面")).toBeTruthy();

  // 继续发第二轮消息时自动带上已保存的 docContext，并在浏览成功后接入画面且不被 preview/done 抢回页签。
  fireEvent.change(within(dialog2).getByLabelText("发送接口资料或需求"), {
    target: { value: "把超时改长一点" },
  });
  await userEvent.click(within(dialog2).getByRole("button", { name: "发送" }));
  await waitFor(() => expect(agentBodies).toHaveLength(2));
  expect(agentBodies[1]).toMatchObject({
    docContext: expect.stringContaining("POST /v1/video/generations"),
  });
  expect(
    await within(dialog2).findByRole("group", { name: "内嵌浏览器画面" }),
  ).toBeTruthy();
  expect(
    within(dialog2)
      .getByTestId("media-driver-agent-tab-browser")
      .getAttribute("aria-selected"),
  ).toBe("true");

  // 右侧支持在「驱动源码」与「浏览器」实时视图间切换。
  expect(
    within(dialog2).getByTestId("media-driver-agent-tab-source"),
  ).toBeTruthy();
  expect(
    within(dialog2).getByTestId("media-driver-agent-tab-browser"),
  ).toBeTruthy();

  // 点击「新对话」开启新会话同时保留旧对话在「历史」列表中，可随时切回恢复。
  await userEvent.click(
    within(dialog2).getByTestId("media-driver-agent-new-session-button"),
  );
  expect(within(dialog2).queryByText("SSE 视频驱动")).toBeNull();
  await userEvent.click(
    within(dialog2).getByTestId("media-driver-agent-tab-browser"),
  );
  expect(await within(dialog2).findByText("还没有打开页面")).toBeTruthy();
  await userEvent.click(
    within(dialog2).getByTestId("media-driver-agent-tab-source"),
  );
  await userEvent.click(
    within(dialog2).getByTestId("media-driver-agent-history-button"),
  );
  await userEvent.click(
    await screen.findByRole("menuitem", { name: /SSE 视频驱动/ }),
  );
  expect(within(dialog2).getByText("SSE 视频驱动")).toBeTruthy();

  // 点击重置清空当前对话并移除本地持久化记录，恢复干净状态。
  await userEvent.click(within(dialog2).getByRole("button", { name: "重置" }));
  expect(
    window.localStorage.getItem("kfw:media-driver-agent:sessions:v1"),
  ).toBeNull();
  expect(within(dialog2).queryByText("SSE 视频驱动")).toBeNull();
});

it("AI 助手支持停止中止、SSE error 回退草稿，以及在含 Markdown 代码块回复下正常渲染", async () => {
  let callIndex = 0;
  let abortedSignals = 0;
  setSurfaceApiBase("http://localhost:3001");
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.endsWith("/api/media-drivers") && !init?.method) {
        return Response.json({ drivers: [] });
      }
      if (url.endsWith("/api/media-drivers/agent/chat")) {
        callIndex += 1;
        const encoder = new TextEncoder();
        if (callIndex === 1) {
          // 第一次：SSE event: error，测试错误提示与草稿回填。
          const stream = new ReadableStream<Uint8Array>({
            start(controller) {
              controller.enqueue(encoder.encode(": connected\n\n"));
              controller.enqueue(
                encoder.encode(
                  'event: error\ndata: {"message":"模型限流，请稍后再试"}\n\n',
                ),
              );
              controller.close();
            },
          });
          return new Response(stream, {
            status: 200,
            headers: { "content-type": "text/event-stream; charset=utf-8" },
          });
        }
        if (callIndex === 2) {
          // 第二次：长连接等待，用于验证点击「停止」中止请求并回退草稿（不留孤立用户轮次）。
          return new Promise<Response>((_resolve, reject) => {
            init?.signal?.addEventListener("abort", () => {
              abortedSignals += 1;
              reject(new DOMException("Aborted", "AbortError"));
            });
          });
        }
        // 第三次：分片 SSE，含注释心跳与 Markdown 代码块回复（验证 TooltipProvider 覆盖左侧 MessageResponse）。
        const replyWithCode =
          "解析完成：\n\n```ts\nexport const ok = true;\n```";
        const doneJson = JSON.stringify({
          reply: replyWithCode,
          toolEvents: [
            {
              name: "fetchDocUrl",
              status: "error",
              summary: "读取失败：HTTP 404",
            },
          ],
        });
        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(encoder.encode(": connected\r\n\r\n"));
            const frame = `event: done\r\ndata: ${doneJson}\r\n\r\n`;
            controller.enqueue(encoder.encode(frame.slice(0, 24)));
            controller.enqueue(encoder.encode(frame.slice(24)));
            controller.close();
          },
        });
        return new Response(stream, {
          status: 200,
          headers: { "content-type": "text/event-stream; charset=utf-8" },
        });
      }
      return Response.json({}, { status: 404 });
    }),
  );

  renderPanel([SAMPLE_CHAT_PROVIDER]);
  await screen.findByText("还没有安装媒体驱动");
  await userEvent.click(screen.getByTestId("media-drivers-open-agent-button"));
  const dialog = await screen.findByTestId("media-driver-agent-dialog");
  const inputBox = within(dialog).getByLabelText(
    "发送接口资料或需求",
  ) as HTMLTextAreaElement;

  // 1. SSE error 帧：弹出 alert 且恢复草稿输入。
  fireEvent.change(inputBox, { target: { value: "测试错误回退" } });
  await userEvent.click(within(dialog).getByRole("button", { name: "发送" }));
  await within(dialog).findByText("模型限流，请稍后再试");
  expect(inputBox.value).toBe("测试错误回退");

  // 2. 尚未收到输出前点击「停止」：中止请求且恢复草稿输入。
  await userEvent.click(within(dialog).getByRole("button", { name: "发送" }));
  const stopBtn = await within(dialog).findByRole("button", { name: "停止" });
  await userEvent.click(stopBtn);
  await waitFor(() => expect(abortedSignals).toBe(1));
  expect(inputBox.value).toBe("测试错误回退");

  // 3. 分片 SSE + Markdown 代码块回复正常渲染，不因缺少 TooltipProvider 报错。
  await userEvent.click(within(dialog).getByRole("button", { name: "发送" }));
  await within(dialog).findByText("读取失败：HTTP 404");
  expect(within(dialog).getByText(/解析完成/)).toBeTruthy();
});

it("AI 助手支持在预览区直接微调源码并一键重新校验", async () => {
  const generatedSource =
    'export const manifest = { apiVersion: 1, id: "inline-edit" };';
  const previewPayload = {
    manifest: {
      apiVersion: 1,
      id: "inline-edit",
      version: "1.0.0",
      name: "内联编辑驱动",
      origins: ["https://relay.example.test"],
      connectionFields: [],
      models: [
        {
          id: "img-v1",
          name: "Img V1",
          capability: "image",
          execution: "sync",
          parameters: [{ key: "size", label: "尺寸", type: "string" }],
        },
      ],
    },
    methods: ["submit"],
    sourceDigest: "a".repeat(64),
    compiledDigest: "b".repeat(64),
    sourceBytes: generatedSource.length,
    maxBytes: 1048576,
    validation: "format_only",
  };
  let previewCalls = 0;

  setSurfaceApiBase("http://localhost:3001");
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.endsWith("/api/media-drivers") && !init?.method) {
        return Response.json({ drivers: [] });
      }
      if (url.endsWith("/api/media-drivers/agent/chat")) {
        return Response.json({
          reply: "已生成。",
          toolEvents: [],
          generatedSource,
          preview: previewPayload,
        });
      }
      if (url.endsWith("/api/media-drivers/preview")) {
        previewCalls += 1;
        return Response.json({
          ...previewPayload,
          manifest: { ...previewPayload.manifest, name: "内联编辑驱动 v2" },
        });
      }
      return Response.json({}, { status: 404 });
    }),
  );

  renderPanel([SAMPLE_CHAT_PROVIDER]);
  await screen.findByText("还没有安装媒体驱动");
  await userEvent.click(screen.getByTestId("media-drivers-open-agent-button"));
  const dialog = await screen.findByTestId("media-driver-agent-dialog");

  fireEvent.change(within(dialog).getByLabelText("发送接口资料或需求"), {
    target: { value: "生成一个驱动" },
  });
  await userEvent.click(within(dialog).getByRole("button", { name: "发送" }));
  await within(dialog).findByText("内联编辑驱动");
  expect(within(dialog).getByText("1 参")).toBeTruthy();

  await userEvent.click(
    within(dialog).getByRole("button", { name: "编辑源码" }),
  );
  const editor = within(dialog).getByLabelText("编辑驱动源码");
  fireEvent.change(editor, {
    target: { value: `${generatedSource}\n// tweaked` },
  });
  // 未重新校验前禁用「使用此代码」，点「重新校验」后更新预览并重新启用。
  expect(
    within(dialog).getByRole("button", { name: "使用此代码" }),
  ).toHaveProperty("disabled", true);
  await userEvent.click(
    within(dialog).getByRole("button", { name: "重新校验" }),
  );
  await within(dialog).findByText("内联编辑驱动 v2");
  expect(previewCalls).toBe(1);
  expect(
    within(dialog).getByRole("button", { name: "使用此代码" }),
  ).toHaveProperty("disabled", false);
});

it("驱动测试返回视频时渲染自绘高清播放器控件而非原生模糊 controls", async () => {
  const videoDriver: InstalledMediaDriver = {
    id: "woowu-video",
    installationId: "55555555-5555-4555-8555-555555555555",
    generation: 1,
    revision: 1,
    enabled: true,
    configured: true,
    currentVersion: {
      id: "66666666-6666-4666-8666-666666666666",
      installationId: "55555555-5555-4555-8555-555555555555",
      generation: 1,
      revision: 1,
      sourceDigest: "a".repeat(64),
      compiledDigest: "b".repeat(64),
      sourceBytes: 120,
      methods: ["submit", "query"],
      approvedOrigins: ["https://relay.example.test"],
      createdAt: "2026-12-24T00:00:00Z",
      manifest: {
        apiVersion: 1,
        id: "woowu-video",
        version: "1.0.0",
        name: "视频测试驱动",
        origins: ["https://relay.example.test"],
        connectionFields: [
          { key: "apiKey", label: "API Key", secret: true, required: true },
        ],
        models: [
          {
            id: "minimax-h3-g",
            name: "MiniMax H3",
            capability: "video",
            execution: "async",
            parameters: [],
          },
        ],
      },
    },
  };

  setSurfaceApiBase("http://localhost:3001");
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.endsWith("/api/media-drivers") && !init?.method) {
        return Response.json({ drivers: [videoDriver] });
      }
      if (url.endsWith("/api/media-drivers/woowu-video/config")) {
        return Response.json({
          connection: {
            driverId: "woowu-video",
            values: {},
            secretKeys: ["apiKey"],
            allowedOrigins: ["https://relay.example.test"],
            updatedAt: "2026-12-24T00:00:00Z",
          },
        });
      }
      if (url.endsWith("/api/media-drivers/woowu-video/test")) {
        return Response.json({
          state: "succeeded",
          elapsedMs: 420,
          outputs: [
            {
              kind: "video",
              url: "https://cdn.example.test/out.mp4",
            },
          ],
        });
      }
      return Response.json({}, { status: 404 });
    }),
  );

  renderPanel([SAMPLE_CHAT_PROVIDER]);
  await screen.findByText("视频测试驱动");
  await userEvent.click(screen.getByRole("button", { name: "测试" }));

  const testDialog = await screen.findByTestId("media-driver-test-dialog");
  await userEvent.click(
    within(testDialog).getByRole("button", { name: "开始测试" }),
  );

  const player = await within(testDialog).findByTestId("driver-video-player");
  const videoEl = player.querySelector("video");
  expect(videoEl).toBeTruthy();
  expect(videoEl?.hasAttribute("controls")).toBe(false);
  expect(within(player).getByRole("button", { name: "播放视频" })).toBeTruthy();
  expect(within(player).getByRole("slider", { name: "播放进度" })).toBeTruthy();
  expect(within(player).getByRole("button", { name: "静音" })).toBeTruthy();
  expect(within(player).getByRole("button", { name: "全屏播放" })).toBeTruthy();

  // 从外层列表打开的测试弹窗关闭后回到外层列表，不误跳「编辑媒体供应商」。
  await userEvent.click(
    within(testDialog).getByRole("button", { name: "关闭" }),
  );
  expect(screen.queryByTestId("media-driver-test-dialog")).toBeNull();
  expect(screen.queryByTestId("media-driver-config-dialog")).toBeNull();
});

it("弹窗返回链完整：未保存配置先提示、编辑源码取消返回编辑窗、测试切换配置不重复拉取且参数占位符精简", async () => {
  let configFetchCount = 0;
  const driver: InstalledMediaDriver = {
    ...SAMPLE_ENABLED_DRIVER,
    configured: true,
    currentVersion: {
      ...SAMPLE_ENABLED_DRIVER.currentVersion,
      manifest: {
        ...SAMPLE_ENABLED_DRIVER.currentVersion.manifest,
        connectionFields: [
          { key: "apiKey", label: "API Key", secret: true, required: true },
        ],
        models: [
          {
            id: "acme-v1",
            name: "Acme V1",
            capability: "image",
            execution: "sync",
            parameters: [
              {
                key: "quality",
                label: "画质档位（是否支持取决于路由）",
                type: "select",
                options: [{ label: "标准", value: "standard" }],
              },
              {
                key: "size",
                label: "像素尺寸或比例（勿与宽高比同时使用）",
                type: "string",
              },
            ],
          },
        ],
      },
    },
  };

  setSurfaceApiBase("http://localhost:3001");
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input.toString();
      const method = (init?.method ?? "GET").toUpperCase();
      if (url.endsWith("/api/media-drivers") && method === "GET") {
        return Response.json({ drivers: [driver] });
      }
      if (
        url.endsWith("/api/media-drivers/acme-image/config") &&
        method === "GET"
      ) {
        configFetchCount += 1;
        return Response.json({
          connection: {
            id: "44444444-4444-4444-8444-444444444444",
            installationId: driver.installationId,
            driverVersionId: driver.currentVersion.id,
            revision: 1,
            credentialOrigins: ["https://api.acme.example.test"],
            values: {},
            secretKeys: ["apiKey"],
            createdAt: "2026-12-24T00:00:00.000Z",
          },
        });
      }
      if (url.endsWith("/source") && method === "GET") {
        return Response.json({ source: "export const manifest = {};" });
      }
      return Response.json({}, { status: 404 });
    }),
  );

  renderPanel([]);
  await screen.findByText("Acme 图像驱动");

  // 1. 打开编辑媒体供应商 -> 修改 API Key 未保存 -> 点测试应提示先保存。
  await userEvent.click(screen.getByRole("button", { name: "编辑" }));
  const configDialog = await screen.findByTestId("media-driver-config-dialog");
  await waitFor(() => expect(configFetchCount).toBe(1));
  const apiKeyInput = within(configDialog).getByLabelText("API Key");
  await userEvent.type(apiKeyInput, "sk-unsaved-draft");
  await userEvent.click(
    within(configDialog).getByRole("button", { name: "测试" }),
  );
  expect(
    await within(configDialog).findByText("请先保存配置后再测试"),
  ).toBeTruthy();
  expect(screen.queryByTestId("media-driver-test-dialog")).toBeNull();

  // 清空未保存草稿后可进入测试，且参数占位符不重复截断长标签。
  await userEvent.clear(apiKeyInput);
  await userEvent.click(
    within(configDialog).getByRole("button", { name: "测试" }),
  );
  const testDialog = await screen.findByTestId("media-driver-test-dialog");
  expect(within(testDialog).getByPlaceholderText("可选")).toBeTruthy();
  expect(within(testDialog).getByText("请选择")).toBeTruthy();

  // 测试内点「编辑配置」再点「取消」复用已加载配置，不重复请求 /config。
  await userEvent.click(
    within(testDialog).getByRole("button", { name: "编辑配置" }),
  );
  const reopenedConfig = await screen.findByTestId(
    "media-driver-config-dialog",
  );
  expect(configFetchCount).toBe(1);
  await userEvent.click(
    within(reopenedConfig).getByRole("button", { name: "取消" }),
  );
  expect(await screen.findByTestId("media-driver-test-dialog")).toBeTruthy();
  expect(configFetchCount).toBe(1);

  // 关闭测试弹窗回到「编辑媒体供应商」，再点「编辑源码」并取消也回到「编辑媒体供应商」。
  await userEvent.click(
    within(screen.getByTestId("media-driver-test-dialog")).getByRole("button", {
      name: "关闭",
    }),
  );
  const backConfig = await screen.findByTestId("media-driver-config-dialog");
  await userEvent.click(
    within(backConfig).getByRole("button", { name: "编辑源码" }),
  );
  const installDialog = await screen.findByTestId(
    "media-driver-install-dialog",
  );
  expect(screen.queryByTestId("media-driver-config-dialog")).toBeNull();
  await userEvent.click(
    within(installDialog).getByRole("button", { name: "取消" }),
  );
  expect(await screen.findByTestId("media-driver-config-dialog")).toBeTruthy();
});
