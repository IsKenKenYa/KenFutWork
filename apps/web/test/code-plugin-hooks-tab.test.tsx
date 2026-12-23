import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { TooltipProvider } from "@zui/components/ui/tooltip";
import { PlatformProvider } from "@zui/hooks/usePlatform";
import { ServiceProvider } from "@zui/hooks/useServices";
import { ZCodeIntlProvider } from "@zui/i18n/IntlProvider";
import { PluginsSection } from "@zui/settings/PluginsSection";
import { StoreProvider } from "@zui/store/StoreProvider";
import { TabStoreProvider } from "@zui/store/TabStoreProvider";
import { afterEach, expect, it, vi } from "vitest";
import { CodeHttpChannelClient } from "../src/components/workbench/zcode/host/httpChannelClient";
import { createCodePlatform } from "../src/components/workbench/zcode/host/platform";
import { codeHostNotificationResponse } from "./setup/code-host-http";

let client: CodeHttpChannelClient | null = null;
afterEach(() => {
  cleanup();
  client?.dispose();
  client = null;
  vi.unstubAllGlobals();
});

it("插件·MCP·技能在技能后显示钩子页签，展示真实插件钩子并支持从 Agent 创建", async () => {
  const onCreateTask = vi.fn();
  const plugin = {
    id: "local__guard",
    name: "guard",
    enabled: true,
    source: "url",
    marketplace: "kenfutwork-local",
    rootPath: "/packages/guard",
    skillRootCount: 0,
    commandRootCount: 0,
    mcpServerNames: [],
    listing: { displayName: "安全守卫" },
    hookDetails: [
      {
        event: "PreToolUse",
        matcher: "Bash",
        type: "command",
        command: "node",
        args: ["check.mjs"],
        sourcePath: "hooks/hooks.json",
      },
    ],
  };
  vi.stubGlobal("fetch", async (url: string, options?: RequestInit) => {
    if (url.endsWith("/events")) {
      return codeHostNotificationResponse(options?.signal ?? undefined);
    }
    const call = JSON.parse(String(options?.body)) as {
      service: string;
      method: string;
    };
    if (call.service === "plugin-management") {
      return Response.json({
        result:
          call.method === "listPlugins"
            ? { plugins: [plugin], diagnostics: [] }
            : {
                marketplaces: [],
                availablePlugins: [],
                installedPlugins: [
                  {
                    id: plugin.id,
                    name: plugin.name,
                    marketplace: plugin.marketplace,
                    enabled: true,
                    scope: "user",
                    listing: plugin.listing,
                  },
                ],
                restorableBuiltins: [],
                diagnostics: [],
                capability: { supported: true },
              },
      });
    }
    return Response.json({ result: null });
  });

  client = new CodeHttpChannelClient({ apiBase: "https://host.example" });
  await client.connect();

  render(
    <ServiceProvider services={client.services}>
      <PlatformProvider platform={createCodePlatform(client)}>
        <ZCodeIntlProvider initialLocale="zh-CN">
          <StoreProvider broadcastService={client.services.broadcastService}>
            <TabStoreProvider>
              <TooltipProvider>
                <PluginsSection
                  onCreateTask={onCreateTask}
                  onOpenPluginStore={() => {}}
                />
              </TooltipProvider>
            </TabStoreProvider>
          </StoreProvider>
        </ZCodeIntlProvider>
      </PlatformProvider>
    </ServiceProvider>,
  );

  const tabs = await screen.findAllByRole("tab");
  const tabLabels = tabs.map((tab) =>
    tab.textContent?.replace(/\d+/gu, "").trim(),
  );
  expect(tabLabels).toEqual(["插件", "MCP", "技能", "钩子"]);

  const hooksTab = tabs[3];
  if (!hooksTab) throw new Error("未找到钩子页签");
  await userEvent.click(hooksTab);
  const hooksPanel = await screen.findByTestId("plugin-hooks-settings-section");
  expect(
    within(hooksPanel).getByRole("heading", { name: /^用户已安装\s*0$/ }),
  ).toBeTruthy();
  const row = await within(hooksPanel).findByTestId("plugin-hook-row");
  expect(within(row).getByText("PreToolUse")).toBeTruthy();
  expect(within(row).getByText("Bash")).toBeTruthy();
  expect(within(row).getByText("node check.mjs")).toBeTruthy();

  await userEvent.click(
    within(hooksPanel).getByTestId("plugin-hooks-create-from-agent"),
  );
  expect(onCreateTask).toHaveBeenCalledWith(
    expect.objectContaining({
      initialPrompt: "创建一个钩子：\n",
      executionMode: "creative",
    }),
  );
});
