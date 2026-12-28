import {
  access,
  mkdir,
  mkdtemp,
  readdir,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, expect, test } from "vitest";
import { createMemoryExecutionScope } from "../execution/memory-scope-fixture.js";
import { createProcessSandbox } from "../process-sandbox/service.js";
import type { ProcessSandbox } from "../process-sandbox/types.js";
import { createCodemodeTool } from "./plugin.js";
import { createCodeScriptService } from "./service.js";
import { CodeScriptError, type CodeScriptService } from "./types.js";

/**
 * Codemode 沙箱脚本回归测试：真实 `process-sandbox` + 真实 Node 子进程。
 *
 * 不替身执行器：脚本经 helper 启动、超时由进程沙箱按 deadline 终止进程组，
 * 用例验证「批量处理结果、超时强杀证据、错误输出可读、脚本文件不残留」。
 */

const LIMITS = {
  timeoutMs: 120_000,
  minTimeoutMs: 1_000,
  maxOutputBytes: 1_048_576,
  previewMaxChars: 8_000,
  yieldMs: 50,
  killGraceMs: 2_000,
  maxScriptBytes: 262_144,
};

let root: string;
let sandbox: ProcessSandbox;
let service: CodeScriptService;
let scope: Awaited<ReturnType<typeof createMemoryExecutionScope>>["scope"];

beforeAll(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), "kfw-codemode-")));
  sandbox = createProcessSandbox({
    captureRoot: join(root, ".execution-output"),
    network: { allowedDomains: [], deniedDomains: [] },
  });
  const handle = await createMemoryExecutionScope({ rootDirectory: root });
  scope = handle.scope;
  service = createCodeScriptService({
    sandbox,
    nodePath: process.execPath,
    resolveLimits: async () => LIMITS,
  });
});

afterAll(async () => {
  await sandbox.close("test_cleanup");
  await rm(root, { recursive: true, force: true });
});

async function scriptDirectory(): Promise<string[]> {
  return readdir(join(root, ".kenfutwork", "codemode")).catch(() => []);
}

/** 真实进程的进入握手：脚本自己写出标记文件后才算运行中。 */
async function waitForPath(path: string, timeoutMs = 10_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (
      await access(path).then(
        () => true,
        () => false,
      )
    )
      return;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error(`等待文件出现超时：${path}`);
}

test.skipIf(process.platform === "win32")(
  "批量读取多个文件：一次脚本汇总，不用多轮文件工具往返",
  async () => {
    await mkdir(join(root, "notes"), { recursive: true });
    await writeFile(join(root, "notes", "a.txt"), "alpha\n", "utf8");
    await writeFile(join(root, "notes", "b.txt"), "beta\nbeta\n", "utf8");
    await writeFile(join(root, "notes", "c.txt"), "gamma\n", "utf8");
    const result = await service.run(scope, {
      language: "javascript",
      script: `
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
const dir = "notes";
const names = (await readdir(dir)).filter((name) => name.endsWith(".txt")).sort();
const files = await Promise.all(
  names.map(async (name) => ({
    name,
    lines: (await readFile(join(dir, name), "utf8")).trim().split("\\n").length,
  })),
);
process.stdout.write(JSON.stringify({ files, total: files.length }));
`,
    });
    expect(result.exitCode).toBe(0);
    expect(result.timedOut).toBe(false);
    expect(JSON.parse(result.stdout)).toEqual({
      files: [
        { name: "a.txt", lines: 1 },
        { name: "b.txt", lines: 2 },
        { name: "c.txt", lines: 1 },
      ],
      total: 3,
    });
    expect(await scriptDirectory()).toEqual([]);
  },
);

test.skipIf(process.platform === "win32")(
  "TypeScript 脚本按类型剥除直接运行",
  async () => {
    const result = await service.run(scope, {
      language: "typescript",
      script: `const values: number[] = [1, 2, 3];
const total: number = values.reduce((sum: number, value: number) => sum + value, 0);
console.log("total", total);
`,
    });
    expect(result.exitCode, result.stderr).toBe(0);
    expect(result.stdout).toContain("total 6");
  },
);

test.skipIf(process.platform === "win32")(
  "CommonJS 项目里的 TypeScript 脚本仍能使用顶层 await 和 ESM 导入",
  async () => {
    const manifest = join(root, "package.json");
    await writeFile(manifest, JSON.stringify({ type: "commonjs" }));
    try {
      const result = await service.run(scope, {
        language: "typescript",
        script: `import { basename } from "node:path";
const name: string = await Promise.resolve(basename("notes/a.txt"));
console.log(name);`,
      });
      expect(result.exitCode, result.stderr).toBe(0);
      expect(result.stdout.trim()).toBe("a.txt");
      expect(await scriptDirectory()).toEqual([]);
    } finally {
      await rm(manifest);
    }
  },
);

test.skipIf(process.platform === "win32")(
  "超时按进程组强杀：报告 timedOut 且不再占用进程",
  async () => {
    const started = Date.now();
    const result = await service.run(scope, {
      language: "javascript",
      timeoutMs: 1_200,
      script: `await new Promise((resolve) => setTimeout(resolve, 60_000));`,
    });
    expect(result.timedOut).toBe(true);
    expect(result.durationMs).toBeLessThan(30_000);
    expect(Date.now() - started).toBeLessThan(30_000);
    // 进程沙箱只有确认进程组退出才让 rangeEmpty 为真，服务层到这一步才算完成。
    expect(result.exitCode === null || result.exitCode !== 0).toBe(true);
    expect(await scriptDirectory()).toEqual([]);
  },
);

test.skipIf(process.platform === "win32")(
  "脚本报错回传可读 stderr 与退出码",
  async () => {
    const result = await service.run(scope, {
      language: "javascript",
      script: `throw new Error("boom-from-script");`,
    });
    expect(result.exitCode).toBe(1);
    expect(result.timedOut).toBe(false);
    expect(result.stderr).toContain("boom-from-script");
  },
);

test.skipIf(process.platform === "win32")(
  "脚本输出超过保留上限时标记截断并给出丢弃字节数",
  async () => {
    const result = await service.run(scope, {
      language: "javascript",
      script: `process.stdout.write("x".repeat(2_000_000));`,
    });
    expect(result.exitCode).toBe(0);
    expect(result.truncated).toBe(true);
    expect(result.stdout.length).toBeLessThan(2_000_000);
    expect(result.discardedBytes).toBeGreaterThan(0);
  },
);

test.skipIf(process.platform === "win32")(
  "执行目录越出 Task 授权范围时在启动前拒绝",
  async () => {
    const error = await service
      .run(scope, {
        language: "javascript",
        cwd: "../outside",
        script: `console.log("never");`,
      })
      .catch((item: unknown) => item);
    expect(error).toBeInstanceOf(CodeScriptError);
    expect((error as CodeScriptError).code).toBe("invalid_arguments");
  },
);

test.skipIf(process.platform === "win32")(
  "只读执行作用域拒绝写脚本暂存文件",
  async () => {
    const error = await service
      .run(scope.restrictReadOnly(), {
        language: "javascript",
        script: `console.log("never");`,
      })
      .catch((item: unknown) => item);
    expect(error).toBeInstanceOf(CodeScriptError);
    expect((error as CodeScriptError).code).toBe("invalid_arguments");
    expect((error as CodeScriptError).message).toContain("只读");
  },
);

test.skipIf(process.platform === "win32")(
  "脚本超过字节上限时在启动前拒绝",
  async () => {
    const limited = createCodeScriptService({
      sandbox,
      nodePath: process.execPath,
      resolveLimits: async () => ({ ...LIMITS, maxScriptBytes: 4_096 }),
    });
    const error = await limited
      .run(scope, {
        language: "javascript",
        script: `// ${"x".repeat(5_000)}\nconsole.log("never");`,
      })
      .catch((item: unknown) => item);
    expect(error).toBeInstanceOf(CodeScriptError);
    expect((error as CodeScriptError).message).toContain("4096");
  },
);

test.skipIf(process.platform === "win32")(
  "工具层：缺 Task 作用域拒绝，正常运行回传退出信息与 stdout",
  async () => {
    const tool = createCodemodeTool(service);
    expect(tool).toMatchObject({
      name: "codemode_run",
      scope: "code",
      access: "execute",
    });
    const missing = await tool.execute({ script: "console.log(1)" }, {});
    expect(missing).toMatchObject({
      isError: true,
      errorCode: "missing_scope",
    });
    const ok = await tool.execute(
      { script: `console.log("hello", 1 + 1)`, language: "javascript" },
      { scopeHandle: scope, runId: "run-codemode" },
    );
    expect(ok).toMatchObject({
      canonicalOutput: { exitCode: 0, timedOut: false },
    });
    const text = (ok as { modelContent: Array<{ text: string }> })
      .modelContent[0]?.text;
    expect(text).toContain("hello 2");
  },
);

test.skipIf(process.platform === "win32")(
  "同 Run 连续多次调用 codemode_run：每次调用身份唯一，不撞沙箱指纹",
  async () => {
    const tool = createCodemodeTool(service);
    const first = await tool.execute(
      { script: `console.log("first")`, language: "javascript" },
      {
        scopeHandle: scope,
        runId: "run-codemode-repeat",
        toolCallId: "call-1",
      },
    );
    expect(first).toMatchObject({ canonicalOutput: { exitCode: 0 } });
    const second = await tool.execute(
      { script: `console.log("second")`, language: "javascript" },
      {
        scopeHandle: scope,
        runId: "run-codemode-repeat",
        toolCallId: "call-2",
      },
    );
    expect(second).toMatchObject({ canonicalOutput: { exitCode: 0 } });
    // 没有 toolCallId 的非模型入口也必须生成唯一身份，不能回退到 runId 单值。
    const third = await tool.execute(
      { script: `console.log("third")`, language: "javascript" },
      { scopeHandle: scope, runId: "run-codemode-repeat" },
    );
    expect(third).toMatchObject({ canonicalOutput: { exitCode: 0 } });
    expect(await scriptDirectory()).toEqual([]);
  },
);

test.skipIf(process.platform === "win32")(
  "取消发生在启动前：不落盘残留临时脚本",
  async () => {
    const controller = new AbortController();
    controller.abort();
    const outcome = await service
      .run(
        scope,
        { language: "javascript", script: `console.log("never");` },
        { signal: controller.signal },
      )
      .catch((error: unknown) => error);
    expect(outcome).toBeInstanceOf(Error);
    expect((outcome as Error).name).toBe("AbortError");
    // 写文件被清理块包住：取消在启动前发生也不留临时目录。
    expect(await scriptDirectory()).toEqual([]);
  },
);

test.skipIf(process.platform === "win32")(
  "取消脚本运行：停止进程并删除临时脚本",
  async () => {
    const controller = new AbortController();
    const marker = join(root, "cancel-started.txt");
    const running = service.run(
      scope,
      {
        language: "javascript",
        script: `
import { writeFile } from "node:fs/promises";
await writeFile("cancel-started.txt", "ready");
await new Promise((resolve) => setTimeout(resolve, 60_000));
`,
      },
      { signal: controller.signal },
    );
    // 等脚本真的进入运行再取消：这次取消走 stop 路径，与启动等待取消同一条清理块。
    await waitForPath(marker);
    controller.abort();
    const outcome = await running.catch((error: unknown) => error);
    expect(outcome).not.toBeInstanceOf(Error);
    const result = outcome as Awaited<ReturnType<CodeScriptService["run"]>>;
    expect(result.timedOut).toBe(false);
    expect(result.exitCode === null || result.exitCode !== 0).toBe(true);
    expect(await scriptDirectory()).toEqual([]);
  },
);
