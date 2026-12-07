import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  resolveCuaDriverAppBundle,
  resolveCuaDriverBinary,
  resolveCuaDriverEndpoint,
} from "./cua-driver-location.js";

const tempDirs: string[] = [];

function createTempDir() {
  const dir = mkdtempSync(join(tmpdir(), "kfw-cua-loc-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

describe("cua-driver 路径与端点解析", () => {
  it("KENFUTWORK_CUA_DRIVER_PATH 存在有效文件时优先使用", () => {
    const dir = createTempDir();
    const bin = join(dir, "cua-driver");
    writeFileSync(bin, "");
    expect(resolveCuaDriverBinary({ envPath: bin })).toEqual({
      available: true,
      binaryPath: bin,
      source: "env",
    });
  });

  it("KENFUTWORK_CUA_DRIVER_PATH 指向缺失文件时如实报不可用", () => {
    const dir = createTempDir();
    const missing = join(dir, "missing-cua-driver");
    const result = resolveCuaDriverBinary({ envPath: missing });
    expect(result.available).toBe(false);
    if (!result.available) {
      expect(result.reason).toContain("不存在");
    }
  });

  it("随包 resourcesPath 下优先解析到 app/cua-driver 可执行文件", () => {
    const dir = createTempDir();
    const resources = join(dir, "Resources");
    const binDir = join(resources, "app", "cua-driver");
    mkdirSync(binDir, { recursive: true });
    const bin = join(binDir, "cua-driver.exe");
    writeFileSync(bin, "");
    expect(
      resolveCuaDriverBinary({
        envPath: "",
        resourcesPath: resources,
        platform: "win32",
      }),
    ).toEqual({
      available: true,
      binaryPath: bin,
      source: "resources",
    });
  });

  it("Unix 短数据目录直接放置 socket，过长路径自动回退到短路径且不超过 95 字节", () => {
    const shortEndpoint = resolveCuaDriverEndpoint("/tmp/kfw", "darwin");
    expect(shortEndpoint).toBe("/tmp/kfw/cua-driver.sock");

    const longDir = `/Users/${"long-segment-".repeat(8)}/data`;
    const fallback = resolveCuaDriverEndpoint(longDir, "darwin");
    expect(Buffer.byteLength(fallback, "utf8")).toBeLessThanOrEqual(95);
    expect(fallback.endsWith(".sock")).toBe(true);
  });

  it("随包 macOS runtime/node/bin/node 可自动追溯定位到 Resources/app/cua-driver", () => {
    const dir = createTempDir();
    const resources = join(dir, "KenFutWork.app", "Contents", "Resources");
    const nodeExecDir = join(resources, "app", "runtime", "node", "bin");
    const driverDir = join(resources, "app", "cua-driver");
    mkdirSync(nodeExecDir, { recursive: true });
    mkdirSync(driverDir, { recursive: true });
    const execPath = join(nodeExecDir, "node");
    const bin = join(driverDir, "cua-driver");
    writeFileSync(execPath, "");
    writeFileSync(bin, "");
    expect(
      resolveCuaDriverBinary({
        envPath: "",
        execPath,
        cwd: dir,
        platform: "darwin",
      }),
    ).toEqual({
      available: true,
      binaryPath: bin,
      source: "bundle",
    });
  });

  it("Windows 使用确定性命名管道路径", () => {
    const pipe = resolveCuaDriverEndpoint(
      "C:\\Users\\Alice\\KenFutWork",
      "win32",
    );
    expect(pipe).toMatch(/^\\\\\.\\pipe\\kenfutwork-cua-driver-[a-f0-9]{12}$/u);
  });

  it("macOS 解析 KenFutWork Computer Use(.Dev).app 时同时返回 binaryPath 与 helperAppPath", () => {
    const dir = createTempDir();
    const resources = join(dir, "KenFutWork.app", "Contents", "Resources");
    const nodeExecDir = join(resources, "app", "runtime", "node", "bin");
    const appBundle = join(
      resources,
      "app",
      "cua-driver",
      "KenFutWork Computer Use.app",
    );
    const macOsDir = join(appBundle, "Contents", "MacOS");
    mkdirSync(nodeExecDir, { recursive: true });
    mkdirSync(macOsDir, { recursive: true });
    writeFileSync(
      join(appBundle, "Contents", "Info.plist"),
      `<plist><dict><key>CFBundleExecutable</key><string>cua-driver</string></dict></plist>`,
    );
    const execPath = join(nodeExecDir, "node");
    const bin = join(macOsDir, "cua-driver");
    const auxBin = join(macOsDir, "custom-driver");
    writeFileSync(execPath, "");
    writeFileSync(bin, "");
    writeFileSync(auxBin, "");

    expect(
      resolveCuaDriverBinary({
        envPath: "",
        execPath,
        cwd: dir,
        platform: "darwin",
      }),
    ).toEqual({
      available: true,
      binaryPath: bin,
      helperAppPath: appBundle,
      source: "bundle",
    });

    expect(
      resolveCuaDriverBinary({
        envPath: appBundle,
        platform: "darwin",
      }),
    ).toEqual({
      available: true,
      binaryPath: bin,
      helperAppPath: appBundle,
      source: "env",
    });

    // 非 CFBundleExecutable 的辅助二进制必须按显式可执行文件直接启动，不误按 LaunchServices 拉起外层主程序。
    expect(
      resolveCuaDriverBinary({
        envPath: auxBin,
        platform: "darwin",
      }),
    ).toEqual({
      available: true,
      binaryPath: auxBin,
      source: "env",
    });

    expect(resolveCuaDriverAppBundle(bin, "darwin")).toBe(appBundle);
    expect(resolveCuaDriverAppBundle(auxBin, "darwin")).toBeUndefined();
    expect(resolveCuaDriverAppBundle(bin, "win32")).toBeUndefined();
  });
});
