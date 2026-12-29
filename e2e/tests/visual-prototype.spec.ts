import { readdir } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { expect, test } from "@playwright/test";

const folder = path.resolve(import.meta.dirname, "../../docs/视觉设计/原型");
const home = pathToFileURL(path.join(folder, "index.html")).href;

test.use({ offline: true, viewport: { width: 1440, height: 900 } });

test("界面基准可从本机文件浏览，明暗切换保留当前页面", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("request", (req) => {
    if (/^https?:/.test(req.url())) errors.push(req.url());
  });
  await page.goto(home);
  const items = page.locator("nav a");
  const files = (await readdir(path.join(folder, "页面")))
    .filter((name) => name.endsWith(".html") && !name.endsWith("内容.html"))
    .map((name) => name.slice(0, -5));
  expect((await items.allTextContents()).sort()).toEqual(files.sort());
  const view = page.frameLocator("#preview");
  await expect(view.getByTestId("code-workbench-host")).toBeVisible();
  await view.getByTestId("task-settings-button").click();
  await view.getByRole("button", { name: "外观", exact: true }).click();
  await view.getByRole("button", { name: "管理主题" }).click();
  await expect(view.getByRole("dialog")).toBeVisible();
  await page.getByRole("button", { name: "深色", exact: true }).click();
  await expect(view.locator("html")).toHaveClass(/theme-zai-dark/);
  await expect(view.getByRole("dialog")).toBeVisible();
  await view.getByRole("dialog").press("Escape");
  await expect(view.getByRole("combobox", { name: "主题选择" })).toBeVisible();
  await page.getByRole("link", { name: "分镜工作流", exact: true }).click();
  await expect(view.locator(".react-flow__edge-path").first()).toBeVisible();
  await page.getByRole("link", { name: "工作流", exact: true }).click();
  const flow = view.frameLocator("iframe");
  await flow.getByRole("button", { name: "创建工作流" }).click();
  await expect(flow.getByText("创建并进入编辑")).toBeVisible();
  await page.getByRole("link", { name: "样式规范" }).click();
  await expect(view.getByText("--kf-panel", { exact: true })).toBeVisible();
  await expect(view.locator("html")).toHaveClass(/theme-zai-dark/);
  await page.setViewportSize({ width: 390, height: 840 });
  await expect(page.getByRole("link", { name: "原尺寸打开" })).toBeVisible();
  expect(
    await page.evaluate(() => document.body.scrollWidth),
  ).toBeLessThanOrEqual(390);
  expect(errors).toEqual([]);
});

test("经典主题在基准尺寸下保留工作台与设置的控件尺寸", async ({ page }) => {
  const open = (name: string) =>
    page.goto(pathToFileURL(path.join(folder, "页面", `${name}.html`)).href);
  await open("代码工作台");
  await page.evaluate(() => document.fonts.ready);
  await expect(page.getByTestId("sidebar")).toHaveCSS("width", "240px");
  await expect(page.getByTestId("v4-composer-send")).toHaveCSS(
    "height",
    "28px",
  );
  await expect(page.locator(".font-wordmark").first()).toHaveCSS(
    "font-size",
    "20px",
  );
  await open("外观");
  const select = page.getByRole("combobox", { name: "主题选择" });
  await expect(select).toHaveCSS("width", "260px");
  await expect(select).toHaveCSS("border-radius", "10px");
  await select.click();
  await expect(page.getByRole("option", { name: "ZCode 经典" })).toBeVisible();
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "管理主题" }).click();
  await expect(page.getByRole("dialog")).toHaveCSS("width", "1160px");
});

test("原型中的会话、画布、供应商和 MCP 直接使用对应入口", async ({ page }) => {
  await page.goto(home);
  const preview = page.frameLocator("#preview");
  const scene = (name: string) =>
    expect(preview.locator("html")).toHaveAttribute("data-scene", name);
  await page.getByRole("link", { name: "项目会话", exact: true }).click();
  await preview.getByTestId("context-usage-ring").click();
  await scene("上下文分析");
  await page.getByRole("link", { name: "任务菜单", exact: true }).click();
  await preview.getByText("在分屏打开", { exact: true }).click();
  await scene("分屏会话");
  await expect(
    preview.locator('[data-testid="v4-composer-input"]:visible'),
  ).toHaveCount(2);
  await preview.getByRole("radio", { name: "Design" }).click();
  await scene("设计工作台");
  await preview.getByRole("button", { name: "通用基础" }).click();
  await scene("基础工具");
  await page.getByRole("link", { name: "模型设置", exact: true }).click();
  await preview.getByTestId("model-provider-add-provider-button").click();
  await preview.getByTestId("add-provider-choice-templates").click();
  await scene("供应商模板");
  await page.getByRole("link", { name: "MCP", exact: true }).click();
  await preview.getByTestId("mcp-add-trigger").click();
  await preview.getByTestId("mcp-add-create").click();
  await scene("新建 MCP");
  await page.getByRole("link", { name: "样式规范" }).click();
  const values = preview.locator(".value");
  await expect(preview.locator("#shadows .value").last()).toHaveText(/.+/);
  expect(await values.count()).toBeGreaterThan(40);
  expect(await values.allTextContents()).not.toContain("");
});
