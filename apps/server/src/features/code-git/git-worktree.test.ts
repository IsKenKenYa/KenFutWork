import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterEach, expect, test } from "vitest";
import {
  createGitClient,
  parseWorktreeList,
  toWorktreeChanges,
} from "./git-client.js";

const exec = promisify(execFile);
const cleanups: Array<() => Promise<unknown>> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

async function realGit() {
  const run = async (args: readonly string[], cwd: string) => {
    try {
      const { stdout, stderr } = await exec("git", [...args], { cwd });
      return { code: 0, stdout, stderr };
    } catch (error) {
      const err = error as { code?: number; stdout?: string; stderr?: string };
      return {
        code: typeof err.code === "number" ? err.code : 1,
        stdout: err.stdout ?? "",
        stderr: err.stderr ?? "",
      };
    }
  };
  const root = await mkdtemp(join(tmpdir(), "kfw-worktree-"));
  cleanups.push(() => rm(root, { recursive: true, force: true }));
  await run(["init", "-b", "main"], root);
  await run(["config", "user.email", "t@t.test"], root);
  await run(["config", "user.name", "t"], root);
  await writeFile(join(root, "a.txt"), "hello\n");
  await run(["add", "-A"], root);
  await run(["commit", "-m", "init"], root);
  return { root, client: createGitClient({ exec: run }), run };
}

test("parseWorktreeList 解析主/附加工作树与 detached", () => {
  const parsed = parseWorktreeList(
    [
      "worktree /repo",
      "HEAD 1111111111111111111111111111111111111111",
      "branch refs/heads/main",
      "",
      "worktree /repo/wt",
      "HEAD 2222222222222222222222222222222222222222",
      "branch refs/heads/feature/x",
      "",
      "worktree /repo/detached",
      "HEAD 3333333333333333333333333333333333333333",
      "detached",
      "",
    ].join("\n"),
  );
  expect(parsed).toEqual([
    {
      path: "/repo",
      head: "1111111111111111111111111111111111111111",
      branch: "main",
    },
    {
      path: "/repo/wt",
      head: "2222222222222222222222222222222222222222",
      branch: "feature/x",
    },
    {
      path: "/repo/detached",
      head: "3333333333333333333333333333333333333333",
      branch: null,
    },
  ]);
});

test("真实仓库：新建工作树（新分支）、列表可见、删除后消失", async () => {
  const { root, client } = await realGit();
  const created = await client.createWorktree(root, {
    path: "wt-feature",
    branch: "feature-1",
    createBranch: true,
  });
  expect(created.branch).toBe("feature-1");
  expect(created.path).toContain("wt-feature");

  const list = await client.listWorktrees(root);
  expect(list.map((entry) => entry.branch)).toContain("feature-1");

  await client.deleteWorktree(root, created.path);
  const after = await client.listWorktrees(root);
  expect(after.map((entry) => entry.branch)).not.toContain("feature-1");
});

test("路径越界与非法分支名在客户端层拒绝（不触达 git）", async () => {
  const { root, client } = await realGit();
  await expect(
    client.createWorktree(root, {
      path: "../outside",
      branch: "x",
      createBranch: true,
    }),
  ).rejects.toThrow(/工作目录内部/);
  await expect(
    client.createWorktree(root, {
      path: "ok",
      branch: "-evil",
      createBranch: true,
    }),
  ).rejects.toThrow(/分支名无效/);
  await expect(
    client.createWorktree(root, {
      path: "./-evil",
      branch: "path-evil",
      createBranch: true,
    }),
  ).rejects.toThrow(/工作树路径无效/);
});

test("删除未登记路径与主工作目录被拒", async () => {
  const { root, client } = await realGit();
  await expect(
    client.deleteWorktree(root, join(root, "not-registered")),
  ).rejects.toThrow(/登记列表/);
  await expect(client.deleteWorktree(root, root)).rejects.toThrow(
    /主工作目录不能删除/,
  );
});

test("当前工作目录在查询Git登记列表前拒绝删除", async () => {
  let calls = 0;
  const client = createGitClient({
    exec: async () => {
      calls += 1;
      throw new Error("不应触达Git");
    },
  });
  await expect(client.deleteWorktree("/tmp/project", ".")).rejects.toThrow(
    /主工作目录不能删除/,
  );
  expect(calls).toBe(0);
});

test.skipIf(process.platform === "win32")(
  "大小写不同的Unix路径不得匹配另一已登记工作树",
  async () => {
    const calls: Array<readonly string[]> = [];
    const client = createGitClient({
      exec: async (args) => {
        calls.push(args);
        return {
          code: 0,
          stdout:
            "worktree /tmp/project/Feature\nHEAD abc\nbranch refs/heads/feature\n\n",
          stderr: "",
        };
      },
    });
    await expect(
      client.deleteWorktree("/tmp/project", "feature"),
    ).rejects.toThrow(/登记列表/);
    expect(calls).toEqual([["worktree", "list", "--porcelain"]]);
  },
);

test("toWorktreeChanges 合并 numstat、相对基准分支状态与未跟踪文件", () => {
  const changes = toWorktreeChanges({
    baseBranch: "main",
    branch: "task-a",
    numstat: {
      code: 0,
      stderr: "",
      stdout: "2\t1\tsrc/app.ts\n3\t0\t新文件.ts\n",
    },
    nameStatus: {
      code: 0,
      stderr: "",
      stdout: "M\tsrc/app.ts\nA\t新文件.ts\n",
    },
    status: {
      code: 0,
      stderr: "",
      stdout: " M src/app.ts\n?? 未跟踪.txt\n",
    },
    maxFiles: 20,
  });
  expect(changes.files.map((file) => [file.path, file.status])).toEqual([
    ["src/app.ts", "modified"],
    ["新文件.ts", "added"],
    ["未跟踪.txt", "untracked"],
  ]);
  expect(changes.additions).toBe(5);
  expect(changes.deletions).toBe(1);
  expect(changes.dirty).toBe(true);
  expect(changes.files[0]?.staged).toBe(false);
  expect(changes.truncated).toBe(false);
});

test("真实仓库：两个隔离工作树改不同文件互不干扰，摘要只含各自改动", async () => {
  const { root, client, run } = await realGit();
  const left = await client.createWorktree(root, {
    path: "wt-left",
    branch: "task-left",
    createBranch: true,
    baseBranch: "main",
  });
  const right = await client.createWorktree(root, {
    path: "wt-right",
    branch: "task-right",
    createBranch: true,
    baseBranch: "main",
  });

  await writeFile(join(left.path, "left.txt"), "left\nright\n");
  await run(["add", "-A"], left.path);
  await run(["commit", "-m", "left"], left.path);
  await writeFile(join(right.path, "right.txt"), "right\n");
  await run(["add", "-A"], right.path);
  await run(["commit", "-m", "right"], right.path);

  // 主工作目录仍只有基准提交的文件：平行改动没有互相进入。
  expect(await readFile(join(root, "a.txt"), "utf8")).toBe("hello\n");
  await expect(readFile(join(root, "left.txt"), "utf8")).rejects.toThrow();

  const leftChanges = await client.summarizeWorktreeChanges(root, {
    path: left.path,
    baseBranch: "main",
    maxFiles: 50,
  });
  expect(leftChanges).toMatchObject({
    baseBranch: "main",
    branch: "task-left",
    additions: 2,
    deletions: 0,
    dirty: false,
  });
  expect(leftChanges.files.map((file) => file.path)).toEqual(["left.txt"]);

  const rightChanges = await client.summarizeWorktreeChanges(root, {
    path: right.path,
    baseBranch: "main",
    maxFiles: 50,
  });
  expect(rightChanges.files.map((file) => file.path)).toEqual(["right.txt"]);
  expect(rightChanges.additions).toBe(1);
});

test("真实仓库：无冲突合回按快进或三方合并，两棵工作树都能回到目标分支", async () => {
  const { root, client, run } = await realGit();
  const first = await client.createWorktree(root, {
    path: "wt-first",
    branch: "task-first",
    createBranch: true,
    baseBranch: "main",
  });
  const second = await client.createWorktree(root, {
    path: "wt-second",
    branch: "task-second",
    createBranch: true,
    baseBranch: "main",
  });
  await writeFile(join(first.path, "first.txt"), "first\n");
  await run(["add", "-A"], first.path);
  await run(["commit", "-m", "first"], first.path);
  await writeFile(join(second.path, "second.txt"), "second\n");
  await run(["add", "-A"], second.path);
  await run(["commit", "-m", "second"], second.path);

  const firstMerge = await client.mergeWorktree(root, {
    path: first.path,
    targetBranch: "main",
  });
  expect(firstMerge).toMatchObject({
    status: "merged",
    strategy: "fast_forward",
  });
  expect(await readFile(join(root, "first.txt"), "utf8")).toBe("first\n");

  const secondMerge = await client.mergeWorktree(root, {
    path: second.path,
    targetBranch: "main",
  });
  expect(secondMerge).toMatchObject({
    status: "merged",
    strategy: "three_way",
  });
  expect(await readFile(join(root, "second.txt"), "utf8")).toBe("second\n");
});

test("真实仓库：冲突合回立即中止，目标分支与冲突文件保持原样", async () => {
  const { root, client, run } = await realGit();
  const isolated = await client.createWorktree(root, {
    path: "wt-conflict",
    branch: "task-conflict",
    createBranch: true,
    baseBranch: "main",
  });
  await writeFile(join(isolated.path, "a.txt"), "工作树版本\n");
  await run(["add", "-A"], isolated.path);
  await run(["commit", "-m", "worktree change"], isolated.path);

  await writeFile(join(root, "a.txt"), "主分支版本\n");
  await run(["add", "-A"], root);
  await run(["commit", "-m", "main change"], root);
  const mainHead = (await run(["rev-parse", "HEAD"], root)).stdout.trim();

  const merge = await client.mergeWorktree(root, {
    path: isolated.path,
    targetBranch: "main",
  });
  expect(merge).toMatchObject({
    status: "blocked",
    reason: "conflict",
    conflictFiles: ["a.txt"],
    head: mainHead,
  });
  // 中止后主分支仍是原提交、内容未被改成任一方；工作树的提交仍在。
  expect((await run(["rev-parse", "HEAD"], root)).stdout.trim()).toBe(mainHead);
  expect(await readFile(join(root, "a.txt"), "utf8")).toBe("主分支版本\n");
  expect(
    (await run(["rev-parse", "--verify", "MERGE_HEAD"], root)).code,
  ).not.toBe(0);
  const isolatedHead = (
    await run(["rev-parse", "refs/heads/task-conflict"], root)
  ).stdout.trim();
  expect(isolatedHead.length).toBeGreaterThan(0);
  expect(await readFile(join(isolated.path, "a.txt"), "utf8")).toBe(
    "工作树版本\n",
  );
});

test("真实仓库：工作树脏或目标分支脏都拒绝合回", async () => {
  const { root, client, run } = await realGit();
  const isolated = await client.createWorktree(root, {
    path: "wt-dirty",
    branch: "task-dirty",
    createBranch: true,
    baseBranch: "main",
  });
  await writeFile(join(isolated.path, "a.txt"), "未提交\n");
  const dirtyWorktree = await client.mergeWorktree(root, {
    path: isolated.path,
    targetBranch: "main",
  });
  expect(dirtyWorktree).toMatchObject({
    status: "blocked",
    reason: "dirty_worktree",
  });
  await run(["restore", "a.txt"], isolated.path);

  await writeFile(join(root, "a.txt"), "主分支未提交\n");
  const dirtyTarget = await client.mergeWorktree(root, {
    path: isolated.path,
    targetBranch: "main",
  });
  expect(dirtyTarget).toMatchObject({
    status: "blocked",
    reason: "dirty_target",
  });
});

test("真实仓库：主目录不在目标分支时拒绝合回", async () => {
  const { root, client, run } = await realGit();
  const isolated = await client.createWorktree(root, {
    path: "wt-branch",
    branch: "task-branch",
    createBranch: true,
    baseBranch: "main",
  });
  await run(["switch", "-c", "other"], root);
  const merge = await client.mergeWorktree(root, {
    path: isolated.path,
    targetBranch: "main",
  });
  expect(merge).toMatchObject({
    status: "blocked",
    reason: "not_on_target_branch",
  });
});

test("真实仓库：清理工作树默认拒绝未提交改动，显式强制才移除并回收登记", async () => {
  const { root, client } = await realGit();
  const isolated = await client.createWorktree(root, {
    path: "wt-cleanup",
    branch: "task-cleanup",
    createBranch: true,
    baseBranch: "main",
  });
  await writeFile(join(isolated.path, "a.txt"), "未提交\n");
  await expect(client.deleteWorktree(root, isolated.path)).rejects.toThrow(
    /未提交改动/,
  );
  await client.deleteWorktree(root, isolated.path, { force: true });
  const listed = await client.listWorktrees(root);
  expect(listed.some((entry) => entry.branch === "task-cleanup")).toBe(false);
});

test("基准分支与目标分支参数注入被拒绝，未登记路径不执行 Git 操作", async () => {
  const { root, client } = await realGit();
  await expect(
    client.createWorktree(root, {
      path: "wt-evil",
      branch: "task-evil",
      createBranch: true,
      baseBranch: "-evil",
    }),
  ).rejects.toThrow(/基准分支名无效/);
  await expect(
    client.createWorktree(root, {
      path: "wt-missing-base",
      branch: "task-missing-base",
      createBranch: true,
      baseBranch: "missing-base",
    }),
  ).rejects.toThrow(/基准分支不存在/);
  await expect(
    client.summarizeWorktreeChanges(root, {
      path: join(root, "not-registered"),
      baseBranch: "main",
      maxFiles: 20,
    }),
  ).rejects.toThrow(/登记列表/);
  await expect(
    client.mergeWorktree(root, {
      path: join(root, "not-registered"),
      targetBranch: "-evil",
    }),
  ).rejects.toThrow(/目标分支名无效/);
});

test("真实仓库：同名 tag 存在时仍合入本地分支的提交", async () => {
  const { root, client, run } = await realGit();
  const isolated = await client.createWorktree(root, {
    path: "wt-tag",
    branch: "task-tag",
    createBranch: true,
    baseBranch: "main",
  });
  await writeFile(join(isolated.path, "tag.txt"), "来自本地分支\n");
  await run(["add", "-A"], isolated.path);
  await run(["commit", "-m", "tag branch change"], isolated.path);
  const branchTip = (
    await run(["rev-parse", "refs/heads/task-tag"], root)
  ).stdout.trim();
  // 同名 tag 指向合回前的 main；按裸名解析时 git 会先取 tag，合回就落空。
  await run(["tag", "task-tag", "main"], root);
  const merge = await client.mergeWorktree(root, {
    path: isolated.path,
    targetBranch: "main",
  });
  expect(merge).toMatchObject({
    status: "merged",
    strategy: "fast_forward",
    head: branchTip,
  });
  expect((await run(["rev-parse", "HEAD"], root)).stdout.trim()).toBe(
    branchTip,
  );
  expect(await readFile(join(root, "tag.txt"), "utf8")).toBe("来自本地分支\n");
});

test("真实仓库：已有未完成合并不被中止，合回返回 blocked", async () => {
  const { root, client, run } = await realGit();
  const isolated = await client.createWorktree(root, {
    path: "wt-ongoing",
    branch: "task-ongoing",
    createBranch: true,
    baseBranch: "main",
  });
  await writeFile(join(isolated.path, "ongoing.txt"), "隔离分支\n");
  await run(["add", "-A"], isolated.path);
  await run(["commit", "-m", "ongoing branch"], isolated.path);

  await writeFile(join(root, "a.txt"), "主分支版本\n");
  await run(["add", "-A"], root);
  await run(["commit", "-m", "main version"], root);
  await run(["switch", "-c", "ongoing-conflict", "HEAD~1"], root);
  await writeFile(join(root, "a.txt"), "冲突分支版本\n");
  await run(["add", "-A"], root);
  await run(["commit", "-m", "conflict side"], root);
  await run(["switch", "main"], root);
  const ongoingMerge = await run(
    ["merge", "--no-edit", "ongoing-conflict"],
    root,
  );
  expect(ongoingMerge.code).not.toBe(0);
  expect((await run(["rev-parse", "--verify", "MERGE_HEAD"], root)).code).toBe(
    0,
  );

  const merge = await client.mergeWorktree(root, {
    path: isolated.path,
    targetBranch: "main",
  });
  expect(merge).toMatchObject({
    status: "blocked",
    reason: "merge_in_progress",
    conflictFiles: [],
  });
  // 用户原有合并仍在进行：MERGE_HEAD 与冲突状态都没被我们的中止清掉。
  expect((await run(["rev-parse", "--verify", "MERGE_HEAD"], root)).code).toBe(
    0,
  );
  expect((await run(["status", "--porcelain"], root)).stdout).toContain(
    "UU a.txt",
  );
});
