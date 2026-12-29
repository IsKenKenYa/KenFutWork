import { fileURLToPath } from "node:url";
import { expect, type Page, test } from "@playwright/test";
import { build } from "esbuild";

type GlassWindow = typeof window & {
  glass: Pick<
    typeof import("../../packages/ui/src/liquid-glass/engine"),
    "getGlassEngine"
  > &
    Pick<
      typeof import("../../packages/ui/src/liquid-glass/dom-snapshot"),
      "drawDom"
    >;
};

async function loadGlassEngine(page: Page) {
  const { outputFiles } = await build({
    stdin: {
      resolveDir: fileURLToPath(
        new URL("../../packages/ui/src/liquid-glass/", import.meta.url),
      ),
      contents: `export { getGlassEngine } from "./engine";
                 export { drawDom } from "./dom-snapshot";`,
    },
    bundle: true,
    write: false,
    format: "iife",
    globalName: "glass",
  });
  await page.addScriptTag({ content: outputFiles[0].text });
}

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

test("关闭动效后，重新进入视口的玻璃按钮和开关仍能绘制和操作", async ({
  page,
}) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => {
    if (
      /\[liquid-glass\]|Liquid glass renderer unavailable/.test(message.text())
    ) {
      errors.push(message.text());
    }
  });
  await page.goto("/design-system");
  const theme = page.getByRole("button", { name: /液态玻璃.*WebGL2/ });
  await theme.click();
  await page.evaluate(() => {
    document.documentElement.dataset.kfMotion = "none";
  });
  const lab = page.locator('[data-slot="liquid-glass-lab"]');
  const play = lab.getByRole("button", { name: "播放预览" });
  await play.scrollIntoViewIfNeeded();
  await expect(play).toHaveAttribute("data-glass-ready", "");
  await theme.scrollIntoViewIfNeeded();
  await expect(play).not.toBeInViewport();
  await play.click();
  await expect(lab.getByRole("button", { name: "暂停预览" })).toHaveAttribute(
    "data-glass-ready",
    "",
  );
  const toggle = lab.getByRole("switch", { name: /背景亮度自适应/ });
  await toggle.click();
  await expect(toggle).not.toBeChecked();
  const checkbox = lab.getByRole("checkbox", { name: /底图连续动态折射/ });
  await checkbox.click();
  await expect(checkbox).toBeChecked();
  for (const control of [toggle, checkbox]) {
    const canvas = control.locator("canvas");
    await expect(canvas).toBeVisible();
    await expect(canvas).toHaveAttribute("width", /^[1-9]\d*$/);
    await expect(canvas).toHaveAttribute("height", /^[1-9]\d*$/);
  }
  expect(errors).toEqual([]);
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

test("画布后来绘入跨域图片时，玻璃仍能读取其余背景并在清空后恢复", async ({
  page,
}) => {
  await page.goto("/favicon.png");
  await loadGlassEngine(page);
  const pixels = await page.evaluate(async () => {
    const { drawDom, getGlassEngine } = (window as GlassWindow).glass;
    if (!getGlassEngine()) throw new Error("浏览器未启用 WebGL2");
    const image = new Image();
    const remote = new URL("/logo.png", location.href);
    remote.hostname = "127.0.0.1";
    image.src = remote.href;
    await image.decode();
    const source = document.createElement("canvas");
    source.width = source.height = 16;
    source.style.backgroundColor = "blue";
    document.body.replaceChildren(source);
    const ink = source.getContext("2d");
    if (!ink) throw new Error("浏览器无法创建画布");
    const sample = () => {
      const ctx = document.createElement("canvas").getContext("2d");
      if (!ctx) throw new Error("浏览器无法创建采样画布");
      drawDom(ctx, source, { origin: source.getBoundingClientRect() });
      return Array.from(ctx.getImageData(0, 0, 1, 1).data);
    };
    ink.fillStyle = "red";
    ink.fillRect(0, 0, 16, 16);
    const before = sample();
    ink.drawImage(image, 0, 0);
    const during = sample();
    source.width = 16;
    ink.fillStyle = "lime";
    ink.fillRect(0, 0, 16, 16);
    return [before, during, sample()];
  });
  expect(pixels).toEqual([
    [255, 0, 0, 255],
    [0, 0, 255, 255],
    [0, 255, 0, 255],
  ]);
});

test("没有玻璃控件时鼠标不触发绘制，独立动画仍能运行", async ({ page }) => {
  await loadGlassEngine(page);
  const result = await page.evaluate(async () => {
    const { getGlassEngine } = (window as GlassWindow).glass;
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
      "pointermove",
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
