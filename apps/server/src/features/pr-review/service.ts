import { spawn } from "node:child_process";
import { isAbsolute, relative } from "node:path";
import type { CodeExecutionScope } from "@kenfutwork/shared";
import { resolveExecutable } from "../../utils/resolve-executable.js";
import type { ExecutionScopeHandle } from "../execution/scope-service.js";
import {
  type PullRequestCheck,
  type PullRequestCheckBucket,
  type PullRequestCommentInput,
  type PullRequestCommentResult,
  type PullRequestCreateInput,
  type PullRequestCreateResult,
  PullRequestError,
  type PullRequestReview,
  type PullRequestService,
  type PullRequestView,
} from "./types.js";

/**
 * PR / CI 闭环服务：本机 `gh` CLI 适配。
 *
 * 纪律：
 * - 参数一律以数组交给 `spawn`，不拼接 shell 字符串；分支名与标题同样先校验再传；
 * - 工作目录只取 Task 主目录（`scopeHandle.resolvePath` 核对），模型不能自带目录；
 * - 启动前用 git 核对仓库根仍在 Task 授权目录内，并剔除 `GH_REPO`；
 * - 超时按独立进程组回收，连带清理 gh 派生的 git；
 * - `gh` 缺失或未登录按分类错误回报中文安装/登录指引，绝不把进程失败当异常抛出；
 * - 超时与输出上限来自实例设置（治理表），不在本文件写固定字面量。
 */

/** 未安装 GitHub CLI 的中文指引（各平台命令可直接复制执行）。 */
const GH_MISSING_GUIDANCE =
  "未找到 GitHub CLI（gh）：macOS 执行 brew install gh，Windows 执行 winget install --id GitHub.cli，其他系统见 https://cli.github.com 的安装说明；安装后运行 gh auth login。";

/** 未登录 GitHub CLI 的中文指引。 */
const GH_LOGIN_GUIDANCE =
  "GitHub CLI 尚未登录，请在终端执行 gh auth login 完成授权后重试。";

/** 标题与正文的字符上限（与 GitHub 网页输入框口径一致，防超长参数拖垮命令行）。 */
const TITLE_MAX_CHARS = 200;
const BODY_MAX_CHARS = 8_000;

/** PR 视图需要的字段；一次 `gh pr view --json` 取全，避免多轮往返。 */
const PR_VIEW_FIELDS = [
  "number",
  "title",
  "url",
  "state",
  "isDraft",
  "baseRefName",
  "headRefName",
  "mergeable",
  "reviewDecision",
  "reviews",
  "statusCheckRollup",
].join(",");

export interface GhLimits {
  timeoutMs: number;
  maxOutputBytes: number;
}

export interface CreatePullRequestServiceOptions {
  /** 测试注入：`gh` 可执行文件绝对路径；缺省按 PATH 查找。 */
  binary?: string | undefined;
  /** 按 Task 作用域取实例设置里的超时与输出上限。 */
  resolveLimits: (scope: ExecutionScopeHandle) => Promise<GhLimits>;
  /** 进程环境基准；测试可传入受限环境。 */
  ambientEnv?: NodeJS.ProcessEnv;
  /** 进程环境里 PATH 的读取（测试注入）。 */
  env?: NodeJS.ProcessEnv;
}

type GhCommandResult = {
  code: number;
  stdout: string;
  stderr: string;
  /** 进程级失败分类：找不到可执行文件 / 超时 / 输出超上限。 */
  failure?: "missing" | "timeout" | "max_output_bytes";
};

/** 仓库边界校验用的 git 命令名；与 gh 分开，测试注入 gh 二进制不影响这里。 */
const GIT_BINARY = "git";

/** 一次外部命令调用的环境：禁交互提示、禁分页、禁颜色，避免输出夹带控制字符。 */
function ghEnvironment(ambient: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...ambient };
  // GH_REPO 会把 gh 的目标仓库换成环境变量指定的仓库，绕过当前目录与 Task 授权边界。
  delete env.GH_REPO;
  return {
    ...env,
    GH_PROMPT_DISABLED: "1",
    GH_PAGER: "cat",
    GH_NO_UPDATE_NOTIFIER: "1",
    NO_COLOR: "1",
    GIT_TERMINAL_PROMPT: "0",
  };
}

/**
 * 回收整棵子进程树。gh 会派生 git，只杀 gh 本身会把 git 留在后台继续读写仓库。
 * POSIX 子进程自成进程组，按 `-pid` 强杀整组；Windows 用 taskkill `/T /F` 连带子孙。
 */
function killProcessTree(pid: number): void {
  if (process.platform === "win32") {
    spawn("taskkill", ["/pid", String(pid), "/T", "/F"], {
      stdio: "ignore",
      windowsHide: true,
    }).on("error", () => {
      // taskkill 不可用时进程通常已经自行退出，保留本次超时结果即可。
    });
    return;
  }
  try {
    process.kill(-pid, "SIGKILL");
  } catch {
    // 进程组已不存在（通常代表进程已退出），没有可回收的对象。
  }
}

/**
 * 执行一次外部命令：超时或输出超限时按整棵进程树回收，不给后台 git 留残留。
 * 输出上限按 stdout + stderr 的字节合计检查（与之前 execFile 的 maxBuffer 同口径）。
 */
function runCommand(options: {
  binary: string;
  args: readonly string[];
  cwd: string;
  limits: GhLimits;
  env: NodeJS.ProcessEnv;
}): Promise<GhCommandResult> {
  return new Promise((resolve) => {
    const child = spawn(options.binary, [...options.args], {
      cwd: options.cwd,
      env: options.env,
      stdio: ["ignore", "pipe", "pipe"],
      // POSIX 独立进程组：超时才可能用 `-pid` 一次回收 gh 与它派生的 git。
      detached: process.platform !== "win32",
      windowsHide: true,
    });
    let stdout = "";
    let stderr = "";
    let retainedBytes = 0;
    let failure: GhCommandResult["failure"];
    let settled = false;
    const kill = () => {
      if (child.pid !== undefined) killProcessTree(child.pid);
    };
    const finish = (result: GhCommandResult) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(result);
    };
    const timer = setTimeout(() => {
      failure = "timeout";
      kill();
    }, options.limits.timeoutMs);
    const collect = (target: "stdout" | "stderr", chunk: string) => {
      if (failure) return;
      retainedBytes += Buffer.byteLength(chunk, "utf8");
      if (retainedBytes > options.limits.maxOutputBytes) {
        failure = "max_output_bytes";
        kill();
        return;
      }
      if (target === "stdout") stdout += chunk;
      else stderr += chunk;
    };
    child.stdout?.setEncoding("utf8");
    child.stderr?.setEncoding("utf8");
    child.stdout?.on("data", (chunk: string) => collect("stdout", chunk));
    child.stderr?.on("data", (chunk: string) => collect("stderr", chunk));
    child.on("error", (error: NodeJS.ErrnoException) => {
      finish({
        code: -1,
        stdout,
        stderr: stderr || error.message,
        ...(error.code === "ENOENT" ? { failure: "missing" as const } : {}),
      });
    });
    child.on("close", (code) => {
      finish({
        code: failure ? -1 : (code ?? 1),
        stdout,
        stderr,
        ...(failure ? { failure } : {}),
      });
    });
  });
}

/** 目标目录是否等于授权目录或在它下面。 */
function isInsideDirectory(directory: string, target: string): boolean {
  const path = relative(directory, target);
  return path === "" || (!path.startsWith("..") && !isAbsolute(path));
}

/**
 * 启动 gh 前确认 git 仓库根目录仍在 Task 授权目录内。
 *
 * Task 主目录可能是某个更大父仓库的子目录：这时 gh 会按父仓库读写分支与 PR，
 * 绕开 Task 目录授权。这里以 `git rev-parse --show-toplevel` 的真实根为准拒绝。
 * 目录不是 git 仓库时没有可越界的父仓库，交给 gh 自己的仓库检测报错。
 */
async function assertRepoInsideScope(input: {
  scope: CodeExecutionScope;
  cwd: string;
  limits: GhLimits;
  env: NodeJS.ProcessEnv;
}): Promise<void> {
  const result = await runCommand({
    binary: GIT_BINARY,
    args: ["rev-parse", "--show-toplevel"],
    cwd: input.cwd,
    limits: input.limits,
    env: input.env,
  });
  if (result.failure === "missing")
    throw new PullRequestError(
      "gh_failed",
      "无法确认仓库边界：本机缺少 git，请先安装 git。",
    );
  if (result.failure === "timeout")
    throw new PullRequestError(
      "gh_failed",
      "git 检查仓库边界超时，请稍后重试。",
    );
  if (result.failure === "max_output_bytes")
    throw new PullRequestError(
      "gh_failed",
      "git 检查仓库边界的输出超过配置上限。",
    );
  if (result.code !== 0) {
    if (/not a git repository/iu.test(result.stderr)) return;
    throw new PullRequestError(
      "gh_failed",
      `无法确认仓库边界：${result.stderr.trim() || `git 退出码 ${result.code}`}`,
    );
  }
  const repoRoot = result.stdout.trim();
  if (!repoRoot)
    throw new PullRequestError(
      "gh_failed",
      "git 没有返回仓库根目录，无法确认 Task 目录边界。",
    );
  const authorized = [
    input.scope.rootDirectory,
    ...input.scope.additionalDirectories.map((directory) => directory.path),
  ];
  if (authorized.some((directory) => isInsideDirectory(directory, repoRoot)))
    return;
  throw new PullRequestError(
    "repo_outside_scope",
    `当前 Task 目录位于父仓库 ${repoRoot} 的子目录，请把 Task 主目录改为该仓库根目录后重试。`,
  );
}

/** `gh` 未登录的常见 stderr（不同版本措辞略有差异，统一按前缀匹配）。 */
function looksUnauthenticated(stderr: string): boolean {
  const text = stderr.toLowerCase();
  return (
    text.includes("not logged in") ||
    text.includes("gh auth login") ||
    text.includes("authentication required") ||
    text.includes("http 401")
  );
}

/** 当前分支还没有 PR 的常见 stderr。 */
function looksMissingPullRequest(stderr: string): boolean {
  const text = stderr.toLowerCase();
  return (
    text.includes("no pull requests found") ||
    text.includes("no open pull requests")
  );
}

function checkBucket(state: string): PullRequestCheckBucket {
  const value = state.toUpperCase();
  if (["SUCCESS", "NEUTRAL", "SKIPPED"].includes(value))
    return value === "SUCCESS" ? "pass" : "skipped";
  if (
    [
      "FAILURE",
      "ERROR",
      "CANCELLED",
      "TIMED_OUT",
      "ACTION_REQUIRED",
      "STARTUP_FAILURE",
    ].includes(value)
  )
    return "fail";
  return "pending";
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function asString(value: unknown): string | undefined {
  return typeof value === "string" && value ? value : undefined;
}

/** `statusCheckRollup` 同时含 CheckRun 与 StatusContext 两种形状。 */
function normalizeChecks(value: unknown): PullRequestCheck[] {
  if (!Array.isArray(value)) return [];
  const checks: PullRequestCheck[] = [];
  for (const entry of value) {
    const record = asRecord(entry);
    if (!record) continue;
    if (record.__typename === "StatusContext") {
      const name = asString(record.context);
      if (!name) continue;
      const state = asString(record.state) ?? "PENDING";
      checks.push({
        name,
        state,
        bucket: checkBucket(state),
        ...(asString(record.targetUrl)
          ? { link: asString(record.targetUrl) }
          : {}),
      });
      continue;
    }
    const name = asString(record.name);
    if (!name) continue;
    // CheckRun 的完成态看 conclusion，运行中用 status；两者拼成可读状态。
    const state =
      asString(record.conclusion) && record.conclusion !== "null"
        ? (asString(record.conclusion) as string)
        : (asString(record.status) ?? "PENDING");
    checks.push({
      name,
      state,
      bucket: checkBucket(state),
      ...(asString(record.detailsUrl)
        ? { link: asString(record.detailsUrl) }
        : {}),
    });
  }
  return checks;
}

function normalizeReviews(value: unknown): PullRequestReview[] {
  if (!Array.isArray(value)) return [];
  const reviews: PullRequestReview[] = [];
  for (const entry of value) {
    const record = asRecord(entry);
    if (!record) continue;
    const author =
      asString(asRecord(record.author)?.login) ??
      asString(record.author) ??
      "未知作者";
    reviews.push({
      author,
      state: asString(record.state) ?? "COMMENTED",
      ...(asString(record.submittedAt)
        ? { submittedAt: asString(record.submittedAt) }
        : {}),
      ...(asString(record.body) ? { body: asString(record.body) } : {}),
    });
  }
  return reviews;
}

/** 面向模型的中文摘要：状态、分支、评审结论与 CI 计数。 */
function describeView(view: PullRequestView): string {
  const ciCounts = { pass: 0, fail: 0, pending: 0, skipped: 0 };
  for (const check of view.checks) ciCounts[check.bucket] += 1;
  const mergeState = {
    MERGEABLE: "可合并",
    CONFLICTING: "有冲突",
    UNKNOWN: "待计算",
  }[view.mergeable ?? ""];
  const reviewState = {
    APPROVED: "已批准",
    CHANGES_REQUESTED: "要求修改",
    REVIEW_REQUIRED: "等待评审",
  }[view.reviewDecision ?? ""];
  const lines = [
    `PR #${view.number ?? "?"}「${view.title ?? ""}」${view.url ?? ""}`,
    `状态：${view.state ?? "未知"}${view.isDraft ? "（草稿）" : ""}；分支：${view.headRefName ?? "?"} → ${view.baseRefName ?? "?"}`,
    `合并：${mergeState ?? "未知"}；评审：${reviewState ?? (view.reviewDecision || "无要求")}`,
    `CI：${ciCounts.pass} 通过 / ${ciCounts.fail} 失败 / ${ciCounts.pending} 进行中 / ${ciCounts.skipped} 跳过`,
  ];
  for (const check of view.checks.filter((item) => item.bucket !== "pass"))
    lines.push(
      `- ${check.name}：${check.state}${check.link ? ` ${check.link}` : ""}`,
    );
  const reviews = view.reviews.filter(
    (review) => review.state === "CHANGES_REQUESTED",
  );
  for (const review of reviews)
    lines.push(
      `- 评审意见 @${review.author}：${review.body?.slice(0, 500) || "要求修改（未附说明）"}`,
    );
  return lines.join("\n");
}

/** 参数校验：错误一律 fail loud，消息直接说明哪一项不合规。 */
function requireSingleLine(name: string, value: string, max: number) {
  const text = value.trim();
  if (!text)
    throw new PullRequestError("invalid_arguments", `${name}不能为空。`);
  if (text.length > max)
    throw new PullRequestError(
      "invalid_arguments",
      `${name}超过 ${max} 个字符，请缩短后重试。`,
    );
  if (/[\0\r\n]/u.test(text))
    throw new PullRequestError(
      "invalid_arguments",
      `${name}不能包含换行或空字符。`,
    );
  return text;
}

function requireBody(value: string, max: number) {
  const text = value.replace(/\r\n/gu, "\n");
  if (!text.trim())
    throw new PullRequestError("invalid_arguments", "评论正文不能为空。");
  if (text.length > max)
    throw new PullRequestError(
      "invalid_arguments",
      `正文超过 ${max} 个字符，请缩短后重试。`,
    );
  if (text.includes("\0"))
    throw new PullRequestError("invalid_arguments", "正文不能包含空字符。");
  return text;
}

/** 分支名按 git 引用规则校验：禁止前导减号、`..`、`//` 与尾部斜杠/点。 */
function requireBranchName(name: string, value: string) {
  const text = value.trim();
  if (!/^[A-Za-z0-9][A-Za-z0-9._/-]{0,199}$/u.test(text))
    throw new PullRequestError(
      "invalid_arguments",
      `${name}不是合法分支名：只允许字母、数字与 . _ / -，且不能以符号开头。`,
    );
  if (text.includes("..") || text.includes("//") || /[./]$/u.test(text))
    throw new PullRequestError(
      "invalid_arguments",
      `${name}不是合法分支名：不能包含..或连续斜杠，也不能以点或斜杠结尾。`,
    );
  return text;
}

function pullRequestNumber(value: number) {
  if (!Number.isSafeInteger(value) || value < 1)
    throw new PullRequestError("invalid_arguments", "PR 编号必须是正整数。");
  return value;
}

/** 从 `gh` 的标准输出里取第一条 URL。 */
function firstUrl(stdout: string): string | undefined {
  return stdout.match(/https:\/\/[^\s]+/u)?.[0];
}

export function createPullRequestService(
  options: CreatePullRequestServiceOptions,
): PullRequestService {
  const ambientEnv = options.env ?? options.ambientEnv ?? process.env;
  const env = ghEnvironment(ambientEnv);
  const binary =
    options.binary ??
    resolveExecutable(["gh"], [], {
      path: ambientEnv.PATH,
      pathExt: ambientEnv.PATHEXT,
      platform: process.platform,
    });

  const execute = async (
    scope: ExecutionScopeHandle,
    args: readonly string[],
  ): Promise<GhCommandResult> => {
    if (!binary)
      throw new PullRequestError(
        "gh_missing",
        "本机没有安装 GitHub CLI（gh）。",
        GH_MISSING_GUIDANCE,
      );
    const cwd = await scope.resolvePath(".", "read");
    const limits = await options.resolveLimits(scope);
    // 仓库边界属于执行授权的一部分：未确认之前不启动 gh。
    await assertRepoInsideScope({
      scope: scope.describe(),
      cwd,
      limits,
      env,
    });
    const result = await runCommand({
      binary,
      args,
      cwd,
      limits,
      env,
    });
    if (result.failure === "missing")
      throw new PullRequestError(
        "gh_missing",
        "本机找不到 GitHub CLI（gh）可执行文件。",
        GH_MISSING_GUIDANCE,
      );
    if (result.failure === "timeout")
      throw new PullRequestError(
        "gh_failed",
        "gh 命令超时未返回，请检查网络后重试。",
      );
    if (result.failure === "max_output_bytes")
      throw new PullRequestError(
        "gh_failed",
        "gh 输出超过配置上限，请缩小范围后重试。",
      );
    return result;
  };

  const status = async (
    scope: ExecutionScopeHandle,
  ): Promise<PullRequestView> => {
    const result = await execute(scope, [
      "pr",
      "view",
      "--json",
      PR_VIEW_FIELDS,
    ]);
    if (result.code !== 0) {
      if (looksUnauthenticated(result.stderr))
        throw new PullRequestError(
          "gh_unauthenticated",
          "GitHub CLI 未登录，无法读取 PR 状态。",
          GH_LOGIN_GUIDANCE,
        );
      if (looksMissingPullRequest(result.stderr))
        return {
          found: false,
          reviews: [],
          checks: [],
          summary: "当前分支还没有对应的 PR，可用 pr_create 创建。",
        };
      throw new PullRequestError(
        "gh_failed",
        `读取 PR 状态失败：${result.stderr.trim() || `gh 退出码 ${result.code}`}`,
      );
    }
    const parsed = JSON.parse(result.stdout) as unknown;
    const record = asRecord(parsed);
    if (!record)
      throw new PullRequestError(
        "gh_failed",
        "gh 返回的 PR 详情不是对象，无法解析。",
      );
    const view: PullRequestView = {
      found: true,
      reviews: normalizeReviews(record.reviews),
      checks: normalizeChecks(record.statusCheckRollup),
      summary: "",
      ...(typeof record.number === "number" ? { number: record.number } : {}),
      ...(asString(record.title) ? { title: asString(record.title) } : {}),
      ...(asString(record.url) ? { url: asString(record.url) } : {}),
      ...(asString(record.state) ? { state: asString(record.state) } : {}),
      ...(typeof record.isDraft === "boolean"
        ? { isDraft: record.isDraft }
        : {}),
      ...(asString(record.baseRefName)
        ? { baseRefName: asString(record.baseRefName) }
        : {}),
      ...(asString(record.headRefName)
        ? { headRefName: asString(record.headRefName) }
        : {}),
      ...(asString(record.mergeable)
        ? { mergeable: asString(record.mergeable) }
        : {}),
      ...(asString(record.reviewDecision)
        ? { reviewDecision: asString(record.reviewDecision) }
        : {}),
    };
    view.summary = describeView(view);
    return view;
  };

  const create = async (
    scope: ExecutionScopeHandle,
    input: PullRequestCreateInput,
  ): Promise<PullRequestCreateResult> => {
    const title = requireSingleLine("标题", input.title, TITLE_MAX_CHARS);
    const body = requireBody(input.body, BODY_MAX_CHARS);
    const args = ["pr", "create", `--title=${title}`, `--body=${body}`];
    if (input.base)
      args.push(`--base=${requireBranchName("基准分支", input.base)}`);
    if (input.head)
      args.push(`--head=${requireBranchName("源分支", input.head)}`);
    if (input.draft) args.push("--draft");
    const result = await execute(scope, args);
    if (result.code !== 0) {
      if (looksUnauthenticated(result.stderr))
        throw new PullRequestError(
          "gh_unauthenticated",
          "GitHub CLI 未登录，无法创建 PR。",
          GH_LOGIN_GUIDANCE,
        );
      throw new PullRequestError(
        "gh_failed",
        `创建 PR 失败：${result.stderr.trim() || `gh 退出码 ${result.code}`}`,
      );
    }
    const url = firstUrl(result.stdout);
    const pullUrl = url ? /\/pull\/(\d+)(?:$|[/?#])/u.exec(url) : null;
    return {
      title,
      ...(url ? { url } : {}),
      ...(pullUrl?.[1] ? { number: Number(pullUrl[1]) } : {}),
    };
  };

  const comment = async (
    scope: ExecutionScopeHandle,
    input: PullRequestCommentInput,
  ): Promise<PullRequestCommentResult> => {
    const number = pullRequestNumber(input.number);
    const body = requireBody(input.body, BODY_MAX_CHARS);
    const result = await execute(scope, [
      "pr",
      "comment",
      String(number),
      `--body=${body}`,
    ]);
    if (result.code !== 0) {
      if (looksUnauthenticated(result.stderr))
        throw new PullRequestError(
          "gh_unauthenticated",
          "GitHub CLI 未登录，无法回写评论。",
          GH_LOGIN_GUIDANCE,
        );
      if (looksMissingPullRequest(result.stderr))
        throw new PullRequestError(
          "no_pull_request",
          `PR #${number} 不存在或不属于当前仓库。`,
        );
      throw new PullRequestError(
        "gh_failed",
        `回写评论失败：${result.stderr.trim() || `gh 退出码 ${result.code}`}`,
      );
    }
    const url = firstUrl(result.stdout);
    return { number, ...(url ? { url } : {}) };
  };

  return { status, create, comment };
}
