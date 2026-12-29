import { fileURLToPath } from "node:url";
import { expect, type Page, test } from "@playwright/test";
import { build } from "esbuild";

const source = new URL("../../packages/ui/src/", import.meta.url);

async function loadRenderer(page: Page, contents: string) {
  const { outputFiles } = await build({
    stdin: { resolveDir: fileURLToPath(source), contents, loader: "tsx" },
    bundle: true,
    write: false,
    jsx: "automatic",
    format: "iife",
    globalName: "glass",
  });
  await page.addScriptTag({ content: outputFiles[0].text });
}

async function loadGlassEngine(page: Page) {
  await loadRenderer(
    page,
    `
    export { getGlassEngine } from "./liquid-glass/engine";
    export { drawDom } from "./liquid-glass/dom-snapshot";
  `,
  );
}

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

test("滑块跟随键盘与拖动更新，禁用后保持数值", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.addStyleTag({
    path: fileURLToPath(new URL("styles/themes.css", source)),
  });
  await loadRenderer(
    page,
    `
    import { useState } from "react";
    import { createRoot } from "react-dom/client";
    import { glassLayers } from "./liquid-glass";
    import { GlassContext } from "./theme/glass-decoration";
    import { RangeInput } from "./primitives/fields";
    function Progress() {
      const [value, setValue] = useState(3);
      const [disabled, setDisabled] = useState(false);
      return <GlassContext.Provider value={glassLayers}>
        <div style={{ display: "flex", width: 320, padding: 40 }}>
          <RangeInput min={2} max={18} value={value} disabled={disabled}
            aria-label="画笔宽度" onChange={event => setValue(event.target.valueAsNumber)} />
        </div>
        <button onClick={() => setDisabled(true)}>锁定</button>
      </GlassContext.Provider>;
    }
    createRoot(document.body).render(<Progress />);
  `,
  );
  const input = page.getByRole("slider", { name: "画笔宽度" });
  const canvas = page.locator("canvas[data-glass-control]");
  const image = () =>
    canvas.evaluate((node: HTMLCanvasElement) => node.toDataURL());
  await expect(canvas).toHaveAttribute("data-glass-ready", "");
  await expect(input).toHaveCSS("opacity", "0");
  const initial = await image();
  await input.press("End");
  await expect(input).toHaveValue("18");
  await expect.poll(image).not.toBe(initial);
  await input.press("Home");
  await expect(input).toHaveValue("2");
  await input.press("ArrowRight");
  await expect(input).toHaveValue("3");
  await expect.poll(image).toBe(initial);
  const box = await input.boundingBox();
  if (!box) throw new Error("滑块未显示");
  const y = box.y + box.height / 2;
  await page.mouse.move(box.x + 8, y);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2, y, { steps: 4 });
  await page.mouse.up();
  await expect(input).toHaveValue("10");
  await expect.poll(image).not.toBe(initial);
  await page.getByRole("button", { name: "锁定" }).click();
  await expect(input).toBeDisabled();
  await page.mouse.click(box.x + 8, y);
  await expect(input).toHaveValue("10");
});

test("减少动态效果时背景变色直接显示新反光", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.addStyleTag({
    path: fileURLToPath(new URL("styles/themes.css", source)),
  });
  await loadRenderer(
    page,
    `
    import { createRoot } from "react-dom/client";
    import { glassLayers } from "./liquid-glass";
    createRoot(document.body).render(
      <section style={{ padding: 90, background: "#062edd" }}>
        <button style={{ width: 140, height: 40, borderRadius: 16 }}>
          {glassLayers.button}切换颜色
        </button>
      </section>
    );
  `,
  );
  const host = page.getByRole("button", { name: "切换颜色" });
  await expect(host).toHaveAttribute("data-glass-ready", "");
  const changes = await host.evaluate(async (button) => {
    const canvas = button.querySelector("canvas");
    if (!canvas) throw new Error("缺少玻璃画布");
    const pictures = new Set([canvas.toDataURL()]);
    const background = button.closest("section");
    if (!background) throw new Error("缺少按键背景");
    background.style.background = "#ef3221";
    button.dispatchEvent(new Event("glass-measure"));
    // 覆盖一次 400 毫秒背景采样和一次 600 毫秒反光过渡。
    const until = performance.now() + 1100;
    while (performance.now() < until) {
      await new Promise(requestAnimationFrame);
      pictures.add(canvas.toDataURL());
    }
    return pictures.size - 1;
  });
  // 背景与边缘反光可分帧更新，各只改变一次。
  expect(changes).toBeGreaterThan(0);
  expect(changes).toBeLessThanOrEqual(2);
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
    remote.hostname =
      location.hostname === "localhost" ? "127.0.0.1" : "localhost";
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
    // 用浏览器连续分配的帧编号检查指针事件是否新增绘制请求。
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
