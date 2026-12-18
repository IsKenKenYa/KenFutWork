import { createHash } from "node:crypto";
import { existsSync, readdirSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { WorkOfficePinnedPackage } from "@kenfutwork/shared";
import { strToU8, zipSync } from "fflate";
import { c as createTar } from "tar";
import { afterEach, describe, expect, it } from "vitest";
import {
  getOfficeToolInstallSnapshot,
  OfficeToolBusyError,
  removeOfficeTool,
  startOfficeToolInstall,
} from "./office-tool-install.js";
import { readOfficeToolMarker } from "./office-tools.js";

/**
 * 托管安装器的回归：真实 HTTP 本地上游 + 真实 zip / tar.gz 包 + 真实写盘，
 * 不替换下载、解包与放置中的任何一步。
 */

const createdDirs: string[] = [];
const createdServers: http.Server[] = [];

afterEach(async () => {
  await Promise.all(
    createdDirs
      .splice(0)
      .map((dir) => rm(dir, { recursive: true, force: true })),
  );
  await Promise.all(
    createdServers
      .splice(0)
      .map(
        (server) =>
          new Promise<void>((resolve) => server.close(() => resolve())),
      ),
  );
});

async function makeToolsDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "office-tools-"));
  createdDirs.push(dir);
  return dir;
}

async function serve(
  respond: (res: http.ServerResponse) => void,
): Promise<string> {
  const server = http.createServer((_req, res) => respond(res));
  createdServers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return `http://127.0.0.1:${port}/package.bin`;
}

function sha256(data: Uint8Array): string {
  return createHash("sha256").update(data).digest("hex");
}

/** 轮询到状态机离开 installing，返回最终快照。 */
async function waitForSettled(toolId: string) {
  let snapshot = getOfficeToolInstallSnapshot(toolId);
  for (let i = 0; i < 400 && snapshot.state === "installing"; i++) {
    await new Promise((resolve) => setTimeout(resolve, 25));
    snapshot = getOfficeToolInstallSnapshot(toolId);
  }
  return snapshot;
}

const EXE_BYTES = strToU8("#!/bin/sh\necho fake tool\n");

/** 与 qpdf 官方包同结构的 zip：单顶层目录 + bin/ 下的主程序。 */
function zipPackage(topDir: string, bin: string): Uint8Array {
  return zipSync({
    [`${topDir}/${bin}`]: EXE_BYTES,
    [`${topDir}/share/readme.txt`]: strToU8("readme"),
  });
}

describe("office tool managed install", () => {
  it("downloads a zip package, verifies it, places it atomically and stays idempotent", async () => {
    const toolsDir = await makeToolsDir();
    const zip = zipPackage("qpdf-12.4.3-msvc64", "bin/qpdf.exe");
    let hits = 0;
    const url = await serve((res) => {
      hits++;
      res.writeHead(200, { "content-type": "application/zip" });
      res.end(Buffer.from(zip));
    });
    const pinned: WorkOfficePinnedPackage = {
      version: "12.4.3",
      kind: "zip",
      asset: "qpdf-12.4.3-msvc64.zip",
      bytes: zip.length,
      installedBytes: 2000,
      sha256: sha256(zip),
      url,
      bin: "bin/qpdf.exe",
    };

    const first = startOfficeToolInstall({
      toolsDir,
      toolId: "qpdf",
      pinned,
    });
    expect(first.started).toBe(true);
    expect(first.snapshot).toMatchObject({
      state: "installing",
      receivedBytes: 0,
      totalBytes: zip.length,
    });
    // 安装进行中：重复发起与删除都被拒绝
    expect(
      startOfficeToolInstall({ toolsDir, toolId: "qpdf", pinned }).started,
    ).toBe(false);
    await expect(
      removeOfficeTool({ toolsDir, toolId: "qpdf" }),
    ).rejects.toBeInstanceOf(OfficeToolBusyError);

    const settled = await waitForSettled("qpdf");
    expect(settled.state).toBe("ready");
    expect(settled.receivedBytes).toBeUndefined();
    const binPath = join(toolsDir, "qpdf", "bin", "qpdf.exe");
    expect(existsSync(binPath)).toBe(true);
    expect(existsSync(join(toolsDir, "qpdf", "share", "readme.txt"))).toBe(
      true,
    );
    const marker = await readOfficeToolMarker(toolsDir, "qpdf");
    expect(marker).toMatchObject({
      toolId: "qpdf",
      version: "12.4.3",
      sha256: pinned.sha256,
      bin: "bin/qpdf.exe",
    });
    expect(marker?.diskBytes).toBeGreaterThan(0);
    // 暂存区清理干净：工具目录里只剩已放置的工具目录
    expect(readdirSync(toolsDir)).toEqual(["qpdf"]);

    // 幂等：校验和一致时不再请求上游
    const again = startOfficeToolInstall({
      toolsDir,
      toolId: "qpdf",
      pinned,
    });
    expect(again.started).toBe(true);
    expect((await waitForSettled("qpdf")).state).toBe("ready");
    expect(hits).toBe(1);

    // 删除后目录与状态一起清除
    await removeOfficeTool({ toolsDir, toolId: "qpdf" });
    expect(existsSync(join(toolsDir, "qpdf"))).toBe(false);
    expect(getOfficeToolInstallSnapshot("qpdf")).toEqual({
      state: "idle",
      logTail: [],
    });
    // 未安装时删除不报错
    await removeOfficeTool({ toolsDir, toolId: "qpdf" });
  });

  it("refuses a package whose size or checksum differs from the pinned release", async () => {
    const toolsDir = await makeToolsDir();
    const zip = zipPackage("qpdf-12.4.3", "bin/qpdf");
    const url = await serve((res) => res.end(Buffer.from(zip)));

    // 字节数不符
    startOfficeToolInstall({
      toolsDir,
      toolId: "qpdf",
      pinned: {
        version: "12.4.3",
        kind: "zip",
        asset: "a.zip",
        bytes: zip.length + 1,
        installedBytes: 2000,
        sha256: sha256(zip),
        url,
        bin: "bin/qpdf",
      },
    });
    let settled = await waitForSettled("qpdf");
    expect(settled.state).toBe("error");
    expect(settled.error).toContain("下载体积不符");
    expect(existsSync(join(toolsDir, "qpdf"))).toBe(false);
    expect(readdirSync(toolsDir)).toEqual([]);

    // 校验和不符
    startOfficeToolInstall({
      toolsDir,
      toolId: "qpdf",
      pinned: {
        version: "12.4.3",
        kind: "zip",
        asset: "a.zip",
        bytes: zip.length,
        installedBytes: 2000,
        sha256: "0".repeat(64),
        url,
        bin: "bin/qpdf",
      },
    });
    settled = await waitForSettled("qpdf");
    expect(settled.state).toBe("error");
    expect(settled.error).toContain("校验和不匹配");
    expect(settled.logTail.at(-1)).toContain("安装失败");
    expect(readdirSync(toolsDir)).toEqual([]);
  });

  it("leaves nothing behind when the download breaks midway or the package lacks the main program", async () => {
    const toolsDir = await makeToolsDir();
    // 上游写到一半断开
    const brokenUrl = await serve((res) => {
      res.writeHead(200, { "content-length": "99999" });
      res.write(Buffer.alloc(1024));
      res.destroy();
    });
    startOfficeToolInstall({
      toolsDir,
      toolId: "pandoc",
      pinned: {
        version: "3.15",
        kind: "zip",
        asset: "a.zip",
        bytes: 99999,
        installedBytes: 200000,
        sha256: "0".repeat(64),
        url: brokenUrl,
        bin: "pandoc.exe",
      },
    });
    const broken = await waitForSettled("pandoc");
    expect(broken.state).toBe("error");
    expect(existsSync(join(toolsDir, "pandoc"))).toBe(false);
    expect(readdirSync(toolsDir)).toEqual([]);

    // 包里没有锚定的主程序
    const zip = zipPackage("pandoc-3.15", "bin/other.exe");
    const wrongBinUrl = await serve((res) => res.end(Buffer.from(zip)));
    startOfficeToolInstall({
      toolsDir,
      toolId: "pandoc",
      pinned: {
        version: "3.15",
        kind: "zip",
        asset: "a.zip",
        bytes: zip.length,
        installedBytes: 2000,
        sha256: sha256(zip),
        url: wrongBinUrl,
        bin: "pandoc.exe",
      },
    });
    const wrongBin = await waitForSettled("pandoc");
    expect(wrongBin.state).toBe("error");
    expect(wrongBin.error).toContain("没有主程序 pandoc.exe");
    expect(readdirSync(toolsDir)).toEqual([]);
  });

  it("extracts a tar.gz package and strips its single top-level directory", async () => {
    const toolsDir = await makeToolsDir();
    const source = await mkdtemp(join(tmpdir(), "office-src-"));
    createdDirs.push(source);
    // 上游结构：pandoc-3.15/bin/pandoc（可执行）
    await mkdir(join(source, "pandoc-3.15", "bin"), { recursive: true });
    await writeFile(join(source, "pandoc-3.15", "bin", "pandoc"), EXE_BYTES, {
      mode: 0o755,
    });
    const tarPath = join(source, "pandoc.tar.gz");
    await createTar(
      { gzip: true, cwd: source, file: tarPath, portable: false },
      ["pandoc-3.15"],
    );
    const tarBytes = await readFile(tarPath);
    const url = await serve((res) => res.end(tarBytes));

    startOfficeToolInstall({
      toolsDir,
      toolId: "pandoc",
      pinned: {
        version: "3.15",
        kind: "tar-gz",
        asset: "pandoc-3.15-linux-amd64.tar.gz",
        bytes: tarBytes.length,
        installedBytes: 5000,
        sha256: sha256(tarBytes),
        url,
        bin: "bin/pandoc",
      },
    });
    const settled = await waitForSettled("pandoc");
    expect(settled.state).toBe("ready");
    const binPath = join(toolsDir, "pandoc", "bin", "pandoc");
    expect(existsSync(binPath)).toBe(true);
    expect(await readFile(binPath)).toEqual(Buffer.from(EXE_BYTES));
    expect(await readOfficeToolMarker(toolsDir, "pandoc")).toMatchObject({
      version: "3.15",
      bin: "bin/pandoc",
    });
  });
});
