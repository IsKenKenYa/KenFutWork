import { execFile } from "node:child_process";
import {
  chmod,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterEach, expect, test } from "vitest";
import { createMemoryExecutionScope } from "../execution/memory-scope-fixture.js";
import {
  createPrCommentTool,
  createPrCreateTool,
  createPrStatusTool,
} from "./plugin.js";
import { createPullRequestService } from "./service.js";
import { PullRequestError, type PullRequestView } from "./types.js";

/**
 * PR / CI 闭环回归测试：真实子进程调用真实可执行测试桩。
 *
 * 桩脚本按 argv 分支输出固定 JSON / URL，并把收到的 argv 与 cwd 写进文件；
 * 服务端不 mock 执行器，验证的是「参数怎么传给 gh、结果怎么被解析、失败怎么分类」。
 */

const STUB_SCRIPT = `
const { writeFileSync } = require("node:fs");
const args = process.argv.slice(2);
const record = () => {
  if (process.env.GH_STUB_ARGV_FILE)
    writeFileSync(process.env.GH_STUB_ARGV_FILE, JSON.stringify(args));
  if (process.env.GH_STUB_CWD_FILE)
    writeFileSync(process.env.GH_STUB_CWD_FILE, process.cwd());
  if (process.env.GH_STUB_ENV_FILE)
    writeFileSync(
      process.env.GH_STUB_ENV_FILE,
      JSON.stringify({ GH_REPO: process.env.GH_REPO ?? null }),
    );
};
const fail = (message, code = 1) => {
  process.stderr.write(message + "\\n");
  process.exit(code);
};
const mode = process.env.GH_STUB_MODE ?? "ok";
if (mode === "not-logged")
  fail("To get started with GitHub CLI, please run:  gh auth login");
if (args[0] === "pr" && args[1] === "view") {
  if (mode === "no-pr") fail("no pull requests found for branch \\"feature\\"");
  record();
  process.stdout.write(process.env.GH_STUB_PR_JSON ?? "{}");
} else if (args[0] === "pr" && args[1] === "create") {
  record();
  process.stdout.write("https://github.com/example/repo/pull/42\\n");
} else if (args[0] === "pr" && args[1] === "comment") {
  record();
  process.stdout.write("https://github.com/example/repo/pull/12#issuecomment-99\\n");
} else {
  fail("stub: unknown args " + args.join(" "), 2);
}
`;

const PR_VIEW_JSON = JSON.stringify({
  number: 12,
  title: "修复登录按钮",
  url: "https://github.com/example/repo/pull/12",
  state: "OPEN",
  isDraft: false,
  baseRefName: "main",
  headRefName: "feature",
  mergeable: "MERGEABLE",
  reviewDecision: "CHANGES_REQUESTED",
  reviews: [
    {
      author: { login: "alice" },
      state: "CHANGES_REQUESTED",
      submittedAt: "2026-10-01T00:00:00Z",
      body: "请补边界用例",
    },
    { author: { login: "bob" }, state: "APPROVED" },
  ],
  statusCheckRollup: [
    {
      __typename: "CheckRun",
      name: "build",
      status: "COMPLETED",
      conclusion: "SUCCESS",
      detailsUrl: "https://ci.example/build",
    },
    {
      __typename: "CheckRun",
      name: "e2e",
      status: "COMPLETED",
      conclusion: "FAILURE",
      detailsUrl: "https://ci.example/e2e",
    },
    {
      __typename: "StatusContext",
      context: "deploy",
      state: "PENDING",
      targetUrl: "https://ci.example/deploy",
    },
  ],
});

interface Fixture {
  root: string;
  stub: string;
  argvFile: string;
  cwdFile: string;
  envFile: string;
  service: ReturnType<typeof createPullRequestService>;
}

const cleanups: Array<() => Promise<unknown>> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

/** 执行类用例靠真实的 shebang 脚本，Windows 无此语义。 */
const posixTest = test.skipIf(process.platform === "win32");

/** 建父仓库用真实 git，不用桩。 */
const runGit = promisify(execFile);

/** 把预期的 PullRequestError 从拒结里取回（其余异常原样丢掉）。 */
async function rejection<T>(promise: Promise<T>): Promise<unknown> {
  return promise.then(
    () => undefined,
    (error: unknown) => error,
  );
}

async function fixture(
  options: {
    mode?: string;
    binaryOverride?: string;
    /** 复用已有目录（如父仓库下的 Task 子目录）；缺省新建临时目录。 */
    root?: string;
    /** 追加到进程环境的变量（验证 GH_REPO 剔除等）。 */
    env?: Record<string, string>;
  } = {},
): Promise<Fixture> {
  const root =
    options.root ?? (await realpath(await mkdtemp(join(tmpdir(), "kfw-pr-"))));
  if (!options.root)
    cleanups.push(() => rm(root, { recursive: true, force: true }));
  const stub = join(root, "gh-stub.cjs");
  await writeFile(stub, `#!${process.execPath}\n${STUB_SCRIPT}`, "utf8");
  await chmod(stub, 0o755);
  const argvFile = join(root, "argv.json");
  const cwdFile = join(root, "cwd.txt");
  const envFile = join(root, "env.json");
  const service = createPullRequestService({
    binary: options.binaryOverride ?? stub,
    resolveLimits: async () => ({
      timeoutMs: 30_000,
      maxOutputBytes: 1_048_576,
    }),
    ambientEnv: {
      ...process.env,
      GH_STUB_ARGV_FILE: argvFile,
      GH_STUB_CWD_FILE: cwdFile,
      GH_STUB_ENV_FILE: envFile,
      GH_STUB_MODE: options.mode ?? "ok",
      GH_STUB_PR_JSON: PR_VIEW_JSON,
      ...options.env,
    },
  });
  return { root, stub, argvFile, cwdFile, envFile, service };
}

async function readArgv(file: string): Promise<string[]> {
  return JSON.parse(await readFile(file, "utf8")) as string[];
}

async function scopeFor(root: string) {
  return (await createMemoryExecutionScope({ rootDirectory: root })).scope;
}

posixTest(
  "读取 PR 状态：解析详情、评审与 CI 三档，并在 Task 主目录执行",
  async () => {
    const { root, service, argvFile, cwdFile } = await fixture();
    const view: PullRequestView = await service.status(await scopeFor(root));
    expect(view.found).toBe(true);
    expect(view).toMatchObject({
      number: 12,
      state: "OPEN",
      mergeable: "MERGEABLE",
      reviewDecision: "CHANGES_REQUESTED",
    });
    expect(view.checks).toEqual([
      {
        name: "build",
        state: "SUCCESS",
        bucket: "pass",
        link: "https://ci.example/build",
      },
      {
        name: "e2e",
        state: "FAILURE",
        bucket: "fail",
        link: "https://ci.example/e2e",
      },
      {
        name: "deploy",
        state: "PENDING",
        bucket: "pending",
        link: "https://ci.example/deploy",
      },
    ]);
    expect(view.reviews.map((review) => review.author)).toEqual([
      "alice",
      "bob",
    ]);
    expect(view.summary).toContain("PR #12");
    expect(view.summary).toContain("要求修改");
    expect(view.summary).toContain("1 通过 / 1 失败");
    const argv = await readArgv(argvFile);
    expect(argv.slice(0, 3)).toEqual(["pr", "view", "--json"]);
    expect(argv[3]).toContain("statusCheckRollup");
    expect(await readFile(cwdFile, "utf8")).toBe(root);
  },
);

posixTest(
  "当前分支没有 PR 时返回 found=false，而不是把 gh 退出码当异常",
  async () => {
    const { root, service } = await fixture({ mode: "no-pr" });
    const view = await service.status(await scopeFor(root));
    expect(view).toEqual({
      found: false,
      reviews: [],
      checks: [],
      summary: "当前分支还没有对应的 PR，可用 pr_create 创建。",
    });
  },
);

posixTest(
  "gh 未登录时抛 gh_unauthenticated 并带 gh auth login 指引",
  async () => {
    const { root, service } = await fixture({ mode: "not-logged" });
    const error = await rejection(service.status(await scopeFor(root)));
    expect(error).toBeInstanceOf(PullRequestError);
    const pullError = error as PullRequestError;
    expect(pullError.code).toBe("gh_unauthenticated");
    expect(pullError.guidance).toContain("gh auth login");
  },
);

posixTest("本机没有 gh 可执行文件时给出安装指引，不崩溃", async () => {
  const { root, service } = await fixture({
    binaryOverride: join(tmpdir(), "kfw-gh-not-installed", "gh"),
  });
  const error = await rejection(service.status(await scopeFor(root)));
  expect(error).toBeInstanceOf(PullRequestError);
  const pullError = error as PullRequestError;
  expect(pullError.code).toBe("gh_missing");
  expect(pullError.guidance).toContain("brew install gh");
  expect(pullError.guidance).toContain("winget install --id GitHub.cli");
});

posixTest("创建 PR：参数以精确数组传递，不经过 shell 二次解释", async () => {
  const { root, service, argvFile } = await fixture();
  const result = await service.create(await scopeFor(root), {
    title: "修复 登录 按钮",
    body: "第一行\n第二行",
    base: "main",
    head: "feature/login",
    draft: true,
  });
  expect(result).toEqual({
    title: "修复 登录 按钮",
    url: "https://github.com/example/repo/pull/42",
    number: 42,
  });
  expect(await readArgv(argvFile)).toEqual([
    "pr",
    "create",
    "--title=修复 登录 按钮",
    "--body=第一行\n第二行",
    "--base=main",
    "--head=feature/login",
    "--draft",
  ]);
});

posixTest("创建 PR 的参数校验在启动进程前拒绝非法标题与分支", async () => {
  const { root, service, argvFile } = await fixture();
  const scope = await scopeFor(root);
  const badTitle = await rejection(
    service.create(scope, { title: "换行标题\n第二行", body: "正文" }),
  );
  expect(badTitle).toBeInstanceOf(PullRequestError);
  expect((badTitle as PullRequestError).code).toBe("invalid_arguments");
  const badBase = await rejection(
    service.create(scope, { title: "标题", body: "正文", base: "-main" }),
  );
  expect((badBase as PullRequestError).code).toBe("invalid_arguments");
  await expect(readFile(argvFile, "utf8")).rejects.toThrow();
});

posixTest("回写评论：校验 PR 编号并回传评论链接", async () => {
  const { root, service, argvFile } = await fixture();
  const result = await service.comment(await scopeFor(root), {
    number: 12,
    body: "已按评审意见修改，请复核",
  });
  expect(result).toEqual({
    number: 12,
    url: "https://github.com/example/repo/pull/12#issuecomment-99",
  });
  expect(await readArgv(argvFile)).toEqual([
    "pr",
    "comment",
    "12",
    "--body=已按评审意见修改，请复核",
  ]);
  const invalid = await rejection(
    service.comment(await scopeFor(root), { number: 0, body: "正文" }),
  );
  expect((invalid as PullRequestError).code).toBe("invalid_arguments");
});

posixTest(
  "工具层：缺 Task 作用域时 fail loud，正常调用回传模型可读文本",
  async () => {
    const { root, service } = await fixture();
    const statusTool = createPrStatusTool(service);
    expect(statusTool).toMatchObject({
      name: "pr_status",
      scope: "code",
      access: "read",
    });
    const missing = await statusTool.execute({}, {});
    expect(missing).toMatchObject({
      isError: true,
      errorCode: "invalid_arguments",
    });
    const ok = await statusTool.execute(
      {},
      { scopeHandle: await scopeFor(root) },
    );
    expect(ok).toMatchObject({ canonicalOutput: { found: true } });
    const createTool = createPrCreateTool(service);
    expect(createTool).toMatchObject({
      name: "pr_create",
      scope: "code",
      access: "write",
    });
    const commentTool = createPrCommentTool(service);
    expect(commentTool).toMatchObject({
      name: "pr_comment",
      scope: "code",
      access: "write",
    });
    const invalid = await commentTool.execute(
      { number: 1, body: "" },
      { scopeHandle: await scopeFor(root) },
    );
    expect(invalid).toMatchObject({
      isError: true,
      errorCode: "invalid_arguments",
    });
  },
);

posixTest("环境里的 GH_REPO 被剔除，不能改写 gh 的目标仓库", async () => {
  const { root, service, envFile, argvFile } = await fixture({
    env: { GH_REPO: "https://github.com/example/other-repo" },
  });
  const view = await service.status(await scopeFor(root));
  expect(view.found).toBe(true);
  // 桩仍收到调用（argv 已写入），但环境里已经没有 GH_REPO。
  expect(await readArgv(argvFile)).toEqual([
    "pr",
    "view",
    "--json",
    expect.stringContaining("statusCheckRollup"),
  ]);
  const recorded = JSON.parse(await readFile(envFile, "utf8")) as {
    GH_REPO: string | null;
  };
  expect(recorded.GH_REPO).toBeNull();
});

posixTest("Task 目录位于更大的父仓库中时拒绝执行 gh", async () => {
  const parent = await realpath(
    await mkdtemp(join(tmpdir(), "kfw-pr-parent-")),
  );
  cleanups.push(() => rm(parent, { recursive: true, force: true }));
  await runGit("git", ["init", "-q", parent]);
  const taskRoot = join(parent, "task");
  await mkdir(taskRoot, { recursive: true });
  const { service, argvFile } = await fixture({ root: taskRoot });
  const error = await rejection(service.status(await scopeFor(taskRoot)));
  expect(error).toBeInstanceOf(PullRequestError);
  const pullError = error as PullRequestError;
  expect(pullError.code).toBe("repo_outside_scope");
  expect(pullError.message).toContain(parent);
  // 边界拒绝发生在启动 gh 之前：桩脚本一次都没跑。
  await expect(readFile(argvFile, "utf8")).rejects.toThrow();
});
