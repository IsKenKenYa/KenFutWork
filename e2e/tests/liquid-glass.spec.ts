import { expect, test } from "@playwright/test";

test("窄窗口顶部的玻璃快捷操作不增加横向滚动", async ({ page }) => {
  await page.setViewportSize({ width: 780, height: 870 });
  await page.goto("/design-system");
  await page.getByRole("button", { name: /液态玻璃.*WebGL2/ }).click();
  await expect(page.locator("html")).toHaveAttribute(
    "data-kf-pack",
    "liquid-glass",
  );
  await expect(page.getByRole("button", { name: "播放预览" })).toBeVisible();
  await page.evaluate(() => document.fonts.ready.then(() => true));
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth - innerWidth,
    ),
  ).toBe(0);
});
