import {
  compatReportSchema,
  pluginBundleManifestSchema,
  pluginInstallResponseSchema,
} from "@kenfutwork/shared";
import {
  act,
  cleanup,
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
import { PluginStorePage } from "@zui/settings/PluginStorePage";
import { PluginsSection } from "@zui/settings/PluginsSection";
import { StoreProvider } from "@zui/store/StoreProvider";
import { TabStoreProvider } from "@zui/store/TabStoreProvider";
import { afterEach, expect, it, vi } from "vitest";
import { CodeHttpChannelClient } from "../src/components/workbench/zcode/host/httpChannelClient";
import { createCodePlatform } from "../src/components/workbench/zcode/host/platform";
import { codeHostNotificationResponse } from "./setup/code-host-http";

let client: CodeHttpChannelClient | undefined;
afterEach(() => {
  cleanup();
  client?.dispose();
  vi.unstubAllGlobals();
  localStorage.clear();
});

async function openSourceMarket(
  scenario: {
    unknownInstall?: boolean;
    unknownZipInstall?: boolean;
    incompatible?: boolean;
    installResponse?: Promise<Response>;
  } = {},
  pageMode: "settings" | "store" = "settings",
) {
  const calls: Array<{ service: string; method: string; args: unknown[] }> = [];
  const validateRequests: Array<{ path: string; body: unknown }> = [];
  const zipUploads: Array<{ path: string; file: File }> = [];
  const manifest = pluginBundleManifestSchema.parse({
    name: "source-ui",
    title: "来源插件",
    version: "1.0.0",
    format: "kenfutwork",
  });
  const report = compatReportSchema.parse({
    compatible: !scenario.incompatible,
    format: "kenfutwork",
    name: "source-ui",
    version: "1.0.0",
    requiredCapabilities: [],
    supportedCapabilities: [],
    unsupportedCapabilities: [],
    checkedAt: "2026-10-10T00:00:00Z",
    issues: scenario.incompatible
      ? [
          {
            code: "lifecycle_script_present",
            severity: "blocker",
            message: "安装脚本未获授权",
          },
        ]
      : [],
  });
  let installed = false;
  const info = {
    id: "local__source-ui",
    name: "source-ui",
    description: "来源插件",
    version: "1.0.0",
    enabled: true,
    source: "url",
    marketplace: "kenfutwork-local",
    rootPath: "/packages/source-ui",
    skillRootCount: 0,
    commandRootCount: 0,
    mcpServerNames: [],
    listing: { displayName: "来源插件" },
  };
  vi.stubGlobal("fetch", async (url: string, options?: RequestInit) => {
    if (url.endsWith("/events"))
      return codeHostNotificationResponse(options?.signal ?? undefined);
    if (url.endsWith("/api/plugins/market-sources/validate")) {
      const body = JSON.parse(String(options?.body ?? "{}"));
      validateRequests.push({ path: url, body });
      return Response.json({
        url: body.url,
        name: "Demo Plugin Market",
        description: null,
        count: 3,
        kind: "claude",
      });
    }
    if (
      url.endsWith("/api/plugins/inspect-zip") ||
      url.endsWith("/api/plugins/install-zip")
    ) {
      const form = options?.body;
      if (!(form instanceof FormData)) throw new TypeError("ZIP 上传缺少表单");
      const file = form.get("file");
      if (!(file instanceof File)) throw new TypeError("ZIP 上传缺少文件");
      const inspecting = url.endsWith("/api/plugins/inspect-zip");
      zipUploads.push({ path: inspecting ? "inspect" : "install", file });
      if (inspecting) return Response.json({ manifest, report });
      installed = true;
      if (scenario.unknownZipInstall) throw new TypeError("压缩包安装响应丢失");
      return Response.json(
        pluginInstallResponseSchema.parse({
          installed: {
            id: info.id,
            name: info.name,
            version: info.version,
            enabled: true,
            source: "url",
            installedAt: "2026-10-10T00:00:00Z",
            manifest,
            report,
          },
          report,
        }),
      );
    }
    const call = JSON.parse(String(options?.body));
    calls.push(call);
    if (call.service === "plugin-management") {
      if (call.method === "inspectPluginSource")
        return Response.json({ result: { manifest, report } });
      if (call.method === "installPluginFromSource") {
        installed = true;
        if (scenario.installResponse) return scenario.installResponse;
        if (scenario.unknownInstall) throw new TypeError("安装响应丢失");
        return Response.json({
          result: pluginInstallResponseSchema.parse({
            installed: {
              id: info.id,
              name: info.name,
              version: info.version,
              enabled: true,
              source: "url",
              installedAt: "2026-10-10T00:00:00Z",
              manifest,
              report,
            },
            report,
          }),
        });
      }
      return Response.json({
        result:
          call.method === "listPlugins"
            ? { plugins: installed ? [info] : [], diagnostics: [] }
            : {
                marketplaces: [],
                availablePlugins: [],
                installedPlugins: installed
                  ? [
                      {
                        id: info.id,
                        name: info.name,
                        marketplace: "kenfutwork-local",
                        version: info.version,
                        enabled: true,
                        scope: "user",
                        listing: info.listing,
                      },
                    ]
                  : [],
                restorableBuiltins: [],
                diagnostics: [],
                capability: { supported: true },
              },
      });
    }
    if (call.service === "client-config")
      return Response.json({ result: { pluginStoreOrder: null } });
    return Response.json({ result: null });
  });
  client = new CodeHttpChannelClient({ apiBase: "https://host.example" });
  await client.connect();
  const page = (host: CodeHttpChannelClient) => (
    <ServiceProvider services={host.services}>
      <PlatformProvider platform={createCodePlatform(host)}>
        <ZCodeIntlProvider initialLocale="zh-CN">
          <StoreProvider broadcastService={host.services.broadcastService}>
            <TabStoreProvider>
              <TooltipProvider>
                {pageMode === "settings" ? (
                  <PluginsSection onOpenPluginStore={() => {}} />
                ) : (
                  <PluginStorePage onManageInstalled={() => {}} />
                )}
              </TooltipProvider>
            </TabStoreProvider>
          </StoreProvider>
        </ZCodeIntlProvider>
      </PlatformProvider>
    </ServiceProvider>
  );
  const view = render(page(client));
  return {
    calls,
    validateRequests,
    zipUploads,
    changeHost: (host: CodeHttpChannelClient) => view.rerender(page(host)),
  };
}

it("插件设置菜单可从 URL 安装，输入不合法前不能提交", async () => {
  const { calls } = await openSourceMarket();
  await waitFor(() =>
    expect(calls.some((call) => call.method === "getPluginsOverview")).toBe(
      true,
    ),
  );
  await userEvent.click(await screen.findByTestId("plugin-settings-add"));
  await userEvent.click(
    await screen.findByRole("menuitem", { name: "从 URL 安装" }),
  );
  expect(
    await screen.findByRole("dialog", { name: "从 URL 安装插件" }),
  ).not.toBeNull();
  const source = screen.getByRole("textbox", { name: "GitHub 仓库链接" });
  await userEvent.type(source, "https://github.com/example/插件😀");
  expect(
    screen.getByRole("button", { name: "安装" }).hasAttribute("disabled"),
  ).toBe(true);
  await userEvent.keyboard("{Escape}");
  expect(
    calls.filter((call) => call.method === "installPluginFromSource"),
  ).toEqual([]);
});

it("插件市场页去掉副标题、顶栏齿轮与内侧市场源按钮，刷新位于搜索框右侧；插件管理外侧打开统一市场源弹窗", async () => {
  const store = await openSourceMarket({}, "store");
  await waitFor(() =>
    expect(
      store.calls.some((call) => call.method === "getPluginsOverview"),
    ).toBe(true),
  );
  expect(screen.queryByTestId("plugin-store-create")).toBeNull();
  expect(screen.queryByTestId("plugin-add-menu")).toBeNull();
  expect(screen.queryByTestId("plugin-store-sources-open")).toBeNull();
  expect(screen.queryByTestId("plugin-store-manage-sources")).toBeNull();
  expect(
    screen.queryByText("用插件为 KenFutWork 扩展技能、命令与 MCP 能力"),
  ).toBeNull();
  // 搜索框与刷新按钮处于同一行容器内，刷新在搜索框右侧
  const search = screen.getByTestId("plugin-store-search");
  const refresh = screen.getByTestId("plugin-store-refresh");
  expect(
    search.compareDocumentPosition(refresh) & Node.DOCUMENT_POSITION_FOLLOWING,
  ).not.toBe(0);
  // 市场源切换 pill 只显示文字（无数量与地球图标）
  const allPill = screen.getByTestId("plugin-store-source-pill-all");
  expect(allPill.textContent).toBe("全部");
  expect(allPill.querySelector("svg")).toBeNull();

  cleanup();
  const { calls, validateRequests } = await openSourceMarket({}, "settings");
  await waitFor(() =>
    expect(calls.some((call) => call.method === "getPluginsOverview")).toBe(
      true,
    ),
  );
  await userEvent.click(screen.getByTestId("plugin-settings-add"));
  await userEvent.click(
    await screen.findByRole("menuitem", { name: "添加市场" }),
  );
  const dialog = await screen.findByTestId("plugin-store-sources-dialog");
  expect(within(dialog).getByText("市场源")).not.toBeNull();
  expect(within(dialog).queryByText("外部市场源未接入")).toBeNull();
  const openAdd = within(dialog).getByTestId("plugin-store-sources-open-add");
  expect(openAdd.textContent?.trim()).toBe("添加插件市场");
  expect(openAdd.getAttribute("data-variant")).toBe("outline");
  expect(openAdd.className).not.toContain("bg-primary");
  expect(openAdd.className).not.toContain("bg-[var(--kf-primary)]");
  await userEvent.click(openAdd);
  const addDialog = await screen.findByTestId("market-source-add-dialog");
  expect(
    within(addDialog).getByTestId("marketplace-source-name-input"),
  ).not.toBeNull();
  const urlInput = within(addDialog).getByTestId(
    "marketplace-source-input",
  ) as HTMLInputElement;
  expect(urlInput.placeholder).toContain("JSON 需含 plugins");
  expect(
    within(addDialog).getByTestId("marketplace-source-validate"),
  ).not.toBeNull();
  expect(
    (
      within(addDialog).getByTestId(
        "marketplace-source-add",
      ) as HTMLButtonElement
    ).disabled,
  ).toBe(true);
  await userEvent.type(urlInput, "https://example.com/marketplace.json");
  await userEvent.click(
    within(addDialog).getByTestId("marketplace-source-validate"),
  );
  await within(addDialog).findByText(
    /校验通过：Claude · Demo Plugin Market · 3 个插件/,
  );
  expect(validateRequests).toEqual([
    {
      path: expect.stringContaining("/api/plugins/market-sources/validate"),
      body: { url: "https://example.com/marketplace.json" },
    },
  ]);
  await userEvent.keyboard("{Escape}");
  await waitFor(() =>
    expect(screen.queryByTestId("market-source-add-dialog")).toBeNull(),
  );
  await userEvent.keyboard("{Escape}");
  await waitFor(() =>
    expect(screen.queryByTestId("plugin-store-sources-dialog")).toBeNull(),
  );
});

it("来源安装响应丢失后保留原表单，只读回真实安装态且不重写", async () => {
  const { calls } = await openSourceMarket({ unknownInstall: true });
  await waitFor(() =>
    expect(calls.some((call) => call.method === "getPluginsOverview")).toBe(
      true,
    ),
  );
  screen.getByTestId("plugin-settings-add").focus();
  await userEvent.keyboard("{ArrowDown}");
  await userEvent.click(
    await screen.findByRole("menuitem", { name: "从 URL 安装" }),
  );
  const input = await screen.findByRole("textbox", { name: "GitHub 仓库链接" });
  await userEvent.type(input, "https://github.com/example/插件😀");
  await userEvent.click(screen.getByRole("button", { name: "检查" }));
  await screen.findByText("兼容", { exact: false });
  await userEvent.click(screen.getByRole("button", { name: "安装" }));
  await screen.findByText("安装响应丢失");
  expect(
    screen.getByRole("dialog", { name: "从 URL 安装插件" }),
  ).not.toBeNull();
  expect((input as HTMLInputElement).value).toBe(
    "https://github.com/example/插件😀",
  );
  expect(
    calls.filter((call) => call.method === "installPluginFromSource"),
  ).toMatchObject([
    {
      args: [
        {
          url: "https://github.com/example/插件😀",
          allowLifecycleScripts: false,
        },
      ],
    },
  ]);
  const index = calls.findIndex(
    (call) => call.method === "installPluginFromSource",
  );
  expect(
    calls.slice(index + 1).some((call) => call.method === "getPluginsOverview"),
  ).toBe(true);
  await userEvent.keyboard("{Escape}");
  const row = await screen.findByTestId("plugin-settings-plugin-row");
  expect(row.textContent).toContain("来源插件");
  expect(row.getAttribute("data-plugin-id")).toBe("local__source-ui");
});

it("来源安装在飞时关闭原表单，完成后仍读回安装态且不改写新表单", async () => {
  let finish!: (response: Response) => void;
  const response = new Promise<Response>((resolve) => {
    finish = resolve;
  });
  const { calls } = await openSourceMarket({ installResponse: response });
  await waitFor(() =>
    expect(calls.some((call) => call.method === "getPluginsOverview")).toBe(
      true,
    ),
  );
  screen.getByTestId("plugin-settings-add").focus();
  await userEvent.keyboard("{ArrowDown}");
  await userEvent.click(
    await screen.findByRole("menuitem", { name: "从 URL 安装" }),
  );
  await userEvent.type(
    screen.getByRole("textbox", { name: "GitHub 仓库链接" }),
    "https://github.com/example/source-a",
  );
  await userEvent.click(screen.getByRole("button", { name: "检查" }));
  await screen.findByText("兼容", { exact: false });
  await userEvent.click(screen.getByRole("button", { name: "安装" }));
  await waitFor(() =>
    expect(
      calls.some((call) => call.method === "installPluginFromSource"),
    ).toBe(true),
  );
  await userEvent.keyboard("{Escape}");
  screen.getByTestId("plugin-settings-add").focus();
  await userEvent.keyboard("{ArrowDown}");
  await userEvent.click(
    await screen.findByRole("menuitem", { name: "从 URL 安装" }),
  );
  const nextInput = screen.getByRole("textbox", { name: "GitHub 仓库链接" });
  await userEvent.clear(nextInput);
  await userEvent.type(nextInput, "https://github.com/example/source-b");
  const before = calls.length;
  finish(Response.json({ result: {} }));
  await waitFor(() =>
    expect(
      calls.slice(before).some((call) => call.method === "getPluginsOverview"),
    ).toBe(true),
  );
  expect((nextInput as HTMLInputElement).value).toBe(
    "https://github.com/example/source-b",
  );
  expect(
    screen.getByRole("dialog", { name: "从 URL 安装插件" }),
  ).not.toBeNull();
  await userEvent.keyboard("{Escape}");
  expect(
    (await screen.findByTestId("plugin-settings-plugin-row")).getAttribute(
      "data-plugin-id",
    ),
  ).toBe("local__source-ui");
  expect(
    calls.filter((call) => call.method === "installPluginFromSource"),
  ).toHaveLength(1);
});

it("A来源安装迟到不能作废B宿主正在读取的真实库存", async () => {
  let finish!: (value: Response) => void;
  const installResponse = new Promise<Response>((resolve) => {
    finish = resolve;
  });
  const { calls, changeHost } = await openSourceMarket({ installResponse });
  await waitFor(() =>
    expect(calls.some((call) => call.method === "getPluginsOverview")).toBe(
      true,
    ),
  );
  screen.getByTestId("plugin-settings-add").focus();
  await userEvent.keyboard("{ArrowDown}");
  await userEvent.click(
    await screen.findByRole("menuitem", { name: "从 URL 安装" }),
  );
  await userEvent.type(
    screen.getByRole("textbox", { name: "GitHub 仓库链接" }),
    "https://github.com/example/source-a",
  );
  await userEvent.click(screen.getByRole("button", { name: "检查" }));
  await screen.findByText("兼容", { exact: false });
  await userEvent.click(screen.getByRole("button", { name: "安装" }));
  await waitFor(() =>
    expect(
      calls.some((call) => call.method === "installPluginFromSource"),
    ).toBe(true),
  );
  let readB!: (value: Response) => void;
  const pendingB = new Promise<Response>((resolve) => {
    readB = resolve;
  });
  const bCalls: Array<{ method: string }> = [];
  const info = {
    id: "local__b",
    name: "b-host",
    description: "B库存",
    version: "2.0.0",
    enabled: true,
    source: "url",
    marketplace: "kenfutwork-local",
    rootPath: "/b",
    skillRootCount: 0,
    commandRootCount: 0,
    mcpServerNames: [],
    listing: { displayName: "B库存" },
  };
  vi.stubGlobal("fetch", async (url: string, options?: RequestInit) => {
    if (url.endsWith("/events"))
      return codeHostNotificationResponse(options?.signal ?? undefined);
    const call = JSON.parse(String(options?.body));
    bCalls.push(call);
    if (call.service === "client-config")
      return Response.json({ result: { pluginStoreOrder: null } });
    if (call.method === "getPluginsOverview") return pendingB;
    if (call.method === "listPlugins")
      return Response.json({ result: { plugins: [info], diagnostics: [] } });
    return Response.json({ result: null });
  });
  const second = new CodeHttpChannelClient({ apiBase: "https://b.example" });
  try {
    await second.connect();
    changeHost(second);
    await waitFor(() =>
      expect(bCalls.some((call) => call.method === "getPluginsOverview")).toBe(
        true,
      ),
    );
    await act(async () => {
      finish(Response.json({ result: {} }));
    });
    await act(async () => {
      readB(
        Response.json({
          result: {
            marketplaces: [],
            availablePlugins: [],
            installedPlugins: [
              {
                id: info.id,
                name: info.name,
                marketplace: info.marketplace,
                version: info.version,
                enabled: true,
                scope: "user",
                listing: info.listing,
              },
            ],
            restorableBuiltins: [],
            diagnostics: [],
            capability: { supported: true },
          },
        }),
      );
    });
    await userEvent.keyboard("{Escape}");
    expect(
      (await screen.findByTestId("plugin-settings-plugin-row")).getAttribute(
        "data-plugin-id",
      ),
    ).toBe("local__b");
    expect(screen.queryByText("来源插件")).toBeNull();
  } finally {
    second.dispose();
  }
});

it("原市场顶栏刷新已接入外部市场源更新并触发 updatePluginMarketplace", async () => {
  const { calls } = await openSourceMarket({}, "store");
  await waitFor(() =>
    expect(calls.some((call) => call.method === "getPluginsOverview")).toBe(
      true,
    ),
  );
  const before = calls.length;
  await userEvent.click(screen.getByTestId("plugin-store-refresh"));
  await waitFor(() =>
    expect(
      calls
        .slice(before)
        .some((call) => call.method === "updatePluginMarketplace"),
    ).toBe(true),
  );
});

it("原来源表单显示真实不兼容报告，点击和Enter均不能提交安装", async () => {
  const { calls } = await openSourceMarket({ incompatible: true });
  await waitFor(() =>
    expect(calls.some((call) => call.method === "getPluginsOverview")).toBe(
      true,
    ),
  );
  screen.getByTestId("plugin-settings-add").focus();
  await userEvent.keyboard("{ArrowDown}");
  await userEvent.click(
    await screen.findByRole("menuitem", { name: "从 URL 安装" }),
  );
  const input = screen.getByRole("textbox", { name: "GitHub 仓库链接" });
  await userEvent.type(input, "https://github.com/example/blocked");
  await userEvent.click(screen.getByRole("button", { name: "检查" }));
  await screen.findByText("安装脚本未获授权");
  expect(
    screen.getByRole("button", { name: "安装" }).hasAttribute("disabled"),
  ).toBe(true);
  await userEvent.click(screen.getByRole("button", { name: "安装" }));
  input.focus();
  await userEvent.keyboard("{Enter}");
  expect(
    calls.filter((call) => call.method === "installPluginFromSource"),
  ).toEqual([]);
  expect(
    screen.getByRole("dialog", { name: "从 URL 安装插件" }),
  ).not.toBeNull();
  await userEvent.keyboard("{Escape}");
});

it("插件设置添加菜单依次为浏览市场、从 Agent 创建、从 URL 安装、从压缩包安装、添加市场", async () => {
  const { calls } = await openSourceMarket();
  await waitFor(() =>
    expect(calls.some((call) => call.method === "getPluginsOverview")).toBe(
      true,
    ),
  );
  await userEvent.click(screen.getByTestId("plugin-settings-add"));
  const menu = await screen.findByTestId("plugin-add-menu");
  const items = within(menu).getAllByRole("menuitem");
  expect(items.map((item) => item.textContent?.trim())).toEqual([
    "浏览市场",
    "从 Agent 创建",
    "从 URL 安装",
    "从压缩包安装",
    "添加市场",
  ]);
  const browse = within(menu).getByTestId("plugin-store-browse");
  const create = within(menu).getByTestId("plugin-create-menu-item");
  const urlItem = within(menu).getByTestId("plugin-install-url-menu-item");
  const archiveItem = within(menu).getByTestId(
    "plugin-install-archive-menu-item",
  );
  const marketItem = within(menu).getByTestId(
    "plugin-add-marketplace-menu-item",
  );
  expect(browse.querySelector("svg.lucide-store")).not.toBeNull();
  expect(create.querySelector("svg.lucide-wand-sparkles")).not.toBeNull();
  expect(create.querySelector("svg.lucide-package-plus")).toBeNull();
  expect(urlItem.querySelector("svg.lucide-link")).not.toBeNull();
  expect(archiveItem.querySelector("svg.lucide-file-archive")).not.toBeNull();
  expect(marketItem.querySelector("svg.lucide-globe")).not.toBeNull();
});

it("从压缩包安装先上传检查再安装并读回真实安装态", async () => {
  const { calls, zipUploads } = await openSourceMarket();
  await waitFor(() =>
    expect(calls.some((call) => call.method === "getPluginsOverview")).toBe(
      true,
    ),
  );
  await userEvent.click(screen.getByTestId("plugin-settings-add"));
  await userEvent.click(
    await screen.findByRole("menuitem", { name: "从压缩包安装" }),
  );
  expect(
    await screen.findByRole("dialog", { name: "从压缩包安装插件" }),
  ).not.toBeNull();
  expect(screen.getByText("未选择压缩包")).not.toBeNull();
  const fileInput = screen.getByTestId(
    "plugin-store-add-source-file-input",
  ) as HTMLInputElement;
  expect(fileInput.accept).toContain(".rar");
  expect(fileInput.accept).toContain(".tar.gz");
  expect(fileInput.accept).not.toContain(".tar.br");
  expect(
    screen.getByRole("button", { name: "检查" }).hasAttribute("disabled"),
  ).toBe(true);

  const archive = new File(
    [new Uint8Array([0x50, 0x4b, 0x05, 0x06])],
    "source-ui.zip",
    {
      type: "application/zip",
    },
  );
  await userEvent.upload(
    screen.getByTestId("plugin-store-add-source-file-input"),
    archive,
  );
  expect(screen.getByText("source-ui.zip")).not.toBeNull();
  expect(
    screen.getByRole("button", { name: "安装" }).hasAttribute("disabled"),
  ).toBe(true);

  await userEvent.click(screen.getByRole("button", { name: "检查" }));
  await screen.findByText("来源插件", { exact: true });
  await screen.findByText("兼容", { exact: false });
  expect(
    screen.getByRole("button", { name: "安装" }).hasAttribute("disabled"),
  ).toBe(false);
  await userEvent.click(screen.getByRole("button", { name: "安装" }));
  await waitFor(() =>
    expect(screen.queryByTestId("plugin-store-add-source-dialog")).toBeNull(),
  );
  expect(zipUploads).toHaveLength(2);
  expect(zipUploads.map((item) => item.path)).toEqual(["inspect", "install"]);
  expect(zipUploads[0]?.file.name).toBe("source-ui.zip");
  expect(zipUploads[1]?.file.name).toBe("source-ui.zip");
  expect(zipUploads[1]?.file.size).toBe(archive.size);
  expect(
    (await screen.findByTestId("plugin-settings-plugin-row")).getAttribute(
      "data-plugin-id",
    ),
  ).toBe("local__source-ui");
});

it("压缩包检查显示真实不兼容报告，点击安装不会提交上传", async () => {
  const { calls, zipUploads } = await openSourceMarket({ incompatible: true });
  await waitFor(() =>
    expect(calls.some((call) => call.method === "getPluginsOverview")).toBe(
      true,
    ),
  );
  await userEvent.click(screen.getByTestId("plugin-settings-add"));
  await userEvent.click(
    await screen.findByRole("menuitem", { name: "从压缩包安装" }),
  );
  await userEvent.upload(
    screen.getByTestId("plugin-store-add-source-file-input"),
    new File(["zip"], "blocked.zip", { type: "application/zip" }),
  );
  await userEvent.click(screen.getByRole("button", { name: "检查" }));
  await screen.findByText("安装脚本未获授权");
  expect(
    screen.getByRole("button", { name: "安装" }).hasAttribute("disabled"),
  ).toBe(true);
  await userEvent.click(screen.getByRole("button", { name: "安装" }));
  expect(zipUploads.map((item) => item.path)).toEqual(["inspect"]);
  expect(
    screen.getByRole("dialog", { name: "从压缩包安装插件" }),
  ).not.toBeNull();
  await userEvent.keyboard("{Escape}");
});

it("压缩包安装响应丢失后保留已选文件并读回真实安装态", async () => {
  const { calls, zipUploads } = await openSourceMarket({
    unknownZipInstall: true,
  });
  await waitFor(() =>
    expect(calls.some((call) => call.method === "getPluginsOverview")).toBe(
      true,
    ),
  );
  await userEvent.click(screen.getByTestId("plugin-settings-add"));
  await userEvent.click(
    await screen.findByRole("menuitem", { name: "从压缩包安装" }),
  );
  const archive = new File(["zip"], "lost.zip", { type: "application/zip" });
  await userEvent.upload(
    screen.getByTestId("plugin-store-add-source-file-input"),
    archive,
  );
  await userEvent.click(screen.getByRole("button", { name: "检查" }));
  await screen.findByText("兼容", { exact: false });
  await userEvent.click(screen.getByRole("button", { name: "安装" }));
  await screen.findByText("压缩包安装响应丢失");
  expect(
    screen.getByRole("dialog", { name: "从压缩包安装插件" }),
  ).not.toBeNull();
  expect(screen.getByText("lost.zip")).not.toBeNull();
  expect(zipUploads.map((item) => item.path)).toEqual(["inspect", "install"]);
  await userEvent.keyboard("{Escape}");
  expect(
    (await screen.findByTestId("plugin-settings-plugin-row")).getAttribute(
      "data-plugin-id",
    ),
  ).toBe("local__source-ui");
});
