import { join } from "node:path";

/**
 * 影子 git（Code 模式检查点的核心纯逻辑层）。
 *
 * 机制：影子仓库是服务端数据目录里的一个**独立 git 仓库**（GIT_DIR），工作区
 * （GIT_WORK_TREE）指向沙箱工作目录——绝不碰用户自己的 .git，项目目录零残留。
 * 本文件只做「git 命令 → 结构化结果」的纯逻辑，谁来执行由注入的 `exec` 决定
 * （生产是 `createShadowGitExec`，测试可换替身）；落 excludes 清单的 fs 能力
 * 同样注入（`writeTextFile`），本模块不直接 import fs。
 *
 * 调用方提供 Task 授权目录与精确私有 gitDir。恢复只在私有 staging 生成字节，
 * 工作目录提交统一经过版本校验的文件写入协调器。
 */

export interface ShadowGitScope {
  /** 影子仓库目录（精确 Task 私有根内）。 */
  gitDir: string;
  /** 被快照的明确授权目录。 */
  workTree: string;
  /** 执行授权边界，不能被用户 .gitignore 的反向规则覆盖。 */
  excludedPaths?: readonly string[];
  /** 精确、由拥有者确认的文件；仅用于恢复必需但被用户忽略规则排除的项目文件。 */
  forceIncludePaths?: readonly string[];
}

export interface ShadowGitCommandResult {
  code: number;
  stderr: string;
  stdout: string;
}

/**
 * 执行影子 git：`args` 已定稿（`--no-optional-locks` 由执行层统一前置），
 * `scope` 被执行层翻译成 GIT_DIR / GIT_WORK_TREE env。
 */
export type ExecShadowGit = (
  args: readonly string[],
  scope: ShadowGitScope,
  input?: string,
) => Promise<ShadowGitCommandResult>;

/** 写文本文件并创建父目录（ensureRepo 落 excludes 清单用）。 */
export type WriteTextFile = (path: string, content: string) => Promise<void>;

/**
 * 影子仓库的内置忽略清单。
 *
 * `.git` 是关键：work_dir 指向用户真实仓库时，把 `.git` 排除掉可以防止把
 * 嵌套仓库的记录进影子仓库；其余是常见的产物/依赖目录（恢复时原样保留，
 * 不被检查点吞掉也不被还原冲掉）。
 */
export const SHADOW_EXCLUDES = [
  ".git",
  ".kenfutwork",
  "node_modules",
  "dist",
  "build",
  ".next",
  ".venv",
  "__pycache__",
  "target",
  "coverage",
  ".DS_Store",
  "*.log",
];

export interface ShadowNumstatFile {
  /** 相对 workTree 根的路径。 */
  path: string;
  /** 新增行数；二进制文件没有行数概念，为 null（不伪造 0）。 */
  added: number | null;
  /** 删除行数；二进制文件没有行数概念，为 null。 */
  deleted: number | null;
}

/**
 * 解析 `git diff --numstat` 输出：每行 `新增<TAB>删除<TAB>路径`，
 * 二进制文件的前两列是 `-`。路径列按 TAB 拼回（文件名本身可含空格/中文）。
 */
export function parseNumstat(stdout: string): ShadowNumstatFile[] {
  return stdout
    .split("\n")
    .map((line) => line.replace(/\s+$/, ""))
    .filter((line) => line.length > 0)
    .map((line) => {
      const parts = line.split("\t");
      const added = parts[0] ?? "";
      const deleted = parts[1] ?? "";
      const path = parts.slice(2).join("\t");
      const binary = added === "-" || deleted === "-";
      return {
        path,
        added: binary ? null : Number(added) || 0,
        deleted: binary ? null : Number(deleted) || 0,
      };
    })
    .filter((file) => file.path.length > 0);
}

export function createShadowGitClient(deps: {
  exec: ExecShadowGit;
  writeTextFile: WriteTextFile;
}) {
  const { exec, writeTextFile } = deps;

  /** 命令失败时把 git 的原话抛成可读错误。 */
  const expectOk = async (
    args: readonly string[],
    scope: ShadowGitScope,
    fallback: string,
  ): Promise<void> => {
    const result = await exec(args, scope);
    if (result.code !== 0) {
      throw new Error(result.stderr.trim() || fallback);
    }
  };

  const stageCurrent = async (scope: ShadowGitScope) => {
    const excluded = scope.excludedPaths ?? [];
    // 只强制清理私有 index，不删用户文件；旧暂存内容不能阻止收紧目录边界。
    if (excluded.length)
      await expectOk(
        [
          "rm",
          "-r",
          "-f",
          "--cached",
          "--ignore-unmatch",
          "--",
          ...excluded.map((path) => `:(top,literal)${path}`),
        ],
        scope,
        "清理授权边界外的影子索引失败。",
      );
    const listed = await exec(
      ["ls-files", "--cached", "--others", "--exclude-standard", "-z"],
      scope,
    );
    if (listed.code !== 0)
      throw new Error(listed.stderr.trim() || "读取影子仓库文件清单失败。");
    const paths = [
      ...new Set(
        listed.stdout
          .split("\0")
          .filter(
            (path) =>
              path &&
              !scope.forceIncludePaths?.includes(path) &&
              !excluded.some(
                (boundary) =>
                  path === boundary || path.startsWith(`${boundary}/`),
              ),
          ),
      ),
    ];
    if (!paths.length && !scope.forceIncludePaths?.length) return;
    if (paths.length) {
      const staged = await exec(
        [
          "--literal-pathspecs",
          "add",
          // 清单只含既有跟踪项与未忽略的新文件；外部新增ignore不能阻断已收录布局。
          "-f",
          "-A",
          "--pathspec-from-file=-",
          "--pathspec-file-nul",
        ],
        scope,
        `${paths.join("\0")}\0`,
      );
      if (staged.code !== 0)
        throw new Error(staged.stderr.trim() || "影子仓库暂存失败。");
    }

    const forceInclude = scope.forceIncludePaths ?? [];
    if (forceInclude.length) {
      if (
        forceInclude.some(
          (path) =>
            !path ||
            path.startsWith("/") ||
            path.includes("\0") ||
            path.split("/").includes("..") ||
            excluded.some(
              (boundary) =>
                path === boundary || path.startsWith(`${boundary}/`),
            ),
        )
      )
        throw new Error("影子Git被拒绝强制收录检查点边界外的文件。");
      const forced = await exec(
        [
          "--literal-pathspecs",
          "add",
          "-f",
          "-A",
          "--pathspec-from-file=-",
          "--pathspec-file-nul",
        ],
        scope,
        `${[...new Set(forceInclude)].join("\0")}\0`,
      );
      if (forced.code !== 0)
        throw new Error(forced.stderr.trim() || "画布布局素材检查点暂存失败。");
    }
  };

  const normalizeConfigPath = (value: string): string =>
    value.replaceAll("\\", "/");

  /**
   * 解析 `git config --local --get-regexp` 的键值对输出（键名统一小写，值保留空格）。
   */
  const parseLocalConfig = (stdout: string): Map<string, string> => {
    const entries = new Map<string, string>();
    for (const rawLine of stdout.split(/\r?\n/u)) {
      if (!rawLine) continue;
      const spaceIndex = rawLine.indexOf(" ");
      if (spaceIndex <= 0) continue;
      entries.set(
        rawLine.slice(0, spaceIndex).toLowerCase(),
        rawLine.slice(spaceIndex + 1),
      );
    }
    return entries;
  };

  /**
   * 确保影子仓库存在并配好忽略清单。幂等：重复调用不报错、无副作用
   * （已初始化且关键配置一致时单次探测即返回，减少每轮 pre/post 的重复子进程开销）。
   */
  const ensureRepo = async (
    input: ShadowGitScope & { excludes: readonly string[] },
  ): Promise<void> => {
    const excludesPath = join(input.gitDir, "excludes");
    // 写入器先创建精确私有根；沙箱启动任何 Git 命令前都会 realpath 此目录。
    // 不能依赖 git init 建目录，否则首次 probe 尚未执行就会被 ENOENT 阻断。
    await writeTextFile(excludesPath, `${[...input.excludes].join("\n")}\n`);

    const existing = await exec(
      [
        "config",
        "--local",
        "--get-regexp",
        "^core\\.(excludesfile|autocrlf|worktree)$",
      ],
      input,
    );
    let currentConfig = new Map<string, string>();
    if (existing.code === 0) {
      currentConfig = parseLocalConfig(existing.stdout);
    } else {
      const probe = await exec(["rev-parse", "--git-dir"], input);
      if (probe.code !== 0) {
        // 注意不能用 `--bare`：git 拒绝在 GIT_WORK_TREE 存在时做 bare init（实测 fatal）。
        // 非 bare 仓库目录在 GIT_DIR+GIT_WORK_TREE env 双指定下行为完全一致；
        const init = await exec(["init", input.gitDir], input);
        if (init.code !== 0) {
          throw new Error(init.stderr.trim() || "初始化影子仓库失败。");
        }
      }
    }

    const expectedExcludes = normalizeConfigPath(excludesPath);
    if (
      normalizeConfigPath(currentConfig.get("core.excludesfile") ?? "") !==
      expectedExcludes
    ) {
      const config = await exec(
        ["config", "core.excludesFile", excludesPath],
        input,
      );
      if (config.code !== 0) {
        throw new Error(config.stderr.trim() || "配置影子仓库忽略清单失败。");
      }
    }
    /**
     * 行尾转换必须关掉：影子仓库要**逐字节**还原用户文件，而 Git for Windows 的全局
     * 默认 `core.autocrlf=true` 会让 checkout 把 LF 写成 CRLF（真机实测：恢复后文件
     * 行尾变 `\r\n`，内容算「被改过」，锁字节的回归测试全红）。写进影子仓库的**本地**
     * config——本地覆盖全局，用户自己的 git 配置不受影响。
     */
    if (currentConfig.get("core.autocrlf")?.toLowerCase() !== "false") {
      const autocrlf = await exec(["config", "core.autocrlf", "false"], input);
      if (autocrlf.code !== 0) {
        throw new Error(autocrlf.stderr.trim() || "配置影子仓库行尾转换失败。");
      }
    }
    /**
     * 工作树写进仓库**本地 config**：影子仓库是「GIT_DIR 独立仓库 + 外部工作区」，
     * 工作树必须显式声明。执行层已在 argv 给出 `-c core.worktree=` 与 `--work-tree=`，
     * 这里再写一次本地 config 作为不依赖执行层传参的兜底通道；`root-binding.ts` 的
     * 数据目录重绑本就在读/改这个键。本地 config 覆盖全局，不影响用户自己的 git 配置。
     */
    const expectedWorkTree = normalizeConfigPath(input.workTree);
    if (
      normalizeConfigPath(currentConfig.get("core.worktree") ?? "") !==
      expectedWorkTree
    ) {
      const worktree = await exec(
        ["config", "core.worktree", input.workTree],
        input,
      );
      if (worktree.code !== 0) {
        throw new Error(worktree.stderr.trim() || "配置影子仓库工作树失败。");
      }
    }
  };

  /**
   * 打一个检查点：暂存全部 → 建立真实基线或提交变化 → 返回 HEAD sha。
   *
   * - 空目录首次建立空树 baseline：首轮新文件也有可恢复的「不存在」快照；
   * - 仓库已有提交且无变化也返回 null：跳过空检查点；
   * - 仓库尚无提交且目录非空：必须提交（这就是 baseline）。
   *
   * 提交身份用 `-c` 内联：不依赖用户全局 git config（新机器/CI 没配身份也能打点）。
   */
  const commitSnapshot = async (
    input: ShadowGitScope & { message: string },
  ): Promise<{ sha: string } | null> => {
    await stageCurrent(input);
    const staged = await exec(["diff", "--cached", "--quiet"], input);
    if (staged.code > 1) {
      throw new Error(staged.stderr.trim() || "读取影子仓库暂存变化失败。");
    }
    const emptyBaseline = staged.code === 0;
    if (emptyBaseline && (await hasCommits(input))) {
      return null;
    }
    const committed = await exec(
      [
        "-c",
        "user.name=KenFutWork Checkpoint",
        "-c",
        "user.email=checkpoint@kenfutwork.local",
        "commit",
        ...(emptyBaseline ? ["--allow-empty"] : []),
        "-m",
        input.message,
      ],
      input,
    );
    if (committed.code !== 0) {
      throw new Error(committed.stderr.trim() || "影子仓库提交失败。");
    }
    const head = await exec(["rev-parse", "HEAD"], input);
    if (head.code !== 0) {
      throw new Error(head.stderr.trim() || "读取影子仓库 HEAD 失败。");
    }
    return { sha: head.stdout.trim() };
  };

  /** 影子仓库是否已有提交（`rev-parse HEAD` 成功即有）。 */
  const hasCommits = async (scope: ShadowGitScope): Promise<boolean> => {
    const head = await exec(["rev-parse", "HEAD"], scope);
    return head.code === 0;
  };

  const head = async (scope: ShadowGitScope): Promise<string | null> => {
    const result = await exec(["rev-parse", "HEAD"], scope);
    return result.code === 0 ? result.stdout.trim() : null;
  };

  // diff 族命令的路径要原样进结构化结果：git 默认 core.quotePath=true 会把
  // 非 ASCII 文件名输出成八进制转义，必须关掉（中文文件名测试锁这个行为）。
  const QUOTE_PATH_OFF = ["-c", "core.quotePath=false"];

  /** 两个检查点之间的逐文件增删行数（二进制文件 added/deleted 为 null）。 */
  const numstat = async (
    input: ShadowGitScope & { from: string; to: string },
  ): Promise<ShadowNumstatFile[]> => {
    const result = await exec(
      [...QUOTE_PATH_OFF, "diff", "--numstat", input.from, input.to],
      input,
    );
    if (result.code !== 0) {
      throw new Error(result.stderr.trim() || "读取影子仓库差异统计失败。");
    }
    return parseNumstat(result.stdout);
  };

  /** 两个检查点之间的统一 diff 原文；给 `path` 时只看该文件。 */
  const diffText = async (
    input: ShadowGitScope & { from: string; to: string; path?: string },
  ): Promise<string> => {
    const args = [
      ...QUOTE_PATH_OFF,
      "diff",
      "--no-color",
      input.from,
      input.to,
    ];
    if (input.path) {
      args.push("--", input.path);
    }
    const result = await exec(args, input);
    if (result.code !== 0) {
      throw new Error(result.stderr.trim() || "读取影子仓库差异失败。");
    }
    return result.stdout;
  };

  /**
   * 恢复预览：工作区相对目标时点（`sha`）的未提交差异。
   * 先 `add -A` 让未跟踪文件进索引，否则 diff 看不到它们（预览会漏「新增文件」）。
   */
  const changedAgainst = async (
    input: ShadowGitScope & { sha: string },
  ): Promise<ShadowNumstatFile[]> => {
    await stageCurrent(input);
    const result = await exec(
      [...QUOTE_PATH_OFF, "diff", "--numstat", input.sha],
      input,
    );
    if (result.code !== 0) {
      throw new Error(result.stderr.trim() || "读取恢复预览失败。");
    }
    return parseNumstat(result.stdout);
  };

  /** 在私有 staging materialize；绝不让 Git 直接覆盖真实工作目录。 */
  const materialize = async (
    input: ShadowGitScope & {
      sha: string;
      stagingDirectory: string;
      path?: string;
    },
  ): Promise<void> => {
    await expectOk(["read-tree", input.sha], input, "读取检查点树失败。");
    if (input.path) {
      const listed = await exec(
        ["--literal-pathspecs", "ls-files", "-z", "--", input.path],
        input,
      );
      if (listed.code !== 0)
        throw new Error(listed.stderr.trim() || "读取检查点文件失败。");
      if (!listed.stdout.split("\0").includes(input.path)) return;
    }
    await expectOk(
      [
        "checkout-index",
        "--force",
        `--prefix=${input.stagingDirectory}/`,
        ...(input.path ? ["--", input.path] : ["-a"]),
      ],
      input,
      "生成检查点恢复内容失败。",
    );
  };

  const currentPaths = async (input: ShadowGitScope): Promise<string[]> => {
    await stageCurrent(input);
    const result = await exec(["ls-files", "-z"], input);
    if (result.code !== 0)
      throw new Error(result.stderr.trim() || "读取检查点文件清单失败。");
    return result.stdout.split("\0").filter(Boolean);
  };

  return {
    ensureRepo,
    commitSnapshot,
    hasCommits,
    head,
    numstat,
    diffText,
    changedAgainst,
    materialize,
    currentPaths,
  };
}

export type ShadowGitClient = ReturnType<typeof createShadowGitClient>;
