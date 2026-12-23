import type {
  ProviderInstanceModel,
  ProviderInstanceResponse,
} from "@kenfutwork/shared";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { TooltipProvider } from "@zui/components/ui/tooltip";
import { useModelProviders } from "@zui/hooks/useModelProviders";
import { PlatformProvider } from "@zui/hooks/usePlatform";
import { ServiceProvider } from "@zui/hooks/useServices";
import { ZCodeIntlProvider } from "@zui/i18n/IntlProvider";
import type { ProviderSettingsFormProvider } from "@zui/lib/providerSettingsFormTypes";
import { InlineEditableProviderCard } from "@zui/settings/model-provider-section/InlineEditableProviderCard";
import { ProviderDetailFeedbackBoundary } from "@zui/settings/model-provider-section/ProviderDetailFeedback";
import { useCallback } from "react";
import { afterAll, afterEach, beforeAll, expect, it, vi } from "vitest";
import { CodeHttpChannelClient } from "../src/components/workbench/zcode/host/httpChannelClient";
import { createCodePlatform } from "../src/components/workbench/zcode/host/platform";
import { codeHostNotificationResponse } from "./setup/code-host-http";

const scrollIntoViewDescriptor = Object.getOwnPropertyDescriptor(
  Element.prototype,
  "scrollIntoView",
);
beforeAll(() =>
  Object.defineProperty(Element.prototype, "scrollIntoView", {
    configurable: true,
    value() {},
  }),
);
afterAll(() => {
  if (scrollIntoViewDescriptor)
    Object.defineProperty(
      Element.prototype,
      "scrollIntoView",
      scrollIntoViewDescriptor,
    );
  else Reflect.deleteProperty(Element.prototype, "scrollIntoView");
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  localStorage.clear();
});

function OriginalProviderCard({ collapsed = false }: { collapsed?: boolean }) {
  const operation = useModelProviders({ workspacePath: "/fixture" });
  const save = useCallback(
    async (provider: ProviderSettingsFormProvider) => {
      await operation.saveProvider(provider);
    },
    [operation.saveProvider],
  );
  const provider = operation.modelProviders[0];
  return provider ? (
    <InlineEditableProviderCard
      provider={provider}
      connectionCollapsed={collapsed}
      onSave={save}
      settingsRevision={operation.providerSettingsView?.revision ?? 0}
      onSetPersonalModelEnabled={operation.setPersonalModelEnabled}
      onDeletePersonalModel={operation.deletePersonalModel}
      onTestModel={operation.testModelConnectivity}
      onReorderModelIds={(ids) =>
        operation.reorderProviderModels(provider.providerId, ids)
      }
    />
  ) : null;
}

function renderOriginalCard(
  beforeSave: () => Promise<void> = async () => {},
  native?: ProviderInstanceResponse,
  collapsed = false,
) {
  const provider = {
    ...(native ? { native } : {}),
    ...(native ? { configRevision: native.configRevision } : {}),
    providerId: native?.id ?? "provider-1",
    providerName: "原供应商",
    enabled: true,
    executable: true,
    credentialConfigured: true,
    effectiveConfig: {
      group: "standard-personal",
      access: { type: "api-key" },
      api: {
        type: "openai-chat-completions",
        baseUrl: "https://example.invalid/v1",
      },
    },
    personalConfig: {
      group: "standard-personal",
      access: { type: "api-key" },
      api: {
        type: "openai-chat-completions",
        baseUrl: "https://example.invalid/v1",
      },
    },
    issues: [],
    models:
      native?.models.map((model) => ({
        kind: "candidate",
        modelId: model.id,
        builtin: false,
        effectiveBuiltinConfig: {},
        personalExactConfig: {},
        effectiveConfig: { enabled: model.enabled !== false },
        enabled: model.enabled !== false,
        executable: true,
        selectable: false,
        issues: [],
      })) ?? [],
  };
  const serverView = {
    revision: 1,
    providerTemplates: [],
    providerOrder: ["provider-1"],
    providers: [provider],
  };
  const savedKeys: Array<string | null | undefined> = [];
  const savedOverlays: unknown[] = [];
  const savedModels: unknown[] = [];
  const savedProviders: unknown[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_input, options) => {
      if (String(_input).endsWith("/events"))
        return codeHostNotificationResponse(options?.signal);
      const request = JSON.parse(options.body);
      if (request.service === "providerSettingsService") {
        if (request.method === "saveManagedProvider") {
          savedProviders.push(request.args[0]);
          if (provider.native) {
            Object.assign(provider.native, request.args[0].patch);
            provider.native.configRevision += 1;
            provider.configRevision = provider.native.configRevision;
            serverView.revision += 1;
          }
        }
        if (request.method === "saveManagedModel") {
          savedModels.push(request.args[0]);
          await beforeSave();
          if (provider.native) {
            const draft = request.args[0];
            const originalId = draft.originalModelId;
            const updated = provider.native.models.filter(
              (entry) => entry.id !== originalId,
            );
            const index = provider.native.models.findIndex(
              (entry) => entry.id === originalId,
            );
            updated.splice(index < 0 ? updated.length : index, 0, draft.model);
            provider.native.models = updated;
            provider.native.configRevision += 1;
            provider.configRevision = provider.native.configRevision;
            provider.models = updated.map((model: ProviderInstanceModel) => ({
              kind: "candidate",
              modelId: model.id,
              builtin: false,
              effectiveBuiltinConfig: {},
              personalExactConfig: {},
              effectiveConfig: { enabled: model.enabled !== false },
              enabled: model.enabled !== false,
              executable: true,
              selectable: false,
              issues: [],
            }));
            serverView.revision += 1;
          }
        }
        if (request.method === "savePersonalProviderOverlay") {
          savedOverlays.push(request.args[1]);
          const key = request.args[1].access?.apiKey;
          savedKeys.push(key);
          await beforeSave();
          if (key !== undefined) provider.credentialConfigured = key !== null;
          provider.executable = provider.credentialConfigured;
          serverView.revision += 1;
        }
        // 外部 HTTP 边界仅返回 presence，绝不返回 Key。
        return new Response(JSON.stringify({ result: serverView }));
      }
      return new Response(JSON.stringify({ result: {} }));
    }),
  );
  const client = new CodeHttpChannelClient({
    apiBase: "http://localhost:3001",
  });
  render(
    <ServiceProvider services={client.services}>
      <PlatformProvider platform={createCodePlatform(client)}>
        <ZCodeIntlProvider initialLocale="zh-CN">
          <TooltipProvider>
            <ProviderDetailFeedbackBoundary>
              <OriginalProviderCard collapsed={collapsed} />
            </ProviderDetailFeedbackBoundary>
          </TooltipProvider>
        </ZCodeIntlProvider>
      </PlatformProvider>
    </ServiceProvider>,
  );
  return { client, savedKeys, savedModels, savedProviders, savedOverlays };
}

it("原供应商卡片按真实Flow用途隐藏本机模型编辑，不伪装聊天供应商", async () => {
  const { client } = renderOriginalCard(async () => {}, {
    id: "c0a03eb2-d58c-4637-9fda-c796230a751a",
    name: "Flow连接",
    scope: "local",
    protocol: "dify-engine",
    baseUrl: "https://flow.example.invalid",
    hasCredential: true,
    configRevision: 1,
    enabled: true,
    headerKeys: [],
    models: [],
  });
  try {
    await screen.findByTestId("model-provider-api-key-input");
    expect(screen.queryByRole("button", { name: "添加模型" })).toBeNull();
    expect(
      screen.getByTestId("model-provider-api-format-trigger").textContent,
    ).toContain("Dify");
  } finally {
    await act(async () => client.dispose());
  }
});

it("文本供应商仅展示非媒体模型（隐藏图片和视频），并在存在多类非媒体模型时按用途筛选", async () => {
  const { client } = renderOriginalCard(async () => {}, {
    id: "c0a03eb2-d58c-4637-9fda-c796230a751a",
    name: "文本与语音网关",
    scope: "local",
    protocol: "openai-compatible",
    hasCredential: true,
    configRevision: 1,
    enabled: true,
    headerKeys: [],
    models: [
      { id: "chat-native", name: "对话模型", capability: "chat" },
      { id: "tts-native", name: "语音合成", capability: "tts" },
      { id: "image-native", name: "图片模型", capability: "image" },
      { id: "video-native", name: "视频模型", capability: "video" },
    ],
  });
  try {
    await screen.findByText("chat-native");
    expect(screen.getByText("tts-native")).toBeTruthy();
    expect(screen.queryByText("image-native")).toBeNull();
    expect(screen.queryByText("video-native")).toBeNull();
    expect(screen.queryByRole("tab", { name: /图片/ })).toBeNull();
    expect(screen.queryByRole("tab", { name: /视频/ })).toBeNull();

    await userEvent.click(await screen.findByRole("tab", { name: "语音 1" }));
    expect(screen.getByText("tts-native")).toBeTruthy();
    expect(screen.queryByText("chat-native")).toBeNull();
    await userEvent.type(
      screen.getByRole("textbox", { name: "搜索模型" }),
      "not-found",
    );
    expect(screen.queryByText("tts-native")).toBeNull();
    await userEvent.clear(screen.getByRole("textbox", { name: "搜索模型" }));
    expect(screen.getByText("tts-native")).toBeTruthy();
    await userEvent.click(screen.getByRole("tab", { name: "全部 2" }));
    expect(screen.getByText("chat-native")).toBeTruthy();
  } finally {
    await act(async () => client.dispose());
  }
});

it("文本供应商添加模型弹窗不提供图像和视频用途，支持新增语音或向量模型", async () => {
  const { client, savedModels } = renderOriginalCard(async () => {}, {
    id: "c0a03eb2-d58c-4637-9fda-c796230a751a",
    name: "兼容网关",
    scope: "local",
    protocol: "openai-compatible",
    hasCredential: true,
    configRevision: 3,
    enabled: true,
    headerKeys: [],
    models: [],
  });
  try {
    await userEvent.click(
      await screen.findByRole("button", { name: "添加模型" }),
    );
    act(() => screen.getByLabelText("用途").focus());
    await userEvent.keyboard("[Space]");
    expect(screen.queryByRole("option", { name: "图像" })).toBeNull();
    expect(screen.queryByRole("option", { name: "视频" })).toBeNull();
    await userEvent.click(await screen.findByRole("option", { name: "向量" }));
    expect(screen.queryByLabelText("上下文窗口")).toBeNull();
    await userEvent.type(screen.getByLabelText("模型 ID"), "text-embedding-3");
    await userEvent.type(screen.getByLabelText("名称"), "向量模型");
    await userEvent.click(screen.getByRole("button", { name: "保存" }));
    await waitFor(() =>
      expect(savedModels).toEqual([
        {
          providerId: "c0a03eb2-d58c-4637-9fda-c796230a751a",
          expectedRevision: 3,
          model: {
            id: "text-embedding-3",
            name: "向量模型",
            capability: "embedding",
          },
        },
      ]),
    );
  } finally {
    await act(async () => client.dispose());
  }
});

it("原供应商卡片只显示真实凭证 presence，替换后清本次草稿，明确清除发送 null", async () => {
  const { client, savedKeys } = renderOriginalCard();
  try {
    const input = await screen.findByTestId("model-provider-api-key-input");
    expect(input).toHaveProperty("value", "");
    expect(
      screen.getByRole("button", { name: "清除已保存的 API Key" }),
    ).toHaveProperty("disabled", false);
    await userEvent.type(input, "replacement-private-key");
    await userEvent.tab();
    await waitFor(() => expect(savedKeys).toContain("replacement-private-key"));
    await waitFor(() => expect(input).toHaveProperty("value", ""));
    await userEvent.click(
      screen.getByRole("button", { name: "清除已保存的 API Key" }),
    );
    await waitFor(() => expect(savedKeys.at(-1)).toBeNull());
    await waitFor(() =>
      expect(
        screen.queryByRole("button", { name: "清除已保存的 API Key" }),
      ).toBeNull(),
    );
    expect(input).toHaveProperty("value", "");
  } finally {
    client.dispose();
  }
});

it("原供应商的迟到保存成功不能清掉继续输入的新 Key，新草稿仅在自己的应答后清除", async () => {
  const pending: Array<() => void> = [];
  const { client, savedKeys } = renderOriginalCard(
    () => new Promise<void>((resolve) => pending.push(resolve)),
  );
  try {
    const input = await screen.findByTestId("model-provider-api-key-input");
    await userEvent.type(input, "first-private-key");
    await userEvent.tab();
    await waitFor(() => expect(savedKeys[0]).toBe("first-private-key"));
    await userEvent.click(input);
    await userEvent.clear(input);
    await userEvent.type(input, "newer-private-key");
    await act(async () => {
      pending[0]?.();
    });
    expect(input).toHaveProperty("value", "newer-private-key");
    await userEvent.tab();
    await waitFor(() => expect(savedKeys.at(-1)).toBe("newer-private-key"));
    await act(async () => {
      pending.at(-1)?.();
    });
    await waitFor(() => expect(input).toHaveProperty("value", ""));
  } finally {
    for (const resolve of pending) resolve();
    client.dispose();
  }
});

it("原供应商保存失败保留 Key 草稿，原重试操作成功后才清除", async () => {
  let attempt = 0;
  const { client, savedKeys } = renderOriginalCard(async () => {
    attempt += 1;
    if (attempt === 1) throw new Error("外部服务暂时失败");
  });
  try {
    const input = await screen.findByTestId("model-provider-api-key-input");
    await userEvent.type(input, "retry-private-key");
    await userEvent.tab();
    await screen.findByRole("alert");
    expect(input).toHaveProperty("value", "retry-private-key");
    await userEvent.click(screen.getByRole("button", { name: "重试" }));
    await waitFor(() => expect(input).toHaveProperty("value", ""));
    expect(savedKeys).toEqual(["retry-private-key", "retry-private-key"]);
  } finally {
    client.dispose();
  }
});

it("文本供应商卡切换对话协议并保留未提交请求头草稿，不出现专用媒体协议选项", async () => {
  const { client, savedProviders, savedOverlays } = renderOriginalCard(
    async () => {},
    {
      id: "c0a03eb2-d58c-4637-9fda-c796230a751a",
      name: "对话网关",
      scope: "local",
      protocol: "openai-compatible",
      hasCredential: true,
      configRevision: 1,
      enabled: true,
      headerKeys: [],
      models: [],
    },
    true,
  );
  try {
    await userEvent.click(
      await screen.findByRole("button", { name: "连接设置" }),
    );
    await userEvent.click(screen.getByText("高级"));
    fireEvent.change(screen.getByLabelText("自定义请求头"), {
      target: { value: '{"x-route":"{{sessionId}}"}' },
    });
    expect(screen.queryByRole("tab", { name: "专用媒体" })).toBeNull();
    expect(savedProviders).toEqual([]);
    const trigger = await screen.findByTestId(
      "model-provider-api-format-trigger",
    );
    trigger.focus();
    fireEvent.keyDown(trigger, { key: "Enter" });
    expect(screen.queryByRole("option", { name: "GRSAI" })).toBeNull();
    await userEvent.click(
      await screen.findByRole("option", { name: "Anthropic" }),
    );
    await userEvent.click(screen.getByRole("button", { name: "完成" }));
    await waitFor(() =>
      expect(savedOverlays[0]).toEqual(
        expect.objectContaining({
          api: expect.objectContaining({
            type: "anthropic-messages",
            headers: { "x-route": "{{sessionId}}" },
          }),
        }),
      ),
    );
  } finally {
    await act(async () => client.dispose());
  }
});

it("连接弹窗等待失焦保存完成，失败保留弹窗及当前输入", async () => {
  let rejectSave: (reason: Error) => void = () => {};
  const pendingSave = new Promise<void>((_resolve, reject) => {
    rejectSave = reject;
  });
  const { client, savedKeys } = renderOriginalCard(
    () => pendingSave,
    undefined,
    true,
  );
  try {
    await userEvent.click(
      await screen.findByRole("button", { name: "连接设置" }),
    );
    const input = screen.getByTestId("model-provider-base-url-input");
    await userEvent.clear(input);
    await userEvent.type(input, "https://new.example.invalid");
    await userEvent.click(screen.getByRole("button", { name: "完成" }));
    await waitFor(() => expect(savedKeys.length).toBe(1));
    expect(screen.getByRole("dialog", { name: "连接设置" })).toBeTruthy();
    await act(async () => rejectSave(new Error("连接保存失败，请重试。")));
    const dialog = screen.getByRole("dialog", { name: "连接设置" });
    await within(dialog).findByRole("alert");
    expect(screen.getByTestId("model-provider-base-url-input")).toHaveProperty(
      "value",
      "https://new.example.invalid",
    );
  } finally {
    await act(async () => client.dispose());
  }
});

it("统一连接设置保留自定义头编辑，非法JSON不保存且不丢输入", async () => {
  const { client, savedOverlays } = renderOriginalCard(
    async () => {},
    undefined,
    true,
  );
  try {
    await userEvent.click(
      await screen.findByRole("button", { name: "连接设置" }),
    );
    await userEvent.click(screen.getByText("高级"));
    const input = screen.getByLabelText("自定义请求头");
    fireEvent.change(input, { target: { value: "not-json" } });
    await userEvent.click(screen.getByRole("button", { name: "完成" }));
    await within(screen.getByRole("dialog")).findByRole("alert");
    expect(input).toHaveProperty("value", "not-json");
    expect(savedOverlays).toEqual([]);
    fireEvent.change(input, {
      target: { value: '{"authorization":"fixture"}' },
    });
    await userEvent.click(screen.getByRole("button", { name: "完成" }));
    await within(screen.getByRole("dialog")).findByRole("alert");
    expect(savedOverlays).toEqual([]);
    fireEvent.change(input, {
      target: { value: '{"x-route":"{{sessionId}}"}' },
    });
    await userEvent.click(screen.getByRole("button", { name: "完成" }));
    await waitFor(() =>
      expect(savedOverlays).toEqual([
        expect.objectContaining({
          api: expect.objectContaining({
            headers: { "x-route": "{{sessionId}}" },
          }),
        }),
      ]),
    );
    expect(screen.queryByRole("dialog")).toBeNull();
  } finally {
    await act(async () => client.dispose());
  }
});
