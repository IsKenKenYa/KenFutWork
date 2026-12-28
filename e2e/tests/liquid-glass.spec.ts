import { fileURLToPath } from "node:url";
import { expect, test } from "@playwright/test";
import { build } from "esbuild";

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

test("没有玻璃控件时鼠标不触发绘制，独立动画仍能运行", async ({ page }) => {
  const engine = new URL(
    "../../packages/ui/src/liquid-glass/engine.ts",
    import.meta.url,
  );
  const { outputFiles } = await build({
    entryPoints: [fileURLToPath(engine)],
    bundle: true,
    write: false,
    format: "iife",
    globalName: "glass",
  });
  await page.addScriptTag({ content: outputFiles[0].text });
  const result = await page.evaluate(async () => {
    const { getGlassEngine } = (
      window as unknown as {
        glass: typeof import("../../packages/ui/src/liquid-glass/engine");
      }
    ).glass;
    const engine = getGlassEngine();
    if (!engine) throw new Error("浏览器未启用 WebGL2");
    let steps = 0;
    await new Promise<void>((resolve) => {
      engine.drive(() => {
        if (++steps < 2) return true;
        resolve();
        return false;
      });
    });
    // 空白页中同步派发事件，通过浏览器连续分配的帧编号统计新增请求。
    const mark = () => {
      const id = requestAnimationFrame(() => {});
      cancelAnimationFrame(id);
      return id;
    };
    const before = mark();
    for (const type of [
      "pointermove",
      "pointerdown",
      "pointerup",
      "pointerleave",
    ]) {
      document.documentElement.dispatchEvent(
        new PointerEvent(type, { pointerType: "mouse", bubbles: true }),
      );
    }
    return { steps, requested: mark() - before - 1 };
  });
  expect(result).toEqual({ steps: 2, requested: 0 });
});
