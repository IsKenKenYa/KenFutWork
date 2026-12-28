import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Fastify from "fastify";
import { afterEach, describe, expect, it } from "vitest";
import { createLocalFsBlobStore } from "../features/blob/providers/local-fs.js";
import { registerBlobRoutes } from "./blobs.js";

describe("GET /api/blobs/:bucket/* 流式与 Range 206 支持", () => {
  const dirs: string[] = [];

  afterEach(async () => {
    await Promise.all(
      dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })),
    );
  });

  it("支持全量流式读取、Accept-Ranges、字节区间 206、后缀区间与越界 416", async () => {
    const rootDir = await mkdtemp(join(tmpdir(), "kfw-blobs-"));
    dirs.push(rootDir);
    await mkdir(join(rootDir, "project-assets"), { recursive: true });
    await writeFile(
      join(rootDir, "project-assets", "clip.mp4"),
      "0123456789abcdef",
    );

    const blob = createLocalFsBlobStore({
      rootDir,
      publicBaseUrl: "http://127.0.0.1/api/blobs",
      signingSecret: "test-blob-secret",
    });
    const app = Fastify();
    await registerBlobRoutes(app, {
      rootDir,
      signingSecret: "test-blob-secret",
      blob,
    });
    await app.ready();

    try {
      const full = await app.inject({
        method: "GET",
        url: "/api/blobs/project-assets/clip.mp4",
      });
      expect(full.statusCode).toBe(200);
      expect(full.headers["accept-ranges"]).toBe("bytes");
      expect(full.headers["content-type"]).toBe("video/mp4");
      expect(full.headers["content-length"]).toBe("16");
      expect(full.body).toBe("0123456789abcdef");

      const partial = await app.inject({
        method: "GET",
        url: "/api/blobs/project-assets/clip.mp4",
        headers: { range: "bytes=2-6" },
      });
      expect(partial.statusCode).toBe(206);
      expect(partial.headers["content-range"]).toBe("bytes 2-6/16");
      expect(partial.headers["content-length"]).toBe("5");
      expect(partial.body).toBe("23456");

      const suffix = await app.inject({
        method: "GET",
        url: "/api/blobs/project-assets/clip.mp4",
        headers: { range: "bytes=-4" },
      });
      expect(suffix.statusCode).toBe(206);
      expect(suffix.headers["content-range"]).toBe("bytes 12-15/16");
      expect(suffix.body).toBe("cdef");

      const invalid = await app.inject({
        method: "GET",
        url: "/api/blobs/project-assets/clip.mp4",
        headers: { range: "bytes=99-120" },
      });
      expect(invalid.statusCode).toBe(416);
      expect(invalid.headers["content-range"]).toBe("bytes */16");

      // 多段区间与携带 If-Range 时按 RFC 9110 回落完整 200
      const multiRange = await app.inject({
        method: "GET",
        url: "/api/blobs/project-assets/clip.mp4",
        headers: { range: "bytes=0-2, 4-6" },
      });
      expect(multiRange.statusCode).toBe(200);
      expect(multiRange.body).toBe("0123456789abcdef");

      const withIfRange = await app.inject({
        method: "GET",
        url: "/api/blobs/project-assets/clip.mp4",
        headers: { range: "bytes=0-3", "if-range": String(full.headers.etag) },
      });
      expect(withIfRange.statusCode).toBe(200);
      expect(withIfRange.body).toBe("0123456789abcdef");

      const cached = await app.inject({
        method: "GET",
        url: "/api/blobs/project-assets/clip.mp4",
        headers: { "if-none-match": String(full.headers.etag) },
      });
      expect(cached.statusCode).toBe(304);
    } finally {
      await app.close();
    }
  });
});
