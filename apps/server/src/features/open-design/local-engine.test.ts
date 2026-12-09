import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import Fastify from "fastify";
import { unzipSync } from "fflate";
import { afterEach, describe, expect, it } from "vitest";
import { registerOpenDesignHostRoutes } from "../../http/open-design-host.js";
import {
  createLocalOpenDesignEngine,
  OPEN_DESIGN_LOCAL_INTERNAL_ORIGIN,
} from "./local-engine.js";
import { createOpenDesignTools } from "./tools.js";

const tempDirs: string[] = [];

function createTempDataDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "kfw-od-local-engine-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

describe("OpenDesign 本地原生画布引擎", () => {
  it("端到端支持建项目、写 HTML/二进制、版本历史恢复、重命名/复制/删除、归档与 ETag 静态预览", async () => {
    const dataDir = createTempDataDir();
    const mutations: Array<{ kind: string; projectId: string; file?: string }> =
      [];
    const engine = createLocalOpenDesignEngine({
      dataDir,
      previewTokenSecret: "test-local-preview-secret",
      onMutate: (event) => mutations.push(event),
    });

    const app = Fastify();
    await registerOpenDesignHostRoutes(app, {
      localAccess: {
        authenticate: async () => ({
          instanceId: "11111111-1111-4111-8111-111111111111",
          accessClientId: null,
        }),
      },
      frontendUrl: OPEN_DESIGN_LOCAL_INTERNAL_ORIGIN,
      fetchImpl: engine.fetch,
      localEngine: engine,
      configFrontendUrl: "",
      dataDir,
      secret: "test-local-preview-secret",
    });

    // 1. status 立即就绪且返回当前请求 origin；config 报 source=none（未配置外置覆盖）
    const statusRes = await app.inject({
      method: "GET",
      url: "/api/open-design/host/status",
      headers: { host: "127.0.0.1:43123" },
    });
    expect(statusRes.statusCode).toBe(200);
    expect(statusRes.json()).toEqual({
      enabled: true,
      frontendUrl: "http://127.0.0.1:43123",
      reasons: [],
    });

    const configRes = await app.inject({
      method: "GET",
      url: "/api/open-design/host/config",
    });
    expect(configRes.statusCode).toBe(200);
    expect(configRes.json().source).toBe("none");

    // 2. 新建画布并写入 2 个版本的 HTML + 1 张二进制 PNG
    const createRes = await app.inject({
      method: "POST",
      url: "/api/open-design/host/canvas",
      payload: { name: "本地首屏原型" },
    });
    expect(createRes.statusCode).toBe(200);
    const projectId = createRes.json().project.projectId as string;

    const htmlV1 =
      "<!doctype html><html><head><title>v1</title></head><body><h1>第一版</h1></body></html>";
    const writeV1 = await app.inject({
      method: "POST",
      url: "/api/open-design/host/file",
      payload: {
        projectId,
        name: "index.html",
        content: htmlV1,
        versionLabel: "初稿",
      },
    });
    expect(writeV1.statusCode).toBe(200);
    expect(writeV1.json().version.version).toBe(1);

    const htmlV2 =
      "<!doctype html><html><head><title>v2</title></head><body><h1>第二版</h1></body></html>";
    const writeV2 = await app.inject({
      method: "POST",
      url: "/api/open-design/host/file",
      payload: {
        projectId,
        name: "index.html",
        content: htmlV2,
        versionLabel: "修订",
      },
    });
    expect(writeV2.statusCode).toBe(200);
    expect(writeV2.json().version.version).toBe(2);

    const pngBytes = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 1, 2, 3]);
    const writePng = await app.inject({
      method: "POST",
      url: "/api/open-design/host/file",
      payload: {
        projectId,
        name: "assets/hero.png",
        content: pngBytes.toString("base64"),
        encoding: "base64",
      },
    });
    expect(writePng.statusCode).toBe(200);

    // 3. ?include=entry 单次请求聚合返回入口预览地址与正文
    const canvasRes = await app.inject({
      method: "GET",
      url: `/api/open-design/host/canvas/${encodeURIComponent(projectId)}?include=entry`,
    });
    expect(canvasRes.statusCode).toBe(200);
    const canvasBody = canvasRes.json();
    expect(canvasBody.entryFile).toBe("index.html");
    expect(canvasBody.entryText).toBe(htmlV2);
    expect(canvasBody.preview.iframeSandbox).toBe("allow-scripts allow-forms");
    expect(canvasBody.preview.opaqueOrigin).toBe(true);
    expect(canvasBody.preview.url).toContain(
      `/api/open-design/host/local-preview/${projectId}/`,
    );

    // 4. 浏览器静态预览路由：校验 HMAC 令牌、CSP 沙盒头、相对子资源加载与 ETag 304 缓存
    const previewRes = await app.inject({
      method: "GET",
      url: canvasBody.preview.url,
    });
    expect(previewRes.statusCode).toBe(200);
    expect(previewRes.body).toBe(htmlV2);
    expect(previewRes.headers["content-security-policy"]).toBe(
      "sandbox allow-scripts allow-forms",
    );
    expect(previewRes.headers["access-control-allow-origin"]).toBe("*");
    const etag = previewRes.headers.etag as string;
    expect(etag).toBeTruthy();

    const notModified = await app.inject({
      method: "GET",
      url: canvasBody.preview.url,
      headers: { "if-none-match": etag },
    });
    expect(notModified.statusCode).toBe(304);

    // 同项目的相对子资源（基于 <base href> 解析到同项目 token 下）可直接读取
    const baseDir = (canvasBody.preview.url as string).replace(/[^/]*$/u, "");
    const assetRes = await app.inject({
      method: "GET",
      url: `${baseDir}assets/hero.png`,
    });
    expect(assetRes.statusCode).toBe(200);
    expect(assetRes.headers["content-type"]).toBe("image/png");
    expect(Buffer.from(assetRes.rawPayload)).toEqual(pngBytes);

    // 错误令牌必须被 403 拒绝
    const forged = await app.inject({
      method: "GET",
      url: `/api/open-design/host/local-preview/${projectId}/00000000000000000000000000000000/index.html`,
    });
    expect(forged.statusCode).toBe(403);

    // 5. 版本列表、版本正文与恢复
    const versionsRes = await app.inject({
      method: "GET",
      url: `/api/open-design/host/versions?projectId=${encodeURIComponent(projectId)}&file=index.html`,
    });
    expect(versionsRes.statusCode).toBe(200);
    const versions = versionsRes.json().versions as Array<{
      id: string;
      version: number;
      current: boolean;
    }>;
    expect(versions.map((v) => v.version)).toEqual([2, 1]);
    expect(versions[0]?.current).toBe(true);
    expect(versions[1]?.current).toBe(false);

    const v1 = versions[1];
    expect(v1).toBeTruthy();
    if (!v1) throw new Error("expected version 1");
    const v1Content = await app.inject({
      method: "GET",
      url: `/api/open-design/host/version-content?projectId=${encodeURIComponent(projectId)}&file=index.html&versionId=${encodeURIComponent(v1.id)}`,
    });
    expect(v1Content.statusCode).toBe(200);
    expect(v1Content.json().text).toBe(htmlV1);

    const restoreRes = await app.inject({
      method: "POST",
      url: "/api/open-design/host/version-restore",
      payload: {
        projectId,
        file: "index.html",
        versionId: v1.id,
      },
    });
    expect(restoreRes.statusCode).toBe(200);

    const afterRestore = await app.inject({
      method: "GET",
      url: `/api/open-design/host/file-text?projectId=${encodeURIComponent(projectId)}&file=index.html`,
    });
    expect(afterRestore.json().text).toBe(htmlV1);

    // 6. 复制、重命名、ZIP 归档与删除
    const copyRes = await app.inject({
      method: "POST",
      url: "/api/open-design/host/file-copy",
      payload: { projectId, name: "index.html" },
    });
    expect(copyRes.statusCode).toBe(200);
    expect(copyRes.json().file.name).toBe("index-副本.html");

    const renameRes = await app.inject({
      method: "POST",
      url: "/api/open-design/host/file-rename",
      payload: { projectId, name: "index-副本.html", newName: "landing.html" },
    });
    expect(renameRes.statusCode).toBe(200);

    const archiveRes = await app.inject({
      method: "GET",
      url: `/api/open-design/host/archive?projectId=${encodeURIComponent(projectId)}`,
    });
    expect(archiveRes.statusCode).toBe(200);
    const unzipped = unzipSync(new Uint8Array(archiveRes.rawPayload));
    expect(Object.keys(unzipped).sort()).toEqual([
      "assets/hero.png",
      "index.html",
      "landing.html",
    ]);

    const deleteRes = await app.inject({
      method: "POST",
      url: "/api/open-design/host/file-delete",
      payload: { projectId, name: "landing.html" },
    });
    expect(deleteRes.statusCode).toBe(200);
    expect(mutations.length).toBeGreaterThanOrEqual(4);
  });

  it("严格拦截路径穿越与非法项目 id", async () => {
    const engine = createLocalOpenDesignEngine({
      dataDir: createTempDataDir(),
      previewTokenSecret: "secret",
    });

    const badProject = await engine.fetch(
      `${OPEN_DESIGN_LOCAL_INTERNAL_ORIGIN}/api/projects`,
      {
        method: "POST",
        body: JSON.stringify({ id: "../escape", name: "bad" }),
      },
    );
    expect(badProject.status).toBe(400);

    const created = await engine.fetch(
      `${OPEN_DESIGN_LOCAL_INTERNAL_ORIGIN}/api/projects`,
      {
        method: "POST",
        body: JSON.stringify({ id: "safe-proj-1", name: "safe" }),
      },
    );
    expect(created.status).toBe(201);

    for (const badName of [
      "../outside.html",
      "/etc/passwd",
      "C:\\Windows\\win.ini",
      "a/../../b.html",
      "bad\u0000name.html",
    ]) {
      const writeRes = await engine.fetch(
        `${OPEN_DESIGN_LOCAL_INTERNAL_ORIGIN}/api/projects/safe-proj-1/files`,
        {
          method: "POST",
          body: JSON.stringify({ name: badName, content: "x" }),
        },
      );
      expect(writeRes.status).toBe(400);
    }

    const token = engine.signPreviewToken("safe-proj-1");
    expect(
      engine.readPreviewFile({
        projectId: "safe-proj-1",
        token,
        relativePath: "../meta.json",
      }),
    ).toMatchObject({ ok: false, status: 400 });
  });

  it("支持本地 DESIGN.md 提取设计体系，且对话工具可直接读写画布文件", async () => {
    const engine = createLocalOpenDesignEngine({
      dataDir: createTempDataDir(),
      previewTokenSecret: "secret",
    });

    // 提取设计体系
    const extractRes = await engine.fetch(
      `${OPEN_DESIGN_LOCAL_INTERNAL_ORIGIN}/api/brands`,
      {
        method: "POST",
        body: JSON.stringify({
          designMd: "# 极简科技风\n使用 #0F172A 深蓝灰与 #38BDF8 冰蓝点缀。",
        }),
      },
    );
    expect(extractRes.status).toBe(202);
    const extracted = (await extractRes.json()) as {
      id: string;
      status: string;
      designSystemId: string;
    };
    expect(extracted.status).toBe("ready");

    const listDs = await engine.fetch(
      `${OPEN_DESIGN_LOCAL_INTERNAL_ORIGIN}/api/design-systems`,
    );
    const systems = (
      (await listDs.json()) as {
        designSystems: Array<{ id: string; title: string; swatches: string[] }>;
      }
    ).designSystems;
    const custom = systems.find((item) => item.id === extracted.designSystemId);
    expect(custom?.title).toBe("极简科技风");
    expect(custom?.swatches).toEqual(["#0F172A", "#38BDF8"]);

    // 对话工具闭环：建项目 → 写 HTML → 读 HTML
    const tools = createOpenDesignTools({
      frontendUrl: OPEN_DESIGN_LOCAL_INTERNAL_ORIGIN,
      fetchImpl: engine.fetch,
    });
    const runTool = async (name: string, args: Record<string, unknown>) => {
      const tool = tools.find((item) => item.name === name);
      if (!tool?.execute) throw new Error(`missing tool ${name}`);
      return tool.execute(args, {} as never);
    };
    const created = (await runTool("open_design_create_project", {
      name: "工具直写测试",
    })) as { structuredContent: { projectId: string } };
    const projectId = created.structuredContent.projectId;

    await runTool("open_design_write_file", {
      projectId,
      name: "index.html",
      content: "<!doctype html><html><body>Hello Local</body></html>",
      versionLabel: "AI 首次生成",
    });

    const read = (await runTool("open_design_read_file", {
      projectId,
      file: "index.html",
    })) as { structuredContent: { text: string } };
    expect(read.structuredContent.text).toContain("Hello Local");
  });
});
