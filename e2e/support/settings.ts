import { expect, type Locator, type Page } from "@playwright/test";

export const WORKBENCH_FRAME = '[data-testid="code-workbench-host"]';
export const MANAGEMENT_FRAME = '[data-testid="management-document-host"]';

/** 设置导航在 Web 实例下实际出现的分区（命令、钩子保持隐藏）。 */
export const SETTINGS_SECTIONS = [
  "常规",
  "外观",
  "模型设置",
  "语音",
  "浏览器控制",
  "键盘快捷键",
  "记忆",
  "权限",
  "子智能体",
  "插件·MCP·技能",
  "使用统计",
  "归档管理",
  "关于",
] as const;

export function workbenchFrame(page: Page): Page {
  return page;
}

export function managementFrame(page: Page): Page {
  return page;
}

export async function expandSidebar(page: Page) {
  const workbench = page.locator(WORKBENCH_FRAME);
  await workbench.waitFor({ state: "visible", timeout: 90_000 });
  const expand = workbench.getByRole("button", {
    name: "展开侧栏",
    exact: true,
  });
  const settings = workbench.getByTestId("task-settings-button");
  await expand.or(settings).first().waitFor({ state: "visible" });
  if (await expand.isVisible()) await expand.click();
  await expect(settings).toBeVisible();
  return workbench;
}

/** 点工作台侧栏的设置按钮，等待同页挂载的管理宿主出现导航后返回 `Page`（兼顾 Radix Portal）。 */
export async function openSettingsFrame(page: Page): Promise<Page> {
  const workbench = await expandSidebar(page);
  await workbench.locator('[data-testid="task-settings-button"]').click();
  const management = page.locator(MANAGEMENT_FRAME);
  await management.waitFor({ state: "visible", timeout: 90_000 });
  await management
    .getByRole("navigation", { name: "主要项" })
    .waitFor({ state: "visible", timeout: 90_000 });
  return page;
}

export const openSettings = openSettingsFrame;

export async function openSettingsSection(
  page: Page,
  label: string,
): Promise<Page> {
  await openSettingsFrame(page);
  await page
    .locator(MANAGEMENT_FRAME)
    .getByRole("navigation", { name: "主要项" })
    .getByRole("button", { name: label, exact: true })
    .click();
  return page;
}

/**
 * 设置行：标签在左、控件在右，行容器以 `border-t` 分隔。
 * 用标签文本取最近的 `border-t` 祖先，再在行内找控件，避免误点其他分组的同名按钮。
 */
export function settingsRow(management: Page, label: string): Locator {
  return management
    .locator(MANAGEMENT_FRAME)
    .locator("main")
    .getByText(label, { exact: true })
    .first()
    .locator(
      "xpath=ancestor::div[contains(concat(' ', normalize-space(@class), ' '), ' border-t ')][1]",
    );
}

export function settingsNav(management: Page, label: string): Locator {
  return management
    .locator(MANAGEMENT_FRAME)
    .getByRole("navigation", { name: "主要项" })
    .getByRole("button", { name: label, exact: true });
}

/**
 * 清空实例里已保存的 MCP 服务器，让空态与增删流程可重复运行。
 * 走设置页的真实删除流程：MCP 连接绑定 Code 会话，直接拿令牌调 RPC 会 404。
 */
export async function clearMcpServers(page: Page): Promise<void> {
  const management = await openSettingsSection(page, "插件·MCP·技能");
  const host = management.locator(MANAGEMENT_FRAME);
  await host.getByRole("tab", { name: /MCP/ }).first().click();
  for (let guard = 0; guard < 10; guard += 1) {
    const rows = host
      .getByRole("tabpanel")
      .getByRole("button", { name: /stdio · |http · / });
    // MCP 列表由服务端异步返回；给首屏一次明确的等待窗口，空列表才结束清理。
    try {
      await rows.first().waitFor({ state: "visible", timeout: 5_000 });
    } catch {
      return;
    }
    await rows.first().click();
    await host.getByRole("button", { name: "删除", exact: true }).click();
    // 确认框经 Radix Portal 挂在 document.body，必须从 Page 根定位。
    await management.getByRole("button", { name: /确认删除/ }).click();
    await host
      .getByRole("tabpanel")
      .getByRole("button", { name: "刷新", exact: true })
      .waitFor({ state: "visible" });
  }
}

/** 等设置页自身渲染完成（主标题是分区名）。 */
export async function expectSectionTitle(
  management: Page,
  title: string,
): Promise<void> {
  await expect(
    management
      .locator(MANAGEMENT_FRAME)
      .locator("main")
      .getByRole("heading", { name: title, exact: true }),
  ).toBeVisible();
}
