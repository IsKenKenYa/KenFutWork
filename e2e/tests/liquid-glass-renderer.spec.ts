import { fileURLToPath } from "node:url";
import { expect, type Locator, type Page, test } from "@playwright/test";
import { build } from "esbuild";
import { openWorkbench } from "../support/local-access";

const source = new URL("../../packages/ui/src/", import.meta.url);

async function loadRenderer(page: Page, contents: string) {
  const { outputFiles } = await build({
    stdin: { resolveDir: fileURLToPath(source), contents, loader: "tsx" },
    tsconfig: fileURLToPath(
      new URL(
        "../../apps/web/src/components/workbench/zcode/tsconfig.vendor.json",
        import.meta.url,
      ),
    ),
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

test("经典选择框按指定方向和距离展开，关闭后焦点回到按钮", async ({ page }) => {
  await page.setContent('<div id="root"></div>');
  await loadRenderer(
    page,
    `
    import { createRoot } from "react-dom/client";
    import { Select, SelectTrigger, SelectValue, SelectContent, SelectItem } from "./primitives/navigation";
    createRoot(document.getElementById("root")).render(
      <Select defaultValue="standard">
        <SelectTrigger aria-label="思考程度" style={{position:"absolute",left:180,top:260,width:144}}>
          <SelectValue />
        </SelectTrigger>
        <SelectContent position="popper" side="top" align="start" sideOffset={4} alignOffset={9}>
          <SelectItem value="standard">标准</SelectItem>
          <SelectItem value="high">高</SelectItem>
        </SelectContent>
      </Select>
    );
    `,
  );
  const trigger = page.getByRole("combobox", { name: "思考程度" });
  await expect(trigger).toHaveText("标准");
  const button = await trigger.boundingBox();
  if (!button) throw new Error("选择按钮未显示");
  await trigger.press("Enter");
  const list = page.getByRole("listbox");
  await expect(list).toHaveAttribute("data-side", "top");
  const popup = await list.boundingBox();
  if (!popup) throw new Error("选项未显示");
  expect(popup.x).toBeCloseTo(button.x + 9, 0);
  expect(popup.y + popup.height).toBeCloseTo(button.y - 4, 0);
  await page.keyboard.press("Escape");
  await expect(trigger).toBeFocused();
});

test("分组选择框使用玻璃拉伸动画，键盘跳过禁用项并可选回空值", async ({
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
    import { liquidGlassComponents } from "./liquid-glass";
    import { ThemeComponentsContext } from "./theme/components";
    import { Select, SelectTrigger, SelectValue, SelectContent, SelectItem, SelectGroup, SelectLabel } from "./primitives/navigation";
    function Selector() {
      const [value, setValue] = useState("");
      return <ThemeComponentsContext.Provider value={liquidGlassComponents}>
        <Select value={value} onValueChange={setValue}>
          <SelectTrigger aria-label="语言" style={{ margin: 60, width: 180, height: 34 }}><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value="">自动</SelectItem>
            <SelectGroup>
              <SelectLabel>界面语言</SelectLabel>
              <SelectItem value="en" disabled>英文</SelectItem>
              <SelectItem value="zh">简体中文</SelectItem>
            </SelectGroup>
          </SelectContent>
        </Select>
        <output>{value || "自动"}</output>
      </ThemeComponentsContext.Provider>;
    }
    createRoot(document.getElementById("root")).render(<Selector />);
  `,
  );
  const combo = page.getByRole("combobox", { name: "语言" });
  await expect(combo).toHaveAttribute("data-glass-ready", "");
  await expect(combo).toHaveAttribute("data-glass-anchor", "");
  await expect(combo).toHaveText("自动");
  for (const [key, name, label] of [
    ["ArrowDown", "简体中文", "zh"],
    ["ArrowUp", "自动", "自动"],
  ] as const) {
    await combo.click();
    const panel = page.getByRole("listbox");
    const popup = page.locator("[data-glass-popup]").filter({ has: panel });
    await expect(popup.locator(":scope > canvas")).toBeVisible();
    await expect(panel.getByRole("group", { name: "界面语言" })).toBeVisible();
    await expect(panel.getByRole("option").last()).toHaveCSS("opacity", "1");
    await expect(panel.getByRole("option", { name: "英文" })).toBeDisabled();
    await page.keyboard.press(key);
    await expect(panel.getByRole("option", { name })).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(page.locator("output")).toHaveText(label);
    await expect(combo).toHaveText(name);
    await expect(combo).toBeFocused();
  }
  expect(errors).toEqual([]);
});

test("更换选择框组件后保留已选值和打开的列表，仍可用键盘继续选择", async ({
  page,
}) => {
  await page.setContent('<div id="root"></div>');
  await page.addStyleTag({
    path: fileURLToPath(new URL("styles/themes.css", source)),
  });
  await loadRenderer(
    page,
    `
    import { createRoot } from "react-dom/client";
    import { ThemeComponentsContext } from "@kenfutwork/ui";
    import { liquidGlassComponents } from "@kenfutwork/ui/liquid-glass";
    import { Card, CardContent } from "@zui/components/ui/card";
    import { Select, SelectTrigger, SelectValue, SelectContent, SelectItem } from "@zui/components/ui/select";
    const root = createRoot(document.getElementById("root"));
    export const changes = { values: [], opens: [] };
    export function show(glass) {
      root.render(
        <ThemeComponentsContext value={glass ? liquidGlassComponents : {}}>
          <Card><CardContent>
            <Select defaultValue="" onValueChange={value => changes.values.push(value)} onOpenChange={open => changes.opens.push(open)}>
              <SelectTrigger aria-label="语言" style={{ margin: 60, width: 180, height: 34 }}><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="">自动</SelectItem>
                <SelectItem value="zh">简体中文</SelectItem>
              </SelectContent>
            </Select>
          </CardContent></Card>
        </ThemeComponentsContext>
      );
    }
    show(false);
    `,
  );
  const toggle = (glass: boolean) =>
    page.evaluate((next) => Reflect.get(window, "glass").show(next), glass);
  const trigger = page.getByRole("combobox", { name: "语言" });
  const list = page.getByRole("listbox");
  await trigger.press("Enter");
  await list.getByRole("option", { name: "简体中文" }).click();
  await expect(trigger).toHaveText("简体中文");
  await expect(trigger).toBeFocused();
  await trigger.press("Enter");
  await expect(list).toBeVisible();
  await toggle(true);
  await expect(trigger).toHaveAttribute("data-glass-anchor", "");
  await expect(trigger).toHaveText("简体中文");
  // UI SDK 在内层列表挂载时将 listbox 角色从外框移交给列表。
  await expect(list).toHaveCount(1);
  await expect(list).toBeVisible();
  await expect(list.getByRole("option", { name: "简体中文" })).toBeFocused();
  expect(await trigger.getAttribute("aria-controls")).toBe(
    await list.getAttribute("id"),
  );
  await page.keyboard.press("ArrowUp");
  await page.keyboard.press("Enter");
  await expect(trigger).toHaveText("自动");
  await expect(trigger).toBeFocused();
  await trigger.press("Enter");
  await expect(list).toBeVisible();
  await toggle(false);
  await expect(list).toHaveAttribute("data-slot", "select-content");
  await expect(list.getByRole("option", { name: "自动" })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(list).toBeHidden();
  await expect(trigger).not.toHaveAttribute("data-glass-anchor");
  await expect(trigger).toHaveText("自动");
  await expect(trigger).toBeFocused();
  // 用户已经用 Tab 到达按钮，下一次按键发生在组件加载完成后。
  await toggle(true);
  await expect(trigger).toHaveAttribute("data-glass-anchor", "");
  await expect(trigger).toBeFocused();
  await toggle(false);
  await expect(trigger).not.toHaveAttribute("data-glass-anchor");
  await expect(trigger).toBeFocused();
  expect(
    await page.evaluate(() => Reflect.get(window, "glass").changes),
  ).toEqual({
    values: ["zh", ""],
    opens: [true, false, true, false, true, false],
  });
});

test("已有内容的玻璃输入框保留首次键入、清空和方向键变更", async ({ page }) => {
  await loadRenderer(
    page,
    `
    import { useState } from "react";
    import { createRoot } from "react-dom/client";
    import { liquidGlassComponents } from "./liquid-glass";
    import { ThemeComponentsContext } from "./theme/components";
    import { Input } from "./primitives/fields";
    function Fields() {
      const [name, setName] = useState("本机");
      const [port, setPort] = useState("5432");
      return <ThemeComponentsContext value={liquidGlassComponents}>
        <Input aria-label="名称" value={name} onChange={e => setName(e.target.value)} />
        <Input aria-label="端口" type="number" value={port} onChange={e => setPort(e.target.value)} />
        <output>{name}/{port}</output>
      </ThemeComponentsContext>;
    }
    createRoot(document.body).render(<Fields />);
  `,
  );
  const name = page.getByRole("textbox", { name: "名称" });
  const port = page.getByRole("spinbutton", { name: "端口" });
  await name.selectText();
  await name.press("a");
  await port.press("ArrowUp");
  await expect(page.locator("output")).toHaveText("a/5433");
  await name.selectText();
  await name.press("Backspace");
  await port.press("ArrowDown");
  await expect(page.locator("output")).toHaveText("/5432");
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
    import { liquidGlassComponents } from "./liquid-glass";
    import { ThemeComponentsContext } from "./theme/components";
    import { Input } from "./primitives/fields";
    import { Badge } from "./primitives/display";
    function Fields() {
      const ref = useRef(null);
      const [query, setQuery] = useState("");
      return <ThemeComponentsContext.Provider value={liquidGlassComponents}>
        <form>
          <Input aria-label="名称" name="label" defaultValue="示例" ref={ref} />
          <Input aria-label="搜索" name="query" type="search" value={query} onChange={e => setQuery(e.target.value)} />
          <Input aria-label="地址" name="address" disabled value="本机" />
          <Input aria-label="数量" name="count" type="number" min={1} max={4} defaultValue={2} />
          <Input aria-label="选择附件" type="file" />
          <button type="button" onClick={() => ref.current.select()}>选择名称</button>
          <button type="reset">还原</button>
          <Badge aria-label="字数">{query.length}</Badge>
        </form>
      </ThemeComponentsContext.Provider>;
    }
    createRoot(document.getElementById("root")).render(<Fields />);
  `,
  );
  const label = page.getByRole("textbox", { name: "名称" });
  const query = page.getByRole("searchbox");
  await expect(page.locator("[data-glass-host] > input")).toHaveCount(4);
  const count = page.getByRole("spinbutton");
  await expect(count).toHaveValue("2");
  await expect(page.locator('form > input[type="file"]')).toHaveCount(1);
  await count.press("ArrowUp");
  await expect(count).toHaveValue("3");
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
  ).toEqual({ label: "A", query: "修改", count: "3" });
  await page.getByText("还原").click();
  await expect(label).toHaveValue("示例");
  await expect(count).toHaveValue("2");
  expect(errors).toEqual([]);
});

test("电脑控制的两组数字输入框可独立换主题，并保留范围和编辑值", async ({
  page,
}) => {
  // 使用已接入的本机实例读取设置，驱动保持停用。
  await openWorkbench(page);
  await page.getByTestId("code-workbench-host").waitFor();
  await loadRenderer(
    page,
    `
    import { useState } from "react";
    import { createRoot } from "react-dom/client";
    import { ThemeComponentsContext } from "@kenfutwork/ui";
    import { liquidGlassComponents } from "@kenfutwork/ui/liquid-glass";
    import { ZCodeIntlProvider } from "@zui/i18n/IntlProvider";
    import { ComputerUseConfigCards } from "@zui/settings/ComputerUseConfigCards";
    function Options() {
      const [themed, setThemed] = useState(false);
      return <ZCodeIntlProvider initialLocale="zh-CN">
        <ThemeComponentsContext value={themed ? { Input: liquidGlassComponents.Input } : {}}>
          <button onClick={() => setThemed(v => !v)}>切换输入框样式</button>
          <ComputerUseConfigCards isMacDesktop driverAvailable={false} driverConfig={null} />
        </ThemeComponentsContext>
      </ZCodeIntlProvider>;
    }
    const dialog = document.body.appendChild(document.createElement("dialog"));
    dialog.showModal();
    createRoot(dialog).render(<Options />);
  `,
  );
  const dialog = page.getByRole("dialog");
  const toggle = dialog.getByRole("button", { name: "切换输入框样式" });
  const driver = dialog.getByRole("spinbutton", { name: "单次元素上限" });
  const limit = dialog.getByRole("spinbutton", { name: "单轮动作上限" });
  await expect(driver).toBeDisabled();
  await expect(limit).toBeEnabled();
  const fieldClass = await limit.getAttribute("class");
  const minimum = await limit.getAttribute("min");
  if (!minimum) throw new Error("未设置动作次数下限");
  await limit.fill(minimum);
  await limit.press("ArrowUp");
  await expect(limit).toHaveValue(String(Number(minimum) + 1));
  await limit.fill(minimum);
  await toggle.click();
  for (const field of [driver, limit]) {
    await field.scrollIntoViewIfNeeded();
    await expect(field.locator("..")).toHaveAttribute("data-glass-ready", "");
    await expect(field).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
  }
  await expect(driver).toBeDisabled();
  await expect(limit).toHaveValue(minimum);
  await expect(limit).toHaveAttribute("min", minimum);
  await limit.press("ArrowUp");
  await expect(limit).toHaveValue(String(Number(minimum) + 1));
  await toggle.click();
  await expect(dialog.locator("[data-glass-host] > input")).toHaveCount(0);
  await expect(limit).toHaveValue(String(Number(minimum) + 1));
  expect(await limit.getAttribute("class")).toBe(fieldClass);
});

test("开关、复选框和滑块首次绘制无需追加下载渲染代码", async () => {
  // 允许分包，只统计控件自己的代码。额外的渲染脚本会排在工作台的目录请求之后。
  const { outputFiles } = await build({
    entryPoints: [
      fileURLToPath(new URL("liquid-glass/controls/lenses.tsx", source)),
    ],
    bundle: true,
    packages: "external",
    splitting: true,
    format: "esm",
    outdir: "controls",
    write: false,
  });
  expect(outputFiles.map((file) => file.path)).toHaveLength(1);
});

test("开关沿拖动方向切换一次，取消手势保留原选择，复选框能重置", async ({
  page,
  browserName,
}) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.addStyleTag({
    path: fileURLToPath(new URL("styles/themes.css", source)),
  });
  await loadRenderer(
    page,
    `
    import { useState } from "react";
    import { createRoot } from "react-dom/client";
    import { liquidGlassComponents } from "./liquid-glass";
    import { ThemeComponentsContext } from "./theme/components";
    import { Checkbox, Switch } from "./primitives/fields";
    function Options() {
      const [enabled, setEnabled] = useState(false);
      const [changes, setChanges] = useState(0);
      const [disabled, setDisabled] = useState(false);
      return <ThemeComponentsContext.Provider value={liquidGlassComponents}>
        <form style={{ margin: 80, display: "flex", gap: 24 }}>
          <label htmlFor="sync">更新项目</label>
          <Switch id="sync" name="sync" value="yes" checked={enabled} disabled={disabled}
            onCheckedChange={value => {setEnabled(value);setChanges(n => n+1)}}
            style={{width: 36, height: 20}} />
          <Switch aria-label="显示图标" name="icons" defaultChecked />
          <Checkbox aria-label="所有项目" defaultChecked="indeterminate" name="all" disabled={disabled} />
          <output>{changes}</output>
          <button type="reset">重置</button>
          <button type="button" onClick={() => setDisabled(true)}>锁定</button>
        </form>
      </ThemeComponentsContext.Provider>;
    }
    createRoot(document.body).render(<Options />);
  `,
  );
  const toggle = page.getByRole("switch", { name: "更新项目" });
  const icons = page.getByRole("switch", { name: "显示图标" });
  const box = page.getByRole("checkbox", { name: "所有项目" });
  const count = page.locator("output");
  const formValues = () =>
    page
      .locator("form")
      .evaluate((form: HTMLFormElement) =>
        Object.fromEntries(new FormData(form)),
      );
  await expect(toggle.locator("canvas")).toHaveAttribute(
    "data-glass-ready",
    "",
  );
  await expect(box).toHaveAttribute("aria-checked", "mixed");
  await expect(icons).toBeChecked();
  expect(await formValues()).toEqual({ icons: "on" });
  const bounds = await toggle.boundingBox();
  if (!bounds) throw new Error("开关未显示");
  const x = bounds.x + bounds.width / 2;
  const y = bounds.y + bounds.height / 2;
  if (browserName === "chromium") {
    const cdp = await page.context().newCDPSession(page);
    await cdp.send("Input.dispatchTouchEvent", {
      type: "touchStart",
      touchPoints: [{ x, y }],
    });
    await cdp.send("Input.dispatchTouchEvent", {
      type: "touchMove",
      touchPoints: [{ x: x + 48, y }],
    });
    await cdp.send("Input.dispatchTouchEvent", {
      type: "touchCancel",
      touchPoints: [],
    });
    await cdp.detach();
    await expect(toggle).not.toBeChecked();
    await expect(count).toHaveText("0");
  }
  const drag = async (dx: number) => {
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + dx, y, { steps: 3 });
    await page.mouse.up();
  };
  await drag(-12);
  await expect(toggle).not.toBeChecked();
  await expect(count).toHaveText("0");
  await drag(48);
  await expect(toggle).toBeChecked();
  await expect(count).toHaveText("1");
  await drag(12);
  await expect(count).toHaveText("1");
  await drag(-48);
  await expect(toggle).not.toBeChecked();
  await expect(count).toHaveText("2");
  await toggle.press("Space");
  await expect(count).toHaveText("3");
  await page.locator("label").click();
  await expect(count).toHaveText("4");
  await toggle.click();
  await expect(count).toHaveText("5");
  await box.press("Space");
  await expect(box).toBeChecked();
  await icons.click();
  expect(await formValues()).toEqual({ sync: "yes", all: "on" });
  await page.getByRole("button", { name: "重置" }).click();
  await expect(box).toHaveAttribute("aria-checked", "mixed");
  await expect(icons).toBeChecked();
  await page.getByRole("button", { name: "锁定" }).click();
  await expect(box).toBeDisabled();
  await expect(toggle).toBeDisabled();
  expect(await formValues()).toEqual({ icons: "on" });
});

test("单独替换开关时自动化和常规设置同步变化并保留各自的选项", async ({
  page,
}) => {
  await page.addStyleTag({
    path: fileURLToPath(new URL("styles/themes.css", source)),
  });
  await loadRenderer(
    page,
    `
    import { useState } from "react";
    import { createRoot } from "react-dom/client";
    import { ThemeComponentsContext } from "@kenfutwork/ui";
    import { liquidGlassComponents } from "@kenfutwork/ui/liquid-glass";
    import { AutomationSwitchToggle } from "@zui/settings/AutomationSwitchToggle";
    import { Switch } from "@zui/components/ui/switch";
    function Options() {
      const [checked, setChecked] = useState(false);
      const [themed, setThemed] = useState(false);
      return <ThemeComponentsContext value={themed ? { Switch: liquidGlassComponents.Switch } : {}}>
        <AutomationSwitchToggle ariaLabel="保持唤醒" color="blue" size="sm" checked={checked} onChange={setChecked} />
        <Switch aria-label="显示行号" checked disabled />
        <button onClick={() => setThemed(v => !v)}>切换开关样式</button>
      </ThemeComponentsContext>;
    }
    createRoot(document.body).render(<Options />);
  `,
  );
  const keepAwake = page.getByRole("switch", { name: "保持唤醒" });
  const numbers = page.getByRole("switch", { name: "显示行号" });
  const swap = page.getByRole("button", { name: "切换开关样式" });
  await keepAwake.press("Space");
  await expect(keepAwake).toBeChecked();
  const track = await keepAwake.getAttribute("class");
  const thumb = await keepAwake.locator("span").getAttribute("class");
  await swap.click();
  for (const control of [keepAwake, numbers]) {
    await expect(control.locator("canvas")).toHaveAttribute(
      "data-glass-ready",
      "",
    );
    await expect(control).toBeChecked();
  }
  await expect(numbers).toBeDisabled();
  await keepAwake.click();
  await expect(keepAwake).not.toBeChecked();
  await keepAwake.press("Space");
  await swap.click();
  await expect(page.locator("[data-glass-control]")).toHaveCount(0);
  await expect(keepAwake).toBeChecked();
  expect(await keepAwake.getAttribute("class")).toBe(track);
  expect(await keepAwake.locator("span").getAttribute("class")).toBe(thumb);
});

test("表单复选框在经典和玻璃之间保留半选、标签点击、引用与键盘操作", async ({
  page,
}) => {
  await page.addStyleTag({
    path: fileURLToPath(new URL("styles/themes.css", source)),
  });
  await loadRenderer(
    page,
    `
    import { useRef, useState } from "react";
    import { createRoot } from "react-dom/client";
    import { CheckboxInput, ThemeComponentsContext } from "@kenfutwork/ui";
    import { liquidGlassComponents } from "@kenfutwork/ui/liquid-glass";
    function Options() {
      const [value, setValue] = useState("indeterminate");
      const [changes, setChanges] = useState(0);
      const [glass, setGlass] = useState(false);
      const ref = useRef(null);
      return <ThemeComponentsContext value={glass ? { Checkbox: liquidGlassComponents.Checkbox } : {}}>
        <form>
          <label><CheckboxInput ref={ref} checked={value} onCheckedChange={checked => {
            setValue(checked);
            setChanges(n => n + 1);
          }} /><span>全选</span></label>
          <output>{changes}</output>
          <button type="button" onClick={() => setGlass(v => !v)}>切换</button>
          <button type="button" onClick={() => ref.current.focus()}>定位</button>
        </form>
      </ThemeComponentsContext>;
    }
    createRoot(document.body).render(<Options />);
  `,
  );
  const field = page.getByRole("checkbox", { name: "全选" });
  const swap = page.getByRole("button", { name: "切换" });
  const focus = page.getByRole("button", { name: "定位" });
  await expect(field).toHaveJSProperty("indeterminate", true);
  await swap.click();
  await expect(field).toHaveAttribute("aria-checked", "mixed");
  await expect(field.locator("canvas")).toHaveAttribute("data-glass-ready", "");
  await page.getByText("全选", { exact: true }).click();
  await expect(field).toBeChecked();
  await expect(page.locator("output")).toHaveText("1");
  await focus.click();
  await expect(field).toBeFocused();
  await page.keyboard.press("Space");
  await expect(field).not.toBeChecked();
  await expect(page.locator("output")).toHaveText("2");
  await swap.click();
  await expect(field).toHaveJSProperty("indeterminate", false);
  await focus.click();
  await expect(field).toBeFocused();
  await page.keyboard.press("Space");
  await expect(field).toBeChecked();
  await expect(page.locator("output")).toHaveText("3");
});

test("剪辑滑块保留小数步长和零长度区间", async ({ page }) => {
  await page.addStyleTag({
    path: fileURLToPath(new URL("styles/themes.css", source)),
  });
  await loadRenderer(
    page,
    `
    import { useState } from "react";
    import { createRoot } from "react-dom/client";
    import { liquidGlassComponents } from "./liquid-glass";
    import { ThemeComponentsContext } from "./theme/components";
    import { RangeInput } from "./primitives/fields";
    function Trim() {
      const [value, setValue] = useState(0.35);
      return <ThemeComponentsContext.Provider value={liquidGlassComponents}>
        <div style={{width: 260, padding: 30}}>
          <RangeInput aria-label="片段出点" min={0.25} max={2.25} step={0.05} value={value} onValueChange={setValue} />
          <RangeInput aria-label="播放进度" min={0} max={0} step={0.05} value={0} onValueChange={setValue} />
          <output>{value}</output>
        </div>
      </ThemeComponentsContext.Provider>
    }
    createRoot(document.body).render(<Trim />);
  `,
  );
  const end = page.getByRole("slider", { name: "片段出点" });
  const empty = page.getByRole("slider", { name: "播放进度" });
  await end.press("ArrowRight");
  await expect(page.locator("output")).toHaveText("0.4");
  await end.press("End");
  await expect(page.locator("output")).toHaveText("2.25");
  await empty.press("ArrowLeft");
  await expect(empty).toHaveValue("0");
  await expect(page.locator("output")).toHaveText("2.25");
  await end.press("Home");
  await expect(page.locator("output")).toHaveText("0.25");
});

test("仅替换菜单时经典按钮保留外观，玻璃菜单可见并能反复选择", async ({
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
    import { ThemeComponentsContext } from "@kenfutwork/ui";
    import { liquidGlassComponents } from "@kenfutwork/ui/liquid-glass";
    import { Button } from "../../../apps/web/src/components/workbench/zcode/components/ui/button";
    import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "../../../apps/web/src/components/workbench/zcode/components/ui/dropdown-menu";
    const { Menu, DropdownMenu: Stretch } = liquidGlassComponents;
    function Actions() {
      const [count, setCount] = useState(0);
      return <ThemeComponentsContext.Provider value={{ Menu, DropdownMenu: Stretch }}>
        <Button onClick={() => setCount(n => n + 1)}>普通按钮</Button>
        {[
          ["grow", { presentation: "grow" }, { Menu, DropdownMenu: Stretch }],
          ["stretch", { presentation: "stretch" }, { Menu, DropdownMenu: Stretch }],
          ["默认", {}, { Menu }],
          ["仅拉伸", {}, { DropdownMenu: Stretch }],
        ].map(([name, props, components]) =>
          <ThemeComponentsContext.Provider key={name} value={components}>
            <DropdownMenu {...props}>
              <DropdownMenuTrigger asChild>
                <Button style={{margin: 50, width: 120, height: 36, background: "rgb(16, 80, 160)"}}>{name}</Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent style={{width: 200, borderRadius: 16, padding: 12}}>
                <DropdownMenuItem onSelect={() => setCount(n => n + 10)}>切换视图</DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </ThemeComponentsContext.Provider>
        )}
        <output>{count}</output>
      </ThemeComponentsContext.Provider>;
    }
    createRoot(document.getElementById("root")).render(<Actions />);
  `,
  );
  await page.addStyleTag({
    path: fileURLToPath(new URL("styles/motion.css", source)),
  });
  const menu = page.getByRole("menu");
  const output = page.getByRole("status");
  // 菜单刚挂载时选项已有尺寸，列表仍完全透明。
  const initial = await page.getByRole("button", { name: "grow" }).evaluate(
    (button: HTMLButtonElement) =>
      new Promise((resolve) => {
        const observer = new MutationObserver(() => {
          const list = document.querySelector("[data-glass-list]");
          const item = list?.querySelector('[role="menuitem"]');
          if (!list || !item) return;
          observer.disconnect();
          resolve([
            getComputedStyle(list).opacity,
            getComputedStyle(item).pointerEvents,
          ]);
        });
        observer.observe(document.body, { childList: true, subtree: true });
        button.click();
      }),
  );
  expect(initial).toEqual(["0", "none"]);
  await page.keyboard.press("Escape");
  await expect(menu).toHaveCount(0);
  for (const [name, total] of [
    ["grow", "10"],
    ["stretch", "20"],
    ["默认", "30"],
    ["仅拉伸", "40"],
  ] as const) {
    const trigger = page.getByRole("button", { name });
    await trigger.click();
    await expect(menu.locator(":scope > canvas")).toBeVisible();
    await expect(menu.locator("[data-glass-list]")).toHaveCSS("opacity", "1");
    const item = menu.getByRole("menuitem", { name: "切换视图" });
    await expect(item).toHaveCSS("opacity", "1");
    await item.click();
    await expect(output).toHaveText(total);
    await expect(menu).toHaveCount(0);
    await trigger.press("Enter");
    await expect(item).toHaveCSS("opacity", "1");
    await page.keyboard.press("Escape");
    await expect(menu).toHaveCount(0);
    await expect(trigger).toBeFocused();
    await expect(trigger).toHaveCSS("background-color", "rgb(16, 80, 160)");
    await expect(trigger.locator("canvas")).toHaveCount(0);
  }
  const ordinary = page.getByRole("button", { name: "普通按钮" });
  await expect(ordinary.locator("canvas")).toHaveCount(0);
  await ordinary.click();
  await expect(output).toHaveText("41");
  expect(errors).toEqual([]);
});

test("工作台多选和单选菜单只响应所选项，支持再次选中和取消", async ({
  page,
}) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.setContent('<div id="root"></div>');
  await page.addStyleTag({
    path: fileURLToPath(new URL("styles/themes.css", source)),
  });
  await loadRenderer(
    page,
    `
    import { useState } from "react";
    import { createRoot } from "react-dom/client";
    import { ThemeComponentsContext } from "@kenfutwork/ui";
    import { liquidGlassComponents } from "@kenfutwork/ui/liquid-glass";
    import { Button } from "../../../apps/web/src/components/workbench/zcode/components/ui/button";
    import { DropdownMenu, DropdownMenuTrigger, DropdownMenuContent, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuCheckboxItem } from "../../../apps/web/src/components/workbench/zcode/components/ui/dropdown-menu";
    function Choices() {
      const [value, setValue] = useState("a");
      const [checked, setChecked] = useState(false);
      const [events, setEvents] = useState([]);
      const record = (v) => setEvents(log => [...log, v]);
      return <ThemeComponentsContext.Provider value={liquidGlassComponents}>
        <DropdownMenu presentation="grow">
          <Button variant="ghost">移出项目</Button>
          <DropdownMenuTrigger asChild><Button style={{margin: 50, width: 120, height: 36}}>选项</Button></DropdownMenuTrigger>
          <DropdownMenuContent style={{width: 240, borderRadius: 16, padding: 12}}>
            <DropdownMenuRadioGroup aria-label="视图" value={value} onValueChange={v => { record(v); setValue(v); }}>
              <DropdownMenuRadioItem value="a" onSelect={() => record("甲")}>甲</DropdownMenuRadioItem>
              <DropdownMenuRadioItem value="b" onSelect={() => record("乙")}>乙</DropdownMenuRadioItem>
              <DropdownMenuRadioItem value="c" onSelect={event => event.preventDefault()}>取消选择</DropdownMenuRadioItem>
            </DropdownMenuRadioGroup>
            <DropdownMenuCheckboxItem checked={checked} onSelect={() => record("勾选")} onCheckedChange={v => { record(String(v)); setChecked(v); }}>同步</DropdownMenuCheckboxItem>
          </DropdownMenuContent>
        </DropdownMenu>
        <output>{events.join(" ")}</output>
      </ThemeComponentsContext.Provider>;
    }
    createRoot(document.getElementById("root")).render(<Choices />);
  `,
  );
  const open = page.getByRole("button", { name: "选项" });
  const menu = page.getByRole("menu");
  const output = page.getByRole("status");
  await expect(open).toHaveAttribute("data-glass-ready", "");
  await expect(
    page.getByRole("button", { name: "移出项目" }).locator("canvas"),
  ).toHaveCount(0);
  for (const expected of ["乙 b", "乙 b 乙"]) {
    await open.click();
    await menu.getByRole("menuitemradio", { name: "乙" }).click();
    await expect(output).toHaveText(expected);
    await expect(menu).toHaveCount(0);
  }
  await open.click();
  await menu.getByRole("menuitemradio", { name: "取消选择" }).click();
  await expect(menu.getByRole("menuitemradio", { name: "乙" })).toBeChecked();
  await menu.getByRole("menuitemcheckbox").click();
  await expect(output).toHaveText("乙 b 乙 勾选 true");
  await expect(menu).toHaveCount(0);
  await open.click();
  await expect(menu.getByRole("menuitemcheckbox")).toBeChecked();
  await page.keyboard.press("Escape");
  await expect(menu).toHaveCount(0);
  expect(errors).toEqual([]);
});

test("编辑器按钮组共用一块玻璃，方向键移到箭头，菜单关闭后仍可打开文件", async ({
  page,
}) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.setContent('<div id="root"></div>');
  await page.addStyleTag({
    path: fileURLToPath(new URL("styles/motion.css", source)),
  });
  await page.addStyleTag({
    path: fileURLToPath(new URL("styles/themes.css", source)),
  });
  await loadRenderer(
    page,
    `
    import { useState } from "react";
    import { createRoot } from "react-dom/client";
    import { ThemeComponentsContext } from "@kenfutwork/ui";
    import { liquidGlassComponents as glass } from "@kenfutwork/ui/liquid-glass";
    import { DropdownMenu, DropdownMenuTrigger, DropdownMenuContent, DropdownMenuItem } from "../../../apps/web/src/components/workbench/zcode/components/ui/dropdown-menu";
    function Actions() {
      const [count, setCount] = useState(0);
      return <ThemeComponentsContext.Provider value={glass}>
        <DropdownMenu presentation="stretch">
          <glass.ButtonGroup.Root size="sm" aria-label="文件" style={{display: "flex", margin: 50, width: 120, height: 32}}>
            <glass.ButtonGroup.Item onClick={() => setCount(n => n + 1)}>打开</glass.ButtonGroup.Item>
            <glass.ButtonGroup.Separator />
            <DropdownMenuTrigger asChild>
              <glass.ButtonGroup.Item aria-label="选择编辑器">⌄</glass.ButtonGroup.Item>
            </DropdownMenuTrigger>
          </glass.ButtonGroup.Root>
          <DropdownMenuContent style={{width: 180, borderRadius: 16, padding: 12}}>
            <DropdownMenuItem onSelect={() => setCount(n => n + 10)}>文本编辑</DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
        <output>{count}</output>
      </ThemeComponentsContext.Provider>;
    }
    createRoot(document.getElementById("root")).render(<Actions />);
  `,
  );
  const group = page.getByRole("toolbar", { name: "文件" });
  const open = group.getByRole("button", { name: "打开" });
  const select = group.getByRole("button", { name: "选择编辑器" });
  await expect(group).toHaveAttribute("data-glass-ready", "");
  await expect(group.locator("canvas")).toHaveCount(1);
  await expect(group.locator("canvas")).toHaveCSS("animation-name", "none");
  await open.press("ArrowRight");
  await expect(select).toBeFocused();
  await select.press("Enter");
  const item = page.getByRole("menuitem", { name: "文本编辑" });
  await expect(item).toHaveCSS("opacity", "1");
  await item.click();
  await expect(item).toHaveCount(0);
  await expect(page.getByRole("status")).toHaveText("10");
  await open.click();
  await expect(page.getByRole("status")).toHaveText("11");
  expect(errors).toEqual([]);
});

async function loadWorkbenchStyles(page: Page) {
  await page.goto("/loading-preview");
  const stylesheets = await page
    .locator('link[rel="stylesheet"]')
    .evaluateAll((links: HTMLLinkElement[]) => links.map((link) => link.href));
  await page.setContent('<div id="root"></div>');
  for (const url of stylesheets) await page.addStyleTag({ url });
}

async function expectGlassPopover(trigger: Locator, panel: Locator) {
  await expect(trigger).toHaveAttribute("data-glass-ready", "");
  await expect(panel).toHaveAttribute("data-glass-popup", "");
  await expect(panel.locator(":scope > [data-glass-hold]")).toHaveAttribute(
    "data-glass-hold",
    "drawn",
  );
  await expect(panel.locator(":scope > canvas")).toBeVisible();
  await expect(panel.locator(":scope > [data-glass-list]")).toHaveCSS(
    "opacity",
    "1",
  );
}

test("玻璃浮层每次打开后才能聚焦内容，方向键可用，焦点离开后关闭", async ({
  page,
}) => {
  await page.setContent('<div id="root"></div>');
  await loadRenderer(
    page,
    `
    import { useRef, useState } from "react";
    import { createRoot } from "react-dom/client";
    import { liquidGlassComponents } from "./liquid-glass";
    import { ThemeComponentsContext } from "./theme/components";
    import { Popover, PopoverTrigger, PopoverContent } from "./primitives/overlays";
    function Menu() {
      const ref = useRef(null);
      const [opened, setOpened] = useState(0);
      const [index, setIndex] = useState(0);
      return <ThemeComponentsContext.Provider value={{ Popover: liquidGlassComponents.Popover }}>
        <Popover>
          <PopoverTrigger>添加上下文</PopoverTrigger>
          <PopoverContent ref={ref} tabIndex={-1} style={{width:240, height:80}}
            onOpenAutoFocus={event => {
              event.preventDefault();
              setOpened(count => count + 1);
              if (event.currentTarget === ref.current) ref.current?.focus();
            }}
            onKeyDown={event => {
              if (event.key === "ArrowDown") setIndex(i => i + 1);
            }}>
            <button>候选 {index}</button>
          </PopoverContent>
        </Popover>
        <button>外部</button>
        <output>{opened}</output>
      </ThemeComponentsContext.Provider>;
    }
    createRoot(document.getElementById("root")).render(<Menu />);
    `,
  );
  const trigger = page.getByRole("button", { name: "添加上下文" });
  const panel = page.getByRole("dialog");
  const outside = page.getByRole("button", { name: "外部" });
  await expect(trigger).toHaveAttribute("data-glass-ready", "");
  await expect(page.locator("output")).toHaveText("0");
  for (const count of [1, 2]) {
    await trigger.press("Enter");
    await expectGlassPopover(trigger, panel);
    await expect(page.locator("output")).toHaveText(String(count));
    await expect(panel).toBeFocused();
    await page.keyboard.press("ArrowDown");
    await expect(panel).toHaveText(`候选 ${count}`);
    await expect(page.locator("output")).toHaveText(String(count));
    if (count === 1) {
      await page.keyboard.press("Escape");
      await expect(trigger).toBeFocused();
    } else {
      await outside.focus();
      await expect(outside).toBeFocused();
      await expect(panel).toBeHidden();
    }
  }
});

test("经典和玻璃浮层均按时间选择器的布局横向排列小时和分钟", async ({
  page,
}) => {
  await loadWorkbenchStyles(page);
  await loadRenderer(
    page,
    `
    import { createRoot } from "react-dom/client";
    import { liquidGlassComponents } from "./liquid-glass";
    import { ThemeComponentsContext } from "./theme/components";
    import { Button } from "./primitives/actions";
    import { Popover, PopoverTrigger, PopoverContent } from "./primitives/overlays";
    function Picker({name}) {
      return <Popover>
        <PopoverTrigger asChild><Button bare>{name}</Button></PopoverTrigger>
        <PopoverContent align="start" sideOffset={4} className="w-29 flex-row gap-0 p-0">
          <Button bare style={{width:56,height:64}}>小时</Button>
          <Button bare style={{width:56,height:64}}>分钟</Button>
        </PopoverContent>
      </Popover>;
    }
    createRoot(document.getElementById("root")).render(
      <div style={{padding:128}}>
        <Picker name="经典" />
        <ThemeComponentsContext.Provider value={liquidGlassComponents}>
          <Picker name="玻璃" />
        </ThemeComponentsContext.Provider>
      </div>
    );
    `,
  );
  for (const name of ["经典", "玻璃"]) {
    const trigger = page.getByRole("button", { name });
    const panel = page.getByRole("dialog");
    await trigger.click();
    if (name === "玻璃") await expectGlassPopover(trigger, panel);
    await expect(panel).toHaveCSS("z-index", "60");
    const button = await trigger.evaluate((el) =>
      el.getBoundingClientRect().toJSON(),
    );
    const top = name === "玻璃" ? button.top : button.bottom + 4;
    await expect
      .poll(() => panel.evaluate((el) => el.getBoundingClientRect().top))
      .toBeCloseTo(top, 0);
    const columns = panel.getByRole("button");
    await expect(columns).toHaveText(["小时", "分钟"]);
    await expect(columns.locator("canvas")).toHaveCount(0);
    // 在同一动画帧测量两列，避免把展开过程中的位移算进列间距。
    const [first, second] = await columns.evaluateAll((buttons) =>
      buttons.map((button) => button.getBoundingClientRect().toJSON()),
    );
    expect(first.top).toBeCloseTo(second.top, 0);
    expect(first.right).toBeCloseTo(second.left, 0);
    await page.keyboard.press("Escape");
    await expect(panel).toBeHidden();
  }
});

test("仅用锚点打开的玻璃浮层按锚点宽度显示内容", async ({ page }) => {
  await loadWorkbenchStyles(page);
  await loadRenderer(
    page,
    `
    import { createRoot } from "react-dom/client";
    import { liquidGlassComponents } from "./liquid-glass";
    import { ThemeComponentsContext } from "./theme/components";
    import { Popover, PopoverAnchor, PopoverContent } from "./primitives/overlays";
    createRoot(document.getElementById("root")).render(
      <ThemeComponentsContext.Provider value={liquidGlassComponents}>
        <Popover defaultOpen>
          <PopoverAnchor asChild><input aria-label="连接地址" style={{width:236}} /></PopoverAnchor>
          <PopoverContent align="start" sideOffset={4} style={{width:"var(--radix-popover-trigger-width)"}}>
            <button>历史记录</button>
          </PopoverContent>
        </Popover>
      </ThemeComponentsContext.Provider>
    );
    `,
  );
  const panel = page.getByRole("dialog");
  await expect(panel).toHaveCSS("width", "236px");
  await expect(
    panel.getByRole("button", { name: "历史记录" }),
  ).toBeInViewport();
  await expect(panel.locator("canvas").first()).toBeVisible();
  await expect(panel.locator("[data-glass-list]")).toHaveCSS("opacity", "1");
  const bottom = await page
    .getByLabel("连接地址")
    .evaluate((el) => el.getBoundingClientRect().bottom);
  await expect
    .poll(() => panel.evaluate((el) => el.getBoundingClientRect().top))
    .toBeCloseTo(bottom + 4, 0);
  await page.keyboard.press("Escape");
  await expect(panel).toBeHidden();
});

test("浮层复用自身玻璃并保留表单与分段选择操作", async ({ page }) => {
  await page.setContent('<div id="root"></div>');
  await loadRenderer(
    page,
    `
    import { useState } from "react";
    import { createRoot } from "react-dom/client";
    import { liquidGlassComponents } from "./liquid-glass";
    import { ThemeComponentsContext } from "./theme/components";
    import { Popover, PopoverTrigger, PopoverContent } from "./primitives/overlays";
    import { Input } from "./primitives/fields";
    import { SegmentedControl } from "./primitives/actions";
    function Form() {
      const [kind, setKind] = useState("image");
      return <ThemeComponentsContext.Provider value={liquidGlassComponents}>
        <Input aria-label="名称" />
        <Popover>
          <PopoverTrigger>筛选</PopoverTrigger>
          <PopoverContent style={{width: 260, padding: 10}}>
            <Input aria-label="关键词" />
            <SegmentedControl ariaLabel="类型" value={kind} onValueChange={setKind} options={[{value:"image",label:"图像"},{value:"video",label:"视频"}]} />
          </PopoverContent>
        </Popover>
      </ThemeComponentsContext.Provider>;
    }
    createRoot(document.getElementById("root")).render(<Form />);
    `,
  );
  await expect(
    page.locator("[data-glass-host]").filter({ has: page.getByLabel("名称") }),
  ).toHaveCount(1);
  const open = page.getByRole("button", { name: "筛选" });
  for (const name of ["视频", "图像"]) {
    await open.click();
    const panel = page.getByRole("dialog");
    await expectGlassPopover(open, panel);
    await expect(panel.locator("canvas")).toHaveCount(1);
    const field = panel.getByLabel("关键词");
    await field.fill("山");
    const tab = panel.getByRole("tab", { name });
    await tab.click();
    await expect(tab).toHaveAttribute("aria-selected", "true");
    await expect(field).toHaveValue("山");
    await page.keyboard.press("Escape");
    await expect(panel).toBeHidden();
  }
});

test("已在浮层内及带裁切样式的选择框使用原版动画，弹出的长列表仍可滚动", async ({
  page,
}) => {
  await loadWorkbenchStyles(page);
  await loadRenderer(
    page,
    `
    import { createRoot } from "react-dom/client";
    import { liquidGlassComponents } from "./liquid-glass";
    import { ThemeComponentsContext } from "./theme/components";
    import { Select, SelectTrigger, SelectValue, SelectContent, SelectItem } from "./primitives/navigation";
    import { Popover, PopoverTrigger, PopoverContent } from "./primitives/overlays";
    function Selector({label, className}) {
      return <Select defaultValue="0">
        <SelectTrigger aria-label={label} className={className} style={{width:180,height:32}}><SelectValue /></SelectTrigger>
        <SelectContent style={{width:200, maxHeight:140,display:"flex",flexDirection:"column"}}>
          {Array.from({length:32},(_,i)=><SelectItem key={i} value={String(i)} style={{height:32}}>{label}{i}</SelectItem>)}
        </SelectContent>
      </Select>;
    }
    createRoot(document.getElementById("root")).render(
      <ThemeComponentsContext.Provider value={liquidGlassComponents}>
        <Selector label="裁切" className="overflow-hidden"/>
        <Selector label="透明" className="bg-transparent"/>
        <Popover>
          <PopoverTrigger>展开</PopoverTrigger>
          <PopoverContent style={{width:220,height:60}}>
            <Selector label="嵌套"/>
          </PopoverContent>
        </Popover>
      </ThemeComponentsContext.Provider>
    );
    `,
  );
  const open = page.getByRole("button", { name: "展开" });
  await open.click();
  await expectGlassPopover(open, page.getByRole("dialog"));
  for (const name of ["裁切", "透明", "嵌套"]) {
    const select = page.getByRole("combobox", { name });
    await expect(select).toBeVisible();
    await expect(select).toHaveAttribute("data-glass-anchor", "");
    await expect(select.locator(":scope > canvas")).toHaveCount(1);
  }
  const nested = page.getByRole("combobox", { name: "嵌套" });
  await nested.click();
  const list = page.getByRole("listbox");
  const popup = list.locator("xpath=ancestor::*[@data-glass-popup][1]");
  await expect(popup.locator(":scope > canvas")).toBeVisible();
  await expect(list.getByRole("option").first()).toHaveCSS("opacity", "1");
  await page.keyboard.press("End");
  const last = list.getByRole("option").last();
  await expect(last).toBeFocused();
  await expect(last).toHaveCSS("opacity", "1");
  await expect(last).toBeInViewport();
  await page.keyboard.press("Enter");
  await expect(list).toBeHidden();
  await expect(nested).toHaveText("嵌套31");
  await expect(nested).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toBeHidden();
});

test("按钮组和小按钮共用底色，正常按钮和展示卡片保留独立玻璃", async ({
  page,
}) => {
  await page.setContent(
    '<html data-kf-pack="liquid-glass"><body><div id="root"></div></body></html>',
  );
  await page.addStyleTag({
    path: fileURLToPath(new URL("styles/themes.css", source)),
  });
  await page.addStyleTag({
    content:
      "button {border: 1px solid transparent; background-color: var(--kf-primary);}",
  });
  await loadRenderer(
    page,
    `
    import {createRoot} from "react-dom/client";
    import {liquidGlassComponents} from "./liquid-glass";
    import {ThemeComponentsContext} from "./theme/components";
    import {Button} from "./primitives/actions";
    import {Surface} from "./primitives/display";
    const {Group, FloatingCard}=liquidGlassComponents;
    createRoot(document.getElementById("root")).render(
      <ThemeComponentsContext.Provider value={liquidGlassComponents}>
        <Group aria-label="页面"><Button>上一页</Button><Button variant="secondary">下一页</Button></Group>
        <Button size="xs">标记</Button>
        <Button size="icon-xs">移除</Button>
        <Button variant="ghost">隐藏</Button>
        <Button disabled>保存</Button>
        <Button size="lg">创建</Button>
        <Button bare>独立操作</Button>
        <FloatingCard aria-label="媒体模型" style={{width:240,height:92}}>
          <Button bare onClick={e => e.currentTarget.setAttribute("aria-pressed", "true")}>视频</Button>
          <Button bare disabled>手动</Button>
        </FloatingCard>
        <Surface>内容</Surface>
        <Surface variant="glass" className="overflow-hidden">裁切</Surface>
        <Surface variant="glass" style={{width:210,height:92}}>展示</Surface>
      </ThemeComponentsContext.Provider>
    );`,
  );
  const group = page.getByRole("group", { name: "页面" });
  await expect(group).toHaveAttribute("data-glass-ready", "");
  await expect(group.locator("canvas")).toHaveCount(1);
  for (const name of ["标记", "移除", "隐藏", "上一页", "下一页"]) {
    await expect(
      page.getByRole("button", { name }).locator("canvas"),
    ).toHaveCount(0);
  }
  const media = page.getByLabel("媒体模型");
  await expect(media).toHaveAttribute("data-glass-ready", "");
  await expect(media.locator("canvas")).toHaveCount(1);
  const video = media.getByRole("button", { name: "视频" });
  await video.press("Enter");
  await expect(video).toHaveAttribute("aria-pressed", "true");
  await expect(media.getByRole("button", { name: "手动" })).toBeDisabled();
  for (const name of ["保存", "创建", "独立操作"]) {
    await expect(page.getByRole("button", { name })).toHaveAttribute(
      "data-glass-ready",
      "",
    );
  }
  await expect(page.getByRole("button", { name: "保存" })).toBeDisabled();
  for (const name of ["裁切", "内容"]) {
    await expect(
      page.getByText(name, { exact: true }).locator("canvas"),
    ).toHaveCount(0);
  }
  await expect(page.getByText("展示", { exact: true })).toHaveAttribute(
    "data-glass-ready",
    "",
  );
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
    import { liquidGlassComponents } from "./liquid-glass";
    import { ThemeComponentsContext } from "./theme/components";
    import { RangeInput } from "./primitives/fields";
    function Progress() {
      const [value, setValue] = useState(3);
      const [disabled, setDisabled] = useState(false);
      return <ThemeComponentsContext.Provider value={liquidGlassComponents}>
        <div style={{ display: "flex", width: 320, padding: 40 }}>
          <RangeInput min={2} max={18} value={value} disabled={disabled}
            aria-label="画笔宽度" onValueChange={setValue} />
        </div>
        <button onClick={() => setDisabled(true)}>锁定</button>
      </ThemeComponentsContext.Provider>;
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
  const box = await page.locator("[data-glass-range]").boundingBox();
  if (!box) throw new Error("滑块未显示");
  expect(box.width).toBe(320);
  const y = box.y + box.height / 2;
  await page.mouse.click(box.x + box.width / 4, y);
  await expect(input).toHaveValue("6");
  await page.mouse.move(box.x + box.width / 4, y);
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
    import { liquidGlassComponents } from "./liquid-glass";
    createRoot(document.body).render(
      <section style={{ padding: 90, background: "#062edd" }}>
        <liquidGlassComponents.Button data-variant="outline" style={{ width: 140, height: 40, borderRadius: 16 }}>
          切换颜色
        </liquidGlassComponents.Button>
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
