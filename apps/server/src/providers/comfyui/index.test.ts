import { createServer, type IncomingMessage } from "node:http";
import { afterEach, describe, expect, it } from "vitest";
import {
  createInstanceImageProvider,
  createInstanceVideoProvider,
} from "./index.js";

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

async function readBody(req: IncomingMessage): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  return Buffer.concat(chunks);
}

async function startComfyStub() {
  const requests: Array<{
    method: string;
    url: string;
    authorization?: string;
    customHeader?: string;
    bodyText: string;
  }> = [];
  let state: "queued" | "running" | "succeeded" | "error" = "queued";
  let uploadedName = "uploaded-ref.png";
  const pngBytes = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const mp4Bytes = Buffer.from("ftypmp42");

  const server = createServer(async (req, res) => {
    const body = await readBody(req);
    requests.push({
      method: req.method ?? "GET",
      url: req.url ?? "/",
      ...(req.headers.authorization
        ? { authorization: req.headers.authorization }
        : {}),
      ...(typeof req.headers["x-comfy-client"] === "string"
        ? { customHeader: req.headers["x-comfy-client"] }
        : {}),
      bodyText: body.toString("utf8"),
    });

    if (req.method === "POST" && req.url === "/upload/image") {
      res.setHeader("content-type", "application/json");
      res.end(
        JSON.stringify({
          name: uploadedName,
          subfolder: "refs",
          type: "input",
        }),
      );
      return;
    }

    if (req.method === "POST" && req.url === "/prompt") {
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ prompt_id: "prompt-123" }));
      return;
    }

    if (req.method === "GET" && req.url === "/history/prompt-123") {
      res.setHeader("content-type", "application/json");
      if (state === "queued" || state === "running") {
        res.end(JSON.stringify({}));
        return;
      }
      if (state === "error") {
        res.end(
          JSON.stringify({
            "prompt-123": {
              status: {
                status_str: "error",
                messages: [
                  [
                    "execution_error",
                    { exception_message: "CUDA out of memory" },
                  ],
                ],
              },
            },
          }),
        );
        return;
      }
      res.end(
        JSON.stringify({
          "prompt-123": {
            status: { status_str: "success", completed: true },
            outputs: {
              "7": {
                images: [
                  { filename: "out_0001.png", subfolder: "", type: "output" },
                ],
                videos: [
                  { filename: "out_0001.mp4", subfolder: "", type: "output" },
                ],
              },
            },
          },
        }),
      );
      return;
    }

    if (req.method === "GET" && req.url === "/queue") {
      res.setHeader("content-type", "application/json");
      res.end(
        JSON.stringify({
          queue_running: state === "running" ? [[0, "prompt-123"]] : [],
          queue_pending: state === "queued" ? [[1, "prompt-123"]] : [],
        }),
      );
      return;
    }

    if (
      req.method === "POST" &&
      (req.url === "/queue" || req.url === "/interrupt")
    ) {
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ ok: true }));
      return;
    }

    if (req.method === "GET" && req.url?.startsWith("/view?")) {
      const parsed = new URL(`http://127.0.0.1${req.url}`);
      const filename = parsed.searchParams.get("filename") ?? "";
      if (filename.endsWith(".mp4")) {
        res.setHeader("content-type", "video/mp4");
        res.end(mp4Bytes);
        return;
      }
      res.setHeader("content-type", "image/png");
      res.end(pngBytes);
      return;
    }

    res.statusCode = 404;
    res.end("not found");
  });

  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") {
    throw new Error("Stub server missing port");
  }

  return {
    baseUrl: `http://127.0.0.1:${address.port}`,
    requests,
    pngBytes,
    mp4Bytes,
    setState(next: typeof state) {
      state = next;
    },
    setUploadedName(name: string) {
      uploadedName = name;
    },
  };
}

describe("ComfyUI 线协议适配器", () => {
  it("ComfyUI 已断开时，取消请求不能报告已发送", async () => {
    const server = createServer();
    await new Promise<void>((resolve) =>
      server.listen(0, "127.0.0.1", resolve),
    );
    const address = server.address();
    await server[Symbol.asyncDispose]();
    if (!address || typeof address === "string")
      throw new Error("缺少测试端口");
    const provider = createInstanceImageProvider({
      credentials: { apiKey: "", baseUrl: `http://127.0.0.1:${address.port}` },
      models: [],
    });
    await expect(provider.cancelAsync?.("offline")).rejects.toMatchObject({
      cause: { code: "ECONNREFUSED" },
    });
  });

  it("支持图片生成：上传参考图、自定义工作流占位符注入、异步轮询与产物下载", async () => {
    const stub = await startComfyStub();
    const provider = createInstanceImageProvider({
      credentials: {
        apiKey: "comfy-token",
        baseUrl: stub.baseUrl,
        headers: { "X-Comfy-Client": "kenfutwork-test" },
      },
      models: [
        {
          id: "flux-dev",
          name: "Flux Dev",
          extraBody: {
            workflow: {
              "10": {
                class_type: "CLIPTextEncode",
                inputs: { text: "{{prompt}}" },
              },
              "11": {
                class_type: "LoadImage",
                inputs: { image: "{{input_image}}" },
              },
              "12": {
                class_type: "EmptyLatentImage",
                inputs: {
                  width: "{{width}}",
                  height: "{{height}}",
                  batch_size: "{{batch_size}}",
                },
              },
            },
          },
        },
      ],
    });

    const prepared = await provider.prepareInputs?.({
      prompt: "赛博朋克雨夜猫",
      model: "flux-dev",
      aspectRatio: "16:9",
      count: 2,
      inputImages: [
        `data:image/png;base64,${Buffer.from([1, 2, 3]).toString("base64")}`,
      ],
    });
    if (!prepared) throw new Error("prepareInputs unavailable");
    expect(prepared.inputImages).toEqual(["refs/uploaded-ref.png"]);

    const started = await provider.startAsync?.(prepared);
    expect(started?.providerJobId).toBe("prompt-123");

    const promptReq = stub.requests.find((r) => r.url === "/prompt");
    expect(promptReq?.authorization).toBe("Bearer comfy-token");
    expect(promptReq?.customHeader).toBe("kenfutwork-test");
    const submitted = JSON.parse(promptReq?.bodyText ?? "{}") as {
      prompt: Record<string, { inputs: Record<string, unknown> }>;
    };
    expect(submitted.prompt["10"]?.inputs.text).toBe("赛博朋克雨夜猫");
    expect(submitted.prompt["11"]?.inputs.image).toBe("refs/uploaded-ref.png");
    expect(submitted.prompt["12"]?.inputs).toEqual({
      width: 1280,
      height: 720,
      batch_size: 2,
    });

    expect(await provider.pollAsync?.("prompt-123")).toEqual({
      state: "in_progress",
    });

    stub.setState("succeeded");
    const done = await provider.pollAsync?.("prompt-123");
    expect(done?.state).toBe("succeeded");
    if (done?.state === "succeeded") {
      expect(done.images).toHaveLength(1);
      expect(done.images[0]?.mimeType).toBe("image/png");
      expect(done.images[0]?.url).toBe(
        `data:image/png;base64,${stub.pngBytes.toString("base64")}`,
      );
    }
  });

  it("支持默认工作流视频生成、错误传播与运行中取消", async () => {
    const stub = await startComfyStub();
    const provider = createInstanceVideoProvider({
      credentials: {
        apiKey: "none",
        baseUrl: stub.baseUrl,
      },
      models: [{ id: "svd_xt.safetensors", name: "SVD XT" }],
    });

    const started = await provider.startAsync?.({
      prompt: "海浪拍打礁石",
      model: "svd_xt.safetensors",
      resolution: "720p",
      aspectRatio: "16:9",
      duration: 2,
    });
    const providerJobId = started?.providerJobId ?? "";
    expect(providerJobId).toBe("prompt-123");

    const promptReq = stub.requests.find((r) => r.url === "/prompt");
    expect(promptReq?.authorization).toBeUndefined();

    stub.setState("running");
    await provider.cancelAsync?.(providerJobId);
    expect(
      stub.requests.some((r) => r.url === "/queue" && r.method === "POST"),
    ).toBe(true);
    expect(stub.requests.some((r) => r.url === "/interrupt")).toBe(true);

    stub.setState("error");
    const failed = await provider.pollAsync?.(providerJobId);
    expect(failed).toEqual({
      state: "failed",
      errorMessage: "CUDA out of memory",
    });

    stub.setState("succeeded");
    const done = await provider.pollAsync?.(providerJobId);
    expect(done).toEqual({
      state: "succeeded",
      videoUrl: `data:video/mp4;base64,${stub.mp4Bytes.toString("base64")}`,
    });
  });

  it("遵循 DEC-18 治理覆盖：超过 comfyuiMaxOutputBytes 拒绝下载，超时受 comfyuiRequestTimeoutMs 约束", async () => {
    const stub = await startComfyStub();
    stub.setState("succeeded");

    const sizeLimited = createInstanceImageProvider({
      credentials: { apiKey: "none", baseUrl: stub.baseUrl },
      models: [{ id: "m1", name: "M1" }],
      comfyuiMaxOutputBytes: 4,
    });
    await expect(sizeLimited.pollAsync?.("prompt-123")).rejects.toThrow(
      /超过 4B 上限/,
    );

    const slowServer = createServer(async (req, res) => {
      if (req.url === "/prompt") {
        await new Promise((r) => setTimeout(r, 150));
        res.setHeader("content-type", "application/json");
        res.end(JSON.stringify({ prompt_id: "slow-1" }));
      }
    });
    servers.push(slowServer);
    await new Promise<void>((resolve) =>
      slowServer.listen(0, "127.0.0.1", resolve),
    );
    const addr = slowServer.address();
    if (!addr || typeof addr === "string") throw new Error("Server failed");

    const timeoutLimited = createInstanceImageProvider({
      credentials: {
        apiKey: "none",
        baseUrl: `http://127.0.0.1:${addr.port}`,
      },
      models: [{ id: "m1", name: "M1" }],
      comfyuiRequestTimeoutMs: 40,
    });
    await expect(
      timeoutLimited.startAsync?.({
        prompt: "slow",
        model: "m1",
        count: 1,
      }),
    ).rejects.toThrow();
  });
});
