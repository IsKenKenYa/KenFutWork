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

test("共享选择框使用同一块玻璃展开选项，键盘跳过禁用项并可选回空值", async ({
  page,
}) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.setContent('<div id="root"></div>');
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
    import { Select, SelectTrigger, SelectValue, SelectContent, SelectItem } from "./primitives/navigation";
    function Selector() {
      const [value, setValue] = useState("");
      return <GlassContext.Provider value={glassLayers}>
        <Select value={value} onValueChange={setValue}>
          <SelectTrigger aria-label="语言" style={{ margin: 60, width: 180, height: 34 }}><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value="">自动</SelectItem>
            <SelectItem value="en" disabled>英文</SelectItem>
            <SelectItem value="zh">简体中文</SelectItem>
          </SelectContent>
        </Select>
        <output>{value || "自动"}</output>
      </GlassContext.Provider>;
    }
    createRoot(document.getElementById("root")).render(<Selector />);
  `,
  );
  const combo = page.getByRole("combobox", { name: "语言" });
  await expect(combo).toHaveAttribute("data-glass-ready", "");
  for (const [key, name, label] of [
    ["ArrowDown", "简体中文", "zh"],
    ["ArrowUp", "自动", "自动"],
  ] as const) {
    await combo.click();
    const panel = page.getByRole("listbox");
    await expect(panel).toHaveAttribute("data-glass-popup", "");
    await expect(panel.locator("canvas")).toBeVisible();
    await expect(panel.getByRole("option", { name: "英文" })).toBeDisabled();
    await page.keyboard.press(key);
    await expect(panel.getByRole("option", { name })).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(page.locator("output")).toHaveText(label);
    await expect(combo).toBeFocused();
  }
  expect(errors).toEqual([]);
});

test("玻璃输入框保留焦点、表单值、重置和原生特殊类型", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.setContent('<div id="root"></div>');
  await loadRenderer(
    page,
    `
    import { useRef, useState } from "react";
    import { createRoot } from "react-dom/client";
    import { glassLayers } from "./liquid-glass";
    import { GlassContext } from "./theme/glass-decoration";
    import { Input } from "./primitives/fields";
    import { Badge } from "./primitives/display";
    function Fields() {
      const ref = useRef(null);
      const [query, setQuery] = useState("");
      return <GlassContext.Provider value={glassLayers}>
        <form>
          <Input aria-label="名称" name="label" defaultValue="示例" ref={ref} />
          <Input aria-label="搜索" name="query" type="search" value={query} onChange={e => setQuery(e.target.value)} />
          <Input aria-label="地址" name="address" disabled value="本机" />
          <Input aria-label="数量" name="count" type="number" defaultValue={2} />
          <button type="button" onClick={() => ref.current.select()}>选择名称</button>
          <button type="reset">还原</button>
          <Badge aria-label="字数">{query.length}</Badge>
        </form>
      </GlassContext.Provider>;
    }
    createRoot(document.getElementById("root")).render(<Fields />);
  `,
  );
  const label = page.getByRole("textbox", { name: "名称" });
  const query = page.getByRole("searchbox");
  await expect(page.locator("[data-glass-host] > input")).toHaveCount(3);
  await expect(page.getByRole("spinbutton")).toHaveValue("2");
  await expect(page.getByLabel("地址")).toBeDisabled();
  await page.getByText("选择名称").click();
  await expect(label).toBeFocused();
  await label.press("A");
  await expect(label).toHaveValue("A");
  await query.fill("修改");
  await expect(page.getByLabel("字数")).toHaveText("2");
  await expect(page.getByLabel("字数")).toHaveAttribute("data-glass-host", "");
  expect(
    await page
      .locator("form")
      .evaluate((form) =>
        Object.fromEntries(new FormData(form as HTMLFormElement)),
      ),
  ).toEqual({ label: "A", query: "修改", count: "2" });
  await page.getByText("还原").click();
  await expect(label).toHaveValue("示例");
  expect(errors).toEqual([]);
});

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
        <glassLayers.Button data-variant="outline" style={{ width: 140, height: 40, borderRadius: 16 }}>
          切换颜色
        </glassLayers.Button>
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
