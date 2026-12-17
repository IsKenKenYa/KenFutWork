import { createHash } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import {
  createServer,
  type IncomingMessage,
  type ServerResponse,
} from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mediaDriverVersionSchema } from "@kenfutwork/shared";
import { afterEach, describe, expect, it } from "vitest";
import { createLocalInstanceService } from "../local-instance/service.js";
import { createMediaDriverArtifacts } from "./artifacts.js";
import {
  createMediaDriverImageProvider,
  createMediaDriverVideoProvider,
} from "./driver-adapter.js";
import { previewMediaDriverSource } from "./preview.js";
import { executeMediaDriverMethod } from "./runner.js";
import { createMediaDriverService } from "./service.js";

const tempDirs: string[] = [];

afterEach(async () => {
  await Promise.all(
    tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })),
  );
});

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

  it("沙箱严格阻断 fetch / process.getBuiltinModule / 动态 import('node:http'|'node:net') 直连未授权本地端口", async () => {
    let unapprovedHits = 0;
    const unapproved = await startHttpServer((_req, res) => {
      unapprovedHits += 1;
      res.end("leaked");
    });
    const unapprovedUrl = new URL(unapproved.origin);
    const port = Number(unapprovedUrl.port);

    // 直接构造已编译驱动 JS（绕过 previewMediaDriverSource 的静态 import AST 检查），
    // 以在沙箱子进程内真实触发 sandbox-worker.mjs 的运行时拦截与 Node --permission 防护。
    const compiledCode = `
export async function submit(input) {
  const mode = input.parameters.mode;
  if (mode === "fetch") {
    await fetch("${unapproved.origin}/ping");
  }
  if (mode === "builtin_http") {
    const mod = process.getBuiltinModule("node:http");
    await new Promise((resolve, reject) => {
      const req = mod.get("${unapproved.origin}/ping", () => resolve());
      req.on("error", reject);
    });
  }
  if (mode === "dynamic_import_http") {
    const mod = await import("node:http");
    await new Promise((resolve, reject) => {
      const req = mod.get("${unapproved.origin}/ping", () => resolve());
      req.on("error", reject);
    });
  }
  if (mode === "dynamic_import_net") {
    const net = await import("node:net");
    await new Promise((resolve, reject) => {
      const sock = net.connect(${port}, "127.0.0.1", () => {
        sock.destroy();
        resolve();
      });
      sock.on("error", reject);
    });
  }
  if (mode === "websocket") {
    new WebSocket("ws://127.0.0.1:${port}");
  }
  return { state: "succeeded", outputs: [{ kind: "image", url: "https://cdn.example.test/ok.png", mimeType: "image/png" }] };
}
`;
    const compiledDigest = createHash("sha256")
      .update(compiledCode, "utf8")
      .digest("hex");

    const runEscape = (mode: string) =>
      executeMediaDriverMethod({
        compiledCode,
        compiledDigest,
        approvedOrigins: ["https://approved.example.test"],
        connectionValues: {},
        connectionSecrets: {},
        credentialOrigins: [],
        method: "submit",
        arg: {
          capability: "image",
          model: "m1",
          prompt: "test",
          count: 1,
          parameters: { mode },
          materials: [],
        },
      });

    await expect(runEscape("fetch")).rejects.toThrow("断网");
    await expect(runEscape("builtin_http")).rejects.toThrow("断网");
    await expect(runEscape("dynamic_import_http")).rejects.toThrow("断网");
    await expect(runEscape("dynamic_import_net")).rejects.toThrow("断网");
    await expect(runEscape("websocket")).rejects.toThrow("断网");
    expect(unapprovedHits).toBe(0);
  });

  it("沙箱限制单次执行的 host.request 请求次数上限", async () => {
    const server = await startHttpServer((_req, res) => {
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ ok: true }));
    });
    const source = `
export const manifest = {
  apiVersion: 1,
  id: "quota-test",
  version: "1.0.0",
  name: "请求计数上限",
  origins: ["${server.origin}"],
  connectionFields: [],
  models: [{ id: "m1", name: "M1", capability: "image", execution: "sync", parameters: [] }]
};
export async function submit(_input: any, host: any) {
  await host.request("${server.origin}/1");
  await host.request("${server.origin}/2");
  await host.request("${server.origin}/3");
  return { state: "succeeded", outputs: [{ kind: "image", url: "https://cdn.example.test/ok.png", mimeType: "image/png" }] };
}
`;
    const preview = await previewMediaDriverSource(source, {
      maxBytes: 1024 * 1024,
    });
    await expect(
      executeMediaDriverMethod({
        compiledCode: preview.compiledCode,
        compiledDigest: preview.compiledDigest,
        approvedOrigins: [server.origin],
        connectionValues: {},
        connectionSecrets: {},
        credentialOrigins: [],
        method: "submit",
        maxRequests: 2,
        arg: {
          capability: "image",
          model: "m1",
          prompt: "test",
          count: 1,
          parameters: {},
          materials: [],
        },
      }),
    ).rejects.toThrow("请求次数超过上限");
  });

  it("resolveFrozenExecution 读取 SettingsService 治理参数并限制 maxRequests 与 maxResponseBytes", async () => {
    const server = await startHttpServer((req, res) => {
      res.setHeader("content-type", "application/json");
      res.end(
        req.url === "/big"
          ? JSON.stringify({ payload: "x".repeat(4096) })
          : JSON.stringify({ ok: true }),
      );
    });
    const source = `
export const manifest = {
  apiVersion: 1,
  id: "gov-driver",
  version: "1.0.0",
  name: "治理测试驱动",
  origins: ["${server.origin}"],
  connectionFields: [],
  models: [{ id: "m1", name: "M1", capability: "image", execution: "sync", parameters: [] }]
};
export async function submit(input: any, host: any) {
  if (input.parameters?.mode === "many") {
    await host.request("${server.origin}/1");
    await host.request("${server.origin}/2");
  } else {
    await host.request("${server.origin}/big");
  }
  return { state: "succeeded", outputs: [{ kind: "image", url: "https://cdn.example.test/ok.png", mimeType: "image/png" }] };
}
`;
    const preview = await previewMediaDriverSource(source, {
      maxBytes: 1024 * 1024,
    });
    const dataDir = await mkdtemp(join(tmpdir(), "kfw-md-gov-"));
    tempDirs.push(dataDir);
    const instanceId = "instance-gov-1";
    const localInstance = createLocalInstanceService({
      repository: { ensure: async () => instanceId },
      dataDir,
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
      approvedOrigins: [server.origin],
      methods: preview.methods,
      createdAt: new Date().toISOString(),
    });
    const artifacts = createMediaDriverArtifacts(dataDir);
    const artifact = {
      format: 1 as const,
      driverId: "gov-driver",
      versionId: version.id,
    };
    await artifacts.prepare(
      artifact,
      { source, compiledCode: preview.compiledCode },
      AbortSignal.timeout(5_000),
    );
    await artifacts.finish(artifact);

    const service = createMediaDriverService({
      localInstance,
      settings: {
        getInstanceSettings: async () =>
          ({
            mediaDriverExecutionTimeoutMs: 10_000,
            mediaDriverRequestTimeoutMs: 5_000,
            mediaDriverMaxRequests: 1,
            mediaDriverMaxResponseBytes: 128,
          }) as never,
      } as never,
      repository: {
        version: async () => version,
      } as never,
    });

    const execCtxMaxBytes = await service.resolveFrozenExecution({
      instanceId,
      frozen: {
        driverId: "gov-driver",
        installationId: version.installationId,
        driverVersionId: version.id,
        compiledDigest: preview.compiledDigest,
        parameters: { mode: "big" },
      },
      modelId: "m1",
    });
    await expect(
      createMediaDriverImageProvider(execCtxMaxBytes).generate({
        prompt: "p",
        model: "m1",
        count: 1,
      }),
    ).rejects.toThrow(/超过.*上限|response|字节/i);

    const execCtxMaxReq = await service.resolveFrozenExecution({
      instanceId,
      frozen: {
        driverId: "gov-driver",
        installationId: version.installationId,
        driverVersionId: version.id,
        compiledDigest: preview.compiledDigest,
        parameters: { mode: "many" },
      },
      modelId: "m1",
    });
    await expect(
      createMediaDriverImageProvider(execCtxMaxReq).generate({
        prompt: "p",
        model: "m1",
        count: 1,
      }),
    ).rejects.toThrow("请求次数超过上限（1）");
  });
});
