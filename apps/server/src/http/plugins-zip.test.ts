import { randomBytes } from "node:crypto";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import path from "node:path";
import multipart from "@fastify/multipart";
import { instanceSettingsSchema } from "@kenfutwork/shared";
import Fastify from "fastify";
import { zipSync } from "fflate";
import { afterEach, describe, expect, it } from "vitest";
import type { LocalActor } from "../features/local-instance/types.js";
import { createPluginRegistryService } from "../features/plugins/plugin-registry-service.js";
import { rarFixture, tarArchiveOf } from "../utils/archive-test.fixture.js";
import { registerPluginRoutes } from "./plugins.js";

const SCRATCH_ROOT = path.resolve(process.cwd(), "..", "..", ".scratch");
const ACTOR: LocalActor = Object.freeze({
  instanceId: "00000000-0000-4000-8000-0000000000a1",
  accessClientId: null,
});
const encoder = new TextEncoder();
const BOUNDARY = "----kfw-plugin-zip-test";

const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

function zipOf(files: Record<string, string | Uint8Array>): Buffer {
  return Buffer.from(
    zipSync(
      Object.fromEntries(
        Object.entries(files).map(([name, content]) => [
          name,
          typeof content === "string" ? encoder.encode(content) : content,
        ]),
      ),
    ),
  );
}

function multipartZip(
  fileName: string,
  content: Buffer,
  contentType = "application/zip",
) {
  return {
    payload: Buffer.concat([
      Buffer.from(
        `--${BOUNDARY}\r\nContent-Disposition: form-data; name="file"; filename="${fileName}"\r\nContent-Type: ${contentType}\r\n\r\n`,
      ),
      content,
      Buffer.from(`\r\n--${BOUNDARY}--\r\n`),
    ]),
    contentType: `multipart/form-data; boundary=${BOUNDARY}`,
  };
}

function validPluginFiles(root = ""): Record<string, string> {
  const prefix = root ? `${root}/` : "";
  return {
    [`${prefix}package.json`]: JSON.stringify({
      name: "zip-http-probe",
      version: "1.0.0",
      description: "ZIP 安装探测",
      kenfutwork: {
        bundle: { patch: "./cordis.patch.yml" },
        title: "ZIP 安装探测",
      },
    }),
    [`${prefix}cordis.patch.yml`]:
      "- insert:\n    - id: zip-http-probe\n      name: zip-http-probe\n",
    [`${prefix}README.md`]: "# ZIP 安装探测\n",
  };
}

function incompatiblePluginFiles(): Record<string, string> {
  return {
    "package.json": JSON.stringify({
      name: "zip-http-blocked",
      version: "1.0.0",
      type: "module",
      main: "index.js",
      kenfutwork: { bundle: { patch: "./cordis.patch.yml" } },
    }),
    "cordis.patch.yml":
      "- insert:\n    - id: zip-http-blocked\n      name: zip-http-blocked\n      inject: [llm]\n",
    "index.js": "export const inject = ['llm'];\nexport function apply() {}\n",
  };
}

async function fixture(
  options: { maxBytes?: number; unauthenticated?: boolean } = {},
) {
  await mkdir(SCRATCH_ROOT, { recursive: true });
  const pluginsDir = await mkdtemp(path.join(SCRATCH_ROOT, "plugin-zip-http-"));
  const service = createPluginRegistryService({
    pluginsDir,
    tools: {} as never,
    subscribe: () => () => {},
    hostNodeMajor: 22,
    builtinCatalog: [],
    storage: {
      async get() {
        return null;
      },
      async set() {},
      async remove() {
        return false;
      },
      async keys() {
        return [];
      },
      async purgePlugin() {
        return 0;
      },
    },
  });
  const settings = {
    ...instanceSettingsSchema.parse({ defaultModel: "" }),
    ...(options.maxBytes ? { pluginZipMaxBytes: options.maxBytes } : {}),
  };
  const app = Fastify();
  await app.register(multipart, { limits: { fileSize: 10 * 1024 * 1024 } });
  await registerPluginRoutes(app, {
    localAccess: {
      authenticate: async () => (options.unauthenticated ? null : ACTOR),
    } as never,
    registry: service,
    canvasRepository: {} as never,
    projects: {} as never,
    executionScopes: {} as never,
    localInstance: {
      resolve: async () => ({ instanceId: ACTOR.instanceId }),
    } as never,
    settings: { getInstanceSettings: async () => settings } as never,
  });
  cleanups.push(async () => {
    await app.close();
    await service.shutdown();
    await rm(pluginsDir, { recursive: true, force: true });
  });
  return { app, service, pluginsDir };
}

async function postZip(
  app: Awaited<ReturnType<typeof fixture>>["app"],
  route: "inspect-zip" | "install-zip",
  content: Buffer,
  fileName = "plugin.zip",
  fileContentType = "application/zip",
) {
  const { payload, contentType } = multipartZip(
    fileName,
    content,
    fileContentType,
  );
  return app.inject({
    method: "post",
    path: `/api/plugins/${route}`,
    headers: { "content-type": contentType },
    payload,
  });
}

describe("插件 ZIP 上传检查与安装路由", () => {
  it("无本机接入凭据两个端点均 401", async () => {
    const { app } = await fixture({ unauthenticated: true });
    for (const route of ["inspect-zip", "install-zip"] as const) {
      const response = await postZip(app, route, zipOf(validPluginFiles()));
      expect(response.statusCode).toBe(401);
    }
  });

  it("inspect-zip 解出单层根目录清单并返回报告，不落盘", async () => {
    const { app, service } = await fixture();
    const response = await postZip(
      app,
      "inspect-zip",
      zipOf(validPluginFiles("zip-http-probe-root")),
    );
    expect(response.statusCode, response.body).toBe(200);
    const body = response.json();
    expect(body.report.compatible).toBe(true);
    expect(body.manifest).toMatchObject({
      name: "zip-http-probe",
      version: "1.0.0",
      title: "ZIP 安装探测",
    });
    expect((await service.readPackageInventory()).installed).toEqual([]);
  });

  it("install-zip 校验通过后安装到本机库存并保留空仓库来源", async () => {
    const { app, service } = await fixture();
    const response = await postZip(
      app,
      "install-zip",
      zipOf(validPluginFiles()),
    );
    expect(response.statusCode, response.body).toBe(201);
    const body = response.json();
    expect(body.installed).toMatchObject({
      name: "zip-http-probe",
      source: "url",
      repositoryUrl: null,
      headSha: null,
      enabled: true,
    });
    const inventory = await service.readPackageInventory();
    expect(inventory.installed.map((entry) => entry.record.name)).toEqual([
      "zip-http-probe",
    ]);
  });

  it("不兼容 ZIP 检查返回真实报告，安装 422 且不入库", async () => {
    const { app, service } = await fixture();
    const archive = zipOf(incompatiblePluginFiles());
    const inspected = await postZip(app, "inspect-zip", archive);
    expect(inspected.statusCode).toBe(200);
    expect(inspected.json().report.compatible).toBe(false);
    expect(
      inspected
        .json()
        .report.issues.some(
          (issue: { code?: string }) => issue.code === "capability_unsupported",
        ),
    ).toBe(true);

    const installed = await postZip(app, "install-zip", archive);
    expect(installed.statusCode).toBe(422);
    expect(installed.json()).toMatchObject({
      error: { code: "plugin_incompatible" },
      report: { compatible: false },
    });
    expect((await service.readPackageInventory()).installed).toEqual([]);
  });

  it("越界路径、非 ZIP 与超预算上传均被拒绝且不落盘", async () => {
    const { app, service } = await fixture({ maxBytes: 1_048_576 });

    const traversal = await postZip(
      app,
      "install-zip",
      zipOf({
        "package.json": '{"name":"evil"}',
        "../escape.txt": "越界",
      }),
    );
    expect(traversal.statusCode).toBe(400);
    expect(traversal.json().error.message).toContain("越界");

    const notZip = await postZip(app, "inspect-zip", Buffer.from("不是 ZIP"));
    expect(notZip.statusCode).toBe(400);
    expect(notZip.json().error.message).toContain("压缩包");

    const tooLarge = await postZip(
      app,
      "install-zip",
      zipOf({ "payload.txt": randomBytes(1_200_000) }),
    );
    expect(tooLarge.statusCode).toBe(413);
    expect(tooLarge.json().error.message).toContain("超过");
    expect((await service.readPackageInventory()).installed).toEqual([]);
  });

  it("接受 TAR.GZ 压缩包检查与安装", async () => {
    const { app, service } = await fixture();
    const archive = await tarArchiveOf(validPluginFiles("tar-root"), {
      gzip: true,
    });
    const response = await postZip(
      app,
      "install-zip",
      archive,
      "plugin.tar.gz",
      "application/gzip",
    );
    expect(response.statusCode, response.body).toBe(201);
    expect((await service.readPackageInventory()).installed).toHaveLength(1);
  });

  it("接受 RAR 压缩包检查与安装", async () => {
    const { app, service } = await fixture();
    const archive = rarFixture("plugin-bundle.rar");
    const inspected = await postZip(
      app,
      "inspect-zip",
      archive,
      "plugin.rar",
      "application/vnd.rar",
    );
    expect(inspected.statusCode, inspected.body).toBe(200);
    expect(inspected.json().report.compatible).toBe(true);
    expect(inspected.json().manifest.name).toBe("rar-demo");
    expect((await service.readPackageInventory()).installed).toEqual([]);

    const installed = await postZip(
      app,
      "install-zip",
      archive,
      "plugin.rar",
      "application/vnd.rar",
    );
    expect(installed.statusCode, installed.body).toBe(201);
    expect((await service.readPackageInventory()).installed).toHaveLength(1);
  });
});
