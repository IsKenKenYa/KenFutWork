// @vitest-environment node
import type { ChildProcess } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import path, { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  connectCdpClient,
  findBrowserExecutable,
  launchBrowserWithDebugPort,
  waitForDevtools,
} from "../../server/src/features/browser/cdp-client.js";

const webRoot = fileURLToPath(new URL("..", import.meta.url));
const repoRoot = fileURLToPath(new URL("../../..", import.meta.url));
const zcodePkgPath = join(
  webRoot,
  "src",
  "components",
  "workbench",
  "zcode",
  "package.json",
);
const requireZcode = createRequire(zcodePkgPath);
const entryPath = fileURLToPath(
  new URL("./setup/kenfut-canvas-browser-entry.tsx", import.meta.url),
);

async function createScratchDir(): Promise<string> {
  const scratch = join(repoRoot, ".scratch");
  await mkdir(scratch, { recursive: true });
  return mkdtemp(join(scratch, "canvas-e2e-"));
}

async function waitForOwnedDebugPort(
  profileDir: string,
  child: ChildProcess,
): Promise<number> {
  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null || child.signalCode !== null) {
      throw new Error("独占 Chrome 在调试端口就绪前退出");
    }
    try {
      const content = await readFile(
        join(profileDir, "DevToolsActivePort"),
        "utf8",
      );
      if (content.includes("\n")) {
        const port = Number(content.split("\n", 1)[0]);
        if (Number.isInteger(port) && port > 0 && port <= 65_535) {
          return port;
        }
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error("等待 Chrome 调试端口超时");
}

async function closeBrowser(
  child: ChildProcess | undefined,
  cdp: ReturnType<typeof connectCdpClient> | undefined,
): Promise<void> {
  if (!child) return;
  try {
    if (cdp) {
      await cdp.send("Browser.close").catch(() => undefined);
    } else {
      child.kill("SIGTERM");
    }
    await new Promise<void>((resolve) => {
      if (child.exitCode !== null || child.signalCode !== null) {
        resolve();
        return;
      }
      const timer = setTimeout(() => {
        child.kill("SIGKILL");
        resolve();
      }, 6_000);
      child.once("exit", () => {
        clearTimeout(timer);
        resolve();
      });
    });
  } finally {
    cdp?.close();
  }
}

async function evaluate<T>(
  cdp: ReturnType<typeof connectCdpClient>,
  sessionId: string,
  expression: string,
): Promise<T> {
  const res = (await cdp.send(
    "Runtime.evaluate",
    { expression, awaitPromise: true, returnByValue: true },
    sessionId,
  )) as {
    result?: { value?: T };
    exceptionDetails?: {
      text?: string;
      exception?: { description?: string };
    };
  };
  if (res.exceptionDetails) {
    throw new Error(
      res.exceptionDetails.exception?.description ??
        res.exceptionDetails.text ??
        "Chrome evaluate failed",
    );
  }
  return res.result?.value as T;
}

async function mouseDrag(
  cdp: ReturnType<typeof connectCdpClient>,
  sessionId: string,
  from: { x: number; y: number },
  to: { x: number; y: number },
  steps = 12,
): Promise<void> {
  await cdp.send(
    "Input.dispatchMouseEvent",
    { type: "mouseMoved", x: from.x, y: from.y, button: "none" },
    sessionId,
  );
  await cdp.send(
    "Input.dispatchMouseEvent",
    {
      type: "mousePressed",
      x: from.x,
      y: from.y,
      button: "left",
      buttons: 1,
      clickCount: 1,
    },
    sessionId,
  );
  for (let i = 1; i <= steps; i++) {
    const x = from.x + ((to.x - from.x) * i) / steps;
    const y = from.y + ((to.y - from.y) * i) / steps;
    await cdp.send(
      "Input.dispatchMouseEvent",
      {
        type: "mouseMoved",
        x,
        y,
        button: "left",
        buttons: 1,
      },
      sessionId,
    );
    await new Promise((r) => setTimeout(r, 16));
  }
  await cdp.send(
    "Input.dispatchMouseEvent",
    {
      type: "mouseReleased",
      x: to.x,
      y: to.y,
      button: "left",
      buttons: 0,
      clickCount: 1,
    },
    sessionId,
  );
  await new Promise((r) => setTimeout(r, 80));
}

async function waitForAnimationFrame(
  cdp: ReturnType<typeof connectCdpClient>,
  sessionId: string,
): Promise<void> {
  await evaluate(
    cdp,
    sessionId,
    "new Promise((resolve) => requestAnimationFrame(() => setTimeout(resolve, 60)))",
  );
}

describe.skipIf(process.env.RUN_CANVAS_E2E !== "1")(
  "KenFutCanvas 真实 Chrome 浏览器交互 E2E",
  () => {
    let viteServer:
      | {
          listen: () => Promise<unknown>;
          close: () => Promise<void>;
          httpServer: {
            address: () => { port: number } | string | null;
          } | null;
        }
      | undefined;
    let chromeChild: ChildProcess | undefined;
    let cdp: ReturnType<typeof connectCdpClient> | undefined;
    let sessionId = "";
    let scratchDir = "";
    let viteUrl = "";
    const pageErrors: unknown[] = [];

    beforeAll(async () => {
      const executable = findBrowserExecutable();
      if (!executable) {
        throw new Error("未找到 Chrome 可执行文件，无法执行真实浏览器 E2E");
      }
      scratchDir = await createScratchDir();
      const html = `<!doctype html>
<html lang="zh-CN">
  <head>
    <meta charset="UTF-8" />
    <link rel="icon" href="data:," />
    <title>KenFutCanvas E2E</title>
    <style>html, body, #root { width: 100%; height: 100%; margin: 0; overflow: hidden; }</style>
  </head>
  <body>
    <div id="root"></div>
    <script type="module" src="/@fs${entryPath}"></script>
  </body>
</html>`;

      const viteMod = (await import(requireZcode.resolve("vite"))) as {
        createServer: (opts: Record<string, unknown>) => Promise<{
          listen: () => Promise<unknown>;
          close: () => Promise<void>;
          httpServer: {
            address: () => { port: number } | string | null;
          } | null;
        }>;
      };
      viteServer = await viteMod.createServer({
        root: webRoot,
        cacheDir: join(scratchDir, "vite-cache"),
        configFile: false,
        optimizeDeps: {
          entries: [entryPath],
          holdUntilCrawlEnd: true,
        },
        clearScreen: false,
        logLevel: "error",
        oxc: {
          jsx: { runtime: "automatic" },
        },
        resolve: {
          alias: [
            { find: "@", replacement: path.resolve(webRoot, "src") },
            {
              find: "@zui",
              replacement: path.resolve(
                webRoot,
                "src/components/workbench/zcode",
              ),
            },
          ],
        },
        plugins: [
          {
            name: "canvas-e2e-entry",
            configureServer(server: {
              middlewares: {
                use: (
                  fn: (
                    req: { url?: string },
                    res: {
                      statusCode: number;
                      setHeader: (k: string, v: string) => void;
                      end: (body: string) => void;
                    },
                    next: () => void,
                  ) => void | Promise<void>,
                ) => void;
              };
              transformIndexHtml: (url: string, raw: string) => Promise<string>;
            }) {
              server.middlewares.use(async (req, res, next) => {
                if (req.url?.startsWith("/__canvas-e2e.html")) {
                  const transformed = await server.transformIndexHtml(
                    req.url,
                    html,
                  );
                  res.statusCode = 200;
                  res.setHeader("Content-Type", "text/html");
                  res.end(transformed);
                  return;
                }
                next();
              });
            },
          },
        ],
        server: {
          host: "127.0.0.1",
          port: 0,
          strictPort: false,
          fs: { allow: [repoRoot] },
        },
      });
      await viteServer.listen();
      const address = viteServer.httpServer?.address();
      if (!address || typeof address === "string") {
        throw new Error("Vite 测试服务未取得监听端口");
      }
      viteUrl = `http://127.0.0.1:${address.port}/__canvas-e2e.html`;

      const profileDir = join(scratchDir, "profile");
      const launched = await launchBrowserWithDebugPort({
        executable,
        port: 0,
        profileDir,
        headless: true,
      });
      chromeChild = launched.child;
      const version = await waitForOwnedDebugPort(profileDir, chromeChild).then(
        (port) => waitForDevtools(port),
      );
      cdp = connectCdpClient(version.webSocketDebuggerUrl);
      const target = await cdp.openTab("about:blank");
      sessionId = target.sessionId;

      await cdp.send("Page.enable", {}, sessionId);
      await cdp.send("Runtime.enable", {}, sessionId);
      await cdp.send("Log.enable", {}, sessionId);
      await cdp.send(
        "Emulation.setDeviceMetricsOverride",
        { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false },
        sessionId,
      );

      cdp.on("Runtime.exceptionThrown", (params, sid) => {
        if (sid === sessionId) pageErrors.push(params.exceptionDetails);
      });
      cdp.on("Log.entryAdded", (params, sid) => {
        const entry = params.entry as { level?: string } | undefined;
        if (sid === sessionId && entry?.level === "error") {
          pageErrors.push(entry);
        }
      });

      await cdp.send("Page.navigate", { url: viteUrl }, sessionId);

      const deadline = Date.now() + 30_000;
      let ready = false;
      while (Date.now() < deadline) {
        ready = await evaluate<boolean>(
          cdp,
          sessionId,
          `Boolean(window.__canvasE2E?.ready && document.querySelectorAll('.react-flow__node').length >= 5)`,
        );
        if (ready) break;
        await new Promise((r) => setTimeout(r, 150));
      }
      expect(ready, JSON.stringify(pageErrors)).toBe(true);
    }, 60_000);

    afterAll(async () => {
      await closeBrowser(chromeChild, cdp);
      await viteServer?.close();
      if (scratchDir) {
        await rm(scratchDir, { recursive: true, force: true });
      }
    });

    it("keeps all nodes visible and updates viewport cleanly while panning canvas and dragging nodes, toolbars, and ports", async () => {
      if (!cdp) throw new Error("CDP client missing");
      await waitForAnimationFrame(cdp, sessionId);

      const beforePan = await evaluate<{
        viewport: { x: number; y: number; zoom: number };
        transform: string;
        nodeRects: Array<{
          id: string;
          x: number;
          y: number;
          w: number;
          h: number;
        }>;
      }>(
        cdp,
        sessionId,
        `(() => ({
          viewport: window.__canvasE2E.getViewport(),
          transform: getComputedStyle(document.querySelector('.react-flow__viewport')).transform,
          nodeRects: Array.from(document.querySelectorAll('.react-flow__node')).map((el) => {
            const r = el.getBoundingClientRect();
            return { id: el.getAttribute('data-id') || '', x: r.x, y: r.y, w: r.width, h: r.height };
          }),
        }))()`,
      );
      expect(beforePan.nodeRects.length).toBeGreaterThanOrEqual(5);
      for (const rect of beforePan.nodeRects) {
        expect(rect.w).toBeGreaterThan(50);
        expect(rect.h).toBeGreaterThan(40);
      }

      // 1. 拖动空白画布区域（两次往返拖拽），节点和视口不能消失或归零
      await mouseDrag(cdp, sessionId, { x: 1050, y: 180 }, { x: 1170, y: 260 });
      await waitForAnimationFrame(cdp, sessionId);

      const afterPan1 = await evaluate<{
        viewport: { x: number; y: number; zoom: number };
        nodeRects: Array<{
          id: string;
          x: number;
          y: number;
          w: number;
          h: number;
        }>;
      }>(
        cdp,
        sessionId,
        `(() => ({
          viewport: window.__canvasE2E.getViewport(),
          nodeRects: Array.from(document.querySelectorAll('.react-flow__node')).map((el) => {
            const r = el.getBoundingClientRect();
            return { id: el.getAttribute('data-id') || '', x: r.x, y: r.y, w: r.width, h: r.height };
          }),
        }))()`,
      );
      expect(afterPan1.viewport.x).toBeGreaterThan(beforePan.viewport.x + 80);
      expect(afterPan1.viewport.y).toBeGreaterThan(beforePan.viewport.y + 40);
      expect(afterPan1.nodeRects.length).toBe(beforePan.nodeRects.length);
      for (const rect of afterPan1.nodeRects) {
        expect(rect.w).toBeGreaterThan(50);
        expect(rect.h).toBeGreaterThan(40);
      }

      await mouseDrag(cdp, sessionId, { x: 1170, y: 260 }, { x: 1050, y: 180 });
      await waitForAnimationFrame(cdp, sessionId);

      const afterPan2 = await evaluate<{
        nodeCount: number;
        minimapOpenTest: number;
      }>(
        cdp,
        sessionId,
        `(() => ({
          nodeCount: document.querySelectorAll('.react-flow__node').length,
          minimapOpenTest: document.querySelectorAll('.react-flow__minimap').length,
        }))()`,
      );
      expect(afterPan2.nodeCount).toBe(beforePan.nodeRects.length);
      // 折叠态不挂载 MiniMap，降低视口平移/缩放时的坐标更新开销
      expect(afterPan2.minimapOpenTest).toBe(0);

      // 2. 拖动单个节点卡片，位置更新且节点不消失
      const textTopbar = await evaluate<{ x: number; y: number }>(
        cdp,
        sessionId,
        `(() => {
          const el = document.querySelector('[data-testid="kenfut-node-text-1"] .kfc-node__topbar');
          const r = el.getBoundingClientRect();
          return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
        })()`,
      );
      const beforeNodePos = await evaluate<{ x: number; y: number }>(
        cdp,
        sessionId,
        `window.__canvasE2E.getNodePositions().find((n) => n.id === 'text-1')`,
      );
      await mouseDrag(cdp, sessionId, textTopbar, {
        x: textTopbar.x + 90,
        y: textTopbar.y + 45,
      });
      await waitForAnimationFrame(cdp, sessionId);
      const afterNodePos = await evaluate<{ x: number; y: number }>(
        cdp,
        sessionId,
        `window.__canvasE2E.getNodePositions().find((n) => n.id === 'text-1')`,
      );
      expect(afterNodePos.x).toBeGreaterThan(beforeNodePos.x + 60);
      expect(afterNodePos.y).toBeGreaterThan(beforeNodePos.y + 20);

      // 3. 静止态端口隐身；悬停节点显现，且多类型端口统一为单色环（非彩虹多色点）
      await cdp.send(
        "Input.dispatchMouseEvent",
        { type: "mouseMoved", x: 1050, y: 180, button: "none" },
        sessionId,
      );
      await new Promise((r) => setTimeout(r, 250));
      const restingHandle = await evaluate<{
        count: number;
        opacities: string[];
      }>(
        cdp,
        sessionId,
        `(() => {
          const handles = Array.from(document.querySelectorAll('.kfc-handle'));
          return {
            count: handles.length,
            opacities: handles.slice(0, 6).map((h) => getComputedStyle(h).opacity),
          };
        })()`,
      );
      expect(restingHandle.count).toBeGreaterThan(0);
      for (const opacity of restingHandle.opacities) {
        expect(opacity).toBe("0");
      }

      const imageGenCenter = await evaluate<{ x: number; y: number }>(
        cdp,
        sessionId,
        `(() => {
          const r = document.querySelector('[data-testid="kenfut-node-image-gen-1"] .kfc-node__card').getBoundingClientRect();
          return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
        })()`,
      );
      await cdp.send(
        "Input.dispatchMouseEvent",
        {
          type: "mouseMoved",
          x: imageGenCenter.x,
          y: imageGenCenter.y,
          button: "none",
        },
        sessionId,
      );
      await new Promise((r) => setTimeout(r, 200));

      const hoveredHandles = await evaluate<{
        opacities: string[];
        bgColors: string[];
      }>(
        cdp,
        sessionId,
        `(() => {
          const handles = Array.from(document.querySelectorAll('[data-testid="kenfut-node-image-gen-1"] .kfc-handle'));
          return {
            opacities: handles.map((h) => getComputedStyle(h).opacity),
            bgColors: handles.map((h) => getComputedStyle(h).backgroundColor),
          };
        })()`,
      );
      for (const opacity of hoveredHandles.opacities) {
        expect(opacity).toBe("1");
      }
      // 不应按端口类型出现五颜六色背景，输入输出静止态颜色一致
      expect(new Set(hoveredHandles.bgColors).size).toBe(1);

      // 4. 拖拽左侧快捷栏和左下角 ViewBar，移动且不误触画布、可双击复位
      const toolbarDragPos = await evaluate<{ x: number; y: number }>(
        cdp,
        sessionId,
        `(() => {
          const r = document.querySelector('button[aria-label="拖动工具栏位置"]').getBoundingClientRect();
          return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
        })()`,
      );
      await mouseDrag(cdp, sessionId, toolbarDragPos, {
        x: toolbarDragPos.x + 120,
        y: toolbarDragPos.y - 60,
      });
      const movedTransform = await evaluate<string>(
        cdp,
        sessionId,
        `document.querySelector('[aria-label="画布节点工具栏"]').parentElement.style.transform`,
      );
      expect(movedTransform).not.toContain("translate3d(0px,");

      const toolbarDragPos2 = await evaluate<{ x: number; y: number }>(
        cdp,
        sessionId,
        `(() => {
          const r = document.querySelector('button[aria-label="拖动工具栏位置"]').getBoundingClientRect();
          return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
        })()`,
      );
      await cdp.send(
        "Input.dispatchMouseEvent",
        {
          type: "mousePressed",
          x: toolbarDragPos2.x,
          y: toolbarDragPos2.y,
          button: "left",
          buttons: 1,
          clickCount: 2,
        },
        sessionId,
      );
      await cdp.send(
        "Input.dispatchMouseEvent",
        {
          type: "mouseReleased",
          x: toolbarDragPos2.x,
          y: toolbarDragPos2.y,
          button: "left",
          buttons: 0,
          clickCount: 2,
        },
        sessionId,
      );
      await evaluate(
        cdp,
        sessionId,
        `document.querySelector('button[aria-label="拖动工具栏位置"]').dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))`,
      );
      await waitForAnimationFrame(cdp, sessionId);
      const resetTransform = await evaluate<string>(
        cdp,
        sessionId,
        `document.querySelector('[aria-label="画布节点工具栏"]').parentElement.style.transform`,
      );
      expect(resetTransform).toMatch(
        /^translate3d\(0px, calc\(-50% \+ 0px\), 0(px)?\)$/,
      );

      // 全程无运行时错误或未捕获异常；顺带验证视图控制栏拖拽复位、小地图节点投影及拖线创建菜单
      const viewBarHandle = await evaluate<{ x: number; y: number }>(
        cdp,
        sessionId,
        `(() => {
          const r = document.querySelector('button[aria-label="拖动视图控制栏"]').getBoundingClientRect();
          return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
        })()`,
      );
      await mouseDrag(cdp, sessionId, viewBarHandle, {
        x: viewBarHandle.x + 80,
        y: viewBarHandle.y - 50,
      });
      const viewBarMoved = await evaluate<string>(
        cdp,
        sessionId,
        `document.querySelector('.kfc-viewbar__stack').style.transform`,
      );
      expect(viewBarMoved).not.toMatch(/^translate3d\(0px, 0px, 0(px)?\)$/);
      await evaluate(
        cdp,
        sessionId,
        `document.querySelector('button[aria-label="拖动视图控制栏"]').dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))`,
      );
      await waitForAnimationFrame(cdp, sessionId);
      const viewBarReset = await evaluate<string>(
        cdp,
        sessionId,
        `document.querySelector('.kfc-viewbar__stack').style.transform`,
      );
      expect(viewBarReset).toMatch(/^translate3d\(0px, 0px, 0(px)?\)$/);

      await evaluate(
        cdp,
        sessionId,
        `document.querySelector('button[aria-label="打开小地图"]')?.click()`,
      );
      await new Promise((r) => setTimeout(r, 200));
      const standaloneMiniMapCount = await evaluate<number>(
        cdp,
        sessionId,
        `document.querySelectorAll('.react-flow__minimap').length`,
      );
      expect(standaloneMiniMapCount).toBe(1);
      const standaloneMiniMapNodes = await evaluate<number>(
        cdp,
        sessionId,
        `document.querySelectorAll('.react-flow__minimap-node').length`,
      );
      expect(standaloneMiniMapNodes).toBeGreaterThanOrEqual(5);

      const beforeMenuCounts = await evaluate<{ nodes: number; edges: number }>(
        cdp,
        sessionId,
        `window.__canvasE2E.getCounts()`,
      );
      const textCardRect = await evaluate<{ x: number; y: number }>(
        cdp,
        sessionId,
        `(() => {
          const r = document.querySelector('[data-testid="kenfut-node-text-1"] .kfc-node__card').getBoundingClientRect();
          return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
        })()`,
      );
      await cdp.send(
        "Input.dispatchMouseEvent",
        {
          type: "mouseMoved",
          x: textCardRect.x,
          y: textCardRect.y,
          button: "none",
        },
        sessionId,
      );
      await new Promise((r) => setTimeout(r, 180));
      const textSourceHandle = await evaluate<{ x: number; y: number }>(
        cdp,
        sessionId,
        `(() => {
          const r = document.querySelector('[data-testid="kenfut-node-text-1"] .kfc-handle.react-flow__handle-right').getBoundingClientRect();
          return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
        })()`,
      );
      await mouseDrag(cdp, sessionId, textSourceHandle, { x: 1050, y: 460 });
      await waitForAnimationFrame(cdp, sessionId);
      const connectMenuVisible = await evaluate<boolean>(
        cdp,
        sessionId,
        `Boolean(document.querySelector('[role="menu"][aria-label="创建并连接节点"]'))`,
      );
      expect(connectMenuVisible).toBe(true);
      await evaluate(
        cdp,
        sessionId,
        `document.querySelector('[role="menu"][aria-label="创建并连接节点"] [role="menuitem"]')?.click()`,
      );
      await waitForAnimationFrame(cdp, sessionId);
      const afterMenuCounts = await evaluate<{ nodes: number; edges: number }>(
        cdp,
        sessionId,
        `window.__canvasE2E.getCounts()`,
      );
      expect(afterMenuCounts.nodes).toBe(beforeMenuCounts.nodes + 1);
      expect(afterMenuCounts.edges).toBe(beforeMenuCounts.edges + 1);

      expect(pageErrors).toEqual([]);
    }, 60_000);

    it("preserves nodes across Host mode creation, zoom, minimap, debounce persistence, and canvas pan", async () => {
      if (!cdp) throw new Error("CDP client missing");
      const hostUrl = `${viteUrl}?mode=host`;
      await cdp.send("Page.navigate", { url: hostUrl }, sessionId);
      const hostDeadline = Date.now() + 20_000;
      let hostReady = false;
      while (Date.now() < hostDeadline) {
        hostReady = await evaluate<boolean>(
          cdp,
          sessionId,
          `Boolean(window.__canvasE2E?.ready && document.querySelector('[data-testid="kenfut-canvas-host"]'))`,
        );
        if (hostReady) break;
        await new Promise((r) => setTimeout(r, 100));
      }
      expect(hostReady).toBe(true);

      // 从左侧快捷栏创建文本卡片和图像卡片
      await evaluate(
        cdp,
        sessionId,
        `document.querySelector('button[aria-label="通用基础"]').click()`,
      );
      await waitForAnimationFrame(cdp, sessionId);
      await evaluate(
        cdp,
        sessionId,
        `Array.from(document.querySelectorAll('[role="menuitem"]')).find((el) => el.textContent?.includes('文本'))?.click()`,
      );
      await waitForAnimationFrame(cdp, sessionId);

      // 打开小地图并缩放到 64% 左右
      await evaluate(
        cdp,
        sessionId,
        `document.querySelector('button[aria-label="打开小地图"]')?.click()`,
      );
      await evaluate(
        cdp,
        sessionId,
        `(() => {
          const slider = document.querySelector('input[aria-label="缩放比例"]');
          const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
          setter.call(slider, '65');
          slider.dispatchEvent(new Event('input', { bubbles: true }));
          slider.dispatchEvent(new Event('change', { bubbles: true }));
        })()`,
      );
      await new Promise((r) => setTimeout(r, 300));

      // 在空白区域先点击失焦再反复大跨度拖动画布，并等待 1000ms 持久化防抖周期结束
      await mouseDrag(
        cdp,
        sessionId,
        { x: 1050, y: 200 },
        { x: 640, y: 420 },
        16,
      );
      await mouseDrag(
        cdp,
        sessionId,
        { x: 640, y: 420 },
        { x: 1020, y: 230 },
        16,
      );
      await new Promise((r) => setTimeout(r, 1000));

      const hostAfterDrag = await evaluate<{
        nodeCount: number;
        domNodes: number;
        minimapNodes: number;
        rect: { x: number; y: number; w: number; h: number } | null;
        viewport: { x: number; y: number; zoom: number };
      }>(
        cdp,
        sessionId,
        `(() => {
          const node = document.querySelector('.react-flow__node');
          const r = node?.getBoundingClientRect();
          return {
            nodeCount: window.__canvasE2E.getCounts().nodes,
            domNodes: document.querySelectorAll('.react-flow__node').length,
            minimapNodes: document.querySelectorAll('.react-flow__minimap-node').length,
            rect: r ? { x: r.x, y: r.y, w: r.width, h: r.height } : null,
            viewport: window.__canvasE2E.getViewport(),
          };
        })()`,
      );
      expect(hostAfterDrag.nodeCount).toBe(1);
      expect(hostAfterDrag.domNodes).toBe(1);
      expect(hostAfterDrag.minimapNodes).toBe(1);
      expect(hostAfterDrag.rect?.w ?? 0).toBeGreaterThan(50);
      expect(hostAfterDrag.rect?.h ?? 0).toBeGreaterThan(40);

      // 6. 切换 列表 -> 剪辑 -> 画布 视图，确认无运行时错误且画布节点不丢失
      await evaluate(
        cdp,
        sessionId,
        `Array.from(document.querySelectorAll('[role="tab"]')).find((el) => el.textContent?.includes('列表'))?.click()`,
      );
      await waitForAnimationFrame(cdp, sessionId);
      const listViewVisible = await evaluate<{
        hasList: boolean;
        itemCount: number;
      }>(
        cdp,
        sessionId,
        `(() => ({
          hasList: Boolean(document.querySelector('[data-testid="canvas-list-view"]')),
          itemCount: document.querySelectorAll('[data-testid^="canvas-list-item-"]').length,
        }))()`,
      );
      expect(listViewVisible.hasList).toBe(true);
      expect(listViewVisible.itemCount).toBe(1);

      await evaluate(
        cdp,
        sessionId,
        `Array.from(document.querySelectorAll('[role="tab"]')).find((el) => el.textContent?.includes('剪辑'))?.click()`,
      );
      await waitForAnimationFrame(cdp, sessionId);
      const timelineVisible = await evaluate<boolean>(
        cdp,
        sessionId,
        `Boolean(document.querySelector('[data-testid="canvas-timeline-editor"]'))`,
      );
      expect(timelineVisible).toBe(true);

      await evaluate(
        cdp,
        sessionId,
        `Array.from(document.querySelectorAll('[role="tab"]')).find((el) => el.textContent?.includes('画布'))?.click()`,
      );
      await waitForAnimationFrame(cdp, sessionId);
      const afterViewSwitch = await evaluate<{
        nodeCount: number;
        domNodes: number;
      }>(
        cdp,
        sessionId,
        `({
          nodeCount: window.__canvasE2E.getCounts().nodes,
          domNodes: document.querySelectorAll('.react-flow__node').length,
        })`,
      );
      expect(afterViewSwitch.nodeCount).toBe(1);
      expect(afterViewSwitch.domNodes).toBe(1);

      // 7. 全程无运行时错误或未捕获异常
      expect(pageErrors).toEqual([]);
    }, 60_000);
  },
);
