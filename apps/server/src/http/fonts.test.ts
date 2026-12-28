import Fastify from "fastify";
import { describe, expect, it } from "vitest";

import { loadServerEnv } from "../config/env.js";
import { registerFontsRoutes } from "./fonts.js";

describe("GET /api/fonts", () => {
  it("返回 Cache-Control 与 ETag，并支持 If-None-Match 304 协商", async () => {
    const app = Fastify();
    registerFontsRoutes(app, {
      env: loadServerEnv({}, {}),
    });
    await app.ready();
    try {
      const first = await app.inject({ method: "GET", url: "/api/fonts" });
      expect(first.statusCode).toBe(200);
      expect(first.headers["cache-control"]).toBe("public, max-age=3600");
      const etag = first.headers.etag;
      expect(typeof etag).toBe("string");
      expect(first.json()).toEqual({ fonts: [] });

      const cached = await app.inject({
        method: "GET",
        url: "/api/fonts",
        headers: { "if-none-match": String(etag) },
      });
      expect(cached.statusCode).toBe(304);
      expect(cached.body).toBe("");
    } finally {
      await app.close();
    }
  });
});
