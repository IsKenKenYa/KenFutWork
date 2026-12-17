import sharp from "sharp";
import { afterEach, describe, expect, it, vi } from "vitest";

import { OpenAIImageProvider } from "./openai-image.js";

/**
 * openai 图像适配器：编辑路径（S5 缝，inputImages → /images/edits multipart）
 * 与生成路径（行为不变回归）。抓包口径：stub 全局 fetch（openai SDK 走全局
 * fetch），断言「请求打到哪里、multipart 字段齐不齐」，不关心 SDK 内部。
 */

type Captured = {
  url: string;
  contentType: string;
  authorization: string | null;
  body: FormData | undefined;
  json: Record<string, unknown> | undefined;
};

function captureFetch(responds: Array<unknown>) {
  const requests: Captured[] = [];
  let index = 0;
  const stub = vi.fn(async (_input: unknown, init?: RequestInit) => {
    const rawBody = init?.body;
    const headers = new Headers(init?.headers);
    const request: Captured = {
      url: String(_input),
      contentType: String(headers.get("content-type") ?? ""),
      authorization: headers.get("authorization"),
      body: rawBody instanceof FormData ? rawBody : undefined,
      json: typeof rawBody === "string" ? JSON.parse(rawBody) : undefined,
    };
    requests.push(request);
    const payload = responds[Math.min(index, responds.length - 1)];
    index += 1;
    return new Response(JSON.stringify(payload), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  });
  vi.stubGlobal("fetch", stub);
  return requests;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

it("自定义网关模型的原生质量格式和像素在生成与编辑中一致发送", async () => {
  const requests = captureFetch([{ data: [{ b64_json: "aGk=" }] }]);
  const provider = new OpenAIImageProvider(
    "gateway-key",
    "https://gw.example/v1",
  );
  const params = {
    model: "gateway-custom-image-v2",
    prompt: "一只猫",
    width: 3072,
    height: 2048,
    aspectRatio: "1:1",
    quality: "cinematic",
    outputFormat: "jpg",
  } as const;

  const generated = await provider.generate(params);
  const edited = await provider.generate({
    ...params,
    inputImages: ["data:image/png;base64,aGk="],
  });

  expect(requests).toHaveLength(2);
  expect(requests[0]?.url).toBe("https://gw.example/v1/images/generations");
  expect(requests[0]?.json).toMatchObject({
    model: "gateway-custom-image-v2",
    size: "3072x2048",
    quality: "cinematic",
    output_format: "jpeg",
  });
  expect(requests[1]?.url).toBe("https://gw.example/v1/images/edits");
  const form = requests[1]?.body;
  expect(form).toBeInstanceOf(FormData);
  expect(form?.get("model")).toBe("gateway-custom-image-v2");
  expect(form?.get("size")).toBe("3072x2048");
  expect(form?.get("quality")).toBe("cinematic");
  expect(form?.get("output_format")).toBe("jpeg");
  expect(form?.get("image")).toBeInstanceOf(File);
  for (const image of [generated, edited]) {
    expect(image).toMatchObject({
      url: "data:image/jpeg;base64,aGk=",
      mimeType: "image/jpeg",
      width: 3072,
      height: 2048,
    });
  }
});

describe("OpenAIImageProvider（生成路径，行为不变回归）", () => {
  it("GPT官方别名使用标准横图与质量参数", async () => {
    const requests = captureFetch([{ data: [{ b64_json: "aGk=" }] }]);
    await new OpenAIImageProvider("key", "https://gw.example/v1").generate({
      model: "chatgpt-image-latest",
      prompt: "cat",
      aspectRatio: "16:9",
      quality: "hd",
    });
    expect(requests[0]?.json).toMatchObject({
      size: "1536x1024",
      quality: "medium",
    });
  });

  it("DALL-E沿用原请求形状，不接收GPT专用格式或质量", async () => {
    const requests = captureFetch([
      { data: [{ url: "https://cdn.example/image.png" }] },
    ]);
    const image = await new OpenAIImageProvider(
      "key",
      "https://gw.example/v1",
    ).generate({
      model: "dall-e-3",
      prompt: "cat",
      aspectRatio: "1:1",
      quality: "ultra",
      outputFormat: "webp",
    });
    expect(requests[0]?.json).toEqual({
      model: "dall-e-3",
      prompt: "cat",
      size: "1024x1024",
      n: 1,
    });
    expect(image.mimeType).toBe("image/png");
  });
  it("无参考图 → /images/generations，url 响应透传", async () => {
    const requests = captureFetch([
      { data: [{ url: "https://cdn.example/out.png" }] },
    ]);
    const provider = new OpenAIImageProvider("sk-key", "https://gw.example/v1");
    const image = await provider.generate({
      model: "gpt-image-1",
      prompt: "一只猫",
      aspectRatio: "16:9",
    });
    expect(requests).toHaveLength(1);
    expect(requests[0]?.url).toBe("https://gw.example/v1/images/generations");
    expect(requests[0]?.contentType).toBe("application/json");
    expect(image).toMatchObject({
      url: "https://cdn.example/out.png",
      mimeType: "image/png",
    });
  });

  it("响应无产物 → no_output", async () => {
    captureFetch([{ data: [{}] }]);
    const provider = new OpenAIImageProvider("sk-key", "https://gw.example/v1");
    await expect(
      provider.generate({ model: "m", prompt: "p", aspectRatio: "1:1" }),
    ).rejects.toMatchObject({ code: "no_output" });
  });

  it.each([
    ["1:1", "1024x1024", 1024, 1024],
    ["16:9", "1536x1024", 1536, 1024],
    ["9:16", "1024x1536", 1024, 1536],
  ])(
    "GPT Image %s 使用标准尺寸并接收 base64",
    async (aspectRatio, size, width, height) => {
      const requests = captureFetch([{ data: [{ b64_json: "aGk=" }] }]);
      const image = await new OpenAIImageProvider(
        "key",
        "https://gw.example/v1/",
      ).generate({
        model: "gpt-image-1.5",
        prompt: "cat",
        aspectRatio,
        quality: "ultra",
        outputFormat: "webp",
      });
      expect(requests[0]?.url).toBe("https://gw.example/v1/images/generations");
      expect(requests[0]?.json).toMatchObject({
        size,
        quality: "high",
        output_format: "webp",
      });
      expect(image).toEqual({
        url: "data:image/webp;base64,aGk=",
        mimeType: "image/webp",
        width,
        height,
      });
    },
  );
});

describe("OpenAIImageProvider（编辑路径 S5）", () => {
  it("带参考图 → /images/edits multipart：model/prompt/image 字段齐、凭证头不丢", async () => {
    const requests = captureFetch([
      { data: [{ url: "https://cdn.example/edited.png" }] },
    ]);
    const provider = new OpenAIImageProvider("sk-key", "https://gw.example/v1");
    const dataUrl = "data:image/png;base64,aGVsbG8=";
    const image = await provider.generate({
      model: "gpt-image-1",
      prompt: "把背景改成雪地",
      aspectRatio: "1:1",
      inputImages: [dataUrl],
    });
    expect(image.url).toBe("https://cdn.example/edited.png");
    const request = requests[0];
    expect(request?.url).toBe("https://gw.example/v1/images/edits");
    // content-type 由 fetch 运行时按 FormData 自动补（带 boundary），不在显式头里；
    // 凭证头必须显式在（自定义头在前、凭证在后的合并语义由 body 实例承担分界）
    expect(request?.authorization).toBe("Bearer sk-key");
    const form = request?.body;
    expect(form).toBeInstanceOf(FormData);
    expect(form?.get("model")).toBe("gpt-image-1");
    expect(form?.get("prompt")).toBe("把背景改成雪地");
    expect(form?.get("image")).not.toBeNull();
  });

  it("多张参考图逐张入 multipart；http URL 参考图先下载再上传", async () => {
    const requests: Captured[] = [];
    const download = vi.fn(
      async (_url: string) =>
        new Response(new Uint8Array([137, 80, 78, 71]), { status: 200 }),
    );
    const upload = vi.fn(
      async (_url: string) =>
        new Response(
          JSON.stringify({ data: [{ url: "https://cdn.example/e.png" }] }),
          { status: 200, headers: { "content-type": "application/json" } },
        ),
    );
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: unknown, init?: RequestInit) => {
        const url = String(input);
        if (url.startsWith("https://img.example/")) {
          return download(url);
        }
        const headers = new Headers(init?.headers);
        const request: Captured = {
          url,
          contentType: String(headers.get("content-type") ?? ""),
          authorization: headers.get("authorization"),
          body: init?.body instanceof FormData ? init.body : undefined,
          json: undefined,
        };
        requests.push(request);
        return upload(url);
      }),
    );

    const provider = new OpenAIImageProvider("sk-key", "https://gw.example/v1");
    await provider.generate({
      model: "gpt-image-1",
      prompt: "融合两张图",
      aspectRatio: "1:1",
      inputImages: ["https://img.example/a.png", "data:image/jpeg;base64,QQ=="],
    });
    expect(download).toHaveBeenCalledTimes(1);
    expect(requests).toHaveLength(1);
    expect(requests[0]?.url).toBe("https://gw.example/v1/images/edits");
    const form = requests[0]?.body;
    expect(form).toBeInstanceOf(FormData);
    expect(form?.getAll("image[]")).toHaveLength(2);
  });

  it("GPT编辑同样接收base64，格式/质量随multipart送达", async () => {
    const requests = captureFetch([{ data: [{ b64_json: "aGk=" }] }]);
    const image = await new OpenAIImageProvider(
      "key",
      "https://gw.example/v1/",
    ).generate({
      model: "gpt-image-1",
      prompt: "edit",
      aspectRatio: "9:16",
      inputImages: ["data:image/png;base64,aGk="],
      quality: "standard",
      outputFormat: "jpg",
    });
    expect(requests[0]?.url).toBe("https://gw.example/v1/images/edits");
    const form = requests[0]?.body;
    expect(form?.get("size")).toBe("1024x1536");
    expect(form?.get("quality")).toBe("low");
    expect(form?.get("output_format")).toBe("jpeg");
    expect(image).toMatchObject({
      url: "data:image/jpeg;base64,aGk=",
      mimeType: "image/jpeg",
      width: 1024,
      height: 1536,
    });
  });

  it("URL 参考图下载失败 → api_error 且可读", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("nope", { status: 404 })),
    );
    const provider = new OpenAIImageProvider("sk-key", "https://gw.example/v1");
    await expect(
      provider.generate({
        model: "gpt-image-1",
        prompt: "p",
        aspectRatio: "1:1",
        inputImages: ["https://img.example/missing.png"],
      }),
    ).rejects.toMatchObject({ code: "api_error" });
  });
});

it("429由共享Job引擎调度，SDK不在一次执行中隐式重发", async () => {
  const request = vi.fn(async () =>
    Response.json(
      { error: { code: "rate_limit_exceeded", message: "模拟限流" } },
      { status: 429, headers: { "Retry-After": "0.001" } },
    ),
  );
  vi.stubGlobal("fetch", request);
  await expect(
    new OpenAIImageProvider(
      "test-only",
      "https://controlled.invalid/v1",
    ).generate({ model: "gpt-image-1", prompt: "cat" }),
  ).rejects.toMatchObject({ code: "api_error" });
  expect(request).toHaveBeenCalledOnce();
});

it("带 maskUrl 编辑时将画布蒙版缩放到主图尺寸并转换 alpha（涂抹区透明、保留区不透明）", async () => {
  const basePng = await sharp({
    create: {
      width: 1024,
      height: 1024,
      channels: 3,
      background: { r: 20, g: 40, b: 60 },
    },
  })
    .png()
    .toBuffer();

  // 512x384 透明画布：左半区（x < 256）涂抹纯白不透明笔迹，右半区完全透明
  const strokeRaw = Buffer.alloc(512 * 384 * 4, 0);
  for (let y = 0; y < 384; y += 1) {
    for (let x = 0; x < 256; x += 1) {
      const idx = (y * 512 + x) * 4;
      strokeRaw[idx] = 255;
      strokeRaw[idx + 1] = 255;
      strokeRaw[idx + 2] = 255;
      strokeRaw[idx + 3] = 255;
    }
  }
  const maskPng = await sharp(strokeRaw, {
    raw: { width: 512, height: 384, channels: 4 },
  })
    .png()
    .toBuffer();

  const requests = captureFetch([
    { data: [{ b64_json: basePng.toString("base64") }] },
  ]);
  const provider = new OpenAIImageProvider("sk-key", "https://gw.example/v1");
  await provider.generate({
    model: "gpt-image-1",
    prompt: "只重绘左侧区域",
    inputImages: [`data:image/png;base64,${basePng.toString("base64")}`],
    maskUrl: `data:image/png;base64,${maskPng.toString("base64")}`,
    maskFormat: "canvas-strokes",
  });

  const form = requests[0]?.body;
  expect(form).toBeInstanceOf(FormData);
  const uploadedMask = form?.get("mask");
  expect(uploadedMask).toBeInstanceOf(File);
  const uploadedBuffer = Buffer.from(
    await (uploadedMask as File).arrayBuffer(),
  );
  const decoded = await sharp(uploadedBuffer)
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });

  expect(decoded.info.width).toBe(1024);
  expect(decoded.info.height).toBe(1024);
  expect(decoded.info.channels).toBe(4);

  // 左侧涂抹区像素 alpha === 0（允许重绘），右侧空白区像素 alpha === 255（保留）
  const paintedAlpha = decoded.data[(512 * 1024 + 128) * 4 + 3];
  const blankAlpha = decoded.data[(512 * 1024 + 896) * 4 + 3];
  expect(paintedAlpha).toBe(0);
  expect(blankAlpha).toBe(255);
});

it("带 1/2 通道灰度蒙版编辑时强制转为 4 通道 RGBA PNG 且正确映射全部像素 alpha", async () => {
  const basePng = await sharp({
    create: {
      width: 64,
      height: 64,
      channels: 3,
      background: { r: 10, g: 20, b: 30 },
    },
  })
    .png()
    .toBuffer();

  // 1 通道灰度 PNG（全像素不透明 alpha=255 -> 编辑输出应全部转为 alpha=0）
  const gray1Png = await sharp(Buffer.alloc(32 * 32, 200), {
    raw: { width: 32, height: 32, channels: 1 },
  })
    .toColourspace("b-w")
    .png()
    .toBuffer();

  // 2 通道灰度+Alpha PNG（左半区 alpha=255 涂抹，右半区 alpha=0 未涂抹）
  const grayAlphaRaw = Buffer.alloc(32 * 32 * 2, 0);
  for (let y = 0; y < 32; y += 1) {
    for (let x = 0; x < 32; x += 1) {
      const idx = (y * 32 + x) * 2;
      grayAlphaRaw[idx] = 255;
      grayAlphaRaw[idx + 1] = x < 16 ? 255 : 0;
    }
  }
  const gray2Png = await sharp(grayAlphaRaw, {
    raw: { width: 32, height: 32, channels: 2 },
  })
    .toColourspace("b-w")
    .png()
    .toBuffer();

  const requests = captureFetch([
    { data: [{ b64_json: basePng.toString("base64") }] },
    { data: [{ b64_json: basePng.toString("base64") }] },
  ]);
  const provider = new OpenAIImageProvider("sk-key", "https://gw.example/v1");

  await provider.generate({
    model: "gpt-image-1",
    prompt: "1通道灰度蒙版",
    inputImages: [`data:image/png;base64,${basePng.toString("base64")}`],
    maskUrl: `data:image/png;base64,${gray1Png.toString("base64")}`,
    maskFormat: "canvas-strokes",
  });
  await provider.generate({
    model: "gpt-image-1",
    prompt: "2通道灰度透明蒙版",
    inputImages: [`data:image/png;base64,${basePng.toString("base64")}`],
    maskUrl: `data:image/png;base64,${gray2Png.toString("base64")}`,
    maskFormat: "canvas-strokes",
  });

  const mask1File = requests[0]?.body?.get("mask") as File;
  const mask1Decoded = await sharp(Buffer.from(await mask1File.arrayBuffer()))
    .raw()
    .toBuffer({ resolveWithObject: true });
  expect(mask1Decoded.info.width).toBe(64);
  expect(mask1Decoded.info.height).toBe(64);
  expect(mask1Decoded.info.channels).toBe(4);
  // 第 0 个像素（索引 3）和后续像素均应正确映射为 0
  expect(mask1Decoded.data[3]).toBe(0);
  expect(mask1Decoded.data[(32 * 64 + 32) * 4 + 3]).toBe(0);

  const mask2File = requests[1]?.body?.get("mask") as File;
  const mask2Decoded = await sharp(Buffer.from(await mask2File.arrayBuffer()))
    .raw()
    .toBuffer({ resolveWithObject: true });
  expect(mask2Decoded.info.width).toBe(64);
  expect(mask2Decoded.info.height).toBe(64);
  expect(mask2Decoded.info.channels).toBe(4);
  // 第 0 个像素在左半区 -> alpha === 0；右侧像素（x=56）-> alpha === 255
  expect(mask2Decoded.data[3]).toBe(0);
  expect(mask2Decoded.data[(32 * 64 + 56) * 4 + 3]).toBe(255);
});

it("直连调用未标 canvas-strokes（缺省或 openai-alpha）时缩放对齐但不反转透明编辑区 alpha", async () => {
  const basePng = await sharp({
    create: {
      width: 64,
      height: 64,
      channels: 3,
      background: { r: 10, g: 20, b: 30 },
    },
  })
    .png()
    .toBuffer();

  // 32x32 原生 OpenAI 蒙版：左半区已为透明编辑区（alpha=0），右半区不透明保留区（alpha=255）
  const nativeRaw = Buffer.alloc(32 * 32 * 4, 255);
  for (let y = 0; y < 32; y += 1) {
    for (let x = 0; x < 16; x += 1) {
      nativeRaw[(y * 32 + x) * 4 + 3] = 0;
    }
  }
  const nativeMaskPng = await sharp(nativeRaw, {
    raw: { width: 32, height: 32, channels: 4 },
  })
    .png()
    .toBuffer();

  const requests = captureFetch([
    { data: [{ b64_json: basePng.toString("base64") }] },
    { data: [{ b64_json: basePng.toString("base64") }] },
  ]);
  const provider = new OpenAIImageProvider("sk-key", "https://gw.example/v1");

  await provider.generate({
    model: "gpt-image-1",
    prompt: "保留缺省 openai-alpha",
    inputImages: [`data:image/png;base64,${basePng.toString("base64")}`],
    maskUrl: `data:image/png;base64,${nativeMaskPng.toString("base64")}`,
  });
  await provider.generate({
    model: "gpt-image-1",
    prompt: "显式 openai-alpha",
    inputImages: [`data:image/png;base64,${basePng.toString("base64")}`],
    maskUrl: `data:image/png;base64,${nativeMaskPng.toString("base64")}`,
    maskFormat: "openai-alpha",
  });

  for (const req of requests) {
    const maskFile = req.body?.get("mask") as File;
    const decoded = await sharp(Buffer.from(await maskFile.arrayBuffer()))
      .raw()
      .toBuffer({ resolveWithObject: true });
    expect(decoded.info.width).toBe(64);
    expect(decoded.info.height).toBe(64);
    expect(decoded.info.channels).toBe(4);
    // 左半区（x=8）仍为 alpha === 0（编辑区），右半区（x=56）仍为 alpha === 255（保留区）
    expect(decoded.data[(32 * 64 + 8) * 4 + 3]).toBe(0);
    expect(decoded.data[(32 * 64 + 56) * 4 + 3]).toBe(255);
  }
});
