import { execFile } from "node:child_process";
import {
  access,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { afterEach, expect, it } from "vitest";
import { createGitClient } from "../features/code-git/git-client.js";
import {
  createScopedBackend,
  type ScopedFilesystemScope,
} from "../features/execution/scoped-filesystem.js";
import {
  buildToolResultOffloadNotice,
  createToolResultOffloadWriter,
  prefixByBytes,
  removeTaskToolResultOffloads,
} from "./tool-result-offload-writer.js";

const TASK_ID = "00000000-0000-4000-8000-000000000003";
const RUN_ID = "run-1";
const directories: string[] = [];
const runFile = promisify(execFile);

afterEach(async () => {
  await Promise.all(
    directories
      .splice(0)
      .map((path) => rm(path, { recursive: true, force: true })),
  );
});

async function fixture(maxBytes = 1_048_576) {
  const rootDirectory = await mkdtemp(join(tmpdir(), "kfw-offload-"));
  directories.push(rootDirectory);
  let revoked = false;
  const scope: ScopedFilesystemScope = {
    agentId: "main",
    role: "main",
    describe: () => ({
      instanceId: "00000000-0000-4000-8000-000000000001",
      projectId: "00000000-0000-4000-8000-000000000002",
      taskId: TASK_ID,
      generation: 0,
      rootDirectory,
      additionalDirectories: [],
      sandboxMode: "workspace-write",
    }),
    resolvePath: async (path) => {
      if (revoked) throw new Error("执行作用域已撤销");
      const absolute = resolve(rootDirectory, path);
      if (
        absolute !== rootDirectory &&
        !absolute.startsWith(`${rootDirectory}/`)
      )
        throw new Error("目录未授权");
      return absolute;
    },
  };
  const backend = createScopedBackend(scope);
  const writer = createToolResultOffloadWriter({
    taskId: TASK_ID,
    runId: RUN_ID,
    maxBytes,
    guard: async () => {
      await scope.resolvePath(".", "read");
    },
    resolvePath: (relativePath) => scope.resolvePath(relativePath, "write"),
  });
  return {
    rootDirectory,
    backend,
    writer,
    revoke: () => {
      revoked = true;
    },
  };
}

function bigOutput(lines = 40): string {
  return Array.from(
    { length: lines },
    (_, index) => `第 ${index + 1} 行 ${"内容".repeat(4)}`,
  ).join("\n");
}

it("外置原文并生成含路径与行数字节的说明", async () => {
  const { rootDirectory, writer } = await fixture();
  const original = bigOutput();
  const notice = buildToolResultOffloadNotice(
    await writer.write("call-1", original),
  );
  expect(notice).toContain(".kenfutwork/tool-results");
  expect(notice).toContain(`${TASK_ID}/${RUN_ID}/call-1.txt`);
  expect(notice).toMatch(/共 40 行 /);
  expect(notice.length).toBeLessThan(200);

  const stored = await readFile(
    join(
      rootDirectory,
      ".kenfutwork",
      "tool-results",
      TASK_ID,
      RUN_ID,
      "call-1.txt",
    ),
    "utf8",
  );
  expect(stored).toBe(original);
});

it("外置文件可被读取工具按行区间分页读取", async () => {
  const { backend, writer } = await fixture();
  const original = bigOutput();
  const target = await writer.write("call-page", original);
  const page = await backend.readPage({
    path: target.relativePath,
    line: 2,
    limit: 3,
  });
  expect(page.content.trimEnd()).toBe(
    original.split("\n").slice(1, 4).join("\n"),
  );
  expect(page.totalLines).toBe(40);
});

it("并发同键写入幂等覆盖且不产生重复文件", async () => {
  const { rootDirectory, writer } = await fixture();
  const original = bigOutput();
  await Promise.all([
    writer.write("call-same", original),
    writer.write("call-same", original),
  ]);
  const files = await readdir(
    join(rootDirectory, ".kenfutwork", "tool-results", TASK_ID, RUN_ID),
  );
  expect(files).toEqual([".gitignore", "call-same.txt"]);
  expect(
    await readFile(
      join(
        rootDirectory,
        ".kenfutwork",
        "tool-results",
        TASK_ID,
        RUN_ID,
        "call-same.txt",
      ),
      "utf8",
    ),
  ).toBe(original);
});

it("超过单文件上限时只保留可读前缀并在说明标注", async () => {
  const { rootDirectory, writer } = await fixture(64);
  const original = bigOutput();
  const notice = buildToolResultOffloadNotice(
    await writer.write("call-1", original),
  );
  expect(notice).toContain("写盘只保留前");
  const stored = await readFile(
    join(
      rootDirectory,
      ".kenfutwork",
      "tool-results",
      TASK_ID,
      RUN_ID,
      "call-1.txt",
    ),
    "utf8",
  );
  expect(stored).toBe(prefixByBytes(original, 64));
  expect(Buffer.byteLength(stored, "utf8")).toBeLessThanOrEqual(64);
});

it("用户仓库没有忽略规则时，自动提交只提交源码，外置正文仍可读取", async () => {
  const { backend, rootDirectory, writer } = await fixture();
  const git = (args: readonly string[]) =>
    runFile("git", args, {
      cwd: rootDirectory,
      env: {
        ...process.env,
        GIT_CONFIG_NOSYSTEM: "1",
        GIT_CONFIG_GLOBAL: join(rootDirectory, ".git", "empty-global-config"),
      },
    });
  await git(["init"]);
  await git(["config", "user.name", "KenFutWork Test"]);
  await git(["config", "user.email", "git-test@kenfutwork.invalid"]);
  await writeFile(join(rootDirectory, "source.txt"), "源码\n");
  const target = await writer.write("call-git", "工具输出正文\n");
  expect(
    (await git(["status", "--porcelain", "--untracked-files=all"])).stdout,
  ).toBe("?? source.txt\n");

  const client = createGitClient({
    exec: async (args) => ({ code: 0, ...(await git(args)) }),
  });
  await expect(client.autoCommit(rootDirectory)).resolves.toBe(true);
  expect((await git(["ls-tree", "--name-only", "HEAD"])).stdout).toBe(
    "source.txt\n",
  );
  expect((await backend.readPage({ path: target.relativePath })).content).toBe(
    "工具输出正文\n",
  );
});

it("归档或删除清理只移除该 Task 的目录", async () => {
  const { rootDirectory, writer } = await fixture();
  await writer.write("call-a", bigOutput());
  const otherTask = join(rootDirectory, ".kenfutwork", "tool-results", "other");
  await mkdir(otherTask, { recursive: true });
  await removeTaskToolResultOffloads(rootDirectory, TASK_ID);
  await expect(
    access(join(rootDirectory, ".kenfutwork", "tool-results", TASK_ID)),
  ).rejects.toThrow();
  await expect(access(otherTask)).resolves.toBeUndefined();
});

it("归档后迟到写入不复活目录", async () => {
  const { rootDirectory, writer, revoke } = await fixture();
  await writer.write("call-first", bigOutput());
  await removeTaskToolResultOffloads(rootDirectory, TASK_ID);
  revoke();
  await expect(writer.write("call-late", bigOutput())).rejects.toThrow(
    "执行作用域已撤销",
  );
  await expect(
    access(join(rootDirectory, ".kenfutwork", "tool-results", TASK_ID)),
  ).rejects.toThrow();
});
