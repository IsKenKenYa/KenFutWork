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

test("液态玻璃主题改成纯色或渐变后取消弹窗背景滤镜和折射层", async ({
  page,
}) => {
  await page.goto("/design-system");
  await page.getByRole("button", { name: /液态玻璃.*WebGL2/ }).click();
  await page.getByRole("button", { name: "导入 / 导出主题包" }).click();
  const editor = page.getByRole("textbox", { name: "标准主题包 JSON" });
  const theme = JSON.parse(await editor.inputValue());
  expect(theme.basePack).toBe("liquid-glass");
  const dialog = page.getByRole("dialog");
  for (const surface of ["solid", "gradient", "frosted"]) {
    await editor.fill(JSON.stringify({ ...theme, surface }));
    await page.getByRole("button", { name: "导入并应用" }).click();
    await expect(page.locator("html")).toHaveAttribute(
      "data-kf-surface",
      surface,
    );
    await expect(dialog.locator("canvas")).toHaveCount(0);
    const filter = surface === "frosted" ? /blur\(20px\)/ : "none";
    await expect(dialog).toHaveCSS("backdrop-filter", filter);
    await expect(page.getByText("Glass 材质", { exact: true })).toHaveCSS(
      "backdrop-filter",
      filter,
    );
  }
});
