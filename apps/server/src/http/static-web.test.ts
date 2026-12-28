import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { brotliDecompressSync, gunzipSync } from "node:zlib";
import Fastify from "fastify";
import { afterEach, describe, expect, it } from "vitest";
import { registerStaticWebRoutes } from "./static-web.js";

/**
 * 静态托管只测「缓存头」这一件事——它出过两次真实事故：
 * ① 2026-09-20：WebView2 拿**页面 favicon** 当窗口/任务栏图标，而 favicon 走的是
 *    `max-age=86400`，换了图标要等一天才生效（exe 的图标全换了，任务栏还是老图）；
 * ② 2026-09-26：logo-mark.png 同样长缓存且 WebView2 缓存跨重装保留，新安装包里
 *    logo-mark 已换 80% 新版，应用内侧栏/加载页却还渲染旧裁边大图（用户看到
 *    「只有安装向导是对的」——向导位图嵌在安装器里没有缓存层）。
 */
describe("静态 UI 托管：缓存头", () => {
  const dirs: string[] = [];

  afterEach(async () => {
    await Promise.all(
      dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })),
    );
  });

  async function makeDist(): Promise<string> {
    const dir = await mkdtemp(join(tmpdir(), "kfw-web-"));
    dirs.push(dir);
    await writeFile(join(dir, "index.html"), "<!doctype html><html></html>");
    await writeFile(join(dir, "favicon.png"), "png-bytes");
    await writeFile(join(dir, "logo-mark.png"), "png-bytes");
    await writeFile(join(dir, "app-icon.png"), "png-bytes");
    await writeFile(join(dir, "app.js"), "console.log(1)");
    await writeFile(join(dir, "pdf.worker.mjs"), "export default 1;");
    return dir;
  }

  it("HTML、favicon 与换标链品牌图走 no-cache，其余静态资源照旧长缓存", async () => {
    const app = Fastify();
    registerStaticWebRoutes(app, { distDir: await makeDist() });

    const favicon = await app.inject({ method: "GET", url: "/favicon.png" });
    expect(favicon.statusCode).toBe(200);
    expect(favicon.headers["cache-control"]).toBe("no-cache");

    // 2026-09-26 事故回归锁：logo-mark 换标后应用内必须立即生效
    const logoMark = await app.inject({ method: "GET", url: "/logo-mark.png" });
    expect(logoMark.statusCode).toBe(200);
    expect(logoMark.headers["cache-control"]).toBe("no-cache");

    const appIcon = await app.inject({ method: "GET", url: "/app-icon.png" });
    expect(appIcon.headers["cache-control"]).toBe("no-cache");

    const script = await app.inject({ method: "GET", url: "/app.js" });
    expect(script.statusCode).toBe(200);
    expect(script.headers["cache-control"]).toBe("public, max-age=86400");

    const workerModule = await app.inject({
      method: "GET",
      url: "/pdf.worker.mjs",
    });
    expect(workerModule.statusCode).toBe(200);
    expect(workerModule.headers["content-type"]).toBe(
      "application/javascript; charset=utf-8",
    );

    const html = await app.inject({ method: "GET", url: "/" });
    expect(html.headers["cache-control"]).toBe("no-cache");

    await app.close();
  });

  it("/_next/static 走一年 immutable 缓存并支持 ETag/304；no-cache 资源改写后立即失效", async () => {
    const dir = await makeDist();
    await mkdir(join(dir, "_next", "static", "chunks"), { recursive: true });
    await writeFile(
      join(dir, "_next", "static", "chunks", "app-123456.js"),
      "console.log('chunk');",
    );

    const app = Fastify();
    registerStaticWebRoutes(app, { distDir: dir });

    const chunk = await app.inject({
      method: "GET",
      url: "/_next/static/chunks/app-123456.js",
    });
    expect(chunk.statusCode).toBe(200);
    expect(chunk.headers["cache-control"]).toBe(
      "public, max-age=31536000, immutable",
    );
    expect(chunk.headers.etag).toBeTruthy();

    const chunk304 = await app.inject({
      method: "GET",
      url: "/_next/static/chunks/app-123456.js",
      headers: { "if-none-match": String(chunk.headers.etag) },
    });
    expect(chunk304.statusCode).toBe(304);
    expect(chunk304.rawPayload.byteLength).toBe(0);

    const headChunk = await app.inject({
      method: "HEAD",
      url: "/_next/static/chunks/app-123456.js",
    });
    expect(headChunk.statusCode).toBe(200);
    expect(headChunk.rawPayload.byteLength).toBe(0);

    const firstLogo = await app.inject({
      method: "GET",
      url: "/logo-mark.png",
    });
    expect(firstLogo.statusCode).toBe(200);
    const logo304 = await app.inject({
      method: "GET",
      url: "/logo-mark.png",
      headers: { "if-none-match": String(firstLogo.headers.etag) },
    });
    expect(logo304.statusCode).toBe(304);

    // 换标后磁盘内容改变，no-cache 立即返回 200 与新内容
    await writeFile(join(dir, "logo-mark.png"), "updated-brand-logo-bytes");
    const updatedLogo = await app.inject({
      method: "GET",
      url: "/logo-mark.png",
      headers: { "if-none-match": String(firstLogo.headers.etag) },
    });
    expect(updatedLogo.statusCode).toBe(200);
    expect(updatedLogo.body).toBe("updated-brand-logo-bytes");
    expect(updatedLogo.headers.etag).not.toBe(firstLogo.headers.etag);

    // 路径穿越仍被拒绝
    const traversal = await app.inject({
      method: "GET",
      url: "/../secret.txt",
    });
    expect(traversal.statusCode).toBe(404);

    // 可压缩文本静态分片支持 br/gzip 协商、Vary 与压缩态 ETag/304
    const bigChunk = `export const payload = "${"a".repeat(4096)}";\n`;
    await writeFile(
      join(dir, "_next", "static", "chunks", "big-chunk.js"),
      bigChunk,
    );
    const brRes = await app.inject({
      method: "GET",
      url: "/_next/static/chunks/big-chunk.js",
      headers: { "accept-encoding": "gzip, br" },
    });
    expect(brRes.statusCode).toBe(200);
    expect(brRes.headers["content-encoding"]).toBe("br");
    expect(brRes.headers.vary).toBe("Accept-Encoding");
    expect(brRes.rawPayload.byteLength).toBeLessThan(bigChunk.length / 4);
    expect(brotliDecompressSync(brRes.rawPayload).toString("utf8")).toBe(
      bigChunk,
    );

    const br304 = await app.inject({
      method: "GET",
      url: "/_next/static/chunks/big-chunk.js",
      headers: {
        "accept-encoding": "br",
        "if-none-match": String(brRes.headers.etag),
      },
    });
    expect(br304.statusCode).toBe(304);

    const gzRes = await app.inject({
      method: "GET",
      url: "/_next/static/chunks/big-chunk.js",
      headers: { "accept-encoding": "br;q=0, gzip;q=0.8" },
    });
    expect(gzRes.statusCode).toBe(200);
    expect(gzRes.headers["content-encoding"]).toBe("gzip");
    expect(gunzipSync(gzRes.rawPayload).toString("utf8")).toBe(bigChunk);

    const rejectedRes = await app.inject({
      method: "GET",
      url: "/_next/static/chunks/big-chunk.js",
      headers: { "accept-encoding": "br;q=0, gzip;q=0" },
    });
    expect(rejectedRes.statusCode).toBe(200);
    expect(rejectedRes.headers["content-encoding"]).toBeUndefined();
    expect(rejectedRes.body).toBe(bigChunk);

    await app.close();
  });
});
