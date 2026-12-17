import {
  createServer,
  type IncomingMessage,
  type ServerResponse,
} from "node:http";
import { mediaDriverVersionSchema } from "@kenfutwork/shared";
import { afterEach, describe, expect, it } from "vitest";
import {
  createMediaDriverImageProvider,
  createMediaDriverVideoProvider,
} from "./driver-adapter.js";
import { previewMediaDriverSource } from "./preview.js";
import { executeMediaDriverMethod } from "./runner.js";

const servers: Array<ReturnType<typeof createServer>> = [];

afterEach(async () => {
  await Promise.all(
    servers.splice(0).map(
      (server) =>
        new Promise<void>((resolve, reject) => {
          server.close((err) => (err ? reject(err) : resolve()));
        }),
    ),
  );
});

async function startHttpServer(
  handler: (req: IncomingMessage, res: ServerResponse) => void | Promise<void>,
): Promise<{ origin: string }> {
  const server = createServer((req, res) => {
    void handler(req, res);
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const addr = server.address();
  if (!addr || typeof addr === "string") throw new Error("Server failed");
  return { origin: `http://127.0.0.1:${addr.port}` };
}

describe("media-drivers 隔离执行与适配器桥接", () => {
  it("沙箱子进程禁止直连网络与未授权 origin，仅对 credentialOrigins 注入密钥并拦截跨源重定向密钥泄漏", async () => {
    const receivedAuth: Array<{ path: string; auth?: string }> = [];
    const second = await startHttpServer((req, res) => {
      receivedAuth.push({
        path: `second:${req.url ?? "/"}`,
        ...(req.headers.authorization
          ? { auth: req.headers.authorization }
          : {}),
      });
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ ok: true }));
    });
    const first = await startHttpServer((req, res) => {
      receivedAuth.push({
        path: `first:${req.url ?? "/"}`,
        ...(req.headers.authorization
          ? { auth: req.headers.authorization }
          : {}),
      });
      if (req.url === "/redirect-second") {
        res.statusCode = 302;
        res.setHeader("location", `${second.origin}/landed`);
        res.end();
        return;
      }
      if (req.url === "/redirect-evil") {
        res.statusCode = 302;
        res.setHeader("location", "https://unapproved.example.test/steal");
        res.end();
        return;
      }
      res.setHeader("content-type", "application/json");
      res.end(
        JSON.stringify({ ok: true, gotSecret: req.headers.authorization }),
      );
    });

    const source = `
export const manifest = {
  apiVersion: 1,
  id: "sandbox-test",
  version: "1.0.0",
  name: "沙箱测试",
  origins: ["${first.origin}", "${second.origin}"],
  connectionFields: [{ key: "apiKey", label: "Key", secret: true }],
  models: [{ id: "m1", name: "M1", capability: "image", execution: "sync", parameters: [] }]
};
export async function submit(input: { parameters: { mode?: string } }, host: any) {
  const mode = input.parameters.mode;
  if (mode === "direct_fetch") {
    await fetch("${first.origin}/ping");
  }
  if (mode === "unapproved_origin") {
    await host.request("https://evil.example.test/leak");
  }
  if (mode === "secret_on_non_credential_origin") {
    await host.request("${second.origin}/leak", { auth: { key: "apiKey" } });
  }
  if (mode === "redirect_unapproved") {
    await host.request("${first.origin}/redirect-evil");
  }
  if (mode === "redirect_strip_secret") {
    const res = await host.request("${first.origin}/redirect-second", { auth: { key: "apiKey" } });
    return { state: "succeeded", outputs: [{ kind: "image", url: "https://cdn.example.test/a.png", mimeType: "image/png" }] };
  }
  if (mode === "read_material") {
    const mat = await host.readMaterial("image_0");
    return { state: "succeeded", outputs: [{ kind: "image", url: mat.dataUrl, mimeType: mat.mimeType }] };
  }
  const ok = await (await host.request("${first.origin}/ok", { auth: { key: "apiKey" } })).json();
  return { state: "succeeded", outputs: [{ kind: "image", url: "data:text/plain;base64," + Buffer.from(JSON.stringify(ok)).toString("base64"), mimeType: "image/png" }] };
}
`;
    const preview = await previewMediaDriverSource(source, {
      maxBytes: 1024 * 1024,
    });

    const runMode = (mode: string) =>
      executeMediaDriverMethod({
        compiledCode: preview.compiledCode,
        compiledDigest: preview.compiledDigest,
        approvedOrigins: [first.origin, second.origin],
        connectionValues: {},
        connectionSecrets: { apiKey: "TOP_SECRET_VALUE" },
        credentialOrigins: [first.origin],
        materials: [
          {
            id: "image_0",
            kind: "image",
            role: "reference",
            source: "data:image/png;base64,AQID",
          },
        ],
        method: "submit",
        arg: {
          capability: "image",
          model: "m1",
          prompt: "test",
          count: 1,
          parameters: { mode },
          materials: [{ id: "image_0", kind: "image", role: "reference" }],
        },
      });

    await expect(runMode("direct_fetch")).rejects.toThrow("断网");
    await expect(runMode("unapproved_origin")).rejects.toThrow("白名单");
    await expect(runMode("secret_on_non_credential_origin")).rejects.toThrow(
      "credentialOrigins",
    );
    await expect(runMode("redirect_unapproved")).rejects.toThrow("重定向目标");

    receivedAuth.length = 0;
    await runMode("redirect_strip_secret");
    expect(receivedAuth).toEqual([
      { path: "first:/redirect-second", auth: "Bearer TOP_SECRET_VALUE" },
      { path: "second:/landed" },
    ]);

    const matRes = await runMode("read_material");
    expect(matRes).toMatchObject({
      state: "succeeded",
      outputs: [{ url: "data:image/png;base64,AQID" }],
    });
  });

  it("driver-adapter 支持图片异步 submit/query/cancel 与视频同步提交", async () => {
    let pollCount = 0;
    let canceledId = "";
    const server = await startHttpServer(async (req, res) => {
      res.setHeader("content-type", "application/json");
      if (req.url === "/submit-img") {
        res.end(JSON.stringify({ jobId: "drv-job-1" }));
        return;
      }
      if (req.url === "/query-img") {
        pollCount += 1;
        res.end(
          JSON.stringify(
            pollCount === 1
              ? { done: false }
              : { done: true, url: "https://cdn.example.test/final.png" },
          ),
        );
        return;
      }
      if (req.url === "/cancel-img") {
        let body = "";
        for await (const c of req) body += String(c);
        canceledId = JSON.parse(body).jobId;
        res.end(JSON.stringify({ ok: true }));
        return;
      }
      res.end(
        JSON.stringify({ videoUrl: "https://cdn.example.test/final.mp4" }),
      );
    });

    const source = `
export const manifest = {
  apiVersion: 1,
  id: "full-driver",
  version: "1.0.0",
  name: "全功能驱动",
  origins: ["${server.origin}"],
  connectionFields: [],
  models: [
    { id: "img-async", name: "异步图", capability: "image", execution: "async", imageGeneration: { maxOutputs: 2 }, parameters: [] },
    { id: "vid-sync", name: "同步视频", capability: "video", execution: "sync", parameters: [] }
  ]
};
export async function submit(input: any, host: any) {
  if (input.capability === "image") {
    const res = await (await host.request("${server.origin}/submit-img", { method: "POST" })).json();
    return { state: "pending", handle: { id: res.jobId } };
  }
  const res = await (await host.request("${server.origin}/submit-vid", { method: "POST" })).json();
  return { state: "succeeded", outputs: [{ kind: "video", url: res.videoUrl, mimeType: "video/mp4", durationSeconds: 4 }] };
}
export async function query(handle: any, host: any) {
  const res = await (await host.request("${server.origin}/query-img")).json();
  if (!res.done) return { state: "pending" };
  return { state: "succeeded", outputs: [{ kind: "image", url: res.url, mimeType: "image/png", width: 512, height: 512 }] };
}
export async function cancel(handle: any, host: any) {
  await host.request("${server.origin}/cancel-img", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jobId: handle.id })
  });
}
`;
    const preview = await previewMediaDriverSource(source, {
      maxBytes: 1024 * 1024,
    });
    const version = mediaDriverVersionSchema.parse({
      id: "11111111-1111-4111-8111-111111111111",
      installationId: "22222222-2222-4222-8222-222222222222",
      generation: 1,
      revision: 1,
      sourceDigest: preview.sourceDigest,
      compiledDigest: preview.compiledDigest,
      sourceBytes: preview.sourceBytes,
      manifest: preview.manifest,
      methods: preview.methods,
      approvedOrigins: [server.origin],
      createdAt: "2026-01-01T00:00:00.000Z",
    });

    const imgProvider = createMediaDriverImageProvider({
      driverId: "full-driver",
      installationId: version.installationId,
      version,
      compiledCode: preview.compiledCode,
      connectionValues: {},
      connectionSecrets: {},
      credentialOrigins: [],
      frozenParameters: {},
      modelId: "img-async",
    });
    const started = await imgProvider.startAsync?.({
      prompt: "猫",
      model: "img-async",
      count: 1,
    });
    if (!started) throw new Error("startAsync unavailable");
    expect(await imgProvider.pollAsync?.(started.providerJobId)).toEqual({
      state: "in_progress",
    });
    expect(await imgProvider.pollAsync?.(started.providerJobId)).toEqual({
      state: "succeeded",
      images: [
        {
          url: "https://cdn.example.test/final.png",
          mimeType: "image/png",
          width: 512,
          height: 512,
        },
      ],
    });
    await imgProvider.cancelAsync?.(started.providerJobId);
    expect(canceledId).toBe("drv-job-1");

    const vidProvider = createMediaDriverVideoProvider({
      driverId: "full-driver",
      installationId: version.installationId,
      version,
      compiledCode: preview.compiledCode,
      connectionValues: {},
      connectionSecrets: {},
      credentialOrigins: [],
      frozenParameters: {},
      modelId: "vid-sync",
    });
    expect(
      await vidProvider.generate({ prompt: "狗", model: "vid-sync" }),
    ).toEqual({
      url: "https://cdn.example.test/final.mp4",
      mimeType: "video/mp4",
      width: 0,
      height: 0,
      durationSeconds: 4,
    });
  });
});
