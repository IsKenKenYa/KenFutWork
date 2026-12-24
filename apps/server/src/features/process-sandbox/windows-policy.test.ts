import { mkdir, mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  STDIO_NODE_OPTIONS,
  stdioNodeOptions,
  windowsLaunch,
} from "./windows-policy.js";

describe("Windows stdio 子进程的卷根路径解析", () => {
  it("非系统盘作用域注入 preserve-symlinks，避免 Node 的 realpath 卡在 lstat 'D:\\'", () => {
    expect(stdioNodeOptions(["D:\\Desktop\\test"], "C:\\Windows")).toBe(
      STDIO_NODE_OPTIONS,
    );
    // 工作目录在 C:、但 Node 或脚本在 D: 时同样会卡在 D:\。
    expect(
      stdioNodeOptions(
        ["C:\\work", "D:\\nvm\\.nodejs\\node.exe"],
        "C:\\Windows",
      ),
    ).toBe(STDIO_NODE_OPTIONS);
  });

  it("系统盘内与相对命令名不注入，保持原 Node 解析行为", () => {
    expect(
      stdioNodeOptions(
        ["C:\\work", "C:\\Program Files\\nodejs\\node.exe"],
        "C:\\Windows",
      ),
    ).toBeUndefined();
    expect(
      stdioNodeOptions(["C:\\work", "node", undefined], "C:\\Windows"),
    ).toBeUndefined();
    expect(stdioNodeOptions(["D:\\Desktop\\test"], "")).toBeUndefined();
  });

  it("windowsLaunch 在非只读模式合并存在的 runtimeWriteRoots 并保留只读隔离", async () => {
    const dir = await mkdtemp(join(tmpdir(), "kfw-win-policy-"));
    const root = join(dir, "project");
    const loginDir = join(dir, "cli-auth");
    const temporaryDirectory = join(dir, "tmp");
    const privateDirectory = join(dir, "private");
    try {
      await Promise.all([
        mkdir(root),
        mkdir(loginDir),
        mkdir(temporaryDirectory),
        mkdir(privateDirectory),
      ]);
      const baseRequest = {
        agentId: "main",
        invocationId: "inv-1",
        argv: { executable: process.execPath, args: ["-v"] },
        background: false,
        limits: {
          maxOutputBytes: 4096,
          previewMaxChars: 512,
          yieldMs: 100,
          killGraceMs: 1000,
        },
        runtimeWriteRoots: [loginDir, join(dir, "missing")],
      };
      const writable = await windowsLaunch({
        request: {
          ...baseRequest,
          scope: {
            instanceId: "inst",
            projectId: "proj",
            taskId: "task",
            generation: 1,
            rootDirectory: root,
            additionalDirectories: [],
            sandboxMode: "workspace-write",
          },
        },
        processId: "p1",
        cwd: root,
        privateDirectory,
        temporaryDirectory,
        brokerPath: join(dir, "broker.exe"),
      });
      const canonicalLogin = await realpath(loginDir);
      expect(writable.writeRoots).toContain(canonicalLogin);

      const readOnly = await windowsLaunch({
        request: {
          ...baseRequest,
          scope: {
            instanceId: "inst",
            projectId: "proj",
            taskId: "task",
            generation: 1,
            rootDirectory: root,
            additionalDirectories: [],
            sandboxMode: "read-only",
          },
        },
        processId: "p2",
        cwd: root,
        privateDirectory,
        temporaryDirectory,
        brokerPath: join(dir, "broker.exe"),
      });
      expect(readOnly.writeRoots).not.toContain(canonicalLogin);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
