import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import {
  mkdir,
  mkdtemp,
  readFile,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runInNewContext } from "node:vm";
import multipart from "@fastify/multipart";
import type {
  WorkEditorPinnedRelease,
  WorkOfficePinnedPackage,
  WorkOfficeToolsResponse,
} from "@kenfutwork/shared";
import Fastify, { type FastifyInstance } from "fastify";
import { zipSync } from "fflate";
import { afterEach, describe, expect, it } from "vitest";
import { createConsumerLocalAccessService } from "../features/local-access/test-consumer-service.js";
import {
  ProjectFileError,
  type ProjectFileService,
  type ProjectFileWrite,
} from "../features/project-files/types.js";
import {
  getWorkEditorInstallSnapshot,
  startWorkEditorInstall,
} from "../features/work/install.js";
import { getOfficeToolInstallSnapshot } from "../features/work/office-tool-install.js";
import {
  currentOfficePlatform,
  findOfficeToolRegistration,
  officeToolDir,
  readOfficePreferences,
} from "../features/work/office-tools.js";
import {
  injectEditorShell,
  registerWorkHostRoutes,
  resolveInstalledEditors,
} from "./work-host.js";

const actor = {
  instanceId: "11111111-1111-4111-8111-111111111111",
  accessClientId: "work-host-client",
};
const apps: FastifyInstance[] = [];
const createdDirs: string[] = [];
const createdServers: http.Server[] = [];
/** 默认项目文件替身记录的发布调用（保存路由的断言面）。 */
const publishCalls: {
  actor: typeof actor;
  input: ProjectFileWrite;
  bytes: Uint8Array;
}[] = [];

function createRecordingProjectFiles(): ProjectFileService {
  return {
    publish: async (
      publishActor: typeof actor,
      input: ProjectFileWrite,
      bytes: Uint8Array,
    ) => {
      publishCalls.push({ actor: publishActor, input, bytes });
      return {
        assetId: input.assetId,
        bucket: "project-assets" as const,
        objectPath: `${publishActor.instanceId}/project-files/${input.assetId}`,
        relativePath: input.relativePath,
      };
    },
  } as unknown as ProjectFileService;
}

afterEach(async () => {
  publishCalls.length = 0;
  await Promise.all(apps.splice(0).map((app) => app.close()));
  await Promise.all(
    createdDirs
      .splice(0)
      .map((dir) => rm(dir, { recursive: true, force: true })),
  );
  await Promise.all(
    createdServers
      .splice(0)
      .map(
        (server) =>
          new Promise<void>((resolve) => server.close(() => resolve())),
      ),
  );
});

let currentEditorsDir = "";
let currentOfficeToolsDir = "";

async function emptyEditorsDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "work-host-"));
  createdDirs.push(dir);
  return join(dir, "editors");
}

async function fixture(options: {
  authenticated?: boolean;
  editorsDir?: string;
  dataDir?: string;
  /** 替换 gridcraft 的锚定发布（假上游），路由级全链路不触真实网络。 */
  pinnedOverride?: WorkEditorPinnedRelease | null;
  projectFiles?: ProjectFileService;
  /** 替换办公工具的锚定安装包（假上游），办公工具安装全链路不触真实网络。 */
  officeToolPinned?: (
    toolId: string,
    pinned: WorkOfficePinnedPackage | null,
  ) => WorkOfficePinnedPackage | null;
}) {
  currentEditorsDir = options.editorsDir ?? (await emptyEditorsDir());
  // 办公工具目录与编辑器目录放在同一个临时目录下（随 afterEach 一起清理）。
  currentOfficeToolsDir = join(currentEditorsDir, "..", "office-tools");
  const app = Fastify();
  // 与 app.ts 同口径：全局 multipart 上限 10MB，路由按各自护栏再放行。
  await app.register(multipart, { limits: { fileSize: 10 * 1024 * 1024 } });
  apps.push(app);
  await registerWorkHostRoutes(app, {
    localAccess: createConsumerLocalAccessService(async () =>
      options.authenticated === false ? null : actor,
    ),
    editors: {
      list: () =>
        resolveInstalledEditors({ editorsDir: currentEditorsDir }).map(
          (editor) =>
            options.pinnedOverride !== undefined && editor.id === "gridcraft"
              ? { ...editor, pinned: options.pinnedOverride }
              : editor,
        ),
    },
    dataDir: options.dataDir ?? "/tmp/kenfutwork-data",
    editorsDir: currentEditorsDir,
    officeToolsDir: currentOfficeToolsDir,
    ...(options.officeToolPinned
      ? { officeToolPinned: options.officeToolPinned }
      : {}),
    projectFiles: options.projectFiles ?? createRecordingProjectFiles(),
  });
  return app;
}

/** 本地假上游：按需返回 zip 字节或错误；记录请求次数（幂等断言用）。 */
async function fakeUpstream(
  respond: (req: http.IncomingMessage, res: http.ServerResponse) => void,
): Promise<string> {
  const server = http.createServer(respond);
  createdServers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return `http://127.0.0.1:${port}/payload.zip`;
}

function pinnedFor(url: string, zip: Uint8Array): WorkEditorPinnedRelease {
  return {
    version: "0.13.0",
    asset: "gridcraft-web-0.11.1.zip",
    bytes: zip.length,
    sha256: createHash("sha256").update(zip).digest("hex"),
    url,
  };
}

/** 轮询到状态机离开 installing（异步下载/落位）；返回最终快照。 */
async function waitForSettled(editorId: string) {
  let snapshot = getWorkEditorInstallSnapshot(editorId);
  for (let i = 0; i < 200 && snapshot.state === "installing"; i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 25));
    snapshot = getWorkEditorInstallSnapshot(editorId);
  }
  return snapshot;
}

const encoder = new TextEncoder();
// fflate 的 zipSync 在 vitest 环境下对字符串值产出的包无法被 unzipSync 解析
// （fltn 递归爆栈），统一显式编码为 Uint8Array。
const zipOf = (files: Record<string, string | Uint8Array>) =>
  zipSync(
    Object.fromEntries(
      Object.entries(files).map(([name, content]) => [
        name,
        typeof content === "string" ? encoder.encode(content) : content,
      ]),
    ),
  );

describe("work 宿主路由", () => {
  it("status：本机接入 → enabled + 已登记数量 + 无原因（适配层自包含）", async () => {
    const app = await fixture({});
    const response = await app.inject({
      method: "get",
      path: "/api/work/host/status",
    });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({
      enabled: true,
      registeredEditors: resolveInstalledEditors({
        editorsDir: currentEditorsDir,
      }).length,
      reasons: [],
    });
  });

  it("status：本机接入凭据缺失 → 401（unauthorized 错误形状，不裸抛）", async () => {
    const app = await fixture({ authenticated: false });
    const response = await app.inject({
      method: "get",
      path: "/api/work/host/status",
    });
    expect(response.statusCode).toBe(401);
    expect(response.json().error.code).toBe("unauthorized");
  });

  it("editors：注册表全量返回 + dataDir + 安装快照；未落位时 installed 恒 false", async () => {
    const app = await fixture({});
    const response = await app.inject({
      method: "get",
      path: "/api/work/host/editors",
    });
    expect(response.statusCode).toBe(200);
    const body = response.json() as {
      editors: Array<{
        id: string;
        installed: boolean;
        pinned: unknown;
        mount: string;
      }>;
      dataDir: string;
      install: Record<string, unknown>;
    };
    expect(body.dataDir).toBe("/tmp/kenfutwork-data");
    expect(body.editors.length).toBeGreaterThanOrEqual(10);
    // 数据目录里没有落位任何扩展包：全部编辑器都是未安装。
    expect(body.editors.every((editor) => editor.installed === false)).toBe(
      true,
    );
    expect(body.install).toEqual({});
    expect(
      body.editors.find((editor) => editor.id === "gridcraft")?.pinned,
    ).toMatchObject({ version: "0.13.0" });
    expect(
      body.editors.find((editor) => editor.id === "wordcraft")?.pinned,
    ).toMatchObject({ version: "0.11.0" });
    // 上游扩展包全部已锚定。
    expect(body.editors.every((editor) => editor.pinned !== null)).toBe(true);
  });

  it("安装：未锚定 → 400 可读原因（不摆假开关）；未知编辑器 → 404", async () => {
    // 注册表已全量锚定；400 分支用 fixture 注入 null pin（如未来新增未锚定项）保持护栏。
    const app = await fixture({ pinnedOverride: null });
    const unpinned = await app.inject({
      method: "post",
      path: "/api/work/host/editors/gridcraft/install",
    });
    expect(unpinned.statusCode).toBe(400);
    expect(unpinned.json().error.message).toContain("尚未锚定发布");
    const unknown = await app.inject({
      method: "post",
      path: "/api/work/host/editors/nope/install",
    });
    expect(unknown.statusCode).toBe(404);
  });

  it("安装全链路：下载→校验→剥顶层目录落位→installed 翻转→再装幂等跳过（零下载）", async () => {
    const payload = zipOf({
      "gridcraft-web-0.11.1/index.html": "<html>gridcraft</html>",
      "gridcraft-web-0.11.1/gridcraft_bg.wasm": new Uint8Array([1, 2, 3]),
      "gridcraft-web-0.11.1/LICENSE-MIT": "MIT",
    });
    let requests = 0;
    const url = await fakeUpstream((req, res) => {
      requests += 1;
      res.writeHead(200, { "content-length": payload.length });
      res.end(req.url === "/payload.zip" ? payload : "");
    });
    const editorsDir = await emptyEditorsDir();
    const app = await fixture({
      editorsDir,
      pinnedOverride: pinnedFor(url, payload),
    });

    const start = await app.inject({
      method: "post",
      path: "/api/work/host/editors/gridcraft/install",
    });
    expect(start.statusCode).toBe(200);
    expect(start.json().state).toBe("installing");

    const snapshot = await waitForSettled("gridcraft");
    expect(snapshot.state).toBe("ready");

    // 落位事实：剥顶层目录 + 标记 + installed 翻转
    expect(
      (await stat(join(editorsDir, "gridcraft", "index.html"))).isFile(),
    ).toBe(true);
    const marker = JSON.parse(
      await readFile(
        join(editorsDir, "gridcraft", ".kenfutwork-install.json"),
        "utf8",
      ),
    );
    expect(marker.version).toBe("0.13.0");
    const editors = await app.inject({
      method: "get",
      path: "/api/work/host/editors",
    });
    const gridcraft = (
      editors.json() as { editors: Array<{ id: string; installed: boolean }> }
    ).editors.find((editor) => editor.id === "gridcraft");
    expect(gridcraft?.installed).toBe(true);
    expect(
      (
        editors.json() as {
          install: Record<string, { state: string }>;
        }
      ).install.gridcraft?.state,
    ).toBe("ready");

    // 幂等：重装不下载、不破坏落位
    const again = await app.inject({
      method: "post",
      path: "/api/work/host/editors/gridcraft/install",
    });
    expect(again.statusCode).toBe(200);
    const after = await waitForSettled("gridcraft");
    expect(after.state).toBe("ready");
    expect(requests).toBe(1);
    expect(
      await readFile(join(editorsDir, "gridcraft", "index.html"), "utf8"),
    ).toBe("<html>gridcraft</html>");
  });

  it("办公工具：清单返回四个工具的注册事实、落位事实与默认偏好；无本机接入 → 401", async () => {
    const app = await fixture({});
    const response = await app.inject({
      method: "get",
      path: "/api/work/host/office-tools",
    });
    expect(response.statusCode).toBe(200);
    const body = response.json() as WorkOfficeToolsResponse;
    expect(body.tools.map((tool) => tool.id)).toEqual([
      "qpdf",
      "pandoc",
      "poppler",
      "libreoffice",
    ]);
    expect(body.preferences).toEqual({
      setupDone: false,
      officeEngine: null,
      preferBundled: {
        qpdf: true,
        pandoc: true,
        poppler: true,
        libreoffice: true,
      },
    });
    expect(body.dataDir).toBe(currentOfficeToolsDir);
    expect(body.install).toEqual({});
    expect(body.tools.every((tool) => !tool.installed)).toBe(true);
    expect(body.tools.find((tool) => tool.id === "qpdf")?.pinned).toMatchObject(
      { version: "12.4.3" },
    );

    const denied = await fixture({ authenticated: false });
    expect(
      (
        await denied.inject({
          method: "get",
          path: "/api/work/host/office-tools",
        })
      ).statusCode,
    ).toBe(401);
  });

  it("办公工具：偏好只改传入的字段并写盘；非法取值 → 400", async () => {
    const app = await fixture({});
    const patched = await app.inject({
      method: "patch",
      path: "/api/work/host/office-tools/preferences",
      payload: {
        setupDone: true,
        officeEngine: "builtin-editors",
        preferBundled: { poppler: false },
      },
    });
    expect(patched.statusCode).toBe(200);
    const expected = {
      setupDone: true,
      officeEngine: "builtin-editors",
      preferBundled: {
        qpdf: true,
        pandoc: true,
        poppler: false,
        libreoffice: true,
      },
    };
    expect(patched.json()).toEqual(expected);
    expect(await readOfficePreferences(currentOfficeToolsDir)).toEqual(
      expected,
    );

    const invalid = await app.inject({
      method: "patch",
      path: "/api/work/host/office-tools/preferences",
      payload: { officeEngine: "nope" },
    });
    expect(invalid.statusCode).toBe(400);
    expect(
      (
        await app.inject({
          method: "patch",
          path: "/api/work/host/office-tools/preferences",
          payload: { preferBundled: { nope: true } },
        })
      ).statusCode,
    ).toBe(400);
    // 非法更新不改变已保存的偏好
    expect(await readOfficePreferences(currentOfficeToolsDir)).toEqual(
      expected,
    );
  });

  it("办公工具：安装全链路（下载→校验→落位→installed 翻转→删除清除）；进行中 409；未知工具 404", async () => {
    const platform = currentOfficePlatform();
    const registered = platform
      ? findOfficeToolRegistration("qpdf")?.packages[platform]
      : undefined;
    if (!registered) return;
    const payload = zipOf({
      [`qpdf-12.4.3-msvc64/${registered.bin}`]: "fake qpdf",
      "qpdf-12.4.3-msvc64/share/readme.txt": "readme",
    });
    const sha = createHash("sha256").update(payload).digest("hex");
    let requests = 0;
    // 上游先不回包：测试在安装进行中断言 409，再放行。
    const gate: { release: (() => void) | null } = { release: null };
    const url = await fakeUpstream((req, res) => {
      if (req.url !== "/payload.zip") {
        res.end("");
        return;
      }
      requests += 1;
      gate.release = () => {
        res.writeHead(200, { "content-length": payload.length });
        res.end(payload);
      };
    });
    const app = await fixture({
      officeToolPinned: (toolId, pinned) =>
        toolId === "qpdf" && pinned
          ? { ...pinned, bytes: payload.length, sha256: sha, url }
          : pinned,
    });

    const start = await app.inject({
      method: "post",
      path: "/api/work/host/office-tools/qpdf/install",
    });
    expect(start.statusCode).toBe(200);
    expect(start.json()).toMatchObject({
      state: "installing",
      totalBytes: payload.length,
    });
    const again = await app.inject({
      method: "post",
      path: "/api/work/host/office-tools/qpdf/install",
    });
    expect(again.statusCode).toBe(409);
    const removeWhileInstalling = await app.inject({
      method: "delete",
      path: "/api/work/host/office-tools/qpdf",
    });
    expect(removeWhileInstalling.statusCode).toBe(409);

    expect(removeWhileInstalling.statusCode).toBe(409);

    // 等上游收到下载请求后再放行（安装任务在路由响应之后才发起连接）
    for (let i = 0; i < 200 && !gate.release; i += 1)
      await new Promise((resolve) => setTimeout(resolve, 10));
    expect(gate.release).not.toBeNull();
    gate.release?.();
    let snapshot = getOfficeToolInstallSnapshot("qpdf");
    for (let i = 0; i < 400 && snapshot.state === "installing"; i += 1) {
      await new Promise((resolve) => setTimeout(resolve, 25));
      snapshot = getOfficeToolInstallSnapshot("qpdf");
    }
    expect(snapshot.state).toBe("ready");
    const status = await app.inject({
      method: "get",
      path: "/api/work/host/office-tools/qpdf/install/status",
    });
    expect(status.json()).toMatchObject({ state: "ready" });

    // 落位事实：清单里 installed 翻转，主程序在工具目录内
    const listed = (
      await app.inject({
        method: "get",
        path: "/api/work/host/office-tools",
      })
    ).json() as WorkOfficeToolsResponse;
    const qpdf = listed.tools.find((tool) => tool.id === "qpdf");
    expect(qpdf).toMatchObject({
      installed: true,
      installedVersion: registered.version,
      preferBundled: true,
    });
    expect(qpdf?.diskBytes).toBeGreaterThan(0);
    expect(
      (
        await stat(join(currentOfficeToolsDir, "qpdf", registered.bin))
      ).isFile(),
    ).toBe(true);

    // 删除：目录移除、清单回到未安装、状态清空
    const removed = await app.inject({
      method: "delete",
      path: "/api/work/host/office-tools/qpdf",
    });
    expect(removed.statusCode).toBe(200);
    expect(
      (removed.json() as WorkOfficeToolsResponse).tools.find(
        (tool) => tool.id === "qpdf",
      )?.installed,
    ).toBe(false);
    expect(existsSync(officeToolDir(currentOfficeToolsDir, "qpdf"))).toBe(
      false,
    );
    expect(requests).toBe(1);

    for (const [method, path] of [
      ["post", "/api/work/host/office-tools/nope/install"],
      ["get", "/api/work/host/office-tools/nope/install/status"],
      ["delete", "/api/work/host/office-tools/nope"],
    ] as const) {
      expect((await app.inject({ method, path })).statusCode).toBe(404);
    }
  });

  it("自建中文包：安装请求不覆盖（避免退回官方英文包）", async () => {
    const editorsDir = await emptyEditorsDir();
    await fixture({ editorsDir });
    const editorDir = join(editorsDir, "gridcraft");
    await mkdir(editorDir, { recursive: true });
    await writeFile(join(editorDir, "index.html"), "<html>中文包</html>");
    await writeFile(join(editorDir, ".kenfutwork-zh-build.json"), "{}");
    const started = startWorkEditorInstall({
      editorsDir,
      editorId: "gridcraft",
      pinned: {
        version: "0.13.0",
        asset: "gridcraft-web-0.11.1.zip",
        bytes: 1,
        sha256: "a".repeat(64),
        url: "http://127.0.0.1:1/never.zip",
      },
    });
    expect(started.started).toBe(true);
    const snapshot = await waitForSettled("gridcraft");
    expect(snapshot.state).toBe("ready");
    expect(await readFile(join(editorDir, "index.html"), "utf8")).toBe(
      "<html>中文包</html>",
    );
  });

  it("校验和不匹配 → error 状态 + 可读原因，不落位", async () => {
    const payload = zipOf({ "gridcraft-web-0.11.1/index.html": "x" });
    const url = await fakeUpstream((req, res) => {
      res.end(req.url === "/payload.zip" ? payload : "");
    });
    const editorsDir = await emptyEditorsDir();
    await fixture({ editorsDir });
    const tampered: WorkEditorPinnedRelease = {
      ...pinnedFor(url, payload),
      sha256: "c".repeat(64),
    };
    startWorkEditorInstall({
      editorsDir,
      editorId: "gridcraft",
      pinned: tampered,
    });
    const snapshot = await waitForSettled("gridcraft");
    expect(snapshot.state).toBe("error");
    expect(snapshot.error).toContain("校验和不匹配");
    await expect(stat(join(editorsDir, "gridcraft"))).rejects.toThrow();
  });

  it("Work 主题消息驱动 eframe 系统主题并通知 change 监听者", () => {
    const nativeQuery = { matches: false };
    const window = {
      matchMedia: (_query: string) => nativeQuery,
      addEventListener: (type: string, listener: (event: unknown) => void) => {
        if (type === "message") messageListener = listener;
      },
    };
    let messageListener: ((event: unknown) => void) | undefined;
    const sandbox = {
      window,
      document: {
        referrer: "http://localhost:4502/workbench",
        documentElement: { style: { setProperty: () => {} } },
      },
      location: { origin: "http://localhost:4501", search: "?theme=light" },
      parent: {},
      URL,
      URLSearchParams,
    };
    const source = injectEditorShell(
      "<html><head></head><body></body></html>",
    ).match(/<script>([\s\S]*?)<\/script>/)?.[1];
    if (!source) throw new Error("缺少 Work 主题脚本");
    runInNewContext(source, sandbox);
    const dark = window.matchMedia("(prefers-color-scheme: dark)") as {
      matches: boolean;
      addEventListener?: (
        type: string,
        listener: (event: { matches: boolean }) => void,
      ) => void;
    };
    let changeMatches: boolean | undefined;
    dark.addEventListener?.("change", (event) => {
      changeMatches = event.matches;
    });
    expect(dark.matches).toBe(false);
    messageListener?.({
      origin: "http://localhost:4502",
      source: sandbox.parent,
      data: { type: "kenfutwork:editor-theme", theme: "dark" },
    });
    expect(dark.matches).toBe(true);
    expect(changeMatches).toBe(true);
  });

  it("静态托管：MIME/nosniff/缓存头 + 点文件拒绝 + 路径穿越拒绝 + SPA 回落", async () => {
    const editorsDir = await emptyEditorsDir();
    const app = await fixture({ editorsDir });
    const editorDir = join(editorsDir, "gridcraft");
    await mkdir(editorDir, { recursive: true });
    await writeFile(join(editorDir, "index.html"), "<html>ok</html>");
    await writeFile(join(editorDir, "app_bg.wasm"), Buffer.from([0, 1, 2]));
    await writeFile(join(editorDir, ".kenfutwork-install.json"), "{}");
    await mkdir(join(editorDir, "assets"), { recursive: true });
    await writeFile(join(editorDir, "assets", "a.js"), "console.log(1)");

    const html = await app.inject({
      method: "get",
      path: "/api/work/host/editors/gridcraft/index.html",
    });
    expect(html.statusCode).toBe(200);
    expect(html.headers["content-type"]).toBe("text/html; charset=utf-8");
    expect(html.headers["x-content-type-options"]).toBe("nosniff");
    // 托管页统一注入宿主脚本：界面语言钉 zh-CN（我们的包都内嵌简体中文字形）+ 统一启动屏。
    expect(html.body).toContain('"zh-CN"');
    expect(html.body).toContain("kfw-editor-boot");
    expect(html.body).toContain("kenfutwork:editor-theme");
    expect(html.body).toContain("--kfw-editor-boot-bg");
    // 所有 Craft 的 Blob 锚点统一交给宿主保存缝，非 Blob 链接仍走原生点击。
    expect(html.body).toContain("kenfutwork:editor-save");
    expect(html.body).toContain("HTMLAnchorElement.prototype.click");
    // 开发态编辑器在 3001、父页在 3000：目标必须是 referrer 的父页 origin，而非自身。
    expect(html.body).toContain("new URL(document.referrer).origin");
    expect(html.body).not.toContain(",location.origin");
    expect(html.body).toContain("<html>ok</html>");

    // 自带中文字形的编辑器同样按中文探测（用户系统是英文时不再退回英文）。
    const lightDir = join(editorsDir, "lightcraft");
    await mkdir(lightDir, { recursive: true });
    await writeFile(join(lightDir, "index.html"), "<html>ok</html>");
    const light = await app.inject({
      method: "get",
      path: "/api/work/host/editors/lightcraft/index.html",
    });
    expect(light.statusCode).toBe(200);
    expect(light.body).toContain('"zh-CN"');

    const wasm = await app.inject({
      method: "get",
      path: "/api/work/host/editors/gridcraft/app_bg.wasm",
    });
    expect(wasm.headers["content-type"]).toBe("application/wasm");
    expect(wasm.headers["cache-control"]).toBe(
      "public, max-age=31536000, immutable",
    );

    const js = await app.inject({
      method: "get",
      path: "/api/work/host/editors/gridcraft/assets/a.js",
    });
    expect(js.headers["content-type"]).toContain("text/javascript");

    // 无扩展名路径回落 index.html（上游站点唯一页面）
    const fallback = await app.inject({
      method: "get",
      path: "/api/work/host/editors/gridcraft/some/route",
    });
    expect(fallback.statusCode).toBe(200);
    expect(fallback.body).toContain("<html>ok</html>");

    const dot = await app.inject({
      method: "get",
      path: "/api/work/host/editors/gridcraft/.kenfutwork-install.json",
    });
    expect(dot.statusCode).toBe(404);

    const traversal = await app.inject({
      method: "get",
      path: "/api/work/host/editors/gridcraft/..%2F..%2Fsecret.txt",
    });
    expect(traversal.statusCode).toBe(400);

    // 未落位的编辑器 404
    const missing = await app.inject({
      method: "get",
      path: "/api/work/host/editors/wordcraft/index.html",
    });
    expect(missing.statusCode).toBe(404);
    expect(missing.json().error.message).toContain("尚未落位");
  });

  it("字体上传区分无效文件、存储失败与保存成功", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "work-host-data-"));
    createdDirs.push(dataDir);
    const app = await fixture({ dataDir });
    const fonts = join(dataDir, "work", "fonts");
    const validFont = await readFile(
      new URL("../features/work/__fixtures__/test-font.ttf", import.meta.url),
    );
    async function upload(bytes: Uint8Array<ArrayBuffer>) {
      const body = new FormData();
      body.set("file", new Blob([bytes]), "font.ttf");
      const request = new Request("http://localhost/api/work/host/fonts", {
        method: "POST",
        body,
      });
      return app.inject({
        method: "POST",
        path: "/api/work/host/fonts",
        headers: Object.fromEntries(request.headers),
        payload: Buffer.from(await request.arrayBuffer()),
      });
    }

    const invalid = await upload(new TextEncoder().encode("invalid font"));
    expect(invalid.statusCode).toBe(400);
    expect(invalid.json().error).toEqual({
      code: "application_error",
      message: "字体文件无效 请重新选择",
    });
    await mkdir(join(dataDir, "work"));
    await writeFile(fonts, "无法创建字体目录");
    const broken = await upload(Uint8Array.from(validFont));
    expect(broken.statusCode).toBe(500);
    expect(broken.json().error).toEqual({
      code: "application_error",
      message: "无法上传字体 请检查字体目录后重试",
    });
    await rm(fonts);
    const saved = await upload(Uint8Array.from(validFont));
    expect(saved.statusCode).toBe(200);
    const snapshot = saved.json();
    expect(snapshot.fonts).toContainEqual(snapshot.added);
    expect(await readFile(join(fonts, snapshot.added.fileName))).toEqual(
      validFont,
    );
  });

  it("用户字体：清单接在包内清单之后，字体文件从数据目录同源提供", async () => {
    const editorsDir = await emptyEditorsDir();
    const dataDir = await mkdtemp(join(tmpdir(), "work-host-data-"));
    createdDirs.push(dataDir);
    const app = await fixture({ editorsDir, dataDir });
    const editorDir = join(editorsDir, "photocraft");
    await mkdir(join(editorDir, "fonts"), { recursive: true });
    await writeFile(join(editorDir, "index.html"), "<html></html>");
    await writeFile(
      join(editorDir, "fonts", "manifest.txt"),
      "Bundled Sans | Regular | fonts/bundled/B.ttf | Latn\n",
    );
    const userFontDir = join(dataDir, "work", "fonts");
    await mkdir(userFontDir, { recursive: true });
    await writeFile(
      join(userFontDir, "abc-upload.ttf"),
      Buffer.from([0, 1, 2, 3]),
    );

    const manifest = await app.inject({
      method: "get",
      path: "/api/work/host/editors/photocraft/fonts/manifest.txt",
    });
    expect(manifest.statusCode).toBe(200);
    // 包内清单不能被覆盖：PhotoCraft 靠它发现自带字形。
    expect(manifest.body).toContain("Bundled Sans");
    expect(manifest.body).toContain("fonts/user/abc-upload.ttf");

    const served = await app.inject({
      method: "get",
      path: "/api/work/host/editors/photocraft/fonts/user/abc-upload.ttf",
    });
    expect(served.statusCode).toBe(200);
    expect(served.headers["content-type"]).toBe("font/ttf");

    // 数据目录之外的文件名一律拒绝：穿越在路径校验处 400，非字体扩展名 404。
    const traversal = await app.inject({
      method: "get",
      path: "/api/work/host/editors/photocraft/fonts/user/..%2Fabc-upload.ttf",
    });
    expect(traversal.statusCode).toBe(400);
    const notFont = await app.inject({
      method: "get",
      path: "/api/work/host/editors/photocraft/fonts/user/abc-upload.exe",
    });
    expect(notFont.statusCode).toBe(404);
  });

  it("editors：扩展包目录落位 → installed=true，同前缀目录不误判（原 W1 事实保留）", async () => {
    const editorsDir = await emptyEditorsDir();
    await mkdir(join(editorsDir, "gridcraft"), { recursive: true });
    await mkdir(join(editorsDir, "gridcraftx"), { recursive: true });
    const app = await fixture({ editorsDir });
    const response = await app.inject({
      method: "get",
      path: "/api/work/host/editors",
    });
    const byId = new Map(
      (
        response.json() as {
          editors: Array<{ id: string; installed: boolean }>;
        }
      ).editors.map((editor) => [editor.id, editor.installed]),
    );
    expect(byId.get("gridcraft")).toBe(true);
    expect(byId.get("gridcraftx")).toBeUndefined();
    expect(byId.get("wordcraft")).toBe(false);
  });

  const workProjectId = "22222222-2222-4222-8222-222222222222";
  const saveForm = (
    overrides: Partial<
      Record<"relativePath" | "projectId" | "content", string>
    > = {},
  ) => {
    const form = new FormData();
    form.append("projectId", overrides.projectId ?? workProjectId);
    form.append("assetId", "33333333-3333-4333-8333-333333333333");
    form.append("relativePath", overrides.relativePath ?? "报表/Book1.xlsx");
    form.append("mimeType", "application/vnd.ms-excel");
    form.append(
      "file",
      new Blob([overrides.content ?? "workbook-bytes"], {
        type: "application/vnd.ms-excel",
      }),
      "Book1.xlsx",
    );
    return form;
  };

  it("save：字节按 projectId 落到项目主目录，指纹由服务端算", async () => {
    const app = await fixture({});
    const response = await app.inject({
      method: "post",
      url: "/api/work/host/save",
      payload: saveForm(),
    });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ relativePath: "报表/Book1.xlsx" });
    expect(publishCalls).toHaveLength(1);
    const call = publishCalls[0];
    if (!call) throw new Error("没有发出发布调用");
    expect(call.actor).toEqual(actor);
    expect(call.input).toEqual({
      target: { kind: "project", projectId: workProjectId },
      assetId: "33333333-3333-4333-8333-333333333333",
      relativePath: "报表/Book1.xlsx",
      mimeType: "application/vnd.ms-excel",
      writeFingerprint: createHash("sha256")
        .update(Buffer.from("workbook-bytes"))
        .digest("hex"),
    });
    expect(Buffer.from(call.bytes).toString()).toBe("workbook-bytes");
  });

  it("save：没有本机接入凭据不写盘", async () => {
    const app = await fixture({ authenticated: false });
    const response = await app.inject({
      method: "post",
      url: "/api/work/host/save",
      payload: saveForm(),
    });
    expect(response.statusCode).toBe(401);
    expect(publishCalls).toHaveLength(0);
  });

  it("save：越出项目目录的路径要把服务原因原样说出来", async () => {
    const app = await fixture({
      projectFiles: {
        publish: async () => {
          throw new ProjectFileError(
            "invalid_path",
            "素材路径必须位于项目目录内，不能覆盖应用管理文件。",
            400,
          );
        },
      } as unknown as ProjectFileService,
    });
    const response = await app.inject({
      method: "post",
      url: "/api/work/host/save",
      payload: saveForm({ relativePath: "../outside.xlsx" }),
    });
    expect(response.statusCode).toBe(400);
    expect(
      (response.json() as { error: { message: string } }).error.message,
    ).toContain("必须位于项目目录内");
  });

  it("save：空内容与无效参数都如实拒绝，不落到磁盘", async () => {
    const app = await fixture({});
    const empty = await app.inject({
      method: "post",
      url: "/api/work/host/save",
      payload: saveForm({ content: "" }),
    });
    expect(empty.statusCode).toBe(400);
    const invalid = await app.inject({
      method: "post",
      url: "/api/work/host/save",
      payload: saveForm({ projectId: "not-a-uuid" }),
    });
    expect(invalid.statusCode).toBe(400);
    expect(publishCalls).toHaveLength(0);
  });
});
