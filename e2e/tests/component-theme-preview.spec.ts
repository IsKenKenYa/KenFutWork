import { expect, test } from "@playwright/test";

test("预览使用已登记的组件包，切换和重开不改工作台设置", async ({ page }) => {
  const errors: string[] = [];
  const requests: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("request", (request) => {
    const path = new URL(request.url()).pathname;
    if (path.startsWith("/api/")) requests.push(path);
  });
  await page.goto("/design-system");
  const theme = page.getByRole("combobox", { name: "组件主题" });
  const select = page.getByRole("combobox", { name: "预览倍率" });
  const cache = () =>
    page.evaluate(() => localStorage.getItem("kenfutwork-appearance"));
  const before = await cache();
  await expect(theme).toHaveValue("zcode-classic");
  await expect(page.locator("[data-glass-host]")).toHaveCount(0);
  await select.selectOption("150%");
  await theme.selectOption("liquid-glass");
  await expect(select).toHaveAttribute("data-glass-ready", "");
  await expect(select).toContainText("150%");
  await page.getByRole("button", { name: "查看原版组件" }).click();
  const lab = page.locator('[data-slot="liquid-glass-lab"]');
  await expect(lab).toBeVisible();
  await lab.getByRole("button", { name: "播放预览" }).click();
  await lab.getByRole("button", { name: "暂停预览" }).click();
  await lab.getByRole("button", { name: /扫光切换播放/ }).click();
  await expect(page.locator("[data-sweep]")).toHaveCount(1);
  await lab.getByRole("button", { name: "暂停预览" }).click();
  await expect(page.locator("[data-sweep]")).toHaveCount(0);
  await lab.getByRole("button", { name: "预览选项" }).click();
  await page.getByRole("menuitem", { name: "放大到 150%" }).click();
  await expect(lab.getByText("倍率 150%", { exact: true })).toBeVisible();
  await lab.getByRole("button", { name: "更多操作" }).click();
  await page.getByRole("menuitem", { name: "恢复原始倍率" }).click();
  await expect(lab.getByText("倍率 100%", { exact: true })).toBeVisible();
  await lab.getByRole("button", { name: "日期与时间" }).click();
  await expect(
    lab.getByLabel("预览日期", { exact: true }).first(),
  ).toBeVisible();
  const day = lab.getByRole("spinbutton").last();
  await expect(day).toHaveAttribute("aria-valuenow", "25");
  await day.press("ArrowUp");
  await expect(day).toHaveAttribute("aria-valuenow", "26");
  await day.press("ArrowDown");
  await expect(day).toHaveAttribute("aria-valuenow", "25");
  const confirm = lab.getByRole("slider", { name: "滑动归零" });
  await confirm.focus();
  await page.keyboard.down("Space");
  try {
    await expect(lab.getByRole("slider", { name: "示例数值" })).toHaveValue(
      "0",
    );
  } finally {
    await page.keyboard.up("Space");
  }
  await lab.getByRole("button", { name: "显示通知" }).click();
  await expect(page.getByText("当前倍率 100%")).toBeVisible();
  await theme.click();
  await page.getByRole("option", { name: "ZCode 经典" }).click();
  await expect(lab).toHaveCount(0);
  await expect(select).toHaveValue("150%");
  await expect(page.locator("[data-glass-host]")).toHaveCount(0);
  await page.reload();
  await expect(theme).toHaveValue("zcode-classic");
  expect(await cache()).toBe(before);
  expect(requests).toEqual([]);
  expect(errors).toEqual([]);
});
