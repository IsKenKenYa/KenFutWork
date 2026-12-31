import { randomUUID } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import { createConversation, type E2eProject } from "../support/code-ui";
import { openWorkbench, serverApi } from "../support/local-access";
import {
  expandSidebar,
  openSettingsSection,
  settingsRow,
} from "../support/settings";

async function choose(page: Page, label: string, name: string) {
  await page.getByRole("combobox", { name: label }).click();
  const option = page.getByRole("option", { name, exact: true });
  await expect(option).toBeVisible();
  await option.click();
}

async function settings() {
  const response = await serverApi("GET", "/api/instance/settings");
  expect(response.ok).toBe(true);
  const { appearance, theme } = (await response.json()).settings;
  return { appearance, theme };
}

async function appearance() {
  return (await settings()).appearance;
}

async function codePreviewWorkers(page: Page) {
  const names = await Promise.all(
    page.workers().map((worker) => worker.evaluate(() => self.name)),
  );
  return names.filter((name) => name === "zcode-diffs-worker").length;
}

async function restore(
  page: Page,
  saved: Awaited<ReturnType<typeof settings>>,
) {
  if (!page.isClosed()) await page.close();
  const response = await serverApi("PATCH", "/api/instance/settings", saved);
  expect(response.ok).toBe(true);
}

// 旁听真实驱动调用。只在驱动提供扩展时核对查询顺序。
function observeCompilation() {
  if (!window.WebGL2RenderingContext) return;
  const contexts = new Set<WebGL2RenderingContext>();
  const gather = new Set<WebGL2RenderingContext>();
  const completion = new WeakMap<WebGL2RenderingContext, number>();
  const finished = new WeakSet<WebGLProgram>();
  const stats = {
    contexts: 0,
    gatherContexts: 0,
    earlyLinkChecks: 0,
    programs: 0,
    polls: 0,
    backdropReads: 0,
    themeReads: 0,
    framebufferChecks: 0,
  };
  Object.assign(window, { glassStats: stats });
  const getPropertyValue = CSSStyleDeclaration.prototype.getPropertyValue;
  CSSStyleDeclaration.prototype.getPropertyValue = function (key) {
    if (key === "--kf-bg") stats.themeReads++;
    return getPropertyValue.call(this, key);
  };
  const read = CanvasRenderingContext2D.prototype.getImageData;
  CanvasRenderingContext2D.prototype.getImageData = function (
    x,
    y,
    width,
    height,
    options,
  ) {
    if (width > 1 && height > 1) stats.backdropReads++;
    return read.call(this, x, y, width, height, options);
  };
  const gl = WebGL2RenderingContext.prototype;
  // 原版 Toast 在页面空闲后才预热聚拢动画，单独核对它是否复用上下文。
  const source = gl.shaderSource;
  gl.shaderSource = function (shader, text) {
    if (text.includes("uniform float uGather;")) {
      gather.add(this);
      stats.gatherContexts = gather.size;
    }
    source.call(this, shader, text);
  };
  const check = gl.checkFramebufferStatus;
  gl.checkFramebufferStatus = function (target) {
    stats.framebufferChecks++;
    return check.call(this, target);
  };
  const extension = gl.getExtension;
  const parameter = gl.getProgramParameter;
  const link = gl.linkProgram;
  gl.getExtension = function (name: string) {
    const result = extension.call(this, name);
    if (result && name === "KHR_parallel_shader_compile") {
      completion.set(this, result.COMPLETION_STATUS_KHR);
    }
    return result;
  };
  gl.linkProgram = function (program) {
    if (!gather.has(this)) contexts.add(this);
    stats.contexts = contexts.size;
    stats.programs++;
    finished.delete(program);
    return link.call(this, program);
  };
  gl.getProgramParameter = function (program, key) {
    const result = parameter.call(this, program, key);
    if (key === completion.get(this)) {
      stats.polls++;
      if (result) finished.add(program);
    }
    if (
      key === this.LINK_STATUS &&
      completion.has(this) &&
      !finished.has(program)
    ) {
      stats.earlyLinkChecks++;
    }
    return result;
  };
}

function readStats() {
  return (
    window as Window & {
      glassStats?: {
        contexts: number;
        gatherContexts: number;
        earlyLinkChecks: number;
        programs: number;
        polls: number;
        backdropReads: number;
        themeReads: number;
        framebufferChecks: number;
      };
    }
  ).glassStats;
}

test("外观菜单按需开启玻璃，保存后重开，切回经典时卸载画布", async ({
  page,
}) => {
  const saved = await settings();
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (entry) => {
    if (
      /\[liquid-glass\]|Liquid glass renderer unavailable/.test(entry.text())
    ) {
      errors.push(entry.text());
    }
  });
  await page.addInitScript(observeCompilation);
  try {
    await openWorkbench(page);
    await openSettingsSection(page, "外观");
    const root = page.locator("html");
    const trigger = page.getByRole("combobox", { name: "主题选择" });
    const manager = page.getByRole("button", { name: "管理主题" });
    if ((await trigger.innerText()) !== "ZCode 经典") {
      await choose(page, "主题选择", "ZCode 经典");
    }
    await expect(root).toHaveAttribute("data-kf-pack", "zcode-classic");
    await expect(page.locator("[data-glass-host]")).toHaveCount(0);
    const before = await page.evaluate(readStats);
    await choose(page, "主题选择", "液态玻璃");
    await expect(root).toHaveAttribute("data-kf-pack", "liquid-glass");
    await manager.click();
    const dialog = page.getByRole("dialog", { name: "管理主题" });
    await expect(dialog).toBeVisible();
    const box = dialog.getByRole("checkbox", { name: "选择主题 液态玻璃" });
    await box.focus();
    await page.keyboard.press("Space");
    await expect(box).toBeChecked();
    await expect(dialog).toHaveAttribute("data-glass-ready", "");
    await expect(box.locator("canvas")).toHaveAttribute("data-glass-ready", "");
    await page.keyboard.press("Escape");
    await expect(trigger).toHaveAttribute("data-glass-ready", "");
    const overflow = await page
      .locator('[data-slot="card"]:visible')
      .evaluateAll((cards) =>
        cards.map((card) => {
          const rect = card.getBoundingClientRect();
          // 玻璃阴影有透明边缘，确认它不会移动内容或把控件推到卡片外。
          card.scrollTo({
            left: card.scrollWidth,
            top: card.scrollHeight,
            behavior: "instant",
          });
          const controls = [...card.querySelectorAll("button, input")].filter(
            (el) =>
              el.clientWidth && getComputedStyle(el).position !== "absolute",
          );
          return [
            card.scrollLeft,
            card.scrollTop,
            ...controls.map((el) => {
              const box = el.getBoundingClientRect();
              return Math.max(
                box.right - rect.right,
                box.bottom - rect.bottom,
                rect.left - box.left,
                rect.top - box.top,
              );
            }),
          ];
        }),
      );
    expect(overflow.length).toBeGreaterThan(0);
    expect(Math.max(...overflow.flat())).toBeLessThanOrEqual(1);
    const toggle = settingsRow(page, "显示行号").getByRole("switch");
    await toggle.scrollIntoViewIfNeeded();
    await expect(toggle.locator("canvas")).toHaveAttribute(
      "data-glass-ready",
      "",
    );
    const initial = await toggle.isChecked();
    await toggle.click();
    expect(await toggle.isChecked()).toBe(!initial);
    await toggle.focus();
    await page.keyboard.press("Space");
    expect(await toggle.isChecked()).toBe(initial);
    await expect
      .poll(async () => (await page.evaluate(readStats))?.gatherContexts)
      .toBe(1);
    const after = await page.evaluate(readStats);
    expect(after?.contexts).toBe(2);
    expect(after?.backdropReads).toBe(before?.backdropReads);
    expect(after?.earlyLinkChecks).toBe(0);
    expect(after?.themeReads).toBe(before?.themeReads);
    expect(after?.framebufferChecks).toBe(before?.framebufferChecks);
    await expect.poll(appearance).toMatchObject({
      lightThemeId: "liquid-glass",
      darkThemeId: "liquid-glass",
    });
    expect(await codePreviewWorkers(page)).toBe(0);
    await page.reload();
    await expect(root).toHaveAttribute("data-kf-pack", "liquid-glass");
    await openSettingsSection(page, "外观");
    await expect(trigger).toHaveText("液态玻璃");
    await expect(trigger).toHaveAttribute("data-glass-ready", "");
    await choose(page, "主题选择", "ZCode 经典");
    await expect(root).toHaveAttribute("data-kf-pack", "zcode-classic");
    await expect(
      page.locator("[data-glass-host], canvas[data-glass-ready]"),
    ).toHaveCount(0);
    await expect
      .poll(appearance)
      .toMatchObject({ darkThemeId: "zcode-classic" });
    const cached = await page.evaluate(readStats);
    await choose(page, "主题选择", "液态玻璃");
    await expect(trigger).toHaveAttribute("data-glass-ready", "");
    await toggle.scrollIntoViewIfNeeded();
    await expect(toggle.locator("canvas")).toHaveAttribute(
      "data-glass-ready",
      "",
    );
    const reactivated = await page.evaluate(readStats);
    expect(reactivated?.gatherContexts).toBeLessThanOrEqual(1);
    expect(reactivated?.contexts).toBe(cached?.contexts);
    await choose(page, "主题选择", "ZCode 经典");
    await expect(page.locator("[data-glass-ready]")).toHaveCount(0);
    await expect.poll(appearance).toMatchObject({
      lightThemeId: "zcode-classic",
      darkThemeId: "zcode-classic",
    });
    expect(errors).toEqual([]);
  } finally {
    await restore(page, saved);
  }
});

test("工作台模式保留文字轨道，拖动透镜切换模式，项目标签使用同一动效", async ({
  page,
}) => {
  const saved = await settings();
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  try {
    await openWorkbench(page, "/workbench?mode=code");
    await openSettingsSection(page, "外观");
    await choose(page, "主题选择", "液态玻璃");
    const trigger = page.getByRole("combobox", { name: "主题选择" });
    await expect(trigger).toHaveAttribute("data-glass-ready", "");
    await trigger.click();
    const list = page.locator("[data-glass-popup]").filter({
      has: page.getByRole("option", { name: "ZCode 经典" }),
    });
    await expect(list).toBeVisible();
    await expect(list.locator("canvas").first()).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(trigger).toBeFocused();
    await page.getByTestId("settings-back-button").click();
    const modes = page.getByRole("radiogroup", { name: "模式切换" });
    const code = modes.getByRole("radio", { name: "Code" });
    const design = modes.getByRole("radio", { name: "Design" });
    // 上次打开的项目可能在 Design，拖动前明确选中起点。
    await code.click();
    await expect(code).toBeChecked();
    await expect(modes).toHaveAttribute("data-glass-ready", "");
    await expect(modes).toHaveCSS("height", "40px");
    await expect(modes.locator("svg")).toHaveCount(0);
    await expect(modes.locator(":scope > canvas")).toHaveCount(2);
    await expect(code).toHaveCSS("font-size", "13px");
    const start = await code.boundingBox();
    const end = await design.boundingBox();
    if (!start || !end) throw new Error("模式栏未显示");
    expect(Math.abs(start.width - end.width)).toBeLessThanOrEqual(1);
    await page.mouse.move(
      start.x + start.width / 2,
      start.y + start.height / 2,
    );
    await page.mouse.down();
    await expect(modes).toHaveAttribute("data-glass-moving", "");
    await expect(code.locator("[data-glass-highlight]")).toHaveCSS(
      "opacity",
      "0",
    );
    await page.mouse.move(end.x + end.width / 2, end.y + end.height / 2, {
      steps: 8,
    });
    await expect(code).toBeChecked();
    await page.mouse.up();
    await expect(
      page.getByRole("region", { name: "画布工作区" }),
    ).toBeVisible();
    const expand = page.getByRole("button", { name: "展开侧栏", exact: true });
    if (!(await expand.isVisible()))
      await page.getByRole("button", { name: "收起侧栏", exact: true }).click();
    await expect(design).toBeChecked();
    await expect(design.locator("svg")).toHaveCount(1);
    await expect(modes.locator(":scope > canvas")).toHaveCount(2);
    await expect(modes).toHaveCSS("flex-direction", "column");
    await expand.click();
    await expect(design).toBeChecked();
    await expect(modes).not.toHaveAttribute("data-glass-moving", "");
    await expect(design.locator("[data-glass-highlight]")).toHaveCSS(
      "opacity",
      "1",
    );
    await code.click();
    await expect(code).toBeChecked();
    await expect(
      page
        .getByTestId("plugin-store-sidebar-open")
        .locator("xpath=ancestor::*[@role='toolbar']"),
    ).toHaveCount(0);
    await expect(
      page.getByRole("tab", { name: "项目", exact: true }),
    ).toBeVisible();
    const groups = page
      .getByRole("tablist")
      .filter({ has: page.getByRole("tab", { name: "分组", exact: true }) });
    await expect(groups).toHaveCSS("overflow", "visible");
    await expect(groups).toHaveCSS("height", "28px");
    await expect(groups.locator(":scope > canvas")).toHaveCount(2);
    await page.getByRole("tab", { name: "分组", exact: true }).click();
    await expect(
      page
        .getByRole("tab", { name: "分组", exact: true })
        .locator("[data-glass-highlight]"),
    ).toBeAttached();
    await page.getByRole("tab", { name: "项目", exact: true }).click();
    expect(errors).toEqual([]);
  } finally {
    await restore(page, saved);
  }
});

async function createProject(page: Page, name: string): Promise<E2eProject> {
  await expandSidebar(page);
  await page.getByTestId("project-add").click();
  await expect(page.getByTestId("sidebar-project-open-folder")).toBeVisible();
  await page.getByTestId("sidebar-project-create-empty").click();
  const create = page.getByRole("dialog");
  await create.locator("input").first().fill(name);
  const created = page.waitForResponse(
    (r) => r.request().method() === "POST" && r.url().endsWith("/api/projects"),
  );
  await create.getByRole("button", { name: "创建", exact: true }).click();
  const response = await created;
  expect(response.ok()).toBe(true);
  return (await response.json()).project;
}

test("侧栏添加项目保持常显，经典与玻璃菜单都能用键盘打开和关闭", async ({
  page,
}) => {
  const saved = await settings();
  try {
    await openWorkbench(page, "/workbench?mode=code");
    await expandSidebar(page);
    const add = page.getByTestId("project-add");
    const menu = page.getByRole("menu");
    for (const name of ["ZCode 经典", "液态玻璃"]) {
      await openSettingsSection(page, "外观");
      await choose(page, "主题选择", name);
      await page.getByTestId("settings-back-button").click();
      await page.mouse.move(900, 500);
      await expect(add).toBeVisible();
      await expect(add.locator("..")).toHaveCSS("opacity", "1");
      if (name === "液态玻璃") {
        await expect(add).toHaveAttribute("data-glass-ready", "");
      }
      await add.press("Enter");
      await expect(menu.getByRole("menuitem")).toHaveCount(2);
      await expect(
        menu.getByTestId("sidebar-project-open-folder"),
      ).toBeVisible();
      await expect(
        menu.getByTestId("sidebar-project-create-empty"),
      ).toBeVisible();
      if (name === "液态玻璃") {
        await expect(menu).toHaveAttribute("data-glass-popup", "");
        await expect(menu.locator(":scope > canvas")).toBeVisible();
      } else {
        await expect(menu.locator("canvas")).toHaveCount(0);
      }
      await page.keyboard.press("Escape");
      await expect(menu).toBeHidden();
      await expect(add).toBeFocused();
      await add.press("Enter");
      await menu.getByTestId("sidebar-project-create-empty").click();
      const dialog = page.getByRole("dialog", { name: "新建项目" });
      const input = dialog.getByRole("textbox", { name: "名称" });
      await expect(input).toBeFocused();
      if (name === "液态玻璃") {
        await expect(dialog).toHaveAttribute("data-glass-ready", "");
        await expect(input.locator("..")).toHaveAttribute(
          "data-glass-ready",
          "",
        );
      } else {
        await expect(dialog.locator("canvas")).toHaveCount(0);
      }
      const create = dialog.getByRole("button", { name: "创建", exact: true });
      await expect(create).toBeDisabled();
      await input.fill("项目名称");
      await expect(create).toBeEnabled();
      await page.keyboard.press("Escape");
      await expect(dialog).toBeHidden();
    }
  } finally {
    await restore(page, saved);
  }
});

test("玻璃菜单可更改排序，查看对话分支并下载当前会话", async ({ page }) => {
  const saved = await settings();
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  try {
    await openWorkbench(page, "/workbench?mode=code");
    const code = page.getByRole("radio", { name: "Code", exact: true });
    await code.click();
    await expect(code).toBeChecked();
    const name = `玻璃菜单-${randomUUID().slice(0, 8)}`;
    const project = await createProject(page, name);
    const session = await createConversation(project, "整理项目文件");
    await expect(
      page
        .getByTestId("workspace-list")
        .getByText(name, { exact: true })
        .first(),
    ).toBeVisible();
    await enableGlass(page);
    const filter = page.getByRole("button", { name: "筛选和排序" });
    await expect(filter).toHaveAttribute("data-glass-ready", "");
    for (const name of ["创建时间", "更新时间"]) {
      await filter.click();
      const menu = page.getByRole("menu");
      await expect(menu).toHaveAttribute("data-glass-popup", "");
      await menu.getByRole("menuitemradio", { name }).click();
      await expect(filter).toHaveAttribute("aria-expanded", "false");
      await expect(menu).toBeHidden();
      await filter.press("Enter");
      await expect(filter).toHaveAttribute("aria-expanded", "true");
      await expect(menu.getByRole("menuitemradio", { name })).toBeChecked();
      await expect(menu.locator(":focus")).toHaveCount(1);
      await page.keyboard.press("Escape");
      await expect(menu).toBeHidden();
      await expect(filter).toBeFocused();
    }
    await page.reload();
    const task = page.getByTestId(`task-item-${session.sessionId}`);
    await expect(task).toBeVisible();
    await task.click();
    const branch = page.getByRole("button", { name: "对话分支", exact: true });
    await expect(branch).toHaveAttribute("data-glass-ready", "");
    await expect(branch).toHaveCSS("height", "32px");
    await branch.click();
    const panel = page
      .locator("[data-glass-popup]")
      .filter({ has: page.getByRole("button", { name: "刷新分支" }) });
    await expect(panel).toBeVisible();
    await expect(panel.locator("[data-glass-list]")).toHaveCSS("opacity", "1");
    await expect(branch).toHaveAttribute("aria-expanded", "true");
    expect(
      Math.abs(
        (await panel.boundingBox())!.y - (await branch.boundingBox())!.y,
      ),
    ).toBeLessThan(2);
    await panel.getByRole("button", { name: "刷新分支" }).click();
    await page.keyboard.press("Escape");
    await expect(branch).toBeFocused();
    const download = page.getByRole("button", { name: "导出会话" });
    await expect(download).toHaveCSS("width", "32px");
    await download.click();
    const actions = page.locator("[data-glass-popup]").filter({
      has: page.getByText("导出当前会话", { exact: true }),
    });
    await expect(actions).toHaveAttribute("data-glass-popup", "");
    await expect(download).toHaveAttribute("data-glass-morphing", "");
    await page.context().setOffline(true);
    try {
      await actions.getByRole("button", { name: /导出 JSON/ }).click();
      await expect(actions.getByRole("alert")).toHaveText(
        "请检查连接后重新导出",
      );
    } finally {
      await page.context().setOffline(false);
    }
    for (const [label, suffix] of [
      ["导出 JSON", "json"],
      ["导出 Markdown", "md"],
    ] as const) {
      if (suffix === "md") await download.click();
      const ready = page.waitForEvent("download");
      await actions.getByRole("button", { name: label }).click();
      const file = await ready;
      expect(file.suggestedFilename()).toBe(
        `session-${session.sessionId}.${suffix}`,
      );
      const body = await readFile(await file.path(), "utf8");
      expect(body).toContain("整理项目文件");
      if (suffix === "json")
        expect(JSON.parse(body).projectId).toBe(project.id);
      await expect(actions).toBeHidden();
    }
    expect(errors).toEqual([]);
  } finally {
    await restore(page, saved);
  }
});

async function enableGlass(page: Page) {
  await openSettingsSection(page, "外观");
  await choose(page, "主题选择", "液态玻璃");
  await expect(
    page.getByRole("combobox", { name: "主题选择" }),
  ).toHaveAttribute("data-glass-ready", "");
  await page.getByTestId("settings-back-button").click();
}

test("本地用户菜单可用键盘进入语言和主题子菜单，并能打开使用统计", async ({
  page,
}) => {
  const saved = await settings();
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  try {
    await openWorkbench(page);
    await enableGlass(page);
    const profile = page
      .getByTestId("code-workbench-host")
      .getByTestId("login-trigger");
    await expect(profile).toHaveAttribute("data-glass-ready", "");
    await profile.press("Enter");
    const menu = page.locator('[data-glass-popup][role="menu"]');
    for (const [label, choice] of [
      ["界面语言", "中文简体"],
      ["界面主题", "深色主题"],
    ]) {
      const item = menu.getByRole("menuitem", { name: label });
      await item.press("ArrowRight");
      const radio = page.getByRole("menuitemradio", { name: choice });
      await expect(radio).toBeVisible();
      await expect(
        page.locator('[role="menu"][data-nested]').filter({ has: radio }),
      ).toHaveAttribute("data-glass-ready", "");
      await page.keyboard.press("ArrowLeft");
      await expect(item).toBeFocused();
    }
    await menu.getByRole("menuitem", { name: "使用统计" }).click();
    await expect(page.getByTestId("settings-back-button")).toBeVisible();
    expect(errors).toEqual([]);
  } finally {
    await restore(page, saved);
  }
});

test("排序菜单刚挂载就关闭时不残留动画，随后可再次打开", async ({ page }) => {
  const saved = await settings();
  try {
    await openWorkbench(page);
    await enableGlass(page);
    const filter = page.getByRole("button", { name: "筛选和排序" });
    await expect(filter).toHaveAttribute("data-glass-ready", "");
    // 在浏览器绘制第一帧前再次激活同一按钮。
    await filter.evaluate((button: HTMLButtonElement) => {
      return new Promise<void>((resolve) => {
        const observer = new MutationObserver(() => {
          if (
            !document.querySelector(
              '[data-glass-popup][role="menu"][data-open]',
            )
          )
            return;
          observer.disconnect();
          button.click();
          resolve();
        });
        observer.observe(document.body, {
          childList: true,
          subtree: true,
          attributes: true,
        });
        button.click();
      });
    });
    await expect(filter).toHaveAttribute("aria-expanded", "false");
    await expect(page.locator('[data-glass-popup][role="menu"]')).toHaveCount(
      0,
    );
    await filter.press("Enter");
    await expect(page.getByRole("menuitemradio").first()).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(filter).toBeFocused();
    await expect(page.getByRole("menu")).toBeHidden();
  } finally {
    await restore(page, saved);
  }
});

test("画布删除在玻璃菜单内再次确认，取消或失败时保留画布", async ({ page }) => {
  const saved = await settings();
  const deleted: string[] = [];
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("request", (request) => {
    if (
      request.method() === "DELETE" &&
      request.url().includes("/api/canvases/")
    ) {
      deleted.push(new URL(request.url()).pathname);
    }
  });
  try {
    await openWorkbench(page, "/workbench?mode=code");
    await enableGlass(page);
    await page.getByRole("radio", { name: "Design", exact: true }).click();
    await expect(
      page.getByRole("region", { name: "画布工作区" }),
    ).toBeVisible();
    const project = await createProject(
      page,
      `玻璃画布-${randomUUID().slice(0, 8)}`,
    );
    const list = async (): Promise<string[]> => {
      const response = await serverApi(
        "GET",
        `/api/projects/${project.id}/canvases`,
      );
      expect(response.ok).toBe(true);
      return (await response.json()).canvases.map((c: { id: string }) => c.id);
    };
    await expect.poll(list).toHaveLength(1);
    const [id] = await list();
    if (!id) throw new Error("没有创建画布");
    const menu = page
      .locator('[data-testid="inline-canvas-document"]:not([inert])')
      .getByRole("button", { name: "菜单", exact: true });
    const panel = page.getByRole("menu").filter({ hasText: "新建画布" });
    const confirm = panel.getByRole("menuitem", {
      name: "确认删除?",
      exact: true,
    });
    const openDelete = async (target: string) => {
      await expect(menu).toHaveAttribute("data-canvas-id", target);
      await menu.click();
      await expect(panel).toHaveAttribute("data-glass-popup", "");
      await expect(panel.locator("[data-glass-list]")).toHaveCSS(
        "opacity",
        "1",
      );
      await panel.getByRole("menuitem", { name: "删除画布" }).click();
      await expect(confirm).toBeVisible();
      await expect(page.getByRole("alertdialog")).toHaveCount(0);
    };
    await openDelete(id);
    await page.keyboard.press("Escape");
    await expect(panel).toBeHidden();
    await openDelete(id);
    await page.mouse.click(5, 5);
    await expect(panel).toBeHidden();
    expect(deleted).toEqual([]);
    expect(await list()).toEqual([id]);
    await menu.click();
    await page.getByRole("menuitem", { name: "新建画布" }).click();
    await expect.poll(list).toHaveLength(2);
    const second = (await list()).find((canvas) => canvas !== id);
    if (!second) throw new Error("没有创建第二张画布");
    await openDelete(second);
    await page.context().setOffline(true);
    try {
      await confirm.click();
      await expect(panel).toBeHidden();
      await expect(
        page
          .getByRole("alert")
          .filter({ hasText: /网络|请求|连接|失败|fetch|load/i })
          .first(),
      ).toBeVisible();
      expect(await list()).toEqual(expect.arrayContaining([id, second]));
    } finally {
      await page.context().setOffline(false);
    }
    expect(deleted).toEqual([`/api/canvases/${second}`]);
    deleted.length = 0;
    await openDelete(second);
    await confirm.press("Enter");
    await expect(panel).toBeHidden();
    await expect.poll(list).toEqual([id]);
    expect(deleted).toEqual([`/api/canvases/${second}`]);
    deleted.length = 0;
    await openDelete(id);
    await confirm.click();
    await expect(panel).toBeHidden();
    await expect.poll(list).not.toContain(id);
    await expect(page.getByText("还没有画布", { exact: true })).toBeVisible();
    expect(deleted).toEqual([`/api/canvases/${id}`]);
    expect(errors).toEqual([]);
    const host = await expandSidebar(page);
    await host.getByRole("radio", { name: "Code", exact: true }).click();
  } finally {
    await restore(page, saved);
  }
});

test("模型和工作方式使用从按钮长出的菜单，关闭后回到输入框", async ({
  page,
}) => {
  const saved = await settings();
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  try {
    await openWorkbench(page, "/workbench?mode=code");
    await createProject(page, `模式菜单-${randomUUID().slice(0, 8)}`);
    await enableGlass(page);
    const input = page.getByTestId("v4-composer-input");
    for (const id of [
      "chat-mode-select-trigger",
      "chat-model-select-trigger",
    ]) {
      const button = page.getByTestId(id);
      await expect(button).toHaveAttribute("data-glass-ready", "");
      await expect(button.locator("canvas")).toHaveCount(1);
      await button.click();
      const popup = page.locator('[role="menu"][data-glass-popup]');
      await expect(popup.locator("[data-glass-list]")).toHaveCSS(
        "opacity",
        "1",
      );
      await expect(popup).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
      await expect(popup).toHaveCSS("box-shadow", "none");
      await expect(popup).toHaveCSS("backdrop-filter", "none");
      await expect(button).toHaveAttribute("data-glass-morphing", "");
      if (id === "chat-mode-select-trigger") {
        await expect(
          popup.getByText("执行方式", { exact: true }),
        ).toBeVisible();
        await expect(
          popup.getByRole("menuitemradio", { checked: true }).first(),
        ).toBeVisible();
        const clipped = await popup
          .locator('[role="menuitemradio"] .truncate')
          .evaluateAll((labels) =>
            labels
              .filter((label) => label.scrollWidth > label.clientWidth + 1)
              .map((label) => label.textContent),
          );
        expect(clipped).toEqual([]);
      } else {
        await expect(
          popup.getByText("管理模型", { exact: true }),
        ).toBeVisible();
      }
      await page.keyboard.press("Escape");
      await expect(popup).toHaveCount(0);
      await expect(input).toBeFocused();
    }
    expect(errors).toEqual([]);
  } finally {
    await restore(page, saved);
  }
});

test("插件、MCP 和技能的添加菜单从按钮拉伸，依次显示各项并支持键盘关闭", async ({
  page,
}) => {
  const saved = await settings();
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  try {
    await openWorkbench(page, "/workbench?mode=code");
    await enableGlass(page);
    await openSettingsSection(page, "插件·MCP·技能");
    for (const [name, id, trigger] of [
      [/^插件/, "plugin", "plugin-settings-add"],
      [/^MCP/, "mcp", "mcp-add-trigger"],
      [/^技能/, "skill", "skill-add-trigger"],
    ] as const) {
      await page.getByRole("tab", { name }).click();
      const button = page.getByTestId(trigger);
      const panel = page.getByTestId(`${id}-add-menu`);
      await expect(button).toHaveAttribute("data-glass-ready", "");
      await expect(button.locator("canvas")).toHaveCount(1);
      await button.click();
      await expect(panel).toHaveAttribute("data-glass-popup", "");
      await expect(panel.getByRole("menuitem").last()).toHaveCSS(
        "opacity",
        "1",
      );
      await page.keyboard.press("ArrowDown");
      await page.keyboard.press("Escape");
      await expect(panel).toHaveCount(0);
      await expect(button).toBeFocused();
      await button.press("Enter");
      await expect(panel).toHaveAttribute("data-glass-popup", "");
      const items = panel.getByRole("menuitem");
      await expect(items.last()).toHaveCSS("opacity", "1");
      expect(
        await items.evaluateAll((rows) =>
          rows.map((r) =>
            Number(getComputedStyle(r).getPropertyValue("--glass-i")),
          ),
        ),
      ).toEqual(Array.from({ length: await items.count() }, (_, i) => i));
      await page.keyboard.press("ArrowDown");
      await expect(
        panel.locator('[role="menuitem"][data-highlighted]').first(),
      ).toBeVisible();
      await page.keyboard.press("Escape");
      await expect(panel).toHaveCount(0);
      await expect(button).toBeFocused();
    }
    expect(errors).toEqual([]);
  } finally {
    await restore(page, saved);
  }
});

test("输入区独立折射，引用候选与媒体模型面板只使用各自的一层玻璃", async ({
  page,
}) => {
  const saved = await settings();
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  try {
    await openWorkbench(page, "/workbench?mode=code");
    await createProject(page, `引用菜单-${randomUUID().slice(0, 8)}`);
    await enableGlass(page);
    const input = page.getByTestId("v4-composer-input");
    const outer = page
      .locator(".chat-composer-input-surface")
      .filter({ has: input });
    await expect(outer.locator(":scope > canvas")).toHaveCount(0);
    const editor = outer
      .locator("form > [data-glass-host]")
      .filter({ has: input });
    await expect(editor).toHaveAttribute("data-glass-ready", "");
    await expect(editor.locator(":scope > canvas")).toHaveCount(1);
    await input.click();
    await page.keyboard.insertText("@");
    const mentions = page.getByTestId("prompt-suggestion-panel");
    await expect(mentions).toBeVisible();
    const panel = mentions.locator(
      "xpath=ancestor-or-self::*[@data-glass-host][1]",
    );
    await expect(panel).toHaveAttribute("data-glass-ready", "");
    await expect(panel.locator("[data-glass-host]")).toHaveCount(0);
    await page.keyboard.press("Escape");
    await expect(mentions).toBeHidden();
    await expect(input).toContainText("@");
    await page.getByRole("radio", { name: "Design", exact: true }).click();
    const media = page.getByRole("button", { name: "媒体模型", exact: true });
    await media.click();
    const choices = page
      .locator("[data-glass-host]")
      .filter({ has: page.getByText("图像模型", { exact: true }) });
    await expect(choices).toHaveAttribute("data-glass-ready", "");
    await expect(choices.locator("[data-glass-host]")).toHaveCount(0);
    await choices.getByRole("button", { name: "视频", exact: true }).click();
    await expect(page.getByText("视频模型", { exact: true })).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByText("视频模型", { exact: true })).toBeHidden();
    expect(errors).toEqual([]);
  } finally {
    await restore(page, saved);
  }
});

test("常规设置的玻璃输入框保持内层透明，焦点只显示在外框", async ({ page }) => {
  const saved = await settings();
  try {
    await openWorkbench(page);
    await openSettingsSection(page, "外观");
    await choose(page, "主题选择", "液态玻璃");
    const nav = page.getByRole("navigation", { name: "主要项" });
    const proxy = page.getByPlaceholder(/127\.0\.0\.1:7890/);
    await expect(
      page.getByRole("combobox", { name: "界面主题" }),
    ).toHaveAttribute("data-glass-ready", "");
    for (const scheme of ["浅色", "深色"]) {
      await choose(page, "界面主题", scheme);
      await nav.getByRole("button", { name: "常规", exact: true }).click();
      for (const field of [
        proxy,
        page.getByPlaceholder(/MesloLGS NF/),
        page.getByPlaceholder(/localhost,127/),
        page.getByPlaceholder(/root-ca\.pem/),
      ]) {
        await field.scrollIntoViewIfNeeded();
        const frame = field.locator("..");
        await expect(frame).toHaveAttribute("data-glass-ready", "");
        await expect(field).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
        await expect(field).toHaveCSS("box-shadow", "none");
      }
      await proxy.fill("http://localhost:7890");
      await expect(proxy).toBeFocused();
      await expect(proxy).toHaveValue("http://localhost:7890");
      await expect(proxy).toHaveCSS("outline-style", "none");
      await expect(proxy.locator("..")).toHaveCSS("outline-style", "solid");
      await nav.getByRole("button", { name: "外观", exact: true }).click();
    }
    await choose(page, "主题选择", "ZCode 经典");
    await nav.getByRole("button", { name: "常规", exact: true }).click();
    await expect(proxy).toBeVisible();
    await expect(proxy.locator("..")).not.toHaveAttribute("data-glass-host");
    await expect(proxy).not.toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
  } finally {
    await restore(page, saved);
  }
});

test("常规设置的语言列表从玻璃按钮展开，关闭可继续操作选择框", async ({
  page,
}) => {
  const saved = await settings();
  try {
    await openWorkbench(page);
    await enableGlass(page);
    await openSettingsSection(page, "常规");
    const trigger = page.getByTestId("settings-locale-select-trigger");
    await expect(trigger).toHaveAttribute("data-glass-ready", "");
    await expect(trigger).toHaveAttribute("data-glass-anchor", "");
    const current = await trigger.innerText();
    for (const key of ["Space", "ArrowDown"]) {
      await trigger.focus();
      await page.keyboard.press(key);
      const list = page.getByRole("listbox");
      const popup = page.locator("[data-glass-popup]").filter({ has: list });
      await expect(popup.locator(":scope > canvas")).toBeVisible();
      await expect(list.getByRole("option").first()).toBeVisible();
      await expect(list.getByRole("option").last()).toHaveCSS("opacity", "1");
      await page.keyboard.press("End");
      await expect(list.getByRole("option").last()).toBeFocused();
      await page.keyboard.press("Escape");
      await expect(list).toBeHidden();
      await expect(trigger).toHaveText(current);
      await expect(trigger).toBeFocused();
    }
  } finally {
    await restore(page, saved);
  }
});

test("命令中心的玻璃搜索可查操作、会话正文和项目文件，并能重用历史", async ({
  page,
}) => {
  const saved = await settings();
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  try {
    await openWorkbench(page, "/workbench?mode=code");
    const key = randomUUID().slice(0, 8);
    const project = await createProject(page, `搜索-${key}`);
    const text = `项目纪要${key}`;
    const session = await createConversation(project, text);
    const fileName = `设计说明-${key}.ts`;
    await writeFile(
      join(project.workDir, fileName),
      'const title = "玻璃主题的项目文件";',
      { flag: "wx" },
    );
    await enableGlass(page);
    const projectLists = new Set<string>();
    page.on("request", (request) => {
      if (new URL(request.url()).pathname !== "/api/code-ui/rpc") return;
      const { service, method, args } = request.postDataJSON();
      if (
        service === "zcode-task" &&
        args[0]?.projectId === project.id &&
        [
          "listTasks",
          "listArchivedTasks",
          "listPinnedTasks",
          "listDeletedTaskIds",
        ].includes(method)
      ) {
        projectLists.add(method);
      }
    });
    await page.reload();
    const host = await expandSidebar(page);
    await host.getByTestId(`task-item-${session.sessionId}`).click();
    expect([...projectLists]).toEqual(["listTasks"]);
    const trigger = host.getByRole("button", { name: /^搜索\s/ });
    const dialog = page.getByRole("dialog");
    const field = dialog.getByPlaceholder("搜索操作、任务或文件");
    const search = async () => {
      await trigger.click();
      await expect(field).toBeFocused();
      await expect(dialog.locator("[data-glass-drop]")).toHaveCount(3);
      await expect(
        dialog
          .locator("[data-glass-host]")
          .filter({ has: page.getByPlaceholder("搜索操作、任务或文件") }),
      ).toHaveAttribute("data-glass-ready", "");
    };
    await search();
    const drops = dialog.locator("[data-glass-drop]");
    const spread = () =>
      drops.evaluateAll((buttons) =>
        buttons.every(
          (button) =>
            Number(
              getComputedStyle(button).getPropertyValue("--glass-drop-out"),
            ) > 0.99,
        ),
      );
    await expect.poll(spread).toBe(true);
    await dialog.getByRole("button", { name: "操作", exact: true }).click();
    await expect(
      dialog.getByRole("button", { name: "操作", pressed: true }),
    ).toBeVisible();
    await expect.poll(spread).toBe(false);
    await expect
      .poll(() =>
        dialog
          .locator("[data-glass-host]")
          .evaluate((node) => node.clientHeight),
      )
      .toBeGreaterThan(48);
    await field.press("Backspace");
    await expect(
      dialog.getByRole("button", { name: "操作", pressed: true }),
    ).toHaveCount(0);
    await field.fill(`>${key}`);
    await expect(dialog.getByText("暂无相关结果")).toBeVisible();
    await field.press("Escape");
    await expect(field).toHaveValue("");
    await field.fill(`#${text}`);
    await expect(
      dialog.getByRole("option").filter({ hasText: text }),
    ).toBeVisible();
    await field.press("Enter");
    await expect(dialog).toBeHidden();
    await expect(host.getByText(text, { exact: true }).first()).toBeVisible();
    await search();
    await dialog.getByRole("button", { name: new RegExp(text) }).click();
    await expect(field).toBeFocused();
    await expect(
      dialog.getByRole("option").filter({ hasText: text }),
    ).toBeVisible();
    await field.fill(`@设计说明 ${key}`);
    const item = dialog.getByRole("option").filter({ hasText: fileName });
    await expect(item).toBeVisible();
    expect(await codePreviewWorkers(page)).toBe(0);
    await item.click();
    await expect(dialog).toBeHidden();
    await expect(
      host.getByText(fileName, { exact: true }).first(),
    ).toBeVisible();
    await expect.poll(() => codePreviewWorkers(page)).toBeGreaterThan(0);
    const keyword = host
      .locator("[data-line] span")
      .filter({ hasText: /^const$/ })
      .first();
    await expect(keyword).toBeVisible();
    await expect(keyword).toHaveAttribute("style", /--diffs-token-dark:/);
    await host
      .getByRole("button", { name: `关闭 ${fileName}`, exact: true })
      .click();
    await expect.poll(() => codePreviewWorkers(page)).toBe(0);
    await search();
    await dialog.getByRole("button", { name: "清除搜索历史" }).click();
    await expect(dialog.getByText("搜索历史", { exact: true })).toHaveCount(0);
    await field.fill(">设置");
    await dialog
      .getByRole("option")
      .filter({ has: page.getByText("设置", { exact: true }) })
      .first()
      .click();
    await expect(page.getByTestId("settings-back-button")).toBeVisible();
    await page.getByTestId("settings-back-button").click();
    await search();
    await field.press("Escape");
    await expect(dialog).toBeHidden();
    expect(errors).toEqual([]);
  } finally {
    await restore(page, saved);
  }
});

async function openGlassCanvas(page: Page) {
  await openWorkbench(page, "/workbench?mode=code");
  await enableGlass(page);
  await page.getByRole("radio", { name: "Design", exact: true }).click();
  await expect(page.getByRole("region", { name: "画布工作区" })).toBeVisible();
  await createProject(page, `创作-${randomUUID().slice(0, 8)}`);
  const doc = page.locator(
    '[data-testid="inline-canvas-document"]:not([inert])',
  );
  await expect(doc.getByTestId("kenfut-canvas-host")).toBeVisible();
  return doc;
}

test("画布顶栏按原尺寸分组，窄屏换行后工具和列表仍可操作", async ({ page }) => {
  const saved = await settings();
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.stack ?? error.message));
  try {
    await page.setViewportSize({ width: 1960, height: 1000 });
    const doc = await openGlassCanvas(page);
    const header = doc.getByTestId("canvas-top-bar");
    const center = header.getByTestId("canvas-top-bar-center");
    const views = center.getByRole("radiogroup", { name: "工作区视图切换" });
    const tools = center.getByRole("toolbar", { name: "画布工具面板" });
    const inspector = header
      .getByTestId("canvas-top-bar-trailing")
      .getByRole("toolbar");
    for (const group of [views, tools, inspector]) {
      await expect(group).toHaveCSS("height", "36px");
      await expect(group).toHaveAttribute("data-glass-ready", "");
    }
    await expect(views.locator("canvas")).toHaveCount(2);
    await expect(tools.locator("canvas")).toHaveCount(1);
    await expect(center).toHaveCSS("column-gap", "8px");
    const brand = header.getByRole("button", { name: /品牌套件/ });
    await expect(brand).toHaveCSS("height", "36px");
    await brand.click();
    const menu = page.getByRole("menu").filter({ hasText: "管理品牌套件" });
    await expect(menu).toHaveAttribute("data-glass-popup", "");
    await page.keyboard.press("Escape");
    await expect(menu).toBeHidden();
    const layers = inspector.getByRole("button", { name: "图层" });
    const width = await layers.evaluate(
      (el) => el.getBoundingClientRect().width,
    );
    await layers.hover();
    await expect
      .poll(() => layers.evaluate((el) => el.getBoundingClientRect().width))
      .toBeGreaterThan(width + 6);
    await layers.click();
    await expect(layers).toHaveAttribute("aria-pressed", "true");
    await inspector.getByRole("button", { name: "收起" }).click();
    await page.setViewportSize({ width: 1210, height: 820 });
    await expect
      .poll(() => header.evaluate((el) => el.clientHeight))
      .toBeGreaterThan(36);
    const noOverlap = () =>
      header.evaluate((node) => {
        const boxes = Array.from(
          node.querySelectorAll<HTMLElement>("[data-glass-host]"),
        )
          .filter(
            (n) =>
              n.offsetWidth && !n.parentElement?.closest("[data-glass-host]"),
          )
          .map((n) => n.getBoundingClientRect());
        const bounds = node.parentElement?.getBoundingClientRect();
        if (!bounds) return false;
        return (
          boxes.length >= 6 &&
          boxes.every(
            (a, i) =>
              a.left >= bounds.left - 1 &&
              a.right <= bounds.right + 1 &&
              boxes
                .slice(i + 1)
                .every(
                  (b) =>
                    Math.min(a.right, b.right) - Math.max(a.left, b.left) < 1 ||
                    Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) < 1,
                ),
          )
        );
      });
    await page.mouse.move(5, 5);
    await expect.poll(noOverlap).toBe(true);
    for (const [button, panel] of [
      ["toggle-asset-library", "canvas-asset-library"],
      ["toggle-storyboard-studio", "canvas-storyboard-studio"],
      ["toggle-style-lock", "canvas-style-lock-panel"],
    ] as const) {
      const action = tools.getByTestId(button);
      await action.click();
      const content = doc.getByTestId(panel);
      await expect(content).toBeVisible();
      const bottom = await header.evaluate(
        (el) => el.getBoundingClientRect().bottom,
      );
      await expect
        .poll(() => content.evaluate((el) => el.getBoundingClientRect().top))
        .toBeGreaterThanOrEqual(bottom);
      await action.click();
      await expect(content).toBeHidden();
    }
    for (const [mode, panel] of [
      ["列表", "canvas-list-view"],
      ["剪辑", "canvas-timeline-editor"],
    ] as const) {
      await views.getByRole("radio", { name: mode }).click();
      const content = doc.getByTestId(panel);
      await expect(content).toBeVisible();
      const height = await header.evaluate((el) => el.clientHeight);
      expect(
        await content.evaluate((el) =>
          Number.parseFloat(getComputedStyle(el).paddingTop),
        ),
      ).toBeGreaterThan(height);
    }
    await views.getByRole("radio", { name: "画布", exact: true }).click();
    await expect(doc.getByTestId("canvas-timeline-editor")).toBeHidden();
    expect(errors).toEqual([]);
  } finally {
    await restore(page, saved);
  }
});

test("液态玻璃的四个外观选择框从按钮展开，代码配色可滚动选择并收回", async ({
  page,
}) => {
  const saved = await settings();
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  try {
    await openWorkbench(page);
    await openSettingsSection(page, "外观");
    await choose(page, "主题选择", "液态玻璃");
    await expect(
      page.getByRole("combobox", { name: "主题选择" }),
    ).toHaveAttribute("data-glass-ready", "");
    for (const label of ["界面字号", "代码字号"]) {
      const row = settingsRow(page, label);
      const size = row.getByRole("spinbutton", { name: label });
      await size.scrollIntoViewIfNeeded();
      const inputGroup = row.locator("[data-glass-host]:has(> input)");
      await expect(inputGroup).toHaveAttribute("data-glass-ready", "");
      const savedSize = await size.inputValue();
      await size.fill(savedSize === "12" ? "13" : "12");
      await size.press("Escape");
      await expect(size).toHaveValue(savedSize);
      const textRight = await size.evaluate(
        (field) =>
          field.getBoundingClientRect().right -
          Number.parseFloat(getComputedStyle(field).paddingRight),
      );
      const suffixLeft = await row
        .getByText("px", { exact: true })
        .evaluate((node) => node.getBoundingClientRect().left);
      expect(textRight).toBeLessThanOrEqual(suffixLeft);
    }
    const popup = page
      .locator("[data-glass-popup]:visible")
      .filter({ has: page.locator('[role="listbox"]') });
    const open = async (label: string) => {
      const trigger = settingsRow(page, label).getByRole("combobox");
      await trigger.scrollIntoViewIfNeeded();
      await expect(trigger).toHaveAttribute("data-glass-ready", "");
      await expect(trigger).toHaveAttribute("data-glass-anchor", "");
      await expect(trigger).toHaveAccessibleName(label);
      await trigger.click();
      await expect(popup.locator(":scope > canvas")).toBeVisible();
      await expect(popup.getByRole("option").last()).toHaveCSS("opacity", "1");
      await expect(popup).not.toHaveAttribute("data-glass-arriving", "");
      return trigger;
    };
    for (const label of [
      "界面主题",
      "主题选择",
      "浅色代码主题",
      "深色代码主题",
    ]) {
      const trigger = await open(label);
      await page.keyboard.press("Escape");
      await expect(popup).toHaveCount(0);
      await expect(trigger).toBeFocused();
    }
    for (const [label, tone] of [
      ["浅色代码主题", "Light"],
      ["深色代码主题", "Dark"],
    ] as const) {
      const trigger = await open(label);
      const list = popup.getByRole("listbox");
      await expect(list.getByRole("option")).toHaveCount(10);
      await expect(list).toHaveCSS("overflow-y", "auto");
      expect(
        await list.evaluate((el) => el.scrollHeight > el.clientHeight),
      ).toBe(true);
      const target = "Vitesse " + tone;
      await list.getByRole("option", { name: target, exact: true }).click();
      await expect(popup).toHaveAttribute("data-ending-style", "");
      await expect(popup).toHaveCount(0);
      await expect(trigger).toHaveText(target);
      await expect(trigger).toBeFocused();
      await open(label);
      await page.keyboard.press("End");
      await expect
        .poll(() => list.evaluate((el) => el.scrollTop))
        .toBeGreaterThan(0);
      await page.keyboard.press("Home");
      if (tone === "Dark") await page.keyboard.press("ArrowDown");
      await page.keyboard.press("Enter");
      await expect(trigger).toHaveText("GitHub " + tone);
      await expect(popup).toHaveCount(0);
    }
    await choose(page, "主题选择", "ZCode 经典");
    await expect(page.locator("[data-glass-anchor]")).toHaveCount(0);
    const light = settingsRow(page, "浅色代码主题").getByRole("combobox");
    await light.click();
    await expect(
      page.getByRole("option", { name: "GitHub Light", exact: true }),
    ).toBeVisible();
    await expect(popup).toHaveCount(0);
    await page.keyboard.press("Escape");
    await expect(light).toBeFocused();
    expect(errors).toEqual([]);
  } finally {
    await restore(page, saved);
  }
});

test("导入液态玻璃主题包后复用选择框动画，重新打开仍保留深浅配色", async ({
  page,
}) => {
  const saved = await settings();
  const pack = {
    schemaVersion: 1,
    id: "mint-glass",
    name: "薄荷玻璃",
    basePack: "liquid-glass",
    surface: "liquid",
    swatches: {
      light: ["#f1f8f6", "#e0efeb", "#ffffff", "#116a5d"],
      dark: ["#101b19", "#132521", "#1b322d", "#77dcca"],
    },
  };
  try {
    await openWorkbench(page);
    await openSettingsSection(page, "外观");
    await choose(page, "界面主题", "浅色");
    await page.getByRole("button", { name: "管理主题" }).click();
    await page.getByLabel("选择主题文件").setInputFiles({
      name: "mint-glass.json",
      mimeType: "application/json",
      buffer: Buffer.from(JSON.stringify(pack)),
    });
    await expect.poll(appearance).toMatchObject({
      lightThemeId: pack.id,
      darkThemeId: pack.id,
      customThemes: expect.arrayContaining([expect.objectContaining(pack)]),
    });
    await page
      .getByRole("dialog", { name: "管理主题" })
      .getByRole("button", { name: "关闭", exact: true })
      .click();
    const root = page.locator("html");
    const trigger = page.getByRole("combobox", { name: "浅色代码主题" });
    await expect(root).toHaveAttribute("data-kf-pack", pack.basePack);
    await expect(root).toHaveCSS("--kf-primary", pack.swatches.light[3]);
    await expect(trigger).toHaveAttribute("data-glass-anchor", "");
    await choose(page, "界面主题", "深色");
    await expect(root).toHaveCSS("--kf-primary", pack.swatches.dark[3]);
    await expect.poll(appearance).toMatchObject({ colorMode: "dark" });
    await page.reload();
    await openSettingsSection(page, "外观");
    await expect(root).toHaveCSS("--kf-primary", pack.swatches.dark[3]);
    await expect(
      page.getByRole("combobox", { name: "主题选择" }),
    ).toContainText(pack.name);
    const dark = page.getByRole("combobox", { name: "深色代码主题" });
    await expect(dark).toHaveAttribute("data-glass-anchor", "");
    await dark.click();
    await expect(
      page
        .locator("[data-glass-popup]:visible")
        .getByRole("option", { name: "GitHub Dark", exact: true }),
    ).toHaveCSS("opacity", "1");
    await page.keyboard.press("Escape");
    await expect(dark).toBeFocused();
  } finally {
    await restore(page, saved);
  }
});

test("青瓷主题可导入和导出，重开后玻璃输入与经典控件仍然共用一页", async ({
  page,
}) => {
  const file = await readFile(
    new URL("../../docs/视觉设计/原型/青瓷.json", import.meta.url),
  );
  const pack = JSON.parse(file.toString("utf8"));
  const saved = await settings();
  const root = page.locator("html");
  const manager = page.getByRole("button", { name: "管理主题", exact: true });
  const dialog = page.getByRole("dialog", { name: "管理主题" });
  const theme = page.getByRole("combobox", { name: "主题选择" });
  const lineNumbers = settingsRow(page, "显示行号").getByRole("switch");
  const importTheme = async (buffer: Buffer) => {
    await manager.click();
    await page.getByLabel("选择主题文件").setInputFiles({
      name: "青瓷.json",
      mimeType: "application/json",
      buffer,
    });
    await expect.poll(appearance).toMatchObject({
      lightThemeId: pack.id,
      darkThemeId: pack.id,
      customThemes: expect.arrayContaining([expect.objectContaining(pack)]),
    });
  };
  try {
    await openWorkbench(page);
    await openSettingsSection(page, "外观");
    await choose(page, "界面主题", "浅色");
    await importTheme(file);
    const download = page.waitForEvent("download");
    await dialog.getByRole("button", { name: "导出主题 青瓷" }).click();
    const exported = await readFile(await (await download).path());
    expect(JSON.parse(exported.toString("utf8"))).toMatchObject(pack);
    await dialog.getByRole("button", { name: "关闭", exact: true }).click();
    await expect(root).toHaveCSS("--kf-primary", pack.swatches.light[3]);
    const shell = page.locator(".kenfutwork-code-shell").first();
    await expect(shell).toHaveCSS("background-image", /linear-gradient/);
    const light = await shell.evaluate(
      (el) => getComputedStyle(el).backgroundImage,
    );
    await expect(theme).toHaveAttribute("data-glass-ready", "");
    await theme.press("Enter");
    await expect(page.locator("[data-glass-popup]:visible")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(theme).toBeFocused();
    await choose(page, "界面主题", "深色");
    await expect.poll(appearance).toMatchObject({ colorMode: "dark" });
    await page.reload();
    await openSettingsSection(page, "外观");
    await expect(root).toHaveCSS("--kf-primary", pack.swatches.dark[3]);
    await expect(root).toHaveCSS(
      "--glass-tint",
      pack.tokens.dark["--glass-tint"],
    );
    await expect(shell).toHaveCSS("background-image", /linear-gradient/);
    await expect(shell).not.toHaveCSS("background-image", light);
    await expect(theme).toContainText("青瓷");
    await expect(theme).toHaveAttribute("data-glass-ready", "");
    for (const control of [manager, lineNumbers]) {
      await expect(control).toBeVisible();
      await expect(control).not.toHaveAttribute("data-glass-host");
      await expect(control.locator("canvas")).toHaveCount(0);
    }
    const nav = page.getByRole("navigation", { name: "主要项" });
    await nav.getByRole("button", { name: "常规", exact: true }).click();
    const proxy = page.getByPlaceholder(/127\.0\.0\.1:7890/);
    await proxy.scrollIntoViewIfNeeded();
    await expect(proxy.locator("..")).toHaveAttribute("data-glass-ready", "");
    await expect(proxy).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
    await nav.getByRole("button", { name: "外观", exact: true }).click();
    await choose(page, "主题选择", "ZCode 经典");
    await expect(page.locator("[data-glass-host]")).toHaveCount(0);
    await importTheme(exported);
    await dialog.getByRole("button", { name: "关闭", exact: true }).click();
    await expect(theme).toHaveAttribute("data-glass-ready", "");
    await expect(manager.locator("canvas")).toHaveCount(0);
  } finally {
    await restore(page, saved);
  }
});

const selectThemeFile = new URL(
  "../../docs/视觉设计/原型/经典玻璃选择框.json",
  import.meta.url,
);

test("工作台插件登记和卸载选择框主题时同步更新当前页面和重开后的界面", async ({
  page,
}) => {
  const saved = await settings();
  const pack = {
    ...JSON.parse(await readFile(selectThemeFile, "utf8")),
    id: "plugin-select",
    name: "选择框扩展",
  };
  const register = () =>
    page.evaluate((theme) => {
      Reflect.get(window, "__KENFUTWORK_UI_THEMES__").register(theme);
    }, pack);
  const trigger = page.getByRole("combobox", { name: "主题选择" });
  const label = `${pack.name}（插件）`;
  try {
    await openWorkbench(page);
    await openSettingsSection(page, "外观");
    await register();
    await choose(page, "主题选择", label);
    await expect(trigger).toHaveAttribute("data-glass-ready", "");
    await expect.poll(appearance).toMatchObject({
      lightThemeId: pack.id,
      darkThemeId: pack.id,
      customThemes: saved.appearance.customThemes,
    });
    await page.reload();
    await openSettingsSection(page, "外观");
    await register();
    await expect(trigger).toContainText(label);
    await expect(trigger).toHaveAttribute("data-glass-ready", "");
    await expect(page.locator("html")).toHaveAttribute(
      "data-kf-surface",
      "solid",
    );
    await trigger.press("Enter");
    await expect(page.getByRole("listbox")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(trigger).toBeFocused();
    await page.evaluate((id) => {
      Reflect.get(window, "__KENFUTWORK_UI_THEMES__").unregister(id);
    }, pack.id);
    await expect(trigger).not.toContainText(label);
    await expect(page.locator("[data-glass-host]")).toHaveCount(0);
  } finally {
    await restore(page, saved);
  }
});

test("只替换选择框的主题包跨设置工作台和画布生效", async ({ page }) => {
  const saved = await settings();
  const file = await readFile(selectThemeFile);
  const pack = JSON.parse(file.toString("utf8"));
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  try {
    await page.setViewportSize({ width: 1440, height: 900 });
    await openWorkbench(page, "/workbench?mode=code");
    const workbench = await expandSidebar(page);
    await expect(workbench.getByTestId("project-add")).toBeVisible();
    const code = workbench.getByRole("radio", { name: "Code", exact: true });
    await code.click();
    await expect(code).toBeChecked();
    const project = await createProject(
      page,
      `选择框-${randomUUID().slice(0, 8)}`,
    );
    const session = await createConversation(project, "检查窗口比例");
    await expect(
      workbench
        .getByTestId("workspace-list")
        .getByText(project.name, { exact: true })
        .first(),
    ).toBeVisible();
    await openSettingsSection(page, "外观");
    await choose(page, "主题选择", "ZCode 经典");
    const manager = page.getByRole("button", { name: "管理主题" });
    const lineNumbers = settingsRow(page, "显示行号").getByRole("switch");
    const unchangedStyles = () =>
      Promise.all(
        [manager, lineNumbers].map((field) =>
          field.evaluate((element) => {
            const css = getComputedStyle(element);
            return [
              css.width,
              css.height,
              css.padding,
              css.borderRadius,
              css.color,
              css.backgroundColor,
              css.fontSize,
            ];
          }),
        ),
      );
    await manager.focus();
    const classic = await unchangedStyles();
    await manager.click();
    await page.getByLabel("选择主题文件").setInputFiles({
      name: "select-only.json",
      mimeType: "application/json",
      buffer: file,
    });
    await expect.poll(appearance).toMatchObject({
      lightThemeId: pack.id,
      darkThemeId: pack.id,
      customThemes: expect.arrayContaining([
        expect.objectContaining({
          id: pack.id,
          basePack: pack.basePack,
          components: pack.components,
        }),
      ]),
    });
    await page
      .getByRole("dialog", { name: "管理主题" })
      .getByRole("button", { name: "关闭", exact: true })
      .click();

    const root = page.locator("html");
    const settingsSelect = page.getByRole("combobox", { name: "主题选择" });
    await expect(root).toHaveAttribute("data-kf-pack", "zcode-classic");
    await expect(settingsSelect).toContainText(pack.name);
    await expect(settingsSelect).toHaveAttribute("data-glass-anchor", "");
    await expect(settingsSelect).toHaveAttribute("data-glass-ready", "");

    await manager.focus();
    await expect.poll(unchangedStyles).toEqual(classic);
    await expect(manager.locator("canvas")).toHaveCount(0);
    await expect(manager).not.toHaveAttribute("data-glass-ready", "");
    await expect(lineNumbers.locator("canvas")).toHaveCount(0);
    await expect(lineNumbers).not.toHaveAttribute("data-glass-ready", "");

    await settingsSelect.focus();
    await page.keyboard.press("Enter");
    const settingsPopup = page
      .locator("[data-glass-popup]:visible")
      .filter({ has: page.getByRole("listbox") });
    await expect(settingsPopup.locator(":scope > canvas")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(settingsSelect).toBeFocused();

    await page.getByTestId("settings-back-button").click();
    await expect(workbench).toBeVisible();
    await page.reload();
    const task = workbench.getByTestId(`task-item-${session.sessionId}`);
    await expect(task).toBeVisible();
    await task.click();
    const openPane = workbench.getByTestId("side-pane-toggle");
    await expect(openPane).toBeVisible();
    await openPane.click();
    const browserTab = workbench.locator(
      '[data-side-pane-open-tab-item="browser"]',
    );
    await expect(browserTab).toBeVisible();
    await browserTab.click();
    await workbench
      .getByRole("button", { name: "自由尺寸", exact: true })
      .click();
    const workbenchSelect = workbench.getByRole("combobox", {
      name: "窗口比例",
    });
    await expect(workbenchSelect).toBeVisible();
    await expect(workbenchSelect).toHaveAttribute("data-glass-anchor", "");
    await expect(workbenchSelect).toHaveAttribute("data-glass-ready", "");
    await workbenchSelect.press("Enter");
    await expect(page.getByRole("listbox")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(workbenchSelect).toBeFocused();

    await page.getByRole("radio", { name: "Design", exact: true }).click();
    await expect(
      page.getByRole("region", { name: "画布工作区" }),
    ).toBeVisible();
    await createProject(page, `组件主题-${randomUUID().slice(0, 8)}`);
    const document = page.locator(
      '[data-testid="inline-canvas-document"]:not([inert])',
    );
    await expect(document.getByTestId("kenfut-canvas-host")).toBeVisible();
    // 仅更换选择框时保留主线画布的普通按钮、边框和尺寸。
    for (const name of ["图层", "素材"]) {
      const button = document.getByRole("button", { name, exact: true });
      await expect(button).toHaveCSS("width", "28px");
      await expect(button).toHaveCSS("height", "28px");
      await expect(button).toHaveCSS("border-top-width", "0px");
      await expect(button).toHaveCSS("font-weight", "400");
    }
    const title = document.locator("button.cursor-text[title]");
    await expect(title).toHaveCSS("border-top-width", "0px");
    await title.click();
    const canvasName = document.getByRole("textbox", { name: "画布名称" });
    await expect(canvasName).toBeFocused();
    // 主线内嵌画布使用工作台的聚焦样式，独立画布由画布主题显示焦点环。
    await expect(canvasName).toHaveCSS("box-shadow", "none");
    await expect(canvasName).toHaveCSS(
      "border-top-color",
      await document
        .getByRole("button", { name: /品牌套件/ })
        .evaluate((button) => getComputedStyle(button).borderTopColor),
    );
    await canvasName.press("Escape");
    const brand = document.getByRole("button", { name: /品牌套件/ });
    await expect(brand).toHaveCSS("height", "32px");
    const brandColor = await brand.evaluate(
      (button) => getComputedStyle(button).color,
    );
    await brand.press("Enter");
    const brandMenu = document
      .getByRole("menu")
      .filter({ hasText: "管理品牌套件" });
    await expect(brandMenu).toBeVisible();
    await expect(brandMenu).toHaveCSS("color", brandColor);
    await page.keyboard.press("Escape");
    await expect(brand).toBeFocused();
    await page.setViewportSize({ width: 1960, height: 1000 });
    await brand.click();
    await expect(brandMenu).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(brandMenu).toBeHidden();
    const canvasId = await document
      .locator("[data-canvas-id]")
      .getAttribute("data-canvas-id");
    const canvasSaved = page.waitForResponse(
      (response) =>
        response.request().method() === "PUT" &&
        new URL(response.url()).pathname === `/api/canvases/${canvasId}`,
    );
    await document
      .getByTestId("kfc-empty-quickbar")
      .getByRole("button", { name: "文本", exact: true })
      .click();
    const textNode = document.locator('[data-node-type="text"]').first();
    await expect(textNode).toHaveAttribute("data-expanded", "true");
    const canvasSelect = textNode.getByRole("combobox", { name: "文本类型" });
    await expect(canvasSelect).toHaveAttribute("data-glass-anchor", "");
    await expect(canvasSelect).toHaveAttribute("data-glass-ready", "");
    await canvasSelect.press("Enter");
    const canvasPopup = page
      .locator("[data-glass-popup]:visible")
      .filter({ has: page.getByRole("listbox") });
    await expect(canvasPopup.locator(":scope > canvas")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(canvasSelect).toBeFocused();
    expect((await canvasSaved).ok()).toBe(true);

    await page.reload();
    await expect(root).toHaveAttribute("data-kf-pack", "zcode-classic");
    await openSettingsSection(page, "外观");
    const restored = page.getByRole("combobox", { name: "主题选择" });
    await expect(restored).toContainText(pack.name);
    await expect(restored).toHaveAttribute("data-glass-anchor", "");
    await expect(restored).toHaveAttribute("data-glass-ready", "");
    expect(errors).toEqual([]);
  } finally {
    await restore(page, saved);
  }
});

test("键帽副本只换玻璃选择框，复选框、按钮和开关重开后仍保留", async ({
  page,
}) => {
  const saved = await settings();
  const manager = page.getByRole("button", { name: "管理主题", exact: true });
  const dialog = page.getByRole("dialog", { name: "管理主题" });
  const select = dialog.getByRole("combobox", { name: "选择框", exact: true });
  const theme = page.getByRole("combobox", { name: "主题选择" });
  const lineNumbers = settingsRow(page, "显示行号").getByRole("switch");
  const box = dialog.getByRole("checkbox", {
    name: "选择主题 键帽",
    exact: true,
  });
  try {
    await openWorkbench(page);
    await openSettingsSection(page, "外观");
    await choose(page, "主题选择", "键帽");
    await expect(theme).toHaveAttribute("data-keycap", "select");
    await expect(lineNumbers).toHaveAttribute("data-keycap", "switch");
    await expect(page.locator("[data-glass-host]")).toHaveCount(0);
    await manager.click();
    await box.press("Space");
    await expect(box).toBeChecked();
    await expect(box.locator("[data-slot=checkbox-indicator]")).toHaveCSS(
      "opacity",
      "1",
    );
    await box.press("Space");
    await expect(box).not.toBeChecked();
    await expect(box.locator("[data-slot=checkbox-indicator]")).toHaveCSS(
      "opacity",
      "0",
    );
    await dialog.getByRole("button", { name: "复制主题 键帽" }).click();
    await dialog
      .getByRole("button", { name: /^键帽 副本/ })
      .last()
      .click();
    await expect(select).toContainText("键帽");
    await select.press("Enter");
    await expect(page.getByRole("listbox")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(select).toBeFocused();
    await choose(page, "选择框", "液态玻璃");
    await expect(select).toHaveAttribute("data-glass-ready", "");
    await expect.poll(appearance).toMatchObject({
      customThemes: expect.arrayContaining([
        expect.objectContaining({
          components: {
            Button: "keycap",
            Select: "liquid-glass",
            Switch: "keycap",
            Checkbox: "keycap",
          },
        }),
      ]),
    });
    await page.reload();
    await openSettingsSection(page, "外观");
    await expect(theme).toContainText("键帽 副本");
    await expect(theme).toHaveAttribute("data-glass-ready", "");
    await expect(lineNumbers).toHaveAttribute("data-keycap", "switch");
    await manager.click();
    await expect(box).toHaveAttribute("data-keycap", "checkbox");
    await expect(
      dialog.getByRole("button", { name: "导入", exact: true }),
    ).toHaveAttribute("data-keycap", "button");
    await choose(page, "选择框", "键帽");
    await expect(select).toHaveAttribute("data-keycap", "select");
    await expect(page.locator("[data-glass-host]")).toHaveCount(0);
    await dialog.getByRole("button", { name: "关闭", exact: true }).click();
    await choose(page, "主题选择", "ZCode 经典");
    await expect(page.locator("[data-keycap]")).toHaveCount(0);
  } finally {
    await restore(page, saved);
  }
});

test("复制经典主题后可只改选择框，重开后仍可恢复继承", async ({ page }) => {
  const saved = await settings();
  const manager = page.getByRole("button", { name: "管理主题", exact: true });
  const dialog = page.getByRole("dialog", { name: "管理主题" });
  const select = dialog.getByRole("combobox", { name: "选择框", exact: true });
  const theme = page.getByRole("combobox", { name: "主题选择" });
  try {
    await openWorkbench(page);
    await openSettingsSection(page, "外观");
    await choose(page, "主题选择", "ZCode 经典");
    await manager.click();
    await dialog
      .getByRole("button", { name: "复制主题 ZCode 经典", exact: true })
      .click();
    await dialog
      .getByRole("button", { name: /^ZCode 经典 副本/ })
      .last()
      .click();
    await expect(select).toContainText("继承主题");
    await choose(page, "选择框", "液态玻璃");
    await expect(select).toHaveAttribute("data-glass-anchor", "");
    await expect(select).toContainText("液态玻璃");
    await expect.poll(appearance).toMatchObject({
      customThemes: expect.arrayContaining([
        expect.objectContaining({
          basePack: "zcode-classic",
          components: { Select: "liquid-glass" },
        }),
      ]),
    });
    // 在展开动画开始时连续收起列表，不能把外面的管理窗口一起关闭。
    for (let attempt = 0; attempt < 4; attempt++) {
      await select.press("Enter");
      await expect(page.getByRole("listbox")).toBeVisible();
      if (attempt === 0) await page.keyboard.press("ArrowDown");
      await page.keyboard.press("Escape");
      await expect(page.getByRole("listbox")).toBeHidden();
      await expect(select).toBeFocused();
      await expect(select).toContainText("液态玻璃");
    }
    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
    await page.reload();
    await openSettingsSection(page, "外观");
    await expect(theme).toContainText("ZCode 经典 副本");
    await expect(theme).toHaveAttribute("data-glass-ready", "");
    await expect(manager.locator("canvas")).toHaveCount(0);
    await manager.click();
    await expect(select).toContainText("液态玻璃");
    await choose(page, "选择框", "继承主题");
    await expect(select).toContainText("继承主题");
    await expect(select).not.toHaveAttribute("data-glass-anchor", "");
    await dialog.getByRole("button", { name: "关闭", exact: true }).click();
    await expect(theme).not.toHaveAttribute("data-glass-anchor", "");
    await expect(page.locator("[data-glass-host]")).toHaveCount(0);
  } finally {
    await restore(page, saved);
  }
});

test("主题管理使用玻璃卡片、徽标和可清空的输入框", async ({ page }) => {
  const saved = await settings();
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  try {
    await openWorkbench(page);
    await openSettingsSection(page, "外观");
    await choose(page, "主题选择", "液态玻璃");
    const card = page.locator('[data-slot="card"]').filter({
      has: page.getByRole("combobox", { name: "主题选择" }),
    });
    await expect(card.locator(":scope > canvas")).toHaveCount(0);
    await expect(card).toHaveCSS(
      "backdrop-filter",
      /saturate\((2|200%)\) blur\(22px\)/,
    );
    await expect(card).not.toHaveCSS("box-shadow", "none");
    await expect(card).not.toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
    await page.getByRole("button", { name: "管理主题" }).click();
    const dialog = page.getByRole("dialog", { name: "管理主题" });
    const input = dialog.getByRole("searchbox", { name: "搜索主题" });
    const badge = dialog.locator('[data-slot="badge"]');
    await expect(badge).toHaveAttribute("data-glass-ready", "");
    await expect(badge).toHaveText("当前");
    await expect(badge.locator("[data-glass-marquee]")).toHaveCount(0);
    await expect(input.locator("..")).toHaveAttribute("data-glass-ready", "");
    await input.fill("经典");
    await expect(input).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
    await expect(input).toHaveCSS("outline-style", "none");
    await expect(input.locator("..")).toHaveCSS("outline-style", "solid");
    await expect(
      dialog.getByRole("checkbox", { name: "选择主题 液态玻璃" }),
    ).toHaveCount(0);
    await expect(
      dialog.getByRole("checkbox", { name: "选择主题 ZCode 经典" }),
    ).toBeVisible();
    await dialog.getByRole("button", { name: "清空搜索" }).click();
    await expect(input).toHaveValue("");
    await expect(input).toBeFocused();
    await expect(badge).toHaveAttribute("data-glass-ready", "");
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    expect(errors).toEqual([]);
  } finally {
    await restore(page, saved);
  }
});

test("长草稿从外观设置返回时保留阅读位置", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 640 });
  await openWorkbench(page, "/workbench?mode=code");
  const workspace = await expandSidebar(page);
  const timeline = workspace
    .locator('[data-session-id="draft"]')
    .getByTestId("v4-timeline");
  const composer = timeline.getByTestId("v4-composer-input");
  await composer.click();
  await page.keyboard.insertText(
    Array(36).fill("检查草稿返回后的位置").join("\n"),
  );
  await page.evaluate(() => document.fonts.ready);
  await expect
    .poll(() => timeline.evaluate((el) => el.scrollHeight - el.clientHeight))
    .toBeGreaterThan(64);
  await timeline.evaluate((el) =>
    el.scrollTo({ top: 64, behavior: "instant" }),
  );
  await expect(timeline).toHaveJSProperty("scrollTop", 64);
  await openSettingsSection(page, "外观");
  await expect(timeline).toBeHidden();
  await page.getByTestId("settings-back-button").click();
  await expect(timeline).toBeVisible();
  await expect(timeline).toHaveJSProperty("scrollTop", 64);
  await expect(composer).toContainText("检查草稿返回后的位置");
});

test("设置覆盖时暂停工作台绘制，返回时保留原会话草稿和玻璃效果", async ({
  page,
}) => {
  const saved = await settings();
  try {
    await openWorkbench(page);
    const workspace = page.getByTestId("code-workbench-host");
    const composer = workspace
      .locator('[data-testid="v4-composer-input"]:visible')
      .first();
    await expect(composer).toBeVisible();
    const draft = "给工作台添加一张图片";
    await composer.click();
    await page.keyboard.insertText(draft);
    await expect(composer).toContainText(draft);
    await openSettingsSection(page, "外观");
    await expect(workspace).toBeAttached();
    await expect(workspace).toBeHidden();
    await choose(page, "主题选择", "ZCode 经典");
    await expect(page.locator("[data-glass-host]")).toHaveCount(0);
    // 在选择框换成玻璃的这一批 DOM 更新中，检查被遮挡的工作台是否也在更换控件。
    const order = await workspace.evaluateHandle((hidden) => {
      const result = { settingsFirst: false };
      const observer = new MutationObserver(() => {
        if (!document.querySelector('[aria-label="主题选择"][data-glass-host]'))
          return;
        result.settingsFirst = !hidden.querySelector("[data-glass-host]");
        observer.disconnect();
      });
      observer.observe(document.body, { childList: true, subtree: true });
      return result;
    });
    await choose(page, "主题选择", "液态玻璃");
    await expect(
      page.getByRole("combobox", { name: "主题选择" }),
    ).toHaveAttribute("data-glass-ready", "");
    await expect(workspace.locator("[data-glass-ready]")).toHaveCount(0);
    expect(await order.jsonValue()).toEqual({ settingsFirst: true });
    await page.getByTestId("settings-back-button").click();
    await expect(composer).toBeVisible();
    await expect(composer).toContainText(draft);
    await expect(
      composer.locator("xpath=ancestor::*[@data-glass-host][1]"),
    ).toHaveAttribute("data-glass-ready", "");
    await composer.click();
    await page.keyboard.press("ControlOrMeta+a");
    await page.keyboard.press("Backspace");
    await expect(composer).not.toContainText(draft);
  } finally {
    await restore(page, saved);
  }
});

test("深浅主题重用画布，减少动态效果和强制颜色遵循系统设置", async ({
  page,
  browserName,
}) => {
  const saved = await settings();
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.addInitScript(observeCompilation);
  try {
    await openWorkbench(page);
    await openSettingsSection(page, "外观");
    await choose(page, "主题选择", "液态玻璃");
    const trigger = page.getByRole("combobox", { name: "主题选择" });
    await expect(trigger).toHaveAttribute("data-glass-ready", "");
    const canvas = trigger.locator(":scope > canvas");
    await expect(canvas).toHaveCSS("animation-name", "none");
    // 选择框和交互控件分开初始化，两个渲染器都完成首次绘制后再统计切换次数。
    const toggle = settingsRow(page, "显示行号").getByRole("switch");
    await toggle.scrollIntoViewIfNeeded();
    await expect(toggle.locator("canvas")).toHaveAttribute(
      "data-glass-ready",
      "",
    );
    const contexts = await page.evaluate(readStats);
    expect(contexts).toMatchObject({ contexts: 2, gatherContexts: 0 });
    await choose(page, "界面主题", "深色");
    await expect(page.locator("html")).toHaveClass(/\bdark\b/);
    await expect(trigger).toHaveText("液态玻璃");
    await choose(page, "界面主题", "浅色");
    await expect(page.locator("html")).not.toHaveClass(/\bdark\b/);
    await expect(trigger).toHaveAttribute("data-glass-ready", "");
    expect(await page.evaluate(readStats)).toMatchObject({
      contexts: 2,
      gatherContexts: 0,
    });
    if (browserName === "chromium") {
      await page.emulateMedia({ forcedColors: "active" });
      await expect(
        page.locator("[data-glass-host], canvas[data-glass-control]"),
      ).toHaveCount(0);
      await expect(trigger).toBeEnabled();
      await page.emulateMedia({ forcedColors: "none" });
      await expect(trigger).toHaveAttribute("data-glass-ready", "");
    }
    await expect
      .poll(appearance)
      .toMatchObject({ colorMode: "light", lightThemeId: "liquid-glass" });
  } finally {
    await restore(page, saved);
  }
});

test("禁用 WebGL 后原开关仍然可见并可操作，选择经典后控件正常", async ({
  playwright,
  browserName,
  baseURL,
  channel,
}) => {
  test.skip(browserName !== "chromium", "使用 Chromium 的启动参数关闭 WebGL");
  const saved = await settings();
  const browser = await playwright.chromium.launch({
    channel,
    args: ["--disable-webgl"],
  });
  const page = await browser.newPage({ baseURL, locale: "zh-CN" });
  try {
    await openWorkbench(page);
    await openSettingsSection(page, "外观");
    await choose(page, "主题选择", "液态玻璃");
    const toggle = settingsRow(page, "显示行号").getByRole("switch");
    await expect(toggle.locator("canvas")).toHaveAttribute("hidden", "");
    await expect(toggle.locator("span").first()).toBeVisible();
    const previous = await toggle.isChecked();
    await toggle.click();
    expect(await toggle.isChecked()).toBe(!previous);
    await toggle.press("Space");
    expect(await toggle.isChecked()).toBe(previous);
    await expect(page.locator("[data-glass-ready]")).toHaveCount(0);
    await choose(page, "主题选择", "ZCode 经典");
    await expect(toggle.locator("canvas")).toHaveCount(0);
    await expect(toggle).toBeEnabled();
  } finally {
    await browser.close();
    await restore(page, saved);
  }
});
