import { Readable } from "node:stream";
import { zipSync } from "fflate";
import { describe, expect, it } from "vitest";
import { tarArchiveOf } from "../../utils/archive-test.fixture.js";
import { BundleSourceError, readArchiveBundleFiles } from "./bundle-source.js";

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

function readArchive(
  archive: Uint8Array,
  maxBytes = 20_971_520,
  fileName?: string,
): ReturnType<typeof readArchiveBundleFiles> {
  return readArchiveBundleFiles({
    stream: Readable.from([Buffer.from(archive)]),
    ...(fileName ? { fileName } : {}),
    maxBytes,
  });
}

describe("插件压缩包解析", () => {
  it("只收文本文件并剥掉单层根目录，跳过非文本与忽略目录", async () => {
    const files = await readArchive(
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
    const files = await readArchive(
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

  it("拒绝越界路径、非压缩包与空压缩包", async () => {
    await expect(
      readArchive(
        zipOf({
          "package.json": "{}",
          "../evil.txt": "越界",
        }),
      ),
    ).rejects.toMatchObject({ reason: "path_invalid" });

    await expect(readArchive(Buffer.from("不是压缩包"))).rejects.toMatchObject({
      reason: "archive_invalid",
    });
    await expect(readArchive(zipOf({}))).rejects.toMatchObject({
      reason: "archive_invalid",
    });
    await expect(
      readArchive(
        Buffer.concat([
          Buffer.from([0x50, 0x4b, 0x03, 0x04]),
          Buffer.from("x"),
        ]),
      ),
    ).rejects.toMatchObject({ reason: "archive_invalid" });
  });

  it("解压总字节超预算抛 too_large 并带可读原因", async () => {
    await expect(
      readArchive(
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
    await expect(readArchive(zipOf(files))).rejects.toMatchObject({
      reason: "too_large",
      message: expect.stringContaining("2000"),
    });
  });

  it("单个文本文件超 512 KB 被忽略，不阻断其余合法文件", async () => {
    const files = await readArchive(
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

  it("损坏的 zip 抛 archive_invalid", async () => {
    const valid = zipOf({ "package.json": '{"name":"broken"}' });
    const broken = valid.subarray(0, valid.length - 6);
    await expect(readArchive(broken)).rejects.toBeInstanceOf(BundleSourceError);
    await expect(readArchive(broken)).rejects.toMatchObject({
      reason: "archive_invalid",
    });
  });

  it("支持 TAR、TAR.GZ、TAR.BR 与 TAR.ZST 压缩包", async () => {
    const sourceFiles = {
      "my-plugin/package.json": JSON.stringify({
        name: "archive-demo",
        version: "1.0.0",
        kenfutwork: { bundle: { patch: "./cordis.patch.yml" } },
      }),
      "my-plugin/cordis.patch.yml": "- insert: []\n",
      "my-plugin/skills/demo/SKILL.md": "# demo\n",
    };
    const expected = {
      "package.json": sourceFiles["my-plugin/package.json"],
      "cordis.patch.yml": "- insert: []\n",
      "skills/demo/SKILL.md": "# demo\n",
    };
    expect(
      await readArchive(
        await tarArchiveOf(sourceFiles),
        undefined,
        "plugin.tar",
      ),
    ).toEqual(expected);
    expect(
      await readArchive(
        await tarArchiveOf(sourceFiles, { gzip: true }),
        undefined,
        "plugin.tar.gz",
      ),
    ).toEqual(expected);
    expect(
      await readArchive(
        await tarArchiveOf(sourceFiles, { brotli: true }),
        undefined,
        "plugin.tar.br",
      ),
    ).toEqual(expected);
    expect(
      await readArchive(
        await tarArchiveOf(sourceFiles, { zstd: true }),
        undefined,
        "plugin.tar.zst",
      ),
    ).toEqual(expected);
  });

  it("TAR 同样拒绝越界路径与超预算体积", async () => {
    await expect(
      readArchive(
        await tarArchiveOf({
          "package.json": "{}",
          "../evil.txt": "越界",
        }),
      ),
    ).rejects.toMatchObject({ reason: "path_invalid" });
    await expect(
      readArchive(
        await tarArchiveOf({
          "a.txt": "x".repeat(128),
          "b.txt": "y".repeat(128),
        }),
        200,
      ),
    ).rejects.toMatchObject({ reason: "too_large" });
  });
});
