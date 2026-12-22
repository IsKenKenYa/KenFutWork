import { Readable } from "node:stream";
import { zipSync } from "fflate";
import { describe, expect, it } from "vitest";
import { BundleSourceError, readZipBundleFiles } from "./bundle-source.js";

const encoder = new TextEncoder();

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

function readZip(
  archive: Uint8Array,
  maxBytes = 20_971_520,
): ReturnType<typeof readZipBundleFiles> {
  return readZipBundleFiles({
    stream: Readable.from([Buffer.from(archive)]),
    maxBytes,
  });
}

describe("插件 ZIP 解析", () => {
  it("只收文本文件并剥掉单层根目录，跳过非文本与忽略目录", async () => {
    const files = await readZip(
      zipOf({
        "my-plugin/package.json": JSON.stringify({
          name: "zip-demo",
          version: "1.0.0",
          kenfutwork: { bundle: { patch: "./cordis.patch.yml" } },
        }),
        "my-plugin/cordis.patch.yml": "- insert: []\n",
        "my-plugin/skills/demo/SKILL.md": "---\nname: demo\n---\n演示。\n",
        "my-plugin/assets/icon.png": new Uint8Array([1, 2, 3]),
        "my-plugin/node_modules/pkg/index.js": "export default 1;\n",
        "__MACOSX/my-plugin/._package.json": "junk",
      }),
    );
    expect(Object.keys(files).sort()).toEqual([
      "cordis.patch.yml",
      "package.json",
      "skills/demo/SKILL.md",
    ]);
    expect(files["skills/demo/SKILL.md"]).toContain("演示。");
  });

  it("根目录已有 package.json 时保持原路径与内容", async () => {
    const files = await readZip(
      zipOf({
        "package.json": '{"name":"root-demo"}',
        "assets/icon.svg": "<svg/>",
      }),
    );
    expect(files).toEqual({
      "package.json": '{"name":"root-demo"}',
      "assets/icon.svg": "<svg/>",
    });
  });

  it("拒绝越界路径、非 ZIP 与没有文件的压缩包", async () => {
    await expect(
      readZip(
        zipOf({
          "package.json": "{}",
          "../evil.txt": "越界",
        }),
      ),
    ).rejects.toMatchObject({ reason: "path_invalid" });

    await expect(readZip(Buffer.from("不是 ZIP"))).rejects.toMatchObject({
      reason: "zip_invalid",
    });
    await expect(readZip(zipOf({}))).rejects.toMatchObject({
      reason: "zip_invalid",
    });
    await expect(
      readZip(
        Buffer.concat([
          Buffer.from([0x50, 0x4b, 0x03, 0x04]),
          Buffer.from("x"),
        ]),
      ),
    ).rejects.toMatchObject({ reason: "zip_invalid" });
  });

  it("解压总字节超预算抛 too_large 并带可读原因", async () => {
    await expect(
      readZip(
        zipOf({
          "a.txt": "x".repeat(128),
          "b.txt": "y".repeat(128),
        }),
        200,
      ),
    ).rejects.toMatchObject({
      reason: "too_large",
      message: expect.stringContaining("超过"),
    });
  });

  it("条目数超上限抛 too_large", async () => {
    const files: Record<string, string> = {};
    for (let index = 0; index < 2001; index += 1) {
      files[`files/${index}.txt`] = "x";
    }
    await expect(readZip(zipOf(files))).rejects.toMatchObject({
      reason: "too_large",
      message: expect.stringContaining("2000"),
    });
  });

  it("单个文本文件超 512 KB 被忽略，不阻断其余合法文件", async () => {
    const files = await readZip(
      zipOf({
        "package.json": '{"name":"limit-demo"}',
        "huge.txt": "x".repeat(512 * 1024 + 1),
        "README.md": "保留",
      }),
    );
    expect(files).toEqual({
      "package.json": '{"name":"limit-demo"}',
      "README.md": "保留",
    });
  });

  it("损坏的 ZIP 抛 zip_invalid", async () => {
    const valid = zipOf({ "package.json": '{"name":"broken"}' });
    const broken = valid.subarray(0, valid.length - 6);
    await expect(readZip(broken)).rejects.toBeInstanceOf(BundleSourceError);
    await expect(readZip(broken)).rejects.toMatchObject({
      reason: "zip_invalid",
    });
  });
});
